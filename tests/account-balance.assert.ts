import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { balanceTone, formatBalance, parseBalanceAmount, pickWallet, toBalanceState, BALANCE_THRESHOLDS, BALANCE_REFRESH_MS } from '../src/client/account-balance.ts'
import { zh, en } from '../src/client/locales.ts'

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
  { kind: 'ready', amount: 15.5, currency: 'CNY' },
)

// 刷新间隔必须是正数且不过于频繁。
assert.ok(BALANCE_REFRESH_MS >= 10_000, '余额刷新不得过于频繁')

// 文案：中文必须完全符合用户要求的措辞。
assert.equal(zh['balance.label'], '当前账号deepseek官方账户余额：')
assert.equal(zh['balance.amount'], '{amount}元')
assert.match(en['balance.amount'], /\{amount\}/, '中英文占位符必须一致')

// 卡片必须只在宽态渲染，并带玻璃外框与四档颜色。
const sidebar = readFileSync(new URL('../src/client/CodexSidebar.tsx', import.meta.url), 'utf8')
assert.match(sidebar, /!visualCompact && <AccountBalanceCard/, '窄轨不渲染余额卡片，避免挤坏图标列')
assert.match(sidebar, /\.dcu-balance\{[^}]*backdrop-filter:blur\(/, '余额卡片必须有玻璃模糊效果')
assert.match(sidebar, /\.dcu-balance\{[^}]*border:1px solid/, '余额卡片必须有外边框')
assert.match(sidebar, /\.dcu-balance-amount\[data-tone=green\]\{color:#12a150\}/, '绿色档')
assert.match(sidebar, /\.dcu-balance-amount\[data-tone=yellow\]\{color:#c08a00\}/, '黄色档')
assert.match(sidebar, /\.dcu-balance-amount\[data-tone=red\]\{color:#d93a3a\}/, '红色档')
assert.match(sidebar, /\.dcu-balance-amount\[data-tone=gray\]\{color:var\(--dcu-sidebar-tertiary/, '灰色档')
assert.match(sidebar, /@supports not \(\(backdrop-filter:blur\(1px\)\)/, '不支持毛玻璃时必须回退实底保证可读')

console.log('✓ 余额卡片：分档、解析、货币挑选、结果收敛、文案与样式契约均通过')
