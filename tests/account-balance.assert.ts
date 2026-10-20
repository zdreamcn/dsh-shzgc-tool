import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { balanceTone, formatBalance, parseBalanceAmount, pickWallet, toBalanceState, fetchBalance, BALANCE_THRESHOLDS, BALANCE_REFRESH_MS } from '../src/client/account-balance.ts'
import { zh, en } from '../src/client/locales.ts'

// 调用路径必须是宿主 ctx.remote.account，而不是 connection.api。
// 官方账号插件声明 inject: ['remote', 'remote.account'] 后直接用 ctx.remote.account.getBalance(client)。
{
  const source = readFileSync(new URL('../src/client/account-balance.ts', import.meta.url), 'utf8')
  assert.match(source, /account\.getBalance\(clientMetadata\(\)\)/, '余额必须走 remote.account.getBalance')
  assert.match(source, /result\.ok/, 'remote 返回 { ok, value }，必须先解包')
  assert.doesNotMatch(source, /connection\.api/, '不得再用不存在的 connection.api.accountController 路径')
  const clientIndex = readFileSync(new URL('../src/client/index.ts', import.meta.url), 'utf8')
  assert.match(clientIndex, /'remote\.account'/, '插件必须声明 inject remote.account，否则 ctx.remote 不可用')
  assert.match(clientIndex, /probeService\(ctx, 'remote'\)/, '必须从 remote 服务上取 account，而不是未声明的 ctx.remote 直接访问')
}

// 包装解包：ok=false 与业务 null 都收敛为不可用。
await (async () => {
  const ready = await fetchBalance({ getBalance: async () => ({ ok: true, value: { status: 'ready', value: [{ currency: 'CNY', balance: '7.5' }], bonusWallets: [] } }) })
  assert.deepEqual(ready, { kind: 'ready', amount: 7.5, currency: 'CNY', bonusIncluded: true }, '正常返回必须解析出金额')
  const notOk = await fetchBalance({ getBalance: async () => ({ ok: false, error: 'x' }) })
  assert.deepEqual(notOk, { kind: 'unavailable' }, 'remote 失败必须显示不可用')
  const missing = await fetchBalance(undefined)
  assert.equal(missing, undefined, '宿主没有该服务时返回 undefined，调用方应停止轮询')
  const threw = await fetchBalance({ getBalance: async () => { throw new Error('boom') } })
  assert.deepEqual(threw, { kind: 'unavailable' }, '抛错也必须收敛，不得冒泡')
})()

// 分档：>=10 绿，>=3 黄，>=0 红，负数灰。
assert.equal(BALANCE_THRESHOLDS.green, 10)
assert.equal(BALANCE_THRESHOLDS.yellow, 3)
assert.equal(balanceTone(10), 'green', '刚好 10 元为绿色')
assert.equal(balanceTone(10.01), 'green')
assert.equal(balanceTone(999), 'green')
assert.equal(balanceTone(9.99), 'yellow', '不足 10 元转黄色')
assert.equal(balanceTone(3), 'yellow', '刚好 3 元仍为黄色')
assert.equal(balanceTone(2.99), 'red', '不足 3 元转红色')
assert.equal(balanceTone(0), 'red', '余额为 0 是红色')
assert.equal(balanceTone(-0.01), 'gray', '负数为灰色')
assert.equal(balanceTone(-100), 'gray')
assert.equal(balanceTone(Number.NaN), 'gray', '非法数值不得渲染成彩色')

// 金额解析与展示。
assert.equal(parseBalanceAmount('12.34'), 12.34)
assert.equal(parseBalanceAmount(' 8 '), 8)
assert.equal(parseBalanceAmount('-2.5'), -2.5)
assert.equal(parseBalanceAmount(''), undefined)
assert.equal(parseBalanceAmount('abc'), undefined)
assert.equal(formatBalance(12.3), '12.30')
assert.equal(formatBalance(-2.5), '-2.50')
assert.equal(formatBalance(0), '0.00')

// 货币挑选：优先 CNY，缺失时退回第一条。
const wallets = [{ currency: 'USD', balance: '5' }, { currency: 'CNY', balance: '20' }]
assert.equal(pickWallet(wallets)?.balance, '20', '必须优先人民币钱包')
assert.equal(pickWallet([{ currency: 'USD', balance: '5' }])?.currency, 'USD', '没有人民币时退回第一条')

// 结果收敛。
assert.deepEqual(toBalanceState(null), { kind: 'unavailable' }, '授权缺失显示不可用')
assert.deepEqual(toBalanceState({ status: 'failed' }), { kind: 'unavailable' })
assert.deepEqual(toBalanceState({ status: 'ready', value: [], bonusWallets: [] }), { kind: 'unavailable' }, '空钱包列表显示不可用')
assert.deepEqual(
  toBalanceState({ status: 'ready', value: [{ currency: 'CNY', balance: '15.5' }], bonusWallets: [] }),
  { kind: 'ready', amount: 15.5, currency: 'CNY', bonusIncluded: true },
  '没有赠送时金额等于充值余额',
)

