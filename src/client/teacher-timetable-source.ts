/**
 * 教师课表数据源。
 *
 * 行为与另外两种课表一致：下拉改动不自动刷新，「筛选」才提交，
 * 避免"只是翻一下选项"也去打教务。
 *
 * 首屏两步：先拿名册（含本人），再按本人 + 当前学期查课表。
 * 名册为空时不能停在加载态，必须给出可读的原因。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { CODEX_UI_API_ENDPOINTS } from '../business-api.ts'
import { buildTimetable, emptyTimetable, type Timetable } from './timetable-data.ts'

export type TeacherOption = {
  jgh: string
  jghId: string
  name: string
  college: string
}

export type TermOption = { value: string; label: string }

export type TeacherFilterOptions = {
  years: TermOption[]
  terms: TermOption[]
  current: { xnm: string; xqm: string }
}

export type TeacherFilter = {
  xnm: string
  xqm: string
  /** 工号；空表示还没选。 */
  jgh: string
}

type Payload = {
  ok?: boolean
  mode?: 'list' | 'timetable'
  filterOptions?: TeacherFilterOptions
  teachers?: TeacherOption[]
  self?: { jgh: string; name: string }
  termLabel?: string
  cells?: { weekday: number; section: number; course: string; room: string; weeks: string; classes: string; teacher?: string }[]
  courseCount?: number
  teacherLabel?: string
  selectedJgh?: string
  isSelf?: boolean
  error?: string
  needsCredentials?: boolean
}

export type TeacherTimetableState = {
  status: 'loading' | 'ready' | 'error'
  filterOptions: TeacherFilterOptions | undefined
  teachers: TeacherOption[]
  self: { jgh: string; name: string } | undefined
  /** 当前展示的是谁：老师姓名（查询成功后才有）。 */
  teacherLabel: string
  /** 是否正在看本人。 */
  isSelf: boolean
  termLabel: string
  timetable: Timetable
  courseCount: number
  error: string | undefined
  needsCredentials: boolean
  dirty: boolean
}

const EMPTY_FILTER: TeacherFilter = { xnm: '', xqm: '', jgh: '' }

