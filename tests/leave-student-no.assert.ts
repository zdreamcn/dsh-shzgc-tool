/**
 * 请假审批列表：学号显示在姓名下方（需求）。
 *
 * 需求：① 表头仍叫「学生姓名」（学号是辅助信息）
 *       ② 学号小一号灰字
 *       ③ 行变高可接受
 *       ④ 只在列表加，详情弹窗不动
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const t = (m: string): void => { console.log(`✓ ${m}`) }
const read = (p: string): string =>
  readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8')

const view = read('client/LeaveApprovalView.tsx')

// ① 姓名单元格改成上下两层
assert.match(view, /<td className="dcu-leave-student">/, '姓名列要用专门的容器')
assert.match(view, /<div className="dcu-leave-student-name">\{row\.name\}<\/div>/, '名字在上')
assert.match(view, /<div className="dcu-leave-student-no" data-dcu-leave-cell-no="">\{row\.studentNo\}<\/div>/, '学号在下')
t('结构：姓名在上、学号在下（同一列）')

// ①b 属性名不能和筛选框重名
// `data-dcu-leave-student-no` 已经是筛选区学号输入框的属性，
// 单元格再用同名会让选择器命中错元素。
const cellAttr = (view.match(/data-dcu-leave-cell-no/g) ?? []).length
assert.ok(cellAttr >= 1, '单元格要用 data-dcu-leave-cell-no')
t('命名：单元格属性用 cell- 前缀，不与筛选框冲突')

// ② 表头不改
assert.match(view, /<th>\{t\('yiban\.colName'\)\}<\/th>/, '表头仍是「学生姓名」')
assert.doesNotMatch(view, /yiban\.colNameAndNo/, '不要新造表头 key')
t('表头：保持「学生姓名」不变')

// ③ 学号为空时不渲染，避免行高抖动
assert.match(view, /row\.studentNo === '' \? null/, '学号为空就不渲染这一行')
t('空值：学号为空不留空行')

// ④ 样式：小一号灰字 + 数字等宽
assert.match(view, /\.dcu-leave-student-name\{font-size:12\.5px/, '名字正常字号')
assert.match(view, /\.dcu-leave-student-no\{[\s\S]{0,160}font-size:11px/, '学号小一号')
assert.match(view, /\.dcu-leave-student-no\{[\s\S]{0,200}font-variant-numeric:tabular-nums/, '学号等宽数字（上下对齐）')
assert.match(view, /body\[data-ds-dark-theme\] \.dcu-leave-student-no\{/, '深色主题适配')
t('样式：小一号灰字、等宽数字、深色适配')

// ⑤ 详情弹窗不改（需求明确不加）
assert.match(view, /<p className="dcu-leave-review-subject"[\s\S]{0,120}\{reviewTarget\.row\.name\}/,
  '详情弹窗保持原样（只显示姓名）')
t('范围：只在列表加，详情弹窗不动')

console.log('\n✓ 请假审批：学号显示在姓名下方，表头不变，纯前端改动')
