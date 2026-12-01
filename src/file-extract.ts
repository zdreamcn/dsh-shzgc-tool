/**
 * 文件内容提取：把上传的文档变成**纯文字**。
 *
 * ## 为什么必须提取
 *
 * 一开始我把 docx 原样存进附件库，作为 `{ type: 'file' }` 内容块发给模型 ——
 * 结果生成半天没反应、弹窗自己关了。
 *
 * 后来查 DSH 的实现才发现它**内置了 LibreOffice + PDF.js**：
 *
 *     D:\soft\dsh\resources\app.asar.unpacked\dsh\node_modules\
 *       @deepseek-ai/libreoffice-kit          ← 转档
 *       @deepseek-ai/libreoffice-kit-win32-x64
 *
 * 也就是说 DSH 也是**先把文档转成文字**再交给模型，不是把二进制丢过去。
 *
 * ## 我们怎么做
 *
 * 不引入 LibreOffice（几百 MB，装到插件里不现实）。用已有的库：
 *
 *     jszip            → docx/xlsx/pptx 本质是 zip，先解压
 *     fast-xml-parser  → 解析里面的 XML，抠出文字节点
 *
 *     各格式的文字在哪：
 *       docx → word/document.xml  里的 `<w:t>`
 *       xlsx → xl/sharedStrings.xml + xl/worksheets/sheet*.xml
 *       pptx → ppt/slides/slide*.xml 里的 `<a:t>`
 *       txt / md → 直接读
 *       pdf  → 见下面 `extractPdf` 的说明
 *
 * ## 文字量要截断
 *
 * 一个 500 KB 的申报书能有几十万字，全塞进提示词会撑爆上下文。
 * 截到 30000 字符（约 2 万 token），并在末尾注明「已截断」——
 * 让模型知道它看的不是全文。
 */

import JSZip from 'jszip'
import { XMLParser } from 'fast-xml-parser'
import WordExtractor from 'word-extractor'

/** 提取后的文字上限。约等于 2 万 token。 */
const MAX_TEXT = 30_000

/** 提取结果。 */
export type ExtractResult = {
  /** 提取到的纯文字。 */
  text: string
  /** 原文是否被截断。 */
  truncated: boolean
  /** 原始字符数（截断前）。 */
  originalLength: number
  /**
   * 是不是扫描件（PDF 没有文字层）。
   *
   * 只有 PDF 会设这个标记。为 true 时前端应该把 PDF 渲染成图片
   * 另外上传 —— Host 侧没有 canvas，做不了这件事。
   */
  looksScanned?: boolean
}

/** 一次提取的输入。 */
export type ExtractInput = {
  /** 文件名（用来判断格式）。 */
  name: string
  /** 文件字节。 */
  data: Uint8Array
}

/** 支持提取文字的扩展名。 */
const TEXT_EXTENSIONS = new Set(['txt', 'md', 'markdown', 'csv', 'json', 'xml', 'html', 'htm'])
const ZIP_EXTENSIONS = new Set(['docx', 'xlsx', 'pptx'])

/**
 * 旧版 Word（Word 97-2003）的扩展名。
 *
 * ## 为什么单独处理
 *
 * .doc 是 **OLE 复合文档**（二进制容器），不是 zinc 压缩包 ——
 * 里面是 FAT 扇区表 + WordDocument 流 + piece table，
 * 用不了 JSZip。
 *
 * word-extractor 专门做这件事（word-ole-extractor.js 23 KB，
 * 完整实现 FIB 头 + piece table + 编码判断）。纯 JS，无原生依赖。
 */
const DOC_EXTENSION = 'doc'

/** 取小写扩展名。 */
function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot < 0 ? '' : name.slice(dot + 1).toLowerCase()
}

/** XML 解析器（只读，保留文本节点）。 */
const parser = new XMLParser({
  ignoreAttributes: true,
  /* 保留所有文本，包括纯空白节点——docx 的换行靠 `<w:br/>` 和段落表达 */
  trimValues: false,
  parseTagValue: false,
  parseAttributeValue: false,
})

/**
 * 从解析后的对象里递归收集指定标签的文字。
 *
 * `fast-xml-parser` 把 `<w:t>abc</w:t>` 解析成 `{ 'w:t': 'abc' }`，
 * 多个同名标签变成数组。递归走一遍把所有目标标签的文字拼起来。
 */
function collectText(node: unknown, tags: readonly string[], out: string[]): void {
  if (node === null || typeof node !== 'object') return

  if (Array.isArray(node)) {
    for (const item of node) collectText(item, tags, out)
    return
  }

  for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
    if (tags.includes(key)) {
      if (typeof value === 'string') out.push(value)
      else if (typeof value === 'number') out.push(String(value))
      else collectText(value, tags, out)
      continue
    }
    collectText(value, tags, out)
  }
}

/** 解压并解析一个 zip 里的某个文件。 */
async function readXmlFromZip(zip: JSZip, path: string): Promise<unknown | undefined> {
  const file = zip.file(path)
  if (file === null) return undefined
  const xml = await file.async('string')
  return parser.parse(xml) as unknown
}