export function useTeacherTimetable(): TeacherTimetableState & {
  filter: TeacherFilter
  setFilter: (next: Partial<TeacherFilter>) => void
  applyFilter: () => void
  /** 一键回到本人课表（当前学期）。 */
  backToSelf: () => void
  reload: () => void
} {
  const [filter, setFilterState] = useState<TeacherFilter>(EMPTY_FILTER)
  const [applied, setApplied] = useState<TeacherFilter>(EMPTY_FILTER)
  const [nonce, setNonce] = useState(0)
  const [ready, setReady] = useState(false)
  const [state, setState] = useState<Omit<TeacherTimetableState, 'dirty'>>({
    status: 'loading',
    filterOptions: undefined,
    teachers: [],
    self: undefined,
    teacherLabel: '',
    isSelf: false,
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

  // 首屏：只取名册与选项，不查课表。
  useEffect(() => {
    const controller = new AbortController()
    void fetch(CODEX_UI_API_ENDPOINTS.teacherTimetable, { cache: 'no-store', signal: controller.signal })
      .then(async response => {
        if (controller.signal.aborted || !alive.current) return
        if (!response.ok) {
          let message = `教师课表服务返回 ${response.status}`
          if (response.status === 404) message = '教师课表服务未启用：插件后端未加载，请重启 DSH 后重试。'
          if (response.status === 428) message = '需要先登录本校教务账号。'
          setState(previous => ({
            ...previous,
            status: 'error',
            error: message,
            needsCredentials: response.status === 428,
          }))
          setReady(true)
          return
        }
        const data = await response.json() as Payload
        if (controller.signal.aborted || !alive.current) return
        const options = data.filterOptions
        const teachers = data.teachers ?? []
        const self = data.self
        setState(previous => ({
          ...previous,
          filterOptions: options ?? previous.filterOptions,
          teachers,
          self,
        }))

        /*
         * 默认看本人 + 当前学期；本人不在名册里（如管理员账号）就退回第一位老师，
         * 都没有则保持空，由界面提示原因而不是一直转圈。
         */
        const current = options?.current
        const initial: TeacherFilter = {
          xnm: current?.xnm ?? '',
          xqm: current?.xqm ?? '',
          jgh: self?.jgh ?? teachers[0]?.jgh ?? '',
        }
        setFilterState(initial)
        setApplied(initial)
        setReady(true)
      })
      .catch(() => {
        if (controller.signal.aborted || !alive.current) return
        setState(previous => ({ ...previous, status: 'error', error: '无法连接教师课表服务。' }))
        setReady(true)
      })
    return () => { controller.abort() }
  }, [])

  // 课表查询：只在初始化完成且选好老师后发。
  useEffect(() => {
    if (!ready) return
    if (applied.jgh === '') {
      setState(previous => ({ ...previous, status: 'ready', timetable: emptyTimetable(), courseCount: 0 }))
      return
    }
    const controller = new AbortController()
    setState(previous => ({ ...previous, status: 'loading', error: undefined }))
    const query = new URLSearchParams({ jgh: applied.jgh })
    if (applied.xnm !== '') query.set('xnm', applied.xnm)
    if (applied.xqm !== '') query.set('xqm', applied.xqm)
    void fetch(`${CODEX_UI_API_ENDPOINTS.teacherTimetable}?${query.toString()}`, {
      cache: 'no-store',
      signal: controller.signal,
    })
      .then(async response => {
        if (controller.signal.aborted || !alive.current) return
        if (!response.ok) {
          let message = `教师课表服务返回 ${response.status}`
          let needsCredentials = false
          if (response.status === 404) message = '教师课表服务未启用：插件后端未加载，请重启 DSH 后重试。'
          if (response.status === 428) { message = '需要先登录本校教务账号。'; needsCredentials = true }
          if (response.status === 503) {
            const body = await response.json().catch(() => ({})) as { error?: string }
            if (typeof body.error === 'string' && body.error !== '') message = body.error
          }
          setState(previous => ({ ...previous, status: 'error', error: message, needsCredentials }))
          return
        }
        const data = await response.json() as Payload
        if (controller.signal.aborted || !alive.current) return
        const cells = data.cells ?? []
        setState(previous => ({
          ...previous,
          status: 'ready',
          termLabel: data.termLabel ?? '',
          teacherLabel: data.teacherLabel ?? '',
          isSelf: data.isSelf === true,
          timetable: buildTimetable(cells),
          courseCount: data.courseCount ?? new Set(cells.map(cell => cell.course)).size,
          teachers: data.teachers !== undefined && data.teachers.length > 0 ? data.teachers : previous.teachers,
          self: data.self ?? previous.self,
          error: undefined,
          needsCredentials: false,
        }))
        // 服务端可能在切学期后回退了老师（原老师不在新学期名册里），同步回 filter/applied。
        if (typeof data.selectedJgh === 'string' && data.selectedJgh !== '') {
          setFilterState(previous => (previous.jgh === data.selectedJgh ? previous : { ...previous, jgh: data.selectedJgh! }))
          setApplied(previous => (previous.jgh === data.selectedJgh ? previous : { ...previous, jgh: data.selectedJgh! }))
        }
      })
      .catch(error => {
        if (controller.signal.aborted || !alive.current) return
        if ((error as Error).name === 'AbortError') return
        setState(previous => ({ ...previous, status: 'error', error: '无法连接教师课表服务。' }))
      })
    return () => { controller.abort() }
  }, [ready, applied.jgh, applied.xnm, applied.xqm, nonce])

  const setFilter = useCallback((next: Partial<TeacherFilter>) => {
    setFilterState(previous => ({ ...previous, ...next }))
  }, [])

  const applyFilter = useCallback(() => {
    setApplied(filter)
  }, [filter])

  const backToSelf = useCallback(() => {
    const jgh = state.self?.jgh ?? ''
    if (jgh === '') return
    const next: TeacherFilter = { ...filter, jgh }
    setFilterState(next)
    setApplied(next)
  }, [filter, state.self])

  const reload = useCallback(() => { setNonce(value => value + 1) }, [])

  const dirty = filter.jgh !== applied.jgh || filter.xnm !== applied.xnm || filter.xqm !== applied.xqm

  return { ...state, dirty, filter, setFilter, applyFilter, backToSelf, reload }
}
