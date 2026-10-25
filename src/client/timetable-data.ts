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

/** 一格课：课程名称、任课老师、地点、周次、班级。 */
export type CourseCell = {
  course: string
  /** 上课地点（教室/机房）。 */
  room: string
  /** 周次，如「2-18周」「3-17周(单)」。 */
  weeks: string
  /** 班级（教学班组成）。 */
  classes: string
  /** 任课老师，直接显示在课程名下方。 */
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

/** 一门课在课表里用到的一组颜色：浅色底、深色态底、左侧色条。 */
export type CourseColor = { bg: string; bgDark: string; bar: string }

/**
 * 手工调校的基础配色（前 8 号）。
 *
 * 色相以校徽绿为主调（H≈136°），沿色环分散到青、蓝、紫、橙以保持可区分性；
 * 红色系仅保留一档低饱和，避免被误读为告警。
 * 浅色底都控制在 L≈93~96%，保证深色文字可读；深色态用同色相低透明度叠加。
 */
export const COURSE_PALETTE: readonly CourseColor[] = [
  { bg: '#e2f5e6', bgDark: 'rgba(21,169,60,.24)', bar: '#15a93c' },
  { bg: '#e4f1f6', bgDark: 'rgba(30,134,163,.24)', bar: '#1e86a3' },
  { bg: '#fdf3e2', bgDark: 'rgba(186,124,26,.24)', bar: '#ba7c1a' },
  { bg: '#ece9fb', bgDark: 'rgba(110,86,196,.24)', bar: '#6e56c4' },
  { bg: '#e3f4ef', bgDark: 'rgba(28,140,116,.24)', bar: '#1c8c74' },
  { bg: '#fbe9ee', bgDark: 'rgba(176,84,110,.24)', bar: '#b0546e' },
  { bg: '#eef3e2', bgDark: 'rgba(110,140,58,.24)', bar: '#6e8c3a' },
  { bg: '#efece4', bgDark: 'rgba(132,112,82,.24)', bar: '#847052' },
]

/** 黄金角：在色环上按这个角度递进，能以最少的重复铺开任意多档色相。 */
const GOLDEN_ANGLE = 137.508

function hslToHex(hue: number, saturation: number, lightness: number): string {
  const a = (saturation / 100) * Math.min(lightness / 100, 1 - lightness / 100)
  const channel = (n: number): string => {
    const k = (n + hue / 30) % 12
    const value = lightness / 100 - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))
    return Math.round(255 * value).toString(16).padStart(2, '0')
  }
  return `#${channel(0)}${channel(8)}${channel(4)}`
}

/**
 * 第 index 号课程色（从 0 起）。
 *
 * 前 8 号直接用手工调校的 `COURSE_PALETTE`；再往后按黄金角在色环上取新色相，
 * 用与基础色同一套饱和度和明度，因此底色深浅、文字对比度都保持一致。
 *
 * 之所以要能「无限」给色：调色板只有 8 档时，一门课的老师课表若有 10 门课，
 * 按散列取模必然有两门撞成同色 —— 这不是偶发，是鸽笼原理。
 * 保证「不同课程名不同色」的前提，是色号空间不能封顶。
 */
export function courseColorAt(index: number): CourseColor {
  if (index >= 0 && index < COURSE_PALETTE.length) return COURSE_PALETTE[index]!
  const hue = ((index - COURSE_PALETTE.length + 1) * GOLDEN_ANGLE) % 360
  return {
    bg: hslToHex(hue, 44, 94),
    bgDark: `hsla(${hue.toFixed(1)},55%,50%,.24)`,
    bar: hslToHex(hue, 52, 40),
  }
}

/**
 * 课程名 → 首选的色号下标（0 ~ 7）。
 *
 * 用稳定散列而不是出现顺序：数据源增删课程时，已有课程的颜色不会整体漂移。
 * 但它只是「首选」—— 真正的落位由 `assignCourseColors` 去撞后决定。
 */
export function courseColorIndex(course: string): number {
  let hash = 0
  for (let index = 0; index < course.length; index += 1) {
    hash = (hash * 31 + course.charCodeAt(index)) | 0
  }
  return Math.abs(hash) % COURSE_PALETTE.length
}

/**
 * 给一张课表里的全部课程分配互不相同的颜色。
 *
 * 规则：
 * 1. 每门课先按 `courseColorIndex` 取自己的首选色号，所以单独出现时各视图颜色一致；
 * 2. 首选色号已被占，就顺延到下一个空位（线性探测），保证同表内绝不同色；
 * 3. 课程按名字排序后依次落位，同一组课程永远得到同一套分配。
 *
 * 保留散列首选的意义在于：新增一门课时，只有与它首选色号相同的那几门会挪位，
 * 其余课程颜色不变；若改用「排序后按序号取色」，加一门课会让整张表重新洗色。
 *
 * 返回 Map 而不是函数：调用方需要知道「这门课在这张表里」的最终色，
 * 逐格调用散列是拿不到去撞结果的。
 */
export function assignCourseColors(courses: Iterable<string>): Map<string, CourseColor> {
  const unique = [...new Set(courses)].sort()
  const taken = new Set<number>()
  const assigned = new Map<string, CourseColor>()
  for (const course of unique) {
    let index = courseColorIndex(course)
    while (taken.has(index)) index += 1
    taken.add(index)
    assigned.set(course, courseColorAt(index))
  }
  return assigned
}

/** 收集一张课表里出现过的所有课程名。 */
export function collectCourseNames(timetable: Timetable): string[] {
  const names: string[] = []
  for (const day of TIMETABLE_DAYS) {
    for (const slot of TIMETABLE_SLOTS) {
      const cell = timetable[day]?.[slot]
      if (cell !== undefined) names.push(cell.course)
    }
  }
  return names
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
