/**
 * 小石工账号的凭据存储。
 *
 * ## 和会话分开存
 *
 * ```
 * xsg-session.json     登录令牌（退出时清掉）
 * xsg-credentials.json 账号密码（退出时保留，供下次预填）
 * ```
 *
 * ## 为什么现在才加
 *
 * 之前只会话没有凭据 —— 退出后 `clearXsgSession()` 把整个文件删掉，
 * 账号密码一起没了，下次得重新输。
 *
 * 照 `yiban-credentials.ts` 的结构来（同样的位置、同样的权限、
 * 同样的原子写入），不混在一起是因为「清了会话不等于要清凭据」。
 */

import { chmod, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, resolve } from 'node:path'

const CREDENTIALS_FILE = 'xsg-credentials.json'
const MAX_FIELD_LENGTH = 512

/** 与其它凭据文件一致的 Profile 解析：DSH_PROFILE_DIR 优先。 */
function resolveProfileDir(): string {
  const injected = process.env.DSH_PROFILE_DIR
  if (typeof injected === 'string' && injected.trim() !== '') return resolve(injected.trim())
  const base = resolve(homedir(), '.dsh', 'profiles')
  const looksDesktop = /desktop/i.test(process.execPath) || process.versions.electron !== undefined
  return resolve(base, looksDesktop ? 'desktop' : 'web')
}

export function xsgCredentialsPath(profileDir?: string): string {
  return resolve(profileDir ?? resolveProfileDir(), CREDENTIALS_FILE)
}

export type XsgCredentials = {
  username: string
  password: string
}

/** 存盘结构（带版本号，将来改格式好识别）。 */
type Stored = {
  version: 1
  credentials: XsgCredentials
  updatedAt: string
}

function cleanField(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const text = value.trim()
  if (text === '' || text.length > MAX_FIELD_LENGTH) return undefined
  /* 换行会让 JSON 写出可疑内容 */
  if (/[\r\n]/.test(text)) return undefined
  return text
}

/** 解析凭据；结构不对就当没有，而不是抛错让上层崩。 */
export function parseXsgCredentials(value: unknown): XsgCredentials | undefined {
  if (value === null || typeof value !== 'object') return undefined
  const record = value as Record<string, unknown>
  const inner = record['credentials']
  if (inner === null || typeof inner !== 'object') return undefined
  const fields = inner as Record<string, unknown>

  const username = cleanField(fields['username'])
  const password = typeof fields['password'] === 'string' && fields['password'].length <= MAX_FIELD_LENGTH
    ? fields['password']
    : undefined

  if (username === undefined || password === undefined || password === '') return undefined
  return { username, password }
}

/** 原子写 JSON（先写临时文件再 rename，避免写到一半断电留个坏文件）。 */
async function writeJsonAtomic(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const temp = `${path}.${process.pid}.tmp`
  await writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
  await rename(temp, path)
  /* 仅本人可读 —— 里面有密码 */
  await chmod(path, 0o600).catch(() => { /* Windows 上不生效，忽略 */ })
}

/** 读已保存的凭据。 */
export async function readXsgCredentials(
  path = xsgCredentialsPath(),
): Promise<{ credentials: XsgCredentials, updatedAt: string } | undefined> {
  try {
    const raw = await readFile(path, 'utf8')
    const parsed = parseXsgCredentials(JSON.parse(raw) as unknown)
    if (parsed === undefined) return undefined
    const record = JSON.parse(raw) as Record<string, unknown>
    const updatedAt = typeof record['updatedAt'] === 'string' ? record['updatedAt'] : ''
    return { credentials: parsed, updatedAt }
  } catch {
    return undefined
  }
}

/** 保存凭据。 */
export async function writeXsgCredentials(
  credentials: XsgCredentials,
  path = xsgCredentialsPath(),
): Promise<void> {
  const stored: Stored = {
    version: 1,
    credentials: { username: credentials.username, password: credentials.password },
    updatedAt: new Date().toISOString(),
  }
  await writeJsonAtomic(path, stored)
}

/** 清除凭据（用户在界面上明确要求「忘掉账号」时才调）。 */
export async function clearXsgCredentials(path = xsgCredentialsPath()): Promise<void> {
  await unlink(path).catch(() => { /* 本来就不存在 */ })
}
