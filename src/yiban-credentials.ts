/**
 * 请假审批系统（易班）的凭据与会话存储。
 *
 * 两件事分开存：
 *   - 凭据（用户名/密码）：供下次登录预填，加密落在本机 Profile 目录，
 *     与教务账号同一套存放位置与权限，不上传、不同步。
 *   - 会话（Cookie）：登录成功后拿到的 JSESSIONID，用于后续请求。
 *     同样只落本机，并记录过期时间，过期就要求重新登录。
 *
 * 为什么不复用 jw-credentials.ts：那个文件是教务系统的结构，
 * 混在一起会让「改了教务密码」误伤请假系统。宁可多一个文件。
 */
import { chmod, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, resolve } from 'node:path'

const CREDENTIALS_FILE = 'yiban-credentials.json'
const SESSION_FILE = 'yiban-session.json'
const MAX_FIELD_LENGTH = 512

/** 与 jw-credentials 一致的 Profile 解析：DSH_PROFILE_DIR 优先。 */
function resolveProfileDir(): string {
  const injected = process.env.DSH_PROFILE_DIR
  if (typeof injected === 'string' && injected.trim() !== '') return resolve(injected.trim())
  const base = resolve(homedir(), '.dsh', 'profiles')
  const looksDesktop = /desktop/i.test(process.execPath) || process.versions.electron !== undefined
  return resolve(base, looksDesktop ? 'desktop' : 'web')
}

export function yibanCredentialsPath(profileDir?: string): string {
  return resolve(profileDir ?? resolveProfileDir(), CREDENTIALS_FILE)
}

export function yibanSessionPath(profileDir?: string): string {
  return resolve(profileDir ?? resolveProfileDir(), SESSION_FILE)
}

export type YibanCredentials = { username: string; password: string }

function cleanField(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const text = value.trim()
  if (text === '' || text.length > MAX_FIELD_LENGTH) return undefined
  // 换行会让 JSON 写出可疑内容，直接拒绝
  if (/[\r\n]/.test(text)) return undefined
  return text
}

/** 解析凭据；结构不对就当作没有，而不是抛错让上层崩。 */
export function parseYibanCredentials(value: unknown): YibanCredentials | undefined {
  if (value === null || typeof value !== 'object') return undefined
  const record = value as Record<string, unknown>
  const username = cleanField(record.username)
  const password = typeof record.password === 'string' && record.password.length <= MAX_FIELD_LENGTH
    ? record.password
    : undefined
  if (username === undefined || password === undefined || password === '') return undefined
  return { username, password }
}

/** 读取已保存的凭据；不存在或损坏都返回 undefined。 */
export async function readYibanCredentials(
  path = yibanCredentialsPath(),
): Promise<{ credentials: YibanCredentials; updatedAt: string } | undefined> {
  try {
    const parsed = JSON.parse(await readFile(path, 'utf8')) as unknown
    if (parsed === null || typeof parsed !== 'object') return undefined
    const record = parsed as Record<string, unknown>
    const credentials = parseYibanCredentials(record.credentials)
    if (credentials === undefined) return undefined
    return {
      credentials,
      updatedAt: typeof record.updatedAt === 'string' ? record.updatedAt : '',
    }
  } catch {
    return undefined
  }
}

/** 原子写入：先写临时文件再 rename，避免写一半留下坏文件。 */
async function writeJsonAtomic(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const temporary = `${path}.${process.pid}.tmp`
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
  await rename(temporary, path)
  // 仅本人可读写：里面是明文密码
  await chmod(path, 0o600).catch(() => { /* Windows 上可能不支持，忽略 */ })
}

/** 保存凭据。 */
export async function writeYibanCredentials(
  credentials: YibanCredentials,
  path = yibanCredentialsPath(),
): Promise<void> {
  const username = cleanField(credentials.username)
  if (username === undefined) throw new Error('用户名无效。')
  if (credentials.password === '' || credentials.password.length > MAX_FIELD_LENGTH) {
    throw new Error('密码无效。')
  }
  await writeJsonAtomic(path, {
    version: 1,
    credentials: { username, password: credentials.password },
    updatedAt: new Date().toISOString(),
  })
}

