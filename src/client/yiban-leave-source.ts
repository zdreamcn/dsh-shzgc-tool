/**
 * 请假审批列表/详情取数。
 *
 * 全部走 Host 的 `/yiban-leave` 只读接口：
 *   mode=list / detail / dept
 *
 * 关键约定：
 *   - 服务端回 `code: 'session-expired'` 表示易班会话过期，要提示重新登录，
 *     不能显示成「没有数据」。
 *   - 姓名/学号是**精确匹配**（学校接口本身不支持模糊），界面上要说明，
 *     否则用户输一个「张」查不到会以为坏了。
 */
import { usePersistentState } from './persist-state.ts'
import { useCallback, useEffect, useRef, useState } from 'react'
import { CODEX_UI_API_ENDPOINTS } from '../business-api.ts'

/** 列表一行。 */
export type LeaveRow = {
  id: string
  studentNo: string
  name: string
  college: string
  major: string
  className: string
  type: string
  reason: string
  /** 省；市内请假为空串。 */
  province: string
  /** 市。 */
  city: string
  /** 区/县。 */
  county: string
  /** 详细地址（不含省市县）。 */
  address: string
  /** 完整去向 = 省 市 区县 详细地址，Host 已拼好。 */
  destination: string
  startTime: string
  endTime: string
  days: string
  travelType: string
  phone: string
  familyName: string
  familyRelation: string
  familyPhone: string
  createdAt: string
  status: string
  statusStyle: string
  statusKey: string
  hasUploads: boolean
  /** 附件列表；Host 已并发读详情页填充，列表里直接展示。 */
  attachments: LeaveAttachment[]
  /**
   * 这一行当前账号能执行的操作。
   *
   * `review` = 审核（首次提交）→ 弹窗按钮叫「同意请假 / 退回」
   * `revoke` = 教师撤销（终审通过）→ 弹窗按钮叫「教师撤销 / 退回」
   * `''`     = 已办结，没有操作
   *
   * 由 Host 从列表接口的 `samplewfcode`（服务端渲染的按钮 HTML）解析，
   * 是「当前账号此刻能做什么」的权威答案，不要按状态自己判断。
   */
  rowAction: LeaveRowAction
  /**
   * 是否出校：`校内` / `校外` / 空串。
   *
   * 列表接口没有这个字段，由 `mode=outofcampus` 从学校的 GBI 报表补来，
   * 按「学号 + 开始时间 + 结束时间」匹配。可能为空。
   */
  outOfCampus: string
}

export type LeaveRowAction = 'review' | 'revoke' | ''

export type LeaveFilter = {
  studentNo: string
  name: string
  college: string
  major: string
  className: string
  days: string
  travelType: string
  phone: string
  status: string
  fifteenDays: string
}

/**
 * 默认筛选：**只看 15 天内**（fifteenDays=Y）、状态为「全部」。
 *
 * 两处都是实测踩过的坑：
 *   - `fifteenDays` 不传 → 上游默认按近 15 天过滤，行为不可控，
 *     所以必须显式传值（这里默认 Y，用户可切到 N 看全部历史）
 *   - `status` 传空串 → Host 会补成「字典里全部 key」，
 *     因为上游不传 status 等价于只查「终审通过」，不是全部
 */
export const EMPTY_LEAVE_FILTER: LeaveFilter = {
  studentNo: '', name: '', college: '', major: '', className: '',
  days: '', travelType: '', phone: '', status: '', fifteenDays: 'Y',
}

export type LeaveHistoryEntry = {
  step: string
  handler: string
  memo: string
  status: string
  time: string
}

/** 学生上传的附件（图片截图、PDF 等）。 */
export type LeaveAttachment = {
  id: string
  name: string
  mime: string
  ext: string
  url: string
  isImage: boolean
  uploadedAt: string
}

export type LeaveDetail = {
  id: string
  fields: { label: string; value: string }[]
  history: LeaveHistoryEntry[]
  /** 附件；列表接口拿不到，只有详情里有。 */
  attachments: LeaveAttachment[]
}

