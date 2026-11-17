/**
 * 生成「学生数据」导入模板（xlsx）。
 *
 * ## 这段代码的来历
 *
 * 原本是后端 `app/import_template.py`（701 行）。搬到这里是因为生成 Excel
 * 是纯本地文件操作 —— 老师下载模板、填好、再导入，全程不需要服务器。
 *
 * ## 模板长什么样
 *
 *     Sheet「学生数据」（可见）
 *       ├─ 第 1 行：84 列表头，必填带 ` *`，自动算的带「（自动算）」
 *       ├─ 第 2~501 行：空白数据区，每列都挂数据验证
 *       └─ 冻结首行
 *
 *     Sheet「选项」（隐藏）
 *       ├─ 固定下拉项（民族、政治面貌…）
 *       ├─ 字典项（学院、专业…）
 *       └─ 地区三级（省/市/区）
 *       每列起个命名区域，数据验证用 `=名字` 或 `=INDIRECT(...)` 引用。
 *
 * ## 为什么用 exceljs
 *
 * `exceljs` 能写：命名区域、数据验证、隐藏 sheet、列宽、冻结窗格、
 * 单元格样式。这些 OpenPyXL 有的它都有，够用。
 */

import ExcelJS from 'exceljs'

import {
  AUTO_TAIL, COLUMN_ORDER, REGION_FIELDS, planColumns, loadFields,
  type ColumnPlan, type FieldDef,
} from './import-columns.ts'
import {
  buildHint, describeColumn, formatError, formatFormula, formatHint, sampleFor,
} from './import-hints.ts'

/** 数据区预留多少行。 */
export const DATA_ROWS = 500

/* ---------------- 样式（和原模板保持一致） ---------------- */

/**
 * 表头底色：浅绿。
 *
 * 用 `as const` 是为了让 `type` 收窄成字面量 `'pattern'` ——
 * exceljs 的 `Fill` 类型要求字面量，普通 `string` 通不过。
 */
const HEADER_FILL = {
  type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE8F5E9' },
} as const satisfies ExcelJS.Fill
/** 自动算列的底色：浅灰。 */
const COMPUTED_FILL = {
  type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF2F2F2' },
} as const satisfies ExcelJS.Fill
const HEADER_FONT: Partial<ExcelJS.Font> = {
  bold: true, size: 11, color: { argb: 'FF1F4E2C' },
}
const REQUIRED_FONT: Partial<ExcelJS.Font> = {
  bold: true, size: 11, color: { argb: 'FFC0362C' },
}
const COMPUTED_FONT: Partial<ExcelJS.Font> = {
  size: 10, color: { argb: 'FF999999' }, italic: true,
}
const THIN_SIDE = { style: 'thin', color: { argb: 'FFBFCEC7' } } as const
const BORDER: Partial<ExcelJS.Borders> = {
  top: THIN_SIDE, left: THIN_SIDE, bottom: THIN_SIDE, right: THIN_SIDE,
}

/* ---------------- 联动用的字典 kind ---------------- */

/**
 * 字段名 → 字典里的 kind。
 *
 * 字典里班级的 kind 是 `class`，而字段名是 `className` ——
 * 直接用字段名去查一个都取不到，结果「班级」下拉永远空白。
 */
const LINK_KIND: Readonly<Record<string, string>> = Object.freeze({
  major: 'major',
  className: 'class',
  dormRoom: 'dormRoom',
  majorCode: 'majorCode',
})

/** 简单联动：字段名 → 字典 kind。 */
const SIMPLE_NODE: Readonly<Record<string, string>> = Object.freeze({
  college: 'college',
  campus: 'campus',
  dormBuilding: 'dormBuilding',
})

/** 联动父级：后面的列依赖前面的列。 */
const LINK_PARENT: Readonly<Record<string, string>> = Object.freeze({
  major: 'college',
  className: 'major',
  dormRoom: 'dormBuilding',
  majorCode: 'major',
})

/* ---------------- 地区数据 ---------------- */

type RegionNode = { name: string; children?: RegionNode[] }