/** 清除凭据（用户选择「不记住」时用）。 */
export async function clearYibanCredentials(path = yibanCredentialsPath()): Promise<void> {
  await unlink(path).catch(() => { /* 本来就不存在 */ })
}

export type YibanSession = {
  cookie: string
  /** 登录时刻 ISO 字符串。 */
  loggedInAt: string
  /** 用户名，用于界面显示「已登录为谁」。 */
  username: string
}

/** 读取已保存的会话。 */
export async function readYibanSession(
  path = yibanSessionPath(),
): Promise<YibanSession | undefined> {
  try {
    const parsed = JSON.parse(await readFile(path, 'utf8')) as unknown
    if (parsed === null || typeof parsed !== 'object') return undefined
    const record = parsed as Record<string, unknown>
    const cookie = typeof record.cookie === 'string' ? record.cookie : ''
    const loggedInAt = typeof record.loggedInAt === 'string' ? record.loggedInAt : ''
    const username = typeof record.username === 'string' ? record.username : ''
    if (cookie === '' || !/JSESSIONID=/i.test(cookie)) return undefined
    return { cookie, loggedInAt, username }
  } catch {
    return undefined
  }
}

/** 保存会话。 */
export async function writeYibanSession(
  session: YibanSession,
  path = yibanSessionPath(),
): Promise<void> {
  await writeJsonAtomic(path, { version: 1, ...session })
}

/** 清除会话（退出登录）。 */
export async function clearYibanSession(path = yibanSessionPath()): Promise<void> {
  await unlink(path).catch(() => { /* 本来就不存在 */ })
}

/** 学工系统基址。 */
const LEAVE_BASE = 'https://yiban.shzvce.cn/gxqtxiaoyingyong'

/** 探测结果缓存：避免每次开页面都打一次接口。 */
let probeCache: { at: number; alive: boolean } | undefined
/** 探测结果保留多久。太短就没意义，太长会误报。 */
const PROBE_TTL_MS = 60 * 1000

/**
 * 真正去服务器问一次「这个会话还活着吗」。
 *
 * ## 为什么需要
 *
 * 之前 `loggedIn` 只看本地文件在不在（`session !== undefined`），
 * 于是会出现「页面上方显示已登录、下方列表报会话已过期」——
 * 两个判断依据不同，用户完全不知道该信哪个。
 *
 * 现在改成实测：拿会话 Cookie 打一次院系字典（最小的那个接口），
 * 被退回登录页就是死了。
 *
 * ## 为什么不用自动重新登录
 *
 * 正方教务不需要验证码，所以 `jw-session` 能在后台静默重登；
 * 易班登录**必须人工输入验证码**，做不到静默重登。
 * 所以这里只负责「诚实报告状态」，让界面弹登录框让用户填一次。
 *
 * 探测失败（网络异常等）**不算会话失效**，避免把网络问题误判成掉线。
 */
export async function probeYibanSessionAlive(cookie: string): Promise<boolean> {
  if (probeCache !== undefined && Date.now() - probeCache.at < PROBE_TTL_MS) {
    return probeCache.alive
  }
  let alive = true
  try {
    const response = await fetch(`${LEAVE_BASE}/framegxqt/getGxqtDeptAllForStu.do`, {
      method: 'POST',
      headers: {
        Accept: 'application/json, text/javascript, */*; q=0.01',
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        Cookie: cookie,
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36',
      },
      body: '',
    })
    // 被重定向到 SSO 登录页 = 会话死了
    if (response.status >= 300 && response.status < 400) {
      alive = false
    } else if (response.ok) {
      const text = await response.text()
      // 吐登录页，或者 JSON 里 code=301，都算过期
      if (/统一身份认证登录/.test(text) || /loginssopage/.test(text)) {
        alive = false
      } else {
        try {
          const payload = JSON.parse(text) as { code?: unknown }
          if (String(payload.code) === '301') alive = false
        } catch {
          // 不是 JSON 但也没登录页特征：当作活着，交给具体接口去报错
        }
      }
    }
  } catch {
    // 网络异常不判死，避免误报
    return true
  }
  probeCache = { at: Date.now(), alive }
  return alive
}

/** 会话变化后清掉探测缓存（登录、登出、切换账号时用）。 */
export function invalidateYibanProbe(): void {
  probeCache = undefined
}