export type DeptOption = { value: string; label: string }

type ListPayload = {
  ok?: boolean
  code?: string
  error?: string
  rows?: LeaveRow[]
  total?: number
  pageNum?: number
  pageSize?: number
  totalPage?: number
}

/** 会话过期标记：界面据此弹登录框。 */
export class LeaveSessionExpiredError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'LeaveSessionExpiredError'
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

/** 拉一页请假列表。 */
export async function fetchLeavePage(input: {
  pageNum: number
  pageSize: number
  filter: LeaveFilter
  signal?: AbortSignal
}): Promise<{ rows: LeaveRow[]; total: number; pageNum: number; pageSize: number; totalPage: number }> {
  const params: Record<string, string | number> = {
    mode: 'list',
    pageNum: input.pageNum,
    pageSize: input.pageSize,
    ...input.filter,
  }
  const response = await fetch(`${CODEX_UI_API_ENDPOINTS.yibanLeave}${queryString(params)}`, {
    cache: 'no-store',
    signal: input.signal,
  })
  if (!response.ok) {
    if (response.status === 404) throw new Error('请假审批服务未启用：插件后端未加载，请重启 DSH 后重试。')
    if (response.status === 401 || response.status === 403) throw new Error('会话已失效，请重新登录 DSH 后重试。')
    throw new Error(`请假审批服务返回 ${response.status}。`)
  }
  const data = await response.json() as ListPayload
  if (data.code === 'session-expired') {
    throw new LeaveSessionExpiredError(data.error ?? '易班会话已过期，请重新登录。')
  }
  if (data.ok !== true) throw new Error(data.error ?? '请假列表查询失败。')
  return {
    rows: data.rows ?? [],
    total: data.total ?? 0,
    pageNum: data.pageNum ?? input.pageNum,
    pageSize: data.pageSize ?? input.pageSize,
    totalPage: data.totalPage ?? 0,
  }
}

/**
 * 批量补附件。
 *
 * 列表先秒开，这个请求在后台跑，回来后再把「📷 ×N」标记填上。
 *
 * 返回 `undefined` 表示**取失败**（接口不存在、网络问题等），
 * 与「取到了但确实没有附件」（空对象）必须区分开 ——
 * 否则界面会把「没取到」误显示成「没有附件」。
 */
export async function fetchRowAttachments(
  ids: readonly string[],
  signal?: AbortSignal,
): Promise<Record<string, LeaveAttachment[]> | undefined> {
  if (ids.length === 0) return {}
  let response: Response
  try {
    response = await fetch(
      `${CODEX_UI_API_ENDPOINTS.yibanLeave}${queryString({ mode: 'attachments', ids: ids.join(',') })}`,
      { cache: 'no-store', signal },
    )
  } catch {
    // 网络层失败（含请求被中断之外的情况）
    return undefined
  }
  if (!response.ok) return undefined
  const data = await response.json() as { ok?: boolean; attachments?: Record<string, LeaveAttachment[]> }
  if (data.ok !== true) return undefined
  return data.attachments ?? {}
}

/**
 * 拉「是否出校」映射。
 *
 * 这个字段不在列表接口里，只有学校的 GBI 报表「请假列表」有。
 * 返回 `匹配键 → 校内/校外`；失败返回 undefined（界面按「未知」处理，
 * 不冒充「校内」或空）。
 */
export async function fetchOutOfCampusMap(
  signal?: AbortSignal,
): Promise<Record<string, string> | undefined> {
  try {
    const response = await fetch(
      `${CODEX_UI_API_ENDPOINTS.yibanLeave}${queryString({ mode: 'outofcampus' })}`,
      { cache: 'no-store', signal },
    )
    if (!response.ok) return undefined
    const data = await response.json() as { ok?: boolean; values?: Record<string, string> }
    if (data.ok !== true) return undefined
    return data.values ?? {}
  } catch {
    return undefined
  }
}

