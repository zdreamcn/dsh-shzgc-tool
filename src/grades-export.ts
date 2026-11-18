/**
 * 学生成绩导出：班级总览 + 成绩详情。
 *
 * ## 为什么分两个 sheet
 *
 * 班主任看成绩有两个层次：
 *
 *   ① **班级情况总览** —— 一行一个班，看整体水平
 *      （及格率、不及格人数、平均分……）
 *   ② **成绩详情** —— 一行一条成绩，看具体是谁、哪门课
 *
 * 合成一张表没法同时满足：汇总行和明细行混在一起没法看。
 *
 * ## 数据来源
 *
 * 全部来自**当前筛选条件**下的成绩记录（`fetchGradesAll` 拉的），
 * 不在导出时另外查库 —— 老师看到什么就导出什么。
 */

/** 一条成绩记录（和 `GradeRow` 一致，这里不 import 避免循环依赖）。 */
export type GradeExportRow = Record<string, string>

/** 一个班的汇总。 */
export type ClassSummary = {
  /** 班级名。 */
  className: string
  /** 学生人数（按学号去重）。 */
  studentCount: number
  /** 课程门数（按课程名去重）。 */
  courseCount: number
  /** 成绩条数（总记录数）。 */
  recordCount: number
  /** 有数字成绩的条数（及格率的分母）。 */
  numericCount: number
  /** 及格条数。 */
  passCount: number
  /** 及格率（0~1）；没有可统计的成绩时 undefined。 */
  passRate: number | undefined
  /** 不及格的学生人数（按学号去重）。 */
  failedStudents: number
  /** 不及格人次（挂了几门次）。 */
  failedRecords: number
  /** 平均分；没有数字成绩时 undefined。 */
  averageScore: number | undefined
  /** 最高分；没有时 undefined。 */
  maxScore: number | undefined
  /** 最低分；没有时 undefined。 */
  minScore: number | undefined
}

/** 及格线。 */
const PASS_SCORE = 60

/**
 * 把成绩文本转成数字。
 *
 * ## 为什么要特殊处理
 *
 * 成绩列里除了数字还有等级制：「优秀」「良好」「合格」「不合格」「免修」。
 * 这些**没法参与数值计算**（不能当 0 分），要整体跳过。
 *
 * 「不合格」虽然语义上是 0 分，但上游没给具体分数，
 * 算进「不及格人次」但不参与平均分 —— 否则会把平均分拉低得莫名其妙。
 */
export function scoreValue(text: string): number | undefined {
  const trimmed = text.trim()
  if (trimmed === '') return undefined
  // 纯数字（可能带小数）
  if (/^\d+(\.\d+)?$/.test(trimmed)) return Number(trimmed)
  // 其余（优秀/合格/不合格/免修/缓考…）都不参与数值计算
  return undefined
}

/**
 * 判断一条成绩是否算「不及格」。
 *
 * - 数字：< 60 算不及格
 * - 「不合格」：算不及格（上游对等级制挂科的写法）
 * - 其它等级（优秀/良好/合格/免修…）：不算
 */
export function isFailed(text: string): boolean {
  const trimmed = text.trim()
  if (trimmed === '不合格') return true
  const value = scoreValue(trimmed)
  if (value === undefined) return false
  return value < PASS_SCORE
}

/**
 * 按班级汇总。
 *
 * @param rows 当前筛选条件下的全部成绩记录
 * @returns 按班级名排序的汇总列表
 */
