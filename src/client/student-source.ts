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

/**
 * 本地学生记录：71 个字段（与 Host 端 `STUDENT_FIELDS` 对应）。
 *
 * 字段名不在这里重复定义 —— Host 会下发 `fields` 元数据（含中文名、
 * 类型、字典），界面按它渲染。这里只声明「有哪些键」的宽松形态，
 * 避免两边各写一份清单然后慢慢对不上。
 */
export type LocalStudent = {
  id: string
  createdAt: string
  updatedAt: string
} & Record<string, string>

/** 本地学生字段定义（界面渲染用，由 Host 下发）。 */
export type LocalStudentField = {
  key: string
  label: string
  kind: string
  required?: boolean
  options?: readonly string[]
  dictCategory?: string
  dependsOn?: string
  hint?: string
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
  /*
   * 非 2xx：**把 Host 返回的 error 内容带出来**。
   *
   * 之前只显示状态码（「返回 400」），定位问题时等于什么都没说 ——
   * 到底是云端连不上、字典没导入、还是参数不对，全看不出来。
   */
  if (!response.ok) {
    let detail = ''
    try {
      const payload = await response.json() as { error?: unknown }
      if (typeof payload.error === 'string' && payload.error !== '') detail = payload.error
    } catch {
      /* 响应不是 JSON，忽略 */
    }
    throw new Error(detail === ''
      ? `学生资料服务返回 ${response.status}。`
      : `${detail}（HTTP ${response.status}）`)
  }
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
 * 按**身份证号**在易班里找学生，返回学生 id（找不到返回空串）。
 *
 * ## 为什么要兜底
 *
 * 上游的名单接口强制要 `xy/zy/bj`（学院/专业/班级）三个参数。
 * 需求要求「用身份证号查」，所以：
 *
 *   ① 先按需求来：只传身份证，三个班级参数留空
 *   ② 查不到 → 用本地记录里的学院/专业/班级 + 身份证再试一次
 *
 * 第 ② 步只在 ① 失败时发生，正常情况没有额外开销。
 *
 * 空身份证直接返回空串 —— 没有身份证就无从匹配，发请求也是白费。
 */
export async function findYibanStudentId(input: {
  idCard: string
  /** 本地记录里的班级信息，兜底时用。 */
  college?: string
  major?: string
  className?: string
}): Promise<{ id: string; matchedBy: 'idCard' | 'classAndIdCard' | 'none' }> {
  const idCard = input.idCard.trim()
  if (idCard === '') return { id: '', matchedBy: 'none' }

  /* ① 只传身份证（需求指定的方式） */
  const first = await fetchStudentList({
    college: '', major: '', className: '', idCard,
  })
  if (first.length > 0 && first[0] !== undefined) {
    return { id: first[0].id, matchedBy: 'idCard' }
  }

  /* ② 兜底：带上本地记录的学院/专业/班级再试一次 */
  const hasClass = (input.college ?? '') !== '' || (input.className ?? '') !== ''
  if (!hasClass) return { id: '', matchedBy: 'none' }
  const second = await fetchStudentList({
    college: input.college ?? '',
    major: input.major ?? '',
    className: input.className ?? '',
    idCard,
  })
  if (second.length > 0 && second[0] !== undefined) {
    return { id: second[0].id, matchedBy: 'classAndIdCard' }
  }
  return { id: '', matchedBy: 'none' }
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
    `${CODEX_UI_API_ENDPOINTS.studentCloud}${queryString({ mode: 'fields' })}`,
    { cache: 'no-store', signal },
  )
  const data = await readJson<{ fields?: LocalStudentField[] }>(response)
  return data.fields ?? []
}

/** 层级节点（与 Host 端 Node 对应）。 */
export type LocalNode = {
  id: string
  kind: 'campus' | 'college' | 'major' | 'class'
  name: string
  parentId: string
  externalId: string
  sortOrder: number
}

/** 字典 + 层级节点一起返回（界面初始化一次拿全）。 */
export type LocalDictBundle = {
  dicts: Record<string, string[]>
  nodes: LocalNode[]
}

/**
 * 一次取回全部可维护字典（民族/入学年级/宿舍楼/宿舍号）+ 层级节点
 *（校区/学院/专业/班级）。
 *
 * 一次请求而不是十几次：界面初始化时本来就要等，串行拉会让打开编辑框发顿。
 */
export async function fetchLocalDicts(signal?: AbortSignal): Promise<LocalDictBundle> {
  const response = await fetch(
    `${CODEX_UI_API_ENDPOINTS.studentCloud}${queryString({ mode: 'dicts' })}`,
    { cache: 'no-store', signal },
  )
  const data = await readJson<{ dicts?: Record<string, string[]>; nodes?: LocalNode[] }>(response)
  return { dicts: data.dicts ?? {}, nodes: data.nodes ?? [] }
}

