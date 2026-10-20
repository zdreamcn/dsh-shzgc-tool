/**
 * 侧栏底部余额卡片的数据源。
 *
 * 余额来自宿主账号服务的 `remote.account.getBalance`（平台充值钱包），
 * 与官方「账号」设置页走同一条路径：在插件上下文里通过 `ctx.remote.account`
 * 调用。返回值是 `{ ok, value }` 包装，需先解包。
 *
 * 该服务可能在未登录、未授权或旧宿主上缺失，因此所有失败都收敛为「不可用」，
 * 只让卡片显示占位文案，不影响侧栏其余部分。
 */

/** 平台钱包货币；本项目面向国内学院，只展示人民币。 */
export const BALANCE_CURRENCY = 'CNY'

/** 余额档位：>=10 绿色，>=3 黄色，>=0 红色，负数灰色。 */
export type BalanceTone = 'green' | 'yellow' | 'red' | 'gray'

export type BalanceState =
  | { kind: 'loading' }
  | { kind: 'ready'; amount: number; currency: string }
  | { kind: 'unavailable' }

/** 宿主返回的钱包条目。 */
export type WalletEntry = { currency: string; balance: string }

/** getBalance 的业务结果：null 表示账号授权缺失或已变更。 */
export type BalanceResult =
  | null
  | { status: 'failed' }
  | { status: 'ready'; value: readonly WalletEntry[]; bonusWallets: readonly WalletEntry[] }

/** remote 调用的包装：失败时 ok 为 false，不抛异常。 */
export type RemoteResult = { ok: true; value: BalanceResult } | { ok: false; error?: unknown }

/** 账号服务：宿主 `ctx.remote.account`。 */
export type AccountRemote = {
  getBalance?: (client: AccountClientMetadata) => Promise<RemoteResult>
}

type AccountClientMetadata = {
  version: string
  locale: string
  timezoneOffsetSeconds: number
}

/** 金额与颜色分档的阈值。 */
export const BALANCE_THRESHOLDS = { green: 10, yellow: 3 } as const

/** 按余额决定文字颜色档位；负数单独一档（灰色）。 */
export function balanceTone(amount: number): BalanceTone {
  if (!Number.isFinite(amount)) return 'gray'
  if (amount < 0) return 'gray'
  if (amount >= BALANCE_THRESHOLDS.green) return 'green'
  if (amount >= BALANCE_THRESHOLDS.yellow) return 'yellow'
  return 'red'
}

/**
 * 把宿主返回的字符串金额解析为数字。
 * 平台给的是十进制字符串（如 "12.34"）；无法解析时返回 undefined，由调用方显示占位。
 */
export function parseBalanceAmount(raw: string): number | undefined {
  const trimmed = raw.trim()
  if (trimmed === '') return undefined
  const value = Number(trimmed)
  return Number.isFinite(value) ? value : undefined
}

/** 从钱包列表里取目标货币；缺省时退回第一条，保证有余额可显示。 */
export function pickWallet(wallets: readonly WalletEntry[], currency = BALANCE_CURRENCY): WalletEntry | undefined {
  return wallets.find(wallet => wallet.currency === currency) ?? wallets[0]
}

/** 金额展示：保留两位小数，负数保留符号。 */
export function formatBalance(amount: number): string {
  return amount.toFixed(2)
}

/** 把宿主结果收敛为卡片状态。 */
export function toBalanceState(result: BalanceResult): BalanceState {
  if (result === null || result.status === 'failed') return { kind: 'unavailable' }
  const wallet = pickWallet(result.value)
  if (wallet === undefined) return { kind: 'unavailable' }
  const amount = parseBalanceAmount(wallet.balance)
  if (amount === undefined) return { kind: 'unavailable' }
  return { kind: 'ready', amount, currency: wallet.currency }
}

/** 当前 UI 语言与本地时区，供平台按其规则本地化金额。 */
function clientMetadata(): AccountClientMetadata {
  const locale = typeof navigator === 'undefined' || navigator.language === '' ? 'zh-CN' : navigator.language
  return { version: '1', locale, timezoneOffsetSeconds: -new Date().getTimezoneOffset() * 60 }
}

/**
 * 读取一次余额。
 * @param account 宿主 `ctx.remote.account`；未提供时返回 undefined，调用方据此停止轮询。
 * @returns 成功时返回卡片状态；宿主没有该服务时返回 undefined。
 */
export async function fetchBalance(account: AccountRemote | undefined): Promise<BalanceState | undefined> {
  if (typeof account?.getBalance !== 'function') return undefined
  try {
    const result = await account.getBalance(clientMetadata())
    if (!result.ok) return { kind: 'unavailable' }
    return toBalanceState(result.value)
  } catch {
    return { kind: 'unavailable' }
  }
}

/** 侧栏余额刷新间隔：30 秒，避免频繁打平台接口。 */
export const BALANCE_REFRESH_MS = 30_000
