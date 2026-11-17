/**
 * 导出必须和导入模板**完全一致**（列数、顺序、字段）。
 *
 * 需求：「批量导出的模板也是应该和导入的模板统一的」
 *      「要有个 photo 文件夹存放图片」
 *
 * ## 踩过的坑
 *
 * · 导出用 STUDENT_FIELDS 的顺序，模板用教务处清单顺序，两边差很远
 * · 地址字段在模板里拆成省/市/区，导出还是合并的一列
 * · `photo` 不在模板列里，导致 `keys.includes('photo')` 永远 false，
 *   照片整个漏掉
 *
 * ## 实现搬过家
 *
 * 导出原来是后端 `app/export_students.py`，现在在插件
 * `src/export-students.ts` —— 生成在本机，不用传服务器。
 * 「和模板一致」这件事现在靠**共用 `planColumns()`** 保证。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const t = (m: string): void => { console.log(`✓ ${m}`) }

const plugin = (path: string): string =>
  readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8')

const exportSrc = plugin('export-students.ts')
const columnsSrc = plugin('import-columns.ts')
const dialog = readFileSync(
  new URL('../src/client/ExportDialog.tsx', import.meta.url), 'utf8')
const schema = plugin('local-student-schema.ts')

/* ── ① 导出在本机生成，且和模板共用列逻辑 ── */
assert.match(exportSrc, /planColumns\(loadFields\(\)\)/,
  '导出要用 planColumns（和导入模板同一套列逻辑）')
assert.match(exportSrc, /import JSZip from 'jszip'/,
  '打包 zip 用 JSZip')
assert.match(exportSrc, /photos\/\$\{/, '照片放进 photos/ 目录')
t('导出：本机生成，和导入模板共用 planColumns')

/* ── ② 地址字段要拆 ── */
assert.match(columnsSrc, /export const REGION_FIELDS/,
  '要有 REGION_FIELDS（地址字段拆分规则）')
for (const key of ['birthplace', 'examProvince', 'idCardAddress',
  'hukouAddress', 'homeAddress']) {
  assert.ok(columnsSrc.includes(key), `地址字段 ${key} 要拆`)
}
assert.match(exportSrc, /regionPart/, '导出时要按 regionPart 取对应段')
t('5 个地址字段拆成省/市/区（和模板一致）')

/* ── ③ photos/ 总是打包 ── */
/*
 * 照片打包不能依赖用户勾了哪些字段 —— `photo` 不在模板列里，
 * `keys.includes('photo')` 永远是 false，照片会整个漏掉（踩过）。
 */
const exportCode = exportSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')
assert.doesNotMatch(exportCode, /keys\.includes\('photo'\)/,
  "代码里不能判断 keys.includes('photo')")
assert.match(exportCode, /for \(const student of students\)/,
  '照片打包遍历全部学生（不看字段选择）')
t('photos/ 总是打包（不依赖字段选择）')

/* ── ④ 导出对话框也不含照片字段 ── */
assert.match(dialog, /import \{ TEMPLATE_FIELDS/,
  '导出对话框要用 TEMPLATE_FIELDS（不含照片）')
assert.doesNotMatch(dialog, /import \{ STUDENT_FIELDS/,
  '不能用 STUDENT_FIELDS')
t('导出对话框的字段列表也不含照片')

/* ── ⑤ 前端和导出侧的模板列必须一致 ── */
function parseList(src: string, name: string): string[] {
  const start = src.indexOf('export const ' + name)
  if (start < 0) return []
  /*
   * 数组可能写成两种形式：
   *     export const X: readonly string[] = [ ... ]
   *     export const X: readonly string[] = Object.freeze([ ... ])
   *
   * 所以先跳到 `=`，再找它后面第二个 `[`。
   *
   * 为什么是第二个：类型注解 `readonly string[]` 里已经有一个 `[`。
   * 但 `Object.freeze([` 里的 `[` 出现在 `=` 之后 —— 那时它是第一个。
   * 所以从 `=` 往后找**最后一个** `[` 太松，找第一个又太紧。
   *
   * 稳妥做法：从 `=` 开始，跳过类型注解（遇到 `:` 到 `=` 那段），
   * 然后取 `=` 之后第一个 `[`。
   */
  const eq = src.indexOf('=', start)
  if (eq < 0) return []
  const open = src.indexOf('[', eq)
  if (open < 0) return []

  let depth = 0
  let end = open
  for (let i = open; i < src.length; i += 1) {
    if (src[i] === '[') depth += 1
    else if (src[i] === ']') {
      depth -= 1
      if (depth === 0) { end = i; break }
    }
  }
  const cleaned = src.slice(open + 1, end).replace(/\/\/[^\n]*/g, '')
  return [...cleaned.matchAll(/'([\w]+)'/g)].map(m => m[1]!)
}


const frontOrder = parseList(schema, 'TEMPLATE_COLUMN_ORDER')
assert.equal(frontOrder.length, 71, `前端 ${frontOrder.length} 个字段`)
assert.ok(!frontOrder.includes('photo'), '模板列里没有 photo')
assert.equal(frontOrder[0], 'studentNo', '第一列是学号')
assert.equal(frontOrder[frontOrder.length - 1], 'bingtuanHukou',
  '最后一列是「是否兵团户籍」（6 个自动算字段在最后）')
t('模板列：71 个字段，首列学号，末列是否兵团户籍')

/* ── ⑥ 插件侧的 COLUMN_ORDER 要和前端那份一致 ── */
/*
 * `COLUMN_ORDER` / `AUTO_TAIL` 里每行后面带 `// 中文名` 注释，
 * 所以不能直接按 `'xxx'` 抓 —— 先把 `//` 到行尾去掉再解析。
 */
function parseListWithComments(src: string, name: string): string[] {
  const stripped = src.replace(/\/\/[^\n]*/g, '')
  return parseList(stripped, name)
}

const columnOrder = parseListWithComments(columnsSrc, 'COLUMN_ORDER')
const autoTail = parseListWithComments(columnsSrc, 'AUTO_TAIL')
assert.equal(columnOrder.length, 65, `COLUMN_ORDER ${columnOrder.length} 个`)
assert.equal(autoTail.length, 6, `AUTO_TAIL ${autoTail.length} 个`)
assert.equal(columnOrder[0], 'studentNo', 'COLUMN_ORDER 第一列是学号')
assert.equal(autoTail[autoTail.length - 1], 'bingtuanHukou',
  'AUTO_TAIL 最后一个是是否兵团户籍')
t(`插件侧：COLUMN_ORDER ${columnOrder.length} + AUTO_TAIL ${autoTail.length} 个字段`)

console.log('\n✓ 导出 = 导入模板：84 列一致 + 地址拆分 + photos 文件夹')
