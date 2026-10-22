/**
 * 课表取数：调 Host 端 `/api/dsh-codex-ui/timetable`。
 *
 * 学年学期选项、当前学期、学期显示名**全部来自接口**，前端不做任何本地拼装，
 * 也不按本机时钟推算当前学期（校内服务器与终端时钟可能不一致）。
 *
 * 关键约定：教务接口失败时 Host 返回 503 + 中文原因，
 * 这里必须把失败与「本学期没有课」区分开，否则用户会误以为老师没课。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { CODEX_UI_API_ENDPOINTS } from '../business-api.ts'
import { buildTimetable, emptyTimetable, type Timetable } from './timetable-data.ts'

export type TermOption = { value: string; label: string; selected: boolean }

/** 用户选择的学年学期；空表示「跟随教务当前学期」。 */
export type TermSelection = { xnm: string; xqm: string }

export type TimetableState = {
  status: 'loading' | 'ready' | 'error'
  /** 接口返回的学期显示名。 */
  termLabel: string
  timetable: Timetable
  courseCount: number
  error: string | undefined
  /** 本次查询的学年学期。 */
  selection: TermSelection
  /** 学年下拉选项（来自接口）。 */
  years: TermOption[]
  /** 学期下拉选项（来自接口）。 */
  terms: TermOption[]
}

type Payload = {
  ok?: boolean
  xnm?: string
  xqm?: string
  termLabel?: string
  cells?: { weekday: number; section: number; course: string; room: string; weeks: string; classes: string; teacher?: string }[]
  courseCount?: number
  years?: TermOption[]
  terms?: TermOption[]
  error?: string
}

/**
 * 拉取课表。
 *
 * @param selection 为空表示用教务当前的学年学期（服务端决定）。
 */
export function useTimetable(selection?: TermSelection): TimetableState & {
  reload: () => void
  setSelection: (next: TermSelection) => void
} {
  // 空值 = 跟随服务端当前学期，避免用本机时间猜。
  const [inner, setInner] = useState<TermSelection>(() => selection ?? { xnm: '', xqm: '' })
  const [state, setState] = useState<Omit<TimetableState, 'selection'>>({
    status: 'loading',
    termLabel: '',
    timetable: emptyTimetable(),
    courseCount: 0,
    error: undefined,
    years: [],
    terms: [],
  })
  const [nonce, setNonce] = useState(0)
  const alive = useRef(true)

  useEffect(() => {
    if (selection !== undefined) {
      setInner(previous => previous.xnm === selection.xnm && previous.xqm === selection.xqm ? previous : selection)
    }
  }, [selection?.xnm, selection?.xqm])

  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    setState(previous => ({ ...previous, status: 'loading', error: undefined }))
    const query = new URLSearchParams()
    // 只在用户明确选过时才带参数；否则让服务端给出「当前学年学期」。
    if (inner.xnm !== '') query.set('xnm', inner.xnm)
    if (inner.xqm !== '') query.set('xqm', inner.xqm)
    const suffix = query.size === 0 ? '' : `?${query.toString()}`
    void fetch(`${CODEX_UI_API_ENDPOINTS.timetable}${suffix}`, {
      cache: 'no-store',
      signal: controller.signal,
    })
      .then(async response => {
        if (controller.signal.aborted || !alive.current) return
        /*
         * 先看状态码再解析：路由未注册时宿主回 404 且通常不是 JSON，
         * 直接 response.json() 会抛错并被下面的 catch 捕成「无法连接教务服务」，
         * 把「插件 Host 端没加载」误报成「教务连不上」。
         */
        if (!response.ok) {
          setState(previous => ({
            ...previous,
            status: 'error',
            termLabel: '',
            timetable: emptyTimetable(),
            courseCount: 0,
            error: response.status === 404
              ? '课表服务未启用：插件后端未加载，请重启 DSH 后重试。'
              : response.status === 401 || response.status === 403
                ? '会话已失效，请重新登录 DSH 后重试。'
                : `课表服务返回 ${response.status}，请稍后重试。`,
          }))
          return
        }
        const data = await response.json() as Payload
        if (controller.signal.aborted || !alive.current) return
        if (data.ok === true) {
          const cells = data.cells ?? []
          const years = data.years ?? []
          const terms = data.terms ?? []
          setState({
            status: 'ready',
            termLabel: data.termLabel ?? '',
            timetable: buildTimetable(cells),
            courseCount: data.courseCount ?? new Set(cells.map(cell => cell.course)).size,
            error: undefined,
            years,
            terms,
          })
          // 服务端回填当前学年学期后同步到选择状态，使下拉框与实际查询一致。
          if (data.xnm !== undefined && data.xqm !== undefined) {
            setInner(previous => previous.xnm === data.xnm && previous.xqm === data.xqm
              ? previous
              : { xnm: data.xnm!, xqm: data.xqm! })
          }
          return
        }
        setState(previous => ({
          ...previous,
          status: 'error',
          termLabel: '',
          timetable: emptyTimetable(),
          courseCount: 0,
          error: data.error ?? '教务系统暂时无法访问，请稍后重试。',
        }))
      })
      .catch(error => {
        if (controller.signal.aborted || !alive.current) return
        if (error instanceof DOMException && error.name === 'AbortError') return
        setState(previous => ({
          ...previous,
          status: 'error',
          termLabel: '',
          timetable: emptyTimetable(),
          courseCount: 0,
          // 能走到这里说明请求发出了但没拿到可用响应（网络中断/解析失败等）。
          error: '课表服务无响应，请检查 DSH 是否在运行后重试。',
        }))
      })
    return () => { controller.abort() }
  }, [inner.xnm, inner.xqm, nonce])

  const reload = useCallback(() => { setNonce(value => value + 1) }, [])
  const setSelection = useCallback((next: TermSelection) => {
    setInner(previous => previous.xnm === next.xnm && previous.xqm === next.xqm ? previous : next)
  }, [])

  return { ...state, selection: inner, reload, setSelection }
}
