/**
 * 扫码绑定 ima：起一个受控的 Chrome/Edge，老师在里面登录，我们从网络响应里抓 token。
 *
 * ## 关键发现：ima 不用 cookie 存登录态
 *
 * 一开始按 ikevss 的思路去读 `Network.getAllCookies`，永远是空的 ——
 * 因为 ima 网页端**根本不把 token 写在 cookie 里**。它登录成功后把 token
 * 存进 `localStorage['ima-universal-local-storage-accountInfo']`，
 * 发请求时才自己拼出 `x-ima-cookie` 请求头。
 *
 * 所以改盯**网络响应**：登录成功时前端一定会调
 *
 *     POST /cgi-bin/auth_login/login
 *     → { token, refresh_token, user_id, token_valid_time, refresh_token_valid_time }
 *
 * 这三个值 + 设备标识（GUID / QIMEI）就够拼出完整的 `x-ima-cookie` 了。
 *
 * ## 为什么不自己实现微信扫码
 *
 * 扫码换 `code` 需要把应用注册到微信开放平台（`auth_appid` 是 ima 自己的），
 * 我们拿不到那个资质。让老师在真实浏览器里正常登录、我们旁听响应，
 * 是唯一可行的路。
 *
 * ## 安全
 *
 * · 用临时 profile 目录，登录完就删
 * · 端口只监听 127.0.0.1
 * · 拿到的 token 立刻返回给浏览器端存 localStorage，**Host 不落盘**
 */
import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

/** 调试端口。 */
const DEBUG_PORT = 9333

/** 老师登录的入口。 */
const IMA_URL = 'https://ima.qq.com'

/** 等老师扫码的最长时间。 */
const WAIT_TIMEOUT_MS = 5 * 60 * 1000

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

function tempProfileDir(): string {
  return path.join(os.tmpdir(), `dsh-ima-bind-${Date.now().toString(36)}`)
}

const sleep = (ms: number): Promise<void> =>
  new Promise(resolve => { setTimeout(resolve, ms) })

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

/** CDP 会话。 */
class CdpSession {
  private socket: WebSocket
  private nextId = 0
  private pending = new Map<number, (value: unknown) => void>()
  /** 网络事件回调。 */
  private listeners: ((method: string, params: Record<string, unknown>) => void)[] = []