/** 拉一条详情。 */
export async function fetchLeaveDetail(id: string, signal?: AbortSignal): Promise<LeaveDetail> {
  const response = await fetch(
    `${CODEX_UI_API_ENDPOINTS.yibanLeave}${queryString({ mode: 'detail', id })}`,
    { cache: 'no-store', signal },
  )
  if (!response.ok) throw new Error(`请假详情接口返回 ${response.status}。`)
  const data = await response.json() as { ok?: boolean; code?: string; error?: string; detail?: LeaveDetail }
  if (data.code === 'session-expired') {
    throw new LeaveSessionExpiredError(data.error ?? '易班会话已过期，请重新登录。')
  }
  if (data.ok !== true || data.detail === undefined) throw new Error(data.error ?? '请假详情查询失败。')
  return data.detail
}

/** 拉院系级联选项。 */
export async function fetchDeptOptions(parent?: string, signal?: AbortSignal): Promise<DeptOption[]> {
  const response = await fetch(
    `${CODEX_UI_API_ENDPOINTS.yibanLeave}${queryString({ mode: 'dept', parent: parent ?? '' })}`,
    { cache: 'no-store', signal },
  )
  if (!response.ok) return []
  const data = await response.json() as { ok?: boolean; options?: DeptOption[] }
  return data.ok === true ? (data.options ?? []) : []
}

/** 审核结论：Y = 审核通过（含教师撤销），N = 退回。 */
export type LeaveVerdict = 'Y' | 'N'

/**
 * 提交审核结论（**单条或批量**）。
 *
 * 这是整个请假审批里**唯一的写操作**。Host 侧再兜一次备注规则：
 * 退回必须写理由，通过可以不写。
 *
 * ## 批量
 *
 * 传 `ids` 数组即可。Host 会用英文逗号把 id 拼成上游认的 `dataids`
 *（实测：`dataids=id1,id2` → `{"code":0,"msg":"成功操作:2条。"}`）。
 *
 * `id` 仍然接受，供旧调用方使用。
 */
export async function submitLeaveVerdict(input: {
  ids?: readonly string[]
  id?: string
  verdict: LeaveVerdict
  memo: string
}): Promise<{ ok: true; message: string }> {
  const ids = (input.ids ?? (input.id === undefined ? [] : [input.id]))
    .map(item => item.trim())
    .filter(item => item !== '')
  if (ids.length === 0) throw new Error('缺少请假记录标识。')
  const response = await fetch(`${CODEX_UI_API_ENDPOINTS.yibanLeave}${queryString({ mode: 'approve' })}`, {
    method: 'POST',
    cache: 'no-store',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ids, verdict: input.verdict, memo: input.memo }),
  })
  if (!response.ok) throw new Error(`审核提交接口返回 ${response.status}。`)
  const data = await response.json() as { ok?: boolean; code?: string; error?: string; message?: string }
  if (data.code === 'session-expired') {
    throw new LeaveSessionExpiredError(data.error ?? '易班会话已过期，请重新登录。')
  }
  if (data.ok !== true) throw new Error(data.error ?? '审核提交失败。')
  return { ok: true, message: data.message ?? '操作成功！' }
}

export type LeaveStatusDict = {
  /** 状态下拉选项（来自上游字典，学校加状态会自动跟上）。 */
  options: DeptOption[]
  /** 「全部」要传的值 = 所有 key 逗号拼接。 */
  allValue: string
}

/**
 * 拉审核状态字典。
 *
 * 不写死在代码里的原因：学校以后新增状态（比如「已延期」）时，
 * 下拉选项和「全部」都应该自动包含它，而不是要改代码重发版。
 */
