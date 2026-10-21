import assert from 'node:assert/strict'
import {
  activateTab, activeTab, closeAllTabs, closeTab, emptyWorkspaceState, openTab,
  parseWorkspaceState, serializeWorkspaceState, WORKSPACE_STORAGE_KEY, type WorkspaceTab,
} from '../src/client/workspace-tabs.ts'

const timetable: WorkspaceTab = { id: 'timetable', labelKey: 'sidebar.timetable', kind: 'builtin' }
const experts: WorkspaceTab = { id: 'experts', labelKey: 'sidebar.experts', kind: 'settings', sectionId: 'agency-agents' }
const skills: WorkspaceTab = { id: 'skills', labelKey: 'sidebar.skills', kind: 'settings', sectionId: 'skills-manager' }

// 初始为空
let state = emptyWorkspaceState()
assert.deepEqual(state.tabs, [])
assert.equal(state.activeId, null)

// 先点先放：所有分组共用一条列表，按点击顺序排列
state = openTab(state, timetable)
state = openTab(state, experts)
state = openTab(state, skills)
assert.deepEqual(state.tabs.map(t => t.id), ['timetable', 'experts', 'skills'], '选项卡必须按点击先后排列')
assert.equal(state.activeId, 'skills', '最后点击的成为激活项')

// 重复点击同一项：只激活，不重复添加
state = openTab(state, timetable)
assert.deepEqual(state.tabs.map(t => t.id), ['timetable', 'experts', 'skills'], '重复打开不得新增选项卡')
assert.equal(state.activeId, 'timetable')

// 已激活且内容未变时返回同一对象，避免无意义重渲染
assert.equal(openTab(state, timetable), state)

// 切换
state = activateTab(state, 'experts')
assert.equal(state.activeId, 'experts')
assert.equal(activateTab(state, 'not-exist'), state, '不存在的选项卡不得切换')

// 关闭非当前项：激活项不变
state = closeTab(state, 'skills')
assert.deepEqual(state.tabs.map(t => t.id), ['timetable', 'experts'])
assert.equal(state.activeId, 'experts')

// 关闭当前项：优先右侧邻居，其次左侧
state = closeTab(state, 'experts')
assert.equal(state.activeId, 'timetable', '关闭当前项后应切到相邻选项卡')

// 关闭唯一项：回到空态
state = closeTab(state, 'timetable')
assert.deepEqual(state.tabs, [])
assert.equal(state.activeId, null)
assert.equal(activeTab(state), undefined)

// 关闭全部
state = openTab(openTab(emptyWorkspaceState(), timetable), experts)
state = closeAllTabs(state)
assert.deepEqual(state.tabs, [])

// 持久化：往返一致，settings 选项卡保留 sectionId
state = openTab(openTab(emptyWorkspaceState(), timetable), experts)
const restored = parseWorkspaceState(serializeWorkspaceState(state))
assert.deepEqual(restored.tabs.map(t => t.id), ['timetable', 'experts'])
assert.equal(restored.activeId, 'experts')
assert.equal(restored.tabs[1]?.sectionId, 'agency-agents', '设置类选项卡必须保留分区 id')

// 损坏数据必须安全退化
assert.deepEqual(parseWorkspaceState(null).tabs, [])
assert.deepEqual(parseWorkspaceState('not json').tabs, [])
assert.deepEqual(parseWorkspaceState('{"tabs":[{"id":"x"}]}').tabs, [], '缺字段的选项卡必须丢弃')
assert.deepEqual(parseWorkspaceState('{"tabs":[{"id":"a","labelKey":"k","kind":"settings"}]}').tabs, [], 'settings 缺 sectionId 必须丢弃')
assert.deepEqual(parseWorkspaceState('{"tabs":[{"id":"a","labelKey":"k","kind":"x"}]}').tabs, [], '未知 kind 必须丢弃')
assert.equal(
  parseWorkspaceState('{"tabs":[{"id":"a","labelKey":"k","kind":"builtin"}],"activeId":"zzz"}').activeId,
  'a',
  '激活项指向不存在时必须回退到第一个',
)
assert.equal(
  parseWorkspaceState('{"tabs":[{"id":"a","labelKey":"k","kind":"builtin"},{"id":"a","labelKey":"k2","kind":"builtin"}]}').tabs.length,
  1,
  '重复 id 只保留第一条',
)

// panel 类型：其他插件注册的主区域面板，必须保留 panelId
const automation: WorkspaceTab = { id: 'panel:automation', labelKey: 'sidebar.automationTask', kind: 'panel', panelId: 'automation-schedule' }
const restoredPanel = parseWorkspaceState(serializeWorkspaceState(openTab(emptyWorkspaceState(), automation)))
assert.equal(restoredPanel.tabs[0]?.panelId, 'automation-schedule', '插件面板必须保留 panelId')
assert.equal(restoredPanel.tabs[0]?.kind, 'panel')
assert.deepEqual(
  parseWorkspaceState('{"tabs":[{"id":"p","labelKey":"k","kind":"panel"}]}').tabs,
  [],
  'panel 缺 panelId 必须丢弃',
)

// 存储键已升级，避免读到旧的按分组存储格式
// v3 起会丢弃指向已下线入口的旧选项卡（否则标签显示成键名）。
assert.equal(WORKSPACE_STORAGE_KEY, 'dsh-codex-ui.workspace-tabs.v3')

console.log('✓ 工作台：单一列表、点击顺序、去重、切换、关闭、持久化与容错全部通过')
