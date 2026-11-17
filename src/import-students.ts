/**
 * 学生导入：读 Excel、逐行校验。
 *
 * ## 这段代码的来历
 *
 * 原本是后端 `app/import_students.py`（1081 行，最大的一个）。
 * 搬到插件这一侧的意义最大：老师选好 Excel 就能**当场看到哪一行哪一格
 * 有问题**，改完再提交 —— 不用先上传到服务器、等它跑完再下载报告。
 *
 * ## 流程
 *
 *     读 xlsx → 表头对应字段 → 逐行清理 → 必填检查 → 格式检查
 *     → 算自动字段（性别/生日/户籍/专业代码）→ 汇总错误
 *
 * ## 和后端的关系
 *
 * 后端导入时还会再校验一次（防止有人绕过插件直接调接口）。
 * **两边规则必须一致** —— 规则在 `import-rules.ts` 里，注释里写了
 * 每条规则当年为什么这么定。
 */

import ExcelJS from 'exceljs'

import { cleanText } from './text-clean.ts'
import {
  NEVER_FROM_EXCEL, REQUIRED_FIELDS, COMPUTED_KEYS, checkValue,
} from './import-rules.ts'
import { computeFields, type DictNode } from './import-compute.ts'
import { validateDictNodes } from './import-dict-check.ts'
import { loadFields, planColumns } from './import-columns.ts'

/** 模板里的工作表名。 */
export const SHEET_NAME = '学生数据'

/** 每个学生最多报多少条错误（防止一条记录刷屏）。 */
const MAX_ERRORS_PER_ROW = 12

/** 错误消息里回显原值的最大长度。 */
export const ECHO_LIMIT = 40

/**
 * 回显原值（截断）。
 *
 * ## 为什么要截断
 *
 * 有个测试用例是「备注填 2500 字」，后端把整段原值塞进错误消息，
 * 前端渲染 2516 字的 DOM 直接把这个组件拖垮 ——
 * 表现为「点开始校验后弹框消失、屏幕变灰」（踩过）。
 * 回显前 40 字足够定位问题，长了没意义。
 */
export function echo(value: string): string {
  const text = value ?? ''
  return text.length <= ECHO_LIMIT ? text : `${text.slice(0, ECHO_LIMIT)}…`
}

/** 一条错误。 */
export type RowError = {
  /** Excel 行号（表头是 1，第一条数据是 2）。 */
  row: number
  /** 字段名（camelCase）。 */
  field: string
  /** 中文提示。 */
  message: string
}

/** 一条待导入的记录。 */
export type ImportRow = {
  /** Excel 行号。 */
  row: number
  /** 清理后的字段值（camelCase）。 */
  data: Record<string, string>
  /** 算出来的字段。 */
  computed: Record<string, string>
}

/** 校验结果。 */
export type ValidateResult = {
  /** 通过的记录。 */
  rows: ImportRow[]
  /** 所有错误。 */
  errors: RowError[]
  /** 有错的行号。 */
  errorRows: number[]
}

/* ---------------- 读 xlsx ---------------- */

/**
 * 读 xlsx → `[{ row, values }]`，`values` 的键是**表头文字**。
 *
 * 行号按 Excel 的算法（表头是第 1 行，第一条数据是第 2 行）。
 * 空行跳过。
 *
 * @throws 找不到工作表 / 文件坏掉时抛错
 */
