/**
 * 课表 PDF 导出的客户端编排。
 *
 * 分三步：
 *   1. 弹系统「选择文件夹」对话框（宿主 uiWorkspace.pickDirectory）
 *   2. 把课表拼成打印 HTML（timetable-print.ts）
 *   3. POST 给 Host，由它调无头浏览器落盘
 *
 * 目录选择用原生对话框而不是浏览器下载：需求要的是「另存为」，
 * 下载目录无法指定，且下载完还得用户自己去翻。
 */
import { CODEX_UI_API_ENDPOINTS } from '../business-api.ts'
import { buildPrintHtml, exportFileName, type PrintSheet } from './timetable-print.ts'

/** 宿主目录选择能力（只用到 pickDirectory）。 */
export type DirectoryPicker = {
  pickDirectory?: () => Promise<string | null>
}

export type ExportOutcome = {
  ok: boolean
  /** 成功写出的文件绝对路径。 */
  files: string[]
  /** 失败的条目。 */
  failures: { name: string; reason: string }[]
  /** 用户取消了目录选择。 */
  cancelled: boolean
  /** 机器上没有 Chrome/Edge，需要降级到浏览器打印。 */
  browserMissing: boolean
  error: string
}

/** 弹原生目录选择框；宿主没提供该能力时返回 undefined。 */
export async function chooseExportDirectory(picker: DirectoryPicker | undefined): Promise<string | null | undefined> {
  if (typeof picker?.pickDirectory !== 'function') return undefined
  try {
    return await picker.pickDirectory()
  } catch {
    // 用户取消或宿主报错都按「没选到目录」处理，不抛给上层
    return null
  }
}

/** 供界面直接传给 WorkspacePanel 的适配器：能力缺失时返回 null 而不是 undefined。 */
export function directoryPickerAdapter(
  picker: DirectoryPicker | undefined,
): (() => Promise<string | null>) | undefined {
  if (typeof picker?.pickDirectory !== 'function') return undefined
  return async () => {
    const chosen = await chooseExportDirectory(picker)
    return chosen ?? null
  }
}

/** 把一张课表转成导出任务。 */
export function sheetToJob(sheet: PrintSheet, date: Date): { name: string; html: string } {
  const generatedAt = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
  return {
    name: exportFileName(sheet, date),
    html: buildPrintHtml([sheet], generatedAt),
  }
}

/**
 * 把多张课表合成一个导出任务。
 *
 * HTML 里每张课表是一个 .sheet，各自 page-break-after:always，
 * 因此渲染出来就是一个多页 PDF —— 每个对象各占一页。
 * 文件名用「课表类型-全部N份-日期」，避免和单个对象的文件重名。
 */
export function mergedJob(sheets: readonly PrintSheet[], date: Date): { name: string; html: string } {
  const generatedAt = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
  const stamp = `${date.getFullYear()}${String(date.getMonth() + 1).padStart(2, '0')}${String(date.getDate()).padStart(2, '0')}`
  const kind = sheets[0]?.kind ?? '课表'
  const term = (sheets[0]?.term ?? '').replace(/\s+/g, '')
  const name = [kind, `全部${sheets.length}份`, term, stamp].filter(part => part !== '').join('-')
  return { name, html: buildPrintHtml(sheets, generatedAt) }
}

/**
 * 执行一次导出。
 *
 * @param sheets 要导出的课表（单张就传一个元素）
 * @param picker 宿主目录选择服务
 * @param date 时间戳来源，测试可固定
 * @param options.singleFile 为 true 时把所有课表合成一个多页 PDF；
 *        否则每张课表一个独立文件（默认）
 */
export async function runTimetableExport(
  sheets: readonly PrintSheet[],
  picker: DirectoryPicker | undefined,
  date: Date = new Date(),
  options: { singleFile?: boolean } = {},
): Promise<ExportOutcome> {
  const empty: ExportOutcome = { ok: false, files: [], failures: [], cancelled: false, browserMissing: false, error: '' }
  if (sheets.length === 0) return { ...empty, error: '没有要导出的课表。' }

  const directory = await chooseExportDirectory(picker)
  if (directory === undefined) return { ...empty, error: '当前环境不支持选择导出目录，请更新 DSH 后重试。' }
  if (directory === null) return { ...empty, cancelled: true }

  /*
   * 合并模式：只提交一个 job，HTML 里包含全部课表（每张独占一页），
   * 于是浏览器渲染出的是一个多页 PDF。文件名取「课表类型-全部N份-日期」。
   *
   * 分别模式：每张课表一个 job，各自生成一个文件。
   */
  const jobs = options.singleFile === true
    ? [mergedJob(sheets, date)]
    : sheets.map(sheet => sheetToJob(sheet, date))
  let response: Response
  try {
    response = await fetch(CODEX_UI_API_ENDPOINTS.timetablePdf, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ directory, jobs }),
    })
  } catch {
    return { ...empty, error: '无法连接导出服务，请检查 DSH 是否在运行。' }
  }

  type Body = { ok?: boolean; code?: string; files?: string[]; failures?: { name: string; reason: string }[]; error?: string }
  let body: Body = {}
  try {
    body = await response.json() as Body
  } catch {
    /*
     * 404 几乎总是「Host 端还没加载新路由」：插件以 link 方式挂载时，
     * 客户端产物刷新即可生效，但 Host 端代码只在 DSH 启动时加载一次。
     * 直接把这一点写进提示，避免用户反复重试或以为是导出功能坏了。
     */
    if (response.status === 404) {
      return { ...empty, error: '导出服务未就绪：Host 端还没加载导出路由，请重启 DSH 后重试。' }
    }
    return { ...empty, error: `导出服务返回异常（${response.status}）。` }
  }

  if (body.code === 'browser-missing') {
    return { ...empty, browserMissing: true, error: body.error ?? '未找到 Chrome 或 Edge，无法生成 PDF。' }
  }
  if (body.ok !== true) {
    return { ...empty, error: body.error ?? `导出失败（${response.status}）。` }
  }
  const files = Array.isArray(body.files) ? body.files : []
  const failures = Array.isArray(body.failures) ? body.failures : []
  return {
    ok: files.length > 0,
    files,
    failures,
    cancelled: false,
    browserMissing: false,
    error: files.length === 0 ? '没有任何课表被成功导出。' : '',
  }
}

/**
 * 浏览器打印降级：把课表塞进新窗口并调起打印对话框。
 *
 * 机器上没有 Chrome/Edge 时用它兜底 —— 用户仍可通过「打印 → 另存为 PDF」
 * 得到文件，总比直接报错强。
 */
export function printFallback(sheets: readonly PrintSheet[], date: Date = new Date()): boolean {
  const generatedAt = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
  const html = buildPrintHtml(sheets, generatedAt)
  const frame = document.createElement('iframe')
  frame.setAttribute('aria-hidden', 'true')
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0'
  document.body.append(frame)
  const view = frame.contentWindow
  if (view === null) { frame.remove(); return false }
  view.document.open()
  view.document.write(html)
  view.document.close()
  // 等字体与布局就绪再调打印，否则可能打出空白页
  window.setTimeout(() => {
    try {
      view.focus()
      view.print()
    } finally {
      window.setTimeout(() => frame.remove(), 1000)
    }
  }, 300)
  return true
}