/**
 * 提取旧版 Word（.doc）的文字。
 *
 * ## 为什么用 word-extractor
 *
 * .doc 不是 zip，是 **OLE 复合文档**：512 字节头 → FAT 扇区表 →
 * 目录树 → WordDocument 流。正文还要按 piece table 拼（一段段
 * 可能散落在不同扇区），并且要看 cCompressed 标志决定 8 位
 * 还是 16 位编码。
 *
 * 自己写要几百行且容易漏边界。word-extractor 是纯 JS 实现
 * （word-ole-extractor.js + ole-*.js），无原生依赖。
 *
 * ## 传 Buffer 而不是路径
 *
 * 它接受 Buffer —— 不用落临时文件（Windows 上落盘还要处理
 * 占用和清理）。实测 2 MB 的 .doc 约 1~2 秒。
 */
async function extractDoc(data: Uint8Array): Promise<string> {
  const extractor = new WordExtractor()
  const doc = await extractor.extract(Buffer.from(data))
  return doc.getBody()
}

/** 提取 docx 的文字。 */
async function extractDocx(data: Uint8Array): Promise<string> {
  const zip = await JSZip.loadAsync(data)
  const doc = await readXmlFromZip(zip, 'word/document.xml')
  if (doc === undefined) return ''

  const parts: string[] = []
  collectText(doc, ['w:t'], parts)

  /*
   * docx 的段落是 `<w:p>`，但我们拿到的是所有 `<w:t>` 的平铺文字。
   * 简单地在每个 `w:t` 之间不加分隔会把「标题正文」连成一片，
   * 好在中文本来就不靠空格分词，姑且按原样拼。
   *
   * 换行靠 `<w:br/>` —— 那个没有文字，会丢失。用 `\n` 分隔段落
   * 更可读：这里退一步，把连续文字按原来的顺序拼接。
   */
  return parts.join('')
}

/** 提取 xlsx 的文字。 */
async function extractXlsx(data: Uint8Array): Promise<string> {
  const zip = await JSZip.loadAsync(data)

  /* 共享字符串表：大部分单元格文字都存这里 */
  const shared = await readXmlFromZip(zip, 'xl/sharedStrings.xml')
  const sharedTexts: string[] = []
  if (shared !== undefined) collectText(shared, ['t'], sharedTexts)

  /* 工作表 */
  const sheetNames = Object.keys(zip.files)
    .filter(path => /^xl\/worksheets\/sheet\d+\.xml$/.test(path))
    .sort()

  const lines: string[] = []
  for (const path of sheetNames) {
    const sheet = await readXmlFromZip(zip, path)
    if (sheet === undefined) continue

    /*
     * 单元格 `<c>` 里：
     *   t="s" → 值是共享字符串的**索引**
     *   其它  → 直接是文字
     *
     * 这里用正则直接扫 XML 更省事（结构简单），拿 `r="A1"` 和 `<v>`。
     */
    const file = zip.file(path)
    if (file === null) continue
    const xml = await file.async('string')

    const rows = [...xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)]
    for (const row of rows) {
      const cells = [...row[1]!.matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)]
      const values: string[] = []
      for (const cell of cells) {
        const attrs = cell[1] ?? ''
        const body = cell[2] ?? ''
        const v = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1] ?? ''
        const isShared = /t="s"/.test(attrs)
        if (v === '') continue
        if (isShared) {
          const index = Number(v)
          const text = Number.isSafeInteger(index) ? sharedTexts[index] : undefined
          if (text !== undefined) values.push(text)
        } else {
          values.push(v)
        }
      }
      if (values.length > 0) lines.push(values.join(' | '))
    }
  }

  return lines.join('\n')
}

/** 提取 pptx 的文字。 */
async function extractPptx(data: Uint8Array): Promise<string> {
  const zip = await JSZip.loadAsync(data)

  const slidePaths = Object.keys(zip.files)
    .filter(path => /^ppt\/slides\/slide\d+\.xml$/.test(path))
    .sort((a, b) => {
      const na = Number(/slide(\d+)\.xml$/.exec(a)?.[1] ?? 0)
      const nb = Number(/slide(\d+)\.xml$/.exec(b)?.[1] ?? 0)
      return na - nb
    })

  const slides: string[] = []
  for (const [index, path] of slidePaths.entries()) {
    const slide = await readXmlFromZip(zip, path)
    if (slide === undefined) continue
    const parts: string[] = []
    collectText(slide, ['a:t'], parts)
    const text = parts.join('').trim()
    if (text !== '') slides.push(`【第 ${index + 1} 张幻灯片】\n${text}`)
  }

  return slides.join('\n\n')
}

