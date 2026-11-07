/**
 * 浏览器版 xlsx（照片上传报告）验证。
 *
 * 重点：
 *   1. zip 结构合法（能被 Excel 打开）
 *   2. 长文件名不会让布局出问题（那是 CSS 的事，这里只验证数据完整）
 *   3. 所有单元格是文本
 */
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { inflateRawSync } from 'node:zlib'

const t = (m: string): void => { console.log(`✓ ${m}`) }

/* 模拟浏览器环境：Blob 在 Node 18+ 里有，但 arrayBuffer() 要用到 */
const { buildXlsxBlob, buildZipBlob } = await import('../src/client/browser-xlsx.ts')

/* ---- 1. 造一份照片上传结果 ---- */
const sheet = {
  name: '照片上传结果',
  header: ['文件名', '结果', '学生姓名', '学号', '说明'],
  rows: [
    ['650102200501011234.jpg', '成功', '张三', '2025001', '按身份证号匹配'],
    ['2025002.jpg', '成功', '李四', '2025002', '按学号匹配'],
    ['999999999999999999.png', '没找到学生', '', '', '找不到这个身份证号/学号的学生'],
    ['readme.txt', '格式不对', '', '', '不支持的格式（text/plain）'],
  ],
  widths: [40, 12, 14, 16, 40],
}

const blob = buildXlsxBlob(sheet)
assert.ok(blob instanceof Blob, '返回 Blob')
assert.ok(blob.size > 1000, `文件有内容（${blob.size} 字节）`)
t(`生成 Blob：${blob.size} 字节，type=${blob.type}`)

/* ---- 2. 解出 zip 看内容 ---- */
const buffer = Buffer.from(await blob.arrayBuffer())

/* 找中央目录结尾记录（从末尾往前扫），确认 zip 结构完整 */
const END_SIG = 0x06054b50
let endOffset = -1
for (let i = buffer.length - 22; i >= 0; i -= 1) {
  if (buffer.readUInt32LE(i) === END_SIG) { endOffset = i; break }
}
assert.ok(endOffset >= 0, '有 zip 结尾记录')
const entryCount = buffer.readUInt16LE(endOffset + 10)
assert.equal(entryCount, 6, `6 个文件条目（实际 ${entryCount}）`)
t(`zip 结构完整：${entryCount} 个文件`)

/* 解出 sheet1.xml 检查单元格 */
const centralOffset = buffer.readUInt32LE(endOffset + 16)
let cursor = centralOffset
const files = new Map<string, Buffer>()
for (let i = 0; i < entryCount; i += 1) {
  assert.equal(buffer.readUInt32LE(cursor), 0x02014b50, '中央目录签名')
  const nameLength = buffer.readUInt16LE(cursor + 28)
  const extraLength = buffer.readUInt16LE(cursor + 30)
  const commentLength = buffer.readUInt16LE(cursor + 32)
  const localOffset = buffer.readUInt32LE(cursor + 42)
  const name = buffer.subarray(cursor + 46, cursor + 46 + nameLength).toString('utf8')

  /* 跳到本地头，取数据 */
  const localNameLength = buffer.readUInt16LE(localOffset + 26)
  const localExtraLength = buffer.readUInt16LE(localOffset + 28)
  const size = buffer.readUInt32LE(localOffset + 18)
  const dataStart = localOffset + 30 + localNameLength + localExtraLength
  files.set(name, buffer.subarray(dataStart, dataStart + size))

  cursor += 46 + nameLength + extraLength + commentLength
}

t(`能解出 ${files.size} 个文件：${[...files.keys()].join(', ')}`)

const sheetXml = files.get('xl/worksheets/sheet1.xml')?.toString('utf8') ?? ''
assert.ok(sheetXml.includes('<sheetData>'), '有 sheetData')

/* ---- 3. 数据完整 ---- */
assert.ok(sheetXml.includes('650102200501011234.jpg'), '长文件名完整保留')
assert.ok(sheetXml.includes('按身份证号匹配'), '说明文字在')
assert.ok(sheetXml.includes('没找到学生'), '失败状态在')
assert.ok(sheetXml.includes('格式不对'), '格式错误在')
t('数据完整：长文件名、状态、说明都在')

/* ---- 4. 所有单元格是文本 ---- */
const cells = [...sheetXml.matchAll(/<c r="[A-Z]+\d+"([^>]*)>/g)]
const nonText = cells.filter(m => !/t="inlineStr"/.test(m[1]))
assert.deepEqual(nonText, [], '所有单元格都是文本')
t(`${cells.length} 个单元格全是文本格式`)

/* ---- 5. 表头加粗 ---- */
assert.ok(sheetXml.includes('s="1"'), '表头用了加粗样式')
t('表头加粗')

/* ---- 6. 写到桌面，人工确认能打开 ---- */
writeFileSync('C:/Users/55185/Desktop/照片上传报告-测试.xlsx', buffer)
t('已写到桌面：照片上传报告-测试.xlsx')

/* 避免未使用告警 */
void inflateRawSync
void readFileSync

console.log('\n✓ 浏览器版 xlsx 生成正确，可直接下载')
