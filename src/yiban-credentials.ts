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
