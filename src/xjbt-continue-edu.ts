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

/**
 * 读上一次运行留下的 CDP 端口。
 *
 * ## 为什么

 * Chromium 系（Edge / Chrome）用 `--user-data-dir` 启动后，会在目录里写
 * `DevToolsActivePort`，第一行就是调试端口。
 *
 * 如果浏览器**还开着**，新进程会把网址转给已有窗口然后退出 ——
 * 我们拿不到新端口。这时候读这个文件就能连上已有实例。
 *
 * @returns 端口号；没有或读不出来返回 0
 */
/** 我们自己记的 CDP 端口文件名（放浏览器数据目录里）。 */
const PORT_FILE = '.dsh-cdp-port'

function readExistingPort(profileDir: string): number {
  try {
    /*
     * ⚠️ 不用 Edge 的 `DevToolsActivePort` —— 实测 Edge 在指定端口启动时
     * **不写**这个文件（只有 `--remote-debugging-port=0` 才写）。
     *
     * 所以启动成功后我们**自己**记一份端口，格式自己定。
     */
    const file = path.join(profileDir, PORT_FILE)
    if (!fs.existsSync(file)) return 0
    const first = fs.readFileSync(file, 'utf8').split('\n')[0]?.trim() ?? ''
    const port = Number(first)
    return Number.isInteger(port) && port > 0 ? port : 0
  } catch {
    return 0
  }
}

/** 记住端口，供下次复用。 */
function rememberPort(profileDir: string, port: number): void {
  try {
    fs.writeFileSync(path.join(profileDir, PORT_FILE), `${port}\n`, 'utf8')
  } catch {
    // 记不下就算了 —— 下次重新启动
  }
}

/**
 * 探测某个端口上的 CDP 是否还活着。
 *
 * @returns 活着返回 browser 级 ws 地址；否则空串
 */
async function probeCdp(port: number): Promise<string> {
  if (port <= 0) return ''
  try {
    const version = await getJson(`http://127.0.0.1:${port}/json/version`, 2000) as {
      webSocketDebuggerUrl?: string
    }
    const url = version.webSocketDebuggerUrl
    return typeof url === 'string' ? url : ''
  } catch {
    return ''
  }
}

/** 老师长期使用的用户数据目录（记住登录态）。 */
export function xjbtProfileDir(root: string): string {
  return path.join(root, 'storages', 'xjbt-browser')
}

const sleep = (ms: number): Promise<void> =>
  new Promise(resolve => { setTimeout(resolve, ms) })