export function summarizeByClass(rows: readonly GradeExportRow[]): ClassSummary[] {
  type Acc = {
    students: Set<string>
    courses: Set<string>
    recordCount: number
    numericCount: number
    passCount: number
    failedStudents: Set<string>
    failedRecords: number
    total: number
    max: number | undefined
    min: number | undefined
  }

  const map = new Map<string, Acc>()

  for (const row of rows) {
    const className = String(row['className'] ?? '').trim()
    if (className === '') continue

    let acc = map.get(className)
    if (acc === undefined) {
      acc = {
        students: new Set(),
        courses: new Set(),
        recordCount: 0,
        numericCount: 0,
        passCount: 0,
        failedStudents: new Set(),
        failedRecords: 0,
        total: 0,
        max: undefined,
        min: undefined,
      }
      map.set(className, acc)
    }

    acc.recordCount += 1
    const studentNo = String(row['studentNo'] ?? '').trim()
    if (studentNo !== '') acc.students.add(studentNo)
    const course = String(row['course'] ?? '').trim()
    if (course !== '') acc.courses.add(course)

    const score = String(row['finalScore'] ?? '')
    const failed = isFailed(score)
    if (failed) {
      acc.failedRecords += 1
      if (studentNo !== '') acc.failedStudents.add(studentNo)
    }

    const value = scoreValue(score)
    if (value !== undefined) {
      acc.numericCount += 1
      acc.total += value
      if (value >= PASS_SCORE) acc.passCount += 1
      acc.max = acc.max === undefined ? value : Math.max(acc.max, value)
      acc.min = acc.min === undefined ? value : Math.min(acc.min, value)
    }
  }

  const out: ClassSummary[] = []
  for (const [className, acc] of map) {
    out.push({
      className,
      studentCount: acc.students.size,
      courseCount: acc.courses.size,
      recordCount: acc.recordCount,
      numericCount: acc.numericCount,
      passCount: acc.passCount,
      passRate: acc.numericCount === 0 ? undefined : acc.passCount / acc.numericCount,
      failedStudents: acc.failedStudents.size,
      failedRecords: acc.failedRecords,
      averageScore: acc.numericCount === 0 ? undefined : acc.total / acc.numericCount,
      maxScore: acc.max,
      minScore: acc.min,
    })
  }

  // 按班级名排序（和界面上的顺序一致，老师好找）
  out.sort((a, b) => a.className.localeCompare(b.className, 'zh-Hans-CN'))
  return out
}

/* ---------------- 列定义与格式 ---------------- */

/** 保留两位小数；undefined 显示「—」。 */
function round2(value: number | undefined): number | string {
  if (value === undefined) return '—'
  return Math.round(value * 100) / 100
}

/**
 * 及格率：写成 0~1 的小数，靠 Excel 的百分比格式显示成百分数。
 *
 * ⚠️ 不要在这里乘 100 —— 那样再设 `0.00%` 格式会变成「9233.33%」。
 */
function percent(rate: number | undefined): number | string {
  if (rate === undefined) return '—'
  return Math.round(rate * 10000) / 10000
}

/** 成绩详情表的列定义（顺序和界面一致）。 */
const DETAIL_COLUMNS: readonly { key: string; title: string; width: number }[] = [
  { key: 'year', title: '学年', width: 12 },
  { key: 'term', title: '学期', width: 6 },
  { key: 'name', title: '姓名', width: 12 },
  { key: 'className', title: '班级', width: 18 },
  { key: 'course', title: '课程名称', width: 26 },
  { key: 'finalScore', title: '最终成绩', width: 10 },
  { key: 'studentNo', title: '学号', width: 14 },
  { key: 'idCard', title: '身份证号', width: 20 },
  { key: 'grade', title: '年级', width: 8 },
  { key: 'college', title: '学院', width: 22 },
  { key: 'makeupScore', title: '补考成绩', width: 10 },
  { key: 'retakeScore', title: '重修成绩', width: 10 },
  { key: 'examType', title: '考试性质', width: 12 },
  { key: 'teacher', title: '任课教师', width: 10 },
  { key: 'voided', title: '是否作废', width: 9 },
]

