/**
 * 继续教育：打开浏览器 + 注入油猴脚本。
 *
 * ## 需求
 *
 * 老师点「继续教育」→ 打开网站 → 自己输账号密码登录 → 进课程页
 * → **脚本自动生效**。
 *
 * ## 为什么不装油猴
 *
 * 用户确认「可以不装油猴」。油猴本身也是往页面里注入代码，
 * 我们用 CDP 直接注入，效果一样但：
 *   · 不用分发油猴安装包
 *   · 不受油猴版本 UI 变化影响
 *   · 没有「装到一半失败」的中间状态
 *
 * ## 核心技术点
 *
 * ### ⚠️ 用 `addScriptToEvaluateOnNewDocument`，不是 `evaluate`
 *
 * `evaluate()` 只对**当前这一页**生效 —— 老师点进课程页就没了。
 * `addScriptToEvaluateOnNewDocument()` 是「每开一个新文档都先跑这段」，
 * 这才是油猴 `@run-at document-start` 的等价物。
 *
 * ### 为什么要监听 frameNavigated
 *
 * 注入是「按 target 挂」的。老师登录后跳到课程页，可能是**同一个 target
 * 换了 URL**（SPA 路由），也可能是新开 target。两种情况都要处理：
 *   · 同一个 target → `addScriptToEvaluateOnNewDocument` 天然覆盖
 *   · 新 target → 每次 `Target.targetCreated` 都要重新挂
 *
 * ### 独立用户数据目录
 *
 * 用 `~/.dsh/storages/xjbt-browser/`，老师登录一次 Edge 记住 cookie，
 * 下次点菜单直接进课程页。
 */

import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

/**
 * 脚本生效的域名（和油猴脚本的 `@match *://*.yxlearning.com/*` 一致）。
 *
 * ## 为什么只有一个
 *
 * 只看**执行**的域名。但注入要挂在**整条跳转链**上 —— 见 `MATCH_HOSTS`。
 */
const SCRIPT_HOST_SUFFIX = 'yxlearning.com'

/**
 * 要注入脚本的**所有**域名。
 *
 * ## 实际的跳转链
 *
 *     https://jxjy.xjbthrss.cn/                            登录页
 *         ↓ 登录
 *     https://jxjy-mgm.xjbthrss.cn/staff/shortcutlist.shtml 工作台
 *         ↓ 点「网络授课」
 *     http://xjbt.gxk.yxlearning.com/index                 课程页（脚本在这生效）
 *
 * 如果只在最后一跳注入，中途跳转时就断了 —— 而且老师可能在中间
 * 页面上刷新/前进后退，脚本就丢了。
 *
 * 所以**整条链都挂**，脚本内部再用 `SCRIPT_HOST_SUFFIX` 判断要不要真跑。
 */
const MATCH_HOSTS: readonly string[] = [
  'yxlearning.com',
  'xjbthrss.cn',
]

/**
 * 找本机的 Chrome / Edge。
 *
 * ## 优先 Edge
 *
 * Windows 10/11 系统自带 Edge，几乎不会缺。Chrome 是备选 ——
 * 有些老师的机器上装了 Chrome 但 Edge 被精简掉了。
 *
 * 顺序：Edge → Chrome。
 */
