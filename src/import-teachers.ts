/**
 * 教师账号导入：读 Excel（工号 / 姓名 / 班级）。
 *
 * ## 这段代码的来历
 *
 * 原本是后端 `app/import_teachers.py`（243 行）。搬到插件这一侧是因为
 * 「读 Excel + 校验」是纯文件操作 —— 老师选好文件就能当场看到哪一行
 * 有问题，不用上传后等。
 *
 * ## 模板只有三列
 *
 * | 工号 | 姓名 | 班级 |
 * |---|---|---|
 * | 2024001 | 张老师 | 学前高25-2班 |
 * | 2024001 | 张老师 | 康养高26班 |
 *
 * **一个老师带多个班就写多行**，按工号聚合。
 * 不写密码列 —— 初始密码统一等于工号，由 `must_change_password`
 * 逼他首次登录改掉。
 *
 * ## 为什么「密码 = 工号」还能接受
 *
 * 工号是**公开信息**（课表上有、通知里有、同事之间都知道）。
 * 所以「密码=工号」等于没有密码 —— 任何人拿工号就能登进去看学生身份证。
 *
 * 这个设计能成立，**完全依赖 `must_change_password`**：
 *   · 导入时 `must_change_password = true`
 *   · 登录后除「改密码」外的接口全部 403
 *   · 改密码时**不允许改成工号**
 *
 * ## 班级严格匹配
 *
 * 班级名对不上**直接报错**，不猜。但会列出「最像的几个」，
 * 管理员能一眼看出是打错字还是选错了班。
 */

import ExcelJS from 'exceljs'

/** 「工号」列的可接受表头。 */
const HEADER_STUDENT_NO = ['工号', '工号 *', '账号', '账号 *']

/** 「姓名」列的可接受表头。 */
const HEADER_NAME = ['姓名', '姓名 *', '教师姓名']

/** 「班级」列的可接受表头。 */
const HEADER_CLASS = ['班级', '班级 *', '所带班级']

/** 单个字段的最大长度（和数据库列宽一致）。 */
const MAX_FIELD = 64

/** 一条导入错误。 */
export type ImportRowError = {
  /** Excel 行号（表头是 1，第一条数据是 2）。 */
  row: number
  /** 错误说明。 */
  message: string
}

/** 解析出来的一个老师。 */
export type TeacherEntry = {
  /** 姓名（同一工号多行必须一致）。 */
  name: string
  /** 第一次出现的行号（报错时定位用）。 */
  row: number
  /** 所带班级（去重）。 */
  classes: string[]
}

/** 解析结果：工号 → 老师信息。 */
export type Teachers = Map<string, TeacherEntry>

/* ---------------- 工具 ---------------- */

/** 从表头里找第一个匹配的列名。 */
function pickHeader(headers: Map<string, number>, candidates: readonly string[]): string | undefined {
  for (const name of candidates) {
    if (headers.has(name)) return name
  }
  return undefined
}

/**
 * 单元格取值：转字符串、去首尾空白。
 *
 * ⚠️ Excel 里工号常被存成数字，读出 `2024001` 或者 `2024001.0` ——
 * 后者要还原成 `2024001`。
 */
function clean(value: unknown): string {
  if (value === null || value === undefined) return ''
  let text = String(value).trim()
  if (/^\d+\.0$/.test(text)) text = text.slice(0, -2)
  return text
}

/**
 * 给「对不上的班级名」提几个最像的。
 *
 * 为什么需要：老师填的名字可能是「学前25-2班」，少个「高」字；
 * 只报「不存在」会让他翻遍整张字典。给出最像的三个，一眼就知道差在哪。
 */
export function suggest(name: string, candidates: readonly string[]): string {
  /** 两个字符串的相似度（最长公共子序列长度 / 较长者长度）。 */
  const similarity = (a: string, b: string): number => {
    const longer = Math.max(a.length, b.length)
    if (longer === 0) return 1
    // 简易 LCS
    const dp: number[][] = Array.from({ length: a.length + 1 }, () =>
      new Array<number>(b.length + 1).fill(0))
    for (let i = 1; i <= a.length; i += 1) {
      for (let j = 1; j <= b.length; j += 1) {
        dp[i]![j] = a[i - 1] === b[j - 1]
          ? dp[i - 1]![j - 1]! + 1
          : Math.max(dp[i - 1]![j]!, dp[i]![j - 1]!)
      }
    }
    return dp[a.length]![b.length]! / longer
  }

  const scored = candidates
    .map(candidate => ({ candidate, score: similarity(name, candidate) }))
    .filter(item => item.score >= 0.4)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)

  return scored.map(item => item.candidate).join(' / ')
}

