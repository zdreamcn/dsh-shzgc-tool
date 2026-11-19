/**
 * 打开 yxlearning 站点（公需课 / 专业课），并**全程注入辅助脚本**。
 *
 * ## 和「考试入口链接」的区别
 *
 *   考试入口（`jxjy-exam-entry.ts`）用的是**系统默认浏览器** ——
 *   只求能免登录打开，不注入任何东西。
 *
 *   这个模块用的是**插件自己的 Edge 窗口**（带 CDP 调试端口）——
 *   因为要注入脚本。只有带 `--remote-debugging-port` 的浏览器
 *   才能被注入，这是 Chromium 的机制，绕不过去。
 *
 * ## 「只要浏览器没关就一直注入」怎么保证
 *
 * 靠 CDP 的 `Page.addScriptToEvaluateOnNewDocument` ——
 * 它让脚本在**每个新文档加载时**自动执行。配合常驻连接监听
 * `Target.attachedToTarget`（新标签页）和 `Target.targetInfoChanged`
 * （同标签页换 URL），浏览器里怎么跳都在。
 *
 * 这一段完全复用 `xjbt-continue-edu.ts` 的 `openXjbtSite()` ——
 * 那边已经处理了「新 target 挂脚本」和「域名守卫」。
 *
 * ## 为什么用户脚本能跑在 yxlearning 上
 *
 * 用户脚本的 `@match *://*.yxlearning.com/*` 覆盖两个站点。
 * `openXjbtSite()` 注入时会套一层域名守卫，只让 yxlearning.com 系
 * 的页面执行脚本本体 —— 正好对上。
 *
 * ## 自动登录怎么做
 *
 * 插件窗口用独立用户数据目录，里面没有 yxlearning 的 cookie。
 * 所以不能直接开 `/my/learning`（会落到 `/login`）。
 *
 * 做法是**先开 OAuth 授权链接**：
 *
 *     浏览器打开 authorize.shtml → 302 → oauth_callback（set-cookie）→ 首页
 *
 * 落地时 cookie 已在浏览器里。然后我们再用 CDP 把标签页
 * 导航到真正的学习页 —— 这一次带着 cookie 进去，不用登录。
 *
 * ## 为什么要分成两步而不是一步
 *
 * `redirect_uri` 是服务端白名单里的固定值，只能落在站点首页，
 * 改不了（试过加 targetPath / redirect 等参数，一律 500）。
 * 所以只能「先落地、再跳」。
 */

import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import {
  connectCdp, findXjbtBrowser, getJson, openXjbtSite, xjbtProfileDir,
} from './xjbt-continue-edu.ts'
import { PLAYER_ADAPTER_SCRIPT } from './xjbt-player-adapter.ts'

/** 公需课学习页。 */
export const GXK_LEARN_URL = 'http://xjbt.gxk.yxlearning.com/my/learning'

/** 专业课学习页。 */
export const ZYK_LEARN_URL = 'http://xjbt.zyk.yxlearning.com/my/learning'

/** 哪个站点。 */
export type LearnSite = 'gxk' | 'zyk'

/**
 * 用插件的 Edge 窗口打开学习页，并注入用户脚本。
 *
 * @param site   `'gxk'` 公需课 / `'zyk'` 专业课
 * @param root   插件根目录（读 `assets/userscripts/`）
 * @returns 用的浏览器名和打开的地址
 * @throws 没装 Edge / Chrome，或浏览器起不来时抛错（消息是给老师看的）
 */
