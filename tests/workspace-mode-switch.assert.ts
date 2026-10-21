import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const sidebar = readFileSync(new URL('../src/client/CodexSidebar.tsx', import.meta.url), 'utf8')
const modeSwitch = readFileSync(new URL('../src/client/WorkspaceModeSwitch.tsx', import.meta.url), 'utf8')
const modeSlot = readFileSync(new URL('../src/client/workspace-mode-slot.ts', import.meta.url), 'utf8')
const clientIndex = readFileSync(new URL('../src/client/index.ts', import.meta.url), 'utf8')

// 切换器必须注册进宿主顶栏插槽，成为布局的一部分。
// 曾经用 position:fixed 浮层叠加，结果盖住会话标题与「智能体团队」（穿模）。
assert.match(modeSlot, /conversation\.header\.leading/, '必须注册到会话顶栏 leading 插槽')
assert.match(modeSlot, /slots\.inject\(WORKSPACE_MODE_SLOT/, '注册必须走 inject，等待宿主声明')
assert.match(clientIndex, /registerWorkspaceModeSwitch\(ctx/, '插件入口必须调用切换器注册')

// 侧栏不再渲染切换器（否则会和顶栏插槽重复，或再次出现浮层遮挡）。
assert.doesNotMatch(sidebar, /<WorkspaceModeSwitch/, '侧栏不得再渲染切换器')
assert.doesNotMatch(sidebar, /createPortal/, '侧栏不得再用 portal 摆放切换器')

// 切换器不得再使用固定定位覆盖内容。
assert.doesNotMatch(modeSwitch, /position:fixed/, '切换器不得用 fixed 覆盖既有内容')
assert.doesNotMatch(modeSwitch, /measureModeAnchor|SIDEBAR_COLUMN_SELECTOR/, '不得再按侧栏边缘手工定位')

// 文案跟随分组，点击走 layout.selectPanel。
// 文案固定为「会话」「工作台」：所有分组共用一个工作台，不再随分组变化。
assert.match(modeSwitch, /workspace\.modeConversation/, '会话固定文案')
assert.match(modeSwitch, /workspace\.modeWorkspace/, '工作台固定文案')
assert.doesNotMatch(modeSwitch, /sidebar\.teacherWork|sidebar\.studentWork/, '切换器文案不得再跟随分组名')
assert.match(modeSwitch, /selectLayoutPanel\(layout/, '点击必须通过 layout.selectPanel 切换主区域')
assert.match(modeSwitch, /selectLayoutPanel\(layout, WORKSPACE_PANEL_ID\)/, '必须切到唯一的工作台面板')
assert.doesNotMatch(modeSwitch, /WORKSPACE_PANEL_IDS/, '不得再有按分组区分的工作台 id')

console.log('✓ 切换器：注册进会话顶栏插槽，文案固定为会话/工作台，点击切到统一工作台')