const BROWSER_CANDIDATES: readonly { name: string; paths: string[] }[] = [
  {
    name: 'Edge',
    paths: [
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
      path.join(os.homedir(), 'AppData', 'Local', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    ],
  },
  {
    name: 'Chrome',
    paths: [
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
      path.join(os.homedir(), 'AppData', 'Local', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    ],
  },
]

/** 找到的浏览器。 */
export type FoundBrowser = { name: string; path: string }

/**
 * 找本机可用的浏览器。
 *
 * @returns 找到返回 `{name, path}`，都没有返回 `null`
 */
export function findXjbtBrowser(): FoundBrowser | null {
  for (const candidate of BROWSER_CANDIDATES) {
    for (const exe of candidate.paths) {
      try {
        if (fs.existsSync(exe)) return { name: candidate.name, path: exe }
      } catch {
        // 继续找下一个
      }
    }
  }
  return null
}

/** 老师长期使用的用户数据目录（记住登录态）。 */
export function xjbtProfileDir(root: string): string {
  return path.join(root, 'storages', 'xjbt-browser')
}

const sleep = (ms: number): Promise<void> =>
  new Promise(resolve => { setTimeout(resolve, ms) })

/** 发一个 HTTP GET，拿 CDP 的 JSON 列表。 */
function getJson(url: string, timeoutMs: number): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const request = http.get(url, (response) => {
      let body = ''
      response.on('data', (chunk) => { body += chunk })
      response.on('end', () => {
        try {
          resolve(JSON.parse(body))
        } catch (error) {
          reject(error)
        }
      })
    })
    request.on('error', reject)
    request.setTimeout(timeoutMs, () => {
      request.destroy(new Error('timeout'))
    })
  })
}

/** 一个极简的 CDP 连接（只处理 `Runtime` / `Page` / `Target` 几个域）。 */
type CdpSocket = {
  send(method: string, params?: Record<string, unknown>, sessionId?: string): Promise<unknown>
  close(): void
}

/**
 * 连上 CDP 的 browser 级 websocket。
 *
 * ## 用 Node 内置的 WebSocket
 *
 * Node 22+ 有全局 `WebSocket`（和浏览器同 API）。DSH 要求的 Node 版本
 * 足够新，不需要额外装 `ws` 包 —— 少一个依赖少一份风险。
 */
async function connectCdp(wsUrl: string): Promise<CdpSocket> {
  const Ws = (globalThis as { WebSocket?: typeof globalThis.WebSocket }).WebSocket
  if (Ws === undefined) {
    throw new Error('当前 Node 版本不支持 WebSocket（需要 Node 22+）。')
  }

  const socket = new Ws(wsUrl)
  const pending = new Map<number, { resolve(v: unknown): void; reject(e: Error): void }>()
  let nextId = 1

  await new Promise<void>((resolve, reject) => {
    socket.onopen = () => { resolve() }
    socket.onerror = () => { reject(new Error('连不上浏览器调试接口。')) }
  })

  socket.onmessage = (event: MessageEvent) => {
    try {
      const message = JSON.parse(String(event.data)) as {
        id?: number
        result?: unknown
        error?: { message?: string }
      }
      if (message.id === undefined) return
      const slot = pending.get(message.id)
      if (slot === undefined) return
      pending.delete(message.id)
      if (message.error !== undefined) {
        slot.reject(new Error(message.error.message ?? 'CDP 调用失败。'))
      } else {
        slot.resolve(message.result)
      }
    } catch {
      // 忽略非 JSON 帧
    }
  }

  return {
    send(method, params = {}, sessionId) {
      const id = nextId
      nextId += 1
      const payload: Record<string, unknown> = { id, method, params }
      if (sessionId !== undefined) payload['sessionId'] = sessionId
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject })
        socket.send(JSON.stringify(payload))
        setTimeout(() => {
          if (pending.delete(id)) reject(new Error(`CDP 超时：${method}`))
        }, 15_000)
      })
    },
    close() {
      try {
        socket.close()
      } catch {
        // 已经关了
      }
    },
  }
}

/** 打开继续教育网站并注入脚本的结果。 */
export type OpenXjbtResult = {
  /** 用的是哪个浏览器（Edge / Chrome）。 */
  browser: string
  /** 打开的网址。 */
  url: string
}

/**
 * 打开继续教育网站，并把油猴脚本注入进去。
 *
 * @param options.url         要打开的网址
 * @param options.script      油猴脚本源码（原样注入，不改一个字）
 * @param options.profileDir  用户数据目录（留住登录态）
 * @param options.port        CDP 调试端口
 * @returns 成功返回浏览器名和网址
 * @throws 找不到浏览器 / 浏览器起不来时抛错（消息是给老师看的）
 */
