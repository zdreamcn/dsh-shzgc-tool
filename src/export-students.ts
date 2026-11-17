/**
 * 导出学生数据：xlsx + 照片，打成一个 zip。
 *
 * ## 这段代码的来历
 *
 * 原本是后端 `app/export_students.py`。搬到这里是因为：
 *   · 生成 xlsx 是纯本地文件操作
 *   · 照片现在也跟着导出 —— 老师电脑上就能打包，不用先上传到服务器再下载
 *
 * ## 产物
 *
 *     学生数据.zip
 *       ├─ 学生数据.xlsx      ← 列和导入模板**一模一样**（84 列）
 *       └─ photos/
 *            ├─ 650102200501011234.jpg
 *            └─ ...
 *
 * xlsx 的列由 `planColumns()` 生成 —— 和下载的模板共用同一套逻辑，
 * 所以两边永远一致（用户需求：「批量导出的模板也应该和导入的模板统一」）。
 *
 * ## 字段可选
 *
 * 传 `fields`（字段 key 数组），只导这些。不传就全导。
 * **个人照片不在可选范围里** —— 模板 84 列里没有它，照片作为附件放在 photos/。
 */

import ExcelJS from 'exceljs'
import JSZip from 'jszip'

import { AUTO_TAIL, COLUMN_ORDER, planColumns, loadFields, rootKey, toSnake } from './import-columns.ts'

/* ---------------- 样式（和导入模板保持一致） ---------------- */

const HEADER_FILL = {
  type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE8F5E9' },
} as const satisfies ExcelJS.Fill

const HEADER_FONT: Partial<ExcelJS.Font> = {
  bold: true, size: 11, color: { argb: 'FF1F4E2C' },
}

const THIN_SIDE = { style: 'thin', color: { argb: 'FFBFCEC7' } } as const
const BORDER: Partial<ExcelJS.Borders> = {
  top: THIN_SIDE, left: THIN_SIDE, bottom: THIN_SIDE, right: THIN_SIDE,
}

/* ---------------- 类型 ---------------- */

/**
 * 一条学生记录。
 *
 * 字段名用 **数据里的原名**（camelCase），可以缺；
 * 缺的字段导出成空字符串。
 */
export type StudentRecord = Record<string, unknown>

/** 地区字段的段位。 */
const REGION_PARTS = ['province', 'city', 'district', 'detail'] as const

/* ---------------- 单元格取值 ---------------- */

/**
 * 按字段 key 取值 —— **三种命名都试**。
 *
 * ## 为什么要试三种
 *
 * 同一份学生数据在链路里会换名字：
 *
 *   · 后端 API 返回 **camelCase**（`studentNo`、`className`）
 *   · 后端数据库列是 **snake_case**（`student_no`、`class_name`）
 *   · 模板字段 key 也是 **camelCase**（`studentNo`）
 *
 * 原来只试 `toSnake(key)`，结果从**前端传上来的 camelCase 数据**
 * 里一个字段都取不到 —— 导出的 Excel 里学号、身份证、班级全是空
 *（踩过：用户截图发现「导出的信息不全」）。
 *
 * 三种都试，谁先命中用谁。`undefined` / `null` / 空串都算「没值」，
 * 继续试下一个命名。
 */
function pickField(student: StudentRecord, key: string): unknown {
  const candidates = [key, toSnake(key)]
  for (const name of candidates) {
    const value = student[name]
    if (value !== null && value !== undefined && value !== '') return value
  }
  // 全都没值：返回第一次找到的非 undefined 值（可能是空串），否则空串
  for (const name of candidates) {
    if (student[name] !== undefined) return student[name]
  }
  return ''
}

/**
 * 取一个格子要写的值。
 *
 * 地址字段：数据里存 `新疆维吾尔自治区/石河子市/东城街道`，
 * 导出的「省/市/区」列各取一段。
 */
