/**
 * 三个课表视图共用的导出状态。
 *
 * 单张导出与批量导出都会用到：
 *   - 选目录（宿主 uiWorkspace.pickDirectory）
 *   - 生成打印 HTML
 *   - 调 Host 落盘 / 无浏览器时降级打印
 *
 * 单独抽出来是因为教师、班级、场地三个视图的导出行为完全一致，
 * 差别只在「怎么把对象变成 PrintSheet」，那部分由各视图自己传进来。
 */
import { useCallback, useState } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { NS } from './locales.ts'
import type { PrintSheet } from './timetable-print.ts'
import { printFallback, runTimetableExport, type DirectoryPicker } from './timetable-export.ts'

export type ExportState = {
  /** 正在导出（单张时用来禁用按钮）。 */
  busy: boolean
  /** 最近一次结果文字，展示在按钮旁。 */
  message: string
  /** 是否成功（决定提示颜色）。 */
  ok: boolean
}

/** 一次导出完成后的结果，交给界面弹窗展示。 */
export type ExportReport = {
  files: string[]
  failures: { name: string; reason: string }[]
  batch: boolean
}

export type ExportController = ExportState & {
  /** 导出单张课表。 */
  exportOne: (sheet: PrintSheet) => Promise<void>
  /** 批量导出（由弹窗自己驱动，这里只提供落盘能力）。 */
  exportMany: (sheets: readonly PrintSheet[]) => Promise<void>
  /** 没有 Chrome/Edge 时的降级打印。 */
  fallbackPrint: (sheets: readonly PrintSheet[]) => boolean
  /** 待展示的结果弹窗；无弹窗时为 undefined。 */
  report: ExportReport | undefined
  /** 关闭结果弹窗。 */
  dismissReport: () => void
}

/** @param picker 宿主目录选择服务；@param t 文案函数 */
export function useTimetableExport(
  picker: DirectoryPicker | undefined,
  t: TranslateNS<typeof NS>,
): ExportController {
  const [state, setState] = useState<ExportState>({ busy: false, message: '', ok: false })
  const [report, setReport] = useState<ExportReport | undefined>(undefined)
  // 把带命名空间的 t 收窄成普通取串函数，供只关心文案的底层模块使用
  const text = useCallback((key: string): string => t(key as Parameters<typeof t>[0]), [t])

  const exportMany = useCallback(async (sheets: readonly PrintSheet[]) => {
    if (sheets.length === 0) return
    setState({ busy: true, message: '', ok: false })
    const outcome = await runTimetableExport(sheets, picker)
    if (outcome.cancelled) {
      setState({ busy: false, message: '', ok: false })
      return
    }
    if (outcome.browserMissing) {
      const printed = printFallback(sheets)
      setState({
        busy: false,
        message: printed ? text('timetable.export.printFallback') : outcome.error,
        ok: printed,
      })
      return
    }
    if (outcome.ok) {
      const first = outcome.files[0] ?? ''
      const summary = sheets.length === 1
        ? text('timetable.export.oneDone').replace('{path}', first)
        : text('timetable.export.done').replace('{count}', String(outcome.files.length))
      setState({ busy: false, message: summary, ok: true })
      // 成功必须弹窗告知（含落盘位置），只留一行小字容易被忽略
      setReport({ files: outcome.files, failures: outcome.failures, batch: sheets.length > 1 })
      return
    }
    setState({ busy: false, message: outcome.error === '' ? text('timetable.export.failed') : outcome.error, ok: false })
    // 失败也要弹窗，把原因和失败项说清楚
    setReport({ files: outcome.files, failures: outcome.failures.length > 0 ? outcome.failures : [{ name: text('timetable.export.pdf'), reason: outcome.error }], batch: sheets.length > 1 })
  }, [picker, text])

  const exportOne = useCallback(async (sheet: PrintSheet) => {
    await exportMany([sheet])
  }, [exportMany])

  const fallbackPrint = useCallback((sheets: readonly PrintSheet[]) => printFallback(sheets), [])
  const dismissReport = useCallback(() => { setReport(undefined) }, [])

  return { ...state, exportOne, exportMany, fallbackPrint, report, dismissReport }
}
