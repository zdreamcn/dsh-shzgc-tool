/**
 * 验证「失败明细」xlsx：红字 + 黄底。
 */
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'

const t = (m: string): void => { console.log(`✓ ${m}`) }

const { buildXlsxBlob } = await import('../src/client/browser-xlsx.ts')

/* 造一份失败明细：第 2 行学号空、第 3 行身份证格式错 */
const COLUMNS = ['学号', '姓名', '身份证号', '本人联系电话']
const sheet = {
  name: '失败明细',
  header: COLUMNS,
  rows: [
    ['', '测试北生', '650102200501010101', '13800000101'],
    ['T001', '测试丙生', '12345', '13800000102'],
  ],
  styles: [
    ['badWarn', 'warnRow', 'warnRow', 'warnRow'],
    ['warnRow', 'warnRow', 'badWarn', 'warnRow'],
  ],
  noteHeader: '问题说明（改完这些再重新导入）',
  notes: ['学号：必填，不能为空', '身份证号：格式不对'],
}

const blob = buildXlsxBlob(sheet as never)
assert.ok(blob.size > 1000, `生成 ${blob.size} 字节`)
t(`生成 Blob：${blob.size} 字节`)

const buffer = Buffer.from(await blob.arrayBuffer())

/* 解 zip 取 sheet1.xml 和 styles.xml */
const END_SIG = 0x06054b50
let endOffset = -1
for (let i = buffer.length - 22; i >= 0; i -= 1) {
  if (buffer.readUInt32LE(i) === END_SIG) { endOffset = i; break }
}
assert.ok(endOffset >= 0, '有 zip 结尾记录')

const count = buffer.readUInt16LE(endOffset + 10)
let cursor = buffer.readUInt32LE(endOffset + 16)
const files = new Map<string, Buffer>()
for (let i = 0; i < count; i += 1) {
  const nameLength = buffer.readUInt16LE(cursor + 28)
  const extraLength = buffer.readUInt16LE(cursor + 30)
  const commentLength = buffer.readUInt16LE(cursor + 32)
  const localOffset = buffer.readUInt32LE(cursor + 42)
  const name = buffer.subarray(cursor + 46, cursor + 46 + nameLength).toString('utf8')
  const localNameLength = buffer.readUInt16LE(localOffset + 26)
  const localExtraLength = buffer.readUInt16LE(localOffset + 28)
  const size = buffer.readUInt32LE(localOffset + 18)
  const dataStart = localOffset + 30 + localNameLength + localExtraLength
  files.set(name, buffer.subarray(dataStart, dataStart + size))
  cursor += 46 + nameLength + extraLength + commentLength
}

const sheetXml = files.get('xl/worksheets/sheet1.xml')?.toString('utf8') ?? ''
const stylesXml = files.get('xl/styles.xml')?.toString('utf8') ?? ''

/* ── styles.xml 必须定义红字和黄底 ── */
assert.match(stylesXml, /<color rgb="FFC00000"\/>/, 'styles 里有红色字体')
assert.match(stylesXml, /<fgColor rgb="FFFFF2CC"\/>/, 'styles 里有黄色填充')
assert.match(stylesXml, /<cellXfs count="5">/, '5 个单元格样式')
t('styles.xml：红字 FFC00000 + 黄底 FFF2CC + 5 个样式')

/* ── 单元格必须引用样式 ── */
/*
 * 直接取每个格子的完整标签再找 s="N"。
 * 不能用一个大正则一次拆出来 —— `t="inlineStr"` 在 `s="N"` 前面，
 * 正则里的可选分组会被跳过（踩过，导致全部取到 undefined）。
 */
function styleOf(col: string, row: number): string | undefined {
  const match = sheetXml.match(new RegExp(`<c r="${col}${row}"[^>]*>`))
  if (match === null) return undefined
  const s = match[0].match(/ s="(\d+)"/)
  return s?.[1]
}

/* 第 2 行（数据第 1 行）：学号应该是 badWarn = 4，其它是 warnRow = 3 */
assert.equal(styleOf('A', 2), '4',
  `A2（学号，错的那个）应为 4(badWarn)，实际 ${styleOf('A', 2)}`)
assert.equal(styleOf('B', 2), '3',
  `B2（姓名，只是行错）应为 3(warnRow)，实际 ${styleOf('B', 2)}`)
t('第 1 条失败：学号格红字+黄底，其它格黄底')

/* 第 3 行：身份证是 C 列 */
assert.equal(styleOf('C', 3), '4',
  `C3（身份证，错的那个）应为 4，实际 ${styleOf('C', 3)}`)
t('第 2 条失败：身份证格红字+黄底')

/* ── 说明列存在 ── */
assert.ok(sheetXml.includes('学号：必填，不能为空'), '第 1 行的说明在')
assert.ok(sheetXml.includes('身份证号：格式不对'), '第 2 行的说明在')
t('说明列写清了每行错在哪')

/* ── 数据本身完整 ── */
assert.ok(sheetXml.includes('测试北生'), '姓名保留')
assert.ok(sheetXml.includes('12345'), '错误的值保留（老师能看见填了什么）')
t('原始值完整保留')

writeFileSync('C:/Users/55185/Desktop/失败明细-测试.xlsx', buffer)
t('已写到桌面：失败明细-测试.xlsx')

console.log('\n✓ 失败明细：红字单元格 + 黄底行 + 说明列')

/* ── 前端必须把 values / fields 带到 result 里 ── */
/*
 * 踩过的坑：setResult 里映射时只复制了 row / errors，
 * 把 values 和 fields 丢了 —— 结果下载出来的 Excel 全是黄底、一个字都没有。
 */
const dialogSrc = readFileSync(
  new URL('../src/client/ImportDialog.tsx', import.meta.url), 'utf8')
/* 取 setResult 之后 800 字符，够覆盖整个对象字面量 */
/* 失败明细已改成「后端在原文件上标色」，不再需要 values */
assert.match(dialogSrc, /mode=import-error-report/,
  '下载失败明细要调后端接口（在原文件上标色）')
assert.doesNotMatch(dialogSrc, /buildXlsxBlob\(\{/,
  '不再在前端拼一份 Excel')
t('失败明细走后端：在原文件上标色')