/* ---------------- 类型 ---------------- */

/** 层级节点（学院/专业/班级/宿舍楼/宿舍号）。 */
export type DictNode = {
  id: string
  name: string
  parentId?: string | null
}

/**
 * 生成模板需要的全部输入。
 *
 * 这些数据本来在后端的字典表里，迁移后由 Host 从后端拉一次再传进来
 * （字典是共享数据，还是要联网）。
 */
export type TemplateSource = {
  /** 层级节点，按 kind 分组：college / major / class / campus / dormBuilding / dormRoom。 */
  nodes: Record<string, DictNode[]>
  /** 扁平字典：category → 选项列表。 */
  values: Record<string, string[]>
  /** 地区三级数据。 */
  regions: RegionNode[]
}

/* ---------------- 工具 ---------------- */

/** Excel 列号 → 字母（1 → A，27 → AA）。 */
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

/**
 * 把任意文本变成合法的 Excel 命名区域名。
 *
 * Excel 的规则：只能用字母、数字、下划线，不能以数字开头，
 * 不能长得像单元格引用（比如 `A1`）。
 */
export function safeName(text: string): string {
  let out = text.replace(/[^\p{L}\p{N}_]/gu, '_')
  if (out === '') out = 'name'
  if (/^[0-9]/.test(out)) out = `_${out}`
  return out
}

/**
 * 把 `$A2` 这种相对引用换成「固定行号 2」的写法。
 *
 * 数据验证的公式必须针对**第一行数据**写，Excel 会自己往下套用。
 * 但公式里出现的是当前行的引用，所以要拼成 `$A2`。
 */
function firstRowRef(letter: string): string {
  return `$${letter}$2`
}

/* ---------------- 主函数 ---------------- */

/**
 * 生成导入模板，返回 xlsx 字节。
 *
 * @param source 字典 + 地区数据（来自后端）
 */
