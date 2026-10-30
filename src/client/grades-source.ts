/**
 * 学生成绩取数（客户端）。
 *
 * 全部走 Host 的 `/grades` 只读接口：
 *   mode=page     查一页
 *   mode=all      拉全量（统计用，有页数上限）
 *   mode=cascade  专业/班级级联
 *   mode=meta     筛选项字典（学年学期、学院、年级、学籍状态…）
 *
 * 数据范围是「当前账号自己带的班」—— 接口本身的限制，不是前端过滤。
 */
import { CODEX_UI_API_ENDPOINTS } from '../business-api.ts'
import { EMPTY_GRADE_FILTER, type GradeFilter, type GradePage, type GradeRow } from '../jw-grades.ts'

export {
  EMPTY_GRADE_FILTER, GRADE_PAGE_SIZE, FAILING_RANGE,
  type GradeFilter, type GradePage, type GradeRow, type ScoreRange,
} from '../jw-grades.ts'

/** 会话过期：界面据此弹登录框。 */
export class GradesSessionExpiredError extends Error {
  constructor(message = '教务会话已过期，请重新登录。') {
    super(message)
    this.name = 'GradesSessionExpiredError'
  }
}

/**
 * 把筛选条件展开成查询串。
 *
 * 布尔值一律显式传 '1' 或 '0'，**绝不能传空串**。
 *
 * 这里踩过一个坑：原来 `failingOnly ? '1' : ''`，取消勾选时传空串，
 * 而 `queryString` 会把空值整个丢掉，于是 Host 根本收不到这个参数，
 * 走了「默认开启」的分支 —— 用户取消了勾选却仍然只看到挂科记录。
 * 布尔就必须传到位：'1' 开、'0' 关，语义不靠「缺省」猜。
 */

/**
 * 角色与具体筛选条件无关，单独抽一个参数。
 *
 * 教师角色（js）的班级接口能看到全校班级（实测 227 个跨 7 学院），
 * 班主任只能看到自己带的 1 个。所以「查任意班级」要用教师角色。
 * 这个选择会存到 localStorage。
 */
export type JwRole = {
  code: string
  name: string
  current: boolean
  /** 这个角色能不能查学生成绩。 */
  canQueryGrades: boolean
  /** 这个角色的班级接口能看到多少班级（决定能否查全校）。 */
  classCount: number
  /** 是不是教师角色（唯一能查全校班级的角色）。 */
  isTeacher: boolean
}

/**
 * 未配置教务账号密码（Host 回 428）时抛这个。
 *
 * 界面据此**直接弹登录框**，而不是在页面上写一行「尚未配置…」让用户自己找路。
 * 已经保存过账号密码的情况由 Host 端自动登录，走不到这里。
 */
export class GradesNeedCredentialsError extends Error {
  constructor(message = '尚未配置本校教务账号密码，请先登录。') {
    super(message)
    this.name = 'GradesNeedCredentialsError'
  }
}

/** 本地存角色选择用的 key。 */
const ROLE_STORAGE_KEY = 'dcu-jw-grades-role'

/** 读本地记住的角色；没存过返回空串。 */
export function readStoredRole(): string {
  try {
    return window.localStorage.getItem(ROLE_STORAGE_KEY) ?? ''
  } catch {
    // 隐私模式 / 禁用 localStorage 时不报错，当作没存过
    return ''
  }
}

/** 记住用户选的角色。 */
export function storeRole(code: string): void {
  try {
    if (code === '') window.localStorage.removeItem(ROLE_STORAGE_KEY)
    else window.localStorage.setItem(ROLE_STORAGE_KEY, code)
  } catch {
    // 存不进去也不影响本次使用
  }
}