  /**
   * 建会话。**必须等 `open` 事件** —— Node 的 WebSocket 是异步连接的，
   * 直接 send 会抛 `Sent before connected.`（踩过）。
   */
  static connect(url: string): Promise<CdpSession> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(url)
      const timer = setTimeout(() => {
        reject(new Error('连接浏览器调试端口超时。'))
      }, 10_000)
      socket.addEventListener('open', () => {
        clearTimeout(timer)
        resolve(new CdpSession(socket))
      })
      socket.addEventListener('error', () => {
        clearTimeout(timer)
        reject(new Error('连接浏览器调试端口失败。'))
      })
    })
  }

  private constructor(socket: WebSocket) {
    this.socket = socket
    this.socket.addEventListener('message', event => {
      let message: { id?: number; method?: string; params?: Record<string, unknown> }
      try {
        message = JSON.parse(String(event.data)) as typeof message
      } catch {
        return
      }
      if (typeof message.id === 'number') {
        const callback = this.pending.get(message.id)
        if (callback !== undefined) {
          this.pending.delete(message.id)
          callback(message)
        }
        return
      }
      if (typeof message.method === 'string') {
        for (const listener of this.listeners) {
          listener(message.method, message.params ?? {})
        }
      }
    })
  }

  /** 订阅网络事件。 */
  onEvent(listener: (method: string, params: Record<string, unknown>) => void): void {
    this.listeners.push(listener)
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

/** 从 `auth_login/login` 响应里拿到的登录信息。 */
type LoginTokens = {
  userId: string
  token: string
  refreshToken: string
}

/**
 * 起浏览器、等老师扫码、抓登录响应。
 *
 * @return 拼好的 `x-ima-cookie` 字符串
 */
export async function bindByBrowser(input: {
  warn: (message: string) => void
}): Promise<string> {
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
      // ⚠️ URL 必须是**最后一个**参数
      IMA_URL,
    ], { stdio: 'ignore' })

    let exited = false
    child.on('exit', code => {
      exited = true
      input.warn(`绑定用的浏览器退出（code=${String(code)}）`)
    })

    // 等调试端口
    let target: { webSocketDebuggerUrl?: string } | undefined
    for (let attempt = 0; attempt < 40; attempt += 1) {
      await sleep(500)
      if (exited) {
        throw new Error('浏览器启动后立刻退出了。请确认 Chrome/Edge 能正常打开。')
      }
      try {
        const list = await getJson(`http://127.0.0.1:${DEBUG_PORT}/json/list`, 2000) as
          { type: string; webSocketDebuggerUrl?: string; url?: string }[]
        target = list.find(item => item.type === 'page' && (item.url ?? '').includes('ima.qq.com'))
          ?? list.find(item => item.type === 'page')
        if (target?.webSocketDebuggerUrl !== undefined) break
      } catch {
        // 浏览器还没起来
      }
    }
    if (target?.webSocketDebuggerUrl === undefined) {
      throw new Error('浏览器没有正常启动（调试端口连不上）。请重试。')
    }

    session = await CdpSession.connect(target.webSocketDebuggerUrl)
    await session.send('Network.enable')

    /*
     * 监听登录响应。
     *
     * ima 登录成功会调 `POST /cgi-bin/auth_login/login`，响应体里带
     * `token` / `refresh_token` / `user_id`。
     */
    let login: LoginTokens | undefined
    let loginRequestId = ''

    session.onEvent((method, params) => {
      if (method === 'Network.responseReceived') {
        const response = params['response'] as { url?: string } | undefined
        const url = response?.url ?? ''
        if (url.includes('/cgi-bin/auth_login/login')) {
          loginRequestId = String(params['requestId'] ?? '')
        }
      }
    })

    // 轮询：一旦捕获到登录请求，就读它的响应体
    const deadline = Date.now() + WAIT_TIMEOUT_MS
    while (Date.now() < deadline) {
      if (loginRequestId !== '') {
        const bodyResult = await session.send('Network.getResponseBody', {
          requestId: loginRequestId,
        }) as { result?: { body?: string } }
        const body = bodyResult.result?.body ?? ''
        if (body.includes('"token"')) {
          try {
            const parsed = JSON.parse(body) as {
              user_id?: string
              token?: string
              refresh_token?: string
            }
            if (
              typeof parsed.user_id === 'string' && parsed.user_id !== ''
              && typeof parsed.token === 'string' && parsed.token !== ''
              && typeof parsed.refresh_token === 'string' && parsed.refresh_token !== ''
            ) {
              login = {
                userId: parsed.user_id,
                token: parsed.token,
                refreshToken: parsed.refresh_token,
              }
              break
            }
          } catch {
            // 响应体不是 JSON，继续等下一次
          }
        }
        loginRequestId = ''
      }
      await sleep(1000)
    }

    if (login === undefined) {
      throw new Error('等待扫码超时。请重新点击绑定按钮再试一次。')
    }

    /*
     * 拿设备标识（GUID / QIMEI）。
     *
     * 这两个在**登录前**就已经写进 cookie 了（实测），所以这时读得到。
     * 读不到就现生成 —— 服务端只把它们当客户端指纹，不校验。
     */
    const cookieResult = await session.send('Network.getAllCookies') as {
      result?: { cookies?: { name: string; value: string; domain: string }[] }
    }
    const cookies = cookieResult.result?.cookies ?? []
    const guid = cookies.find(c => c.name === 'IMA-GUID')?.value
      ?? `guid-${randomUUID().replace(/-/g, '')}`
    const qimei = cookies.find(c => c.name === 'IMA-Q36')?.value ?? guid

    return buildCookie({
      userId: login.userId,
      token: login.token,
      refreshToken: login.refreshToken,
      guid,
      qimei,
    })
  } finally {
    session?.close()
    try {
      child?.kill()
    } catch {
      // 忽略
    }
    await sleep(800)
    try {
      fs.rmSync(profile, { recursive: true, force: true })
    } catch (error) {
      input.warn(`清理临时浏览器目录失败：${error instanceof Error ? error.message : error}`)
    }
  }
}

/**
 * 拼出 ima 要求的 `x-ima-cookie`。
 *
 * ⚠️ `IMA-IUA` 的值里含**分号**（User-Agent），必须换成逗号 ——
 * 否则整串 cookie 会被切断，服务端返回「参数错误」（踩过）。
 */
export function buildCookie(input: {
  userId: string
  token: string
  refreshToken: string
  guid: string
  qimei: string
  userAgent?: string
}): string {
  const ua = (input.userAgent
    ?? 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
    + '(KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36').replace(/;/g, ',')
  return [
    'PLATFORM=H5',
    'CLIENT-TYPE=256053',
    'WEB-VERSION=999.999.999',
    `IMA-GUID=${input.guid}`,
    `IMA-Q36=${input.qimei}`,
    `IMA-IUA=${ua}`,
    `IMA-UID=${input.userId}`,
    `IMA-TOKEN=${input.token}`,
    `IMA-REFRESH-TOKEN=${input.refreshToken}`,
    'UID-TYPE=2',
    'TOKEN-TYPE=14',
  ].join('; ')
}