/**
 * 提取 PDF 的文字。
 *
 * ## ⚠️ 只提文字，不渲染图片
 *
 * 把 PDF 页面渲染成图片要 `<canvas>` —— 那是**浏览器 API**，
 * Host 是 Node 进程，没有 `canvas`。
 *
 * （Node 里有 `canvas` 包能模拟，但要编译原生模块，Windows 上还得
 *  装 Visual Studio build tools —— 装到插件里不现实。）
 *
 * 所以分工：
 *
 *     Host（本函数）  用 pdfjs 的 `getTextContent()` 提文字（纯 JS，不用 canvas）
 *     前端            判断是不是扫描件，是就在浏览器里渲染成图片另行上传
 *
 * ## 扫描件怎么发现
 *
 * 按「平均每页文字数」判断，**不是**按「有没有图片」——
 * Word 导出的 PDF 里常有插图，只看图片会误判。
 *
 *     · 平均每页 < 20 字符 → 大概率没有文字层
 *     · 返回 `looksScanned: true`，让前端去转图片
 */
async function extractPdf(data: Uint8Array): Promise<{ text: string, looksScanned: boolean }> {
  /* 动态导入：pdfjs 很大，只在真正遇到 PDF 时才加载 */
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')

  /*
   * `getTextContent()` 是纯计算，不需要 canvas。
   *
   * `disableWorker` —— Node 侧没有浏览器的 Worker，走主线程。
   * `isEvalSupported: false` —— 不开 eval，安全一点。
   */
  const doc = await pdfjs.getDocument({
    data: new Uint8Array(data),
    useSystemFonts: false,
    disableWorker: true,
    isEvalSupported: false,
  } as never).promise

  const pageCount = Math.min(doc.numPages, 200)
  const pageTexts: string[] = []

  for (let index = 1; index <= pageCount; index += 1) {
    const page = await doc.getPage(index)
    const content = await page.getTextContent()
    const text = content.items
      .map(item => ('str' in item ? String(item.str) : ''))
      .join('')
      .trim()
    if (text !== '') pageTexts.push(`【第 ${index} 页】\n${text}`)
  }

  const text = pageTexts.join('\n\n')

  return {
    text,
    /* 平均每页不到 20 个字符，基本可以断定没有文字层 */
    looksScanned: text.length / Math.max(1, pageCount) < 20,
  }
}

/** 把字节解成文字（自动判定 UTF-8 / 带 BOM）。 */
function decodeText(data: Uint8Array): string {
  return new TextDecoder('utf-8').decode(data)
}

/** 按上限截断。 */
function truncate(text: string): ExtractResult {
  const originalLength = text.length
  if (originalLength <= MAX_TEXT) {
    return { text, truncated: false, originalLength }
  }
  return {
    text: `${text.slice(0, MAX_TEXT)}\n\n…（原文过长，已截断，以上是前 ${MAX_TEXT} 个字符，共 ${originalLength} 个）`,
    truncated: true,
    originalLength,
  }
}

/**
 * 提取文件里的文字。
 *
 * @throws 遇到不支持或解析失败的格式时抛错（由调用方转成用户可读的提示）
 */
export async function extractFileText(input: ExtractInput): Promise<ExtractResult> {
  const ext = extensionOf(input.name)

  if (TEXT_EXTENSIONS.has(ext)) {
    return truncate(decodeText(input.data))
  }

  if (ext === 'pdf') {
    const result = await extractPdf(input.data)

    /*
     * 扫描件：文字几乎没有。这里不报错 —— 返回空文字 + 标记，
     * 让**前端**知道该把 PDF 渲染成图片另行上传。
     */
    if (result.looksScanned && result.text.trim().length === 0) {
      return {
        text: '',
        truncated: false,
        originalLength: 0,
        looksScanned: true,
      }
    }
    return { ...truncate(result.text), looksScanned: result.looksScanned }
  }

  if (ext === DOC_EXTENSION) {
    /*
     * 旧版 Word。解析失败（加密、损坏、其实是别的格式）时抛错，
     * 由调用方转成用户可读的提示。
     */
    const text = (await extractDoc(input.data)).trim()
    if (text === '') {
      throw new Error('这个 .doc 里没读到文字（可能是空文档，或者内容都是图片）。')
    }
    return truncate(text)
  }

  if (ZIP_EXTENSIONS.has(ext)) {
    try {
      const raw = ext === 'docx'
        ? await extractDocx(input.data)
        : (ext === 'xlsx' ? await extractXlsx(input.data) : await extractPptx(input.data))

      const text = raw.trim()
      if (text === '') {
        throw new Error('这个文件里没读到文字（可能是空文档，或者内容都是图片）。')
      }
      return truncate(text)
    } catch (error) {
      if (error instanceof Error && error.message.includes('没读到文字')) throw error
      throw new Error(
        `读取 ${ext.toUpperCase()} 失败：${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }

  throw new Error(
    `不支持的文件类型：.${ext || '（无扩展名）'}。`
    + '能读取：txt / md / csv / doc / docx / xlsx / pptx / pdf。',
  )
}

/** 这个扩展名能不能提取文字。 */
export function canExtract(name: string): boolean {
  const ext = extensionOf(name)
  return TEXT_EXTENSIONS.has(ext)
    || ZIP_EXTENSIONS.has(ext)
    || ext === 'pdf'
    || ext === DOC_EXTENSION
}
