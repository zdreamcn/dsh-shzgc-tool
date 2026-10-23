/**
 * 教师模糊匹配（纯函数，便于单测）。
 *
 * 老师多（实测 277 人），下拉一格格翻不现实。
 * 支持两种输入：
 *   - 名字：「李翔」「翔」
 *   - 工号：「1996003」「1996」
 * 多关键字用空格分隔，全部命中才算（如「李翔 人工智能」同时卡名字和学院）。
 */
import { matchClassName } from './class-search.ts'

export type TeacherLike = { jgh: string; name: string; college: string }

export function matchTeacher(teacher: TeacherLike, query: string): boolean {
  const trimmed = query.trim()
  if (trimmed === '') return true
  // 每个空格分隔的关键字，必须命中名字、工号或学院之一。
  return trimmed.split(/\s+/).every(keyword =>
    matchClassName(teacher.name, keyword)
    || matchClassName(teacher.jgh, keyword)
    || matchClassName(teacher.college, keyword),
  )
}
