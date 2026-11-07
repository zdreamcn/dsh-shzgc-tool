/**
 * 浏览器里也能用的 zip 打包（**零依赖**）。
 *
 * ## 为什么单独一个文件
 *
 * `local-export.ts` 里的 buildZip 用了 Node 的 `Buffer` 和 `zlib`，
 * 前端（浏览器）跑不了。但照片上传报告要在**前端**生成 ——
 * 数据就在手里，没必要为了生成一个 xlsx 再传回后端。
 *
 * ## 改动
 *
 *   · `Buffer` → `Uint8Array` + `DataView`
 *   · 不压缩（method=0）—— xlsx 的 XML 本来就只有几 KB，
 *     压不压都无所谓，省掉 zlib 依赖
 *
 * ## zip 结构（和 local-export.ts 一致）
 *
 *   本地文件头 + 数据 ... 中央目录 ... 结尾记录
 */

/** 一个文件条目。 */
export type ZipEntry = {
  name: string
  data: Uint8Array
}

/** CRC32 查表。 */
const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i += 1) {
    let c = i
    for (let k = 0; k < 8; k += 1) c = (c & 1) !== 0 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1
    table[i] = c >>> 0
  }
  return table
})()

function crc32(data: Uint8Array): number {
  let crc = 0xFFFFFFFF
  for (let i = 0; i < data.length; i += 1) {
    crc = CRC_TABLE[(crc ^ data[i]!) & 0xFF]! ^ (crc >>> 8)
  }
  return (crc ^ 0xFFFFFFFF) >>> 0
}

/**
 * 打成 zip（不压缩）。
 *
 * @returns Blob，可以直接 `URL.createObjectURL` 给 `<a download>`。
 */
export function buildZipBlob(entries: ZipEntry[]): Blob {
  const encoder = new TextEncoder()
  const localParts: Uint8Array[] = []
  const centralParts: Uint8Array[] = []
  let offset = 0

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name)
    const raw = entry.data
    const crc = crc32(raw)

    /* 本地文件头（30 字节 + 文件名） */
    const local = new Uint8Array(30 + nameBytes.length)
    const localView = new DataView(local.buffer)
    localView.setUint32(0, 0x04034b50, true)     // 签名
    localView.setUint16(4, 20, true)             // 解压所需版本
    localView.setUint16(6, 0x0800, true)         // 标志位：文件名 UTF-8
    localView.setUint16(8, 0, true)              // 压缩方式：0 = 不压缩
    localView.setUint16(10, 0, true)             // 修改时间
    localView.setUint16(12, 0, true)             // 修改日期
    localView.setUint32(14, crc, true)
    localView.setUint32(18, raw.length, true)    // 压缩后大小 = 原始大小
    localView.setUint32(22, raw.length, true)    // 原始大小
    localView.setUint16(26, nameBytes.length, true)
    localView.setUint16(28, 0, true)             // 扩展字段长度
    local.set(nameBytes, 30)

    localParts.push(local, raw)

    /* 中央目录条目（46 字节 + 文件名） */
    const central = new Uint8Array(46 + nameBytes.length)
    const centralView = new DataView(central.buffer)
    centralView.setUint32(0, 0x02014b50, true)   // 签名
    centralView.setUint16(4, 20, true)           // 创建版本
    centralView.setUint16(6, 20, true)           // 解压所需版本
    centralView.setUint16(8, 0x0800, true)       // 标志位
    centralView.setUint16(10, 0, true)           // 压缩方式
    centralView.setUint16(12, 0, true)           // 修改时间
    centralView.setUint16(14, 0, true)           // 修改日期
    centralView.setUint32(16, crc, true)
    centralView.setUint32(20, raw.length, true)
    centralView.setUint32(24, raw.length, true)
    centralView.setUint16(28, nameBytes.length, true)
    centralView.setUint16(30, 0, true)           // 扩展字段
    centralView.setUint16(32, 0, true)           // 注释
    centralView.setUint16(34, 0, true)           // 磁盘号
    centralView.setUint16(36, 0, true)           // 内部属性
    centralView.setUint32(38, 0, true)           // 外部属性
    centralView.setUint32(42, offset, true)      // 本地头偏移
    central.set(nameBytes, 46)

    centralParts.push(central)
    offset += local.length + raw.length
  }

  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0)

  /* 结尾记录（22 字节） */
  const end = new Uint8Array(22)
  const endView = new DataView(end.buffer)
  endView.setUint32(0, 0x06054b50, true)         // 签名
  endView.setUint16(4, 0, true)                 // 磁盘号
  endView.setUint16(6, 0, true)                 // 中央目录起始磁盘
  endView.setUint16(8, entries.length, true)    // 本盘条目数
  endView.setUint16(10, entries.length, true)   // 总条目数
  endView.setUint32(12, centralSize, true)      // 中央目录大小
  endView.setUint32(16, offset, true)           // 中央目录偏移
  endView.setUint16(20, 0, true)                // 注释长度

  return new Blob(
    [...localParts, ...centralParts, end].map(part => part.buffer as ArrayBuffer),
    { type: 'application/zip' },
  )
}

