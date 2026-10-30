/**
 * 学生资料 —— 客户端数据源。
 *
 * 两个选项卡各一套：
 *   「易班采集数据」→ 学校易班学工系统（只读，需要先登录易班）
 *   「本地自建数据」→ 本机 Profile 上的 JSON（可增删改、批量导入）
 */
import { CODEX_UI_API_BASE, CODEX_UI_API_ENDPOINTS } from '../business-api.ts'

/** 级联选项。 */
export type StudentOption = { value: string; label: string }

/** 学生名单里的一个人（只有 id 和姓名，详情要再查）。 */
export type StudentBrief = { id: string; name: string }

/**
 * 列表行：名单里的每个人再补一次主档后的结果。
 *
 * 需求：查询结果列表要直接显示照片、班级、学号、姓名、性别、民族、
 * 政治面貌、身份证号、专业、本人联系电话。
 *
 * 上游名单接口只回 id + 姓名，其它字段都在详情接口里，且**没有批量接口**，
 * 所以一个班要逐人拉一遍（40 多人约 20 秒），由 Host 端做受限并发。
 */
export type StudentListRow = StudentBrief & {
  /** 照片完整 URL；空串表示没有。 */
  photoUrl: string
  className: string
  studentNo: string
  gender: string
  nation: string
  politicalStatus: string
  idCard: string
  major: string
  phone: string
  /**
   * 已经整理好的详情分组。
   *
   * 列表补主档时顺手生成好了，点「详情」直接带上，
   * Host 端就**不再请求主档**，只补家庭情况那一个接口。
   */
  groups: StudentFieldGroup[]
  /**
   * 家庭情况分组与成员。列表补主档时已一并拉好，
   * 点「详情」直接复用，**不再发任何请求**。
   */
  family: StudentFieldGroup[]
  familyMembers: { label: string; value: string }[]
}

/** 详情里的一组字段。 */
export type StudentFieldGroup = {
  title: string
  fields: { label: string; value: string }[]
}

/** 一名学生的完整资料。 */
export type StudentDetail = {
  id: string
  name: string
  groups: StudentFieldGroup[]
  familyMembers: { label: string; value: string }[]
  /** 照片的完整 URL；空串表示学校里没存这个人的照片。 */
  photoUrl: string
}

/** 本地学生允许的字段（与 Host 端 LOCAL_STUDENT_FIELDS 对应）。 */
export type LocalStudent = {
  id: string
  name: string
  studentNo?: string
  gender?: string
  idCard?: string
  className?: string
  major?: string
  phone?: string
  parentPhone?: string
  address?: string
  note?: string
}

/** 本地学生字段定义（界面列表头用，由 Host 下发，避免两边写死不同步）。 */
export type LocalStudentField = {
  key: keyof Omit<LocalStudent, 'id'>
  label: string
  required: boolean
}

/** 易班会话过期时抛这个，界面据此提示去登录。 */
export class YibanStudentNeedLoginError extends Error {
  constructor(message = '易班未登录或会话已过期，请先到「请假审批」里登录易班。') {
    super(message)
    this.name = 'YibanStudentNeedLoginError'
  }
}

function queryString(params: Record<string, string | undefined>): string {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === '') continue
    search.set(key, value)
  }
  const text = search.toString()
  return text === '' ? '' : `?${text}`
}

/** 统一处理学生的 JSON 响应；428 转成「需要登录易班」。 */
async function readJson<T>(response: Response): Promise<T> {
  if (response.status === 428) throw new YibanStudentNeedLoginError()
  if (response.status === 404) {
    throw new Error('学生资料服务未启用：插件后端未加载，请重启 DSH 后重试。')
  }
  if (!response.ok) throw new Error(`学生资料服务返回 ${response.status}。`)
  const data = await response.json() as { ok?: boolean; error?: string } & Record<string, unknown>
  if (data.ok !== true) throw new Error(data.error ?? '学生资料操作失败。')
  return data as T
}

