/**
 * 请假审批系统（易班 yiban.shzvce.cn）登录。
 *
 * 流程与学校前端 loginsso.js 完全一致：
 *   1. GET  /gaut/logininit  → RSA 公钥（module 十六进制、empoent 十六进制）
 *   2. GET  /gaut/captcha    → 图形验证码（与 JSESSIONID 绑定）
 *   3. POST /gaut/loginsso   → username/password 用 RSA 加密 + captcha 明文
 *
 * 两个必须照抄的细节：
 *   - **裸 RSA，无填充**。学校用的是 BigInt 版 RSA.js，对明文分块做
 *     powMod 后直接转十六进制，不是 PKCS#1。用 Node 的 publicEncrypt
 *     会加上随机填充，服务器解不出来，必须自己算模幂。
 *   - 加密前先 encodeURIComponent，与前端 `encryptedString(m, encodeURIComponent(...))` 一致。
 *
 * 验证码判定在服务端（实测：不带 captcha 字段也返回「验证码错误」），
 * 所以这里必须让用户真的看图输入，无法绕过。
 */
import { randomUUID } from 'node:crypto'

/** 学校登录接口基址。 */
const BASE = 'https://yiban.shzvce.cn/gaut'

/**
 * 请求超时（毫秒）。
 *
 * ## 为什么需要

 * 没有超时的话，易班服务器一旦卡住，请求会无限挂起 ——
 * 前端按钮一直显示「登录中…」，用户以为「点了没反应」（踩过）。
 */
const TIMEOUT_FAST_MS = 15_000

/** 与前端一致的请求头：服务端会看 X-Requested-With。 */
const AJAX_HEADERS: Readonly<Record<string, string>> = {
  'X-Requested-With': 'XMLHttpRequest',
  Accept: 'application/json, text/javascript, */*; q=0.01',
}

/** 一次登录会话：验证码与这个 JSESSIONID 绑定。 */
export type LoginSession = {
  /** 会话标识，客户端拿着它来换验证码、提交登录。 */
  id: string
  /** 服务端下发的 Cookie（含 JSESSIONID）。 */
  cookie: string
  createdAt: number
}

/** 内存里保存的登录会话；进程重启即失效（重登一次即可，无需持久化）。 */
const sessions = new Map<string, LoginSession>()
/** 上限：防止长时间运行堆积。 */
const MAX_SESSIONS = 200

function rememberSession(session: LoginSession): void {
  sessions.set(session.id, session)
  if (sessions.size <= MAX_SESSIONS) return
  // 超限时淘汰最早的
  const oldest = [...sessions.values()].sort((a, b) => a.createdAt - b.createdAt)[0]
  if (oldest !== undefined) sessions.delete(oldest.id)
}

/** 取一个登录会话；过期（10 分钟）视为不存在。 */
export function getLoginSession(id: string): LoginSession | undefined {
  const session = sessions.get(id)
  if (session === undefined) return undefined
  if (Date.now() - session.createdAt > 10 * 60 * 1000) {
    sessions.delete(id)
    return undefined
  }
  return session
}

/** 把 Set-Cookie 响应头收成一条 Cookie 字符串。 */
function collectCookie(headers: Headers): string {
  // Node 18+ 的 fetch 提供 getSetCookie；没有时退回 get
  const list = typeof headers.getSetCookie === 'function'
    ? headers.getSetCookie()
    : [headers.get('set-cookie') ?? ''].filter(text => text !== '')
  return list.map(item => item.split(';')[0]!.trim()).filter(text => text !== '').join('; ')
}

/** 合并新旧 Cookie：同名覆盖，保留旧的其它项。 */
function mergeCookie(previous: string, next: string): string {
  const map = new Map<string, string>()
  for (const part of `${previous}; ${next}`.split(';')) {
    const text = part.trim()
    if (text === '') continue
    const index = text.indexOf('=')
    if (index <= 0) continue
    map.set(text.slice(0, index), text.slice(index + 1))
  }
  return [...map].map(([key, value]) => `${key}=${value}`).join('; ')
}

