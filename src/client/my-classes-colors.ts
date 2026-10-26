/**
 * 带班课表的配色键。
 *
 * 配色规则（需求明确）：**课程名与授课教师都相同**才算同一门课、用同一颜色；
 * 只看课程名不够——「同一门课换了个老师上」必须能区分开。
 */

/** 配色键：课程名 + 授课教师。两者都相同才同色。 */
export function courseColorKey(course: string, teacher: string | undefined): string {
  return `${course}\u0000${teacher ?? ''}`
}