// ---------------------------------------------------------------- 易班采集

/** 学院列表。 */
export async function fetchStudentColleges(signal?: AbortSignal): Promise<StudentOption[]> {
  const response = await fetch(
    `${CODEX_UI_API_ENDPOINTS.studentYiban}${queryString({ mode: 'colleges' })}`,
    { cache: 'no-store', signal },
  )
  const data = await readJson<{ options?: StudentOption[] }>(response)
  return data.options ?? []
}

/** 某学院下的专业。 */
export async function fetchStudentMajors(college: string, signal?: AbortSignal): Promise<StudentOption[]> {
  if (college === '') return []
  const response = await fetch(
    `${CODEX_UI_API_ENDPOINTS.studentYiban}${queryString({ mode: 'majors', college })}`,
    { cache: 'no-store', signal },
  )
  const data = await readJson<{ options?: StudentOption[] }>(response)
  return data.options ?? []
}

/** 某专业下的班级。 */
export async function fetchStudentClasses(major: string, signal?: AbortSignal): Promise<StudentOption[]> {
  if (major === '') return []
  const response = await fetch(
    `${CODEX_UI_API_ENDPOINTS.studentYiban}${queryString({ mode: 'classes', major })}`,
    { cache: 'no-store', signal },
  )
  const data = await readJson<{ options?: StudentOption[] }>(response)
  return data.options ?? []
}

/**
 * 学生名单。
 *
 * 两种用法：
 *   - 只传学院/专业/班级 → 列出该班全部学生
 *   - 再传学号/姓名/身份证之一 → 按这些精确条件筛选（可跨班级）
 */
export async function fetchStudentList(input: {
  college: string
  major: string
  className: string
  studentNo?: string
  name?: string
  idCard?: string
  signal?: AbortSignal
}): Promise<StudentBrief[]> {
  const response = await fetch(
    `${CODEX_UI_API_ENDPOINTS.studentYiban}${queryString({
      mode: 'students',
      college: input.college,
      major: input.major,
      className: input.className,
      studentNo: input.studentNo,
      name: input.name,
      idCard: input.idCard,
    })}`,
    { cache: 'no-store', signal: input.signal },
  )
  const data = await readJson<{ students?: StudentBrief[] }>(response)
  return data.students ?? []
}

/**
 * 取**单个**学生的主档字段（列表逐条补用）。
 *
 * 上游没有批量接口，而且是串行处理：实测并发从 6 提到 24，
 * 一个班 46 人的总耗时都是 22 秒，几乎不变。
 * 所以界面按人逐条请求、每回来一条就先填一行，
 * 用户能看着表格长出来，而不是对着空白等 20 多秒。
 */
export async function fetchStudentRow(id: string, signal?: AbortSignal): Promise<StudentListRow> {
  const response = await fetch(
    `${CODEX_UI_API_ENDPOINTS.studentYiban}${queryString({ mode: 'row', id })}`,
    { cache: 'no-store', signal },
  )
  const data = await readJson<{ row?: StudentListRow }>(response)
  if (data.row === undefined) throw new Error('学生主档为空。')
  return data.row
}

/**
 * 一次拿全（保留给需要整体结果的场合；界面走逐条的 {@link fetchStudentRow}）。
 */
export async function fetchStudentListRows(input: {
  college: string
  major: string
  className: string
  studentNo?: string
  name?: string
  idCard?: string
  signal?: AbortSignal
}): Promise<StudentListRow[]> {
  const response = await fetch(
    `${CODEX_UI_API_ENDPOINTS.studentYiban}${queryString({
      mode: 'rows',
      college: input.college,
      major: input.major,
      className: input.className,
      studentNo: input.studentNo,
      name: input.name,
      idCard: input.idCard,
    })}`,
    { cache: 'no-store', signal: input.signal },
  )
  const data = await readJson<{ rows?: StudentListRow[] }>(response)
  return data.rows ?? []
}