/** 层级节点增删。返回更新后的全部节点。 */
export async function postLocalNode(body: Record<string, unknown>, mode: 'node-add' | 'node-remove'): Promise<LocalNode[]> {
  const response = await fetch(`${CODEX_UI_API_ENDPOINTS.studentCloud}${queryString({ mode })}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  const data = await readJson<{ nodes?: LocalNode[] }>(response)
  return data.nodes ?? []
}

/** 采集到的层级（纯数据，还没写库）。 */
export type CollectedData = {
  campuses: string[]
  colleges: { name: string; majors: { name: string; classes: string[] }[] }[]
}

/** 会被保留的旧班级（新数据里没有，但本地有学生在用）。 */
export type KeptClass = {
  name: string
  majorName: string
  collegeName: string
  studentCount: number
}

/** 归属变化了的班级（字典会换，但学生记录不会自动改）。 */
export type MovedClass = {
  name: string
  from: { collegeName: string; majorName: string }
  to: { collegeName: string; majorName: string }
  studentCount: number
}

/** 采集预览：用户在界面上看的东西。 */
export type CollectPreview = {
  data: CollectedData
  terms: { label: string; classes: number }[]
  failures: string[]
  incoming: { campuses: number; colleges: number; majors: number; classes: number }
  current: { campuses: number; colleges: number; majors: number; classes: number }
  kept: KeptClass[]
  dropped: string[]
  /**
   * 归属变化了的班级（只提示，不改学生数据）。
   *
   * 字典会自动换成新归属，但学生记录里的 college/major 是旧字符串。
   * 要不要同步改学生，由用户在界面上决定。
   */
  moved: MovedClass[]
  /** 算学年范围用的时间，以及来源（network = 国家授时中心，local = 降级到本机）。 */
  clock: { source: 'network' | 'local'; iso: string }
}

/** 采集写入结果。 */
export type CollectApplyResult = {
  campuses: number
  colleges: number
  majors: number
  classes: number
  kept: number
  /** 备份文件路径（空串表示原来就是空库，没备份）。 */
  backup: string
  nodes: LocalNode[]
}

/**
 * 第一步：拉取 + 算差异，**不写库**。
 *
 * 后端要跑四次远程请求（两个学年 × 两学期），约 7 秒。
 * 界面要显示「采集中」并禁用按钮，避免重复点。
 */
export async function previewCollectLocalNodes(): Promise<CollectPreview> {
  const response = await fetch(
    `${CODEX_UI_API_ENDPOINTS.studentCloud}${queryString({ mode: 'node-collect-preview' })}`,
    { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' },
  )
  const data = await readJson<{ preview?: CollectPreview }>(response)
  if (data.preview === undefined) throw new Error('采集失败：没有返回预览数据。')
  return data.preview
}

/**
 * 第二步：用户确认后写入。
 *
 * 预览数据原样回传 —— 不再重新拉一遍，否则可能和用户看到的不一致。
 */
export async function applyCollectLocalNodes(preview: CollectPreview): Promise<CollectApplyResult> {
  const response = await fetch(
    `${CODEX_UI_API_ENDPOINTS.studentCloud}${queryString({ mode: 'node-collect-apply' })}`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ preview }),
    },
  )
  return await readJson<CollectApplyResult>(response)
}

/**
 * 采集后同步学生的学院/专业（需求 C：只提示，用户点了我才改）。
 *
 * 采集本身只替换字典，不动学生记录。班级换了归属之后，
 * 学生资料里的 college/major 还是旧字符串 —— 用户点这个才会改。
 */
export async function syncStudentOwner(moves: MovedClass[]): Promise<{ updated: number; students: LocalStudent[] }> {
  const response = await fetch(
    `${CODEX_UI_API_ENDPOINTS.studentCloud}${queryString({ mode: 'student-sync-owner' })}`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ moves }),
    },
  )
  return await readJson<{ updated?: number; students?: LocalStudent[] }>(response)
    .then(data => ({ updated: data.updated ?? 0, students: data.students ?? [] }))
}

/**
 * 按专业名自动匹配专业代码（A+B 混合里的「B」）。
 *
 * 匹配不上返回空串，界面就保持用户手选的值。
 */
export async function matchLocalMajorCode(majorName: string): Promise<string> {
  const response = await fetch(`${CODEX_UI_API_ENDPOINTS.studentCloud}${queryString({ mode: 'match-major-code' })}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ majorName }),
  })
  const data = await readJson<{ majorCode?: string }>(response)
  return data.majorCode ?? ''
}

