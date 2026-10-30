/**
 * 场地课表取数。
 *
 * 与班级课表同构：先拿场地列表（含筛选选项），选中场地后再取该场地课表。
 * 学年学期、校区、楼栋选项全部来自接口，前端不拼装。
 */
import { usePersistentState } from './persist-state.ts'
import { useCallback, useEffect, useRef, useState } from 'react'
import { CODEX_UI_API_ENDPOINTS } from '../business-api.ts'
import { buildTimetable, emptyTimetable, type Timetable } from './timetable-data.ts'
import { matchClassName } from './class-search.ts'
import { parseWeekQuery } from './week-filter.ts'

export type RoomOption = { value: string; label: string }

export type RoomFilterOptions = {
  years: RoomOption[]
  terms: RoomOption[]
  campuses: RoomOption[]
  buildings: RoomOption[]
  /** campus 是默认校区：场地接口要求校区必须有值。 */
  current: { xnm: string; xqm: string; campus: string }
}

export type RoomRow = {
  cdId: string
  name: string
  code: string
  building: string
  category: string
  seats: string
  campus: string
  term: string
}

export type RoomFilter = {
  campuses: string
  buildings: string
  xnm: string
  xqm: string
  /** 周次："3" 或 "1-3"，空表示整学期。 */
  zcd: string
}

type Payload = {
  ok?: boolean
  mode?: 'list' | 'timetable'
  filterOptions?: RoomFilterOptions
  rooms?: RoomRow[]
  termLabel?: string
  cells?: { weekday: number; section: number; course: string; room: string; weeks: string; classes: string; teacher?: string }[]
  courseCount?: number
  roomLabel?: string
  weekLabel?: string
  error?: string
  needsCredentials?: boolean
}

export type RoomTimetableState = {
  status: 'loading' | 'ready' | 'error'
  filterOptions: RoomFilterOptions | undefined
  rooms: RoomRow[]
  selected: RoomRow | undefined
  termLabel: string
  /** 周次标签（如「第3周」），未筛周次时为空。 */
  weekLabel: string
  timetable: Timetable
  courseCount: number
  error: string | undefined
  needsCredentials: boolean
  dirty: boolean
}

const EMPTY_FILTER: RoomFilter = { campuses: '', buildings: '', xnm: '', xqm: '', zcd: '' }

function query(filter: RoomFilter, cdId?: string): string {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(filter)) {
    if (value !== '') params.set(key, value)
  }
  if (cdId !== undefined && cdId !== '') params.set('cdId', cdId)
  const text = params.toString()
  return text === '' ? '' : `?${text}`
}

