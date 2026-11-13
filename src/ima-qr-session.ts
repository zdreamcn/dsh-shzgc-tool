/**
 * 扫码绑定 ima：**headless 浏览器**，二维码直接截出来显示在小石工页面上。
 *
 * ## 为什么是 headless
 *
 * 用户要求：「浏览器不显示」，老师只看我们页面上的二维码。
 *
 * 实测 headless（`--headless=new`）能完整渲染 ima 登录页并出二维码，
 * 截 416×224 就是一张干净的二维码 PNG。
 *
 * ## 流程
 *
 *     ① 起 headless Chrome/Edge，打开 ima 登录页
 *     ② 找到 `#login-qrcode-frame` 的矩形，Page.captureScreenshot 截出来
 *     ③ 返回 base64 给前端显示
 *     ④ 同时监听 `POST /cgi-bin/auth_login/login` 的响应
 *     ⑤ 老师扫码 → 捕获 token → 拼出 `x-ima-cookie` → 关闭浏览器
 *
 * ## 为什么不用纯 iframe（不启浏览器）
 *
 * 试过：微信的 `qrconnect` 能在我们页面里 iframe 显示二维码，
 * postMessage 也会发 `wxQRcodeReady` / `wxReady`，但扫码成功后的 `code`
 * 走的是 `redirect_uri`（ima 自己的域名），父页面跨域拿不到。
 * 所以还是得有个受控浏览器来旁听 `auth_login`。
 *
 * ## 会话管理
 *
 * 老师可能点好几次「绑定」。每个绑定流程是一个 `QrSession`，
 * 用随机 id 区分；同一时间可以有多个，各自独立。
 * 超过 5 分钟没扫就自动回收，避免僵尸浏览器累积。
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

const IMA_URL = 'https://ima.qq.com'

/** 找本机的 Chrome / Edge。 */
const BROWSER_CANDIDATES = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  path.join(os.homedir(), 'AppData', 'Local', 'Google', 'Chrome', 'Application', 'chrome.exe'),
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
]

/** 一个绑定会话最多活多久。 */
const SESSION_TTL_MS = 5 * 60 * 1000

/** 等二维码出现的最长时间。 */
const QR_READY_TIMEOUT_MS = 25_000

export function findBrowser(): string | null {
  for (const candidate of BROWSER_CANDIDATES) {
    try {
      if (fs.existsSync(candidate)) return candidate
    } catch {
      // 继续找
    }
  }
  return null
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

/** 极简 CDP 客户端。 */
class CdpSession {
  private socket: WebSocket
  private nextId = 0
  private pending = new Map<number, (value: unknown) => void>()
  private listeners: ((method: string, params: Record<string, unknown>) => void)[] = []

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
        for (const listener of this.listeners) listener(message.method, message.params ?? {})
      }
    })
  }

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
      }, 20_000)
      this.pending.set(id, value => { clearTimeout(timer); resolve(value) })
      this.socket.send(JSON.stringify({ id, method, params }))
    })
  }

  /** 在页面里执行 JS，返回值。 */
  async evaluate(expression: string): Promise<unknown> {
    const result = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    }) as { result?: { result?: { value?: unknown } } }
    return result.result?.result?.value
  }

  close(): void {
    try {
      this.socket.close()
    } catch {
      // 忽略
    }
  }
}

/** 绑定会话状态。 */
export type QrStatus = 'waiting' | 'success' | 'failed' | 'expired'

/** 一个进行中的扫码绑定。 */
export class QrSession {
  readonly id = randomUUID()
  readonly createdAt = Date.now()
  status: QrStatus = 'waiting'
  /** 拼好的 `x-ima-cookie`（成功后才有）。 */
  cookie = ''
  /** 失败原因。 */
  error = ''
  /** 二维码 PNG 的 base64（不含 data: 前缀）。 */
  qrBase64 = ''

  private child: ChildProcess | undefined
  private cdp: CdpSession | undefined
  private profileDir = ''
  private pollTimer: ReturnType<typeof setInterval> | undefined
  private disposed = false
  private loginRequestId = ''

  isExpired(): boolean {
    return Date.now() - this.createdAt > SESSION_TTL_MS
  }

