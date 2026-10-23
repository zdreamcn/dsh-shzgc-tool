/**
 * 教务会话（Cookie）的持久化存储 —— Host 端。
 *
 * 目的：像浏览器一样「登录一次，重启后仍是登录态」。
 * 启动时不立刻用账号密码登录，而是先拿这里存下的 Cookie 去教务验一下：
 *   - 还有效 → 直接复用，完全不触发登录
 *   - 已失效（教务重启/超时/改密码）→ 才回落到账号密码登录
 *
 * 安全：
 *   - 只存 Cookie（JSESSIONID + route），不含账号密码；
 *   - 文件权限 0o600，与凭据文件同目录；
 *   - 写盘用临时文件 + rename，避免半截文件；
 *   - 内容损坏一律当作「没有会话」，退回正常登录，不让用户卡住。
 */
import { randomUUID } from 'node:crypto'
import { chmod, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { jwCredentialsPath } from './jw-credentials.ts'

export const JW_SESSION_FILE = '.dsh-jw-session.json'
export const JW_SESSION_VERSION = 1

export type JwStoredSession = {
  /** 登录用的账号，用于校验这份会话属于谁。 */
  username: string
  /** Cookie 键值对。 */
  cookies: Record<string, string>
  /** 保存时间，用于过期提示与排错。 */
  savedAt: string
}

/** 会话文件与凭据文件放同一目录，跟随当前 Profile。 */
export function jwSessionPath(profileDir?: string): string {
  return resolve(dirname(jwCredentialsPath(profileDir)), JW_SESSION_FILE)
}

function cleanCookies(value: unknown): Record<string, string> | undefined {
  if (value === null || typeof value !== 'object') return undefined
  const out: Record<string, string> = {}
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    const name = key.trim()
    if (name === '' || /[\r\n;]/.test(name)) continue
    if (typeof raw !== 'string' || raw === '' || /[\r\n]/.test(raw)) continue
    out[name] = raw
  }
  return Object.keys(out).length === 0 ? undefined : out
}

export async function readJwSession(path = jwSessionPath()): Promise<JwStoredSession | undefined> {
  try {
    const parsed = JSON.parse(await readFile(path, 'utf8')) as unknown
    if (parsed === null || typeof parsed !== 'object') return undefined
    const record = parsed as Record<string, unknown>
    const cookies = cleanCookies(record.cookies)
    if (cookies === undefined) return undefined
    const username = typeof record.username === 'string' ? record.username.trim() : ''
    if (username === '') return undefined
    return {
      username,
      cookies,
      savedAt: typeof record.savedAt === 'string' ? record.savedAt : '',
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    // 文件损坏当作没有会话，走正常登录，不让用户卡住。
    return undefined
  }
}

function temporaryPath(path: string): string {
  return join(dirname(path), `.${basename(path)}.${process.pid}.${randomUUID()}.tmp`)
}

let writeQueue: Promise<void> = Promise.resolve()

export async function writeJwSession(
  username: string,
  cookies: Record<string, string>,
  path = jwSessionPath(),
): Promise<void> {
  const cleaned = cleanCookies(cookies)
  if (cleaned === undefined || username.trim() === '') return
  const stored = {
    version: JW_SESSION_VERSION,
    username: username.trim(),
    cookies: cleaned,
    savedAt: new Date().toISOString(),
  }
  writeQueue = writeQueue.then(async () => {
    await mkdir(dirname(path), { recursive: true })
    const temporary = temporaryPath(path)
    await writeFile(temporary, `${JSON.stringify(stored, null, 2)}\n`, 'utf8')
    try { await chmod(temporary, 0o600) } catch { /* Windows 上无意义，忽略 */ }
    await rename(temporary, path)
  })
  await writeQueue
}

export async function clearJwSession(path = jwSessionPath()): Promise<void> {
  writeQueue = writeQueue.then(async () => {
    try {
      await unlink(path)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  })
  await writeQueue
}
