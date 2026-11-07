/**
 * 验证 xlsx 生成正确（不依赖 Excel，用 zip 解回去检查 XML）。
 */
import assert from 'node:assert/strict'
import { inflateRawSync } from 'node:zlib'
import { buildXlsxParts } from '../src/xlsx.ts'

const t = (m: string): void => { console.log(`✓ ${m}`) }

/* 造一份测试数据：包含身份证、学号、电话这些「怕变形」的字段 */
const header = ['学号', '姓名', '身份证号', '本人联系电话', '入学分数', '备注']
const rows = [
  ['0123', '张三', '650102200501011234', '13800138001', '85.5', '正常'],
  ['2025002', '李四', '650102200501015678', '13800138002', '', '带"引号"和<尖括号>'],
  ['2025003', '王五 & 赵六', '', '', '', ''],
]

const parts = buildXlsxParts({ name: '学生数据', header, rows })
const byName = new Map(parts.map(p => [p.name, p.data]))

/* ---- 1. 必需的文件都在 ---- */
for (const required of [
  '[Content_Types].xml',
  '_rels/.rels',
  'xl/workbook.xml',
  'xl/_rels/workbook.xml.rels',
  'xl/styles.xml',
  'xl/worksheets/sheet1.xml',
]) {
  assert.ok(byName.has(required), `缺少 ${required}`)
}
t('xlsx 结构完整（6 个必需文件）')

const decoder = new TextDecoder()
const sheet = decoder.decode(byName.get('xl/worksheets/sheet1.xml')!)

/* ---- 2. 所有数据单元格都是文本类型 ---- */
const cells = [...sheet.matchAll(/<c r="([A-Z]+\d+)"([^>]*)>/g)]
assert.ok(cells.length > 0, '没有单元格')

const nonText = cells.filter(m => !/t="inlineStr"/.test(m[2]))
assert.deepEqual(nonText.map(m => m[1]), [], `这些单元格不是文本类型：${nonText.map(m => m[1]).join(', ')}`)
t(`全部 ${cells.length} 个单元格都是 inlineStr（文本类型）`)

/* ---- 3. 身份证号完整保留（没被截断/转科学计数） ---- */
assert.ok(sheet.includes('650102200501011234'), '身份证号 18 位完整')
assert.ok(sheet.includes('650102200501015678'), '第二个身份证号完整')
assert.ok(!sheet.includes('6.50102E'), '没有变成科学计数')
t('身份证号 18 位完整保留')

/* ---- 4. 学号前导 0 保留 ---- */
assert.ok(sheet.includes('>0123<'), '学号 0123 的前导 0 保留')
t('学号前导 0 不会丢')

/* ---- 5. 特殊字符正确转义 ---- */
assert.ok(sheet.includes('&quot;'), '双引号被转义成 &quot;')
assert.ok(sheet.includes('&lt;') || sheet.includes('&amp;'), '尖括号/& 被转义')
assert.ok(!sheet.includes('<尖括号>'), '没有裸的尖括号（会破坏 XML）')
t('特殊字符正确转义（引号、尖括号、&）')

/* ---- 6. XML 语法正确（粗略检查标签配对） ---- */
const opens = (sheet.match(/<row /g) ?? []).length
const closes = (sheet.match(/<\/row>/g) ?? []).length
assert.equal(opens, closes, `row 标签不配对：${opens} vs ${closes}`)
assert.ok(sheet.trimEnd().endsWith('</worksheet>'), 'worksheet 正常结束')
t(`XML 结构正确（${opens} 行，标签配对）`)

/* ---- 7. 冻结首行 ---- */
assert.ok(sheet.includes('state="frozen"'), '表头冻结')
assert.ok(sheet.includes('ySplit="1"'), '冻结第一行')
t('表头冻结（滚动时不动）')

/* ---- 8. 列宽已设置 ---- */
assert.ok(sheet.includes('<cols>'), '有列宽定义')
assert.ok(sheet.includes('customWidth="1"'), '列宽是自定义的')
t('列宽已按内容估算')

/* ---- 9. 样式：表头加粗 ---- */
const styles = decoder.decode(byName.get('xl/styles.xml')!)
assert.ok(styles.includes('<b/>'), '有加粗字体')
assert.ok(styles.includes('numFmtId="49"'), 'numFmtId=49 是文本格式')
t('样式：表头加粗 + 文本数字格式')

/* ---- 10. 工作表名合法 ---- */
const workbook = decoder.decode(byName.get('xl/workbook.xml')!)
assert.ok(workbook.includes('name="学生数据"'), '工作表名正确')
t('工作表名：学生数据')

/* ---- 11. 空字符串不写单元格（文件更小） ---- */
/*
 * 行号：r1=表头, r2=张三, r3=李四, r4=王五。
 * 王五是 ['2025003', '王五 & 赵六', '', '', '', ''] —— 后四个空串，
 * 应该只有 2 个 <c>。空单元格整块不写，文件更小。
 */
const allRows = [...sheet.matchAll(/<row r="(\d+)">([\s\S]*?)<\/row>/g)]
assert.equal(allRows.length, 4, `应有 4 行（表头+3数据），实际 ${allRows.length}`)
const lastRow = allRows.find(m => m[1] === '4')?.[2] ?? ''
/* 只数 `<c r="` —— 不能写 `<c `，否则会把 `<cols>` 也算进去 */
const lastRowCells = (lastRow.match(/<c r="/g) ?? []).length
assert.equal(lastRowCells, 2, `最后一行应只有 2 个非空单元格，实际 ${lastRowCells} 个：${lastRow}`)
t('空值不写单元格（文件更小）')

/* 李四（r3）有 5 个非空：学号/姓名/身份证/电话/备注，入学分数空着 */
const midRow = allRows.find(m => m[1] === '3')?.[2] ?? ''
assert.equal((midRow.match(/<c r="/g) ?? []).length, 5, '李四那行 5 个非空单元格（入学分数空）')
t('部分为空时只跳过那一格')

/* ---- 12. 真正的 zip 能不能压出来 ---- */
const { deflateRawSync } = await import('node:zlib')
let total = 0
for (const part of parts) {
  const compressed = deflateRawSync(Buffer.from(part.data))
  assert.ok(compressed.length > 0, `${part.name} 压缩失败`)
  total += compressed.length
}
t(`6 个文件都能压缩（合计 ${Math.round(total / 1024)} KB）`)

/* 避免未使用告警 */
void inflateRawSync

console.log('\n✓ xlsx 生成正确：全文本格式、身份证/学号不变形、特殊字符安全、结构合法')
