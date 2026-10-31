/**
 * 学生成绩：起始 / 终止学年学期都必选，且终止不得早于起始。
 *
 * ## 需求
 *
 * 1. 「起始学年学期」「终止学年学期」变成**必须选择**
 * 2. 「终止」的下拉内容必须在「起始」**之后**
 *
 * ## 实测到的两件事
 *
 * - `GradeOption.value` 是 6 位「年+学期」（`202612` = 2026-2027 第 2 学期），
 *   直接比字符串就是时间先后，不必解析。
 * - 教务字典**是降序的**：51 项，`203316` 在最前、`201703` 在最后。
 *   照搬会让「区间」看起来上下颠倒，所以界面按 value 升序展示。
 *
 * ## 为什么要拦住反区间
 *
 * 反区间上游会返回空结果，而且界面上看不出是自己填反了 ——
 * 用户只会以为「没数据」。所以在选择阶段就限制掉。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const t = (m: string): void => { console.log(`✓ ${m}`) }
const view = readFileSync(new URL('../src/client/GradesView.tsx', import.meta.url), 'utf8')
const zh = readFileSync(new URL('../src/client/locales.ts', import.meta.url), 'utf8')

// 两个下拉都必选，且不给「全部」
for (const id of ['termFrom', 'termTo']) {
  const block = new RegExp(`testId="${id}"[\\s\\S]{0,400}?onChange=`)
  const hit = block.exec(view)
  assert.ok(hit !== null, `要能找到 ${id} 下拉`)
  assert.match(hit[0], /required/, `${id} 必须标为必填`)
  assert.match(hit[0], /allowAll=\{false\}/, `${id} 不能给「全部」，必须选具体学期`)
}
t('必选：起始与终止学年学期都必填，且不提供「全部」')

// 终止的选项按起始过滤
assert.match(
  view,
  /return termFromOptions\.filter\(option => option\.value >= filter\.termFrom\)/,
  '终止选项要过滤掉早于起始的学期',
)
assert.match(
  view,
  /if \(filter\.termFrom === ''\) return termFromOptions/,
  '起始没选时终止给全量（此时无从比较）',
)
t('先后：终止下拉只保留不早于起始的学期')

// 字典降序 → 界面升序
assert.match(
  view,
  /\[\.\.\.meta\.terms\]\.sort\(\(a, b\) => a\.value\.localeCompare\(b\.value\)\)/,
  '教务字典是降序的，界面要按升序展示',
)
t('顺序：字典降序，界面按升序展示（符合区间的直觉）')

// 起始变化后，旧的终止可能变成反区间，要清空
assert.match(
  view,
  /termTo: prev\.termTo !== '' && value !== '' && prev\.termTo < value \? '' : prev\.termTo/,
  '起始往后调后，早于它的终止值要清空',
)
t('联动：起始调晚后，早于它的终止值被清空')

// 提交拦截
assert.match(view, /const missingTermText =/, '要有学年学期的必填校验')
assert.match(
  view,
  /if \(missingTermText !== ''\) \{[\s\S]{0,200}?return\s*\}/,
  '缺学年学期要拦下提交',
)
t('提交：缺学年学期不发请求')

// 三个提示文案都在两种语言里
for (const key of ['grades.requireTerm', 'grades.requireTermFrom', 'grades.requireTermTo']) {
  const count = zh.split(`'${key}'`).length - 1
  assert.equal(count, 2, `${key} 要在中英文里各有一条`)
}
t('文案：中英文各三条提示齐全')

console.log('\n✓ 学年学期：必选、终止不早于起始、升序展示、缺则拦截')
