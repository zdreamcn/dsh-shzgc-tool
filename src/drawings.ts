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
export function pickTitle(svg: string): string {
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
    const allText = [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)]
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