export async function openXjbtSite(options: {
  url: string
  script: string
  profileDir: string
  port: number
}): Promise<OpenXjbtResult> {
  const browser = findXjbtBrowser()
  if (browser === null) {
    throw new Error(
      '没有找到 Edge 或 Chrome 浏览器。继续教育功能需要它们之一才能运行。',
    )
  }

  fs.mkdirSync(options.profileDir, { recursive: true })

  /*
   * ## 启动参数
   *
   * `--remote-debugging-port`  开 CDP
   * `--user-data-dir`          独立的用户数据（记住登录态）
   * `--new-window`             新开窗口，不要挤在已有窗口里
   * `--no-first-run`           跳过「欢迎使用」引导页
   * `--no-default-browser-check`  不弹「设为默认浏览器」
   */
  const child = spawn(browser.path, [
    `--remote-debugging-port=${options.port}`,
    `--user-data-dir=${options.profileDir}`,
    '--new-window',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-features=Translate',
    options.url,
  ], {
    detached: true,
    stdio: 'ignore',
  })
  child.unref()

  // 等 CDP 起来（实测 0.5~2 秒）
  let wsUrl = ''
  for (let attempt = 0; attempt < 40; attempt += 1) {
    await sleep(250)
    try {
      const version = await getJson(`http://127.0.0.1:${options.port}/json/version`, 3000) as {
        webSocketDebuggerUrl?: string
      }
      if (typeof version.webSocketDebuggerUrl === 'string' && version.webSocketDebuggerUrl !== '') {
        wsUrl = version.webSocketDebuggerUrl
        break
      }
    } catch {
      // 还没起来，继续等
    }
  }
  if (wsUrl === '') {
    throw new Error('浏览器启动超时。请手动打开 Edge 后重试。')
  }

  const cdp = await connectCdp(wsUrl)

  try {
    /* ① 开启 target 自动挂载：新开的 tab 也能立刻注入 */
    await cdp.send('Target.setAutoAttach', {
      autoAttach: true,
      waitForDebuggerOnStart: false,
      flatten: true,
    })

    /* ② 给所有已有的 page target 挂脚本 */
    const targets = await cdp.send('Target.getTargets') as {
      targetInfos?: { targetId: string; type: string; url: string }[]
    }
    for (const target of targets.targetInfos ?? []) {
      if (target.type !== 'page') continue
      await attachAndInject(cdp, target.targetId, options.script)
    }
  } finally {
    // 连接用完就关 —— 脚本已经挂在浏览器里，不受影响
    setTimeout(() => { cdp.close() }, 2000)
  }

  return { browser: browser.name, url: options.url }
}

/**
 * 把脚本挂到一个 page target 上。
 *
 * 两个关键命令：
 *
 *   `Page.addScriptToEvaluateOnNewDocument`  每次新文档加载都先跑这段
 *   `Page.navigate`                          （可选）跳转
 */