  /**
   * 起 headless 浏览器、截二维码、开始监听登录。
   *
   * @param port 调试端口（每个会话一个，避免冲突）
   * @param warn 日志
   */
  async start(port: number, warn: (message: string) => void): Promise<void> {
    const browser = findBrowser()
    if (browser === null) {
      throw new Error('没有找到 Chrome 或 Edge。请先安装其中一个浏览器再试。')
    }
    this.profileDir = path.join(os.tmpdir(), `dsh-ima-qr-${this.id.slice(0, 8)}`)

    this.child = spawn(browser, [
      // headless：老师看不到任何窗口
      '--headless=new',
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${this.profileDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-gpu',
      '--window-size=1200,900',
      '--lang=zh-CN',
      IMA_URL,
    ], { stdio: 'ignore' })

    this.child.on('exit', code => {
      if (!this.disposed && this.status === 'waiting') {
        this.status = 'failed'
        this.error = `浏览器意外退出（code=${String(code)}）`
        warn(this.error)
      }
    })

    // 等调试端口
    let target: { webSocketDebuggerUrl?: string } | undefined
    for (let attempt = 0; attempt < 40; attempt += 1) {
      await sleep(400)
      if (this.status !== 'waiting') return
      try {
        const list = await getJson(`http://127.0.0.1:${port}/json/list`, 2000) as
          { type: string; webSocketDebuggerUrl?: string }[]
        target = list.find(item => item.type === 'page')
        if (target?.webSocketDebuggerUrl !== undefined) break
      } catch {
        // 还没起来
      }
    }
    if (target?.webSocketDebuggerUrl === undefined) {
      throw new Error('浏览器没有正常启动（调试端口连不上）。请重试。')
    }

    this.cdp = await CdpSession.connect(target.webSocketDebuggerUrl)
    await this.cdp.send('Network.enable')
    await this.cdp.send('Page.enable')

    // 监听登录响应
    this.cdp.onEvent((method, params) => {
      if (method === 'Network.responseReceived') {
        const response = params['response'] as { url?: string } | undefined
        if ((response?.url ?? '').includes('/cgi-bin/auth_login/login')) {
          this.loginRequestId = String(params['requestId'] ?? '')
        }
      }
    })

    // 立刻开始轮询登录状态（和截二维码并行）
    this.pollTimer = setInterval(() => { void this.tick() }, 1200)

    // 等二维码出现
    await this.captureQr()
  }

  /** 截二维码。等它渲染出来，最多 25 秒。 */
  private async captureQr(): Promise<void> {
    const cdp = this.cdp
    if (cdp === undefined) return

    /*
     * ⚠️ 不能一看到 iframe 就截图 —— 它先显示一个加载动画（转圈），
     * 二维码要再等 1~3 秒才出来。直接截会截到那个圈（踩过：
     * 用户看到的是"一直转圈"的图）。
     *
     * 判据：父页面里 `[class*="loginQrcodeLoading"]` 消失 = 二维码渲染完成。
     * 这个 class 是 ima 登录页自己的加载态标记。
     */
    const deadline = Date.now() + QR_READY_TIMEOUT_MS
    while (Date.now() < deadline) {
      const stateRaw = await cdp.evaluate(`(() => {
        const frame = document.querySelector('#login-qrcode-frame')
        if (frame === null) return JSON.stringify({ ready: false, why: 'no-frame' })
        const rect = frame.getBoundingClientRect()
        if (rect.width < 100 || rect.height < 100) {
          return JSON.stringify({ ready: false, why: 'too-small' })
        }
        // 还在转圈就别截
        const loading = document.querySelector('[class*="loginQrcodeLoading"]')
        if (loading !== null) return JSON.stringify({ ready: false, why: 'loading' })
        return JSON.stringify({
          ready: true,
          x: rect.x, y: rect.y, w: rect.width, h: rect.height,
        })
      })()`)

      if (typeof stateRaw === 'string' && stateRaw !== '') {
        const state = JSON.parse(stateRaw) as {
          ready: boolean
          x?: number
          y?: number
          w?: number
          h?: number
        }
        if (state.ready && state.x !== undefined && state.y !== undefined
          && state.w !== undefined && state.h !== undefined) {
          // 再多等一拍，让二维码图片完全画出来
          await sleep(400)
          const shot = await cdp.send('Page.captureScreenshot', {
            format: 'png',
            clip: { x: state.x, y: state.y, width: state.w, height: state.h, scale: 2 },
          }) as { result?: { data?: string } }
          const data = shot.result?.data
          if (data !== undefined && data !== '') {
            this.qrBase64 = data
            return
          }
        }
      }
      await sleep(500)
    }
    throw new Error('二维码加载超时，请重试。')
  }

  /** 每次轮询：检查登录是否完成。 */
  private async tick(): Promise<void> {
    const cdp = this.cdp
    if (cdp === undefined || this.status !== 'waiting') return

    if (this.isExpired()) {
      this.status = 'expired'
      this.error = '二维码已过期，请重新点击绑定。'
      await this.dispose()
      return
    }

    if (this.loginRequestId === '') return
    const requestId = this.loginRequestId
    this.loginRequestId = ''

    try {
      const bodyResult = await cdp.send('Network.getResponseBody', { requestId }) as
        { result?: { body?: string } }
      const body = bodyResult.result?.body ?? ''
      if (!body.includes('"token"')) return

      const parsed = JSON.parse(body) as {
        user_id?: string
        token?: string
        refresh_token?: string
      }
      if (
        typeof parsed.user_id !== 'string' || parsed.user_id === ''
        || typeof parsed.token !== 'string' || parsed.token === ''
        || typeof parsed.refresh_token !== 'string' || parsed.refresh_token === ''
      ) {
        return
      }

      // 设备标识在登录前的 cookie 里就有；拿不到就现生成
      const cookieResult = await cdp.send('Network.getAllCookies') as {
        result?: { cookies?: { name: string; value: string }[] }
      }
      const cookies = cookieResult.result?.cookies ?? []
      const guid = cookies.find(c => c.name === 'IMA-GUID')?.value
        ?? `guid-${randomUUID().replace(/-/g, '')}`
      const qimei = cookies.find(c => c.name === 'IMA-Q36')?.value ?? guid

      this.cookie = buildCookie({
        userId: parsed.user_id,
        token: parsed.token,
        refreshToken: parsed.refresh_token,
        guid,
        qimei,
      })
      this.status = 'success'
      await this.dispose()
    } catch {
      // 读不到响应体就算了，下一轮再试
    }
  }

  /** 关浏览器、清临时目录。 */
  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    if (this.pollTimer !== undefined) {
      clearInterval(this.pollTimer)
      this.pollTimer = undefined
    }
    this.cdp?.close()
    try {
      this.child?.kill()
    } catch {
      // 忽略
    }
    await sleep(600)
    try {
      fs.rmSync(this.profileDir, { recursive: true, force: true })
    } catch {
      // 临时目录删不掉不影响功能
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
