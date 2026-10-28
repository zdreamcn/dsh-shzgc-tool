/**
 * 成绩统计：按学生、按班级聚合。
 *
 * 口径（需求明确）：
 *   - 按学生：**不及格门数**、**总分**
 *   - 按班级：**及格率**、**不及格人数**
 *   - 三个范围：按学期、按学年、全部
 *
 * 全部是纯函数，不依赖渲染，便于直接单测边界（60 分线、空值、非数字）。
 */
import type { GradeRow } from '../jw-grades.ts'

/** 及格线：60 分。 */
export const PASS_SCORE = 60

/**
 * 统计范围。
 *   term  = 按学期（学年+学期都相同）
 *   year  = 按学年（只按学年）
 *   all   = 全部
 */
export type GradeScope = 'term' | 'year' | 'all'

/**
 * 把成绩文本转成数字。
 *
 * 接口给的是字符串，也可能是「优秀」「合格」这类等级制 ——
 * 那种转不出数字，必须返回 undefined 而不是 0，
 * 否则会被当成 0 分计入不及格，统计就全错了。
 */
export function scoreValue(text: string): number | undefined {
  const trimmed = text.trim()
  if (trimmed === '') return undefined
  const value = Number(trimmed)
  if (!Number.isFinite(value)) return undefined
  return value
}

/** 一条成绩是否及格。非数字成绩（等级制/空）**不计入**，返回 undefined。 */
export function passed(score: string): boolean | undefined {
  const value = scoreValue(score)
  if (value === undefined) return undefined
  return value >= PASS_SCORE
}

/** 按学生聚合的结果。 */
export type StudentStat = {
  studentNo: string
  name: string
  gender: string
  className: string
  /** 参与统计的课程门数（只算有数字成绩的）。 */
  courseCount: number
  /** 不及格门数。 */
  failedCount: number
  /** 总分：所有数字成绩之和。 */
  totalScore: number
}

/** 按班级聚合的结果。 */
export type ClassStat = {
  className: string
  /** 班级里出现的学生数。 */
  studentCount: number
  /** 参与统计的成绩条数（有数字成绩的）。 */
  recordCount: number
  /** 及格条数。 */
  passCount: number
  /** 不及格条数。 */
  failCount: number
  /**
   * 及格率（0~1）。
   *
   * 分母是「有数字成绩的条数」，不是全部条数 ——
   * 等级制成绩没法判及格，混进去会把及格率算低。
   * 没有可统计的成绩时返回 undefined，界面显示「—」而不是 0%。
   */
  passRate: number | undefined
  /** 不及格的学生人数（按学号去重，一个学生挂多门只算一人）。 */
  failedStudents: number
}

/**
 * 按范围过滤。
 *
 * 学期 = 学年 + 学期都相同；学年 = 只比学年；全部 = 不过滤。
 * 空值参与比较时视为不匹配（不会把空学年当成同一学期）。
 */
export function inScope(row: GradeRow, scope: GradeScope, year: string, term: string): boolean {
  if (scope === 'all') return true
  if (scope === 'year') return year !== '' && row.year === year
  // term
  if (year === '' || term === '') return false
  return row.year === year && row.term === term
}

/** 按学生聚合。 */
export function summarizeByStudent(rows: readonly GradeRow[]): StudentStat[] {
  const map = new Map<string, StudentStat>()
  for (const row of rows) {
    if (row.studentNo === '') continue
    const current = map.get(row.studentNo) ?? {
      studentNo: row.studentNo,
      name: row.name,
      gender: row.gender,
      className: row.className,
      courseCount: 0,
      failedCount: 0,
      totalScore: 0,
    }
    const value = scoreValue(row.finalScore)
    if (value !== undefined) {
      current.courseCount += 1
      current.totalScore += value
      if (value < PASS_SCORE) current.failedCount += 1
    }
    map.set(row.studentNo, current)
  }
  // 排序：不及格多的在前，其次总分高的在前，最后按学号稳定排序
  return [...map.values()].sort((a, b) => (
    b.failedCount - a.failedCount
    || b.totalScore - a.totalScore
    || a.studentNo.localeCompare(b.studentNo)
  ))
}

/** 按班级聚合。 */
export function summarizeByClass(rows: readonly GradeRow[]): ClassStat[] {
  type Acc = {
    studentCount: Set<string>
    recordCount: number
    passCount: number
    failCount: number
    failedStudents: Set<string>
  }
  const map = new Map<string, Acc>()
  for (const row of rows) {
    if (row.className === '') continue
    const acc = map.get(row.className) ?? {
      studentCount: new Set<string>(),
      recordCount: 0,
      passCount: 0,
      failCount: 0,
      failedStudents: new Set<string>(),
    }
    if (row.studentNo !== '') acc.studentCount.add(row.studentNo)
    const ok = passed(row.finalScore)
    if (ok !== undefined) {
      acc.recordCount += 1
      if (ok) acc.passCount += 1
      else {
        acc.failCount += 1
        if (row.studentNo !== '') acc.failedStudents.add(row.studentNo)
      }
    }
    map.set(row.className, acc)
  }
  const result: ClassStat[] = []
  for (const [className, acc] of map) {
    result.push({
      className,
      studentCount: acc.studentCount.size,
      recordCount: acc.recordCount,
      passCount: acc.passCount,
      failCount: acc.failCount,
      passRate: acc.recordCount === 0 ? undefined : acc.passCount / acc.recordCount,
      failedStudents: acc.failedStudents.size,
    })
  }
  // 及格率低的在前（更需要关注），没有及格率的排最后
  return result.sort((a, b) => {
    if (a.passRate === undefined && b.passRate === undefined) return a.className.localeCompare(b.className)
    if (a.passRate === undefined) return 1
    if (b.passRate === undefined) return -1
    return a.passRate - b.passRate || a.className.localeCompare(b.className)
  })
}

/**
 * 收集所有出现过的「学年/学期」组合，供界面做范围选择。
 *
 * 按学年倒序、学期倒序，最新的排前面。
 */
export function collectTerms(rows: readonly GradeRow[]): { year: string; term: string; label: string }[] {
  const seen = new Set<string>()
  const list: { year: string; term: string; label: string }[] = []
  for (const row of rows) {
    if (row.year === '' || row.term === '') continue
    const key = `${row.year}\u0000${row.term}`
    if (seen.has(key)) continue
    seen.add(key)
    list.push({ year: row.year, term: row.term, label: `${row.year} 第${row.term}学期` })
  }
  return list.sort((a, b) => b.year.localeCompare(a.year) || b.term.localeCompare(a.term))
}

/** 收集所有出现过的学年（去重、倒序）。 */
export function collectYears(rows: readonly GradeRow[]): string[] {
  const set = new Set<string>()
  for (const row of rows) if (row.year !== '') set.add(row.year)
  return [...set].sort((a, b) => b.localeCompare(a))
}

/** 及格率格式化成百分比文本；无数据时给「—」。 */
export function formatRate(rate: number | undefined): string {
  if (rate === undefined) return '—'
  return `${(rate * 100).toFixed(1)}%`
}
