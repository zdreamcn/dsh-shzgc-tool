/**
 * 课表数据模型。
 *
 * 数据来源：Host 端 `/api/dsh-codex-ui/timetable`（登录态 + 正方教务接口），
 * 不再使用写死的示例课表。界面按「周一至周日 × 第 1~10 节」渲染：
 * 上午 1-4、下午 5-8、晚上 9-10。
 */

/** 一天内的节次：上午 1–4，下午 5–8，晚上 9–10。 */
export const TIMETABLE_SLOTS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] as const
export type TimetableSlot = (typeof TIMETABLE_SLOTS)[number]

/** 一周七天。 */
export const TIMETABLE_DAYS = [1, 2, 3, 4, 5, 6, 7] as const
export type TimetableDay = (typeof TIMETABLE_DAYS)[number]

/** 上午最后一节（4），其后是下午。 */
export const MORNING_LAST_SLOT = 4
/** 下午最后一节（8），其后是晚上。 */
export const AFTERNOON_LAST_SLOT = 8

/** 时段划分：上午 / 下午 / 晚上。 */
export type DayPeriod = 'morning' | 'afternoon' | 'evening'

export function periodOf(slot: number): DayPeriod {
  if (slot <= MORNING_LAST_SLOT) return 'morning'
  if (slot <= AFTERNOON_LAST_SLOT) return 'afternoon'
  return 'evening'
}

/**
 * 节次时间，仅用于 hover 提示。
 *
 * 取自教务「节次设置」的实际时间（cxRjc 接口），不是臆测值。
 */
export const SLOT_TIMES: Readonly<Record<number, string>> = {
  1: '10:00–10:45',
  2: '10:55–11:40',
  3: '12:15–13:00',
  4: '13:10–13:55',
  5: '14:05–14:50',
  6: '15:00–15:45',
  7: '15:55–16:40',
  8: '16:50–17:35',
  9: '19:00–19:45',
  10: '19:55–20:40',
}

/** 一格课：课程名称、地点、周次、班级（按需求只显示这四项）。 */
export type CourseCell = {
  course: string
  /** 上课地点（教室/机房）。 */
  room: string
  /** 周次，如「2-18周」「3-17周(单)」。 */
  weeks: string
  /** 班级（教学班组成）。 */
  classes: string
  /** 授课教师，仅用于 title 提示。 */
  teacher?: string
}

/** 课表：按「星期 → 节次」索引；没有课的位置不存在于表中。 */
export type Timetable = Readonly<Record<number, Partial<Record<number, CourseCell>>>>

/** 空课表：没有任何课时的初始值。 */
export function emptyTimetable(): Timetable {
  return {}
}

/**
 * 把 Host 端返回的扁平格子列表还原成「星期 → 节次」索引。
 *
 * 同一格若有多条（合班课或教务重复数据），保留第一条，避免互相覆盖丢失顺序。
 */
export function buildTimetable(cells: readonly { weekday: number; section: number; course: string; room: string; weeks: string; classes: string; teacher?: string }[]): Timetable {
  const table: Record<number, Partial<Record<number, CourseCell>>> = {}
  for (const cell of cells) {
    const row = table[cell.weekday] ?? (table[cell.weekday] = {})
    if (row[cell.section] !== undefined) continue
    row[cell.section] = {
      course: cell.course,
      room: cell.room,
      weeks: cell.weeks,
      classes: cell.classes,
      ...(cell.teacher === undefined ? {} : { teacher: cell.teacher }),
    }
  }
  return table
}

/**
 * 课程配色板：同一门课始终用同一色号，跨周次、跨格一致，便于肉眼追踪。
 *
 * 色相以校徽绿为主调（H≈136°），沿色环分散到青、蓝、紫、橙以保持可区分性；
 * 红色系仅保留一档低饱和，避免被误读为告警。
 * 浅色底都控制在 L≈93~96%，保证深色文字可读；深色态用同色相低透明度叠加。
 */
export const COURSE_PALETTE: readonly { bg: string; bgDark: string; bar: string }[] = [
  { bg: '#e2f5e6', bgDark: 'rgba(21,169,60,.24)', bar: '#15a93c' },
  { bg: '#e4f1f6', bgDark: 'rgba(30,134,163,.24)', bar: '#1e86a3' },
  { bg: '#fdf3e2', bgDark: 'rgba(186,124,26,.24)', bar: '#ba7c1a' },
  { bg: '#ece9fb', bgDark: 'rgba(110,86,196,.24)', bar: '#6e56c4' },
  { bg: '#e3f4ef', bgDark: 'rgba(28,140,116,.24)', bar: '#1c8c74' },
  { bg: '#fbe9ee', bgDark: 'rgba(176,84,110,.24)', bar: '#b0546e' },
  { bg: '#eef3e2', bgDark: 'rgba(110,140,58,.24)', bar: '#6e8c3a' },
  { bg: '#efece4', bgDark: 'rgba(132,112,82,.24)', bar: '#847052' },
]

/**
 * 课程名 → 调色板下标。
 *
 * 用稳定散列而不是出现顺序：数据源增删课程时，已有课程的颜色不会整体漂移。
 */
export function courseColorIndex(course: string): number {
  let hash = 0
  for (let index = 0; index < course.length; index += 1) {
    hash = (hash * 31 + course.charCodeAt(index)) | 0
  }
  return Math.abs(hash) % COURSE_PALETTE.length
}

/** 单元格的稳定键，用于 React key 与测试定位。 */
export function cellKey(day: number, slot: number): string {
  return `d${day}-s${slot}`
}

/** 星期中文名。 */
export function dayLabel(day: number): string {
  const names = ['周一', '周二', '周三', '周四', '周五', '周六', '周日']
  return names[day - 1] ?? `周${day}`
}

/** 统计不同课程数，用于窗口副标题。 */
export function countCourses(timetable: Timetable): number {
  const names = new Set<string>()
  for (const day of TIMETABLE_DAYS) {
    for (const slot of TIMETABLE_SLOTS) {
      const cell = timetable[day]?.[slot]
      if (cell !== undefined) names.add(cell.course)
    }
  }
  return names.size
}

/**
 * 找出「有课、但超出网格可视范围」的条目。
 *
 * 教务可能排出第 11 节以后、或星期超出 7 的课（当前实测最大到第 8 节，
 * 但这是数据现状，不是接口保证）。网格固定 10 节 × 7 天，
 * 这些课不会显示 —— 若静默丢弃，用户会以为「这周就这些课」。
 * 所以统计出来，由视图明确提示，而不是让数据悄悄消失。
 */
export function outOfRangeCells(timetable: Timetable): { slots: number[]; days: number[] } {
  const slots = new Set<number>()
  const days = new Set<number>()
  for (const [dayText, row] of Object.entries(timetable)) {
    const day = Number(dayText)
    if (!(TIMETABLE_DAYS as readonly number[]).includes(day)) { days.add(day); continue }
    for (const [slotText, cell] of Object.entries(row ?? {})) {
      if (cell === undefined) continue
      if (!(TIMETABLE_SLOTS as readonly number[]).includes(Number(slotText))) slots.add(Number(slotText))
    }
  }
  return {
    slots: [...slots].sort((a, b) => a - b),
    days: [...days].sort((a, b) => a - b),
  }
}

/** 一格里要展示的元信息行：地点 · 周次 · 班级。 */
export function cellMeta(cell: CourseCell): string {
  return [cell.room, cell.weeks, cell.classes].filter(value => value !== '').join(' · ')
}
