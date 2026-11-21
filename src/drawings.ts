/**
 * 科研绘图：读取插件内置的 186 个 SVG 模板。
 *
 * ## 文件放哪
 *
 * `assets/drawings/<编号>.txt` —— 每个文件里就是一段完整的 `<svg>…</svg>`，
 * 来自用户提供的绘图工具素材库。
 *
 * ## 为什么用「按需读」而不是一次性打包成 JSON
 *
 * 186 个文件合计 2.93 MB。一次性序列化成 JSON 塞给前端，
 * 首屏就要下载 3 MB、解析 3 MB —— 老师只想找一张图时，这是白等。
 *
 * 所以分两个接口：
 *
 *   `list()`  只返回 `{ id, title, text }`（标题和全文，用来搜索）
 *   `read()`  返回某一张的完整 SVG
 *
 * 标题和文字在**首次 list 时解析一次并缓存** —— 之后再查不用重读文件。
 */

import fsp from 'node:fs/promises'
import path from 'node:path'

/** 一张图的元信息（不含 SVG 本身）。 */
export type DrawingMeta = {
  /** 文件编号（`1`、`142`…），也是前端路由用的 id。 */
  id: string
  /** 从 SVG 里提取的标题（第一个有意义的 `<text>`）。 */
  title: string
  /** SVG 里所有文字的拼接，供搜索用（不返回给前端时截断）。 */
  text: string
}

/** 缓存：解析一次，后续复用。 */
let cache: { metas: DrawingMeta[]; byId: Map<string, string> } | undefined

/**
 * 从 SVG 源码里提取一个「像标题」的文字。
 *
 * ## 为什么不能直接取第一个 `<text>`
 *
 * 实测 186 个文件里，很多第一个 `<text>` 是零散标注 ——
 * 「物理实体层」「DMT1」「O₂」这种，拿它当标题列表里全是碎片。
 *
 * 所以按「最像标题」挑：
 *   1. 优先找 `font-weight="bold"` 的（标题通常加粗）
 *   2. 其次找字数适中（4~40 字）且不是纯符号的
 *   3. 都没有就取第一个非空文字
 */
