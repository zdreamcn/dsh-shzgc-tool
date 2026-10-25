/**
 * 课表 PDF 导出（Host 侧）。
 *
 * 思路：把客户端传来的「打印用 HTML」写进临时文件，再调用本机
 * Chrome / Edge 的无头模式 `--print-to-pdf` 生成 PDF，最后按用户
 * 在原生目录对话框里选的目录落盘。
 *
 * 为什么不用 Playwright：它要额外带一个 ~150MB 的 Chromium，而插件
 * 已经用 link 方式挂在用户自己的 DSH 上，为了一个导出功能塞进这么
 * 大一个依赖不值得。系统里现成的 Chrome/Edge 就够用，实测单页
 * 约 1.1 秒。
 *
 * 为什么要降级：不能假定每台教师机都装了 Chrome/Edge（有的只装了
 * 国产浏览器或干脆只有 IE 壳）。找不到浏览器时不能假装成功，要把
 * 原因如实返回，由界面提示用户改用「浏览器打印」。
 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile, readFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, isAbsolute } from 'node:path'

/** 一次导出任务：一个 HTML 出一份 PDF。 */
export type PdfJob = {
  /** 文件基名（不含 .pdf），已由调用方清洗过非法字符。 */
  name: string
  /** 完整的 HTML 文档。 */
  html: string
}

export type PdfExportResult = {
  /** 成功落盘的文件绝对路径。 */
  files: string[]
  /** 失败的条目与原因。 */
  failures: { name: string; reason: string }[]
}

export class PdfBrowserMissingError extends Error {
  constructor() {
    super('未找到 Chrome 或 Edge，无法生成 PDF。')
    this.name = 'PdfBrowserMissingError'
  }
}

/**
 * 常见的 Chrome / Edge 安装位置。
 *
 * 只看固定路径而不扫注册表：注册表读取在部分企业策略下会卡住或报错，
 * 而这两种浏览器的默认安装位置是稳定的。找不到就降级，不做模糊搜索。
 */
const BROWSER_CANDIDATES = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  // 用户级安装（Chrome 装在 AppData 里的情况）
  join(process.env.LOCALAPPDATA ?? '', 'Google\\Chrome\\Application\\chrome.exe'),
  join(process.env.LOCALAPPDATA ?? '', 'Microsoft\\Edge\\Application\\msedge.exe'),
]

/** 找可用的无头浏览器；返回 undefined 表示这台机器没有。 */
export function findPdfBrowser(): string | undefined {
  for (const candidate of BROWSER_CANDIDATES) {
    if (candidate !== '' && existsSync(candidate)) return candidate
  }
  return undefined
}

/** 清洗文件名：去掉 Windows 不允许的字符，限制长度。 */
export function sanitizeFileName(name: string): string {
  const cleaned = name
    // eslint-disable-next-line no-control-regex
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/, '')
  // 留出 .pdf 后缀和去重序号的空间
  return cleaned.slice(0, 120) === '' ? '课表' : cleaned.slice(0, 120)
}

/** 目标目录必须是已存在的绝对路径，避免被拼出相对路径写到意外位置。 */
export function normalizeTargetDirectory(input: unknown): string {
  if (typeof input !== 'string' || input.trim() === '') {
    throw new Error('未指定导出目录。')
  }
  if (!isAbsolute(input)) throw new Error('导出目录必须是绝对路径。')
  const target = resolve(input)
  if (!existsSync(target)) throw new Error('导出目录不存在，请重新选择。')
  return target
}

/** 调一次无头浏览器，把 html 渲染成 pdf 字节。 */
function printToPdf(browser: string, htmlPath: string, pdfPath: string): Promise<void> {
  return new Promise((resolvePromise, rejectPromise) => {
    const args = [
      '--headless',
      '--disable-gpu',
      '--no-sandbox',
      '--disable-extensions',
      '--disable-background-networking',
      // 不额外输出浏览器自己的页眉页脚：我们的页眉页脚由 HTML 自己画
      '--no-pdf-header-footer',
      '--print-to-pdf-no-header',
      `--print-to-pdf=${pdfPath}`,
      `file:///${htmlPath.replace(/\\/g, '/')}`,
    ]
    const child = spawn(browser, args, { stdio: 'ignore', windowsHide: true })
    // 生成 PDF 通常 1~3 秒；给足 60 秒，避免大课表被误杀
    const timer = setTimeout(() => {
      child.kill()
      rejectPromise(new Error('生成 PDF 超时（60 秒）。'))
    }, 60_000)
    child.on('error', error => {
      clearTimeout(timer)
      rejectPromise(error)
    })
    child.on('exit', () => {
      clearTimeout(timer)
      // Chrome 的退出码不可靠（常为 0 但没生成文件），以文件是否存在为准
      if (existsSync(pdfPath)) resolvePromise()
      else rejectPromise(new Error('浏览器没有生成 PDF 文件。'))
    })
  })
}

/** 同一个目录里已有同名文件时，追加 (2)(3) 避免覆盖。 */
function uniquePath(directory: string, baseName: string, used: Set<string>): string {
  let candidate = join(directory, `${baseName}.pdf`)
  let counter = 2
  while (existsSync(candidate) || used.has(candidate)) {
    candidate = join(directory, `${baseName} (${counter}).pdf`)
    counter += 1
  }
  used.add(candidate)
  return candidate
}

/**
 * 批量把若干 HTML 渲染成 PDF 并写入目录。
 *
 * 一个任务失败不中断其余任务：批量导出里某个老师课表出错，
 * 不该让整批作废，最后把失败项一并报给用户。
 */
export async function exportTimetablePdfs(
  jobs: readonly PdfJob[],
  directory: string,
  onProgress?: (done: number, total: number, name: string) => void,
): Promise<PdfExportResult> {
  if (jobs.length === 0) throw new Error('没有要导出的课表。')
  const browser = findPdfBrowser()
  if (browser === undefined) throw new PdfBrowserMissingError()

  await mkdir(directory, { recursive: true })
  const workDir = await mkdtemp(join(tmpdir(), 'dsh-timetable-pdf-'))
  const used = new Set<string>()
  const files: string[] = []
  const failures: { name: string; reason: string }[] = []
  try {
    for (let index = 0; index < jobs.length; index += 1) {
      const job = jobs[index]!
      const baseName = sanitizeFileName(job.name)
      const htmlPath = join(workDir, `job-${index}.html`)
      const pdfPath = join(workDir, `job-${index}.pdf`)
      try {
        // 必须带 charset，否则中文会变乱码
        await writeFile(htmlPath, job.html, 'utf8')
        await printToPdf(browser, htmlPath, pdfPath)
        const bytes = await readFile(pdfPath)
        const target = uniquePath(directory, baseName, used)
        await writeFile(target, bytes)
        files.push(target)
        onProgress?.(index + 1, jobs.length, baseName)
      } catch (error) {
        failures.push({ name: baseName, reason: error instanceof Error ? error.message : String(error) })
        onProgress?.(index + 1, jobs.length, baseName)
      }
    }
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => { /* 临时目录清理失败不影响结果 */ })
  }
  return { files, failures }
}
