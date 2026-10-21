/**
 * 课表数据模型与当前使用的固定数据。
 *
 * 现阶段按需求只渲染「周一至周五 × 上午 1–4 节 / 下午 5–8 节」，
 * 数据为写死的示例，后续会替换为从教务网站采集的真实课表。
 * 因此把「取数据」收敛成 `currentTimetable()`，将来接入采集结果只需改它的实现。
 */

/** 一天内的节次编号：上午 1–4，下午 5–8。 */
export const TIMETABLE_SLOTS = [1, 2, 3, 4, 5, 6, 7, 8] as const
export type TimetableSlot = (typeof TIMETABLE_SLOTS)[number]

/** 一周的星期编号：1=周一 … 5=周五。当前只展示工作日。 */
export const TIMETABLE_DAYS = [1, 2, 3, 4, 5] as const
export type TimetableDay = (typeof TIMETABLE_DAYS)[number]

/** 上午与下午的分界：第 4 节之后。 */
export const AFTERNOON_FIRST_SLOT: TimetableSlot = 5

/** 节次对应的上课时间，仅用于展示（title 提示）。 */
export const SLOT_TIMES: Readonly<Record<TimetableSlot, string>> = {
  1: '08:00–08:45',
  2: '08:55–09:40',
  3: '10:00–10:45',
  4: '10:55–11:40',
  5: '14:00–14:45',
  6: '14:55–15:40',
  7: '16:00–16:45',
  8: '16:55–17:40',
}

/** 一格课：课程名称、授课人、地点、班级。 */
export type CourseCell = {
  course: string
  /** 授课人（教师姓名）。 */
  teacher?: string
  /** 上课地点（教室/实训室）。 */
  room?: string
  /** 上课班级，一个教学班可能含多个班级。 */
  classes?: readonly string[]
}

/** 课表：按「星期 → 节次」索引；没有课的位置不存在于表中。 */
export type Timetable = Readonly<Record<TimetableDay, Partial<Record<TimetableSlot, CourseCell>>>>

/** 是否午休前（上午段）。 */
export function isMorning(slot: TimetableSlot): boolean {
  return slot < AFTERNOON_FIRST_SLOT
}

/**
 * 课程配色板：同一门课始终用同一色号，跨周次、跨格一致，便于肉眼追踪。
 * 色相刻意分散，并避开红（易被误读为告警）。
 */