/**
 * 单元格的显示风格。
 *
 * `normal`  普通
 * `bad`     **红色字体**（值本身填错了）
 * `warnRow` **黄色背景**（整行有问题，给个视觉提示）
 * `badWarn` 红字 + 黄底（既错又在问题行里）
 */
export type CellStyle = 'normal' | 'bad' | 'warnRow' | 'badWarn'

/** 一个 xlsx 工作表的数据。 */
export type SheetData = {
  /** 工作表名（Excel 标签上显示）。 */
  name: string
  /** 表头。 */
  header: string[]
  /** 数据行。 */
  rows: string[][]
  /** 每列宽度（字符数）。不传就自动估。 */
  widths?: number[]
  /**
   * 每格的样式，和 `rows` 同样大小。
   * 不传就全部 normal。
   */
  styles?: CellStyle[][]
  /**
   * 额外的说明列（追加在 `header` 和 `rows` 后面）。
   * 用来写「这一行哪里错了」，老师照着改。
   */
  noteHeader?: string
  notes?: string[]
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
}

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

function visualWidth(text: string): number {
  let width = 0
  for (const ch of text) {
    width += /[\u4e00-\u9fa5\u3000-\u303f\uff00-\uffef]/.test(ch) ? 2 : 1
  }
  return width
}

/**
 * 生成一个单表 xlsx 的 Blob（浏览器直接用）。
 *
 * 所有单元格是 `t="inlineStr"`（文本），和 src/xlsx.ts 一致 ——
 * 身份证号、学号不会变形。
 */
