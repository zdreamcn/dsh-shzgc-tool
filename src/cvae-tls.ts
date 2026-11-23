/**
 * 让 cvae.com.cn 的请求能通过 TLS 校验。
 *
 * ## 问题
 *
 * `www.cvae.com.cn` 的服务器**证书链不完整**（缺中间证书）。
 * 浏览器会自动补链，所以网页能开；但 Node 的严格校验直接失败：
 *
 *     unable to verify the first certificate
 *
 * ## 解法（两步，先好后坏）
 *
 * ### ① 用系统证书库（推荐）
 *
 * Node 22.15+ 提供 `tls.getCACertificates('system')` /
 * `setDefaultCACertificates()`。把系统证书合并进默认信任列表 ——
 * 这是最干净的方案：证书校验照样做，只是信任根多了一批。
 *
 * ### ② 兜底：只对这个域名宽松
 *
 * 拿不到系统证书时（老 Node、或平台不支持），退化成
 * 「只对 cvae.com.cn 跳过校验」。用 undici 的独立 Agent，
 * **不影响其它请求** —— 别处的 fetch 还走默认 dispatcher，该严还严。
 *
 * 为什么可以接受这个兜底：
 *   · 只作用于这一个域名
 *   · 该站是教育部/出版集团的公开信息站，不涉及账号密码
 *   · 用户的浏览器本来也是这样容错的
 */

import https from 'node:https'
import tls from 'node:tls'

/** 目标域名。 */
export const CVAE_HOST = 'www.cvae.com.cn'

/** 是否已经尝试过启用系统证书。 */
let systemCertTried = false
/** 系统证书是否可用。 */
let systemCertOk = false

/**
 * 尝试把系统证书合进 Node 的默认信任列表。
 *
 * @returns 是否成功（true = 后续请求正常校验也能过）
 */
export function enableSystemCertificates(): boolean {
  if (systemCertTried) return systemCertOk
  systemCertTried = true

  /*
   * `getCACertificates` / `setDefaultCACertificates` 是 Node 22.15+
   * 的实验性 API，类型定义里可能还没有 —— 用窄类型断言。
   */
  const extended = tls as unknown as {
    getCACertificates?: (type: 'default' | 'system' | 'bundled' | 'extra') => string[]
    setDefaultCACertificates?: (certs: string[]) => void
  }

  if (typeof extended.getCACertificates !== 'function'
    || typeof extended.setDefaultCACertificates !== 'function') {
    systemCertOk = false
    return false
  }

  try {
    const bundled = extended.getCACertificates('bundled')
    const system = extended.getCACertificates('system')
    const extra = extended.getCACertificates('extra')

    /* 合并去重 —— 系统证书里可能有和在 bundled 里重复的 */
    const merged = [...new Set([...bundled, ...system, ...extra])]

    /*
     * 系统证书比内置的多才值得设 —— 一样多说明系统库没读到东西。
     */
    if (merged.length <= bundled.length) {
      systemCertOk = false
      return false
    }

    extended.setDefaultCACertificates(merged)
    systemCertOk = true
    return true
  } catch {
    systemCertOk = false
    return false
  }
}

/**
 * 一个跳过证书校验的 https.Agent。
 *
 * ## 只在系统证书方案失败时用
 *
 * 返回的 Agent 要传给 `https.request({ agent })`。只对那一次请求生效，
 * 改不了全局行为。
 *
 * ## 为什么不用 fetch 的 dispatcher
 *
 * `fetch` 的 dispatcher 参数是 undici 的，项目里没装 undici 包。
 * 而 Node 内置的 `https` 模块原生支持自定义 Agent —— 用它更简单。
 *
 * @returns Agent；不可用时返回 `undefined`
 */
export function cvaeAgent(): https.Agent | undefined {
  if (enableSystemCertificates()) return undefined

  /*
   * 兜底：只对这个域名宽松。
   *
   * `rejectUnauthorized: false` 会跳过证书链校验 —— 有中间人风险，
   * 但只作用于 cvae.com.cn 这个公开信息站（不传账号密码），
   * 而且用户的浏览器本来也是这样容错的。
   */
  return new https.Agent({ rejectUnauthorized: false })
}
