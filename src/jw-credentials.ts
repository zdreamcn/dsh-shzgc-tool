/**
 * 本校（教务平台）账号密码的持久化存储 —— Host 端。
 *
 * 为什么放 Host 而不是浏览器：
 * - 教务登录要拿 Cookie 会话，密码不该下发到页面；
 * - 浏览器 localStorage 同源其它脚本可读，写盘 + 仅本机接口暴露更可控；
 * - 后续「教师工作」会加很多教务功能，都从这里取同一份凭据。
 *
 * 存储位置跟随 Profile（与服务偏好同目录），换端口或重启都还在。
 * 文件权限收到 0o600，只允许当前用户读取。
 */
import { randomUUID } from 'node:crypto'
import { chmod, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'

export const JW_CREDENTIALS_FILE = '.dsh-jw-credentials.json'
export const JW_CREDENTIALS_VERSION = 1
/** 账号/密码长度上限，避免异常输入撑爆磁盘或日志。 */
export const MAX_JW_FIELD_LENGTH = 200

export type JwCredentials = {
  username: string
  password: string
}

type StoredJwCredentials = {
  version: number
  username: string
  password: string
  updatedAt: string
}

export type StoredJwCredentialsResult = JwCredentials & { exists: boolean; updatedAt: string }

/**
 * 解析当前运行所在的 Profile 目录。
 *
 * 优先级：
 *   1. DSH_PROFILE_DIR —— 宿主注入的权威值，运行在哪个 profile 就用哪个
 *   2. 按可执行文件名推断：DSH Desktop 跑在 profiles/desktop，Web 跑在 profiles/web
 *   3. 最后才退回 profiles/desktop
 *
 * 之前写死回退到 'web'，导致 Desktop 版读到的是 Web 版那份凭据，
 * 表现为「设置里明明登录过，却像换了账号」。
 */
export function resolveProfileDir(): string {
  const injected = process.env.DSH_PROFILE_DIR
  if (typeof injected === 'string' && injected.trim() !== '') return resolve(injected.trim())
  const base = resolve(homedir(), '.dsh', 'profiles')
  // 桌面版与 Web 版可能共用同一个配置根，靠 profile 名区分。
  const looksDesktop = /desktop/i.test(process.execPath) || process.versions.electron !== undefined
  return resolve(base, looksDesktop ? 'desktop' : 'web')
}

/** 凭据文件路径：跟随当前运行的 Profile。 */
export function jwCredentialsPath(profileDir?: string): string {
  return resolve(profileDir ?? resolveProfileDir(), JW_CREDENTIALS_FILE)
}

function cleanField(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const text = value.trim()
  if (text === '' || text.length > MAX_JW_FIELD_LENGTH) return undefined
  // 换行会被写进 JSON 时转义，但仍是可疑输入，直接拒绝更安全。
  if (/[\r\n]/.test(text)) return undefined
  return text
}

/** 校验来自 HTTP 的凭据写入请求。 */
export function parseJwCredentials(value: unknown): JwCredentials | undefined {
  if (value === null || typeof value !== 'object') return undefined
  const record = value as Record<string, unknown>
  const username = cleanField(record.username)
  // 密码不做 trim 之外的清洗：它可能含空格或特殊字符，但同样拒绝换行。
  const rawPassword = typeof record.password === 'string' ? record.password : undefined
  if (rawPassword === undefined || rawPassword === '' || rawPassword.length > MAX_JW_FIELD_LENGTH) return undefined
  if (/[\r\n]/.test(rawPassword)) return undefined
  if (username === undefined) return undefined
  return { username, password: rawPassword }
}

export async function readJwCredentials(path = jwCredentialsPath()): Promise<StoredJwCredentialsResult | undefined> {
  try {
    const parsed = JSON.parse(await readFile(path, 'utf8')) as unknown
    if (parsed === null || typeof parsed !== 'object') return undefined
    const record = parsed as Record<string, unknown>
    const credentials = parseJwCredentials(record)
    if (credentials === undefined) return undefined
    return {
      ...credentials,
      exists: true,
      updatedAt: typeof record.updatedAt === 'string' ? record.updatedAt : '',
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    // 文件损坏时当作未配置，让用户重新填，而不是崩掉整个设置页。
    return undefined
  }
}

function temporaryPath(path: string): string {
  return join(dirname(path), `.${basename(path)}.${process.pid}.${randomUUID()}.tmp`)
}

// 串行化写入，避免并发保存互相覆盖。
let writeQueue: Promise<void> = Promise.resolve()

export async function writeJwCredentials(credentials: JwCredentials, path = jwCredentialsPath()): Promise<void> {
  const stored: StoredJwCredentials = {
    version: JW_CREDENTIALS_VERSION,
    username: credentials.username,
    password: credentials.password,
    updatedAt: new Date().toISOString(),
  }
  writeQueue = writeQueue.then(async () => {
    await mkdir(dirname(path), { recursive: true })
    const temporary = temporaryPath(path)
    await writeFile(temporary, `${JSON.stringify(stored, null, 2)}\n`, 'utf8')
    // 先收紧权限再落位，避免短暂出现可被其他用户读取的窗口。
    try { await chmod(temporary, 0o600) } catch { /* Windows 上无意义，忽略 */ }
    await rename(temporary, path)
  })
  await writeQueue
}

export async function clearJwCredentials(path = jwCredentialsPath()): Promise<void> {
  writeQueue = writeQueue.then(async () => {
    try {
      await unlink(path)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  })
  await writeQueue
}
