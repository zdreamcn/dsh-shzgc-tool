/**
 * 生成 .xlsx（**零依赖**，手写 OOXML）。
 *
 * ## 为什么不用 exceljs
 *
 * 项目里已经有手写 zip 的能力（local-export.ts 用 zlib 拼 zip），
 * xlsx 的本质就是「zip 包 + 几个 XML」，所以直接写更省事：
 *   • 不用装 1 MB 的库
 *   • 不会和 pnpm 的 workspace 依赖问题打架
 *   • 生成的包体积更小（只带必要的 XML）
 *
 * ## 关键：所有单元格都是**文本类型**
 *
 * 需求：导出的 Excel 所有字段都是文本。
 *
 * 用 `<c t="inlineStr">` 而不是 `<c><v>数字</v></c>`：
 *   • 身份证号 `650102200501011234` 存成文本 → Excel 不会转科学计数、不会丢后三位
 *   • 学号 `0123` 存成文本 → 前导 0 不会丢
 *   • 电话 `13800138001` 存成文本 → 不会变数字
 *
 * 代价：Excel 里这些单元格左上角会有绿色小三角（「以文本形式存储的数字」），
 * 这是**有意为之**，不影响阅读和复制。
 *
 * ## xlsx 的最小结构
 *
 * ```
 * [Content_Types].xml          文件类型声明
 * _rels/.rels                  包关系
 * xl/workbook.xml              工作簿（有哪些 sheet）
 * xl/_rels/workbook.xml.rels   sheet 关系
 * xl/worksheets/sheet1.xml     实际数据
 * xl/styles.xml                样式（列宽、表头加粗）
 * ```
 */

/** 一行数据（每个单元格的文本）。 */
export type SheetRow = string[]

export type SheetOptions = {
  /** 工作表名（Excel 里显示在标签上）。 */
  name: string
  /** 表头（第一行）。 */
  header: SheetRow
  /** 数据行。 */
  rows: SheetRow[]
  /** 每列的宽度（字符数）。不传则自动估算。 */
  columnWidths?: number[]
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
    // 去掉 XML 1.0 不允许的控制字符（学生备注里可能有）
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
}

/** 列号转字母：0→A, 25→Z, 26→AA ... */
function columnLetter(index: number): string {
  let n = index
  let out = ''
  for (;;) {
    out = String.fromCharCode(65 + (n % 26)) + out
    n = Math.floor(n / 26) - 1
    if (n < 0) break
  }
  return out
}

/** 估算列宽：取该列最长内容的字符数（中文算 2 个）。 */
function estimateWidth(header: string, rows: SheetRow[], index: number): number {
  let max = visualWidth(header)
  for (const row of rows) {
    const cell = row[index] ?? ''
    const width = visualWidth(cell)
    if (width > max) max = width
  }
  // 留一点余量，上限 60（身份证号 18 位够用）
  return Math.min(60, Math.max(8, max + 2))
}

function visualWidth(text: string): number {
  let width = 0
  for (const ch of text) {
    // 中文/全角算 2 个字符宽
    width += /[\u4e00-\u9fa5\u3000-\u303f\uff00-\uffef]/.test(ch) ? 2 : 1
  }
  return width
}

/**
 * 生成一个 sheet 的 XML。
 *
 * 所有数据单元格用 `t="inlineStr"`（文本），表头加粗（s="1"）。
 */