export async function openLearnSite(
  site: LearnSite,
  root: string,
  /** jxjy 会话 —— 有它才能生成免登录的 OAuth 入口。 */
  authEntry?: string,
): Promise<{ browser: string; url: string }> {
  const browser = findXjbtBrowser()
  if (browser === null) {
    throw new Error(
      '没有找到 Edge 或 Chrome 浏览器。学习页面需要它们之一才能自动运行辅助脚本。',
    )
  }

  const learnUrl = site === 'gxk' ? GXK_LEARN_URL : ZYK_LEARN_URL

  /*
   * 有 OAuth 入口就先开它 —— 浏览器会自己走授权、收下 cookie，
   * 落地在站点首页。之后再导到学习页。
   *
   * 没有入口（比如拿不到身份证号）就直接开学习页，
   * 老师手动登录一次也能用。
   */
  const url = authEntry ?? learnUrl

  /* 读用户脚本（插件自带，原样注入） */
  const scriptPath = path.join(root, 'assets', 'userscripts', 'xjbt_continue_edu.user.js')
  const userScript = await fsp.readFile(scriptPath, 'utf8')

  /*
   * ⚠️ 拼接顺序很重要：**适配层在前，用户脚本在后**。
   *
   * 站点把播放器从 `<video>` 换成了白板云播放器（canvas + ffmpeg 软解），
   * 用户脚本里 `svg.id === 'stop'` 那套判断失效了 —— 它会一直误报
   * 「检测到暂停」并反复点击，但视频其实播得好好的。
   *
   * 适配层（`PLAYER_ADAPTER_SCRIPT`）造一个影子按钮，把
   * `baiJiaYunPlayer.paused` 映射回老选择器能读到的形态。
   * 这样**用户脚本一个字都不用改**。
   *
   * 必须先注入：用户脚本 IIFE 跑起来时适配层得已经就位。
   */
  const script = PLAYER_ADAPTER_SCRIPT + '\n\n/* ===== 用户脚本 ===== */\n' + userScript

  /*
   * 复用 `openXjbtSite` —— 它做的事：
   *   · 起浏览器（带调试端口 + 独立用户数据目录，记住登录态）
   *   · 连 CDP，`setAutoAttach` 打开自动挂载
   *   · 给已有的和以后出现的每个 page target 挂
   *     `addScriptToEvaluateOnNewDocument`
   *   · 连接常驻，浏览器关掉才断
   */
  const port = await pickPort()
  const result = await openXjbtSite({
    url,
    script,
    profileDir: xjbtProfileDir(path.join(os.homedir(), '.dsh')),
    port,
  })

  /*
   * 用了 OAuth 入口的话，落地是站点首页 —— 再导到学习页。
   *
   * 这一步要等浏览器把授权走完（cookie 收下）才能做，
   * 否则跳过去还是登录页。所以延迟几秒再导。
   *
   * 用 `Page.navigate` 而不是改 `location.href`：
   * 前者是 CDP 命令，不依赖页面里的任何脚本；
   * 而且同一个标签页导航不会丢掉
   * `addScriptToEvaluateOnNewDocument` 挂上的注入。
   */
  if (authEntry !== undefined) {
    void navigateLater(port, learnUrl).catch(() => {
      /* 导航失败就算了 —— 老师落在首页自己点也能到 */
    })
  }

  return { browser: result.browser, url: learnUrl }
}

/**
 * 等几秒后把标签页导到目标地址。
 *
 * 单独拿出来是因为它是「fire and forget」—— 不等结果，
 * 失败也不影响「窗口已经打开」这个主要结果。
 */
async function navigateLater(port: number, targetUrl: string): Promise<void> {
  await new Promise(resolve => { setTimeout(resolve, 4000) })

  const version = await getJson(`http://127.0.0.1:${port}/json/version`, 3000) as {
    webSocketDebuggerUrl?: string
  }
  const wsUrl = version.webSocketDebuggerUrl
  if (typeof wsUrl !== 'string' || wsUrl === '') return

  const cdp = await connectCdp(wsUrl)
  try {
    const targets = await cdp.send('Target.getTargets') as {
      targetInfos?: { targetId: string; type: string; url: string }[]
    }
    const page = (targets.targetInfos ?? []).find(item => item.type === 'page')
    if (page === undefined) return

    const attached = await cdp.send('Target.attachToTarget', {
      targetId: page.targetId,
      flatten: true,
    }) as { sessionId?: string }
    if (attached.sessionId === undefined) return

    await cdp.send('Page.navigate', { url: targetUrl }, attached.sessionId)
  } finally {
    /* 连接用完就关 —— 主连接还在 openXjbtSite 那边常驻 */
    setTimeout(() => { cdp.close() }, 1000)
  }
}

/**
 * 挑一个空闲端口给 CDP。
 *
 * 不复用 `xjbt-continue-edu.ts` 里的 `pickFreePort`（那是私有的），
 * 这里单独实现一份。逻辑一样：监听 0 号端口让系统分配，取到就关掉。
 */
async function pickPort(): Promise<number> {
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
