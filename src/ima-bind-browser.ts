/**
 * 扫码绑定 ima：起一个受控的 Chrome/Edge，老师在里面登录，我们从 CDP 读 cookie。
 *
 * ## 为什么不自己实现微信扫码
 *
 * 微信扫码换 `code` 需要把应用注册到微信开放平台（`auth_appid` 是 ima 自己的）。
 * 我们拿不到那个资质。
 *
 * 所以换个思路：**让老师在一个真实的浏览器窗口里正常登录 ima**，
 * 登录成功后我们从浏览器里把 cookie 取出来。
 *
 * ## 为什么用 CDP 而不是读 Chrome 的 cookie 数据库
 *
 * Chrome 的 `Cookies` SQLite 文件被加密（Windows 上是 DPAPI），而且浏览器
 * 运行时会锁文件。CDP 是官方调试协议，拿到的就是当前会话的真实 cookie，
 * 也是 ikevss/dsh-ima 验证过可行的路径。
 *
 * ## 流程
 *
 *     ① 起一个**独立的**浏览器 profile（不碰老师日常浏览器的数据）
 *     ② 打开 https://ima.qq.com
 *     ③ 老师微信扫码登录
 *     ④ 我们轮询 `Network.getAllCookies`，一旦出现 `IMA-TOKEN` 就收工
 *     ⑤ 关掉这个浏览器
 *
 * 整个流程老师只做一件事：**扫码**。
 *
 * ## 安全
 *
 * · 用的是临时 profile 目录，登录完就删
 * · 端口只监听 127.0.0.1
 * · 拿到的 cookie 立刻返回给浏览器端存 localStorage，**Host 不落盘**
 */
import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

/** 调试端口。挑一个不常用的，避免和老师的调试工具冲突。 */
const DEBUG_PORT = 9333

/** 老师登录的入口。 */
const IMA_URL = 'https://ima.qq.com'

/** 等老师扫码的最长时间。 */
const WAIT_TIMEOUT_MS = 3 * 60 * 1000

/** 轮询间隔。 */
const POLL_INTERVAL_MS = 1500

/** 找本机的 Chrome / Edge。 */
const BROWSER_CANDIDATES = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  path.join(os.homedir(), 'AppData', 'Local', 'Google', 'Chrome', 'Application', 'chrome.exe'),
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
]

export function findBrowser(): string | null {
  for (const candidate of BROWSER_CANDIDATES) {
    try {
      if (fs.existsSync(candidate)) return candidate
    } catch {
      // 继续找下一个
    }
  }
  return null
}

/** 临时 profile 目录（登录完删除）。 */
function tempProfileDir(): string {
  return path.join(os.tmpdir(), `dsh-ima-bind-${Date.now().toString(36)}`)
}

const sleep = (ms: number): Promise<void> =>
  new Promise(resolve => { setTimeout(resolve, ms) })

/** 读一个 127.0.0.1 上的 JSON 接口。 */
function getJson(url: string, timeoutMs: number): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const request = http.get(url, response => {
      let body = ''
      response.on('data', chunk => { body += chunk })
      response.on('end', () => {
        try {
          resolve(JSON.parse(body))
        } catch (error) {
          reject(error)
        }
      })
    })
    request.on('error', reject)
    request.setTimeout(timeoutMs, () => { request.destroy(new Error('timeout')) })
  })
}

/** 极简 CDP 客户端。 */
class CdpSession {
  private socket: WebSocket
  private nextId = 0
  private pending = new Map<number, (value: unknown) => void>()

  constructor(socket: WebSocket) {
    this.socket = socket
    this.socket.addEventListener('message', event => {
      let message: { id?: number }
      try {
        message = JSON.parse(String(event.data)) as { id?: number }
      } catch {
        return
      }
      if (typeof message.id === 'number') {
        const callback = this.pending.get(message.id)
        if (callback !== undefined) {
          this.pending.delete(message.id)
          callback(message)
        }
      }
    })
  }

  send(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const id = ++this.nextId
      const timer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id)
          reject(new Error(`CDP 超时：${method}`))
        }
      }, 15_000)
      this.pending.set(id, value => { clearTimeout(timer); resolve(value) })
      this.socket.send(JSON.stringify({ id, method, params }))
    })
  }

  close(): void {
    try {
      this.socket.close()
    } catch {
      // 忽略
    }
  }
}

type CdpCookie = {
  name: string
  value: string
  domain: string
}

/**
 * 起浏览器、等老师登录、读 cookie。
 *
 * @return ima 需要的 cookie 字段；老师没登录就返回空对象
 */
export async function bindByBrowser(input: {
  /** 日志输出（用 host 的 logger）。 */
  warn: (message: string) => void
}): Promise<Record<string, string>> {
  const browser = findBrowser()
  if (browser === null) {
    throw new Error('没有找到 Chrome 或 Edge。请先安装其中一个浏览器再试。')
  }

  const profile = tempProfileDir()
  let child: ChildProcess | undefined
  let session: CdpSession | undefined

  try {
    child = spawn(browser, [
      `--remote-debugging-port=${DEBUG_PORT}`,
      `--user-data-dir=${profile}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-features=Translate',
      IMA_URL,
    ], { detached: false, stdio: 'ignore' })

    // 等调试端口起来
    let target: { webSocketDebuggerUrl?: string } | undefined
    for (let attempt = 0; attempt < 40; attempt += 1) {
      await sleep(500)
      try {
        const list = await getJson(`http://127.0.0.1:${DEBUG_PORT}/json/list`, 2000) as
          { type: string; webSocketDebuggerUrl?: string; url?: string }[]
        target = list.find(item => item.type === 'page' && (item.url ?? '').includes('ima.qq.com'))
          ?? list.find(item => item.type === 'page')
        if (target?.webSocketDebuggerUrl !== undefined) break
      } catch {
        // 浏览器还没起来，继续等
      }
    }
    if (target?.webSocketDebuggerUrl === undefined) {
      throw new Error('浏览器没有正常启动，请重试。')
    }

    session = new CdpSession(new WebSocket(target.webSocketDebuggerUrl))
    await session.send('Network.enable')

    // 轮询 cookie，直到出现 IMA-TOKEN
    const deadline = Date.now() + WAIT_TIMEOUT_MS
    while (Date.now() < deadline) {
      const result = await session.send('Network.getAllCookies') as {
        cookies?: CdpCookie[]
      }
      const cookies = result.cookies ?? []
      const fields = collectImaFields(cookies)
      if (fields['IMA-TOKEN'] !== undefined) {
        return fields
      }
      await sleep(POLL_INTERVAL_MS)
    }

    throw new Error('等待扫码超时。请重新点击绑定按钮再试一次。')
  } finally {
    session?.close()
    try {
      child?.kill()
    } catch {
      // 忽略
    }
    // 等进程退出再删目录，否则 Windows 上会占用失败
    await sleep(800)
    try {
      fs.rmSync(profile, { recursive: true, force: true })
    } catch (error) {
      input.warn(`清理临时浏览器目录失败：${error instanceof Error ? error.message : error}`)
    }
  }
}

/**
 * 从 CDP 拿到的 cookie 列表里挑出 ima 需要的字段。
 *
 * ima 的 `x-ima-cookie` 需要这 11 个键，我们按顺序拼成后端能解析的形式。
 */
function collectImaFields(cookies: CdpCookie[]): Record<string, string> {
  const fields: Record<string, string> = {}
  for (const cookie of cookies) {
    if (!cookie.domain.includes('ima.qq.com')) continue
    fields[cookie.name] = cookie.value
  }
  return fields
}
