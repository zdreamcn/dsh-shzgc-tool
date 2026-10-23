/**
 * 「教学设计」表单的纯逻辑：草稿结构、本机持久化、校验与提示词拼装。
 *
 * 只放可单测的纯函数，不碰 React 与 DOM；界面在 LessonDesignView.tsx。
 * 字段顺序严格对齐产品给出的「问题一…问题十五」，界面编号、校验提示
 * 和发给新会话的提示词都复用这一份顺序，避免三处各写一遍后错位。
 */
import type { CodexUiKey } from './locales.ts'
import { TEACHING_PLAN_SKILL } from '../skill-constants.ts'

/** 字段稳定 id：同时用作表单控件 id、滚动定位锚点和校验结果的 key。 */
export const LESSON_DESIGN_FIELDS = [
  'courseName',
  'teacherName',
  'classes',
  'majors',
  'writeDate',
  'totalWeeks',
  'sessionsPerWeek',
  'hoursPerSession',
  'location',
  'prerequisite',
  'studentLevel',
  'studentProfile',
  'chapters',
  'academicYear',
  'semester',
] as const

export type LessonDesignFieldId = typeof LESSON_DESIGN_FIELDS[number]

/** 撰写时间：默认当天，也可指定年月日。 */
export type WriteDateMode = 'today' | 'custom'
/** 教学周数：三档常用值 + 自行输入。 */
export type TotalWeeksChoice = '18' | '16' | '12' | 'custom'
/** 一周几次课：两档常用值 + 自行输入。 */
export type SessionsPerWeekChoice = '2' | '1' | 'custom'
/** 一次课学时：三档常用值 + 自行输入。 */
export type HoursPerSessionChoice = '4' | '2' | '6' | 'custom'
/** 学生培养层次：专科 / 3+2 联合培养 / 职业本科。 */
export type StudentLevel = 'college' | 'joint' | 'vocational'
/** 学期：一 / 二。 */
export type TermChoice = '1' | '2'

/** 一份表单草稿。全部字段都是字符串，便于直接落到 localStorage。 */
export type LessonDesignDraft = {
  courseName: string
  teacherName: string
  classes: string
  majors: string
  location: string
  academicYear: string
  term: TermChoice
  writeDateMode: WriteDateMode
  /** YYYY-MM-DD；仅 writeDateMode 为 custom 时生效。 */
  writeDate: string
  totalWeeksChoice: TotalWeeksChoice
  totalWeeksCustom: string
  sessionsPerWeekChoice: SessionsPerWeekChoice
  sessionsPerWeekCustom: string
  hoursPerSessionChoice: HoursPerSessionChoice
  hoursPerSessionCustom: string
  prerequisite: string
  studentLevel: StudentLevel
  studentProfile: string
  chapters: string
}

/** 本机草稿存储键：换版本时改后缀，旧数据自然失效。 */
export const LESSON_DESIGN_STORAGE_KEY = 'dsh-codex-ui.lesson-design.v1'

/** 单字段最大长度：够写学情描述与章节清单，又不至于把整页撑爆。 */
const MAX_TEXT = 2000

export function emptyLessonDesign(): LessonDesignDraft {
  return {
    courseName: '',
    teacherName: '',
    classes: '',
    majors: '',
    location: '',
    academicYear: '',
    term: '1',
    writeDateMode: 'today',
    writeDate: '',
    totalWeeksChoice: '18',
    totalWeeksCustom: '',
    sessionsPerWeekChoice: '2',
    sessionsPerWeekCustom: '',
    hoursPerSessionChoice: '4',
    hoursPerSessionCustom: '',
    prerequisite: '',
    studentLevel: 'college',
    studentProfile: '',
    chapters: '',
  }
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.slice(0, MAX_TEXT) : ''
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? value as T : fallback
}

/**
 * 解析本机草稿。任何损坏都退回默认值，绝不抛错：
 * 表单是入口页面，宁可丢一次填写，也不能让工作台白屏。
 */
export function parseLessonDesign(raw: string | null): LessonDesignDraft {
  const base = emptyLessonDesign()
  if (raw === null || raw.trim() === '') return base
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return base
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return base
  const source = parsed as Record<string, unknown>
  return {
    courseName: text(source.courseName),
    teacherName: text(source.teacherName),
    classes: text(source.classes),
    majors: text(source.majors),
    location: text(source.location),
    academicYear: text(source.academicYear),
    term: oneOf(source.term, ['1', '2'] as const, base.term),
    writeDateMode: oneOf(source.writeDateMode, ['today', 'custom'] as const, base.writeDateMode),
    writeDate: text(source.writeDate),
    totalWeeksChoice: oneOf(source.totalWeeksChoice, ['18', '16', '12', 'custom'] as const, base.totalWeeksChoice),
    totalWeeksCustom: text(source.totalWeeksCustom),
    sessionsPerWeekChoice: oneOf(source.sessionsPerWeekChoice, ['2', '1', 'custom'] as const, base.sessionsPerWeekChoice),
    sessionsPerWeekCustom: text(source.sessionsPerWeekCustom),
    hoursPerSessionChoice: oneOf(source.hoursPerSessionChoice, ['4', '2', '6', 'custom'] as const, base.hoursPerSessionChoice),
    hoursPerSessionCustom: text(source.hoursPerSessionCustom),
    prerequisite: text(source.prerequisite),
    studentLevel: oneOf(source.studentLevel, ['college', 'joint', 'vocational'] as const, base.studentLevel),
    studentProfile: text(source.studentProfile),
    chapters: text(source.chapters),
  }
}

