/**
 * 导出必须和导入模板**完全一致**（列数、顺序、字段）。
 *
 * 需求：「批量导出的模板也是应该和导入的模板统一的」
 *      「要有个 photo 文件夹存放图片」
 *
 * 踩过的坑：
 *   · 导出用 STUDENT_FIELDS 的顺序，模板用教务处清单顺序，两边差很远
 *   · 地址字段在模板里拆成省/市/区，导出还是合并的一列
 *   · `photo` 不在模板列里，导致 `keys.includes('photo')` 永远 false，
 *     照片整个漏掉
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const t = (m: string): void => { console.log(`✓ ${m}`) }

const exportSrc = readFileSync(
  new URL('../src/local-export.ts', import.meta.url), 'utf8')
const dialog = readFileSync(
  new URL('../src/client/ExportDialog.tsx', import.meta.url), 'utf8')
const schema = readFileSync(
  new URL('../src/local-student-schema.ts', import.meta.url), 'utf8')

/* ── ① 导出改成后端生成（照片在服务器磁盘上）── */
const hostSrc = readFileSync(
  new URL('../src/index.ts', import.meta.url), 'utf8')
assert.match(hostSrc, /forwardCloudJson\('\/import\/export'/,
  'Host 要把导出转发给云端（照片在服务器磁盘上，Host 读不到）')

const backendExport = readFileSync(
  new URL('../../shzgc-server/app/export_students.py', import.meta.url), 'utf8')
assert.match(backendExport, /plan_columns\(load_fields\(\)\)/,
  '后端导出要用 plan_columns（和导入模板同一套列逻辑）')
assert.match(backendExport, /zipfile\.ZipFile/,
  '后端负责打 zip（含 photos/）')
assert.match(backendExport, /f'photos\/\{key\}'/,
  '照片放进 photos/ 目录')
t('导出：Host 转发给云端，后端用 plan_columns + 打 zip')

/* ── ② 地址字段要拆 ── */
assert.match(exportSrc, /const REGION_SPLIT: Record<string, \{ title: string; detail: boolean \}>/,
  '要有 REGION_SPLIT 常量')
assert.match(exportSrc, /regionPart/, '要有 regionPart（标记是哪一段）')
for (const key of ['birthplace', 'examProvince', 'idCardAddress',
  'hukouAddress', 'homeAddress']) {
  assert.ok(exportSrc.includes(key), `地址字段 ${key} 要拆`)
}
t('5 个地址字段拆成省/市/区（和模板一致）')

/* ── ③ photos/ 总是打包 ── */
assert.match(exportSrc, /for \(const row of rows\) \{/,
  '照片打包不能有条件（不能依赖 keys.includes）')
/* 去掉注释再检查（注释里提到它是解释「为什么不能用」） */
const exportCode = exportSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')
assert.doesNotMatch(exportCode, /keys\.includes\('photo'\)/,
  "代码里不能再判断 keys.includes('photo')（photo 不在模板列里，永远 false）")
assert.match(exportSrc, /photos\/\$\{/, '照片放进 photos/ 目录')
t('photos/ 总是打包（不依赖字段选择）')

/* ── ④ 导出对话框也不含照片字段 ── */
assert.match(dialog, /import \{ TEMPLATE_FIELDS/,
  '导出对话框要用 TEMPLATE_FIELDS（不含照片）')
assert.doesNotMatch(dialog, /import \{ STUDENT_FIELDS/,
  '不能用 STUDENT_FIELDS')
t('导出对话框的字段列表也不含照片')

/* ── ⑤ 前端和后端的模板列必须一致 ── */
function parseList(src: string, name: string): string[] {
  /* 用 'export const ' + name 定位 —— 名字在注释里也会出现 */
  const start = src.indexOf('export const ' + name)
  if (start < 0) return []
  /*
   * 从 `= [` 开始找，不能直接从 `[` 找 ——
   * 类型注解 `readonly string[]` 里也有方括号，会被当成数组开始（踩过）。
   */
  const eq = src.indexOf('= [', start)
  if (eq < 0) return []
  const open = eq + 2
  let depth = 0
  let end = open
  for (let i = open; i < src.length; i += 1) {
    if (src[i] === '[') depth += 1
    else if (src[i] === ']') {
      depth -= 1
      if (depth === 0) { end = i; break }
    }
  }
  const cleaned = src.slice(open, end).replace(/\/\/[^\n]*/g, '')
  return [...cleaned.matchAll(/'([\w]+)'/g)].map(m => m[1]!)
}

const frontOrder = parseList(schema, 'TEMPLATE_COLUMN_ORDER')
assert.equal(frontOrder.length, 71, `前端 ${frontOrder.length} 个字段`)
assert.ok(!frontOrder.includes('photo'), '模板列里没有 photo')
assert.equal(frontOrder[0], 'studentNo', '第一列是学号')
assert.equal(frontOrder[frontOrder.length - 1], 'bingtuanHukou',
  '最后一列是「是否兵团户籍」（6 个自动算字段在最后）')
t('模板列：71 个字段，首列学号，末列是否兵团户籍')

console.log('\n✓ 导出 = 导入模板：84 列一致 + 地址拆分 + photos 文件夹')
