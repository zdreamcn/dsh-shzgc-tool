/**
 * 验证：切换选项卡时，每个页面的组件不会被卸载。
 *
 * 之前 WorkspaceContainer 只渲染当前活动选项卡，切走即卸载，
 * 所以切回来要重新加载（学生成绩要重新探测角色 + 拉字典，近 9 秒）。
 * 现在所有已打开的选项卡都常驻，用 hidden 切换可见性。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const t = (m: string): void => { console.log(`✓ ${m}`) }
const src = readFileSync(new URL('../src/client/WorkspaceContainer.tsx', import.meta.url), 'utf8')

// 1. 必须遍历全部选项卡渲染，而不是只渲染 current
assert.match(
  src,
  /state\.tabs\.map\(tab => \(/,
  '必须遍历全部选项卡渲染，否则切走就会卸载',
)
assert.doesNotMatch(
  src,
  /:\s*renderTab\(current\)\}/,
  '不得再「只渲染当前选项卡」',
)
t('选项卡常驻：遍历 state.tabs 渲染，而不是只渲染当前页')

// 2. 每个 pane 按 activeId 打标记并 hidden
assert.match(src, /data-dcu-ws-pane=\{tab\.id\}/, '每个 pane 要有稳定标识')
assert.match(src, /data-active=\{tab\.id === state\.activeId\}/, 'pane 要标记是否活动')
assert.match(src, /hidden=\{tab\.id !== state\.activeId\}/, '非活动 pane 用 hidden 隐藏（不卸载）')
t('可见性切换：hidden 隐藏而非卸载组件')

// 3. 样式必须真的把隐藏的 pane 藏起来
assert.match(src, /\.dcu-ws-pane\[hidden\]\{display:none\}/, 'hidden 的 pane 要 display:none')
assert.match(src, /\.dcu-ws-pane\{height:100%/, '可见 pane 要撑满内容区')
t('样式：隐藏的 pane 不占位，可见的撑满内容区')

// 4. key 用 tab.id，保证多个 pane 各自独立、不会被复用错乱
assert.match(src, /key=\{tab\.id\}/, 'pane 的 key 要用 tab.id，避免状态串台')
t('key 用 tab.id：各页面状态互不干扰')

console.log('\n✓ 工作台选项卡：页面常驻挂载，切换不再重新加载')
