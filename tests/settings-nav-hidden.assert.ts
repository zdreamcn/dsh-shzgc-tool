import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { HIDDEN_SETTINGS_SECTION_IDS, hideSettingsRows, orderSettingsRows } from '../src/client/settings-page-model.ts'

const rows = [
  { id: 'account', label: '账号', order: 0 },
  { id: 'models', label: '模型', order: 1 },
  { id: 'agent-presets', label: 'Agent预设', order: 2 },
  { id: 'plugins', label: '内置插件', order: 3 },
  { id: 'plugin-config', label: '插件管理', order: 4 },
  { id: 'agency-agents', label: '专家', order: 5 },
  { id: 'skills-manager', label: '技能', order: 6 },
  { id: 'connectors', label: '连接器', order: 7 },
  { id: 'im-assistant', label: 'IM助理', order: 8 },
  { id: 'about', label: '关于', order: 9 },
]

// 从设置导航移除的分区：
// - Agent预设 / 内置插件：产品要求不展示；
// - 专家 / 技能 / 连接器 / IM助理：入口已搬到工作台，设置里保留会出现第二份实例；
// - 本校账号 / 易班账号：用户嫌设置页列太多（只藏导航，注册和页面都还在）。
assert.deepEqual(
  HIDDEN_SETTINGS_SECTION_IDS,
  ['agent-presets', 'plugins', 'agency-agents', 'skills-manager', 'connectors', 'im-assistant',
    'jw-account', 'yiban-account'],
  '必须隐藏 Agent预设、内置插件、专家、技能、连接器、IM助理、本校账号、易班账号',
)
const shown = hideSettingsRows(rows).map(row => row.id)
assert.deepEqual(shown, ['account', 'models', 'plugin-config', 'about'], '导航中只应保留账号、模型、插件管理、关于')
for (const id of HIDDEN_SETTINGS_SECTION_IDS) assert.ok(!shown.includes(id), `${id} 必须隐藏`)

// 其它分区不能误伤
assert.ok(shown.includes('plugin-config'), '插件管理 不得被误伤（id 前缀相近）')
assert.ok(shown.includes('models'), '模型 不得被误伤')
assert.ok(shown.includes('account'), '账号 不得被误伤')

// 隐藏后顺序仍然正确
assert.deepEqual(orderSettingsRows(hideSettingsRows(rows)).map(r => r.id), ['account', 'models', 'plugin-config', 'about'])

// 空组保护：只隐藏不排序也不能改内容
assert.equal(hideSettingsRows([]).length, 0)
assert.equal(hideSettingsRows(rows, []).length, rows.length, '传入空隐藏表时应原样返回')

// 渲染层必须真的调用这个过滤，且不得渲染被移走分区的内容
// （否则深链跳转会让页面上出现第二份实例）。
const page = readFileSync(new URL('../src/client/CodexSettingsPage.tsx', import.meta.url), 'utf8')
assert.match(page, /hideSettingsRows\(rows\)/, '设置页导航必须对投影后的行做隐藏过滤')
assert.match(page, /orderSettingsRows\(filterSettingsRows\(hideSettingsRows\(rows\), query\)\)/, '隐藏必须发生在搜索与排序之前')
assert.match(page, /HIDDEN_SETTINGS_SECTION_IDS\.includes\(active\.id\)/, '设置页不得渲染被移走的分区内容')

console.log('✓ 设置导航隐藏：6 类分区不出现，其它项不受影响，内容也不再渲染')
