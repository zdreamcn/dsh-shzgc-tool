/**
 * 教务系统（正方）数据客户端 —— Host 端。
 *
 * 只做「登录态 + 数据接口」，不解析页面结构（除登录页取 csrftoken 这一必要步骤）。
 * 与 jw-api/jwclient.py 同一套协议，已在 Node 侧实测跑通：
 *
 *   1. GET  登录页            → 取 id="csrftoken" 隐藏域
 *   2. GET  login_getPublicKey → 拿本次会话的 RSA 公钥（每次会话都不同，不可缓存）
 *   3. POST login_slogin       → 302（成功）；失败会 200 回页面并在 id="tips" 里给中文原因
 *   4. GET  login_slogin(再跟一次) → 302 到 index_initMenu，此时会话才真正建立
 *   5. GET  index_initMenu?jsdm=js → 切到教师角色
 *
 * 注意：正方登录成功后第一次 302 的 Location 仍是登录页，必须再请求一次才会跳到工作台。
 * 这一点在 HAR 里同样可见（index 10 → 11 → 12），漏掉就会误判成「密码错误」。
 */
import { randomInt } from 'node:crypto'
import https from 'node:https'

export const JW_BASE = 'https://jw.shzvce.cn:6081'
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36'

/** 当前学年的推算基准：9 月以后算新学年。 */
export function currentTermAcademic(now = new Date()): { xnm: string; xqm: string } {
  const year = now.getFullYear()
  const month = now.getMonth() + 1
  // 正方学期码：3 = 第1学期（秋季），12 = 第2学期（春季），16 = 第3学期（短学期）
  return month >= 8
    ? { xnm: String(year), xqm: '3' }
    : { xnm: String(year - 1), xqm: '12' }
}

/** 学年学期选项，全部来自教务页面 select，不做本地拼装。 */
export type TermOption = {
  /** 提交用的码，如 2026 / 3。 */
  value: string
  /** 服务端给的显示名，如「2026-2027」「1」。 */
  label: string
  /** 服务端标记为当前项。 */
  selected: boolean
}

type FetchResult = {
  status: number
  location: string | undefined
  body: string
}

/** 会话 Cookie 容器。正方靠 JSESSIONID + route 两个 cookie 维持会话。 */
export class CookieJar {  private readonly map = new Map<string, string>()

  absorb(setCookie: readonly string[] | undefined): void {
    for (const raw of setCookie ?? []) {
      const [pair] = raw.split(';')
      const index = pair.indexOf('=')
      if (index <= 0) continue
      this.map.set(pair.slice(0, index).trim(), pair.slice(index + 1).trim())
    }
  }

  header(): string {
    return [...this.map].map(([k, v]) => `${k}=${v}`).join('; ')
  }

  get size(): number {
    return this.map.size
  }

  clear(): void {
    this.map.clear()
  }

  /** 导出为可持久化的纯对象，用于「重启后保持登录」。 */
  toJSON(): Record<string, string> {
    return Object.fromEntries(this.map)
  }

  /** 从磁盘恢复 Cookie。丢弃空值，避免写出无效头。 */
  restore(data: Record<string, string> | undefined): void {
    this.map.clear()
    for (const [key, value] of Object.entries(data ?? {})) {
      if (key.trim() === '' || typeof value !== 'string' || value === '') continue
      this.map.set(key.trim(), value)
    }
  }
}

/**
 * 手工 https 请求。
 *
 * 不用全局 fetch：校内服务器证书不受信任（rejectUnauthorized 需关闭），
 * 且需要精确拿到 302 的 Location 与 Set-Cookie，不能自动跟随重定向。
 */
/**
 * 默认请求超时。
 *
 * 教务的班级列表在不加学院/专业过滤时会全表扫描，实测 2025-2026 学年
 * 需要 20 秒以上（浏览器能出数据是因为它不限时）。这里给足 60 秒，
 * 宁可多等，也不要在用户看来「明明有数据却说超时」。
 */
const DEFAULT_TIMEOUT_MS = 60_000