export function serializeLessonDesign(draft: LessonDesignDraft): string {
  return JSON.stringify(draft)
}

/** 本地日期转 YYYY-MM-DD：用本地字段拼装，避免 toISOString 的时区偏移。 */
export function todayIso(now: Date = new Date()): string {
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${now.getFullYear()}-${month}-${day}`
}

/** 校验并规范化日期；同时接受 2026-9-1 与 2026/09/01 这类手写形式。 */
export function normalizeIsoDate(value: string): string | undefined {
  const match = /^\s*(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})\s*$/.exec(value)
  if (match === null) return undefined
  const [, year, month, day] = match
  const monthIndex = Number(month) - 1
  const dayOfMonth = Number(day)
  const date = new Date(Number(year), monthIndex, dayOfMonth)
  // 回读字段：2 月 30 日这类越界会被 Date 进位成别的日子，必须识别出来。
  if (date.getFullYear() !== Number(year) || date.getMonth() !== monthIndex || date.getDate() !== dayOfMonth) return undefined
  return `${year}-${String(monthIndex + 1).padStart(2, '0')}-${String(dayOfMonth).padStart(2, '0')}`
}

/** YYYY-MM-DD → 2026年09月01日；非法值原样返回，由调用方决定怎么提示。 */
export function formatChineseDate(iso: string): string {
  const normalized = normalizeIsoDate(iso)
  if (normalized === undefined) return iso
  const [year, month, day] = normalized.split('-')
  return `${year}年${month}月${day}日`
}

/** 学年信息只接受 2026-2027 这种格式，前后两年必须连续。 */
export function normalizeAcademicYear(value: string): string | undefined {
  const match = /^\s*(\d{4})\s*[-—–~至]\s*(\d{4})\s*$/.exec(value)
  if (match === null) return undefined
  const start = Number(match[1])
  const end = Number(match[2])
  if (end !== start + 1) return undefined
  return `${start}-${end}`
}

/** 正整数解析：拒绝空串、0、负数、小数和全角数字以外的杂字符。 */
export function parsePositiveInt(value: string, max = 60): number | undefined {
  const trimmed = value.trim()
  if (!/^\d{1,3}$/.test(trimmed)) return undefined
  const parsed = Number(trimmed)
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > max) return undefined
  return parsed
}

/** 教学周数：选档位直接取值，选「自行输入」时才校验输入框。 */
export function resolveTotalWeeks(draft: LessonDesignDraft): number | undefined {
  if (draft.totalWeeksChoice !== 'custom') return Number(draft.totalWeeksChoice)
  return parsePositiveInt(draft.totalWeeksCustom, 30)
}

/** 一周几次课：一天两轮已属密集，上限按 10 次兜底。 */
export function resolveSessionsPerWeek(draft: LessonDesignDraft): number | undefined {
  if (draft.sessionsPerWeekChoice !== 'custom') return Number(draft.sessionsPerWeekChoice)
  return parsePositiveInt(draft.sessionsPerWeekCustom, 10)
}

/** 一次课学时：单次超过 12 学时没有实际排课意义，作为输入上限。 */
export function resolveHoursPerSession(draft: LessonDesignDraft): number | undefined {
  if (draft.hoursPerSessionChoice !== 'custom') return Number(draft.hoursPerSessionChoice)
  return parsePositiveInt(draft.hoursPerSessionCustom, 12)
}

/** 撰写时间的最终日期：当天模式取 now，指定模式取用户输入。 */
export function resolveWriteDate(draft: LessonDesignDraft, now: Date = new Date()): string | undefined {
  if (draft.writeDateMode === 'today') return todayIso(now)
  return normalizeIsoDate(draft.writeDate)
}

/** 培养层次 → 词典键。提示词里写的是界面语言的正式口径，不在代码里写死中文。 */
export const STUDENT_LEVEL_KEYS: Readonly<Record<StudentLevel, CodexUiKey>> = {
  college: 'lessonDesign.choice.college',
  joint: 'lessonDesign.choice.joint',
  vocational: 'lessonDesign.choice.vocational',
}

/** 一条校验问题：field 用于定位输入框，messageKey 交给界面翻译。 */
export type LessonDesignIssue = { field: LessonDesignFieldId; messageKey: CodexUiKey }

/**
 * 校验草稿。
 *
 * 只有真正影响生成结果的字段才拦人：课程、教师、班级、专业、学年是硬性信息；
 * 自定义档位的数字必须合法。授课地点按要求允许留空，
 * 前驱课程、学生情况、章节属于补充描述，空着也能生成，不阻断提交。
 */
export function validateLessonDesign(draft: LessonDesignDraft, now: Date = new Date()): LessonDesignIssue[] {
  const issues: LessonDesignIssue[] = []
  const push = (field: LessonDesignFieldId, messageKey: CodexUiKey): void => { issues.push({ field, messageKey }) }
  if (draft.courseName.trim() === '') push('courseName', 'lessonDesign.errorRequired')
  if (draft.teacherName.trim() === '') push('teacherName', 'lessonDesign.errorRequired')
  if (draft.classes.trim() === '') push('classes', 'lessonDesign.errorRequired')
  if (draft.majors.trim() === '') push('majors', 'lessonDesign.errorRequired')
  if (resolveWriteDate(draft, now) === undefined) push('writeDate', 'lessonDesign.errorDate')
  if (resolveTotalWeeks(draft) === undefined) push('totalWeeks', 'lessonDesign.errorNumber')
  if (resolveSessionsPerWeek(draft) === undefined) push('sessionsPerWeek', 'lessonDesign.errorNumber')
  if (resolveHoursPerSession(draft) === undefined) push('hoursPerSession', 'lessonDesign.errorNumber')
  if (draft.academicYear.trim() !== '' && normalizeAcademicYear(draft.academicYear) === undefined) {
    push('academicYear', 'lessonDesign.errorYear')
  } else if (draft.academicYear.trim() === '') {
    push('academicYear', 'lessonDesign.errorRequired')
  }
  return issues
}

/** 拼装提示词时用的翻译函数：只取本插件词典里的键。 */
export type LessonDesignTranslator = (key: CodexUiKey) => string

/**
 * 把草稿拼成发给新会话的提示词。
 *
 * 只写用户确实填了的内容：留空的可选项整行省略，
 * 让模型看到的是「没提」，而不是一串「未填写」占位。
 *
 * 首尾两行都点名内置教案技能：这是「教学设计」菜单的生成动作，
 * 结果必须是本校模板的 .docx，不能让模型自己排版。
 */
export function buildLessonDesignPrompt(
  draft: LessonDesignDraft,
  t: LessonDesignTranslator,
  now: Date = new Date(),
): string {
  const lines: string[] = [
    t('lessonDesign.prompt.intro').replace('{skill}', TEACHING_PLAN_SKILL),
  ]
  const add = (labelKey: CodexUiKey, value: string): void => {
    if (value.trim() === '') return
    lines.push(t('lessonDesign.prompt.line').replace('{label}', t(labelKey)).replace('{value}', value.trim()))
  }
  add('lessonDesign.f.courseName', draft.courseName)
  add('lessonDesign.f.teacherName', draft.teacherName)
  add('lessonDesign.f.classes', draft.classes)
  add('lessonDesign.f.majors', draft.majors)
  add('lessonDesign.f.location', draft.location)
  add('lessonDesign.f.academicYear', normalizeAcademicYear(draft.academicYear) ?? draft.academicYear)
  add('lessonDesign.f.semester', t(draft.term === '2' ? 'lessonDesign.choice.term2' : 'lessonDesign.choice.term1'))
  const writeDate = resolveWriteDate(draft, now)
  add('lessonDesign.f.writeDate', writeDate === undefined ? '' : formatChineseDate(writeDate))
  const weeks = resolveTotalWeeks(draft)
  add('lessonDesign.f.totalWeeks', weeks === undefined ? '' : t('lessonDesign.prompt.weeks').replace('{count}', String(weeks)))
  const sessions = resolveSessionsPerWeek(draft)
  add('lessonDesign.f.sessionsPerWeek', sessions === undefined ? '' : t('lessonDesign.prompt.times').replace('{count}', String(sessions)))
  const hours = resolveHoursPerSession(draft)
  add('lessonDesign.f.hoursPerSession', hours === undefined ? '' : t('lessonDesign.prompt.hours').replace('{count}', String(hours)))
  add('lessonDesign.f.prerequisite', draft.prerequisite)
  add('lessonDesign.f.studentLevel', t(STUDENT_LEVEL_KEYS[draft.studentLevel]))
  add('lessonDesign.f.studentProfile', draft.studentProfile)
  add('lessonDesign.f.chapters', draft.chapters)
  lines.push('')
  lines.push(t('lessonDesign.prompt.outro').replace('{skill}', TEACHING_PLAN_SKILL))
  return lines.join('\n')
}