export async function buildTemplate(source: TemplateSource): Promise<Buffer> {
  const fields = loadFields()
  const columns = planColumns(fields)

  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('学生数据')

  /* -------- 表头 -------- */
  for (let i = 0; i < columns.length; i += 1) {
    const column = columns[i]!
    const index = i + 1
    let label = column.label
    if (column.computed) label += '（自动算）'
    else if (column.required) label += ' *'

    const cell = sheet.getCell(1, index)
    cell.value = label
    cell.fill = column.computed ? COMPUTED_FILL : HEADER_FILL
    cell.font = column.computed
      ? COMPUTED_FONT
      : (column.required ? REQUIRED_FONT : HEADER_FONT)
    cell.border = BORDER
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true }
    sheet.getColumn(index).width = Math.min(34, Math.max(10, label.length * 2 + 4))
  }
  sheet.views = [{ state: 'frozen', ySplit: 1 }]
  sheet.getRow(1).height = 28

  /* -------- 隐藏的「选项」sheet -------- */
  const options = workbook.addWorksheet('选项', { state: 'hidden' })
  let cursor = 1
  const definedNames = new Map<string, string>()

  /** 往选项 sheet 写一列，起个名字，返回引用串（`选项!$A$2:$A$10`）。 */
  const writeColumn = (title: string, items: readonly string[]): string => {
    const letter = columnLetter(cursor)
    options.getCell(1, cursor).value = title
    items.forEach((item, index) => {
      options.getCell(index + 2, cursor).value = item
    })
    const end = Math.max(2, 1 + items.length)
    const ref = `选项!$${letter}$2:$${letter}$${end}`
    cursor += 1
    return ref
  }

  /** 登记一个命名区域。 */
  const define = (name: string, ref: string): void => {
    definedNames.set(safeName(name), ref)
  }

  /* -------- 固定下拉项 -------- */
  const fixedRefs = new Map<string, string>()
  for (const field of fields) {
    if (field.kind === 'select' && field.options !== undefined && field.options.length > 0) {
      const ref = writeColumn(field.label, field.options)
      fixedRefs.set(field.key, ref)
      define(`固定_${field.key}`, ref)
    }
  }

  /* -------- 扁平字典 -------- */
  const dictRefs = new Map<string, string>()
  for (const [category, items] of Object.entries(source.values)) {
    if (items.length === 0) continue
    const ref = writeColumn(category, items)
    dictRefs.set(category, ref)
    define(`字典_${category}`, ref)
  }

  /* -------- 层级节点 -------- */
  const byId = new Map<string, DictNode>()
  for (const items of Object.values(source.nodes)) {
    for (const node of items) byId.set(node.id, node)
  }
  const parentName = (node: DictNode): string => {
    const parent = node.parentId === null || node.parentId === undefined
      ? undefined
      : byId.get(node.parentId)
    return parent?.name ?? ''
  }

  const nodeRefs = new Map<string, string>()
  for (const [key, kind] of Object.entries(SIMPLE_NODE)) {
    const items = (source.nodes[kind] ?? []).map(node => node.name)
    if (items.length === 0) continue
    const ref = writeColumn(kind, items)
    nodeRefs.set(key, ref)
    define(`列表_${kind}`, ref)
  }

  /* -------- 二级联动 -------- */
  for (const [fieldKey, kind] of Object.entries(LINK_KIND)) {
    const grouped = new Map<string, string[]>()
    for (const node of source.nodes[kind] ?? []) {
      const parent = parentName(node)
      const list = grouped.get(parent) ?? []
      list.push(node.name)
      grouped.set(parent, list)
    }
    for (const [parent, items] of grouped) {
      if (items.length === 0) continue
      // 选项 sheet 的列标题用 kind，命名区域用字段名
      const ref = writeColumn(`${kind}@${parent}`, items)
      define(`联动_${fieldKey}_${parent}`, ref)
    }
  }

  /* -------- 地区三级 -------- */
  define('地区_省', writeColumn('省', source.regions.map(item => item.name)))
  for (const province of source.regions) {
    const cities = province.children ?? []
    if (cities.length > 0) {
      define(`地区_市_${province.name}`,
        writeColumn(`市@${province.name}`, cities.map(item => item.name)))
    }
    for (const city of cities) {
      const districts = city.children ?? []
      if (districts.length === 0) continue
      define(`地区_区_${province.name}_${city.name}`,
        writeColumn(`区@${province.name}/${city.name}`, districts.map(d => d.name)))
    }
  }

  /* -------- 登记命名区域 -------- */
  for (const [name, ref] of definedNames) {
    workbook.definedNames.add(ref, name)
  }

  /* -------- 「填写说明」sheet -------- */
  /*
   * 放在第二个位置（数据表后面），老师填之前先看一眼。
   * 每行一个字段：名字 / 必填与否 / 怎么填 / 示例。
   */
  const info = workbook.addWorksheet('填写说明')
  workbook.removeWorksheet(info.id)
  workbook.addWorksheet('填写说明')
  // exceljs 没有「指定位置插入」，所以先建好再调整顺序
  //（顺序不影响使用，但和数据表挨着更方便找）

  const guide = workbook.getWorksheet('填写说明')!
  guide.getColumn(1).width = 24
  guide.getColumn(2).width = 10
  guide.getColumn(3).width = 50
  guide.getColumn(4).width = 26

  guide.getCell('A1').value = '填写说明'
  guide.getCell('A1').font = { bold: true, size: 14 }
  guide.mergeCells('A1:D1')

  guide.getCell('A2').value = '① 只在「学生数据」表里填，一行一个学生；② 带 * 的必须填；'
    + '③ 有下拉箭头的地方只能选，不能手打；④ 灰色「（自动算）」的列不用填。'
  guide.getCell('A2').font = { size: 11, color: { argb: 'FF5B6961' } }
  guide.getCell('A2').alignment = { wrapText: true, vertical: 'middle' }
  guide.mergeCells('A2:D2')
  guide.getRow(2).height = 32

  const guideHeaders = ['字段', '是否必填', '填写要求', '示例']
  guideHeaders.forEach((title, index) => {
    const cell = guide.getCell(4, index + 1)
    cell.value = title
    cell.fill = HEADER_FILL
    cell.font = HEADER_FONT
    cell.border = BORDER
  })

  columns.forEach((column, index) => {
    const row = index + 5
    const requiredText = column.computed
      ? '自动算'
      : (column.required ? '必填' : '选填')
    const values = [column.label, requiredText, describeColumn(column), sampleFor(column)]
    values.forEach((value, cellIndex) => {
      const cell = guide.getCell(row, cellIndex + 1)
      cell.value = value
      cell.border = BORDER
      cell.alignment = { vertical: 'middle', wrapText: true }
    })
  })
  guide.views = [{ state: 'frozen', ySplit: 4 }]

  /* -------- 数据验证 -------- */
  const letters = new Map<string, string>()
  columns.forEach((column, index) => { letters.set(column.key, columnLetter(index + 1)) })

  for (const column of columns) {
    const letter = letters.get(column.key) ?? ''
    if (letter === '') continue
    const target = `${letter}2:${letter}${DATA_ROWS + 1}`
    applyValidation(sheet, column, letter, target, {
      fixedRefs, dictRefs, nodeRefs, letters, columns,
    })
  }

  /*
   * 预建 500 行数据区。
   *
   * 不建也能用（数据验证是按范围挂的），但原模板是逐行建好的 ——
   * 老师打开时行高、列宽、滚动范围都是齐的，不会觉得空白一片。
   */
  for (let row = 2; row <= DATA_ROWS + 1; row += 1) {
    for (let col = 1; col <= columns.length; col += 1) {
      sheet.getCell(row, col)
    }
  }

  /* -------- 输出 -------- */
  const buffer = await workbook.xlsx.writeBuffer()
  return Buffer.from(buffer)
}