function httpRequest(url: string, options: {
  method?: string
  headers?: Record<string, string>
  body?: string
  jar?: CookieJar
  timeoutMs?: number
} = {}): Promise<FetchResult> {
  const { method = 'GET', headers = {}, body, jar, timeoutMs = DEFAULT_TIMEOUT_MS } = options
  return new Promise((resolve, reject) => {
    const target = new URL(url)
    const cookie = jar !== undefined && jar.size > 0 ? jar.header() : ''
    const req = https.request({
      hostname: target.hostname,
      port: target.port,
      path: target.pathname + target.search,
      method,
      rejectUnauthorized: false,
      headers: {
        'User-Agent': UA,
        'Accept-Language': 'zh-CN,zh;q=0.9',
        ...(cookie === '' ? {} : { Cookie: cookie }),
        ...headers,
      },
    }, res => {
      const chunks: Buffer[] = []
      res.on('data', (chunk: Buffer) => chunks.push(chunk))
      res.on('end', () => {
        jar?.absorb(res.headers['set-cookie'])
        resolve({
          status: res.statusCode ?? 0,
          location: res.headers.location,
          body: Buffer.concat(chunks).toString('utf8'),
        })
      })
    })
    req.setTimeout(timeoutMs, () => {
      /*
       * 超时信息要说清「为什么慢、怎么办」，而不是只报「响应超时」。
       * 班级列表在只按学年学期查询时是全表扫描，加上学院或专业会明显变快。
       */
      req.destroy(new Error(
        `教务系统响应超时（已等待 ${Math.round(timeoutMs / 1000)} 秒）。`
        + '该条件下数据量较大，可再选上「学院」或「专业」缩小范围后重试。',
      ))
    })
    req.on('error', reject)
    if (body !== undefined) req.write(body)
    req.end()
  })
}

/**
 * 表单编码（标准 application/x-www-form-urlencoded）。
 *
 * 所有值都必须完整百分号编码 —— 曾经为了迁就 jqGrid 的
 * `queryModel.sortName=+`，把 `+` 保留成字面量，结果**登录直接坏掉**：
 * RSA 密文是 Base64，字母表里本来就含 `+`，字面量 `+` 到了服务端
 * 会被解码成空格，密文一坏服务端就报「用户名或密码不正确」。
 *
 * 结论：编码函数必须老实遵守标准，个别接口的特殊需求（如 sortName
 * 要发字面量 `+`）在**调用方**单独处理，不能污染全局。
 */
function encodeForm(data: Record<string, string>): string {
  return Object.entries(data)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&')
}

/**
 * RSA 加密，等价前端 rsa.js 的 RSAKey.encrypt + hex2b64。
 *
 * 是 PKCS#1 v1.5 block type 2（随机非零填充），密文长度 = 密钥字节数。
 * 已与 Python 实现和前端 JS 交叉验证一致（1024bit → 128 字节 → Base64 172 字符）。
 */
export function rsaEncrypt(password: string, modulusB64: string, exponentB64: string): string {
  const n = BigInt('0x' + Buffer.from(modulusB64, 'base64').toString('hex'))
  const e = BigInt('0x' + Buffer.from(exponentB64, 'base64').toString('hex'))
  const k = Math.ceil(n.toString(2).length / 8)
  const message = Buffer.from(password, 'utf8')
  if (k < message.length + 11) throw new Error('密码过长，超出 RSA 可加密长度')

  const ps = Buffer.alloc(k - 3 - message.length)
  for (let i = 0; i < ps.length; i += 1) {
    let value = 0
    while (value === 0) value = randomInt(1, 256)
    ps[i] = value
  }
  const block = Buffer.concat([Buffer.from([0, 2]), ps, Buffer.from([0]), message])

  // BigInt 模幂
  let base = BigInt('0x' + block.toString('hex'))
  let result = 1n
  let exp = e
  while (exp > 0n) {
    if (exp & 1n) result = (result * base) % n
    base = (base * base) % n
    exp >>= 1n
  }
  return Buffer.from(result.toString(16).padStart(k * 2, '0'), 'hex').toString('base64')
}

