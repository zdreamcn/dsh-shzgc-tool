/**
 * cvae.com.cn（职业院校专业人才培养方案修(制)订智能支持平台）的接口封装。
 *
 * ## 接口在哪发现的
 *
 * 用户给了两个 HAR 抓包文件。分析后：
 *
 *   · 所有业务接口都是 `POST /rcpy/inco/ht/*`，body 是 `{ param: 密文 }`
 *   · 密文是 AES-128-CBC（参数见 `cvae-aes.ts`）
 *   · 解出来是 `{ sqlid: '1758...', ...其它参数 }`
 *
 * `sqlid` 是服务端 SQL 的标识符 —— 每个「查询」对应一个固定值。
 * 从 HAR 里把所有 sqlid 都解出来、按响应内容推断出用途（见下）。
 *
 * ## 为什么这些 sqlid 要写死
 *
 * 它们是服务端约定的常量，不会变。写死比每次探测快得多。
 * 万一哪天变了，从 `listByPage` 报「content: null」能看出来。
 */

import { createDecipheriv, createCipheriv } from 'node:crypto'
import https from 'node:https'
import { CVAE_HOST, cvaeAgent } from './cvae-tls.ts'

/** 服务端地址。 */
export const CVAE_BASE = `https://${CVAE_HOST}`

/* ---------------- AES ---------------- */

/** 密钥：从 app.js 里挖出来的（`b54b` 模块）。 */
const KEY = Buffer.from('inco12345678ocni', 'utf8')
/** 初始向量：同上。 */
const IV = Buffer.from('ocni12345678inco', 'utf8')

/**
 * 加密请求体。
 *
 * ## 三个要点（照抄前端的 `aesEncrypt`）
 *
 *   ① AES-128-CBC
 *   ② **ZeroPadding**（补 `\x00` 到 16 的倍数）—— 不是 PKCS7
 *   ③ 只要密文，用 Base64 输出 —— 前端用的是
 *      `CryptoJS.enc.Base64.stringify(cipher.ciphertext)`，
 *      丢掉了 OpenSSL 头（`Salted__…`）
 *
 * 跟 PKCS7 的差别在**末尾补什么**：PKCS7 补 `n` 个字节值 `n`，
 * ZeroPadding 补 0。解出来的时候要去掉尾部 0。
 */
export function encryptParam(payload: unknown): string {
  const data = Buffer.from(JSON.stringify(payload), 'utf8')
  const padLength = (16 - (data.length % 16)) % 16
  const padded = Buffer.concat([data, Buffer.alloc(padLength, 0)])

  const cipher = createCipheriv('aes-128-cbc', KEY, IV)
  cipher.setAutoPadding(false)
  return Buffer.concat([cipher.update(padded), cipher.final()]).toString('base64')
}

/** 解密（主要给排查用）。 */
export function decryptParam(cipherBase64: string): string {
  const data = Buffer.from(cipherBase64, 'base64')
  const decipher = createDecipheriv('aes-128-cbc', KEY, IV)
  decipher.setAutoPadding(false)
  const plain = Buffer.concat([decipher.update(data), decipher.final()])

  /* ZeroPadding：去掉尾部 0 */
  let end = plain.length
  while (end > 0 && plain[end - 1] === 0) end -= 1
  return plain.subarray(0, end).toString('utf8')
}

/* ---------------- sqlid ---------------- */

/**
 * 各查询的 sqlid（从 HAR 里解出来的）。
 *
 * 用途是按响应内容推断的：
 *
 *   category    → 8 项 `{ mc, dm }`：职业教育专业目录 / 专业简介 /
 *                 专业教学标准 / 学位对应表 / 公共基础课程标准…
 *   level       → 4 项：中职 / 高职专科 / 职业本科 / 普通本科
 *   majorCategory → 19 项：农林牧渔大类 / 资源环境与安全大类…（要带 jycc）
 *   list        → 分页列表（total 1299），同一个 sqlid 配 `id` 就是详情
 */
export const SQLID = {
  category: '17585065729478825cf638b2d51a7a4ab85e37d5aaf8964f',
  level: '17585066268572adb5dd6f9167e8753647431393b2ef5451',
  majorCategory: '17585066594473a2ac365a52a87b6b5b671d66166678dff',
  list: '175850421846798713bafee2cfb88d13f9cc7bcd8cfbdc67',
} as const