/** 取当前账号的角色列表。 */
export async function fetchRoles(signal?: AbortSignal): Promise<JwRole[]> {
  const response = await fetch(
    `${CODEX_UI_API_ENDPOINTS.grades}${queryString({ mode: 'roles' })}`,
    { cache: 'no-store', signal },
  )
  if (response.status === 404) throw new Error('成绩服务未启用：插件后端未加载，请重启 DSH 后重试。')
  if (response.status === 428) throw new GradesNeedCredentialsError()
  if (!response.ok) throw new Error(`角色服务返回 ${response.status}。`)
  const data = await response.json() as { ok?: boolean; error?: string; roles?: JwRole[] }
  if (data.ok !== true) throw new Error(data.error ?? '角色获取失败。')
  return data.roles ?? []
}

function filterParams(filter: GradeFilter): Record<string, string> {
  return {
    termFrom: filter.termFrom,
    termTo: filter.termTo,
    campus: filter.campus,
    college: filter.college,
    grade: filter.grade,
    major: filter.major,
    /*
     * 班级是多选：用逗号拼进一个参数，Host 收到后拆开逐班查询
     * （上游 bh_id 只认单值，所以合并动作在 Host 侧做）。
     */
    className: filter.classNames.join(','),
    statusKind: filter.statusKind,
    atSchool: filter.atSchool,
    studentKind: filter.studentKind,
    studentNo: filter.studentNo,
    name: filter.name,
    course: filter.course,
    teacher: filter.teacher,
    graduationYear: filter.graduationYear,
    graduated: filter.graduated ? '1' : '0',
    failingOnly: filter.failingOnly ? '1' : '0',
  }
}

function queryString(params: Record<string, string | number>): string {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value === '') continue
    search.set(key, String(value))
  }
  const text = search.toString()
  return text === '' ? '' : `?${text}`
}

/** 查一页。 */
export async function fetchGradesPage(input: {
  filter: GradeFilter
  pageNum: number
  pageSize?: number
  /** 用哪个角色查（默认 bzr，教师角色看不到成绩菜单）。 */
  role?: string
  signal?: AbortSignal
}): Promise<GradePage> {
  const response = await fetch(
    `${CODEX_UI_API_ENDPOINTS.grades}${queryString({
      mode: 'page',
      pageNum: input.pageNum,
      ...(input.pageSize === undefined ? {} : { pageSize: input.pageSize }),
      ...(input.role === undefined ? {} : { role: input.role }),
      ...filterParams(input.filter),
    })}`,
    { cache: 'no-store', signal: input.signal },
  )
  if (response.status === 404) throw new Error('成绩服务未启用：插件后端未加载，请重启 DSH 后重试。')
  if (response.status === 428) throw new GradesNeedCredentialsError()
  /*
   * 504 是超时：上游在数据量大的角色下（如院级辅导员要扫全校成绩）
   * 60 秒也出不来。这种情况要说清楚「怎么办」，而不是只丢一个状态码。
   */
  if (response.status === 504) {
    throw new Error('查询超时：当前角色能看到的数据量太大。请先选上「学院」「年级」或「专业」缩小范围再查。')
  }
  if (!response.ok) throw new Error(`成绩查询服务返回 ${response.status}。`)
  const data = await response.json() as {
    ok?: boolean; error?: string; rows?: GradeRow[]; total?: number
    totalPage?: number; pageNum?: number; pageSize?: number
  }
  if (data.ok !== true) throw new Error(data.error ?? '成绩查询失败。')
  return {
    rows: data.rows ?? [],
    total: data.total ?? 0,
    totalPage: data.totalPage ?? 1,
    pageNum: data.pageNum ?? input.pageNum,
    pageSize: data.pageSize ?? 200,
  }
}

/** 拉全量（统计用）。 */
export async function fetchGradesAll(input: {
  filter: GradeFilter
  role?: string
  signal?: AbortSignal
}): Promise<{ rows: GradeRow[]; total: number; truncated: boolean }> {
  const response = await fetch(
    `${CODEX_UI_API_ENDPOINTS.grades}${queryString({
      mode: 'all',
      ...(input.role === undefined ? {} : { role: input.role }),
      ...filterParams(input.filter),
    })}`,
    { cache: 'no-store', signal: input.signal },
  )
  if (response.status === 404) throw new Error('成绩服务未启用：插件后端未加载，请重启 DSH 后重试。')
  if (response.status === 428) throw new GradesNeedCredentialsError()
  if (!response.ok) throw new Error(`成绩查询服务返回 ${response.status}。`)
  const data = await response.json() as {
    ok?: boolean; error?: string; rows?: GradeRow[]; total?: number; truncated?: boolean
  }
  if (data.ok !== true) throw new Error(data.error ?? '成绩查询失败。')
  return { rows: data.rows ?? [], total: data.total ?? 0, truncated: data.truncated === true }
}