/**
 * 单个学生的完整资料。
 *
 * `known`：列表已经补过主档时把**分组和照片**一起带上。
 *
 *   - 带 groups → Host 端不再请求主档（省一次 550~1200ms 往返）
 *   - 带 photoUrl → 复用分支才有照片。**这个必须带**：不请求主档时
 *     上游的 `xjimg` 拿不到，照片就会空着（之前就是这样丢的）
 *
 * 剩下要请求的只有「家庭情况」那一个接口。
 */
export async function fetchStudentDetail(
  id: string,
  known?: { groups?: readonly StudentFieldGroup[]; photoUrl?: string },
  signal?: AbortSignal,
): Promise<StudentDetail> {
  const reuse = known?.groups !== undefined && known.groups.length > 0
  const response = await fetch(
    `${CODEX_UI_API_ENDPOINTS.studentYiban}${queryString({ mode: 'detail', id })}`,
    reuse
      // 分组数据较大，走 POST 体传，避免 URL 过长
      ? {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ groups: known.groups, photoUrl: known.photoUrl ?? '' }),
        cache: 'no-store',
        signal,
      }
      : { cache: 'no-store', signal },
  )
  const data = await readJson<{ detail?: StudentDetail }>(response)
  if (data.detail === undefined) throw new Error('学生详情为空。')
  return data.detail
}

// ---------------------------------------------------------------- 本地自建

/** 本地学生字段定义。 */
export async function fetchLocalStudentFields(signal?: AbortSignal): Promise<LocalStudentField[]> {
  const response = await fetch(
    `${CODEX_UI_API_ENDPOINTS.studentLocal}${queryString({ mode: 'fields' })}`,
    { cache: 'no-store', signal },
  )
  const data = await readJson<{ fields?: LocalStudentField[] }>(response)
  return data.fields ?? []
}

/** 全部本地学生。 */
export async function fetchLocalStudents(signal?: AbortSignal): Promise<LocalStudent[]> {
  const response = await fetch(
    `${CODEX_UI_API_ENDPOINTS.studentLocal}${queryString({ mode: 'list' })}`,
    { cache: 'no-store', signal },
  )
  const data = await readJson<{ students?: LocalStudent[] }>(response)
  return data.students ?? []
}

/** 写操作统一走 POST。 */
async function postLocal(mode: string, body: unknown, id?: string): Promise<LocalStudent[]> {
  const response = await fetch(
    `${CODEX_UI_API_ENDPOINTS.studentLocal}${queryString({ mode, id })}`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body ?? {}),
    },
  )
  const data = await readJson<{ students?: LocalStudent[] }>(response)
  return data.students ?? []
}

/** 新增一条。 */
export async function addLocalStudent(input: Partial<LocalStudent>): Promise<LocalStudent[]> {
  return await postLocal('add', input)
}

/** 修改一条。 */
export async function updateLocalStudent(id: string, patch: Partial<LocalStudent>): Promise<LocalStudent[]> {
  return await postLocal('update', patch, id)
}

/** 删除一条。 */
export async function removeLocalStudent(id: string): Promise<LocalStudent[]> {
  return await postLocal('remove', {}, id)
}

/** 批量导入（CSV 文本或已解析的行）。 */
export async function importLocalStudents(
  input: { rows?: unknown[]; csv?: string },
): Promise<{ added: number; skipped: number; students: LocalStudent[] }> {
  const response = await fetch(
    `${CODEX_UI_API_ENDPOINTS.studentLocal}${queryString({ mode: 'import' })}`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    },
  )
  const data = await readJson<{ added?: number; skipped?: number; students?: LocalStudent[] }>(response)
  return {
    added: data.added ?? 0,
    skipped: data.skipped ?? 0,
    students: data.students ?? [],
  }
}

/** 供希望自己拼 URL 的调用方使用（目前只有测试在用）。 */
export const STUDENT_YIBAN_ENDPOINT = `${CODEX_UI_API_BASE}/student-yiban`