export function cellValue(student: StudentRecord, column: {
  key: string
  regionPart?: 'province' | 'city' | 'district' | 'detail'
  regionRoot?: string
}): string {
  const part = column.regionPart
  if (part !== undefined) {
    const root = column.regionRoot ?? rootKey(column.key)
    const raw = String(pickField(student, root) ?? '')
    const pieces = raw.split('/').map(piece => piece.trim())
    const index = REGION_PARTS.indexOf(part)
    return pieces[index] ?? ''
  }

  const value = pickField(student, column.key)
  if (value === null || value === undefined) return ''
  if (typeof value === 'boolean') return value ? '是' : '否'
  if (value instanceof Date) {
    // 日期去掉时间部分（模板里是 2025-09-01 这种）
    const iso = value.toISOString()
    return iso.slice(0, 10)
  }
  return String(value)
}

/* ---------------- 生成 xlsx ---------------- */

/**
 * 把学生记录生成 xlsx（列和导入模板一致）。
 *
 * @param students 学生记录
 * @param fields   只导这些字段（为空或省略 = 全导）
 */
export async function buildStudentsXlsx(
  students: readonly StudentRecord[],
  fields?: readonly string[],
): Promise<Buffer> {
  const allColumns = planColumns(loadFields())

  let columns = allColumns
  if (fields !== undefined && fields.length > 0) {
    // 地址字段的 key 是 `xxx__province` 这种，要按「根字段」判断
    const wanted = new Set(fields)
    columns = allColumns.filter(column => wanted.has(rootKey(column.key)))
  }

  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('学生数据')

  /* -------- 表头 -------- */
  columns.forEach((column, index) => {
    let label = column.label
    if (column.computed) label += '（自动算）'
    else if (column.required) label += ' *'

    const cell = sheet.getCell(1, index + 1)
    cell.value = label
    cell.fill = HEADER_FILL
    cell.font = HEADER_FONT
    cell.border = BORDER
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true }
    sheet.getColumn(index + 1).width = Math.min(
      34, Math.max(10, column.label.length * 2 + 4))
  })
  sheet.views = [{ state: 'frozen', ySplit: 1 }]
  sheet.getRow(1).height = 28

  /* -------- 数据行 -------- */
  students.forEach((student, rowIndex) => {
    columns.forEach((column, colIndex) => {
      const cell = sheet.getCell(rowIndex + 2, colIndex + 1)
      cell.value = cellValue(student, column)
      // 全部按文本存：身份证 18 位不会变科学计数，学号前导 0 不丢
      cell.numFmt = '@'
    })
  })

  const buffer = await workbook.xlsx.writeBuffer()
  return Buffer.from(buffer)
}

/* ---------------- 打 zip ---------------- */

/**
 * 打包导出。
 *
 * @param students 学生记录
 * @param options.fields      只导这些字段
 * @param options.readPhoto   读照片的函数（key → 字节 | undefined）。
 *                            不传就不打照片。
 * @returns zip 字节 + 成功打包的照片数 + 缺失的照片数
 */
export async function buildExportZip(
  students: readonly StudentRecord[],
  options?: {
    fields?: readonly string[]
    readPhoto?: (key: string) => Promise<Uint8Array | undefined> | Uint8Array | undefined
  },
): Promise<{ data: Buffer; photos: number; missing: number }> {
  const zip = new JSZip()

  // xlsx 放最前，解压后一眼能看到
  zip.file('学生数据.xlsx', await buildStudentsXlsx(students, options?.fields))

  let photos = 0
  let missing = 0
  const readPhoto = options?.readPhoto
  if (readPhoto !== undefined) {
    const seen = new Set<string>()
    for (const student of students) {
      const key = String(student['photo'] ?? '').trim()
      if (key === '') continue
      // 同一张照片被多条记录引用时只打一次
      if (seen.has(key)) continue
      seen.add(key)

      const bytes = await readPhoto(key)
      if (bytes === undefined) {
        missing += 1
        continue
      }
      zip.file(`photos/${key}`, bytes)
      photos += 1
    }
  }

  const data = await zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  })
  return { data, photos, missing }
}

/** 可选的字段 key（模板的 71 个字段，不含照片）。 */
export function availableFieldKeys(): string[] {
  return [...COLUMN_ORDER, ...AUTO_TAIL]
}