// 展示金额 = 充值余额 + 赠送金额（同货币相加）。
assert.deepEqual(
  toBalanceState({
    status: 'ready',
    value: [{ currency: 'CNY', balance: '10' }],
    bonusWallets: [{ currency: 'CNY', balance: '5.5' }, { currency: 'CNY', balance: '2' }],
  }),
  { kind: 'ready', amount: 17.5, currency: 'CNY', bonusIncluded: true },
  '多个赠送钱包必须全部累加',
)
// 只累加与充值钱包同货币的赠送，避免把美元赠送算进人民币。
assert.deepEqual(
  toBalanceState({
    status: 'ready',
    value: [{ currency: 'CNY', balance: '10' }],
    bonusWallets: [{ currency: 'CNY', balance: '1' }, { currency: 'USD', balance: '99' }],
  }),
  { kind: 'ready', amount: 11, currency: 'CNY', bonusIncluded: true },
  '跨货币赠送不得混加',
)

// 赠送接口出问题时退回只显示充值余额，而不是整张卡片不可用。
for (const [label, bonusWallets] of [
  ['赠送列表缺失', undefined],
  ['赠送列表为 null', null],
  ['赠送条目结构损坏', [{ currency: 'CNY' }]],
  ['赠送金额无法解析', [{ currency: 'CNY', balance: 'abc' }]],
  ['赠送列表非数组', 'oops'],
] as const) {
  assert.deepEqual(
    toBalanceState({ status: 'ready', value: [{ currency: 'CNY', balance: '8' }], bonusWallets: bonusWallets as never }),
    { kind: 'ready', amount: 8, currency: 'CNY', bonusIncluded: false },
    `${label} 时必须只显示充值余额`,
  )
}

// 充值余额本身坏了才显示不可用。
assert.deepEqual(
  toBalanceState({ status: 'ready', value: [{ currency: 'CNY', balance: 'abc' }], bonusWallets: [{ currency: 'CNY', balance: '5' }] }),
  { kind: 'unavailable' },
  '充值余额不可解析时不得只显示赠送金额',
)

// 刷新间隔必须是正数且不过于频繁。
assert.ok(BALANCE_REFRESH_MS >= 10_000, '余额刷新不得过于频繁')

// 文案：中文必须完全符合用户要求的措辞。
assert.equal(zh['balance.label'], '当前DeepSeek账号余额为：')
assert.equal(zh['balance.amount'], '{amount}元')
assert.match(en['balance.amount'], /\{amount\}/, '中英文占位符必须一致')

// 卡片必须只在宽态渲染，并带玻璃外框与四档颜色。
const sidebar = readFileSync(new URL('../src/client/CodexSidebar.tsx', import.meta.url), 'utf8')
assert.match(sidebar, /!visualCompact && <AccountBalanceCard/, '窄轨不渲染余额卡片，避免挤坏图标列')
assert.match(sidebar, /\.dcu-balance\{[^}]*backdrop-filter:blur\(/, '余额卡片必须有玻璃模糊效果')
assert.match(sidebar, /\.dcu-balance\{[^}]*border:1px solid/, '余额卡片必须有外边框')
// 金额独占一行、字号明显大于标签、并水平居中。
assert.match(sidebar, /\.dcu-balance\{[^}]*flex-direction:column[^}]*align-items:center/, '标签与金额必须纵向排列并居中')
assert.match(sidebar, /\.dcu-balance\{[^}]*text-align:center/, '卡片内容必须居中')
assert.match(sidebar, /\.dcu-balance-amount\{[^}]*font-size:18px/, '金额字号必须明显大于标签的 12px')
assert.match(sidebar, /\.dcu-balance-amount\{[^}]*text-align:center/, '金额必须居中展示')
assert.match(sidebar, /\.dcu-balance-amount\{[^}]*display:block[^}]*width:100%/, '金额必须独占整行')
assert.match(sidebar, /\.dcu-balance-amount\[data-tone=green\]\{color:#12a150\}/, '绿色档')
assert.match(sidebar, /\.dcu-balance-amount\[data-tone=yellow\]\{color:#c08a00\}/, '黄色档')
assert.match(sidebar, /\.dcu-balance-amount\[data-tone=red\]\{color:#d93a3a\}/, '红色档')
assert.match(sidebar, /\.dcu-balance-amount\[data-tone=gray\]\{color:var\(--dcu-sidebar-tertiary/, '灰色档')
assert.match(sidebar, /@supports not \(\(backdrop-filter:blur\(1px\)\)/, '不支持毛玻璃时必须回退实底保证可读')

console.log('✓ 余额卡片：分档、解析、货币挑选、结果收敛、文案与样式契约均通过')