export async function readRows(
  data: Uint8Array,
): Promise<{ row: number; values: Record<string, string> }[]> {
  const workbook = new ExcelJS.Workbook()
  /*
   * exceljs 的 `xlsx.load` 类型签名要 `Buffer`，但实际能吃
   * `Uint8Array`。这里转一下，避免调用方被 Buffer 泛型卡住。
   */
  await workbook.xlsx.load(data as unknown as Parameters<typeof workbook.xlsx.load>[0])

  const sheet = workbook.getWorksheet(SHEET_NAME)
  if (sheet === undefined) {
    throw new Error(`找不到工作表「${SHEET_NAME}」，请用下载的模板填写。`)
  }

  // 表头：去掉「 *」和「（自动算）」
  const headers: string[] = []
  const headerRow = sheet.getRow(1)
  const maxCol = Math.max(sheet.columnCount, 1)
  for (let index = 1; index <= maxCol; index += 1) {
    const raw = String(headerRow.getCell(index).value ?? '').trim()
    headers.push(raw.replace(/ \*$/, '').replace('（自动算）', '').trim())
  }

  // 「备注」表头对应的值**完全不动**（连首尾空格都不去）——
  // 老师可能在备注里写了多行说明，清理会把格式毁掉。
  const noteLabel = loadFields().find(field => field.key === 'note')?.label ?? '备注'

  const rows: { row: number; values: Record<string, string> }[] = []
  const lastRow = Math.max(sheet.rowCount, 1)
  for (let rowIndex = 2; rowIndex <= lastRow; rowIndex += 1) {
    const row = sheet.getRow(rowIndex)
    const values: Record<string, string> = {}
    let empty = true

    for (let colIndex = 1; colIndex <= headers.length; colIndex += 1) {
      const header = headers[colIndex - 1] ?? ''
      if (header === '') continue
      const cell = row.getCell(colIndex)
      const raw = cellText(cell.value)
      /*
       * **导入时就清理空格** —— 批量导入没有「失焦」这一步，
       * 读进来这一下就是唯一的机会。不清理的话「张 梦想」会
       * 直接入库，之后查重、匹配全都对不上。
       */
      const text = header === noteLabel ? raw : cleanText(raw)
      if (text.trim() !== '') empty = false
      values[header] = text
    }

    if (!empty) rows.push({ row: rowIndex, values })
  }

  return rows
}

/** 把 Excel 单元格的值转成字符串。 */
function cellText(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number') return String(value)
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE'
  if (value instanceof Date) return value.toISOString().slice(0, 10)
  // 富文本 / 公式结果 / 超链接
  if (typeof value === 'object') {
    const record = value as unknown as Record<string, unknown>
    if (Array.isArray(record['richText'])) {
      return record['richText']
        .map(part => String((part as { text?: string }).text ?? ''))
        .join('')
    }
    if ('text' in record) return String(record['text'] ?? '')
    if ('result' in record) return cellText(record['result'] as ExcelJS.CellValue)
  }
  return String(value)
}

/** 表头 → 列字母（标红用）。 */
export async function headerLetters(data: Uint8Array): Promise<Record<string, string>> {
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(data as unknown as Parameters<typeof workbook.xlsx.load>[0])
  const sheet = workbook.getWorksheet(SHEET_NAME)
  if (sheet === undefined) return {}

  const out: Record<string, string> = {}
  const maxCol = Math.max(sheet.columnCount, 1)
  for (let index = 1; index <= maxCol; index += 1) {
    const raw = String(sheet.getRow(1).getCell(index).value ?? '').trim()
    const value = raw.replace(/ \*$/, '').replace('（自动算）', '').trim()
    if (value !== '') out[value] = columnLetter(index)
  }
  return out
}

/** Excel 列号 → 字母。 */
function columnLetter(index: number): string {
  let n = index
  let out = ''
  while (n > 0) {
    const rem = (n - 1) % 26
    out = String.fromCharCode(65 + rem) + out
    n = Math.floor((n - 1) / 26)
  }
  return out
}

/* ---------------- 校验 ---------------- */

/**
 * 逐行校验。
 *
 * @param rows   `readRows()` 的结果
 * @param nodes  字典节点（用来算专业代码）
 */