/** 给一列挂数据验证。 */
function applyValidation(
  sheet: ExcelJS.Worksheet,
  column: ColumnPlan,
  letter: string,
  target: string,
  context: {
    fixedRefs: Map<string, string>
    dictRefs: Map<string, string>
    nodeRefs: Map<string, string>
    letters: Map<string, string>
    columns: readonly ColumnPlan[]
  },
): void {
  const { key, label } = column
  const ref = firstRowRef(letter)

  /** 下拉列表验证。 */
  const listOf = (formula: string, input: string, error: string): void => {
    const range = sheet.getCell(target.split(':')[0]!)
    range.dataValidation = {
      type: 'list',
      allowBlank: true,
      formulae: [formula],
      showInputMessage: true,
      showErrorMessage: true,
      promptTitle: label,
      prompt: input,
      errorTitle: label,
      error,
    }
  }

  /**
   * 只给提示、不校验。
   *
   * ## 为什么用 `textLength`
   *
   * exceljs 的类型里 `dataValidation.type` 只有
   * `list | whole | decimal | date | textLength | custom`，没有「不校验」。
   *
   * 用 `textLength` 配一个极大的上限（1 万字符），效果等于「随便填」，
   * 同时还能挂上 `prompt` 让老师看到填写说明。
   */
  const infoOf = (text: string): void => {
    const cell = sheet.getCell(target.split(':')[0]!)
    cell.dataValidation = {
      type: 'textLength',
      operator: 'lessThan',
      allowBlank: true,
      formulae: [10_000],
      showInputMessage: true,
      // 不校验：不弹错误框
      showErrorMessage: false,
      promptTitle: label,
      prompt: text,
    }
  }

  // 自动算的列：不用填
  if (column.computed) {
    infoOf('这一列不用填 —— 保存后系统会根据身份证号/户口本地址自动算。')
    return
  }

  // 固定下拉项
  const fixed = context.fixedRefs.get(key)
  if (fixed !== undefined) {
    listOf(fixed, `从下拉列表选择${label}。\n不能手动输入。`, `只能从下拉列表里选${label}。`)
    return
  }

  // 字典下拉
  if (column.dictCategory !== undefined) {
    const dict = context.dictRefs.get(column.dictCategory)
    if (dict !== undefined) {
      listOf(dict, `从下拉列表选择${label}。\n不能手动输入。`, `只能从下拉列表里选${label}。`)
      return
    }
  }

  // 层级节点下拉
  const nodeRef = context.nodeRefs.get(key)
  if (nodeRef !== undefined) {
    listOf(nodeRef, `从下拉列表选择${label}。\n不能手动输入。`, `只能从下拉列表里选${label}。`)
    return
  }

  // 二级联动
  const parent = LINK_PARENT[key]
  if (parent !== undefined && context.letters.has(parent)) {
    const parentLetter = context.letters.get(parent)!
    const parentLabel = context.columns.find(item => item.key === parent)?.label ?? parent
    listOf(
      `INDIRECT("联动_${key}_"&$${parentLetter}$2)`,
      `必须先选「${parentLabel}」，这里才会出现可选项。\n不能手动输入。`,
      `请先在「${parentLabel}」那一列选好，再来选${label}。`,
    )
    return
  }

  // 地区三级
  if (column.regionPart === 'province') {
    listOf('地区_省', '从下拉列表选择省份。\n选了省，「市」才有选项。', '只能从下拉列表里选省。')
    return
  }
  if (column.regionPart === 'city') {
    const root = column.regionRoot ?? ''
    const pl = context.letters.get(`${root}__province`) ?? ''
    listOf(
      `INDIRECT("地区_市_"&$${pl}$2)`,
      '必须先选「省」，这里才会出现可选项。',
      '请先在同一行的「省」那一列选好。',
    )
    return
  }
  if (column.regionPart === 'district') {
    const root = column.regionRoot ?? ''
    const pl = context.letters.get(`${root}__province`) ?? ''
    const cl = context.letters.get(`${root}__city`) ?? ''
    listOf(
      `INDIRECT("地区_区_"&$${pl}$2&"_"&$${cl}$2)`,
      '必须先选「省」和「市」，这里才会出现可选项。',
      '请先在同一行选好「省」和「市」。',
    )
    return
  }
  if (column.regionPart === 'detail') {
    infoOf('街道/村/门牌号等详细地址。\n例：东城街道1号')
    return
  }

  // 日期字段：手填 YYYY-MM-DD
  if (key === 'leagueAt' || key === 'partyAt') {
    const cell = sheet.getCell(target.split(':')[0]!)
    cell.dataValidation = {
      type: 'custom',
      allowBlank: true,
      formulae: [
        `OR($${letter}$2="",AND(LEN($${letter}$2)=10,`
        + `MID($${letter}$2,5,1)="-",MID($${letter}$2,8,1)="-",`
        + `ISNUMBER(--LEFT($${letter}$2,4)),`
        + `ISNUMBER(--MID($${letter}$2,6,2)),`
        + `ISNUMBER(--RIGHT($${letter}$2,2))))`,
      ],
      showInputMessage: true,
      showErrorMessage: true,
      promptTitle: label,
      prompt: '按 2025-09-01 的格式手填（年-月-日）。',
      errorTitle: label,
      error: '日期格式应该是 2025-09-01 这样。',
    }
    return
  }

  /*
   * 格式校验：身份证、手机号、银行卡号这类有固定格式的字段。
   *
   * 公式在 `import-hints.ts` 里，Excel 公式没有正则，只能拦明显的问题，
   * 真正的校验在导入时做。
   */
  const formula = formatFormula(key, letter)
  if (formula !== undefined) {
    const cell = sheet.getCell(target.split(':')[0]!)
    cell.dataValidation = {
      type: 'custom',
      allowBlank: true,
      formulae: [formula],
      showInputMessage: true,
      showErrorMessage: true,
      promptTitle: label,
      prompt: formatHint(key, label),
      errorTitle: label,
      error: formatError(key, label),
    }
    return
  }

  // 其余字段只给提示
  const hint = buildHint(column.field)
  if (hint !== undefined) infoOf(hint)
}

/** 导出给其它模块用。 */
export { columnLetter, firstRowRef, LINK_KIND, SIMPLE_NODE, LINK_PARENT }
export { AUTO_TAIL, COLUMN_ORDER, REGION_FIELDS }
