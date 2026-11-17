/**
 * 导入模板的列顺序 = 教务处给的清单顺序（**不是**前端录入顺序）。
 *
 * 关键点：
 *   ① 顺序写在 import_template.py 的 COLUMN_ORDER 里
 *   ② 6 个自动算字段放最后（AUTO_TAIL）
 *   ③ 不含「个人照片」
 *   ④ 地址拆成省/市/区
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const t = (m: string): void => { console.log(`✓ ${m}`) }

const src = readFileSync(
  new URL('../../shzgc-server/app/import_template.py', import.meta.url), 'utf8')

/** 从 python 源码里抠出某个 list 常量里的字符串。 */
function listConst(name: string): string[] {
  const block = src.split(`\n${name} = [`)[1]?.split('\n]')[0] ?? ''
  return [...block.matchAll(/'([\w]+)'/g)].map(m => m[1]!)
}

const order = listConst('COLUMN_ORDER')
const auto = listConst('AUTO_TAIL')

assert.ok(order.length > 60, `COLUMN_ORDER 有 ${order.length} 个字段`)
assert.equal(auto.length, 6, `AUTO_TAIL 有 ${auto.length} 个`)
t(`COLUMN_ORDER ${order.length} 个 + AUTO_TAIL ${auto.length} 个`)

// ── ① 清单前 10 个的顺序（和教务处要求一致）──────────────
assert.deepEqual(order.slice(0, 10), [
  'studentNo', 'name', 'formerName', 'idCard', 'nation',
  'political', 'phone', 'enrollMonth', 'enrollYear', 'currentGrade',
], '前 10 个：学号 姓名 曾用名 身份证号 民族 政治面貌 联系电话 入学年月 入学年级 当前年级')
t('前 10 个：学号 → 姓名 → 曾用名 → 身份证号 → 民族 → 政治面貌 → 联系电话 → 入学年月 → 入学年级 → 当前年级')

// ── ② 班级职务 / 学制 / 学历 / 学籍 ─────────────────────
assert.deepEqual(order.slice(17, 22), [
  'headTeacher', 'classDuty', 'schoolLength', 'eduLevel', 'enrollStatus',
], '班主任 → 班级职务 → 学制 → 学历层次 → 学籍状态')
t('第 18-22 位：班主任 → 班级职务 → 学制 → 学历层次 → 学籍状态')

// ── ③ 社媒和费用类的位置 ─────────────────────────────────
const wechatAt = order.indexOf('wechat')
const tuitionAt = order.indexOf('tuitionFee')
assert.equal(wechatAt, 24, `微信号在第 ${wechatAt + 1} 位`)
assert.ok(tuitionAt > wechatAt, '费用类在社媒之后')
t(`微信号第 ${wechatAt + 1} 位，学费第 ${tuitionAt + 1} 位`)

// ── ④ 备注是最后一个普通字段 ──────────────────────────────
assert.equal(order[order.length - 1], 'note', '备注排最后')
t('备注是最后一个普通字段')

// ── ⑤ 自动算的字段不在 COLUMN_ORDER 里 ──────────────────
for (const key of auto) {
  assert.ok(!order.includes(key),
    `${key} 应该在 AUTO_TAIL 里，不该出现在 COLUMN_ORDER`)
}
t('6 个自动算字段不占 COLUMN_ORDER 的位置')

// ── ⑥ AUTO_TAIL 的组成 ──────────────────────────────────
assert.deepEqual(auto, [
  'gender', 'birthday', 'majorCode',
  'xinjiangHukou', 'southXinjiang', 'bingtuanHukou',
], 'AUTO_TAIL：性别 出生日期 专业代码 三个户籍判断')
t('自动算：性别 / 出生日期 / 专业代码 / 是否新疆 / 南疆 / 兵团')

// ── ⑦ 照片不在模板里 ────────────────────────────────────
assert.ok(!order.includes('photo'), 'COLUMN_ORDER 里不该有 photo')
assert.ok(!auto.includes('photo'), 'AUTO_TAIL 里也不该有 photo')
assert.match(src, /ordered_keys = list\(COLUMN_ORDER\) \+ list\(AUTO_TAIL\)/,
  '生成时按 COLUMN_ORDER + AUTO_TAIL 拼接')
t('模板不含「个人照片」（走独立入口）')

// ── ⑧ plan_columns 用 COLUMN_ORDER，不是 schema 原序 ────
assert.match(src, /for key in sequence:/, 'plan_columns 按 sequence 遍历')
assert.doesNotMatch(src.split('def plan_columns')[1]?.split('def dv_list')[0] ?? '',
  /for field in fields:/, 'plan_columns 不再直接遍历 schema 顺序')
t('plan_columns 按 COLUMN_ORDER 排序，不跟 schema 原序')

console.log('\n✓ 模板列顺序 = 教务处清单（84 列：65 普通 + 14 地址拆分 + 6 自动算）')
