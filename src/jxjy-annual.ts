/**
 * 继续教育数据抓取（全部不开浏览器）。
 *
 * ## 三条链路（都已实测通过）
 *
 * ### 链路 1：jxjy 登录
 *
 *     账号密码 → AES 加密 → 带验证码 → loginCMS.gson
 *     → { apiToken, jsessionid }
 *
 * 详见 `jxjy-client.ts`。
 *
 * ### 链路 2：jxjy 页面数据
 *
 *     任何页面 URL 加 `?apiToken=<apiToken>` 即可访问
 *     （不带就 302 回登录页 —— 实测过）
 *
 * ### 链路 3：OAuth 进 yxlearning（公需课 / 专业课 / 发票）
 *
 *     ① GET jxjy-mgm/common/authorize.shtml
 *          ?response_type=code&client_id=123
 *          &redirect_uri=http://<host>.yxlearning.com/train/api/client/oauth_callback.gson
 *          &relationId=<projectId>,<身份证号>
 *        → 302 带 `code`
 *     ② GET <host>/train/api/client/oauth_callback.gson?code=<code>
 *        → 302 + set-cookie（`JSESSIONID` 和 `projectId`）
 *     ③ 之后用这个 cookie 访问该站点的任何页面
 *
 * ⚠️ 两个 yxlearning 站点的会话**不互通** —— 公需课和专业课要各走一遍 OAuth。
 */

import { JXJY_API, type JxjySession } from './jxjy-client.ts'

/** 浏览器 UA —— 服务端会看。 */
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
  + '(KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36'

/** 公需课站点。 */
export const GXK_HOST = 'xjbt.gxk.yxlearning.com'

/** 专业课站点。 */
export const ZYK_HOST = 'xjbt.zyk.yxlearning.com'

/** 项目 ID（从 HAR 里抓到的固定值）。 */
const PROJECT_ID = 'DFG65ASD321QWE654123Z13Z465ADA'

/**
 * 一个年度的学时记录。
 *
 * 对应「管理系统-年度完成情况」页面里的表格行。
 */
export type AnnualRecord = {
  /** 年度。 */
  year: string
  /** 公需课学时。 */
  publicHours: string
  /** 专业课学时。 */
  majorHours: string
  /** 总学时。 */
  totalHours: string
}

/** 继续教育站点的会话（OAuth 换来的）。 */
export type YxSession = {
  host: string
  /** 可直接放进 Cookie 头的字符串。 */
  cookie: string
}

/** 抓取失败。 */
export class JxjyFetchError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'JxjyFetchError'
  }
}

/**
 * 用 apiToken 访问 jxjy 的某个页面。
 *
 * @param session 登录会话
 * @param pagePath 以 `/` 开头的路径
 * @returns 页面 HTML
 */
export async function fetchJxjyPage(session: JxjySession, pagePath: string): Promise<string> {
  const separator = pagePath.includes('?') ? '&' : '?'
  const url = `${JXJY_API}${pagePath}${separator}apiToken=${encodeURIComponent(session.apiToken)}`

  const response = await fetch(url, {
    headers: {
      'user-agent': USER_AGENT,
      referer: 'https://jxjy.xjbthrss.cn/',
      cookie: `JSESSIONID=${session.jsessionid}`,
      accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    },
    redirect: 'manual',
  })

  /* 302 = 登录态失效 */
  if (response.status === 302) {
    throw new JxjyFetchError('登录已过期，请重新登录。')
  }
  if (!response.ok) {
    throw new JxjyFetchError(`请求失败（HTTP ${response.status}）`)
  }
  return await response.text()
}

/**
 * 从工作台页面里取身份证号。
 *
 * OAuth 的 `relationId` 要 `projectId,身份证号`，
 * 身份证号只能从页面上抠（登录接口不返回）。
 */
export async function fetchIdCard(session: JxjySession): Promise<string> {
  const html = await fetchJxjyPage(session, '/staff/shortcutlist.shtml')
  const match = /(\d{17}[\dXx])/.exec(html)
  if (match === null) {
    throw new JxjyFetchError('没能从页面上读到身份证号。')
  }
  return match[1]!
}