/* ---------------- 请求 ---------------- */

/** 一个字典项（类别 / 层次 / 大类）。 */
export type CvaeOption = {
  /** 编码（提交时用）。 */
  dm: string
  /** 显示名。 */
  mc: string
}

/** 列表里的一条标准。 */
export type CvaeStandard = {
  id: string
  /** 标准名称。 */
  bzmc: string
  /** 标准类别编码。 */
  bzlb: string
  /** 标准类别名。 */
  bzlbmc: string
  /** 专业名称。 */
  zymc?: string
  /** 专业类名称。 */
  zylmc?: string
  /** 专业大类名称。 */
  zydlmc?: string
  /** 教育层次名称。 */
  jyccmc?: string
  /** 教育层次编码。 */
  jycc?: string
  /** 专业大类编码。 */
  zydl?: string
  /** 专业类编码。 */
  zyl?: string
  /** 专业代码。 */
  zy?: string
  /** 发布时间。 */
  fbsj?: string
  /** 附件 id（下载附件时用）。 */
  fj?: string
}

/** 一次分页查询。 */
export type CvaePage = {
  total: number
  list: CvaeStandard[]
}

/** 接口返回的外层。 */
type Envelope<T> = {
  code?: number
  msg?: string
  content?: T | null
}

/**
 * 发一个 POST 到 `/rcpy/inco/ht/<action>`。
 *
 * @throws 网络失败、HTTP 非 200、`code !== 200` 时抛错
 */
/**
 * 发一个 POST 到 `/rcpy/inco/ht/<action>`。
 *
 * ## 为什么用 `https.request` 而不是 `fetch`
 *
 * 这个站的证书链不完整，Node 的严格校验会失败。`fetch` 想跳过校验
 * 要传 undici 的 dispatcher（项目里没装 undici），而 `https` 模块
 * 原生支持自定义 Agent —— 用它最直接。
 *
 * `cvaeAgent()` 会先试「系统证书」方案，不行才退化成「只对这个域名宽松」。
 *
 * @throws 网络失败、HTTP 非 200、`code !== 200` 时抛错
 */
function post<T>(action: string, payload: Record<string, unknown>): Promise<T> {
  const body = JSON.stringify({ param: encryptParam(payload) })
  const agent = cvaeAgent()

  return new Promise<T>((resolve, reject) => {
    const request = https.request(
      {
        hostname: CVAE_HOST,
        path: `/rcpy/inco/ht/${action}`,
        method: 'POST',
        agent,
        headers: {
          'content-type': 'application/json;charset=UTF-8',
          accept: 'application/json, text/plain, */*',
          origin: CVAE_BASE,
          referer: `${CVAE_BASE}/VEPPAgent/common/bzzxlb`,
          'content-length': Buffer.byteLength(body),
          'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
            + '(KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36',
        },
        timeout: 20_000,
      },
      (response) => {
        const chunks: Buffer[] = []
        response.on('data', (chunk: Buffer) => { chunks.push(chunk) })
        response.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')

          if (response.statusCode !== 200) {
            reject(new Error(`接口返回 HTTP ${String(response.statusCode)}`))
            return
          }

          let data: Envelope<T>
          try {
            data = JSON.parse(text) as Envelope<T>
          } catch {
            reject(new Error(`接口返回的不是 JSON：${text.slice(0, 120)}`))
            return
          }

          if (data.code !== 200) {
            reject(new Error(data.msg ?? `接口返回 code=${String(data.code)}`))
            return
          }
          if (data.content === null || data.content === undefined) {
            reject(new Error('接口没有返回内容（sqlid 可能已失效）'))
            return
          }
          resolve(data.content)
        })
      },
    )

    request.on('timeout', () => {
      request.destroy(new Error('请求超时（20 秒）'))
    })
    request.on('error', reject)
    request.write(body)
    request.end()
  })
}

export async function fetchCategories(): Promise<CvaeOption[]> {
  return post<CvaeOption[]>('queryList', { sqlid: SQLID.category })
}

