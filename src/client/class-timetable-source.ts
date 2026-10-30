/**
 * 班级课表取数。
 *
 * 两步式：先拿班级列表（含筛选选项），选中班级后再取该班课表。
 * 所有选项与数据都来自接口，前端不拼装任何学年学期或班级名称。
 */
import { usePersistentState } from './persist-state.ts'
import { useCallback, useEffect, useRef, useState } from 'react'
import { CODEX_UI_API_ENDPOINTS } from '../business-api.ts'
import { buildTimetable, emptyTimetable, type Timetable } from './timetable-data.ts'

export type ClassOption = { value: string; label: string }

export type ClassFilterOptions = {
  years: ClassOption[]
  terms: ClassOption[]
  grades: ClassOption[]
  colleges: ClassOption[]
  majors: ClassOption[]
  campuses: ClassOption[]
  current: { xnm: string; xqm: string }
}

export type ClassRow = {
  bhId: string
  name: string
  grade: string
  major: string
  college: string
  campus: string
  students: string
  term: string
}

export type ClassFilter = {
  campuses: string
  colleges: string
  majors: string
  grades: string
  xnm: string
  xqm: string
}

/** 级联选项：校区 → 学院 → 专业 → 年级，全部由接口按上级过滤得出。 */
export type CascadeOptions = {
  campuses: ClassOption[]
  colleges: ClassOption[]
  majors: ClassOption[]
  grades: ClassOption[]
}

type Payload = {
  ok?: boolean
  mode?: 'list' | 'timetable'
  filterOptions?: ClassFilterOptions
  classes?: ClassRow[]
  termLabel?: string
  cells?: { weekday: number; section: number; course: string; room: string; weeks: string; classes: string; teacher?: string }[]
  courseCount?: number
  classLabel?: string
  error?: string
  needsCredentials?: boolean
}

export type ClassTimetableState = {
  status: 'loading' | 'ready' | 'error'
  /** 服务端给的筛选选项。 */
  filterOptions: ClassFilterOptions | undefined
  classes: ClassRow[]
  /** 当前选中班级。 */
  selected: ClassRow | undefined
  termLabel: string
  timetable: Timetable
  courseCount: number
  error: string | undefined
  /** 是否需要用户先去配置账号。 */
  needsCredentials: boolean
}

const EMPTY_FILTER: ClassFilter = {
  campuses: '', colleges: '', majors: '', grades: '', xnm: '', xqm: '',
}

function query(filter: ClassFilter, bhId?: string): string {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(filter)) {
    if (value !== '') params.set(key, value)
  }
  if (bhId !== undefined && bhId !== '') params.set('bhId', bhId)
  const text = params.toString()
  return text === '' ? '' : `?${text}`
}