function worksheetXml(header: SheetRow, rows: SheetRow[], widths: number[]): string {
  const parts: string[] = []
  parts.push('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>')
  parts.push('<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">')

  // 冻结首行（表头），滚动时表头不动
  parts.push('<sheetViews><sheetView workbookViewId="0">'
    + '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>'
    + '</sheetView></sheetViews>')

  // 列宽
  if (widths.length > 0) {
    parts.push('<cols>')
    widths.forEach((width, index) => {
      parts.push(`<col min="${index + 1}" max="${index + 1}" width="${width}" customWidth="1"/>`)
    })
    parts.push('</cols>')
  }

  parts.push('<sheetData>')

  // 表头行
  parts.push('<row r="1">')
  header.forEach((cell, index) => {
    const ref = `${columnLetter(index)}1`
    parts.push(`<c r="${ref}" t="inlineStr" s="1"><is><t xml:space="preserve">${escapeXml(cell)}</t></is></c>`)
  })
  parts.push('</row>')

  // 数据行
  rows.forEach((row, rowIndex) => {
    const r = rowIndex + 2
    parts.push(`<row r="${r}">`)
    row.forEach((cell, colIndex) => {
      if (cell === '') return   // 空单元格直接不写，文件更小
      const ref = `${columnLetter(colIndex)}${r}`
      /*
       * t="inlineStr" = 内联字符串 = **文本类型**。
       * 这就是「所有字段都是文本」的实现方式 ——
       * 身份证号、学号、电话都不会被 Excel 当成数字处理。
       */
      parts.push(`<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(cell)}</t></is></c>`)
    })
    parts.push('</row>')
  })

  parts.push('</sheetData>')
  parts.push('</worksheet>')
  return parts.join('')
}

/** 工作簿 XML。 */
function workbookXml(sheetName: string): string {
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"'
    + ' xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
    + `<sheets><sheet name="${escapeXml(sanitizeSheetName(sheetName))}" sheetId="1" r:id="rId1"/></sheets>`
    + '</workbook>'
}

/** Excel 的工作表名有字符限制：不能超过 31 字符，不能含 : \ / ? * [ ] */
function sanitizeSheetName(name: string): string {
  const cleaned = name.replace(/[:\\/?*[\]]/g, '_')
  return cleaned.slice(0, 31) || 'Sheet1'
}

/** 样式 XML：给表头加粗 + 浅色底。 */
function stylesXml(): string {
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
    + '<fonts count="2">'
    + '<font><sz val="11"/><name val="宋体"/></font>'
    + '<font><b/><sz val="11"/><name val="宋体"/></font>'
    + '</fonts>'
    + '<fills count="3">'
    + '<fill><patternFill patternType="none"/></fill>'
    + '<fill><patternFill patternType="gray125"/></fill>'
    + '<fill><patternFill patternType="solid"><fgColor rgb="FFE8F5E9"/><bgColor indexed="64"/></patternFill></fill>'
    + '</fills>'
    + '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
    + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
    + '<cellXfs count="2">'
    // s="0"：默认。numFmtId="49" = 文本格式（@），保证内容按文本显示
    + '<xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>'
    // s="1"：表头（加粗 + 底色 + 文本格式）
    + '<xf numFmtId="49" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyNumberFormat="1"/>'
    + '</cellXfs>'
    /*
     * cellStyles 必须声明 —— 缺了它 Excel 会提示「文件格式有问题」，
     * openpyxl 也会警告 "Workbook contains no default style"。
     */
    + '<cellStyles count="1"><cellStyle name="常规" xfId="0" builtinId="0"/></cellStyles>'
    + '</styleSheet>'
}

const CONTENT_TYPES = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
  + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
  + '<Default Extension="xml" ContentType="application/xml"/>'
  + '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
  + '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
  + '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
  + '</Types>'

const ROOT_RELS = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
  + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
  + '</Relationships>'

const WORKBOOK_RELS = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
  + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>'
  + '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
  + '</Relationships>'

/**
 * 把 sheet 数据打包成 .xlsx 的各个条目（不含 zip 压缩）。
 *
 * 返回 `{ name, data }[]`，由调用方（local-export.ts 的 buildZip）压成 zip。
 */
export function buildXlsxParts(options: SheetOptions): { name: string; data: Uint8Array }[] {
  const { name, header, rows, columnWidths } = options
  const widths = columnWidths ?? header.map((cell, index) => estimateWidth(cell, rows, index))

  const encoder = new TextEncoder()
  const part = (path: string, xml: string) => ({ name: path, data: encoder.encode(xml) })

  return [
    part('[Content_Types].xml', CONTENT_TYPES),
    part('_rels/.rels', ROOT_RELS),
    part('xl/workbook.xml', workbookXml(name)),
    part('xl/_rels/workbook.xml.rels', WORKBOOK_RELS),
    part('xl/styles.xml', stylesXml()),
    part('xl/worksheets/sheet1.xml', worksheetXml(header, rows, widths)),
  ]
}