/** 教育层次（中职 / 高职专科 / 职业本科 / 普通本科）。 */
export async function fetchLevels(): Promise<CvaeOption[]> {
  return post<CvaeOption[]>('queryList', { sqlid: SQLID.level })
}

/** 专业大类（按教育层次过滤）。 */
export async function fetchMajorCategories(level: string): Promise<CvaeOption[]> {
  /**
   * `jycc` 是教育层次编码。
   * 不传也能查（返回全部），但结果里混着各层次的编码，前端不好用。
   */
  return post<CvaeOption[]>('queryList', {
    sqlid: SQLID.majorCategory,
    ...(level === '' ? {} : { jycc: level }),
  })
}

/** 列表的筛选条件。 */
export type CvaeFilter = {
  /** 标准类别。空 = 全部。 */
  category?: string
  /** 教育层次。空 = 全部。 */
  level?: string
  /** 专业大类。空 = 全部。 */
  majorCategory?: string
  /** 专业类。空 = 全部。 */
  majorClass?: string
  /** 关键词（匹配标准名 / 专业名）。 */
  keyword?: string
}

/**
 * 分页查列表。
 *
 * @param page 从 1 开始
 */
export async function fetchStandards(
  page: number,
  pageSize: number,
  filter: CvaeFilter = {},
): Promise<CvaePage> {
  const payload: Record<string, unknown> = {
    sqlid: SQLID.list,
    pageNum: Math.max(1, Math.trunc(page)),
    pageSize: Math.max(1, Math.min(100, Math.trunc(pageSize))),
  }

  /* 只带非空条件 —— 传空串服务端可能当成「等于空」而不是「不限」 */
  if (filter.category !== undefined && filter.category !== '') payload['bzlb'] = filter.category
  if (filter.level !== undefined && filter.level !== '') payload['jycc'] = filter.level
  if (filter.majorCategory !== undefined && filter.majorCategory !== '') payload['zydl'] = filter.majorCategory
  if (filter.majorClass !== undefined && filter.majorClass !== '') payload['zyl'] = filter.majorClass
  /*
   * 关键词的**参数名是 `bzmc`**（标准名称），不是 `gjz`。
   *
   * 实测（搜「大数据」）：
   *
   *     gjz      → total 还是 1299（无效，参数被忽略）
   *     keyword  → 1299
   *     xwbt     → 1299
   *     bzmc     → 13 ✅
   *     zymc     → 1299
   *
   * 服务端对 `bzmc` 做模糊匹配 —— 既能匹配标准名
   *（「460204-新能源装备技术专业教学标准」）也能匹配专业名
   *（因为标准名里含专业名）。
   */
  if (filter.keyword !== undefined && filter.keyword.trim() !== '') {
    payload['bzmc'] = filter.keyword.trim()
  }

  const content = await post<{ total?: number, list?: CvaeStandard[] }>(
    'queryListByPage',
    payload,
  )
  return {
    total: typeof content.total === 'number' ? content.total : 0,
    list: Array.isArray(content.list) ? content.list : [],
  }
}

/** 查一条的详情（同一个 sqlid，带 `id`）。 */
export async function fetchStandardDetail(id: string): Promise<CvaeStandard> {
  return post<CvaeStandard>('queryOne', { sqlid: SQLID.list, id })
}

/**
 * 附件的下载地址。
 *
 * ## 为什么返回 URL 而不是直接把字节读回来
 *
 * 这个接口不需要 AES 加密，是个普通的 GET。让前端直接引这个 URL
 * 就行 —— 不用把几 MB 的 PDF 从 Host 转发一遍。
 *
 * ⚠️ 但前端跨域可能被拦。所以 Host 另有一个 `/cvae/file` 转发接口，
 * 走那个更稳。
 */
export function fileUrl(attachmentId: string): string {
  return `${CVAE_BASE}/rcpy/fileManagerSystem/getFileStream?scjlid=${encodeURIComponent(attachmentId)}`
}

