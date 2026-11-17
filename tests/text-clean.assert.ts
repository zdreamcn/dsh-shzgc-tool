/**
 * 空格清理的约定。
 *
 * 需求（用户）：「不管是新增、还是批量导入，如果数据里面有空格啥的，
 * 要把空格删除。比如 `张 梦翔`、`  张梦翔`、`张梦翔  `，全部变成 `张梦翔`」
 *
 * 为什么要清：这些空格肉眼很难发现，但会让「张三」和「张 三」变成
 * 两个人 —— 搜索匹配不上、唯一性校验失效、字典匹配全对不上。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const t = (message: string): void => { console.log(`✓ ${message}`) }

const backend = (path: string): string =>
  readFileSync(new URL(`../../shzgc-server/app/${path}`, import.meta.url), 'utf8')

const clean = backend('text_clean.py')
const students = backend('api/students.py')
const importer = backend('import_students.py')
const schema = readFileSync(
  new URL('../src/local-student-schema.ts', import.meta.url), 'utf8')
const form = readFileSync(
  new URL('../src/client/StudentFormPanel.tsx', import.meta.url), 'utf8')

/* ---------------- 一、清理范围 ---------------- */

/*
 * 不只是 `trim()` —— **中间的空格也要去掉**。
 * 用户举的例子「张 梦翔」中间就有空格。
 */
assert.ok(clean.includes('_STRIP_RE = re.compile'), '要用正则匹配空白')
assert.match(clean, /_STRIP_RE\.sub\('', value\)/, 'sub 空串 = 全去')
assert.doesNotMatch(clean, /^\s*return value\.strip\(\)/m,
  '不能只用 strip()（那只去首尾）')

/*
 * 「看不见但会捣乱」的字符：全角空格、零宽空格、BOM 等。
 * 从 Excel / 网页复制数据时经常带进来。
 */
for (const [label, code] of [
  ['全角空格', '\\u3000'],
  ['零宽空格', '\\u200b'],
  ['BOM', '\\ufeff'],
]) {
  assert.ok(clean.includes(code), `要清理${label}（${code}）`)
}

/* ---------------- 二、备注例外 ---------------- */

/*
 * 备注**完全不动**（连首尾空格都不去）—— 用户明确要求。
 * 理由：老师可能在备注里写多行说明，清理会把格式毁掉。
 */
assert.match(clean, /PRESERVE_FIELDS = frozenset\(\{'note'\}\)/, '备注要在保留名单里')
assert.match(clean, /if key in skip:\s*\n\s*result\[key\] = value/, '保留字段原样写入')
t('清理：全去空白和不可见字符；备注完全不动')

/* ---------------- 三、三个入口都清理 ---------------- */

/*
 * 新增、更新、批量导入 —— 三个入口都要清。
 * 少一个就会出现「新增时干净、导入时脏」的不一致。
 */
const createBlock = students.slice(students.indexOf('def create_student('))
assert.match(createBlock.slice(0, 400), /clean_payload\(body\.model_dump\(\)\)/,
  '新增学生要清理')

const updateBlock = students.slice(students.indexOf('def update_student('))
assert.match(updateBlock.slice(0, 900), /changes = clean_payload\(changes\)/,
  '更新学生要清理')

/*
 * 批量导入没有「失焦」这一步 —— 读进 Excel 那一行就是唯一的机会。
 */
assert.match(importer, /from \.text_clean import clean_text/, '导入要引入清理函数')
assert.match(importer, /text = raw if header == note_label else clean_text\(raw\)/,
  '导入时非备注列清理，备注列原样')
t('三个入口：新增 / 更新 / 批量导入 都会清理')

/* ---------------- 四、前端同步 ---------------- */

/*
 * 前端也要清 —— 老师打字时就能看到值变干净了（失焦时）。
 * 提交时再清一次兜底（用户可能直接点保存，最后一个框没失焦过）。
 */
assert.match(schema, /export function cleanText/, '前端要有清理函数')
assert.match(schema, /export function cleanFieldValue/, '按字段清理（跳过备注）')
assert.match(schema, /if \(key === 'note'\) return value/, '备注在前端也不动')
assert.match(schema, /export function cleanStudentForm/, '提交前整份清理')

// 失焦时清理并回写
assert.match(form, /const cleaned = cleanFieldValue\(field\.key, raw\)/,
  '失焦时要清理')
assert.match(form, /if \(cleaned !== raw\) onChange\(field\.key, cleaned\)/,
  '清理结果要回写到输入框（否则用户看不到变化）')

/* 前后端规则必须一致，否则「填着没问题、保存后被改掉」 */
const frontInvisible = schema.match(/const INVISIBLE = '([^']+)'/)
const backInvisible = clean.match(/_INVISIBLE = '([^']+)'/)
assert.ok(frontInvisible !== null && backInvisible !== null, '两边都要有不可见字符清单')
assert.equal(frontInvisible![1], backInvisible![1],
  '前后端的不可见字符清单必须完全一致')
t('前端：失焦时清理并回写 + 提交时兜底；前后端规则一致')

console.log('\n✓ 空格清理：三个入口 + 备注例外 + 前后端一致 全部到位')