/**
 * 教务会话已失效。
 *
 * 单独一个错误类型，而不是普通 Error —— 上层要靠它区分
 * 「会话过期，可以自动重登」和「密码错/网络故障，重登也没用」。
 * 只有前者才值得自动重试，后者重试只会白白多打几次登录接口。
 */
export class JwSessionExpiredError extends Error {
  constructor(message = '教务会话已失效，请重新登录') {
    super(message)
    this.name = 'JwSessionExpiredError'
  }
}

export class JwClient {
  private readonly jar = new CookieJar()
  private readonly base: string
  private lastOkAt = 0
  /** 上一次的 Cookie 快照，用于判断是否需要回写磁盘。 */
  private cookieSnapshot = ''
  /** Cookie 变化回调：会话层用它把最新 Cookie 回写磁盘。 */
  onCookiesChanged: (() => void) | undefined

  constructor(base = JW_BASE) {
    this.base = base
  }

  /** 记录一次可能改动 Cookie 的响应，变了才通知。 */
  private syncCookies(): void {
    const snapshot = this.jar.header()
    if (snapshot === this.cookieSnapshot) return
    this.cookieSnapshot = snapshot
    this.onCookiesChanged?.()
  }

  /** 登录。失败抛错，错误文案取自服务器返回的 id="tips"。 */
  async login(username: string, password: string): Promise<void> {
    this.jar.clear()

    const page = await httpRequest(`${this.base}/jwglxt/xtgl/login_slogin.html`)
    /*
     * 先看 HTTP 状态码，再看页面里有没有 token。
     *
     * 学校服务器故障时 tengine / SLB 会直接返回 502 / 503 / 504，页面正文
     * 是错误页（没有 csrftoken）。那种情况下报「登录页取不到 csrftoken」
     * 会让人以为是插件解析出 bug，所以这里分开说。
     */
    if (page.status >= 500) {
      throw new Error(`教务服务器返回 ${String(page.status)}，`
        + '通常是学校教务系统正在维护或后端服务不可用，与账号密码无关。请稍后再试。')
    }
    if (page.status >= 400) {
      throw new Error(`教务登录页返回 ${String(page.status)}，请确认能正常打开教务系统首页。`)
    }
    const token = /id="csrftoken"[^>]*value="([^"]+)"/.exec(page.body)
    if (token === null) {
      throw new Error('登录页取不到 csrftoken（页面结构可能已变，'
        + '或教务系统返回了维护页）。请先手动打开一次教务系统确认能正常登录。')
    }
    const csrftoken = token[1]

    // 公钥每次会话都不同，必须现取现用
    const keyRes = await httpRequest(
      `${this.base}/jwglxt/xtgl/login_getPublicKey.html?time=${Date.now()}`,
      { jar: this.jar, headers: { 'X-Requested-With': 'XMLHttpRequest', Referer: `${this.base}/jwglxt/xtgl/login_slogin.html` } },
    )
    let key: { modulus: string; exponent: string }
    try {
      key = JSON.parse(keyRes.body) as { modulus: string; exponent: string }
    } catch {
      throw new Error('取 RSA 公钥失败，教务系统可能不可达')
    }

    const post = await httpRequest(
      `${this.base}/jwglxt/xtgl/login_slogin.html?time=${Date.now()}`,
      {
        method: 'POST',
        jar: this.jar,
        body: encodeForm({
          csrftoken,
          language: 'zh_CN',
          ydType: '',
          yhm: username,
          mm: rsaEncrypt(password, key.modulus, key.exponent),
        }),
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Referer: `${this.base}/jwglxt/xtgl/login_slogin.html`,
        },
      },
    )

    // 成功后 Location 仍指向登录页，必须再跟一次才会跳工作台；
    // 失败则是 200 + 页面内 id="tips" 错误文案。
    if (post.status !== 302) throw new Error(extractTip(post.body) ?? '账号或密码不正确')

    const follow = await httpRequest(`${this.base}/jwglxt/xtgl/login_slogin.html`, {
      jar: this.jar,
      headers: { Referer: `${this.base}/jwglxt/xtgl/login_slogin.html` },
    })
    if (follow.location?.includes('index_initMenu') !== true) {
      throw new Error(extractTip(follow.body) ?? '登录后未能进入工作台，请检查账号权限')
    }
    this.lastOkAt = Date.now()
  }

  /**
   * 切换业务角色。
   *
   * 角色码是上游的 `jsdm`（教师 js / 班主任 bzr / 学生 xs…）。
   * 不同功能要求不同角色：课表要 js，成绩查询要 bzr，
   * 切错了上游既不报错也不给数据（表现为卡到超时）。
   *
   * 这里不把角色码限死在几个枚举上 —— 上游可能给一个账号配
   * 更多角色（如教务管理员），硬编码会让那些账号用不了。
   */
  async useRole(role: string): Promise<void> {
    await httpRequest(`${this.base}/jwglxt/xtgl/index_initMenu.html?jsdm=${encodeURIComponent(role)}&echarts=1`, {
      jar: this.jar,
      headers: { Referer: `${this.base}/jwglxt/xtgl/login_slogin.html` },
    })
  }

  /** 导出当前会话 Cookie，供「重启后保持登录」写盘。 */
  exportCookies(): Record<string, string> {
    return this.jar.toJSON()
  }

  /** 恢复上次保存的 Cookie（不触发登录）。 */
  restoreCookies(cookies: Record<string, string>): void {
    this.jar.restore(cookies)
  }

  /**
   * 用现有 Cookie 探测会话是否仍然有效。
   *
   * 拿一个必须登录才能访问的页面试一次：如果被重定向回 login_slogin，
   * 说明教务那边的会话已经过期（重启、超时、改密码都会导致），
   * 这时才需要走账号密码登录。
   *
   * 注意：这里不能复用 request()，因为它会把失效当异常抛出，
   * 而我们需要的正是「失效」这个布尔结论。
   */
  async isSessionValid(): Promise<boolean> {
    if (this.jar.size === 0) return false
    try {
      const res = await httpRequest(`${this.base}/jwglxt/xtgl/index_initMenu.html?jsdm=js`, {
        jar: this.jar,
        headers: { Referer: `${this.base}/jwglxt/xtgl/login_slogin.html` },
      })
      // 被踢回登录页 = 会话失效
      if (res.location?.includes('login_slogin') === true) return false
      // 正常应停在 initMenu；若返回登录页 HTML 也视为失效
      if (/login_slogin\.html/.test(res.body) && !/initMenu/.test(res.body)) return false
      this.lastOkAt = Date.now()
      this.syncCookies()
      return true
    } catch {
      return false
    }
  }

  /** 通用 GET/POST，供后续任何数据接口复用登录态。 */
  async request(path: string, options: {
    method?: 'GET' | 'POST'
    data?: Record<string, string>
    ajax?: boolean
    referer?: string
    /** 额外请求头（如某些接口要特定的 X-Requested-With）。 */
    headers?: Record<string, string>
  } = {}): Promise<string> {
    const { method = 'GET', data, ajax = false, referer, headers } = options
    const isPost = method === 'POST'
    const res = await httpRequest(
      path.startsWith('http') ? path : `${this.base}${path.startsWith('/') ? '' : '/'}${path}`,
      {
        method,
        jar: this.jar,
        body: isPost ? encodeForm(data ?? {}) : undefined,
        headers: {
          ...(isPost ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
          ...(ajax ? { 'X-Requested-With': 'XMLHttpRequest' } : {}),
          Referer: referer ?? `${this.base}/jwglxt/xtgl/index_initMenu.html?jsdm=js`,
          ...headers,
        },
      },
    )
    if (res.location?.includes('login_slogin') === true) throw new JwSessionExpiredError()
    if (res.body.includes('没有访问权限')) throw new Error('当前教务角色没有该功能的访问权限')
    this.lastOkAt = Date.now()
    // 教务可能在任意响应里刷新 JSESSIONID，变了就回写磁盘，保证重启后仍可复用。
    this.syncCookies()
    return res.body
  }

  async requestJson<T = unknown>(path: string, options: {
    method?: 'GET' | 'POST'
    data?: Record<string, string>
    referer?: string
    /** 额外请求头，合并进 request 的 headers。 */
    headers?: Record<string, string>
  } = {}): Promise<T> {
    const { headers, ...rest } = options
    const text = await this.request(path, { ...rest, ajax: true, headers })
    try {
      return JSON.parse(text) as T
    } catch {
      throw new Error(`教务接口返回的不是 JSON：${text.slice(0, 80)}`)
    }
  }

  get lastSuccessAt(): number {
    return this.lastOkAt
  }
}