/**
 * 下载附件。
 *
 * ## 接口
 *
 *     GET /rcpy/fileManagerSystem/getFileStream?scjlid=<附件 id>
 *
 * 不需要 AES —— 就是个普通的 GET。
 *
 * ## 文件名
 *
 * `content-disposition` 里可能带 `filename*=UTF-8''xxx.pdf`
 * 或 `filename="xxx.pdf"`，两种都解析一下。拿不到就用附件 id 兜底。
 *
 * @returns 字节 + MIME + 文件名
 */
export async function fetchFile(
  attachmentId: string,
): Promise<{ data: Uint8Array, contentType: string, filename: string }> {
  const agent = cvaeAgent()

  return new Promise((resolve, reject) => {
    const request = https.request(
      {
        hostname: CVAE_HOST,
        path: `/rcpy/fileManagerSystem/getFileStream?scjlid=${encodeURIComponent(attachmentId)}`,
        method: 'GET',
        agent,
        headers: {
          accept: '*/*',
          referer: `${CVAE_BASE}/VEPPAgent/common/bzzxlb`,
          'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
            + '(KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36',
        },
        timeout: 60_000,
      },
      (response) => {
        /* 重定向（有些文件服务会 302 到 CDN） */
        if (response.statusCode !== undefined
          && response.statusCode >= 300 && response.statusCode < 400
          && typeof response.headers.location === 'string') {
          /*
           * 只处理一次重定向 —— 交给上一层（`https.get` 的简单递归
           * 会让代码复杂一倍，而这里实测没有多级跳转）。
           */
          const location = response.headers.location
          response.resume()
          void httpsGet(location, agent)
            .then(resolve)
            .catch(reject)
          return
        }

        if (response.statusCode !== 200) {
          response.resume()
          reject(new Error(`下载返回 HTTP ${String(response.statusCode)}`))
          return
        }

        const chunks: Buffer[] = []
        response.on('data', (chunk: Buffer) => { chunks.push(chunk) })
        response.on('end', () => {
          resolve({
            data: new Uint8Array(Buffer.concat(chunks)),
            contentType: typeof response.headers['content-type'] === 'string'
              ? response.headers['content-type']
              : 'application/octet-stream',
            filename: parseFilename(response.headers['content-disposition'], attachmentId),
          })
        })
      },
    )

    request.on('timeout', () => { request.destroy(new Error('下载超时（60 秒）')) })
    request.on('error', reject)
    request.end()
  })
}

/** 跟一次重定向。 */
function httpsGet(
  location: string,
  agent: https.Agent | undefined,
): Promise<{ data: Uint8Array, contentType: string, filename: string }> {
  return new Promise((resolve, reject) => {
    const target = new URL(location)
    const request = https.request(
      {
        hostname: target.hostname,
        path: `${target.pathname}${target.search}`,
        method: 'GET',
        agent,
        headers: {
          accept: '*/*',
          referer: CVAE_BASE,
          'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
            + '(KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36',
        },
        timeout: 60_000,
      },
      (response) => {
        if (response.statusCode !== 200) {
          response.resume()
          reject(new Error(`重定向后返回 HTTP ${String(response.statusCode)}`))
          return
        }
        const chunks: Buffer[] = []
        response.on('data', (chunk: Buffer) => { chunks.push(chunk) })
        response.on('end', () => {
          resolve({
            data: new Uint8Array(Buffer.concat(chunks)),
            contentType: typeof response.headers['content-type'] === 'string'
              ? response.headers['content-type']
              : 'application/octet-stream',
            filename: parseFilename(response.headers['content-disposition'], ''),
          })
        })
      },
    )
    request.on('error', reject)
    request.end()
  })
}

/**
 * 从 `content-disposition` 里抠文件名。
 *
 * 两种常见写法：
 *
 *     attachment; filename="报告.pdf"                    ← 简单形式
 *     attachment; filename*=UTF-8''%E6%8A%A5%E5%91%8A.pdf ← RFC 5987
 */
