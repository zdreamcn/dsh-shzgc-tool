/**
 * 场地课表取数。
 *
 * 与班级课表同构：先拿场地列表（含筛选选项），选中场地后再取该场地课表。
 * 学年学期、校区、楼栋选项全部来自接口，前端不拼装。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { CODEX_UI_API_ENDPOINTS } from '../business-api.ts'
import { buildTimetable, emptyTimetable, type Timetable } from './timetable-data.ts'
import { matchClassName } from './class-search.ts'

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
  error?: string
  needsCredentials?: boolean
}

export type RoomTimetableState = {
  status: 'loading' | 'ready' | 'error'
  filterOptions: RoomFilterOptions | undefined
  rooms: RoomRow[]
  selected: RoomRow | undefined
  termLabel: string
  timetable: Timetable
  courseCount: number
  error: string | undefined
  needsCredentials: boolean
  dirty: boolean
}

const EMPTY_FILTER: RoomFilter = { campuses: '', buildings: '', xnm: '', xqm: '' }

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
  setFilter: (next: Partial<RoomFilter>) => void
  applyFilter: () => void
  selectRoom: (row: RoomRow) => void
  back: () => void
  reload: () => void
} {
  const [filter, setFilterState] = useState<RoomFilter>(EMPTY_FILTER)
  const [applied, setApplied] = useState<RoomFilter>(EMPTY_FILTER)
  const [selectedId, setSelectedId] = useState('')
  const [nonce, setNonce] = useState(0)
  const [ready, setReady] = useState(false)
  const [state, setState] = useState<{
    status: 'loading' | 'ready' | 'error'
    filterOptions: RoomFilterOptions | undefined
    rooms: RoomRow[]
    termLabel: string
    timetable: Timetable
    courseCount: number
    error: string | undefined
    needsCredentials: boolean
  }>({
    status: 'loading',
    filterOptions: undefined,
    rooms: [],
    termLabel: '',
    timetable: emptyTimetable(),
    courseCount: 0,
    error: undefined,
    needsCredentials: false,
  })
  const alive = useRef(true)

  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  // 首屏：只取选项与当前学年学期，不查列表。
  useEffect(() => {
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

  // 列表 / 课表查询：只在初始化完成后按 applied 条件发。
  useEffect(() => {
    if (!ready) return
    const controller = new AbortController()
    setState(previous => ({ ...previous, status: 'loading', error: undefined }))
    void fetch(`${CODEX_UI_API_ENDPOINTS.roomTimetable}${query(applied, selectedId)}`, {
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
  }, [ready, applied.xnm, applied.xqm, applied.campuses, applied.buildings, selectedId, nonce])

  const setFilter = useCallback((next: Partial<RoomFilter>) => {
    setFilterState(previous => {
      const merged = { ...previous, ...next }
      // 换校区时清空楼栋（楼栋属于校区）。
      if ('campuses' in next && next.campuses !== previous.campuses) merged.buildings = ''
      return merged
    })
  }, [])

  const applyFilter = useCallback(() => {
    setApplied(previous => {
      const same = (Object.keys(EMPTY_FILTER) as (keyof RoomFilter)[])
        .every(key => previous[key] === filter[key])
      return same ? previous : filter
    })
    setSelectedId('')
  }, [filter])

  const selectRoom = useCallback((row: RoomRow) => { setSelectedId(row.cdId) }, [])
  const back = useCallback(() => { setSelectedId('') }, [])
  const reload = useCallback(() => { setNonce(value => value + 1) }, [])

  const dirty = (Object.keys(EMPTY_FILTER) as (keyof RoomFilter)[])
    .some(key => filter[key] !== applied[key])

  const selected = selectedId === '' ? undefined : state.rooms.find(row => row.cdId === selectedId)

  return { ...state, selected, filter, dirty, setFilter, applyFilter, selectRoom, back, reload }
}

/** 场地名模糊匹配：与班级名一致的关键词规则。 */
export function matchRoomName(row: RoomRow, query: string): boolean {
  return matchClassName(`${row.name} ${row.building} ${row.category}`, query)
}
