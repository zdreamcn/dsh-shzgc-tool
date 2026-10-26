/**
 * 带班课表取数：一次拿多个班级的整周课表，按「星期 → 班级 → 节次」组织。
 *
 * 为什么逐个班拉而不是找批量接口：教务只提供「按 bhId 查单个班级课表」，
 * 没有多班级合并查询。老师带的班通常 2~6 个，串行拉完可以接受；
 * 并发拉反而容易被教务限流，所以这里顺序执行。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { CODEX_UI_API_ENDPOINTS } from '../business-api.ts'
import { buildTimetable, type Timetable } from './timetable-data.ts'
import type { ClassRow } from './class-timetable-source.ts'

/** 一个班级的整周课表。 */
export type ClassWeek = {
  row: ClassRow
  timetable: Timetable
}

export type MyClassesWeekState = {
  status: 'idle' | 'loading' | 'ready' | 'error'
  /** 已取到的班级课表，顺序与传入的班级顺序一致。 */
  weeks: ClassWeek[]
  /** 取数失败的班级名。 */
  failed: string[]
  termLabel: string
  error: string | undefined
  needsCredentials: boolean
}

type Payload = {
  ok?: boolean
  mode?: 'list' | 'timetable'
  termLabel?: string
  cells?: { weekday: number; section: number; course: string; room: string; weeks: string; classes: string; teacher?: string }[]
  error?: string
  needsCredentials?: boolean
}

/** 拉一个班级的整周课表。 */
async function fetchOneClassWeek(
  row: ClassRow,
  term: { xnm: string; xqm: string },
  signal: AbortSignal,
  bypass: boolean,
): Promise<{ timetable: Timetable; termLabel: string } | undefined> {
  const params = new URLSearchParams()
  if (term.xnm !== '') params.set('xnm', term.xnm)
  if (term.xqm !== '') params.set('xqm', term.xqm)
  params.set('bhId', row.bhId)
  // 点「刷新」时带 bypass=1，绕过 Host 缓存；平时用缓存，多个班也能秒开
  if (bypass) params.set('bypass', '1')
  try {
    const response = await fetch(`${CODEX_UI_API_ENDPOINTS.classTimetable}?${params.toString()}`, { cache: 'no-store', signal })
    if (!response.ok) return undefined
    const data = await response.json() as Payload
    return { timetable: buildTimetable(data.cells ?? []), termLabel: data.termLabel ?? '' }
  } catch {
    return undefined
  }
}

/**
 * 按班级清单拉整周课表。
 *
 * @param rows 要展示的班级（已按老师勾选过滤）
 * @param term 学年学期
 */
export function useMyClassesWeek(
  rows: readonly ClassRow[],
  term: { xnm: string; xqm: string },
): MyClassesWeekState & { reload: () => void } {
  const [state, setState] = useState<MyClassesWeekState>({
    status: 'idle', weeks: [], failed: [], termLabel: '', error: undefined, needsCredentials: false,
  })
  /** 点「刷新」时递增，作为重新取数的触发器。 */
  const [nonce, setNonce] = useState(0)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  // 用 id 列表做依赖，避免数组引用变化导致重复请求
  const key = rows.map(row => row.bhId).join(',')
  useEffect(() => {
    if (rows.length === 0) {
      setState({ status: 'idle', weeks: [], failed: [], termLabel: '', error: undefined, needsCredentials: false })
      return
    }
    const controller = new AbortController()
    setState(previous => ({ ...previous, status: 'loading', error: undefined }))
    void (async () => {
      const weeks: ClassWeek[] = []
      const failed: string[] = []
      let termLabel = ''
      let needsCredentials = false
      for (const row of rows) {
        if (controller.signal.aborted || !alive.current) return
        const result = await fetchOneClassWeek(row, term, controller.signal, nonce !== 0)
        if (result === undefined) {
          failed.push(row.name)
          continue
        }
        if (termLabel === '' && result.termLabel !== '') termLabel = result.termLabel
        weeks.push({ row, timetable: result.timetable })
      }
      if (controller.signal.aborted || !alive.current) return
      // 全部失败时才报错；部分失败仍展示成功的那些，并列出失败班级
      if (weeks.length === 0) {
        setState({
          status: 'error', weeks: [], failed, termLabel: '',
          error: '没有取到任何班级的课表，请检查教务登录后重试。', needsCredentials,
        })
        return
      }
      setState({ status: 'ready', weeks, failed, termLabel, error: undefined, needsCredentials })
    })()
    return () => { controller.abort() }
  }, [key, term.xnm, term.xqm, nonce])

  const reload = useCallback(() => { setNonce(value => value + 1) }, [])
  return { ...state, reload }
}