function parseFilename(header: string | string[] | undefined, fallback: string): string {
  const value = Array.isArray(header) ? header[0] : header
  if (typeof value !== 'string') return fallback

  /* filename*=UTF-8''xxx 优先 */
  const extended = /filename\*=([^']*)'[^']*'([^;]+)/i.exec(value)
  if (extended !== null && extended[2] !== undefined) {
    try {
      return decodeURIComponent(extended[2].trim().replace(/^"|"$/g, ''))
    } catch {
      /* 解码失败就走下面的简单形式 */
    }
  }

  const simple = /filename="?([^";]+)"?/i.exec(value)
  if (simple !== null && simple[1] !== undefined) return simple[1].trim()

  return fallback
}

/**
 * 提取 PDF 里每一页的文字。
 *
 * ## 为什么不在前端渲染 PDF
 *
 * 渲染要 `<canvas>`：
 *   · Host（Node）没有 canvas
 *   · 前端有 canvas，但 client bundle 只允许 require 4 个模块，
 *     引不进 pdfjs
 *
 * 而 `getTextContent()` 是纯 JS，Host 侧直接能跑（已实测）。
 *
 * ## 好处
 *
 *   · 文字可选中、可复制 —— 老师引用标准条文时很方便
 *   · 能全文搜索
 *   · 体积小得多（9 页 PDF 334 KB → 文字约 6 KB）
 *   · 直接能喂给 AI（「帮我分析这份标准」）
 *
 * ## 缺点
 *
 * 看不到排版 —— 表格、图会丢。所以保留「下载 PDF」按钮给需要
 * 原样阅读的场景。
 *
 * @returns 每页的文字 + 页数
 */
export async function fetchPdfText(
  attachmentId: string,
): Promise<{ pages: { page: number, text: string }[], pageCount: number }> {
  const file = await fetchFile(attachmentId)

  /* 动态导入：pdfjs 很大，只在真正要看正文时加载 */
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')

  const doc = await pdfjs.getDocument({
    data: new Uint8Array(file.data),
    useSystemFonts: false,
    /*
     * 不开 worker —— Node 侧没有浏览器的 Worker，走主线程。
     * `getTextContent()` 是纯计算，不需要 canvas。
     */
    disableWorker: true,
    isEvalSupported: false,
  } as never).promise

  const pageCount = doc.numPages
  const pages: { page: number, text: string }[] = []

  for (let index = 1; index <= pageCount; index += 1) {
    const page = await doc.getPage(index)
    const content = await page.getTextContent()

    /*
     * PDF 里的文字是**按位置排列的碎片**，直接 join 会连成一大片。
     * 用 `hasEOL` 标记换行（pdfjs 在行尾元素上会给这个字段）。
     */
    const parts: string[] = []
    for (const item of content.items) {
      if (!('str' in item)) continue
      parts.push(String(item.str))
      if ((item as { hasEOL?: boolean }).hasEOL === true) parts.push('\n')
    }

    const text = parts
      .join('')
      /* 收拾一下：去多余空行、行尾空格 */
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()

    pages.push({ page: index, text })
  }

  return { pages, pageCount }
}

/**
 * 按字节判断附件真实格式。
 *
 * ## 为什么不能信服务器给的 MIME
 *
 * cvae 的文件接口 `content-type` 一律返回 `text/plain; charset=utf-8`，
 * 但实际内容是 PDF —— 浏览器会把 PDF 当纯文本打开，一片乱码。
 *
 * `content-disposition` 也给的是附件 id（没有扩展名）。
 *
 * 所以只能看文件头（魔数）自己判断：
 *
 *     %PDF        → PDF
 *     PK\x03\x04 → ZIP 容器（docx / xlsx / pptx 都是 zip）
 *     \xD0\xCF    → 老式 Office（.doc / .xls / .ppt）
 *     \xFF\xD8    → JPEG
 *     \x89PNG     → PNG
 */
export function detectFileKind(data: Uint8Array): {
  /** MIME 类型。 */
  contentType: string
  /** 扩展名（不带点）。空串 = 认不出来。 */
  extension: string
  /** 给人看的格式名。 */
  label: string
} {
  const at = (index: number): number => data[index] ?? -1

  /* PDF：%PDF */
  if (at(0) === 0x25 && at(1) === 0x50 && at(2) === 0x44 && at(3) === 0x46) {
    return { contentType: 'application/pdf', extension: 'pdf', label: 'PDF' }
  }

  /* ZIP 容器：PK —— docx / xlsx / pptx 都是 */
  if (at(0) === 0x50 && at(1) === 0x4b && at(2) === 0x03 && at(3) === 0x04) {
    /*
     * 细分要靠 zip 里的目录结构，但那要解压。
     * 实务上「专业教学标准」的附件只有 PDF，真遇到 zip 就用通用名。
     */
    return { contentType: 'application/zip', extension: 'zip', label: 'ZIP' }
  }

  /* 老式 Office：D0 CF 11 E0 */
  if (at(0) === 0xd0 && at(1) === 0xcf && at(2) === 0x11 && at(3) === 0xe0) {
    return {
      contentType: 'application/vnd.ms-office',
      extension: 'doc',
      label: 'Office',
    }
  }

  /* JPEG：FF D8 FF */
  if (at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff) {
    return { contentType: 'image/jpeg', extension: 'jpg', label: 'JPEG' }
  }

  /* PNG：89 50 4E 47 */
  if (at(0) === 0x89 && at(1) === 0x50 && at(2) === 0x4e && at(3) === 0x47) {
    return { contentType: 'image/png', extension: 'png', label: 'PNG' }
  }

  return { contentType: 'application/octet-stream', extension: '', label: '未知' }
}

/**
 * 把字符串变成安全的文件名。
 *
 * 去掉 Windows / macOS / Linux 都不接受或会出问题的字符：
 *
 *     / \ : * ? " < > |        路径分隔符和通配符
 *     \x00-\x1f                控制字符
 *
 * 再去掉首尾的空格和点（Windows 不允许文件名以点结尾）。
 */
export function safeFileName(input: string): string {
  return input
    /* eslint-disable-next-line no-control-regex */
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s.]+/, '')
    .replace(/[\s.]+$/, '')
    .slice(0, 120)
}

