import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { HIDDEN_SETTINGS_SECTION_IDS, hideSettingsRows, orderSettingsRows } from '../src/client/settings-page-model.ts'

const rows = [
  { id: 'account', label: '账号', order: 0 },
  { id: 'models', label: '模型', order: 1 },
  { id: 'agent-presets', label: 'Agent预设', order: 2 },
  { id: 'plugins', label: '内置插件', order: 3 },
  { id: 'plugin-config', label: '插件管理', order: 4 },
  { id: 'about', label: '关于', order: 5 },
]

// 两个分区必须被隐藏
assert.deepEqual(HIDDEN_SETTINGS_SECTION_IDS, ['agent-presets', 'plugins'], '必须隐藏 Agent预设 与 内置插件')
const shown = hideSettingsRows(rows).map(row => row.id)
assert.deepEqual(shown, ['account', 'models', 'plugin-config', 'about'], '导航中不得出现 agent-presets 与 plugins')
assert.ok(!shown.includes('agent-presets'), 'Agent预设 必须隐藏')
assert.ok(!shown.includes('plugins'), '内置插件 必须隐藏')
// 其它分区不能误伤
assert.ok(shown.includes('plugin-config'), '插件管理 不得被误伤（id 前缀相近）')
assert.ok(shown.includes('models'), '模型 不得被误伤')

// 隐藏后顺序仍然正确
assert.deepEqual(orderSettingsRows(hideSettingsRows(rows)).map(r => r.id), ['account', 'models', 'plugin-config', 'about'])

// 空组保护：只隐藏不排序也不能改内容
assert.equal(hideSettingsRows([]).length, 0)
assert.equal(hideSettingsRows(rows, []).length, rows.length, '传入空隐藏表时应原样返回')

// 渲染层必须真的调用这个过滤
const page = readFileSync(new URL('../src/client/CodexSettingsPage.tsx', import.meta.url), 'utf8')
assert.match(page, /hideSettingsRows\(rows\)/, '设置页导航必须对投影后的行做隐藏过滤')
assert.match(page, /orderSettingsRows\(filterSettingsRows\(hideSettingsRows\(rows\), query\)\)/, '隐藏必须发生在搜索与排序之前')

console.log('✓ 设置导航隐藏：Agent预设、内置插件 不出现，其它项不受影响')