export function useRoomTimetable(): RoomTimetableState & {
  filter: RoomFilter
  /** 周次格式错误原因，供界面就地提示。 */
  weekError: 'format' | 'range' | 'order' | undefined
  setFilter: (next: Partial<RoomFilter>) => void
  applyFilter: () => void
  selectRoom: (row: RoomRow) => void
  back: () => void
  reload: () => void
} {
  /*
   * 筛选条件、已应用条件、选中的场地、列表结果都做持久化。
   *
   * 宿主切回对话会把工作台整棵子树卸载，再点回来是全新挂载 ——
   * 不持久化的话选好的条件和查到的课表一离开就没了。
   */
  const [filter, setFilterState] = usePersistentState<RoomFilter>(
    'room-timetable/filter', () => EMPTY_FILTER)
  const [applied, setApplied] = usePersistentState<RoomFilter>(
    'room-timetable/applied', () => EMPTY_FILTER)
  /** 周次格式错误原因；提交前校验，避免把非法值发给教务。 */
  const [weekError, setWeekError] = useState<'format' | 'range' | 'order' | undefined>(undefined)
  const [selectedId, setSelectedId] = usePersistentState('room-timetable/selectedId', '')
  const [nonce, setNonce] = useState(0)
  const initialState: {
    status: 'loading' | 'ready' | 'error'
    filterOptions: RoomFilterOptions | undefined
    rooms: RoomRow[]
    termLabel: string
    /** 周次标签（如「第3周」），未筛周次时为空。 */
    weekLabel: string
    timetable: Timetable
    courseCount: number
    error: string | undefined
    needsCredentials: boolean
  } = {
    status: 'loading',
    filterOptions: undefined,
    rooms: [],
    termLabel: '',
    weekLabel: '',
    timetable: emptyTimetable(),
    courseCount: 0,
    error: undefined,
    needsCredentials: false,
  }
  const [state, setState] = usePersistentState('room-timetable/state', initialState)
  /**
   * 是否已完成首次初始化。
   *
   * **有缓存时直接置 true**：说明上次已经加载过，恢复出来的就是可用结果，
   * 不该再跑一遍首屏 → 列表两连发。
   */
  const [ready, setReady] = useState(
    () => state.status === 'ready' && state.rooms.length > 0,
  )
  const alive = useRef(true)

  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  // 首屏：只取选项与当前学年学期，不查列表。
  useEffect(() => {
    /*
     * 有缓存结果就跳过：否则会重新拉选项、把 applied 覆盖成默认学年学期，
     * 用户上次选的条件和查到的课表会被冲掉。
     */
    if (ready) return
    const controller = new AbortController()
    void fetch(CODEX_UI_API_ENDPOINTS.roomTimetable, { cache: 'no-store', signal: controller.signal })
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
            /*
             * 该接口要求学年学期显式传，校区也必须有值
             *（留空返回 0 条），所以首屏把默认值同时写进表单和查询条件。
             */
            const patch = { xnm: current.xnm, xqm: current.xqm, campuses: current.campus }
            setFilterState(previous => ({ ...previous, ...patch }))
            setApplied(previous => ({ ...previous, ...patch }))
          }
        }
        setReady(true)
      })
      .catch(() => {
        // 首屏取选项失败也放开查询，由列表请求显示真实错误。
        if (controller.signal.aborted || !alive.current) return
        setReady(true)
      })
    return () => { controller.abort() }
  }, [])

  /*
   * 列表 / 课表查询：初始化完成后按 applied 条件发。
   *
   * **有缓存结果时跳过首次执行**，否则刚恢复出来的课表会被立刻重查覆盖
   *（状态先变 loading、行消失），用户看到的就是「又在重新加载」。
   * 要最新数据点「刷新」即可（会改 nonce 绕过这里的拦截）。
   */
  const firstListRun = useRef(true)
  useEffect(() => {
    if (!ready) return
    if (firstListRun.current) {
      firstListRun.current = false
      if (state.status === 'ready' && state.rooms.length > 0) return
    }
    const controller = new AbortController()
    setState(previous => ({ ...previous, status: 'loading', error: undefined }))
    // 点「刷新」时带 bypass=1，绕过 Host 缓存去教务拿最新
    const bypass = nonce === 0 ? '' : `${query(applied, selectedId) === '' ? '?' : '&'}bypass=1`
    void fetch(`${CODEX_UI_API_ENDPOINTS.roomTimetable}${query(applied, selectedId)}${bypass}`, {
      cache: 'no-store',
      signal: controller.signal,
    })
      .then(async response => {
        if (controller.signal.aborted || !alive.current) return
        if (!response.ok) {
          let message = `场地课表服务返回 ${response.status}`
          let needsCredentials = false
          if (response.status === 404) message = '场地课表服务未启用：插件后端未加载，请重启 DSH 后重试。'
          else if (response.status === 401 || response.status === 403) message = '会话已失效，请重新登录 DSH 后重试。'
          else {
            try {
              const body = await response.json() as Payload
              if (typeof body.error === 'string' && body.error !== '') message = body.error
              needsCredentials = body.needsCredentials === true
            } catch { /* 非 JSON 保留状态码文案 */ }
          }
          setState(previous => ({
            ...previous, status: 'error', error: message, needsCredentials,
            rooms: [], timetable: emptyTimetable(), courseCount: 0,
          }))
          return
        }
        const data = await response.json() as Payload
        if (controller.signal.aborted || !alive.current) return
        if (data.mode === 'timetable') {
          const cells = data.cells ?? []
          setState(previous => ({
            ...previous,
            status: 'ready',
            termLabel: data.termLabel ?? '',
            weekLabel: data.weekLabel ?? '',
            timetable: buildTimetable(cells),
            courseCount: data.courseCount ?? new Set(cells.map(cell => cell.course)).size,
            error: undefined,
            needsCredentials: false,
          }))
          return
        }
        setState(previous => ({
          status: 'ready',
          filterOptions: data.filterOptions ?? previous.filterOptions,
          rooms: data.rooms ?? [],
          termLabel: '',
          weekLabel: '',
          timetable: emptyTimetable(),
          courseCount: 0,
          error: undefined,
          needsCredentials: false,
        }))
      })
      .catch(error => {
        if (controller.signal.aborted || !alive.current) return
        if (error instanceof DOMException && error.name === 'AbortError') return
        setState(previous => ({
          ...previous, status: 'error',
          error: '场地课表服务无响应，请检查 DSH 是否在运行后重试。',
          timetable: emptyTimetable(), courseCount: 0,
        }))
      })
    return () => { controller.abort() }
  }, [ready, applied.xnm, applied.xqm, applied.campuses, applied.buildings, applied.zcd, selectedId, nonce])

  const setFilter = useCallback((next: Partial<RoomFilter>) => {
    setFilterState(previous => {
      const merged = { ...previous, ...next }
      // 换校区时清空楼栋（楼栋属于校区）。
      if ('campuses' in next && next.campuses !== previous.campuses) merged.buildings = ''
      return merged
    })
  }, [])

  const applyFilter = useCallback(() => {
    /*
     * 周次是自由文本，教务只认 "3" 和 "1-3"；逗号、负号、字母会让服务端抛异常。
     * 所以提交前先校验，非法就留在原地并给出原因，不把脏输入发出去。
     */
    const week = parseWeekQuery(filter.zcd)
    if (!week.ok) {
      setWeekError(week.reason)
      return
    }
    setWeekError(undefined)
    const normalized: RoomFilter = { ...filter, zcd: week.value }
    // 顺手把表单里的写法规范化（" 1 - 3 " → "1-3"），用户能看到实际提交的值。
    setFilterState(normalized)
    setApplied(previous => {
      const same = (Object.keys(EMPTY_FILTER) as (keyof RoomFilter)[])
        .every(key => previous[key] === normalized[key])
      return same ? previous : normalized
    })
    setSelectedId('')
  }, [filter])

  const selectRoom = useCallback((row: RoomRow) => { setSelectedId(row.cdId) }, [])
  const back = useCallback(() => { setSelectedId('') }, [])
  const reload = useCallback(() => { setNonce(value => value + 1) }, [])

  const dirty = (Object.keys(EMPTY_FILTER) as (keyof RoomFilter)[])
    .some(key => filter[key] !== applied[key])

  const selected = selectedId === '' ? undefined : state.rooms.find(row => row.cdId === selectedId)

  return { ...state, selected, filter, dirty, weekError, setFilter, applyFilter, selectRoom, back, reload }
}