/* ---------------- 解析 ---------------- */

/**
 * 解析 Excel：按工号聚合。
 *
 * @param data             xlsx 字节
 * @param classNames       字典里所有班级名（用来判断「班级是否存在」）
 * @param allowedClasses   非管理员导入时限制（管理员传 undefined）
 * @returns 工号 → 老师信息，以及错误列表
 *
 * ## 聚合规则
 *
 * 同一工号多行是**正常**的（一个老师带多个班），合并成一个账号。
 * 但如果同名多行里**姓名不一致**，说明表填错了 —— 报错不猜。
 */
export async function parseTeacherRows(
  data: Uint8Array,
  classNames: readonly string[],
  allowedClasses?: ReadonlySet<string>,
): Promise<{ teachers: Teachers; errors: ImportRowError[] }> {
  const teachers: Teachers = new Map()
  const errors: ImportRowError[] = []

  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(data as unknown as Parameters<typeof workbook.xlsx.load>[0])
  const sheet = workbook.worksheets[0]
  if (sheet === undefined) {
    return { teachers, errors: [{ row: 1, message: '文件里没有工作表' }] }
  }

  /* -------- 表头 -------- */
  const headers = new Map<string, number>()
  const maxColumn = Math.max(sheet.columnCount, 1)
  for (let column = 1; column <= maxColumn; column += 1) {
    const value = clean(sheet.getRow(1).getCell(column).value)
    if (value !== '') headers.set(value, column)
  }

  const keyStudentNo = pickHeader(headers, HEADER_STUDENT_NO)
  const keyName = pickHeader(headers, HEADER_NAME)
  const keyClass = pickHeader(headers, HEADER_CLASS)
  if (keyStudentNo === undefined || keyName === undefined || keyClass === undefined) {
    return {
      teachers,
      errors: [{
        row: 1,
        message: '表头不全：需要「工号」「姓名」「班级」三列。请先下载导入模板。',
      }],
    }
  }

  const classIndex = new Set(classNames)
  const colStudentNo = headers.get(keyStudentNo)!
  const colName = headers.get(keyName)!
  const colClass = headers.get(keyClass)!

  /* -------- 逐行 -------- */
  const maxRow = Math.max(sheet.rowCount, 1)
  for (let rowNumber = 2; rowNumber <= maxRow; rowNumber += 1) {
    const row = sheet.getRow(rowNumber)
    const studentNo = clean(row.getCell(colStudentNo).value)
    const name = clean(row.getCell(colName).value)
    const className = clean(row.getCell(colClass).value)

    // 整行空白：跳过（表格末尾常有空行）
    if (studentNo === '' && name === '' && className === '') continue

    if (studentNo === '') {
      errors.push({ row: rowNumber, message: '工号不能为空' })
      continue
    }
    if (studentNo.length > MAX_FIELD) {
      errors.push({ row: rowNumber, message: `工号过长（超过 ${MAX_FIELD} 字）` })
      continue
    }
    if (name === '') {
      errors.push({ row: rowNumber, message: '姓名不能为空' })
      continue
    }
    if (name.length > MAX_FIELD) {
      errors.push({ row: rowNumber, message: `姓名过长（超过 ${MAX_FIELD} 字）` })
      continue
    }
    if (className === '') {
      errors.push({ row: rowNumber, message: '班级不能为空' })
      continue
    }

    if (!classIndex.has(className)) {
      const hint = suggest(className, classNames)
      errors.push({
        row: rowNumber,
        message: `班级「${className}」不存在`
          + (hint !== '' ? `；你是不是想写：${hint}` : ''),
      })
      continue
    }

    // 权限：分配给别人班的人不能把班授给老师
    if (allowedClasses !== undefined && !allowedClasses.has(className)) {
      errors.push({
        row: rowNumber,
        message: `无权分配「${className}」这个班（它不在你的授权范围内）`,
      })
      continue
    }

    const entry = teachers.get(studentNo)
    if (entry === undefined) {
      teachers.set(studentNo, { name, row: rowNumber, classes: [className] })
    } else {
      if (entry.name !== name) {
        errors.push({
          row: rowNumber,
          message: `工号 ${studentNo} 在第 ${entry.row} 行写的是「${entry.name}」，`
            + `这里写的是「${name}」—— 同一个人姓名要一致`,
        })
        continue
      }
      if (!entry.classes.includes(className)) entry.classes.push(className)
    }
  }

  return { teachers, errors }
}