/**
 * 给附件生成一个好认的文件名。
 *
 * @param title    标准名称（如「460102-数字化设计与制造技术专业教学标准」）
 * @param data     文件字节（用来判断扩展名）
 * @param fallback 标题为空时的兜底名
 */
export function buildDownloadName(
  title: string,
  data: Uint8Array,
  fallback = '附件',
): { fileName: string, contentType: string } {
  const kind = detectFileKind(data)
  const base = safeFileName(title) === '' ? fallback : safeFileName(title)
  return {
    fileName: kind.extension === '' ? base : `${base}.${kind.extension}`,
    contentType: kind.contentType,
  }
}

/* ---------------- 政策文件 ---------------- */

/**
 * 政策文件（通知公告）的 sqlid。
 *
 * 和列表是同一个 —— `queryOne` 带上 `id` 就是详情。
 */
const POLICY_SQLID = '1758504120320d97d8a39a8ac5bdf358e9e547d614fe7'

/** 「通知公告」的栏目编码。 */
const POLICY_COLUMN = '02'

/** 一条政策文件。 */
export type CvaePolicy = {
  id: string
  /** 标题。 */
  xwbt: string
  /** 栏目名。 */
  lmmc?: string
  /** 栏目编码。 */
  sslm?: string
  /** 发布日期（`2025-10-13 00:00:00`）。 */
  fbrq?: string
  /** 来源（`教育部` / `22` / `00` —— 后两种是编码，没有对应名称）。 */
  xwly?: string
  /** 原文外链（教育部网站）。可能打不开，仅供参考。 */
  tzlj?: string
  /** 正文。列表里是 200 字摘要，详情里是全文 HTML。 */
  xwnr?: string
}

/** 分页查询政策文件。 */
export async function fetchPolicies(
  page: number,
  pageSize: number,
): Promise<{ total: number, list: CvaePolicy[] }> {
  const content = await post<{ total?: number, list?: CvaePolicy[] }>('queryListByPage', {
    sqlid: POLICY_SQLID,
    sslm: POLICY_COLUMN,
    pageNum: Math.max(1, Math.trunc(page)),
    pageSize: Math.max(1, Math.min(50, Math.trunc(pageSize))),
  })
  return {
    total: typeof content.total === 'number' ? content.total : 0,
    list: Array.isArray(content.list) ? content.list : [],
  }
}

/** 查一条政策文件的详情（`xwnr` 是全文 HTML）。 */
export async function fetchPolicyDetail(id: string): Promise<CvaePolicy> {
  return post<CvaePolicy>('queryOne', { sqlid: POLICY_SQLID, id })
}