export function pickTitle(rawSvg: string): string {
  /*
   * 先去掉末尾的提示词段落再提取 —— 那段里没有 `<text>`，
   * 但万一以后提示词里写了 `<text>` 例子，就会把标题带偏。
   */
  const svg = stripPromptTail(rawSvg)

  const texts = [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)]
    .map(match => ({
      tag: match[0],
      text: match[1]!.replace(/\s+/g, ' ').trim(),
    }))
    .filter(item => item.text !== '')

  if (texts.length === 0) return ''

  /** 纯符号 / 单个字母数字的，不算标题。 */
  const isNoise = (text: string): boolean => {
    /* 去掉空白、标点、符号后还剩几个字 */
    const meaningful = text.replace(/[\s\p{P}\p{S}]/gu, '')
    return meaningful.length < 2
  }

  /* ① 加粗的 */
  const bold = texts.find(item => /font-weight\s*=\s*["']?(bold|[6-9]00)/i.test(item.tag))
  if (bold !== undefined && !isNoise(bold.text)) return bold.text.slice(0, 60)

  /* ② 字数适中、不是纯符号的 */
  const reasonable = texts.find(item =>
    !isNoise(item.text) && item.text.length >= 2 && item.text.length <= 60,
  )
  if (reasonable !== undefined) return reasonable.text

  /* ③ 兜底 */
  return texts[0]!.text.slice(0, 60)
}

/** 读目录下所有 `.txt`，按编号排序。 */
async function readAll(root: string): Promise<{ metas: DrawingMeta[]; byId: Map<string, string> }> {
  const dir = path.join(root, 'assets', 'drawings')

  let names: string[]
  try {
    names = await fsp.readdir(dir)
  } catch {
    throw new Error(`找不到绘图模板目录：${dir}`)
  }

  const ids = names
    .filter(name => name.toLowerCase().endsWith('.txt'))
    .map(name => name.slice(0, -4))
    .sort((a, b) => {
      const na = Number(a)
      const nb = Number(b)
      /* 纯数字按数值排，非数字排最后 */
      if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb
      if (Number.isFinite(na)) return -1
      if (Number.isFinite(nb)) return 1
      return a.localeCompare(b)
    })

  const byId = new Map<string, string>()
  const metas: DrawingMeta[] = []

  for (const id of ids) {
    const svg = await fsp.readFile(path.join(dir, `${id}.txt`), 'utf8')
    byId.set(id, svg)

    /*
     * 搜索用的文字：把所有 `<text>` 的内容拼起来。
     * 限长 400 字 —— 再多对搜索没帮助，反而让首个响应变大。
     */
    const allText = [...stripPromptTail(svg).matchAll(/<text[^>]*>([^<]*)<\/text>/g)]
      .map(match => match[1]!.trim())
      .filter(text => text !== '')
      .join(' ')
      .replace(/\s+/g, ' ')
      .slice(0, 400)

    metas.push({ id, title: pickTitle(svg), text: allText })
  }

  return { metas, byId }
}

/**
 * 列出所有图（不发 SVG 本身，只有标题和搜索文字）。
 *
 * 第一次调用会读 186 个文件并解析标题（约 200~400 ms），之后走缓存。
 */
export async function listDrawings(root: string): Promise<DrawingMeta[]> {
  if (cache === undefined) cache = await readAll(root)
  return cache.metas
}

/**
 * 读某一张的完整 SVG。
 *
 * @returns SVG 源码；没有这个编号时返回 `undefined`
 */
export async function readDrawing(root: string, id: string): Promise<string | undefined> {
  if (cache === undefined) cache = await readAll(root)
  return cache.byId.get(id)
}

/** 清缓存（测试用）。 */
export function clearDrawingCache(): void {
  cache = undefined
}

/**
 * 给 `<svg>` 根标签补上 `width` / `height`（给 `<img>` 加载用）。
 *
 * ## 为什么需要
 *
 * 素材里有些 SVG 只有 `viewBox`，没有 `width`/`height`：
 *
 *     <svg xmlns="..." viewBox="0 0 800 960">
 *
 * 按规范 `<img>` 加载时应按 viewBox 推断尺寸，但**实测不少浏览器
 * 直接渲染成 0×0**，界面上就是破图。
 *
 * ## 做法
 *
 * 从 `viewBox` 解析宽高补进根标签。已经有宽高的不动。
 *
 * ## 为什么不改原文件
 *
 * `assets/drawings/` 是用户的原始素材，编辑器里还要用原样 ——
 * 只在「给 `<img>` 看」这条路径上补。
 */
export function ensureSvgSizeForImage(svg: string): string {
  /*
   * ① 先把 `<svg` 之前的东西剥掉。
   *
   * 实测 23 个素材开头带着 XML 声明：
   *
   *     <!--?xml version="1.0" encoding="utf-8"?-->
   *     <svg xmlns="..." viewBox="...">
   *
   * `<?xml?>` 只对独立的 .svg 文件有意义。内联进 HTML 时它是累赘 ——
   * 解析器不认识，当成注释/文本节点，可能干扰渲染。
   *
   * 三种情况都覆盖：有声明 → 剥掉；有注释/空白 → 剥掉；
   * 直接从 `<svg` 开始 → 位置 0，不变。
   *
   * ⚠️ 这一步必须**在补尺寸之前做**。反过来写的话，标签里本来就有
   * width/height 的会提前 return，前缀就漏剥了（踩过）。
   */
  const match = /<svg\b[^>]*>/i.exec(svg)
  if (match === null) return svg

  const body = svg.slice(match.index)
  const rootTag = match[0]

  /* ② 已经有宽高就不必补 —— 但前缀上面已经剥掉了 */
  if (/\bwidth\s*=/.test(rootTag) && /\bheight\s*=/.test(rootTag)) return body

  /* ③ 从 viewBox 推断宽高 */
  const viewBox = /viewBox\s*=\s*["']\s*([-\d.]+)[\s,]+([-\d.]+)[\s,]+([-\d.]+)[\s,]+([-\d.]+)\s*["']/i
    .exec(rootTag)
  if (viewBox === null) return body

  const width = Number(viewBox[3])
  const height = Number(viewBox[4])
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return body
  }

  const withSize = rootTag.replace(
    /<svg\b/i,
    `<svg width="${Math.round(width)}" height="${Math.round(height)}"`,
  )

  return withSize + body.slice(rootTag.length)
}

/**
 * 把 SVG 里**裸的 `&`** 转成 `&amp;`。
 *
 * ## 为什么必须做
 *
 * XML 规范里 `&` 是实体引用的开头（`&amp;` `&lt;` `&#123;`…）。
 * 裸 `&` 会让整个文档解析失败。
 *
 * 实测 186 个素材里有大量裸 `&`：
 *
 *     <text>Real-time Synchronization & Predictive Analytics</text>
 *     <text>Metrics & Logs</text>
 *
 * 而 `<img>` 加载解析失败的 SVG 是**静默的** —— 不报错、不显示，
 * 界面上就是一个破图。这正是「DOM 里有 `<img>`、src 有值、
 * 控制台无报错，但图片空白」的原因。
 *
 * ## 只转非实体
 *
 * `&amp;` `&lt;` `&#123;` `&#x1F;` 这些已经是合法实体，再转就成
 * `&amp;amp;`，屏幕上会显示字面的 `&amp;`。
 *
 * 正则用否定前瞻排除它们：`&(?!(amp|lt|gt|quot|apos|#\d+|#x[0-9a-f]+);)`
 */
export function escapeBareAmpersand(svg: string): string {
  return svg.replace(
    /&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/g,
    '&amp;',
  )
}

/**
 * 去掉素材末尾「给 AI 的提示词」段落。
 *
 * ## 这些文件的布局
 *
 *     <svg ...>
 *       ...图形...
 *     </svg>
 *
 *
 *     请根据我给你的文字内容，嵌套到这个视觉模板中（…）
 *     以下为我的内容：
 *
 * 末尾那段是用户写给 AI 的提示词，**不是图形的一部分**，
 * 渲染时必须去掉 —— 否则会被当成 HTML 文本显示在图片下面。
 *
 * ## 为什么按 `</svg>` 切而不是按「请根据」切
 *
 * 「请根据」是文案，实测至少有兩種开场：
 *
 *     请根据我给你的文字内容，嵌套到这个视觉模板中…
 *     请根据我上面总结的样式规范，将我提供的数据…
 *
 * 而且 SVG 内部万一带了这几个字，按关键词切会把图形切坏。
 * `</svg>` 是文档结构边界，不依赖文案。
 *
 * ## 没有 `</svg>` 的怎么办
 *
 * 有两个文件（367、368）根本不是 SVG —— 是 Markdown 格式的
 * 样式规范文档。返回空串，前端会显示占位而不是把整篇文档塞进 DOM。
 */
export function stripPromptTail(svg: string): string {
  /*
   * 找第一个 `<svg` 和它对应的第一个 `</svg>`。
   *
   * ⚠️ 不能用 `lastIndexOf('</svg>')` —— 有个文件（386）里拼了两份
   * SVG，后面各带一段提示词：
   *
   *     <svg>…A…</svg>
   *     请根据…            ← 提示词
   *     <?xml …?>
   *     <svg>…B…</svg>
   *     请根据…            ← 提示词
   *
   * 用 lastIndexOf 会切到 B 的末尾，把中间那段提示词留下来。
   * 取第一份就够了 —— 卡片只显示一张图。
   */
  const start = svg.search(/<svg\b/i)
  if (start < 0) return ''

  const end = svg.indexOf('</svg>', start)
  if (end < 0) {
    /* 没有 `</svg>`：可能是自闭合 `<svg/>`，按 `/>` 收尾 */
    const selfClosing = svg.indexOf('/>', start)
    return selfClosing < 0 ? '' : svg.slice(start, selfClosing + 2)
  }

  return svg.slice(start, end + '</svg>'.length)
}

/**
 * 从素材原文里取出「给 AI 的提示词」那段。
 *
 * ## 素材的结构
 *
 *     <svg …>
 *       …图形…
 *     </svg>
 *
 *
 *     请根据我给你的文字内容，嵌套到这个视觉模板中（…）
 *     以下为我的内容：
 *
 * 后半段就是这个模板的**使用说明**。AI 改图时要把这段拼进提示词：
 *
 *     模板 SVG + 这段说明 + 用户提供的内容
 *
 * 注意：`stripPromptTail` 会把它从 SVG 里剥掉（不该显示在画面上），
 * 这里要**单独**取出来。
 *
 * @returns 去掉首尾空白的那段文字；素材里没有就返回空串
 */
export function extractPrompt(svg: string): string {
  /*
   * 找 `</svg>` 之后的内容。用**第一个** `</svg>` —— 有的文件拼了
   * 两份 SVG（见 `stripPromptTail` 的说明）。
   */
  const start = svg.search(/<svg\b/i)
  if (start < 0) return ''

  const end = svg.indexOf('</svg>', start)
  if (end < 0) return ''

  const tail = svg.slice(end + '</svg>'.length)
  /*
   * 尾巴里可能有 `<?xml?>` 声明（第二份 SVG 的开头）或另一份 SVG ——
   * 只取到下一个 `<svg` 或 `<?xml` 之前。
   */
  const cut = tail.search(/<svg\b|<\?xml/i)
  return (cut < 0 ? tail : tail.slice(0, cut)).trim()
}
