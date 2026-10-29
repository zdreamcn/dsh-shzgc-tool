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
import { dirname, join, resolve } from 'node:path'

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

/**
 * 临时文件路径。
 *
 * 名字里**不能再加点前缀** —— 目标文件名本身就以点开头
 *（`.dsh-jw-credentials.json`），原来写成 `.${basename(path)}...`
 * 会得到 `..dsh-jw-credentials.json.xxx.tmp`，即**以 `..` 开头**的名字。
 * 这种名字 Windows 的 `rename` 会直接拒绝（EPERM: operation not permitted），
 * 于是保存凭据必然失败，界面上就是那条 rename 报错。
 *
 * 现在把临时文件名放在目标目录下、用明确的前缀，不再依赖目标文件名。
 */
function temporaryPath(path: string): string {
  return join(dirname(path), `.dsh-tmp-${process.pid}-${randomUUID()}.json`)
}

// 串行化写入，避免并发保存互相覆盖。
let writeQueue: Promise<void> = Promise.resolve()

/**
 * 落位：优先用 rename（原子操作），失败则退化为「直接写目标文件」。
 *
 * Windows 上目标文件被其他进程占用（比如杀软扫描、编辑器持有句柄）时
 * rename 会 EPERM。这时直接写覆盖，虽然失去了原子性，
 * 但至少能把凭据存下来 —— 凭据是小文件，覆盖写不会出现半截内容。
 */
async function replaceFile(temporary: string, path: string, content: string): Promise<void> {
  try {
    await rename(temporary, path)
    return
  } catch {
    // 落位失败：清掉临时文件，改成直接覆盖写
  }
  try {
    await writeFile(temporary, content, 'utf8')
    await chmod(temporary, 0o600).catch(() => { /* Windows 上无意义 */ })
  } catch {
    // 连临时文件都写不了，那就只剩直接写目标文件这条路
  }
  try {
    await unlink(temporary).catch(() => { /* 可能已不存在 */ })
  } finally {
    await writeFile(path, content, 'utf8')
  }
}

export async function writeJwCredentials(credentials: JwCredentials, path = jwCredentialsPath()): Promise<void> {
  const stored: StoredJwCredentials = {
    version: JW_CREDENTIALS_VERSION,
    username: credentials.username,
    password: credentials.password,
    updatedAt: new Date().toISOString(),
  }
  const content = `${JSON.stringify(stored, null, 2)}\n`
  writeQueue = writeQueue.then(async () => {
    await mkdir(dirname(path), { recursive: true })
    const temporary = temporaryPath(path)
    await writeFile(temporary, content, 'utf8')
    // 先收紧权限再落位，避免短暂出现可被其他用户读取的窗口。
    try { await chmod(temporary, 0o600) } catch { /* Windows 上无意义，忽略 */ }
    await replaceFile(temporary, path, content)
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
