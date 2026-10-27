/**
 * 学生成绩取数（客户端）。
 *
 * 全部走 Host 的 `/grades` 只读接口：
 *   mode=page  查一页
 *   mode=all   拉全量（统计用，有页数上限）
 *
 * 数据范围是「当前账号自己带的班」—— 接口本身的限制，不是前端过滤。
 */
import { CODEX_UI_API_ENDPOINTS } from '../business-api.ts'
import { EMPTY_GRADE_FILTER, type GradeFilter, type GradePage, type GradeRow } from '../jw-grades.ts'

export { EMPTY_GRADE_FILTER, type GradeFilter, type GradePage, type GradeRow }

/** 会话过期：界面据此弹登录框。 */
export class GradesSessionExpiredError extends Error {
  constructor(message = '教务会话已过期，请重新登录。') {
    super(message)
    this.name = 'GradesSessionExpiredError'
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
  signal?: AbortSignal
}): Promise<GradePage> {
  const response = await fetch(
    `${CODEX_UI_API_ENDPOINTS.grades}${queryString({ mode: 'page', pageNum: input.pageNum, ...input.filter })}`,
    { cache: 'no-store', signal: input.signal },
  )
  if (response.status === 404) throw new Error('成绩服务未启用：插件后端未加载，请重启 DSH 后重试。')
  if (response.status === 428) throw new Error('尚未配置本校教务账号密码。')
  if (!response.ok) throw new Error(`成绩查询服务返回 ${response.status}。`)
  const data = await response.json() as { ok?: boolean; error?: string; rows?: GradeRow[]; total?: number; totalPage?: number; pageNum?: number; pageSize?: number }
  if (data.ok !== true) throw new Error(data.error ?? '成绩查询失败。')
  return {
    rows: data.rows ?? [],
    total: data.total ?? 0,
    totalPage: data.totalPage ?? 1,
    pageNum: data.pageNum ?? input.pageNum,
    pageSize: data.pageSize ?? 100,
  }
}

/** 拉全量（统计用）。 */
export async function fetchGradesAll(input: {
  filter: GradeFilter
  signal?: AbortSignal
}): Promise<{ rows: GradeRow[]; total: number; truncated: boolean }> {
  const response = await fetch(
    `${CODEX_UI_API_ENDPOINTS.grades}${queryString({ mode: 'all', ...input.filter })}`,
    { cache: 'no-store', signal: input.signal },
  )
  if (response.status === 404) throw new Error('成绩服务未启用：插件后端未加载，请重启 DSH 后重试。')
  if (response.status === 428) throw new Error('尚未配置本校教务账号密码。')
  if (!response.ok) throw new Error(`成绩查询服务返回 ${response.status}。`)
  const data = await response.json() as { ok?: boolean; error?: string; rows?: GradeRow[]; total?: number; truncated?: boolean }
  if (data.ok !== true) throw new Error(data.error ?? '成绩查询失败。')
  return { rows: data.rows ?? [], total: data.total ?? 0, truncated: data.truncated === true }
}
