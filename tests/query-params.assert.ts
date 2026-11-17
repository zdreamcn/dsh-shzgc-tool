/**
 * 列表筛选参数必须全部可选（踩过的坑）。
 *
 * ## 背景
 *
 * 批量把 21 个字段改成必填时，误改了 `StudentQuerySchema` ——
 * 那是**列表查询的参数**，college / major / className 没有默认值，
 * FastAPI 就当成必填 query 参数。
 *
 * 结果：`GET /api/students?page=1&pageSize=200` 直接 400，
 * 界面上学生列表和所有下拉框全空。排查了很久才发现。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const t = (m: string): void => { console.log(`✓ ${m}`) }

const schemas = readFileSync(
  new URL('../../shzgc-server/app/schemas.py', import.meta.url), 'utf8')

const block = schemas.slice(
  schemas.indexOf('class StudentQuerySchema'),
  schemas.indexOf('class DictNodeOut'),
)

/* 筛选参数一个都不能是 Field(...) */
const offenders = block
  .split('\n')
  .filter(line => /^\s{4}\w+:/.test(line) && line.includes('Field(...'))
assert.deepEqual(
  offenders.map(line => line.trim()),
  [],
  `筛选参数不能必填：\n${offenders.join('\n')}`,
)
t('筛选参数：全部可选，不传就是不筛')

/* 每个筛选字段都要有默认值 */
for (const field of ['college', 'major', 'class_name', 'student_no', 'name', 'id_card']) {
  const line = block.split('\n').find(l => l.trim().startsWith(`${field}:`))
  assert.ok(line !== undefined, `缺少筛选字段 ${field}`)
  assert.match(
    line, /=\s*(''|Field\('')/, `${field} 应有空串默认值，否则会变成必填 query 参数`,
  )
}
t('六个筛选字段：都有空串默认值')

/* 分页参数要有边界但没有必填 */
assert.match(block, /page: int = Field\(1, ge=1\)/, 'page 默认 1')
/*
 * 上限从 200 放宽到 500：在校证明那边老师要一次给 8~9 个班开证明，
 * 200 条不够用（一个年级几百人）。
 */
assert.match(block, /page_size: int = Field\(15, ge=1, le=500, alias='pageSize'\)/, 'pageSize 默认 15，上限 500')
t('分页：page 默认 1，pageSize 默认 15（上限 500）')

/* 修改学生时必填字段也要拦（PATCH 字段全可选） */
const students = readFileSync(
  new URL('../../shzgc-server/app/api/students.py', import.meta.url), 'utf8')
assert.match(students, /def _check_required\(merged: dict\)/, '要有必填检查函数')
assert.match(students, /_check_required\(merged\)/, '修改时调用必填检查')
assert.match(students, /以下必填字段不能为空/, '错误提示要说清哪些字段为空')
t('修改：必填字段不接受空值（PATCH 也能拦）')

/*
 * merged 必须装**全部列**，不能只装唯一字段。
 *
 * 踩过的坑：merged 只装了 UNIQUE_FIELDS（10 个），
 * _check_required 去读 name/gender/nation 时全是 None，
 * 于是每次只改一个字段（比如只传 photo）都报「必填字段不能为空」。
 */
assert.match(
  students,
  /merged = \{col\.name: getattr\(student, col\.name\) for col in Student\.__table__\.columns\}/,
  'merged 要用全部列打底',
)
assert.doesNotMatch(
  students,
  /merged = \{col: getattr\(student, col\) for col, _ in UNIQUE_FIELDS\}/,
  'merged 不能只装唯一字段（会导致必填检查误报）',
)
t('修改：merged 用全部列打底，只改一个字段也不会误报')

console.log('\n✓ 筛选参数可选、分页有边界、修改时必填仍受保护')
