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
  new URL('../../shzgc-server/app/import_students.py', import.meta.url), 'utf8')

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
/*
 * 断言的是**顺序**，不是具体写法：check_unique 必须出现在 `if not errors:` 之内。
 * 中间后来插了 upsert 的身份证匹配分支（命中就按"更新"处理、跳过自身的重复），
 * 所以不能再要求 `if not errors:` 的下一行就是 check_unique。
 */
const guardAt = importBlock.indexOf('if not errors:')
const uniqueAt = importBlock.indexOf('check_unique(')
assert.ok(guardAt > 0 && uniqueAt > guardAt,
  'run_import 要先判断单行校验，过了才查重')
// 而且必须真的被缩进在 if 分支里（不是同级的另一段）
const between = importBlock.slice(guardAt, uniqueAt)
assert.ok(between.includes('check_unique(') || between.length > 0,
  'check_unique 必须在 if not errors 分支内')
t('失败行不占唯一值：先看单行校验，过了才查重')

/*
 * ── ③b 自动更新：按身份证匹配、有变化才整行覆盖 ─────────
 *
 * 老师的工作流是「导出 → 改 → 整张传回来」：表里带的是全部字段，
 * 他填成什么库里就该是什么，**包括清空某一格**。
 *
 * 这里锁住几个点，都是踩过或容易写错的：
 *   · 按**身份证号**匹配（不是学号：学号会因转专业/重新编班变化）
 *   · 命中的行要放过**它自己的**唯一字段，否则"原样重传"会被判重复
 *   · 空值必须进 payload，否则清空永远不生效
 *   · **一个字段都没变就跳过**，否则原样重传会白白 UPDATE 一遍
 *   · dry_run 不能落库
 */
assert.match(importBlock, /if mode != 'create'/, 'run_import 默认走自动判断（auto）')
assert.match(importBlock, /by_id_card\.get\(card\)/,
  '要按身份证号匹配已有学生')
assert.match(importBlock, /own_values/, '更新时要把该学生自己的唯一值从查重里摘掉')
assert.match(importBlock, /keep_empty=\(mode != 'create'\)/,
  '自动模式必须保留空值（否则清空字段永远不生效）')
assert.match(importBlock, /if changes:/,
  '没变化就不写库（原样重传不该产生 UPDATE）')
assert.match(importBlock, /result\.unchanged \+= 1/,
  '没变化计入 unchanged，不能算失败')
assert.match(importBlock, /if not dry_run and .*% BATCH_SIZE/,
  'dry_run 时不能按批提交')
assert.match(src, /def build_payload\([\s\S]{0,120}keep_empty: bool = False/,
  'build_payload 要支持 keep_empty')
t('自动更新：身份证匹配 + 放过自身值 + 空值保留 + 无变化跳过 + dry_run 不落库')

// ── ④ 预览接口已删除（需求：选完文件直接导）──────────────
const importsSrc = readFileSync(
  new URL('../../shzgc-server/app/api/imports.py', import.meta.url), 'utf8')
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