/** 一个下拉选项。 */
export type GradeOption = { value: string; label: string }

/** 筛选项字典。 */
export type GradeMeta = {
  terms: GradeOption[]
  campuses: GradeOption[]
  colleges: GradeOption[]
  grades: GradeOption[]
  statusKinds: GradeOption[]
  atSchool: GradeOption[]
  studentKinds: GradeOption[]
  graduationYears: GradeOption[]
}

/** 取筛选项字典。 */
export async function fetchGradeMeta(role?: string, signal?: AbortSignal): Promise<GradeMeta> {
  const response = await fetch(
    `${CODEX_UI_API_ENDPOINTS.grades}${queryString({
      mode: 'meta',
      ...(role === undefined ? {} : { role }),
    })}`,
    { cache: 'no-store', signal },
  )
  if (response.status === 404) throw new Error('成绩服务未启用：插件后端未加载，请重启 DSH 后重试。')
  if (response.status === 428) throw new GradesNeedCredentialsError()
  if (!response.ok) throw new Error(`筛选项服务返回 ${response.status}。`)
  const data = await response.json() as { ok?: boolean; error?: string; meta?: GradeMeta }
  if (data.ok !== true || data.meta === undefined) throw new Error(data.error ?? '筛选项加载失败。')
  return data.meta
}

/** 一块级联选项都没有时的兜底。每次返回新对象，避免被调用方改到共享引用。 */
function emptyCascade(): {
  colleges: GradeOption[]
  grades: GradeOption[]
  majors: GradeOption[]
  classes: GradeOption[]
} {
  return { colleges: [], grades: [], majors: [], classes: [] }
}

/**
 * 取级联选项，逐级往下：校区 → 学院 → 年级 → 专业 → 班级。
 *
 * 上一级没选，后面几级就是空数组（界面据此禁用对应下拉框）。
 */
export async function fetchGradeCascade(input: {
  campus: string
  college: string
  grade: string
  major: string
  role?: string
  /**
   * 是否额外补出毕业班。
   *
   * 补全要从成绩数据里反推，实测 12~16 秒（上游全表扫描），
   * 所以默认关掉；用户勾上「含毕业班」才付这个代价。
   */
  includeGraduated?: boolean
  signal?: AbortSignal
}): Promise<{
  colleges: GradeOption[]
  grades: GradeOption[]
  majors: GradeOption[]
  classes: GradeOption[]
}> {
  try {
    const response = await fetch(
      `${CODEX_UI_API_ENDPOINTS.grades}${queryString({
        mode: 'cascade',
        campus: input.campus,
        college: input.college,
        grade: input.grade,
        major: input.major,
        ...(input.role === undefined ? {} : { role: input.role }),
        ...(input.includeGraduated === true ? { includeGraduated: '1' } : {}),
      })}`,
      { cache: 'no-store', signal: input.signal },
    )
    if (!response.ok) return emptyCascade()
    const data = await response.json() as {
      ok?: boolean
      colleges?: GradeOption[]
      grades?: GradeOption[]
      majors?: GradeOption[]
      classes?: GradeOption[]
    }
    if (data.ok !== true) return emptyCascade()
    return {
      colleges: data.colleges ?? [],
      grades: data.grades ?? [],
      majors: data.majors ?? [],
      classes: data.classes ?? [],
    }
  } catch {
    // 级联只是辅助，任何失败都降级为空列表，不冒泡
    return emptyCascade()
  }
}