export function validateRows(
  rows: readonly { row: number; values: Record<string, string> }[],
  nodes: Record<string, DictNode[]>,
): ValidateResult {
  const fields = loadFields()
  const columns = planColumns(fields)

  // 表头文字 → 字段名
  const labelToKey = new Map<string, string>()
  for (const field of fields) labelToKey.set(field.label, field.key)
  // 地址字段拆开后表头是「户口本地址省」这种，也要能映回去
  for (const column of columns) labelToKey.set(column.label, column.key)

  const errors: RowError[] = []
  const accepted: ImportRow[] = []
  const errorRows = new Set<number>()

  for (const { row, values } of rows) {
    const rowErrors: RowError[] = []

    // 表头值 → 字段值
    const data: Record<string, string> = {}
    for (const [header, text] of Object.entries(values)) {
      const field = labelToKey.get(header)
      if (field === undefined) continue
      if (NEVER_FROM_EXCEL.has(field)) continue
      data[field] = text
    }

    // 地址字段：把拆开的省/市/区/详细拼回去
    data['hukouAddress'] = joinRegions(values, '户口本地址')
    data['idCardAddress'] = joinRegions(values, '身份证地址')
    data['homeAddress'] = joinRegions(values, '现居住家庭地址')
    data['birthplace'] = joinRegions(values, '籍贯')
    data['examProvince'] = joinRegions(values, '高考报名省市区')

    // 算自动字段
    const computed = computeFields(data, nodes)
    if (computed.gender !== '') data['gender'] = computed.gender
    if (computed.birthday !== '') data['birthday'] = computed.birthday
    data['xinjiangHukou'] = computed.xinjiangHukou
    data['southXinjiang'] = computed.southXinjiang
    data['bingtuanHukou'] = computed.bingtuanHukou
    if (computed.majorCode !== '') data['majorCode'] = computed.majorCode

    // 必填
    for (const field of REQUIRED_FIELDS) {
      if (COMPUTED_KEYS.includes(field)) continue
      const text = (data[field] ?? '').trim()
      if (text === '') {
        const label = fields.find(item => item.key === field)?.label ?? field
        rowErrors.push({ row, field, message: `「${label}」必填，现在是空的` })
      }
    }

    // 格式
    for (const [field, value] of Object.entries(data)) {
      const text = (value ?? '').trim()
      if (text === '') continue
      const problem = checkValue(field, text)
      if (problem !== undefined) {
        const label = fields.find(item => item.key === field)?.label ?? field
        rowErrors.push({
          row,
          field,
          message: `「${label}」填的是「${echo(text)}」，${problem}`,
        })
      }
    }

    /*
     * 字典层级校验：校区/学院/专业/班级/专业代码/宿舍楼/宿舍号。
     *
     * 这一段决定了「老师填的班级到底存不存在、学院专业对不对得上」。
     * 放在格式校验之后 —— 格式都不对的字段没必要再去字典里查。
     */
    for (const dictError of validateDictNodes(data, nodes)) {
      rowErrors.push({
        row,
        field: dictError.label,
        message: dictError.message,
      })
    }

    // 入学分数范围（正则只管「是不是数字」）
    const score = (data['enrollScore'] ?? '').trim()
    if (score !== '') {
      const value = Number(score)
      if (!Number.isNaN(value) && (value < 0 || value > 1000)) {
        rowErrors.push({
          row,
          field: 'enrollScore',
          message: `「入学分数」填的是「${echo(score)}」，应在 0~1000 之间`,
        })
      }
    }

    if (rowErrors.length > 0) {
      // 一行的错误太多时截断，避免报告刷屏
      errors.push(...rowErrors.slice(0, MAX_ERRORS_PER_ROW))
      errorRows.add(row)
      continue
    }

    accepted.push({ row, data, computed: computed as unknown as Record<string, string> })
  }

  return {
    rows: accepted,
    errors,
    errorRows: [...errorRows].sort((a, b) => a - b),
  }
}

/**
 * 把拆开的地址列拼回 `省/市/区/详细`。
 *
 * 模板里地址是 3~4 列（「户口本地址省」「户口本地址市」…），
 * 数据里存的是一列 `省/市/区/详细`。
 */
function joinRegions(values: Record<string, string>, title: string): string {
  const parts = [
    values[`${title}省`] ?? '',
    values[`${title}市`] ?? '',
    values[`${title}区`] ?? '',
    values[`${title}（详细）`] ?? '',
  ].map(item => item.trim())

  // 去掉末尾的空段，但中间的保留（「新疆//东城」表示市没填）
  while (parts.length > 0 && parts[parts.length - 1] === '') parts.pop()
  return parts.join('/')
}