export function useClassTimetable(): ClassTimetableState & {
  setFilter: (next: Partial<ClassFilter>) => void
  /** 点「筛选」：把表单条件应用到查询。 */
  applyFilter: () => void
  /** 表单条件与已查询条件是否不同（用于提示「条件已改，点筛选生效」）。 */
  dirty: boolean
  selectClass: (row: ClassRow) => void
  back: () => void
  reload: () => void
  filter: ClassFilter
  cascade: CascadeOptions
} {
  /*
   * 筛选条件、已应用条件、级联选项、列表结果都做持久化。
   *
   * 宿主的主区域按 `entryKey` 渲染（`activePanelId ?? 'conversation'`），
   * 用户切回对话时工作台整棵子树被卸载，再点回来是全新挂载 ——
   * 不持久化的话，选好的条件、查到的课表一离开就没了，回来要重查一遍。
   */
  const [filter, setFilterState] = usePersistentState<ClassFilter>(
    'class-timetable/filter', () => EMPTY_FILTER)
  /*
   * applied 是「真正用于查询」的条件，filter 只是下拉框的表单值。
   *
   * 分开的原因：下拉框一改就发请求会让「校区→学院→专业」这种
   * 连续选择每次都打一次接口，既慢又会闪；改成点「筛选」才生效，
   * 用户能把 6 个条件一次调好再查。
   */
  const [applied, setApplied] = usePersistentState<ClassFilter>(
    'class-timetable/applied', () => EMPTY_FILTER)
  const [cascade, setCascade] = usePersistentState<CascadeOptions>(
    'class-timetable/cascade', () => ({ campuses: [], colleges: [], majors: [], grades: [] }))
  const [selectedId, setSelectedId] = usePersistentState('class-timetable/selectedId', '')
  const [nonce, setNonce] = useState(0)
  const initialState: {
    status: 'loading' | 'ready' | 'error'
    classes: ClassRow[]
    termLabel: string
    timetable: Timetable
    courseCount: number
    error: string | undefined
    needsCredentials: boolean
    filterOptions: ClassFilterOptions | undefined
  } = {
    status: 'loading',
    classes: [],
    termLabel: '',
    timetable: emptyTimetable(),
    courseCount: 0,
    error: undefined,
    needsCredentials: false,
    filterOptions: undefined,
  }
  const [state, setState] = usePersistentState('class-timetable/state', initialState)
  const alive = useRef(true)
  /**
   * 是否已完成首次初始化。
   *
   * 首次挂载时 applied 还是空条件，此时若直接发请求，会先按「全部学期」查一遍、
   * 拿到选项后再按当前学期查第二遍 —— 两次请求，前一次纯属浪费，
   * 而且第二次一失败（或超时）页面就停在「全部学期」的空条件上，看起来就是「默认没选中」。
   * 所以首屏先只拿选项（不带条件），拿到当前学期后再发唯一一次列表请求。
   *
   * **有缓存时直接置 true**：说明上次已经加载过，恢复出来的就是可用结果，
   * 不该再跑一遍首屏 → 列表两连发。用户要最新数据点「刷新」即可。
   */
  const [ready, setReady] = useState(
    () => state.status === 'ready' && state.classes.length > 0,
  )

  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  // 首屏：只取选项与当前学年学期，不查列表。
  useEffect(() => {
    /*
     * 已经有缓存结果（ready 初值为 true）就跳过首屏加载。
     * 否则它会重新拉选项、把 applied 覆盖成「当前学年学期」，
     * 用户上次选的条件和查到的课表就被冲掉了。
     */
    if (ready) return
    const controller = new AbortController()
    void fetch(`${CODEX_UI_API_ENDPOINTS.classTimetable}`, {
      cache: 'no-store',
      signal: controller.signal,
    })
      .then(async response => {
        if (controller.signal.aborted || !alive.current) return
        if (!response.ok) throw new Error(String(response.status))
        const data = await response.json() as Payload
        if (controller.signal.aborted || !alive.current) return
        const options = data.filterOptions
        if (options !== undefined) {
          setState(previous => ({ ...previous, filterOptions: options }))
          const current = options.current
          if (current.xnm !== '' && current.xqm !== '') {
            // 把「当前学年学期」写进表单和已应用条件，二者保持一致。
            setFilterState(previous => ({ ...previous, xnm: current.xnm, xqm: current.xqm }))
            setApplied(previous => ({ ...previous, xnm: current.xnm, xqm: current.xqm }))
          }
        }
        // 初始化完成，允许发列表请求。
        setReady(true)
      })
      .catch(() => {
        // 首屏取选项失败：也放开查询，让下面用空条件查一次，
        // 由列表请求把真实错误（含需要登录）显示出来。
        if (controller.signal.aborted || !alive.current) return
        setReady(true)
      })
    return () => { controller.abort() }
  }, [])

  /*
   * 列表查询：初始化完成后按 applied 条件发。
   *
   * **有缓存时要跳过首次执行**，否则刚恢复出来的课表会被立刻重查覆盖，
   * 状态先变 'loading'、行消失，用户看到的就是「又在重新加载」。
   * 这正是学生资料那轮踩过的同一个坑，这里提前防住。
   *
   * 用户要最新数据点「刷新」（会改 nonce，绕过这里的拦截）。
   */
  const firstListRun = useRef(true)
  useEffect(() => {
    if (!ready) return
    if (firstListRun.current) {
      firstListRun.current = false
      // 有缓存结果就直接用，不再发请求
      if (state.status === 'ready' && state.classes.length > 0) return
    }
    const controller = new AbortController()
    setState(previous => ({ ...previous, status: 'loading', error: undefined }))
    // 用 applied（已提交的条件）发起查询，而不是表单值 filter。
    // 点「刷新」时带 bypass=1，绕过 Host 缓存去教务拿最新
    const bypass = nonce === 0 ? '' : `${query(applied, selectedId) === '' ? '?' : '&'}bypass=1`
    void fetch(`${CODEX_UI_API_ENDPOINTS.classTimetable}${query(applied, selectedId)}${bypass}`, {
      cache: 'no-store',
      signal: controller.signal,
    })
      .then(async response => {
        if (controller.signal.aborted || !alive.current) return
        if (!response.ok) {
          let message = `班级课表服务返回 ${response.status}`
          let needsCredentials = false
          if (response.status === 404) message = '班级课表服务未启用：插件后端未加载，请重启 DSH 后重试。'
          else if (response.status === 401 || response.status === 403) message = '会话已失效，请重新登录 DSH 后重试。'
          else {
            try {
              const body = await response.json() as Payload
              if (typeof body.error === 'string' && body.error !== '') message = body.error
              needsCredentials = body.needsCredentials === true
            } catch { /* 非 JSON 时保留状态码文案 */ }
          }
          setState(previous => ({
            ...previous, status: 'error', error: message, needsCredentials,
            classes: [], timetable: emptyTimetable(), courseCount: 0,
          }))
          return
        }
        const data = await response.json() as Payload
        if (controller.signal.aborted || !alive.current) return
        const filterOptions = data.filterOptions
        if (data.mode === 'timetable') {
          const cells = data.cells ?? []
          setState(previous => ({
            ...previous,
            status: 'ready',
            ...(filterOptions === undefined ? {} : { filterOptions }),
            classes: previous.classes,
            termLabel: data.termLabel ?? '',
            timetable: buildTimetable(cells),
            courseCount: data.courseCount ?? new Set(cells.map(cell => cell.course)).size,
            error: undefined,
            needsCredentials: false,
          }))
          return
        }
        setState(previous => ({
          status: 'ready',
          filterOptions: filterOptions ?? previous.filterOptions,
          classes: data.classes ?? [],
          termLabel: '',
          timetable: emptyTimetable(),
          courseCount: 0,
          error: undefined,
          needsCredentials: false,
        }))
        // 学年学期已在首屏初始化阶段写好，这里不再改动，避免覆盖用户选择。
      })
      .catch(error => {
        if (controller.signal.aborted || !alive.current) return
        if (error instanceof DOMException && error.name === 'AbortError') return
        setState(previous => ({
          ...previous, status: 'error',
          error: '班级课表服务无响应，请检查 DSH 是否在运行后重试。',
          timetable: emptyTimetable(), courseCount: 0,
        }))
      })
    return () => { controller.abort() }
  }, [ready, applied.xnm, applied.xqm, applied.grades, applied.colleges, applied.majors, applied.campuses, selectedId, nonce])

  const setFilter = useCallback((next: Partial<ClassFilter>) => {
    setFilterState(previous => {
      const merged = { ...previous, ...next }
      /*
       * 级联重置：改上级要清空下级，否则会出现
       * 「学院A + 专业属于学院B」这种查不到数据的组合。
       */
      if ('campuses' in next && next.campuses !== previous.campuses) {
        merged.colleges = ''
        merged.majors = ''
        merged.grades = ''
      } else if ('colleges' in next && next.colleges !== previous.colleges) {
        merged.majors = ''
        merged.grades = ''
      } else if ('majors' in next && next.majors !== previous.majors) {
        merged.grades = ''
      }
      return merged
    })
  }, [])

  /** 点「筛选」才把表单条件提交为查询条件。 */
  const applyFilter = useCallback(() => {
    setApplied(previous => {
      // 条件没变就不重新查，避免无谓请求（但列表视图要回到列表）。
      const same = (Object.keys(EMPTY_FILTER) as (keyof ClassFilter)[])
        .every(key => previous[key] === filter[key])
      return same ? previous : filter
    })
    setSelectedId('')
  }, [filter])

  const selectClass = useCallback((row: ClassRow) => { setSelectedId(row.bhId) }, [])
  const back = useCallback(() => { setSelectedId('') }, [])
  const reload = useCallback(() => { setNonce(value => value + 1) }, [])

  // 表单条件与已查询条件不同 → 提示用户点「筛选」。
  const dirty = (Object.keys(EMPTY_FILTER) as (keyof ClassFilter)[])
    .some(key => filter[key] !== applied[key])

  const selected = selectedId === ''
    ? undefined
    : state.classes.find(row => row.bhId === selectedId)

  // 级联选项：学院变了重新拉专业，学院/专业变了重新拉年级。
  useEffect(() => {
    const controller = new AbortController()
    const params = new URLSearchParams()
    if (filter.colleges !== '') params.set('colleges', filter.colleges)
    if (filter.majors !== '') params.set('majors', filter.majors)
    const suffix = params.toString() === '' ? '' : `?${params.toString()}`
    void fetch(`${CODEX_UI_API_ENDPOINTS.classCascade}${suffix}`, {
      cache: 'no-store',
      signal: controller.signal,
    })
      .then(async response => {
        if (!response.ok) throw new Error(`cascade ${response.status}`)
        const data = await response.json() as Partial<CascadeOptions>
        if (controller.signal.aborted) return
        setCascade({
          campuses: data.campuses ?? [],
          colleges: data.colleges ?? [],
          majors: data.majors ?? [],
          grades: data.grades ?? [],
        })
      })
      .catch(() => { /* 级联拿不到时保留上一次的选项，不阻断主流程 */ })
    return () => { controller.abort() }
  }, [filter.colleges, filter.majors])

  return {
    ...state,
    selected,
    filter,
    cascade,
    dirty,
    setFilter,
    applyFilter,
    selectClass,
    back,
    reload,
  }
}

/**
 * 单独取一个班级的课表（批量导出用）。
 *
 * 与教师课表同理：批量导出要串行拉几十个班级，走 hook 会引发
 * 几十次重渲染。取不到时返回 undefined，由调用方决定跳过还是标注。
 */
export async function fetchClassSheet(
  row: ClassRow,
  term: { xnm: string; xqm: string },
): Promise<{ timetable: Timetable; termLabel: string } | undefined> {
  const params = new URLSearchParams()
  if (term.xnm !== '') params.set('xnm', term.xnm)
  if (term.xqm !== '') params.set('xqm', term.xqm)
  params.set('bhId', row.bhId)
  try {
    const response = await fetch(`${CODEX_UI_API_ENDPOINTS.classTimetable}?${params.toString()}`, { cache: 'no-store' })
    if (!response.ok) return undefined
    const data = await response.json() as Payload
    return {
      timetable: buildTimetable(data.cells ?? []),
      termLabel: data.termLabel ?? '',
    }
  } catch {
    return undefined
  }
}