export async function fetchStatusDict(signal?: AbortSignal): Promise<LeaveStatusDict> {
  const response = await fetch(
    `${CODEX_UI_API_ENDPOINTS.yibanLeave}${queryString({ mode: 'status' })}`,
    { cache: 'no-store', signal },
  )
  if (!response.ok) return { options: [], allValue: '' }
  const data = await response.json() as { ok?: boolean; options?: DeptOption[]; allValue?: string }
  if (data.ok !== true) return { options: [], allValue: '' }
  return {
    options: data.options ?? [],
    allValue: typeof data.allValue === 'string' ? data.allValue : '',
  }
}

/** 默认每页条数。 */
export const DEFAULT_PAGE_SIZE = 20

/** 可选每页条数。 */
export const PAGE_SIZE_OPTIONS = [10, 20, 50, 100] as const

export type LeaveListState = {
  status: 'loading' | 'ready' | 'error'
  rows: LeaveRow[]
  total: number
  pageNum: number
  pageSize: number
  totalPage: number
  error: string | undefined
  /** 会话过期：界面要弹重新登录。 */
  needsLogin: boolean
  /**
   * 附件是否仍在后台补。
   *
   * true 时附件列先显示「…」，等 mode=attachments 回来再填上数量。
   * 这样列表本身秒开，不用为附件多等。
   */
  attachmentsPending: boolean
  /**
   * 附件信息是否**取失败**（不是「没有附件」）。
   *
   * 常见于 Host 端未重启、`mode=attachments` 路由不存在。
   * 这时附件列显示「?」并在表头提示，避免误显示成「—」。
   */
  attachmentsUnknown: boolean
}

export type LeaveListController = LeaveListState & {
  /** 表单里的筛选值。 */
  filter: LeaveFilter
  /** 已提交查询的筛选值（点「查询」才生效）。 */
  applied: LeaveFilter
  /** 表单与已应用条件是否不同。 */
  dirty: boolean
  setFilter: (next: Partial<LeaveFilter>) => void
  applyFilter: () => void
  resetFilter: () => void
  goPage: (page: number) => void
  setPageSize: (size: number) => void
  reload: () => void
}

/**
 * 列表 hook。
 *
 * 筛选条件分「表单值 filter」和「已应用 applied」两份：
 * 下拉/输入每改一次就发请求会很吵，点「查询」才生效。
 *
 * @param enabled 为 false 时不发任何请求（未登录时用）。
 *   未登录还去打接口只会拿到 session-expired，白白闪一次错误提示，
 *   所以这里由调用方用登录态把它关掉。
 */