export function buildXlsxBlob(sheet: SheetData): Blob {
  const encoder = new TextEncoder()
  const header = sheet.noteHeader === undefined
    ? sheet.header
    : [...sheet.header, sheet.noteHeader]

  const widths = sheet.widths ?? header.map((title, index) => {
    let max = visualWidth(title)
    for (const row of sheet.rows) max = Math.max(max, visualWidth(row[index] ?? ''))
    return Math.min(60, Math.max(8, max + 2))
  })

  /*
   * 样式索引（对应 styles.xml 里的 cellXfs 顺序）：
   *   0 normal   1 header   2 bad(红字)   3 warnRow(黄底)   4 badWarn(红字+黄底)
   */
  const STYLE_INDEX: Record<CellStyle, number> = {
    normal: 0, bad: 2, warnRow: 3, badWarn: 4,
  }

  const parts: string[] = []
  parts.push('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>')
  parts.push('<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">')
  parts.push('<sheetViews><sheetView workbookViewId="0">'
    + '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>'
    + '</sheetView></sheetViews>')
  if (widths.length > 0) {
    parts.push('<cols>')
    widths.forEach((width, index) => {
      parts.push(`<col min="${index + 1}" max="${index + 1}" width="${width}" customWidth="1"/>`)
    })
    parts.push('</cols>')
  }
  parts.push('<sheetData>')

  parts.push('<row r="1">')
  header.forEach((cell, index) => {
    parts.push(`<c r="${columnLetter(index)}1" t="inlineStr" s="1">`
      + `<is><t xml:space="preserve">${escapeXml(cell)}</t></is></c>`)
  })
  parts.push('</row>')

  sheet.rows.forEach((row, rowIndex) => {
    const r = rowIndex + 2
    parts.push(`<row r="${r}">`)
    row.forEach((cell, colIndex) => {
      /* 空格子也要画样式（黄底行里必须有底色），所以不再跳过 */
      const style = sheet.styles?.[rowIndex]?.[colIndex] ?? 'normal'
      const s = STYLE_INDEX[style]
      const sAttr = s === 0 ? '' : ` s="${s}"`
      if (cell === '' && s === 0) return
      parts.push(`<c r="${columnLetter(colIndex)}${r}" t="inlineStr"${sAttr}>`
        + `<is><t xml:space="preserve">${escapeXml(cell)}</t></is></c>`)
    })
    /* 说明列：整行都黄底时，说明也用黄底 */
    if (sheet.noteHeader !== undefined) {
      const note = sheet.notes?.[rowIndex] ?? ''
      const noteStyle = sheet.styles?.[rowIndex]?.some(
        style => style === 'warnRow' || style === 'badWarn') === true
      const s = noteStyle ? 3 : 0
      const sAttr = s === 0 ? '' : ` s="${s}"`
      parts.push(`<c r="${columnLetter(row.length)}${r}" t="inlineStr"${sAttr}>`
        + `<is><t xml:space="preserve">${escapeXml(note)}</t></is></c>`)
    }
    parts.push('</row>')
  })

  parts.push('</sheetData></worksheet>')

  const sheetXml = parts.join('')
  const safeName = sheet.name.replace(/[:\\/?*[\]]/g, '_').slice(0, 31) || 'Sheet1'

  const entries: ZipEntry[] = [
    {
      name: '[Content_Types].xml',
      data: encoder.encode('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        + '<Default Extension="xml" ContentType="application/xml"/>'
        + '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
        + '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
        + '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
        + '</Types>'),
    },
    {
      name: '_rels/.rels',
      data: encoder.encode('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
        + '</Relationships>'),
    },
    {
      name: 'xl/workbook.xml',
      data: encoder.encode('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        + '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"'
        + ' xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
        + `<sheets><sheet name="${escapeXml(safeName)}" sheetId="1" r:id="rId1"/></sheets>`
        + '</workbook>'),
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      data: encoder.encode('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>'
        + '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
        + '</Relationships>'),
    },
    {
      name: 'xl/styles.xml',
      data: encoder.encode('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        + '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
        /*
         * 字体：0 常规 / 1 加粗（表头） / 2 红色（填错的值）
         * 颜色用 ffC00000（深红），比纯红好读，也符合 Excel 「错误」的惯用色。
         */
        + '<fonts count="3">'
        + '<font><sz val="11"/><name val="宋体"/></font>'
        + '<font><b/><sz val="11"/><name val="宋体"/></font>'
        + '<font><color rgb="FFC00000"/><sz val="11"/><name val="宋体"/></font>'
        + '</fonts>'
        /*
         * 填充：0 无 / 1 gray125（Excel 要求的占位） / 2 表头绿底 / 3 问题行黄底
         * 黄色用 ffFFF2CC —— 和 ImportDialog 里标黄行的颜色一致。
         */
        + '<fills count="4">'
        + '<fill><patternFill patternType="none"/></fill>'
        + '<fill><patternFill patternType="gray125"/></fill>'
        + '<fill><patternFill patternType="solid"><fgColor rgb="FFE8F5E9"/><bgColor indexed="64"/></patternFill></fill>'
        + '<fill><patternFill patternType="solid"><fgColor rgb="FFFFF2CC"/><bgColor indexed="64"/></patternFill></fill>'
        + '</fills>'
        + '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
        + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
        /*
         * 样式索引（和上面 STYLE_INDEX 一一对应）：
         *   0 normal   文本
         *   1 header   加粗 + 绿底
         *   2 bad      红色字体
         *   3 warnRow  黄色背景
         *   4 badWarn  红色字体 + 黄色背景
         */
        + '<cellXfs count="5">'
        + '<xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>'
        + '<xf numFmtId="49" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyNumberFormat="1"/>'
        + '<xf numFmtId="49" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1" applyNumberFormat="1"/>'
        + '<xf numFmtId="49" fontId="0" fillId="3" borderId="0" xfId="0" applyFill="1" applyNumberFormat="1"/>'
        + '<xf numFmtId="49" fontId="2" fillId="3" borderId="0" xfId="0" applyFont="1" applyFill="1" applyNumberFormat="1"/>'
        + '</cellXfs>'
        + '<cellStyles count="1"><cellStyle name="常规" xfId="0" builtinId="0"/></cellStyles>'
        + '</styleSheet>'),
    },
    { name: 'xl/worksheets/sheet1.xml', data: encoder.encode(sheetXml) },
  ]

  return buildZipBlob(entries)
}