/**
 * 裸 RSA 加密，**完全照抄学校的 RSA.js**。
 *
 * 这里踩过一个坑：直接对整个明文做一次 powMod 得到的密文与浏览器不同，
 * 服务器解不出来。原因是 RSA.js 会分块：
 *
 *   chunkSize = 2 * biHighIndex(m)     // 1024 位模数 → 127，不是 128
 *   明文按 UTF-16 低字节拆成数组，补 0 到 chunkSize 的整数倍
 *   每 chunkSize 个字节组成一个 BigInt（小端，每 2 字节一个 digit）
 *   逐块 powMod，每块输出十六进制，块间用空格连接
 *
 * 学校只支持短账号密码（远小于一块），但为了与前端逐字节一致，
 * 分块与补零必须照做。
 */
export function rsaRawEncrypt(plain: string, modulusHex: string, exponentHex: string): string {
  const m = BigInt(`0x${modulusHex}`)
  const e = BigInt(`0x${exponentHex}`)

  // 与 biHighIndex 等价：最高非零 digit 的下标。digit 是 16 位。
  const hexDigits = modulusHex.replace(/^0+/, '')
  const bits = hexDigits.length * 4
  // digit 数 = ceil(bits / 16)，biHighIndex = digit 数 - 1
  const digits = Math.ceil(bits / 16)
  const highIndex = digits - 1
  const chunkSize = 2 * highIndex

  // 明文按 UTF-16 低字节拆开（RSA.js 用 charCodeAt 的低 8 位）
  const codes: number[] = []
  for (let index = 0; index < plain.length; index += 1) codes.push(plain.charCodeAt(index) & 0xff)
  // 补 0 到 chunkSize 的整数倍
  while (codes.length % chunkSize !== 0) codes.push(0)

  const parts: string[] = []
  for (let offset = 0; offset < codes.length; offset += chunkSize) {
    // 小端拼成 BigInt：每 2 字节一个 digit，低位在前
    let value = 0n
    for (let cursor = offset + chunkSize - 1; cursor >= offset; cursor -= 1) {
      value = (value << 8n) | BigInt(codes[cursor]!)
    }
    // 逐块模幂
    let result = 1n
    let base = value % m
    let exp = e
    while (exp > 0n) {
      if ((exp & 1n) === 1n) result = (result * base) % m
      base = (base * base) % m
      exp >>= 1n
    }
    parts.push(result.toString(16).padStart(modulusHex.length, '0'))
  }
  return parts.join(' ')
}

/** 取 RSA 公钥。 */
async function fetchPublicKey(cookie: string): Promise<{ modulus: string; exponent: string; cookie: string }> {
  const response = await fetch(`${BASE}/logininit?t=${Date.now()}`, {
      signal: AbortSignal.timeout(TIMEOUT_FAST_MS),
    headers: { ...AJAX_HEADERS, ...(cookie === '' ? {} : { Cookie: cookie }) },
  })
  if (!response.ok) throw new Error(`获取公钥失败（${response.status}）`)
  const data = await response.json() as { module?: unknown; empoent?: unknown }
  const modulus = typeof data.module === 'string' ? data.module : ''
  const exponent = typeof data.empoent === 'string' ? data.empoent : ''
  if (modulus === '' || exponent === '') throw new Error('公钥格式异常')
  return { modulus, exponent, cookie: mergeCookie(cookie, collectCookie(response.headers)) }
}

export type CaptchaResult = {
  sessionId: string
  /** data:image/jpeg;base64,... 直接给 <img src> 用。 */
  image: string
}

/**
 * 开始一次登录：取验证码图片。
 *
 * 每次都新建会话（新的 JSESSIONID），保证图片与后续提交严格配对 ——
 * 验证码是绑定 session 的，混用会导致「明明填对了却说错误」。
 */
export async function startLogin(): Promise<CaptchaResult> {
  // 先访问登录页拿到初始 JSESSIONID（部分部署要求先有页面会话）
  let cookie = ''
  try {
    const page = await fetch(`${BASE}/html/loginsso.html`, {
      headers: { Accept: 'text/html' },
      signal: AbortSignal.timeout(TIMEOUT_FAST_MS),
    })
    cookie = collectCookie(page.headers)
  } catch {
    // 拿不到页面也不致命，直接试验证码接口
  }
  const key = await fetchPublicKey(cookie)
  cookie = key.cookie

  const response = await fetch(`${BASE}/captcha?t=${Date.now()}`, {
    headers: { ...AJAX_HEADERS, ...(cookie === '' ? {} : { Cookie: cookie }) },
    signal: AbortSignal.timeout(TIMEOUT_FAST_MS),
  })
  if (!response.ok) throw new Error(`获取验证码失败（${response.status}）`)
  cookie = mergeCookie(cookie, collectCookie(response.headers))
  const bytes = Buffer.from(await response.arrayBuffer())
  if (bytes.length === 0) throw new Error('验证码图片为空')

  const sessionId = randomUUID()
  rememberSession({ id: sessionId, cookie, createdAt: Date.now() })
  return {
    sessionId,
    image: `data:image/jpeg;base64,${bytes.toString('base64')}`,
  }
}