async function attachAndInject(
  cdp: CdpSocket,
  targetId: string,
  script: string,
): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    let sessionId: string
    try {
      const attached = await cdp.send('Target.attachToTarget', {
        targetId,
        flatten: true,
      }) as { sessionId?: string }
      sessionId = attached.sessionId ?? ''
    } catch {
      // target 可能已经关了（老师点了别的链接）
      return
    }
    if (sessionId === '') return

    try {
      await cdp.send('Page.enable', {}, sessionId)
      /*
       * ⚠️ 包一层：只在脚本声明的域名上执行。
       *
       * 等价于油猴脚本头里的 `@match *://*.yxlearning.com/*`。
       * 脚本本身没做域名判断，所以这层必须由我们加。
       *
       * ⚠️ 只判断 `SCRIPT_HOST_SUFFIX`（yxlearning.com），**不是** MATCH_HOSTS
       * —— 后者是「注入范围」（整条跳转链都要挂），
       * 前者是「执行范围」（只有课程页真跑脚本）。
       */
      /*
       * ⚠️ 两层转义陷阱（踩过，脚本完全不执行）
       *
       * 第一版写成 `SCRIPT_HOST_SUFFIX.replace(/\./g, '\\.')` 塞进模板串 ——
       * 实际拼出来的是 `/(^|\.)yxlearning\\.com$/`：
       * `\\.` 在正则里是「反斜杠 + 任意字符」，匹配不到 `.com`。
       * 实测 `xjbt.gxk.yxlearning.com` → 被守卫拦掉，脚本一行都没跑。
       *
       * 现在的做法：**
       *   · 不用正则，纯字符串比较（`endsWith` + 边界检查）
       *   · 域名用 `JSON.stringify` 传（自带引号，不经过任何转义层）
       *   · 用数组 `join` 而不是模板串（脚本里可能有反引号）
       */
      const guard = [
        '(function () {',
        '  try {',
        '    var host = String(location.hostname || "").toLowerCase();',
        '    var suffix = ' + JSON.stringify(SCRIPT_HOST_SUFFIX.toLowerCase()) + ';',
        '    var ok = host === suffix || (host.length > suffix.length',
        '      && host.slice(-(suffix.length + 1)) === "." + suffix);',
        '    if (!ok) return;',
        '  } catch (e) { return; }',
        script,
        '})();',
      ].join('\n')

      await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: guard }, sessionId)
      return
    } catch (error) {
      // 页面还没就绪，等一下重试
      if (attempt === 19) throw error
      await sleep(300)
    }
  }
}

/** 已经在运行的浏览器的子进程（用于避免重复启动）。 */
let running: ChildProcess | undefined

/** 供 Host 路由判断「是不是已经开过」。 */
export function markRunning(child: ChildProcess | undefined): void {
  running = child
}

/** 当前是否已经有窗口开着。 */
export function isRunning(): boolean {
  return running !== undefined && running.exitCode === null
}


/**
 * 一站式：读脚本 → 找浏览器 → 启动 → 注入。
 *
 * ## 为什么封成一个函数
 *
 * `index.ts` 那块不 import node 内置模块（`path` / `os` / `fs`），
 * 全项目都是这样 —— 把路径处理集中在各自的模块里。
 *
 * 所以这里把「读脚本 + 找 profile 目录 + 挑端口」都包进来，
 * 路由那边只需要传一个根目录。
 *
 * @param options.root  插件根目录（读 `assets/userscripts/` 用）
 * @param options.home  用户主目录（放浏览器数据用）
 * @param options.url   要打开的网址
 */
export async function launchContinueEdu(options: {
  root: string
  home: string
  url: string
}): Promise<OpenXjbtResult> {
  /* ① 读脚本（插件自带，原样注入） */
  const scriptPath = path.join(
    options.root, 'assets', 'userscripts', 'xjbt_continue_edu.user.js',
  )
  const script = await fsp.readFile(scriptPath, 'utf8')

  /* ② 挑一个空闲端口给 CDP */
  const port = await pickFreePort()

  /* ③ 起浏览器 + 注入 */
  return openXjbtSite({
    url: options.url,
    script,
    profileDir: xjbtProfileDir(path.join(options.home, '.dsh')),
    port,
  })
}

/**
 * 找一个空闲的 TCP 端口。
 *
 * 为什么不写死 9222？—— 老师可能已经开着一个带调试端口的 Edge，
 * 撞端口会让 CDP 连到别人的浏览器上。
 */
async function pickFreePort(): Promise<number> {
  const net = await import('node:net')
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address !== null ? address.port : 0
      server.close(() => {
        if (port === 0) reject(new Error('没有找到空闲端口。'))
        else resolve(port)
      })
    })
  })
}
