/**
 * 学生详情弹框：默认只读 + 切换编辑状态 + Toast（需求 A 方案）。
 *
 * 需求：
 *   - 列表「编辑」→「详情」，打开时只读
 *   - 底部：只读 `[切换编辑状态][关闭]`，编辑 `[保存][取消编辑][关闭]`
 *   - 点击都给 Toast：已切换编辑状态 / 已取消编辑 / 已保存成功 / 保存失败
 *   - 保存成功不关弹框（⑥A）
 *   - 有未保存改动点关闭：先提示，再点才关（①B）
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const t = (m: string): void => { console.log(`✓ ${m}`) }
const read = (p: string): string =>
  readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8')

const view = read('client/StudentProfileView.tsx')
const form = read('client/StudentFormPanel.tsx')
const toast = read('client/Toast.tsx')
const locales = read('client/locales.ts')

// ① 列表按钮改成「详情」
assert.match(view, /data-dcu-sp-local-detail=""[\s\S]{0,80}\{t\('student\.detail'\)\}/, '列表按钮叫「详情」')
assert.doesNotMatch(view, /onClick=\{\(\) => startEdit\(student\)\}>\{t\('student\.edit'\)\}/, '不再直接叫「编辑」')
t('列表：操作列按钮从「编辑」改为「详情」')

// ② 打开详情默认只读
assert.match(view, /const \[readOnly, setReadOnly\] = useState\(false\)/, '要有只读状态')
assert.match(view, /const startEdit =[\s\S]{0,600}setReadOnly\(true\)/, '点详情后进入只读')
assert.match(view, /const startAdd =[\s\S]{0,300}setReadOnly\(false\)/, '新增不是只读')
t('状态：详情默认只读，新增直接可编辑')

// ③ 底部两套按钮
/*
 * 注意：按钮区最外层多了一层 `topTab === 'yiban' ? null : ...` ——
 * 切到易班信息时只留「关闭」（那边是只读的教务数据）。
 */
assert.match(form, /\{topTab === 'yiban'[\s\S]{0,2000}data-dcu-stf-toggle=""/, '只读时显示「切换编辑状态」')
assert.match(form, /\{editing && <button[^>]*data-dcu-stf-cancel-edit=""/, '编辑时额外显示「取消编辑」')
assert.match(form, /data-dcu-stf-save=""/, '编辑时显示「保存」')
assert.match(form, /data-dcu-stf-close=""/, '「关闭」一直在最右')
/* 保存占的是切换编辑状态原来的位置（左边第一个） */
const readonlyBranch = form.indexOf('topTab === \'yiban\'')
const toggleIdx = form.indexOf('data-dcu-stf-toggle', readonlyBranch)
const saveIdx = form.indexOf('data-dcu-stf-save', readonlyBranch)
assert.ok(toggleIdx > 0 && saveIdx > toggleIdx, '保存/切换编辑在首位，关闭在后')
t('按钮：只读 [切换编辑状态][关闭]，编辑 [保存][取消编辑][关闭]')

// ④ 只读时控件不可交互
assert.match(form, /inert: ''/, '只读字段要 inert（浏览器层禁交互）')
assert.match(form, /data-readonly=\{readOnly \? 'true' : undefined\}/, '字段带只读标记')
assert.match(form, /\.dcu-stf-field\[data-readonly="true"\] \.dcu-stf-control input/, '只读要有视觉样式')
t('只读：inert 禁止交互 + 灰底虚线样式')

// ⑤ Toast 四类文案
for (const key of ['editOn', 'editOff', 'saved', 'saveFailed', 'dirty']) {
  assert.match(locales, new RegExp(`'student\\.toast\\.${key}'`), `要有 ${key} 文案`)
}
assert.match(view, /toast\.show\(t\('student\.toast\.saved'\), 'success'\)/, '保存成功用绿色 Toast')
assert.match(view, /toast\.show\(t\('student\.toast\.saveFailed'\), 'error'\)/, '保存失败用红色 Toast')
assert.match(view, /toast\.show\(t\('student\.toast\.editOn'\)/, '切换编辑有提示')
assert.match(view, /toast\.show\(t\('student\.toast\.editOff'\)/, '取消编辑有提示')
t('Toast：切换/取消/成功/失败/未保存 五类提示齐备')

// ⑥ Toast 必须盖在弹框之上
assert.match(toast, /z-index:\$\{Z\.alert\}/, 'Toast 用最高层 Z.alert')
assert.match(toast, /role="status"/, '无障碍：不抢焦点')
t('Toast：Z.alert 层级 + role=status')

// ⑦ 保存成功不关弹框（⑥A）
assert.match(view, /setReadOnly\(true\)[\s\S]{0,200}toast\.show\(t\('student\.toast\.saved'\)/,
  '保存后回到只读、留在弹框')
assert.doesNotMatch(
  view,
  /await updateLocalStudent\(editingId, payload\)[\s\S]{0,200}setEditing\(undefined\)/,
  '保存成功后不能关闭弹框',
)
t('保存：成功后不关弹框，回到只读态')

// ⑧ 有未保存改动，关闭要点两次（①B）
assert.match(view, /const closeDialog = \(\): void => \{[\s\S]{0,400}hasChanges\(\) && !closeArmed/,
  '关闭前检查未保存改动')
assert.match(view, /setCloseArmed\(true\)[\s\S]{0,120}student\.toast\.dirty/, '第一次点只提示')
t('关闭：有改动先 Toast 提示，再点一次才关')

console.log('\n✓ 学生详情：默认只读、切换编辑、取消编辑、Toast 提示、保存不关框')
