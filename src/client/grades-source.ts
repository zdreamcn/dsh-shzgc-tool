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
function filterParams(filter: GradeFilter): Record<string, string> {
  return {
    termFrom: filter.termFrom,
    termTo: filter.termTo,
    campus: filter.campus,
    college: filter.college,
    grade: filter.grade,
    major: filter.major,
    className: filter.className,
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
  signal?: AbortSignal
}): Promise<GradePage> {
  const response = await fetch(
    `${CODEX_UI_API_ENDPOINTS.grades}${queryString({
      mode: 'page',
      pageNum: input.pageNum,
      ...(input.pageSize === undefined ? {} : { pageSize: input.pageSize }),
      ...filterParams(input.filter),
    })}`,
    { cache: 'no-store', signal: input.signal },
  )
  if (response.status === 404) throw new Error('成绩服务未启用：插件后端未加载，请重启 DSH 后重试。')
  if (response.status === 428) throw new Error('尚未配置本校教务账号密码。')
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
  signal?: AbortSignal
}): Promise<{ rows: GradeRow[]; total: number; truncated: boolean }> {
  const response = await fetch(
    `${CODEX_UI_API_ENDPOINTS.grades}${queryString({ mode: 'all', ...filterParams(input.filter) })}`,
    { cache: 'no-store', signal: input.signal },
  )
  if (response.status === 404) throw new Error('成绩服务未启用：插件后端未加载，请重启 DSH 后重试。')
  if (response.status === 428) throw new Error('尚未配置本校教务账号密码。')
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
export async function fetchGradeMeta(signal?: AbortSignal): Promise<GradeMeta> {
  const response = await fetch(
    `${CODEX_UI_API_ENDPOINTS.grades}${queryString({ mode: 'meta' })}`,
    { cache: 'no-store', signal },
  )
  if (response.status === 404) throw new Error('成绩服务未启用：插件后端未加载，请重启 DSH 后重试。')
  if (response.status === 428) throw new Error('尚未配置本校教务账号密码。')
  if (!response.ok) throw new Error(`筛选项服务返回 ${response.status}。`)
  const data = await response.json() as { ok?: boolean; error?: string; meta?: GradeMeta }
  if (data.ok !== true || data.meta === undefined) throw new Error(data.error ?? '筛选项加载失败。')
  return data.meta
}

/** 取专业/班级级联。 */
export async function fetchGradeCascade(input: {
  college: string
  grade: string
  signal?: AbortSignal
}): Promise<{ majors: GradeOption[]; classes: GradeOption[] }> {
  try {
    const response = await fetch(
      `${CODEX_UI_API_ENDPOINTS.grades}${queryString({
        mode: 'cascade', college: input.college, grade: input.grade,
      })}`,
      { cache: 'no-store', signal: input.signal },
    )
    if (!response.ok) return { majors: [], classes: [] }
    const data = await response.json() as {
      ok?: boolean; majors?: GradeOption[]; classes?: GradeOption[]
    }
    if (data.ok !== true) return { majors: [], classes: [] }
    return { majors: data.majors ?? [], classes: data.classes ?? [] }
  } catch {
    // 级联只是辅助，任何失败都降级为空列表，不冒泡
    return { majors: [], classes: [] }
  }
}
