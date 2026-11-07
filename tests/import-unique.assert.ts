/**
 * 唯一性查重必须真的生效。
 *
 * 背景（两个真实 bug，都是实测发现的）：
 *
 * ① **key 对不上导致查重完全失效**
 *    `UNIQUE_FIELDS` 里是数据库列名 `student_no`，
 *    而 `build_payload` 出来的是 camelCase `studentNo`。
 *    `payload.get('student_no')` 永远 None → 每一行都「没有重复」→ 脏数据全进。
 *
 * ② **失败行占住了唯一值**
 *    只要值非空就记进 `seen_in_batch`，包括那些因为「缺姓名」而失败的行。
 *    结果后面真正完整、同学号的那行被判「和第 X 行重复」，
 *    本该导入的行被一条废行挡掉（表现：预览 18 条、只进 8 条）。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const t = (m: string): void => { console.log(`✓ ${m}`) }

const src = readFileSync(
  new URL('../backend/app/import_students.py', import.meta.url), 'utf8')

// ── ① 必须有列名 → 字段名的转换 ──────────────────────────
assert.match(src, /def column_to_field\(column: str\) -> str:/,
  '要有 column_to_field（把 student_no 转成 studentNo）')
assert.match(src, /return head \+ "".join\(word\.capitalize\(\) for word in rest\)/,
  '转换规则：下划线分段后首字母大写拼接')
t('有 column_to_field：student_no → studentNo')

// ── ② check_unique 必须用它取 payload ────────────────────
const checkBlock = src.split('def check_unique(')[1]?.split('\ndef ')[0] ?? ''
assert.match(checkBlock, /payload\.get\(column_to_field\(col\)\)/,
  'check_unique 取 payload 时要用 column_to_field 转换')
assert.doesNotMatch(checkBlock, /payload\.get\(col\)/,
  '不能直接 payload.get(col)（col 是列名，取不到）')
t('check_unique 取 payload 时做了列名转换')

// ── ③ 只有单行校验过了才查重并占位 ──────────────────────
const importBlock = src.split('def run_import(')[1] ?? ''
assert.match(importBlock, /if not errors:\s*\n\s*errors\.extend\(check_unique\(/,
  'run_import 要先判断单行校验，过了才查重')
t('失败行不占唯一值：先看单行校验，过了才占位')

// ── ④ 预览接口已删除（需求：选完文件直接导）──────────────
const importsSrc = readFileSync(
  new URL('../backend/app/api/imports.py', import.meta.url), 'utf8')
assert.doesNotMatch(importsSrc, /'\/preview'/,
  '预览接口已删除（需求：直接导入，不做预览）')
assert.match(src, /check_unique\(/, 'run_import 里要调 check_unique')
t('预览接口已删除，查重只有 run_import 一处')

// ── ⑤ existing 只扫一遍表 ───────────────────────────────
assert.match(src, /def load_existing_unique\(/, '有 load_existing_unique')
const loadBlock = src.split('def load_existing_unique(')[1]?.split('\ndef ')[0] ?? ''
assert.equal((loadBlock.match(/db\.scalars\(select\(/g) ?? []).length, 1,
  'load_existing_unique 只查一次表（不是每个字段查一次）')
t('查已有唯一值只扫一遍表')

console.log('\n✓ 唯一性查重：key 转换正确、失败行不占位、预览和导入一致')