/**
 * 单独取一个场地的课表（批量导出用）。
 *
 * 与班级课表同理：批量导出串行拉多个场地，走 hook 会引发多次重渲染。
 * 取不到时返回 undefined，由调用方决定跳过还是标注。
 */
export async function fetchRoomSheet(
  row: RoomRow,
  term: { xnm: string; xqm: string; campuses: string; zcd: string },
): Promise<{ timetable: Timetable; termLabel: string; weekLabel: string } | undefined> {
  const params = new URLSearchParams()
  if (term.xnm !== '') params.set('xnm', term.xnm)
  if (term.xqm !== '') params.set('xqm', term.xqm)
  if (term.campuses !== '') params.set('campuses', term.campuses)
  if (term.zcd !== '') params.set('zcd', term.zcd)
  params.set('cdId', row.cdId)
  try {
    const response = await fetch(`${CODEX_UI_API_ENDPOINTS.roomTimetable}?${params.toString()}`, { cache: 'no-store' })
    if (!response.ok) return undefined
    const data = await response.json() as Payload
    return {
      timetable: buildTimetable(data.cells ?? []),
      termLabel: data.termLabel ?? '',
      weekLabel: data.weekLabel ?? '',
    }
  } catch {
    return undefined
  }
}

/** 场地名模糊匹配：与班级名一致的关键词规则。 */
export function matchRoomName(row: RoomRow, query: string): boolean {
  return matchClassName(`${row.name} ${row.building} ${row.category}`, query)
}