/**
 * 净化政策正文的 HTML。
 *
 * ## 为什么要净化
 *
 * `xwnr` 里的每个标签都带着行内样式：
 *
 *     <p style="margin: 0px; padding: 16px 0px; border: 0px;
 *                overflow: hidden; color: #4b4b4b;
 *                font-family: 微软雅黑, Arial, 宋体;
 *                font-size: 16px; background-color: #ffffff;">
 *
 * 直接塞进弹窗会：
 *   · 白底黑字覆盖插件的深色主题
 *   · 16px 字号和插件其它地方不一致
 *   · `overflow: hidden` 可能把长行截断
 *
 * ## 保留什么
 *
 *   · `<p>` / `<br>`     段落和换行
 *   · `<strong>` / `<b>` 加粗
 *   · `<ul>` / `<ol>` / `<li>` 列表
 *   · `<h1>`~`<h6>`      标题（转成 `<h4>`，避免太大）
 *   · `<table>` 结构     表格（政策里常有）
 *
 * ## 去掉什么
 *
 *   · 所有 `style` / `class` / `id` / `width` 等表现属性
 *   · `<script>` / `<style>` / `<iframe>` / `<object>` / `<embed>`
 *   · `on*` 事件属性（XSS）
 *   · `javascript:` 链接
 *
 * ## 实现
 *
 * 用正则做白名单过滤。不引入 HTML 解析库 —— 正文结构简单
 * （p / br / strong / table），正则够用，而且没有依赖。
 */
export function sanitizePolicyHtml(html: string): string {
  let output = html

  /* ① 先干掉整块危险标签（连同内容） */
  output = output.replace(/<script\b[\s\S]*?<\/script>/gi, '')
  output = output.replace(/<style\b[\s\S]*?<\/style>/gi, '')
  output = output.replace(/<iframe\b[\s\S]*?<\/iframe>/gi, '')
  output = output.replace(/<object\b[\s\S]*?<\/object>/gi, '')
  output = output.replace(/<embed\b[^>]*>/gi, '')
  /* 注释 */
  output = output.replace(/<!--[\s\S]*?-->/g, '')

  /*
   * ② 逐个标签过滤。
   *
   * 只留白名单标签，并且**丢掉所有属性**（除了 `href` 在 `<a>` 上）。
   */
  const ALLOWED = new Set([
    'p', 'br', 'strong', 'b', 'em', 'i', 'u',
    'ul', 'ol', 'li',
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
    'table', 'thead', 'tbody', 'tr', 'td', 'th',
    'blockquote', 'a', 'span', 'div',
  ])

  output = output.replace(/<(\/?)([a-zA-Z][a-zA-Z0-9]*)([^>]*)>/g, (match, closing: string, name: string, attrs: string) => {
    const tag = name.toLowerCase()

    if (!ALLOWED.has(tag)) {
      /* 不在白名单：丢掉标签本身，内容留着 */
      return ''
    }

    /* 标题统一降到 h4，避免在弹窗里字号过大 */
    if (/^h[1-6]$/.test(tag)) {
      return `<${closing}h4>`
    }

    /* 链接：只留 http/https，其它（javascript: / data:）一律去掉 */
    if (tag === 'a') {
      if (closing === '/') return '</a>'
      const hrefMatch = /href\s*=\s*"([^"]*)"|href\s*=\s*'([^']*)'/i.exec(attrs)
      const href = (hrefMatch?.[1] ?? hrefMatch?.[2] ?? '').trim()
      if (!/^https?:\/\//i.test(href)) return ''
      return `<a href="${href.replace(/"/g, '&quot;')}" target="_blank" rel="noopener noreferrer">`
    }

    /* 其它白名单标签：去掉全部属性 */
    return `<${closing}${tag}>`
  })

  /*
   * ③ 空段落清掉（原文里很多 `<p></p>` 占位），
   *    连续空行压成一个。
   */
  output = output.replace(/<p>\s*<\/p>/gi, '')
  output = output.replace(/(<br\s*\/?>\s*){3,}/gi, '<br><br>')

  return output.trim()
}
