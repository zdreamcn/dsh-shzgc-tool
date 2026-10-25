/**
 * 带班课表的配色键与教室冲突检测。
 *
 * 配色规则（需求明确）：**课程名与授课教师都相同**才算同一门课、用同一颜色；
 * 只看课程名不够——「同一门课换了个老师上」必须能区分开。
 *
 * 教室冲突（需求明确用 D 方案）：同课同师但教室不同时，格子加醒目标记。
 * 这是真实风险：辅导员按「课程+老师」找到一节课，却跑去了另一个教室。
 */
import type { Timetable } from './timetable-data.ts'

/** 配色键：课程名 + 授课教师。两者都相同才同色。 */
export function courseColorKey(course: string, teacher: string | undefined): string {
  return `${course}\u0000${teacher ?? ''}`
}

/** 「未排地点」这类占位值没有信息量，不该算作「换教室」。 */
function usableRoom(room: string): boolean {
  const text = room.trim()
  return text !== '' && text !== '未排地点'
}

/**
 * 跨若干张课表统计「每个配色键用到过哪些教室」。
 *
 * 带班课表一屏有多个班，同一门课可能在 A 班在 301、B 班在 302，
 * 对辅导员来说这就是「要跑两个教室」，所以必须合在一起判断，
 * 而不是每个班各判各的。
 */
function roomsByColorKey(timetables: readonly Timetable[]): Map<string, Set<string>> {
  const roomsByKey = new Map<string, Set<string>>()
  for (const timetable of timetables) {
    for (const row of Object.values(timetable)) {
      for (const cell of Object.values(row ?? {})) {
        if (cell === undefined) continue
        if (!usableRoom(cell.room)) continue
        const key = courseColorKey(cell.course, cell.teacher)
        const rooms = roomsByKey.get(key) ?? new Set<string>()
        rooms.add(cell.room.trim())
        roomsByKey.set(key, rooms)
      }
    }
  }
  return roomsByKey
}

/**
 * 找出「同课同师但教室不同」的配色键。
 *
 * 判定口径：同一个配色键（课程+教师）下出现了两个及以上不同的教室。
 * 换老师本来就会换颜色，不算冲突；同一门课在不同时间或不同班换教室
 * 才是要命的地方。
 */
export function conflictingRoomKeys(timetables: readonly Timetable[]): Set<string> {
  const conflicts = new Set<string>()
  for (const [key, rooms] of roomsByColorKey(timetables)) {
    if (rooms.size > 1) conflicts.add(key)
  }
  return conflicts
}

/** 某个格子是否属于教室冲突。 */
export function isRoomConflict(
  conflicts: ReadonlySet<string>,
  course: string,
  teacher: string | undefined,
): boolean {
  return conflicts.has(courseColorKey(course, teacher))
}

/** 一个配色键用到的所有教室，用于角标提示里列出具体地点。 */
export function roomsOf(
  timetables: readonly Timetable[],
  course: string,
  teacher: string | undefined,
): string[] {
  const key = courseColorKey(course, teacher)
  return [...(roomsByColorKey(timetables).get(key) ?? [])].sort()
}