/** 班级总览表的列定义。 */
const SUMMARY_COLUMNS: readonly { key: keyof ClassSummary; title: string; width: number }[] = [
  { key: 'className', title: '班级', width: 20 },
  { key: 'studentCount', title: '学生人数', width: 10 },
  { key: 'courseCount', title: '课程门数', width: 10 },
  { key: 'recordCount', title: '成绩条数', width: 10 },
  { key: 'passRate', title: '及格率', width: 10 },
  { key: 'failedStudents', title: '不及格人数', width: 12 },
  { key: 'failedRecords', title: '不及格人次', width: 12 },
  { key: 'averageScore', title: '平均分', width: 10 },
  { key: 'maxScore', title: '最高分', width: 9 },
  { key: 'minScore', title: '最低分', width: 9 },
]

/** 表头样式：浅灰底、加粗、居中。 */
function styleHeader(row: {
  font: unknown
  alignment: unknown
  fill: unknown
  height: number
}): void {
  row.font = { bold: true, size: 11 }
  row.alignment = { vertical: 'middle', horizontal: 'center' }
  row.fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FFEFEFEF' },
  }
  row.height = 22
}


/* ---------------- 生成 xlsx（Host 专用） ---------------- */

/**
 * 生成成绩导出用的 xlsx。
 *
 * ## ⚠️ 只能在 Host 跑
 *
 * 用了 `import()` 动态加载 exceljs —— **不要在 client 侧调用**。
 * client bundle 只能 require 那 4 个允许的模块，静态 import 会让
 * DSH 直接起不来（踩过）。
 *
 * 动态 `import()` 在这里是安全的：这个函数只由 Host 路由调用，
 * 而 Host 侧是完整的 Node 环境。
 */
export async function buildGradesWorkbook(
  rows: readonly GradeExportRow[],
): Promise<Buffer> {
  const ExcelJS = (await import('exceljs')).default

  const workbook = new ExcelJS.Workbook()
  workbook.creator = '小石工'
  workbook.created = new Date()

  /* -------- Sheet1：班级情况总览 -------- */
  const summary = summarizeByClass(rows)
  const sheet1 = workbook.addWorksheet('班级情况总览')
  sheet1.columns = SUMMARY_COLUMNS.map(col => ({
    header: col.title,
    key: col.key,
    width: col.width,
  }))
  styleHeader(sheet1.getRow(1))

  for (const item of summary) {
    const row = sheet1.addRow({
      className: item.className,
      studentCount: item.studentCount,
      courseCount: item.courseCount,
      recordCount: item.recordCount,
      passRate: percent(item.passRate),
      failedStudents: item.failedStudents,
      failedRecords: item.failedRecords,
      averageScore: round2(item.averageScore),
      maxScore: round2(item.maxScore),
      minScore: round2(item.minScore),
    })
    const rateCell = row.getCell('passRate')
    if (typeof rateCell.value === 'number') rateCell.numFmt = '0.00%'
    if (item.failedStudents > 0) {
      row.getCell('failedStudents').font = { color: { argb: 'FFC00000' } }
    }
    if (item.failedRecords > 0) {
      row.getCell('failedRecords').font = { color: { argb: 'FFC00000' } }
    }
  }
  sheet1.views = [{ state: 'frozen', ySplit: 1 }]

  /* -------- Sheet2：成绩详情 -------- */
  const sheet2 = workbook.addWorksheet('成绩详情')
  sheet2.columns = DETAIL_COLUMNS.map(col => ({
    header: col.title,
    key: col.key,
    width: col.width,
  }))
  styleHeader(sheet2.getRow(1))

  for (const row of rows) {
    const record: Record<string, string> = {}
    for (const column of DETAIL_COLUMNS) {
      record[column.key] = String(row[column.key] ?? '')
    }
    const added = sheet2.addRow(record)
    if (isFailed(record['finalScore'] ?? '')) {
      added.getCell('finalScore').font = { color: { argb: 'FFC00000' } }
    }
  }
  sheet2.views = [{ state: 'frozen', ySplit: 1 }]
  sheet2.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: 1, column: DETAIL_COLUMNS.length },
  }

  const buffer = await workbook.xlsx.writeBuffer()
  return Buffer.from(buffer as ArrayBuffer)
}