/** 从登录失败页里抠出中文原因。 */
export function extractTip(html: string): string | undefined {
  const match = /id="tips"[^>]*>([\s\S]*?)<\/p>/.exec(html)
  if (match === null) return undefined
  const text = match[1].replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').trim()
  return text === '' ? undefined : text
}

// ---------------------------------------------------------------- 课表

export type JwCourseRaw = {
  xnm?: string
  xqm?: string
  kcmc?: string
  kch?: string
  xm?: string
  jsxm?: string
  cdmc?: string
  lh?: string
  xqmc?: string
  xqj?: string
  xqjmc?: string
  jcs?: string
  jc?: string
  zcd?: string
  jxbzc?: string
  jxbmc?: string
  jxb_id?: string
  jxbrs?: string
  xf?: string
  zxs?: string
  kclbmc?: string
}

/** 教师课表原始接口（N2150）。 */
export async function fetchTimetableRaw(
  client: JwClient,
  xnm: string,
  xqm: string,
): Promise<{ kbList?: JwCourseRaw[] }> {
  return client.requestJson<{ kbList?: JwCourseRaw[] }>('/jwglxt/kbcx/jskbcx_cxJsKb1.html', {
    method: 'POST',
    data: {
      xnm,
      xqm,
      kzlx: 'ck',
      djsktkb: '0',
      xsdm: '',
      ccdm: '',
      xsewkbnr: '0',
    },
    referer: `${JW_BASE}/jwglxt/kbcx/jskbcx_cxJskbcxIndex.html?gnmkdm=N2150&layout=default`,
  })
}

