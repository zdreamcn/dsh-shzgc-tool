/**
 * 本地列表对齐易班（需求）：12 列 + 冻结前 3 列 + 6 项筛选。
 *
 * 需求：
 *   ① 列顺序完全照易班（序号|照片|姓名|学号|性别|民族|政治面貌|班级|
 *      专业|身份证号|电话|操作）
 *   ② 序号每页从 1 开始
 *   ③ 空值显示「—」
 *   ④ 冻结到姓名列（序号+照片+姓名）
 *   ⑤ 易班列表也要冻结
 *   ⑥ 筛选界面照易班 6 项，但输入框模糊匹配，数据来自本地字典
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const t = (m: string): void => { console.log(`✓ ${m}`) }
const view = readFileSync(new URL('../src/client/StudentProfileView.tsx', import.meta.url), 'utf8')

// ① 12 列，顺序和易班一致
const localTable = view.slice(view.indexOf('data-dcu-sp-local-table'))
const headerOrder = [
  'student.colIndex', 'student.colPhoto', 'student.colName', 'student.colStudentNo',
  'student.colGender', 'student.colNation', 'student.colPolitical', 'student.colClass',
  'student.colMajor', 'student.colIdCard', 'student.colPhone', 'student.colAction',
]
let cursor = 0
for (const key of headerOrder) {
  const at = localTable.indexOf(key, cursor)
  assert.ok(at > cursor, `表头顺序不对：${key}`)
  cursor = at
}
t('列：12 列，顺序完全照易班')

// ② 序号每页从 1 开始
assert.match(localTable, /<td className="dcu-frozen-1">\{index \+ 1\}<\/td>/, '序号用页内索引 +1')
t('序号：每页从 1 开始')

// ③ 空值显示 —
for (const field of ['name', 'studentNo', 'gender', 'nation', 'political', 'className', 'major', 'idCard', 'phone']) {
  assert.match(localTable, new RegExp(`\\{student\\.${field} \\|\\| '—'\\}`), `${field} 空值要显示 —`)
}
t('空值：统一显示「—」')

// ④ 冻结前 3 列
const localTableStart = view.indexOf('data-dcu-sp-local-table')
const localTableBlock = view.slice(Math.max(0, localTableStart - 200), localTableStart + 3000)
assert.match(localTableBlock, /<table className="dcu-sp-table dcu-sp-frozen"/, '本地表要加冻结类')
assert.match(localTable, /<th className="dcu-frozen-1">/, '表头第 1 列冻结')
assert.match(localTable, /<th className="dcu-frozen-2">/, '表头第 2 列冻结')
assert.match(localTable, /<th className="dcu-frozen-3">/, '表头第 3 列冻结')
assert.match(view, /\.dcu-sp-frozen \.dcu-frozen-1\{left:0/, '第 1 列 sticky left:0')
assert.match(view, /\.dcu-sp-frozen \.dcu-frozen-3\{left:108px/, '第 3 列 sticky 偏移')
t('冻结：序号/照片/姓名 三列固定（sticky left）')

// ⑤ 易班列表也冻结
const yibanStart = view.indexOf('data-dcu-sp-table')
const yibanBlock = view.slice(Math.max(0, yibanStart - 200), yibanStart + 3000)
assert.match(yibanBlock, /<table className="dcu-sp-table dcu-sp-frozen"/, '易班表也要加冻结类')
assert.match(yibanBlock, /<td className="dcu-sp-num dcu-frozen-1">/, '易班序号列冻结')
t('易班：同样冻结前三列')

// ⑥ 6 项筛选
assert.match(view, /data-dcu-sp-local-filters=""/, '本地要有筛选区')
for (const key of ['filterCollege', 'filterMajor', 'filterClass', 'filterStudentNo', 'filterName', 'filterIdCard']) {
  assert.ok(view.includes(`const [${key}, set`), `缺少筛选状态 ${key}`)
}
assert.match(view, /data-dcu-sp-local-filter-no=""/, '学号筛选输入框')
assert.match(view, /data-dcu-sp-local-filter-name=""/, '姓名筛选输入框')
assert.match(view, /data-dcu-sp-local-filter-cert=""/, '身份证筛选输入框')
t('筛选：学院/专业/班级 + 学号/姓名/身份证 六项')

// ⑥b 下拉选项来自字典节点（和录入表单同一份）
assert.match(view, /nodes\.filter\(node => node\.kind === 'college'\)/, '学院选项来自字典')
assert.match(view, /node\.kind === 'major' && node\.parentId === college\.id/, '专业按学院联动')
assert.match(view, /node\.kind === 'class' && node\.parentId === major\.id/, '班级按专业联动')
t('字典联动：选项来自 dict 的层级树')

// ⑥c 输入框是模糊匹配（不是精确相等）
/*
 * 过滤**已经挪到后端**：进页面不再拉全部学生，
 * 老师填条件后带着条件去查，由后端做 ilike 包含匹配。
 * 所以这里检查的是"条件被传下去"和"后端用 ilike"。
 */
assert.match(view, /studentNo: filterStudentNo[\s\S]{0,120}name: filterName/,
  '把筛选条件传给后端（而不是拿回全量再在前端筛）')
const studentsApi = readFileSync(
  new URL('../../shzgc-server/app/api/students.py', import.meta.url), 'utf8')
assert.match(studentsApi, /Student\.student_no\.ilike\(/,
  '后端的学号搜索要用 ilike（包含匹配，大小写不敏感）')
assert.match(studentsApi, /Student\.name\.ilike\(/, '姓名同样用 ilike')
assert.match(studentsApi, /Student\.id_card\.ilike\(/, '身份证同样用 ilike')
t('模糊匹配：条件交给后端，用 ilike 做包含匹配')

// ⑥d 有「清除」按钮
assert.match(view, /data-dcu-sp-local-filter-clear=""/, '要有清除按钮')
t('操作：可一键清除全部筛选')

console.log('\n✓ 本地列表：12 列照易班、冻结前三列、六项模糊筛选、空值显示 —')