/**
 * 解析「年度完成情况」表格。
 *
 * ## 页面结构（实测）
 *
 *     <table>
 *       <tr><td>序号</td><td>年度</td><td>完成公需课学时</td>
 *           <td>完成专业课学时</td><td>完成总学时</td><td>操作</td></tr>
 *       <tr><td>1</td><td>2026</td><td>30</td><td>60</td><td>90</td>
 *           <td>下载证书 详细</td></tr>
 *       …
 *     </table>
 *
 * 只取 6 列的、第 2 列是 4 位年份的行 —— 表头行和别的表格会被过滤掉。
 */
export function parseAnnualTable(html: string): AnnualRecord[] {
  const records: AnnualRecord[] = []

  for (const rowMatch of html.matchAll(/<tr[\s\S]*?<\/tr>/gi)) {
    const row = rowMatch[0]
    const cells = [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)]
      .map(m => m[1]!.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim())

    if (cells.length !== 6) continue
    /* 第 2 列必须是 4 位年份 */
    if (!/^20\d\d$/.test(cells[1] ?? '')) continue

    records.push({
      year: cells[1]!,
      publicHours: cells[2] ?? '',
      majorHours: cells[3] ?? '',
      totalHours: cells[4] ?? '',
    })
  }

  return records
}

/** 拉年度学时表。 */
export async function fetchAnnualRecords(session: JxjySession): Promise<AnnualRecord[]> {
  const html = await fetchJxjyPage(session, '/staff/query/forwardToYearComplete.shtml')
  return parseAnnualTable(html)
}

/**
 * 通过 OAuth 进入某个 yxlearning 站点。
 *
 * @param session  jxjy 会话
 * @param idCard   身份证号（`fetchIdCard` 拿）
 * @param host     目标站点
 */
export async function authorizeYx(
  session: JxjySession,
  idCard: string,
  host: string,
): Promise<YxSession> {
  const redirectUri = `http://${host}/train/api/client/oauth_callback.gson`
  const relationId = `${PROJECT_ID},${idCard}`

  const authorizeUrl = new URL(`${JXJY_API}/common/authorize.shtml`)
  authorizeUrl.searchParams.set('response_type', 'code')
  authorizeUrl.searchParams.set('client_id', '123')
  authorizeUrl.searchParams.set('redirect_uri', redirectUri)
  authorizeUrl.searchParams.set('relationId', relationId)
  authorizeUrl.searchParams.set('titleOne', '证书打印')
  authorizeUrl.searchParams.set('titleTwo', '自选课证书')

  /* ① 拿 code */
  const authorizeResponse = await fetch(authorizeUrl.toString(), {
    headers: {
      'user-agent': USER_AGENT,
      referer: 'https://jxjy.xjbthrss.cn/',
      cookie: `JSESSIONID=${session.jsessionid}&apiToken=${session.apiToken}`,
    },
    redirect: 'manual',
  })

  const location = authorizeResponse.headers.get('location') ?? ''
  const codeMatch = /[?&]code=([A-Za-z0-9]+)/.exec(location)
  if (codeMatch === null) {
    throw new JxjyFetchError(`OAuth 授权失败（HTTP ${authorizeResponse.status}）`)
  }
  const code = codeMatch[1]!

  /* ② 用 code 换 cookie */
  const callbackResponse = await fetch(`${redirectUri}?code=${encodeURIComponent(code)}`, {
    headers: { 'user-agent': USER_AGENT },
    redirect: 'manual',
  })

  const setCookies = callbackResponse.headers.getSetCookie()
  if (setCookies.length === 0) {
    throw new JxjyFetchError('OAuth 回调没有返回会话。')
  }

  const pairs = setCookies
    .map(cookie => cookie.split(';')[0])
    .filter((pair): pair is string => pair !== undefined && pair !== '')

  return { host, cookie: pairs.join('; ') }
}

/**
 * 用 OAuth 会话访问 yxlearning 页面。
 *
 * @returns 页面 HTML
 */