export function useLeaveList(enabled = true): LeaveListController {
  /*
   * 筛选条件、已应用条件、分页和列表结果都做持久化。
   *
   * 宿主切回对话会卸载工作台，再点回来是全新挂载 ——
   * 不持久化的话选好的条件和查到的请假列表一离开就没了。
   */
  const [filter, setFilterState] = usePersistentState<LeaveFilter>(
    'leave/filter', () => EMPTY_LEAVE_FILTER)
  const [applied, setApplied] = usePersistentState<LeaveFilter>(
    'leave/applied', () => EMPTY_LEAVE_FILTER)
  const [pageNum, setPageNum] = usePersistentState('leave/pageNum', 1)
  const [pageSize, setPageSize] = usePersistentState('leave/pageSize', DEFAULT_PAGE_SIZE)
  const [nonce, setNonce] = useState(0)
  const initialState: LeaveListState = {
    status: 'loading',
    rows: [],
    total: 0,
    pageNum: 1,
    pageSize: DEFAULT_PAGE_SIZE,
    totalPage: 0,
    error: undefined,
    needsLogin: false,
    /** 附件是否还在后台补（true 时附件列显示「…」）。 */
    attachmentsPending: false,
    /** 附件取失败（不是「没有附件」）。 */
    attachmentsUnknown: false,
  }
  const [state, setState] = usePersistentState('leave/state', initialState)
  /**
   * 有缓存结果时跳过首次加载。
   *
   * 否则恢复出来的列表会被立刻重查覆盖（状态先变 loading、行消失），
   * 用户看到的就是「又在重新加载」。要最新数据点「刷新」即可。
   */
  const firstRun = useRef(true)
  const alive = useRef(true)

  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  useEffect(() => {
    if (!enabled) return
    // 有缓存结果就跳过首次请求，直接用恢复出来的数据
    if (firstRun.current) {
      firstRun.current = false
      if (state.status === 'ready' && state.rows.length > 0) return
    }
    const controller = new AbortController()
    setState(previous => ({ ...previous, status: 'loading', error: undefined }))
    void fetchLeavePage({ pageNum, pageSize, filter: applied, signal: controller.signal })
      .then(result => {
        if (controller.signal.aborted || !alive.current) return
        /*
         * 列表一到就先渲染出来（附件列显示「…」），
         * 附件信息另外在后台补 —— 这是「B 方案」的核心：
         * 不再让翻页为首屏之外的数据多等 0.6~0.8s。
         */
        setState({
          status: 'ready',
          rows: result.rows,
          total: result.total,
          pageNum: result.pageNum,
          pageSize: result.pageSize,
          totalPage: result.totalPage,
          error: undefined,
          needsLogin: false,
          attachmentsPending: result.rows.length > 0,
          // 新一轮请求，先把上一次的「未知」清掉
          attachmentsUnknown: false,
        })
        return result.rows.map(row => row.id)
      })
      .then(async (ids) => {
        if (ids === undefined || controller.signal.aborted || !alive.current) return
        /*
         * 后台补附件。
         *
         * 注意区分两种情况：
         *   - 返回对象：拿到了数据，没出现的 id 就是「确实没有附件」→ 显示「—」
         *   - 返回 undefined：请求失败（常见于 Host 未重启、路由不存在）
         *     → 保持「未知」，附件列显示「?」并提示，绝不能显示「—」，
         *       否则用户会以为这些记录真的没有附件。
         */
        const map = await fetchRowAttachments(ids, controller.signal)
        if (controller.signal.aborted || !alive.current) return
        if (map === undefined) {
          setState(previous => ({
            ...previous,
            attachmentsPending: false,
            attachmentsUnknown: true,
          }))
          return
        }
        setState(previous => ({
          ...previous,
          attachmentsPending: false,
          attachmentsUnknown: false,
          rows: previous.rows.map(row => ({
            ...row,
            attachments: map[row.id] ?? [],
          })),
        }))
      })
      .then(async () => {
        if (controller.signal.aborted || !alive.current) return
        /*
         * 后台补「是否出校」。
         *
         * 和附件一样是附加信息：走 GBI 报表取，按「学号+开始+结束」匹配。
         * 拿不到就保持空串（界面不显示这个标签），绝不猜一个值出来 ——
         * 这列关系到「学生要不要离校」，猜错比不显示更糟。
         */
        const values = await fetchOutOfCampusMap(controller.signal)
        if (values === undefined || controller.signal.aborted || !alive.current) return
        setState(previous => ({
          ...previous,
          rows: previous.rows.map(row => {
            const key = `${row.studentNo}|${row.startTime}|${row.endTime}`
            return { ...row, outOfCampus: values[key] ?? '' }
          }),
        }))
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted || !alive.current) return
        if (error instanceof DOMException && error.name === 'AbortError') return
        const needsLogin = error instanceof LeaveSessionExpiredError
        setState(previous => ({
          ...previous,
          status: 'error',
          rows: [],
          total: 0,
          totalPage: 0,
          error: error instanceof Error ? error.message : '请假列表加载失败。',
          needsLogin,
          attachmentsPending: false,
          attachmentsUnknown: false,
        }))
      })
    return () => { controller.abort() }
  }, [enabled, pageNum, pageSize, applied, nonce])

  const setFilter = useCallback((next: Partial<LeaveFilter>) => {
    setFilterState(previous => {
      const merged = { ...previous, ...next }
      // 改上级要清空下级，避免「学院A + 专业属于学院B」这种查不到的组合
      if ('college' in next && next.college !== previous.college) {
        merged.major = ''
        merged.className = ''
      } else if ('major' in next && next.major !== previous.major) {
        merged.className = ''
      }
      return merged
    })
  }, [])

  const applyFilter = useCallback(() => {
    setPageNum(1)
    setApplied(current => {
      const same = (Object.keys(EMPTY_LEAVE_FILTER) as (keyof LeaveFilter)[])
        .every(key => current[key] === filter[key])
      // 条件没变也要重查（用户可能是想刷新结果）
      return same ? { ...current } : filter
    })
    setNonce(value => value + 1)
  }, [filter])

  const resetFilter = useCallback(() => {
    setFilterState(EMPTY_LEAVE_FILTER)
    setApplied(EMPTY_LEAVE_FILTER)
    setPageNum(1)
    setNonce(value => value + 1)
  }, [])

  const goPage = useCallback((page: number) => {
    setPageNum(Number.isFinite(page) && page >= 1 ? Math.trunc(page) : 1)
  }, [])

  const setPageSizeAndReset = useCallback((size: number) => {
    setPageSize(Number.isFinite(size) && size > 0 ? Math.trunc(size) : 20)
    setPageNum(1)
  }, [])

  const reload = useCallback(() => { setNonce(value => value + 1) }, [])

  const dirty = (Object.keys(EMPTY_LEAVE_FILTER) as (keyof LeaveFilter)[])
    .some(key => filter[key] !== applied[key])

  return {
    ...state,
    filter,
    applied,
    dirty,
    setFilter,
    applyFilter,
    resetFilter,
    goPage,
    setPageSize: setPageSizeAndReset,
    reload,
  }
}