/**
 * 学年学期选项与当前选中项，全部取自教务课表页的 select。
 *
 * 不自己拼「2026-2027」这种名字，也不用本地时钟推学年：
 * 服务端在选项上打了 selected="selected"，那就是权威的当前学年学期。
 * 学校若调整了学年学期范围或改名，这里会跟着变。
 */
export async function fetchTermOptions(client: JwClient): Promise<{
  years: TermOption[]
  terms: TermOption[]
  current: { xnm: string; xqm: string }
}> {
  const html = await client.request('/jwglxt/kbcx/jskbcx_cxJskbcxIndex.html?gnmkdm=N2150&layout=default')
  const pick = (id: string): TermOption[] => {
    const block = new RegExp(`<select[^>]*id="${id}"[^>]*>([\\s\\S]*?)</select>`).exec(html)
    if (block === null) return []
    return [...block[1].matchAll(/<option([^>]*)>([\s\S]*?)<\/option>/g)].map(m => {
      const attrs = m[1]
      const value = /value="([^"]*)"/.exec(attrs)?.[1] ?? ''
      return {
        value,
        // 选项文字原样保留，服务端写什么就显示什么
        label: m[2].replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').trim(),
        selected: /selected/.test(attrs),
      }
    })
  }
  const years = pick('xnm')
  const terms = pick('xqm')
  const currentYear = years.find(option => option.selected && option.value !== '')
  const currentTerm = terms.find(option => option.selected && option.value !== '')
  return {
    years,
    terms,
    current: {
      // 服务端没标 selected 时才退回第一个非空项，仍然不靠本地时钟。
      xnm: currentYear?.value ?? years.find(o => o.value !== '')?.value ?? '',
      xqm: currentTerm?.value ?? terms.find(o => o.value !== '')?.value ?? '',
    },
  }
}