/** 发一个 HTTP GET，拿 CDP 的 JSON 列表。 */
export function getJson(url: string, timeoutMs: number): Promise<unknown> {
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
export type CdpSocket = {
  send(method: string, params?: Record<string, unknown>, sessionId?: string): Promise<unknown>
  /** 监听 CDP 事件（`Target.*` / `Page.*`）。 */
  on(handler: (event: { method: string; params: Record<string, unknown> }) => void): void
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
export async function connectCdp(wsUrl: string): Promise<CdpSocket> {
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

  /* 事件订阅者（`targetCreated` 等） */
  const listeners: ((event: { method: string; params: Record<string, unknown> }) => void)[] = []

  /*
   * 原来 onmessage 只处理 `id`（命令响应），事件直接丢了。
   * 现在把带 `method` 的转发给订阅者。
   */
  socket.addEventListener('message', (event: MessageEvent) => {
    try {
      const message = JSON.parse(String(event.data)) as {
        method?: string
        params?: Record<string, unknown>
      }
      if (message.method === undefined) return
      for (const listener of listeners) {
        try {
          listener({ method: message.method, params: message.params ?? {} })
        } catch {
          // 订阅者自己出错，不影响别的
        }
      }
    } catch {
      // 忽略非 JSON 帧
    }
  })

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
    on(handler) {
      listeners.push(handler)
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
   * ## 先看是不是已经开着了
   *
   * Edge 用固定 `--user-data-dir` 时，如果已有实例在跑，新进程只会把
   * 网址转给那个窗口然后**自己退出** —— 我们等不到新端口，
   * 界面报「启动超时」，但浏览器其实好好地开着（踩过）。
   *
   * 所以先读 `DevToolsActivePort` 试连一下，通了就直接用那个实例。
   */
  let wsUrl = await probeCdp(readExistingPort(options.profileDir))
  const reused = wsUrl !== ''

  /*
   * ## 启动参数
   *
   * `--remote-debugging-port`  开 CDP
   * `--user-data-dir`          独立的用户数据（记住登录态）
   * `--new-window`             新开窗口，不要挤在已有窗口里
   * `--no-first-run`           跳过「欢迎使用」引导页
   * `--no-default-browser-check`  不弹「设为默认浏览器」
   */
  if (!reused) {
    const child = spawn(browser.path, [
      `--remote-debugging-port=${options.port}`,
      `--user-data-dir=${options.profileDir}`,
      '--new-window',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-features=Translate',
      /*
       * ⚠️ 关掉自动播放限制 —— 这一条是必须的
       *
       * Chromium 默认策略：没有「用户手势」（点击、按键）之前，
       * 不允许有声音的视频自动播放。插件打开的窗口从头到尾没有
       * 任何人工点击，于是：
       *
       *     play() → NotAllowedError: play() failed because
       *              the user didn't interact with the document first
       *
       * 用户的辅助脚本会一直重试播放、每 3 秒刷一次，但永远失败
       * —— 表现为「进度卡在 3%」「视频源播放失败」。
       *
       * `no-user-gesture-required` 让浏览器不再要求用户手势。
       * 副作用：只有极少数网站在依赖「必须用户手势」做防刷时
       * 会有差别，对正常使用没有影响。
       */
      '--autoplay-policy=no-user-gesture-required',
      options.url,
    ], {
      detached: true,
      stdio: 'ignore',
    })
    child.unref()

    // 等 CDP 起来（实测 0.5~2 秒）
    for (let attempt = 0; attempt < 40; attempt += 1) {
      await sleep(250)
      wsUrl = await probeCdp(options.port)
      if (wsUrl !== '') {
        // 记住端口：老师下次点菜单时直接复用这个实例
        rememberPort(options.profileDir, options.port)
        break
      }
    }

    if (wsUrl === '') {
      /*
       * 启动失败。两种可能：
       *   ① 端口一直没开（浏览器根本没起来）
       *   ② 浏览器起来了，但数据目录被旧实例占着，新进程把网址
       *      转过去就退出了
       *
       * 第 ② 种情况很常见 —— 老师上次没关窗口。给一句准确的话。
       */
      const leftover = await probeCdp(readExistingPort(options.profileDir))
      if (leftover !== '') {
        throw new Error(
          '已经有一个继续教育的浏览器窗口开着。请先关掉它，再点一次。',
        )
      }
      throw new Error('浏览器启动超时。请确认本机有 Edge 或 Chrome 后重试。')
    }
  }

  const cdp = await connectCdp(wsUrl)

  /*
   * ⚠️ **连接不能关**
   *
   * 老师的真实流程是：登录 → 跳转好几次 → 最后才进到课程页。
   * 每次跳转可能开新 tab、也可能复用当前 tab。如果启动完就关掉 CDP，
   * 后面那些 tab 谁也挂不上脚本（踩过：进到课程页毫无反应）。
   *
   * 所以连接一直挂着，直到浏览器退出（进程结束 socket 自然断）。
   */

  /** 已经挂过的 target（避免重复挂，每次挂都会叠一份脚本）。 */
  const injected = new Set<string>()

  /** 给一个 target 挂脚本（幂等）。 */
  const injectTarget = async (targetId: string, type: string): Promise<void> => {
    if (type !== 'page') return
    if (injected.has(targetId)) return
    injected.add(targetId)
    try {
      await attachAndInject(cdp, targetId, options.script)
    } catch {
      // 挂失败就从集合里去掉，下次事件还能再试
      injected.delete(targetId)
    }
  }

  /*
   * ① 监听「新 target 被创建」
   *
   * `setAutoAttach` 会自动把新 tab attach 上来，同时触发这个事件。
   * 我们在这里补上「挂脚本」这一步 —— 原来漏了，所以新 tab 一直没脚本。
   */
  cdp.on((event) => {
    if (event.method === 'Target.attachedToTarget') {
      const info = (event.params['targetInfo'] ?? {}) as { targetId?: string; type?: string }
      if (typeof info.targetId === 'string') {
        void injectTarget(info.targetId, info.type ?? '')
      }
      return
    }
    /*
     * ② 已有 target 换了 URL
     *
     * SPA 路由或某些跳转会让 target 复用但 URL 变了。
     * 地址变了就重新挂一次（新的 `addScriptToEvaluateOnNewDocument`
     * 覆盖不了旧的，但内容一样，多挂一次无害 —— 靠 `injected` 去重）。
     */
    if (event.method === 'Target.targetInfoChanged') {
      const info = (event.params['targetInfo'] ?? {}) as {
        targetId?: string
        type?: string
        url?: string
      }
      if (typeof info.targetId === 'string' && (info.url ?? '').includes('yxlearning')) {
        void injectTarget(info.targetId, info.type ?? '')
      }
    }
  })

  /* ③ 开启自动挂载（之后所有新 tab 都会走 attachedToTarget） */
  await cdp.send('Target.setAutoAttach', {
    autoAttach: true,
    waitForDebuggerOnStart: false,
    flatten: true,
  })

  /* ④ 给启动时已经存在的 page target 挂一遍 */
  const targets = await cdp.send('Target.getTargets') as {
    targetInfos?: { targetId: string; type: string; url: string }[]
  }
  for (const target of targets.targetInfos ?? []) {
    await injectTarget(target.targetId, target.type)
  }

  /*
   * ⑤ 连接挂到模块级变量上 —— 保持引用，防止被 GC。
   * 浏览器退出时 socket 会自然断开，不需要显式清理。
   */
  runningCdp = cdp

  return { browser: browser.name, url: options.url }
}

/** 常驻的 CDP 连接（浏览器退出时自然断开）。 */
let runningCdp: CdpSocket | undefined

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
        '',
        '  /*',
        '   * ⚠️ 兜住 `window.onload`',
        '   *',
        '   * 脚本以 `window.onload = function(){...}` 开头。如果注入时页面',
        '   * **已经加载完**（readyState=complete），这个赋值永远不会触发。',
        '   *',
        '   * 我们把赋值截下来存进 _dshLoad，然后：',
        '   *   · 页面没加载完 → 挂到真正的 load 事件',
        '   *   · 页面已加载完 → 立刻调一次',
        '   *',
        '   * 原脚本一个字都不用改。',
        '   */',
        '  var _dshLoad = null;',
        '  try {',
        '    Object.defineProperty(window, "onload", {',
        '      configurable: true,',
        '      get: function () { return _dshLoad; },',
        '      set: function (fn) {',
        '        _dshLoad = fn;',
        '        if (typeof fn !== "function") return;',
        '        var run = function () {',
        '          try { fn(); } catch (e) { console.error("[DSH] onload 回调出错:", e); }',
        '        };',
        '        if (document.readyState === "complete") {',
        '          /* 已经加载完 —— 直接异步调一次，别在注入阶段同步跑 */',
        '          setTimeout(run, 0);',
        '        } else {',
        '          window.addEventListener("load", run, { once: true });',
        '        }',
        '      },',
        '    });',
        '  } catch (e) { console.error("[DSH] 无法接管 onload:", e); }',
        '',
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
  /**
   * 登录页辅助脚本（自动填账号密码 + 识别验证码）。
   *
   * 由 `xjbt-login-helper.ts` 生成 —— 它把用户脚本 `xjbt_continue_edu`
   * 和这段辅助脚本**拼在一起**注入。
   */
  loginHelper?: string
}): Promise<OpenXjbtResult> {
  /* ① 读用户脚本（插件自带，原样注入） */
  const scriptPath = path.join(
    options.root, 'assets', 'userscripts', 'xjbt_continue_edu.user.js',
  )
  const userScript = await fsp.readFile(scriptPath, 'utf8')

  /*
   * ② 拼上登录页辅助脚本
   *
   * 两段目标不同：
   *   · 用户脚本（xjbt_continue_edu）—— 只在课程页 `*.yxlearning.com` 跑
   *   · 登录辅助 —— 只在登录页 `jxjy.xjbthrss.cn` 跑
   *
   * 但它们可以一起注入：各自的域名守卫会自动跳过不该跑的页面。
   * 分开注入反而会出现「跳转后只剩一半」的问题。
   */
  const script = options.loginHelper === undefined
    ? userScript
    : `${userScript}\n\n/* ===== 继续教育登录页辅助 ===== */\n${options.loginHelper}`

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