/**
 * 院系级联选项 hook。
 *
 * 传 college 得到其下专业，传 major 得到其下班级；都不传得到学院列表。
 */
export function useDeptCascade(input: { college: string; major: string }): {
  colleges: DeptOption[]
  majors: DeptOption[]
  classes: DeptOption[]
} {
  const [colleges, setColleges] = useState<DeptOption[]>([])
  const [majors, setMajors] = useState<DeptOption[]>([])
  const [classes, setClasses] = useState<DeptOption[]>([])

  // 学院列表只在挂载时拉一次
  useEffect(() => {
    const controller = new AbortController()
    void fetchDeptOptions(undefined, controller.signal)
      .then(options => { if (!controller.signal.aborted) setColleges(options) })
      .catch(() => { /* 拿不到就留空，不阻断主流程 */ })
    return () => { controller.abort() }
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    if (input.college === '') {
      setMajors([])
      return () => { controller.abort() }
    }
    void fetchDeptOptions(input.college, controller.signal)
      .then(options => { if (!controller.signal.aborted) setMajors(options) })
      .catch(() => { if (!controller.signal.aborted) setMajors([]) })
    return () => { controller.abort() }
  }, [input.college])

  useEffect(() => {
    const controller = new AbortController()
    if (input.major === '') {
      setClasses([])
      return () => { controller.abort() }
    }
    void fetchDeptOptions(input.major, controller.signal)
      .then(options => { if (!controller.signal.aborted) setClasses(options) })
      .catch(() => { if (!controller.signal.aborted) setClasses([]) })
    return () => { controller.abort() }
  }, [input.major])

  return { colleges, majors, classes }
}

/**
 * 审核状态字典 hook。
 *
 * 字典来自上游接口而不是代码常量，所以学校新增状态后
 * 下拉选项和「全部」都会自动包含，无需改代码。
 */
export function useStatusDict(): LeaveStatusDict {
  const [dict, setDict] = useState<LeaveStatusDict>({ options: [], allValue: '' })
  useEffect(() => {
    const controller = new AbortController()
    void fetchStatusDict(controller.signal)
      .then(next => { if (!controller.signal.aborted) setDict(next) })
      .catch(() => { /* 拿不到就留空，Host 侧还有兜底字典 */ })
    return () => { controller.abort() }
  }, [])
  return dict
}