/**
 * 在同一会话里换一张验证码。
 *
 * 保留原 JSESSIONID：服务端把验证码存在这个 session 里，换图会覆盖旧值，
 * 所以换图后旧验证码自动失效，不会出现「填了上一张的码」的混淆。
 */
export async function refreshCaptcha(sessionId: string): Promise<CaptchaResult> {
  const session = getLoginSession(sessionId)
  if (session === undefined) throw new Error('登录会话已过期，请重新打开登录窗口。')
  const response = await fetch(`${BASE}/captcha?t=${Date.now()}`, {
    headers: { ...AJAX_HEADERS, Cookie: session.cookie },
  })
  if (!response.ok) throw new Error(`获取验证码失败（${response.status}）`)
  session.cookie = mergeCookie(session.cookie, collectCookie(response.headers))
  const bytes = Buffer.from(await response.arrayBuffer())
  if (bytes.length === 0) throw new Error('验证码图片为空')
  return {
    sessionId,
    image: `data:image/jpeg;base64,${bytes.toString('base64')}`,
  }
}

export type LoginResult =
  | { ok: true; cookie: string }
  | { ok: false; error: string }

/**
 * 提交登录。
 *
 * 失败原因直接采用服务端返回的 msg（如「您输入的验证码错误！」），
 * 让用户知道是验证码错还是账号密码错，而不是笼统的「登录失败」。
 */
export async function submitLogin(
  sessionId: string,
  username: string,
  password: string,
  captcha: string,
): Promise<LoginResult> {
  const session = getLoginSession(sessionId)
  if (session === undefined) return { ok: false, error: '登录会话已过期，请重新打开登录窗口。' }
  if (username.trim() === '') return { ok: false, error: '请输入用户名。' }
  if (password === '') return { ok: false, error: '请输入密码。' }
  if (captcha.trim().length < 4) return { ok: false, error: '请输入 4 位验证码。' }

  // 每次登录都要用最新的公钥，避免复用旧 key 失效
  const key = await fetchPublicKey(session.cookie)
  session.cookie = key.cookie
  // 与前端一致：先 encodeURIComponent 再加密
  const encryptedUser = rsaRawEncrypt(encodeURIComponent(username), key.modulus, key.exponent)
  const encryptedPass = rsaRawEncrypt(encodeURIComponent(password), key.modulus, key.exponent)

  const body = new URLSearchParams({
    username: encryptedUser,
    password: encryptedPass,
    captcha: captcha.trim(),
  })
  const response = await fetch(`${BASE}/loginsso?redirectURL=`, {
    signal: AbortSignal.timeout(30_000),
    method: 'POST',
    headers: {
      ...AJAX_HEADERS,
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      Origin: 'https://yiban.shzvce.cn',
      Referer: `${BASE}/html/loginsso.html`,
      Cookie: session.cookie,
    },
    body: body.toString(),
  })
  if (!response.ok) return { ok: false, error: `登录请求失败（${response.status}）` }
  let payload: { code?: unknown; msg?: unknown; data?: unknown } = {}
  try {
    payload = await response.json() as typeof payload
  } catch {
    return { ok: false, error: '登录响应格式异常，请稍后重试。' }
  }
  if (payload.code === 0) {
    const cookie = mergeCookie(session.cookie, collectCookie(response.headers))
    // 登录成功后这个会话就不再需要，避免残留
    sessions.delete(sessionId)
    return { ok: true, cookie }
  }
  const message = typeof payload.msg === 'string' && payload.msg !== '' ? payload.msg : '登录失败，请检查账号密码与验证码。'
  return { ok: false, error: message }
}
