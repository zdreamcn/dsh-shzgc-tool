/**
 * 教师课表数据源：学年 → 学期 → 教师名单 三级联动。
 *
 * 交互：
 *   1. 改学年/学期 → 自动重新拉取该学期的教师名册（联动，不点按钮）
 *   2. 名册刷新后，若之前选的老师不在新名单里，自动回退到本人/第一位
 *   3. 选中老师后点「查看」→ 才查课表
 *
 * 两条请求流职责分离，避免互相覆盖：
 *   - 名册流：跟着 filter 的学年学期走，只更新 teachers/self
 *   - 课表流：跟着「查看」时锁定的条件走，只更新课表
 */
import { usePersistentState } from './persist-state.ts'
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
  /** 当前展示的是谁：老师姓名（查看成功后才有）。 */
  teacherLabel: string
  /** 是否正在看本人。 */
  isSelf: boolean
  termLabel: string
  timetable: Timetable
  courseCount: number
  error: string | undefined
  needsCredentials: boolean
  /** 表单与「已查看」的课表是否有差异（用于「查看」按钮高亮）。 */
  dirty: boolean
}

const EMPTY_TERM = { xnm: '', xqm: '' }

export function useTeacherTimetable(): TeacherTimetableState & {
  filter: TeacherFilter
  setFilter: (next: Partial<TeacherFilter>) => void
  /** 按当前选中的学年/学期/老师查看课表。 */
  view: () => void
  /** 一键回到本人课表（当前选中的学年学期）。 */
  backToSelf: () => void
  reload: () => void
} {
  /*
   * 学年学期、教师工号、正在查看的课表、列表结果都做持久化。
   *
   * 宿主切回对话会把工作台整棵子树卸载，再点回来是全新挂载 ——
   * 不持久化的话选好的学期和查到的课表一离开就没了。
   */
  const [term, setTermState] = usePersistentState<{ xnm: string; xqm: string }>(
    'teacher-timetable/term', () => EMPTY_TERM)
  const [jgh, setJghState] = usePersistentState('teacher-timetable/jgh', '')
  const [viewing, setViewing] = usePersistentState<{ xnm: string; xqm: string; jgh: string } | null>(
    'teacher-timetable/viewing', () => null)
  const [nonce, setNonce] = useState(0)
  const initialState: Omit<TeacherTimetableState, 'dirty'> = {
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
  }
  const [state, setState] = usePersistentState('teacher-timetable/state', initialState)
  /**
   * 是否已完成首次初始化。
   *
   * **有缓存结果时直接置 true**：上次已经加载过，恢复出来的就是可用结果，
   * 不该再跑一遍首屏 → 列表两连发。
   */
  const [ready, setReady] = useState(
    () => state.status === 'ready' && state.teachers.length > 0,
  )
  const alive = useRef(true)
  /** 已取名册的学年学期，避免首屏后名册流重复请求。 */
  const fetchedRosterKey = useRef('')
  /** 名册 effect 是否还没跑过首次（有缓存时要跳过）。 */
  const firstRosterRun = useRef(true)

  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  // 首屏：只取选项与当前学期名册，然后自动查看本人课表。
  useEffect(() => {
    /*
     * 有缓存结果就跳过：否则会重新拉名册、把 viewing/term 覆盖成默认值，
     * 用户上次看的课表就被冲掉了。
     */
    if (ready) return
    const controller = new AbortController()
    void fetch(`${CODEX_UI_API_ENDPOINTS.teacherTimetable}${nonce === 0 ? '' : '?bypass=1'}`, { cache: 'no-store', signal: controller.signal })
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

        // 默认：当前学期 + 本人（本人不在名册就退回第一位）。
        const current = options?.current
        const first = { xnm: current?.xnm ?? '', xqm: current?.xqm ?? '' }
        const firstJgh = self?.jgh ?? teachers[0]?.jgh ?? ''
        fetchedRosterKey.current = `${first.xnm}\u0000${first.xqm}`
        setTermState(first)
        setJghState(firstJgh)
        setViewing({ ...first, jgh: firstJgh })
        setReady(true)
      })
      .catch(() => {
        if (controller.signal.aborted || !alive.current) return
        setState(previous => ({ ...previous, status: 'error', error: '无法连接教师课表服务。' }))
        setReady(true)
      })
    return () => { controller.abort() }
  }, [])

  // 名册流：学年/学期变化 → 自动重新拉该学期名册。
  useEffect(() => {
    if (!ready) return
    const key = `${term.xnm}\u0000${term.xqm}`
    if (key === '\u0000' || fetchedRosterKey.current === key) return
    /*
     * 有缓存时跳过首次：`fetchedRosterKey` 是 ref，重挂后是空的，
     * 会把刚恢复的名册再拉一遍（并且把 teachers 覆盖掉）。
     * 用缓存的 teachers 视为「已拉过」，用户改学期才会真正再拉。
     */
    if (firstRosterRun.current) {
      firstRosterRun.current = false
      if (state.teachers.length > 0) {
        fetchedRosterKey.current = key
        return
      }
    }
    fetchedRosterKey.current = key
    const controller = new AbortController()
    const query = new URLSearchParams()
    if (term.xnm !== '') query.set('xnm', term.xnm)
    if (term.xqm !== '') query.set('xqm', term.xqm)
    if (nonce !== 0) query.set('bypass', '1')
    void fetch(`${CODEX_UI_API_ENDPOINTS.teacherTimetable}?${query.toString()}`, {
      cache: 'no-store',
      signal: controller.signal,
    })
      .then(async response => {
        if (controller.signal.aborted || !alive.current) return
        if (!response.ok) return
        const data = await response.json() as Payload
        if (controller.signal.aborted || !alive.current) return
        const teachers = data.teachers ?? []
        const self = data.self
        setState(previous => ({ ...previous, teachers, self }))
        // 若之前选的老师不在新名单里，自动回退到本人/第一位。
        setJghState(previous => {
          if (previous !== '' && teachers.some(t => t.jgh === previous)) return previous
          return self?.jgh ?? teachers[0]?.jgh ?? ''
        })
      })
      .catch(() => { /* 名册失败不打断已展示内容，下次切换会重试 */ })
    return () => { controller.abort() }
  }, [ready, term.xnm, term.xqm])

  // 课表流：点「查看」或回到本人时，按锁定的条件查课表。
  useEffect(() => {
    if (!ready || viewing === null) return
    if (viewing.jgh === '') {
      setState(previous => ({ ...previous, status: 'ready', timetable: emptyTimetable(), courseCount: 0 }))
      return
    }
    const controller = new AbortController()
    setState(previous => ({ ...previous, status: 'loading', error: undefined }))
    const query = new URLSearchParams({ jgh: viewing.jgh })
    if (viewing.xnm !== '') query.set('xnm', viewing.xnm)
    if (viewing.xqm !== '') query.set('xqm', viewing.xqm)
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
          self: data.self ?? previous.self,
          error: undefined,
          needsCredentials: false,
        }))
        // 服务端可能在切学期后回退了老师，同步回表单和已查看条件。
        if (typeof data.selectedJgh === 'string' && data.selectedJgh !== '') {
          setJghState(previous => (previous === data.selectedJgh ? previous : data.selectedJgh!))
          setViewing(previous => (previous !== null && previous.jgh === data.selectedJgh ? previous : { ...viewing, jgh: data.selectedJgh! }))
        }
      })
      .catch(error => {
        if (controller.signal.aborted || !alive.current) return
        if ((error as Error).name === 'AbortError') return
        setState(previous => ({ ...previous, status: 'error', error: '无法连接教师课表服务。' }))
      })
    return () => { controller.abort() }
  }, [ready, viewing, nonce])

  const setFilter = useCallback((next: Partial<TeacherFilter>) => {
    if (next.xnm !== undefined || next.xqm !== undefined) {
      setTermState(previous => ({
        xnm: next.xnm ?? previous.xnm,
        xqm: next.xqm ?? previous.xqm,
      }))
    }
    if (next.jgh !== undefined) setJghState(next.jgh)
  }, [])

  const view = useCallback(() => {
    setViewing({ ...term, jgh })
  }, [term, jgh])

  const backToSelf = useCallback(() => {
    const target = state.self?.jgh ?? ''
    if (target === '') return
    setJghState(target)
    setViewing({ ...term, jgh: target })
  }, [term, state.self])

  const reload = useCallback(() => { setNonce(value => value + 1) }, [])

  const filter: TeacherFilter = { ...term, jgh }
  const dirty = viewing === null
    ? false
    : filter.jgh !== viewing.jgh || filter.xnm !== viewing.xnm || filter.xqm !== viewing.xqm

  return { ...state, dirty, filter, setFilter, view, backToSelf, reload }
}

/**
 * 单独取一位老师的课表（批量导出用）。
 *
 * 不放进 hook：批量导出要串行拉几十位老师，用 hook 会触发几十次
 * 重渲染，而且导出过程与页面当前展示的那份课表无关。
 *
 * 取不到数据时返回 undefined，由调用方决定「跳过」还是「标注无课」。
 */
export async function fetchTeacherSheet(
  teacher: { jgh: string; name: string },
  term: { xnm: string; xqm: string },
): Promise<{ timetable: Timetable; termLabel: string } | undefined> {
  const query = new URLSearchParams({ jgh: teacher.jgh })
  if (term.xnm !== '') query.set('xnm', term.xnm)
  if (term.xqm !== '') query.set('xqm', term.xqm)
  try {
    const response = await fetch(`${CODEX_UI_API_ENDPOINTS.teacherTimetable}?${query.toString()}`, { cache: 'no-store' })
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
