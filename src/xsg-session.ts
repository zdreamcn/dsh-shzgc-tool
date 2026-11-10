/**
 * 小石工账号 token 的持久化存储 —— Host 端。
 *
 * ## 为什么 token 存在 Host，而不是浏览器
 *
 * 这是「凭据不出 Host」原则的直接延伸，和 `jw-credentials.ts`、
 * `yiban-credentials.ts` 一致：
 *
 *   · 浏览器 localStorage 同源其他脚本可读，插件也跑在页面里
 *   · Host 是 Node 进程，写盘 + 仅本机接口暴露，攻击面小得多
 *   · 前端只需要知道「登着谁、能管哪些班」，**根本用不到 token**
 *
 * 所以：Host 拿 token → 存文件 → 之后每次请求云端时自动加
 * `Authorization: Bearer`。浏览器永远看不到它。
 *
 * ## 存在哪
 *
 * 跟随 Profile 目录（和教务凭据同一个地方），换端口、重启都还在。
 * 文件权限 0o600（Windows 上无意义，Linux 上生效）。
 *
 * ## 兼容性与容错
 *
 * 文件损坏、字段缺失一律当作「没登录」——
 * 让用户重新登录，而不是抛异常把整个状态接口搞挂。
 */
import { randomUUID } from 'node:crypto'
import { chmod, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { resolveProfileDir } from './jw-credentials.ts'

export const XSG_SESSION_FILE = '.dsh-xiaoshigong-session.json'
export const XSG_SESSION_VERSION = 1

/** token 最长多少 —— JWT 正常 200~800 字符，留足余量。 */
const MAX_TOKEN_LENGTH = 4096

export type XsgSession = {
  token: string
  username: string
  displayName: string
  role: string
  /** 被授权的班级名。管理员为空数组（表示不受限）。 */
  classes: string[]
  /**
   * 登录那一刻是否还没改初始密码。
   *
   * 只用于**云端连不上时的兜底**；平时以云端返回的实时状态为准。
   * 不存这个字段的话，离线时会误判成「已改过密码」，
   * 前端就不再展示改密入口，而请求全被 403 —— 比显示旧值更糟。
   */
  mustChangePassword?: boolean
  /** 本地登录时刻，界面上显示"已登录"时用。 */
  loggedInAt: string
}

type StoredSession = XsgSession & { version: number }

/** 会话文件路径：跟随当前运行的 Profile。 */
export function xsgSessionPath(profileDir?: string): string {
  return resolve(profileDir ?? resolveProfileDir(), XSG_SESSION_FILE)
}

function cleanText(value: unknown, max = 256): string {
  if (typeof value !== 'string') return ''
  const text = value.trim()
  if (text === '' || text.length > max) return ''
  // 换行是可疑输入（会污染 JSON/日志），直接丢
  if (/[\r\n]/.test(text)) return ''
  return text
}

/**
 * 读会话。没有、损坏、字段不全都返回 undefined。
 *
 * **不抛异常**：状态接口靠它决定"登录了没"，
 * 一个坏文件不该让整个界面报 500。
 */
export async function readXsgSession(path = xsgSessionPath()): Promise<XsgSession | undefined> {
  try {
    const raw = await readFile(path, 'utf8')
    const parsed = JSON.parse(raw) as unknown
    if (parsed === null || typeof parsed !== 'object') return undefined
    const record = parsed as Record<string, unknown>
    const token = cleanText(record.token, MAX_TOKEN_LENGTH)
    if (token === '') return undefined
    return {
      token,
      username: cleanText(record.username, 64),
      displayName: cleanText(record.displayName, 64),
      role: cleanText(record.role, 16),
      classes: Array.isArray(record.classes)
        ? record.classes.map(item => cleanText(item, 64)).filter(item => item !== '')
        : [],
      loggedInAt: cleanText(record.loggedInAt, 40),
      mustChangePassword: record.mustChangePassword === true,
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    // 文件损坏：当作没登录，让用户重新登录
    return undefined
  }
}

/** 临时文件路径。前缀放在目标目录下，避免 Windows 对 `..` 开头的名字拒绝 rename。 */
function temporaryPath(path: string): string {
  return join(dirname(path), `.dsh-tmp-${process.pid}-${randomUUID()}.json`)
}

/** 串行化写入，避免并发登录互相覆盖。 */
let writeQueue: Promise<void> = Promise.resolve()

/** 落位：优先 rename（原子），Windows 上被占用时退化为直接覆盖写。 */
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
    // 连临时文件都写不了，只剩直接写目标文件
  }
  try {
    await unlink(temporary).catch(() => { /* 可能已不存在 */ })
  } finally {
    await writeFile(path, content, 'utf8')
  }
}

/** 保存会话（登录成功后调）。 */
export function writeXsgSession(session: XsgSession, path = xsgSessionPath()): Promise<void> {
  const stored: StoredSession = { version: XSG_SESSION_VERSION, ...session }
  const content = JSON.stringify(stored, null, 2)
  writeQueue = writeQueue.then(async () => {
    const temporary = temporaryPath(path)
    await writeFile(temporary, content, 'utf8')
    await chmod(temporary, 0o600).catch(() => { /* Windows 上无意义 */ })
    await replaceFile(temporary, path, content)
  }).catch(() => { /* 队列里某次失败不能卡住后续写入 */ })
  return writeQueue
}

/** 清除会话（退出登录）。清不掉也不报错 —— 下次读不到一样是未登录。 */
export async function clearXsgSession(path = xsgSessionPath()): Promise<void> {
  try {
    await unlink(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
    /* 其它错误忽略：反正下次读不到就是未登录 */
  }
}