/** 新增一个字典项，返回更新后的全部字典。 */
export async function addLocalDict(category: string, value: string): Promise<Record<string, string[]>> {
  const response = await fetch(`${CODEX_UI_API_ENDPOINTS.studentCloud}${queryString({ mode: 'dict-add' })}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ category, value }),
  })
  const data = await readJson<{ dicts?: Record<string, string[]> }>(response)
  return data.dicts ?? {}
}

/** 全部本地学生。 */
export async function fetchLocalStudents(
  filter: {
    college?: string
    major?: string
    /**
     * 班级名。**支持多选**：传数组时拼成逗号分隔传下去。
     *
     * 在校证明那边老师常要一次给 8~9 个班开证明，
     * 一个班一个班查太慢。后端已支持逗号分隔的 `className`。
     */
    className?: string | string[]
    studentNo?: string
    name?: string
    idCard?: string
  } = {},
  signal?: AbortSignal,
): Promise<LocalStudent[]> {
  /*
   * ## 必须带筛选条件（需求）
   *
   * 以前是无条件拉全部 —— 进页面就拉、每次操作后也拉。
   * 全校几千学生，这是很实在的服务器压力，而老师 99% 的时候
   * 只想看某一个班。
   *
   * 现在：进页面不拉，老师**选了班级 / 填了搜索词之后才拉**，
   * 而且条件交给**后端**过滤（不是拉回来再在前端筛）。
   */
  const params: Record<string, string> = { mode: 'list' }
  // 只传非空值：后端对空串是「不筛」，少传更干净
  for (const [key, value] of Object.entries(filter)) {
    if (typeof value === 'string' && value.trim() !== '') {
      params[key] = value.trim()
    } else if (Array.isArray(value) && value.length > 0) {
      // 多选班级：后端按逗号分隔的列表拆成 IN 查询
      const joined = value.map(item => item.trim()).filter(item => item !== '').join(',')
      if (joined !== '') params[key] = joined
    }
  }
  // 一次最多 500 条：8~9 个班 × 每班几十人，200 条可能不够
  params.pageSize = '500'
  params.page = '1'

  const response = await fetch(
    `${CODEX_UI_API_ENDPOINTS.studentCloud}${queryString(params)}`,
    { cache: 'no-store', signal },
  )
  const data = await readJson<{ students?: LocalStudent[] }>(response)
  return data.students ?? []
}

/**
 * 保存失败且带**字段级错误**。
 *
 * Host 校验不通过时回 `fieldErrors: {字段: 提示}`；
 * 界面据此在每个输入框下分别标红，而不是只弹一句「保存失败」。
 */
export class LocalFieldError extends Error {
  constructor(message: string, readonly fieldErrors: Record<string, string>) {
    super(message)
    this.name = 'LocalFieldError'
  }
}

/** 写操作统一走 POST。 */
/*
 * 返回 `{ students, id }`。
 *
 * `id` 只在新增时有值 —— 云端按 id 存照片，保存流程需要它：
 * 「先建学生拿 id → 再传照片 → 再更新 photo 字段」。
 * 其它操作（update/remove）不带 id，调用方忽略即可。
 */
type LocalMutationResult = { students: LocalStudent[]; id: string }

async function postLocal(mode: string, body: unknown, id?: string): Promise<LocalMutationResult> {
  const response = await fetch(
    `${CODEX_UI_API_ENDPOINTS.studentCloud}${queryString({ mode, id })}`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body ?? {}),
    },
  )
  /*
   * 校验失败（400）单独处理：把 fieldErrors 带出去，让界面能定位到字段。
   * 其它状态仍交给 readJson 抛普通异常。
   */
  if (response.status === 400) {
    let payload: { error?: string; fieldErrors?: Record<string, string> } = {}
    try { payload = await response.json() as typeof payload } catch { /* 非 JSON */ }
    throw new LocalFieldError(payload.error ?? '保存失败。', payload.fieldErrors ?? {})
  }
  const data = await readJson<{ students?: LocalStudent[]; id?: string }>(response)
  return { students: data.students ?? [], id: typeof data.id === 'string' ? data.id : '' }
}

/** 新增一条。返回列表和新记录的 id（id 用于随后传照片）。 */
export async function addLocalStudent(input: Partial<LocalStudent>): Promise<LocalMutationResult> {
  return await postLocal('add', input)
}

/** 修改一条。 */
export async function updateLocalStudent(id: string, patch: Partial<LocalStudent>): Promise<LocalStudent[]> {
  const result = await postLocal('update', patch, id)
  return result.students
}

/** 删除一条。 */
export async function removeLocalStudent(id: string): Promise<LocalStudent[]> {
  const result = await postLocal('remove', {}, id)
  return result.students
}

/** 批量导入（CSV 文本或已解析的行）。 */
export async function importLocalStudents(
  input: { rows?: unknown[]; csv?: string },
): Promise<{ added: number; skipped: number; students: LocalStudent[] }> {
  const response = await fetch(
    `${CODEX_UI_API_ENDPOINTS.studentCloud}${queryString({ mode: 'import' })}`,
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