export const COURSE_PALETTE: readonly { bg: string; bgDark: string; bar: string }[] = [
  { bg: '#e3f0ff', bgDark: 'rgba(64,132,222,.26)', bar: '#4084de' },
  { bg: '#e6f6ec', bgDark: 'rgba(45,155,92,.26)', bar: '#2d9b5c' },
  { bg: '#fff3e0', bgDark: 'rgba(201,128,26,.26)', bar: '#c9801a' },
  { bg: '#efe8ff', bgDark: 'rgba(126,92,214,.26)', bar: '#7e5cd6' },
  { bg: '#e2f4f7', bgDark: 'rgba(30,143,163,.26)', bar: '#1e8fa3' },
  { bg: '#fdeaf2', bgDark: 'rgba(196,84,134,.26)', bar: '#c45486' },
  { bg: '#eef2e3', bgDark: 'rgba(120,148,62,.26)', bar: '#78943e' },
  { bg: '#f0ece3', bgDark: 'rgba(150,120,86,.26)', bar: '#967856' },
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

const FIXTURE: Timetable = {
  1: {
    1: { course: '高等数学', teacher: '张建国', room: '教学楼 A301', classes: ['25机电1班'] },
    2: { course: '高等数学', teacher: '张建国', room: '教学楼 A301', classes: ['25机电1班'] },
    3: { course: '大学英语', teacher: '李敏', room: '教学楼 B205', classes: ['25机电1班', '25机电2班'] },
    4: { course: '大学英语', teacher: '李敏', room: '教学楼 B205', classes: ['25机电1班', '25机电2班'] },
    5: { course: '程序设计基础', teacher: '王海涛', room: '实训楼 C102', classes: ['25机电1班'] },
    6: { course: '程序设计基础', teacher: '王海涛', room: '实训楼 C102', classes: ['25机电1班'] },
  },
  2: {
    1: { course: '电工电子技术', teacher: '刘洋', room: '实训楼 C201', classes: ['25机电1班'] },
    2: { course: '电工电子技术', teacher: '刘洋', room: '实训楼 C201', classes: ['25机电1班'] },
    3: { course: '体育', teacher: '赵磊', room: '操场', classes: ['25机电1班', '25机电2班'] },
    4: { course: '体育', teacher: '赵磊', room: '操场', classes: ['25机电1班', '25机电2班'] },
    7: { course: '班会', teacher: '陈静', room: '教学楼 A108', classes: ['25机电1班'] },
    8: { course: '班会', teacher: '陈静', room: '教学楼 A108', classes: ['25机电1班'] },
  },
  3: {
    1: { course: '计算机应用基础', teacher: '孙丽', room: '机房 D301', classes: ['25机电1班'] },
    2: { course: '计算机应用基础', teacher: '孙丽', room: '机房 D301', classes: ['25机电1班'] },
    3: { course: '思想政治', teacher: '周文', room: '教学楼 A210', classes: ['25机电1班'] },
    4: { course: '思想政治', teacher: '周文', room: '教学楼 A210', classes: ['25机电1班'] },
    5: { course: '机械制图', teacher: '吴强', room: '实训楼 C110', classes: ['25机电1班', '25机电2班'] },
    6: { course: '机械制图', teacher: '吴强', room: '实训楼 C110', classes: ['25机电1班', '25机电2班'] },
  },
  4: {
    1: { course: '语文', teacher: '郑晓', room: '教学楼 B108', classes: ['25机电1班'] },
    2: { course: '语文', teacher: '郑晓', room: '教学楼 B108', classes: ['25机电1班'] },
    5: { course: '专业技能实训', teacher: '王海涛', room: '实训楼 C102', classes: ['25机电1班'] },
    6: { course: '专业技能实训', teacher: '王海涛', room: '实训楼 C102', classes: ['25机电1班'] },
    7: { course: '专业技能实训', teacher: '王海涛', room: '实训楼 C102', classes: ['25机电1班'] },
    8: { course: '专业技能实训', teacher: '王海涛', room: '实训楼 C102', classes: ['25机电1班'] },
  },
  5: {
    3: { course: '职业素养', teacher: '陈静', room: '教学楼 A108', classes: ['25机电1班'] },
    4: { course: '职业素养', teacher: '陈静', room: '教学楼 A108', classes: ['25机电1班'] },
    5: { course: '社团活动', teacher: '赵磊', room: '学生活动中心', classes: ['25机电1班', '25机电2班'] },
    6: { course: '社团活动', teacher: '赵磊', room: '学生活动中心', classes: ['25机电1班', '25机电2班'] },
  },
}

/**
 * 当前课表。
 *
 * 现阶段返回固定示例数据；将来接入教务采集后改成异步读取即可，
 * 视图层只依赖返回的 `Timetable` 结构。
 */
export function currentTimetable(): Timetable {
  return FIXTURE
}

/** 单元格的稳定键，用于 React key 与测试定位。 */
export function cellKey(day: TimetableDay, slot: TimetableSlot): string {
  return `d${day}-s${slot}`
}

/** 星期中文名。 */
export function dayLabel(day: TimetableDay): string {
  return ['周一', '周二', '周三', '周四', '周五'][day - 1] ?? `周${day}`
}

/** 统计不同课程数，用于窗口副标题。 */
export function countCourses(timetable: Timetable): number {
  const names = new Set<string>()
  for (const day of TIMETABLE_DAYS) {
    for (const slot of TIMETABLE_SLOTS) {
      const cell = timetable[day][slot]
      if (cell !== undefined) names.add(cell.course)
    }
  }
  return names.size
}

/** 一格里要展示的元信息行：授课人 · 地点 · 班级。 */
export function cellMeta(cell: CourseCell): string {
  return [cell.teacher, cell.room, cell.classes?.join('、')].filter(value => value !== undefined && value !== '').join(' · ')
}
