import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const panels = readFileSync(new URL('../src/client/workspace-panels.ts', import.meta.url), 'utf8')
const container = readFileSync(new URL('../src/client/WorkspaceContainer.tsx', import.meta.url), 'utf8')
const sidebar = readFileSync(new URL('../src/client/CodexSidebar.tsx', import.meta.url), 'utf8')
const model = readFileSync(new URL('../src/client/settings-page-model.ts', import.meta.url), 'utf8')
const settingsPage = readFileSync(new URL('../src/client/CodexSettingsPage.tsx', import.meta.url), 'utf8')

// main 是 keyed 插槽：宿主按 options.key 匹配 entryKey。
// 用 id 注册会导致 selectPanel 匹配不到任何条目，点击子菜单毫无反应。
assert.match(panels, /name: 'main', key/, '工作台必须用 key 注册 main 条目')
assert.doesNotMatch(panels, /name: 'main', id/, '不得用 id 注册 main 条目')
assert.match(panels, /export const WORKSPACE_PANEL_ID = 'dcu-workspace'/, '所有分组共用一个工作台面板')
assert.doesNotMatch(panels, /teacher|students/, '不得再按分组拆多个工作台面板')

// 容器：只有选项卡条 + 内容区，不再有分组标题行。
assert.doesNotMatch(container, /dcu-ws-head/, '工作台容器不得再有分组标题行')
assert.match(container, /dcu-ws-tabs/, '必须有选项卡条')
assert.match(container, /dcu-ws-body/, '必须有内容区')

// 拖出为浮层：靠指针位移判定，超过阈值才触发。
assert.match(container, /DETACH_THRESHOLD/, '必须有拖出阈值，避免点击被误判为拖拽')
assert.match(container, /FloatingTabWindow/, '拖出后必须渲染浮层')
assert.match(container, /store\.close\(tab\.id\)/, '拖出后原选项卡必须消失')

// 侧栏：所有子项都打开同一个工作台；「定时任务」已移除。
assert.match(sidebar, /WORKSPACE_PANEL_ID/, '子项点击后切到统一工作台')
// 只检查菜单项定义处，避免误伤搜索项与页签里对 sidebar.schedule 的其它用法。
const generalEntries = sidebar.slice(sidebar.indexOf('const GENERAL_MENU_ENTRIES'), sidebar.indexOf('const TEACHER_MENU_ENTRIES'))
assert.doesNotMatch(generalEntries, /sidebar\.schedule/, '通用功能菜单里不得再有「定时任务」（绑定的是已卸载插件）')
assert.match(sidebar, /sectionId: 'agency-agents'/, '专家进工作台')
// 「技能」「连接器」入口已从通用功能删除（用户要求）。
assert.doesNotMatch(generalEntries, /sidebar\.skills/, '通用功能菜单里不得再有技能')
assert.doesNotMatch(generalEntries, /sidebar\.connectors/, '通用功能菜单里不得再有连接器')
assert.match(sidebar, /sectionId: 'im-assistant'/, 'IM助理进工作台')
assert.match(sidebar, /kind: 'builtin'/, '课表等自有页面用 builtin')

// 设置导航：这些入口已搬到工作台，设置里不再出现，且内容也不再渲染，
// 避免出现第二份实例。
for (const id of ['agency-agents', 'skills-manager', 'connectors', 'im-assistant']) {
  assert.match(model, new RegExp(`'${id}'`), `设置导航必须过滤 ${id}`)
}
assert.match(settingsPage, /HIDDEN_SETTINGS_SECTION_IDS\.includes\(active\.id\)/, '设置页不得渲染被移走的分区内容')

// 设置分区搬进工作台后必须保留设置页的留白容器，否则会贴边、内容拉满整行。
const panelSource = readFileSync(new URL('../src/client/WorkspacePanel.tsx', import.meta.url), 'utf8')
assert.match(panelSource, /dcu-settings-inner/, '设置内容必须套用 .dcu-settings-inner 保留边距与最大宽度')
assert.match(panelSource, /settingsPageStyles/, '工作台必须引入设置页样式表，否则 .dcu-settings-inner 不生效')
assert.match(panelSource, /padded=\{activeKind !== 'settings'\}/, '设置内容自带留白，内容区不得再叠内边距（否则双倍边距）')

// 插件面板（如自动化任务）的内容注册在 main 插槽、key 与侧栏 id 相同。
// 但宿主限制 renderSlot 只能渲染本条目声明过的子槽，跨条目借用 main 会得到空白，
// 因此必须像 plugin-config.ts 那样直接从条目取 component 渲染，并绑定它自己的 inject/props。
assert.match(panelSource, /entriesOfSlot\?\.\('main'\)/, '必须从 main 插槽条目里取面板组件')
assert.match(panelSource, /createElement\(entry\.component as never, entry\.props\)/, '必须用条目自己的 component + 绑定后的 props 渲染')
assert.match(panelSource, /entry\.inject as \(\) => Record<string, unknown>/, '必须绑定条目自己声明的 inject 能力，否则组件拿到空 props')
assert.match(panelSource, /use\$\{name\[0\]/, 'hooks 必须转成 use<Name> 形式')
assert.doesNotMatch(panelSource, /renderSlot\('sidebar\.panellist'/, '不得用 panellist 取面板内容（只提供图标）')
assert.doesNotMatch(panelSource, /renderSlot\('main'/, '不得用 renderSlot 跨条目借用 main（会被宿主拒绝，表现为空白）')
assert.match(panelSource, /EmbedFallbackNotice/, '取不到面板时必须给出提示而不是空白')

console.log('✓ 统一工作台：单一面板、无标题行、全部子项入台、定时任务已删、设置页只剩一份')