export async function fetchYxPage(yx: YxSession, pagePath: string): Promise<string> {
  const response = await fetch(`http://${yx.host}${pagePath}`, {
    headers: {
      'user-agent': USER_AGENT,
      cookie: yx.cookie,
      accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    },
    redirect: 'manual',
  })

  /* 302 到 /login = 会话失效 */
  const location = response.headers.get('location') ?? ''
  if (response.status === 302 && location.includes('/login')) {
    throw new JxjyFetchError('会话已失效，请重新登录。')
  }
  if (!response.ok) {
    throw new JxjyFetchError(`请求失败（HTTP ${response.status}）`)
  }
  return await response.text()
}

/**
 * 解析 yxlearning 首页或学习页里的课程统计。
 *
 * ## 页面在客户端渲染
 *
 * `my/learning` 的 HTML 是空壳，数据靠接口拿。
 * 所以这里只做「兜底」：从 HTML 里找能看到的数字。
 *
 * 真正的数据接口在 `my-learning.ts` 里调。
 */
export function parseLearningHint(html: string): {
  title: string
  hasLogin: boolean
} {
  const title = /<title>([^<]*)<\/title>/i.exec(html)?.[1]?.trim() ?? ''
  const hasLogin = !/登录|login/i.test(title)
  return { title, hasLogin }
}


/**
 * 从年度完成情况页面里抓 staffId。
 *
 * ## 为什么从页面上抓
 *
 * printPDFForXJBT.gson 的 extraStr 参数要 {y:年份,s:<staffId>}，
 * 但登录接口不返回 staffId —— 它只出现在页面的链接参数里：
 *
 *     window.open("/common/printImgWH.shtml?staffId=84c38cbc-...")
 *
 * ## 为什么不缓存
 *
 * 换账号就变了。每次下载现抓一次，代价只有一次 HTTP 请求。
 */
export async function fetchStaffId(session: JxjySession): Promise<string> {
  const html = await fetchJxjyPage(session, '/staff/query/forwardToYearComplete.shtml')
  const match = /staffId=([0-9a-f-]{36})/i.exec(html)
  if (match === null) {
    throw new JxjyFetchError('没能从页面上读到 staffId。')
  }
  return match[1]!
}

/**
 * 下载某一年的继续教育证书。
 *
 * ## ⚠️ 响应是 PDF 二进制，但 Content-Type 写着 text/html
 *
 * 服务端返回的 header 是 	ext/html;charset=utf-8，内容却是
 * %PDF-1.4 开头的 PDF。所以**必须用 rrayBuffer() 读** ——
 * 用 	ext() 会把二进制当 UTF-8 解码，文件直接坏掉（踩过）。
 *
 * @param session 登录会话
 * @param staffId 学员 ID（etchStaffId 拿）
 * @param year    年度
 * @returns PDF 字节
 */
export async function downloadCertificate(
  session: JxjySession,
  staffId: string,
  year: number,
): Promise<Buffer> {
  const payload = JSON.stringify({ y: year, s: staffId })
  const extraStr = Buffer.from(payload, 'utf8').toString('base64')

  const url = JXJY_API
    + '/common/printPDFForXJBT.gson?extraStr='
    + encodeURIComponent(extraStr)

  const response = await fetch(url, {
    headers: {
      'user-agent': USER_AGENT,
      referer: JXJY_API + '/staff/query/forwardToYearComplete.shtml',
      cookie: 'JSESSIONID=' + session.jsessionid,
      accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    },
    redirect: 'manual',
  })

  if (response.status === 302) {
    throw new JxjyFetchError('登录已过期，请重新登录。')
  }
  if (!response.ok) {
    throw new JxjyFetchError('下载 ' + String(year) + ' 年证书失败（HTTP ' + String(response.status) + '）')
  }

  const buffer = Buffer.from(await response.arrayBuffer())

  /* 校验确实是 PDF */
  if (buffer.subarray(0, 5).toString('latin1') !== '%PDF-') {
    throw new JxjyFetchError(String(year) + ' 年的证书不是有效 PDF（可能是权限不足）')
  }
  return buffer
}
