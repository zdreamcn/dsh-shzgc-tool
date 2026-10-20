import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { en, zh } from '../src/client/locales.ts'

const sidebar = readFileSync(new URL('../src/client/CodexSidebar.tsx', import.meta.url), 'utf8')
const row = readFileSync(new URL('../src/client/AccountActionsRow.tsx', import.meta.url), 'utf8')
const actions = readFileSync(new URL('../src/client/account-actions.ts', import.meta.url), 'utf8')

// 未登录时三个入口必须直出成一排，而不是藏在「更多」菜单里。
assert.match(sidebar, /<AccountActionsRow t=\{t\} \/>/, '侧栏底部必须渲染一排账号动作按钮')
assert.match(row, /id: 'signin'/, '必须包含登录按钮')
assert.match(row, /id: 'settings'/, '必须包含设置按钮')
assert.match(row, /id: 'contact'/, '必须包含意见反馈按钮')
assert.equal(row.match(/account\.action\./g)?.length, 3, '一排只应该有登录、设置、意见反馈三个按钮')
// 宿主原生「更多」按钮必须被隐藏，避免出现两套入口。
assert.match(sidebar, /\.dcu-settings-seat \[aria-haspopup="menu"\]\[data-signed-out="true"\]\{display:none\}/, '未登录时必须隐藏宿主原生的更多按钮')
// 三个按钮必须真的排成一行。
assert.match(sidebar, /\.dcu-account-actions\{display:grid;grid-auto-flow:column/, '三个按钮必须在一排')
// 业务动作必须转发给宿主，不得自行实现登录或反馈。
assert.match(actions, /invokeAccountAction/, '必须把点击转发给宿主菜单项')
assert.match(actions, /\[role="menu"\] button\[role="menuitem"\]/, '必须按宿主菜单项的 role 定位')
assert.doesNotMatch(actions, /fetch\(|window\.open|localStorage/, '不得自行发起登录或反馈请求，业务仍在宿主')
// 宿主会给带快捷键的菜单项追加一段快捷键文本，精确相等会匹配不到「设置」。
assert.match(actions, /text\.startsWith\(label\)/, '菜单项匹配必须用前缀，不能精确相等（设置项带快捷键后缀）')
// 只在未登录状态生效。
assert.match(row, /if \(!signedOut\) return null/, '已登录时不得替换宿主的头像菜单')
// 文案
assert.equal(zh['account.action.signin'], '登录')
assert.equal(zh['account.action.settings'], '设置')
assert.equal(zh['account.action.contact'], '意见反馈')
assert.equal(en['account.action.signin'], 'Sign in')

console.log('✓ 未登录一排账号动作：三键直出、隐藏更多、转发宿主、已登录不干扰')
