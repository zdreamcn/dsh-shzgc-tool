/**
 * 重写 doorplate 的 XML 处理：**不做树形适配**，直接在 fast-xml-parser
 * 的 preserveOrder 树上操作。
 *
 * ## 为什么要改
 *
 * 原来想「先转成简洁的 {name, attrs, children, text} 形状再处理」，
 * 结果适配层有 bug（`w:t` 的文字是子数组里的文本节点，
 * 转来转去把结构弄坏：w:t 从 62 个变成 30 个）。
 *
 * 而 fast-xml-parser 自身的往返是完好的（62 → 62）。所以：
 * **只在需要的地方直接读/写原始节点**，不搞中间表示。
 *
 * ## preserveOrder 的节点形状
 *
 *     元素：{ 'w:p': [ ...子节点 ], ':@': { '@_w:val': 'x' } }
 *     文字：{ '#text': '内容' }
 *
 * `w:t` 的文字在 `node['w:t'][0]['#text']` 里。
 */

/* ---------------- 基础操作 ---------------- */

/** preserveOrder 树里的一个节点。 */
export type RawNode = Record<string, unknown>

/** 取节点名（不含 `#text` / `:@`）。 */
export function nodeName(node: RawNode): string | undefined {
  return Object.keys(node).find(key => key !== ':@' && key !== '#text')
}

/** 取子节点数组。 */
export function childrenOf(node: RawNode): RawNode[] {
  const name = nodeName(node)
  if (name === undefined) return []
  const value = node[name]
  return Array.isArray(value) ? (value as RawNode[]) : []
}

/** 取 `w:t` 节点的文字。 */
export function textOfT(node: RawNode): string {
  const list = node['w:t']
  if (!Array.isArray(list)) return ''
  return list
    .map(child => (child !== null && typeof child === 'object'
      ? String((child as RawNode)['#text'] ?? '')
      : String(child ?? '')))
    .join('')
}

/** 设置 `w:t` 节点的文字。 */
export function setTextOfT(node: RawNode, value: string): void {
  node['w:t'] = value === '' ? [] : [{ '#text': value }]
  const attrs = (node[':@'] ?? {}) as Record<string, string>
  attrs['@_xml:space'] = 'preserve'
  node[':@'] = attrs
}

/**
 * 深度优先遍历，收集所有满足条件的节点（记录祖先链）。
 */
export function collectNodes(
  nodes: RawNode[],
  match: (node: RawNode) => boolean,
  ancestors: RawNode[] = [],
): { node: RawNode; ancestors: RawNode[] }[] {
  const out: { node: RawNode; ancestors: RawNode[] }[] = []
  for (const node of nodes) {
    if (node === null || typeof node !== 'object') continue
    if (match(node)) out.push({ node, ancestors })
    const children = childrenOf(node)
    if (children.length > 0) out.push(...collectNodes(children, match, [...ancestors, node]))
  }
  return out
}

/** 节点是否在 `mc:Fallback` 里。 */
export function isInFallback(ancestors: readonly RawNode[]): boolean {
  return ancestors.some(node => nodeName(node) === 'mc:Fallback')
}

/* ---------------- 替换 ---------------- */

/**
 * 把一段文字里的占位符全部替换掉。
 *
 * 用 split/join 而不是 `replaceAll` —— 避免替换值里的 `$&` 被当成模式。
 */
export function substitute(
  text: string,
  values: Readonly<Record<string, string>>,
): { text: string; hits: number } {
  let result = text
  let hits = 0
  for (const [key, value] of Object.entries(values)) {
    if (!result.includes(key)) continue
    const parts = result.split(key)
    hits += parts.length - 1
    result = parts.join(value)
  }
  return { text: result, hits }
}

/**
 * 把一个 `<w:r>` 下的 `<w:t>` 分组：**同时按「分支」和「段落」切**。
 *
 * ## 为什么按分支切
 *
 * 门牌标题是个文本框，WPS 存成了：
 *
 *     <w:r>
 *       <mc:AlternateContent>
 *         <mc:Choice>   ...<w:t>...</w:t>...   （WPS 渲染用）
 *         <mc:Fallback> ...<w:t>...</w:t>...   （Word 渲染用）
 *       </mc:AlternateContent>
 *     </w:r>
 *
 * 两份文字内容相同。直接拼会把两份合到一起，替换后标题变两行。
 *
 * ## 为什么还要按段落切
 *
 * 文本框里有**两个段落**，靠这个分段实现换行（没有 `<w:br>`）。
 * 跨段落拼成一组，替换后班级和辅导员会挤同一行。
 *
 * @returns 每组是一串 `w:t` 节点
 */
export function branchGroups(run: RawNode): RawNode[][] {
  const groups: RawNode[][] = []
  let loose: RawNode[] = []

  /** 一个待分组的 `w:t` 节点 + 它所属的段落（用于切开）。 */
  type Entry = { node: RawNode; paragraph: RawNode | undefined }

  /** 把一串节点按所属段落切开，保持顺序。 */
  const splitByParagraph = (entries: Entry[]): RawNode[][] => {
    const result: RawNode[][] = []
    let current: RawNode[] = []
    let currentPara: RawNode | undefined
    for (const entry of entries) {
      if (current.length > 0 && entry.paragraph !== currentPara) {
        result.push(current)
        current = []
      }
      current.push(entry.node)
      currentPara = entry.paragraph
    }
    if (current.length > 0) result.push(current)
    return result
  }

  /*
   * ⚠️ **不要递归进 `w:drawing` / `w:pict` 里找 `w:t`**。
   *
   * 这份模板的标题是文本框，结构是：
   *
   *     w:r
   *       mc:AlternateContent
   *         mc:Choice
   *           w:drawing → wps:txbx → w:txbxContent → w:p → w:r → w:t   ← 真正的文字
   *
   * 也就是说**文本框里还有自己的 `w:p` 和 `w:r`**。如果在外层 run 上
   * 递归收集 `w:t`，会把文本框里的文字也捞进来 —— 替换后写进外层第一个
   * `w:t`、其余清空，结果文本框里的内容被抹掉（踩过：班级那串整个消失）。
   *
   * `w:p` 的遍历本身会走到文本框内部的段落（`collectNodes` 全部子孙），
   * 那里会单独处理。所以这里**只处理本层的 `w:t`**。
   */
  for (const child of childrenOf(run)) {
    const childName = nodeName(child)
    if (childName === 'mc:AlternateContent') {
      if (loose.length > 0) {
        groups.push(...splitByParagraph(loose.map(node => ({ node, paragraph: undefined }))))
        loose = []
      }
      for (const branch of childrenOf(child)) {
        /*
         * 分支里也要「只取本层的 w:t」——
         * `mc:Choice` 下面直接是 `w:drawing`（文本框），
         * 真正要替换的文字在 `w:drawing` 内部，不属于这一组。
         */
        const found = collectDirectTexts(branch)
        if (found.length > 0) {
          groups.push(...splitByParagraph(found))
        }
      }
    } else if (childName === 'w:t') {
      loose.push(child)
    }
  }

  if (loose.length > 0) groups.push(loose)
  return groups
}

/**
 * 收集一个节点下**本层**的 `w:t`（不递归进 `w:drawing` / `w:pict`）。
 *
 * 判断「本层」的标准：路径上不经过 `w:drawing` 或 `w:pict`。
 * 那两种元素代表一个独立的内容块（文本框、图片），
 * 里面的段落由外层遍历单独处理。
 */
function collectDirectTexts(
  root: RawNode,
): { node: RawNode; paragraph: RawNode | undefined }[] {
  const out: { node: RawNode; paragraph: RawNode | undefined }[] = []
  const walk = (node: RawNode, ancestors: RawNode[]): void => {
    const name = nodeName(node)
    if (name === 'w:t') {
      out.push({ node, paragraph: nearestParagraph(ancestors) })
      return
    }
    // 遇到绘图容器就停 —— 里面的文字属于另一个内容块
    if (name === 'w:drawing' || name === 'w:pict') return
    for (const child of childrenOf(node)) walk(child, [...ancestors, node])
  }
  walk(root, [root])
  return out
}

/** 找祖先里的段落节点。 */
function nearestParagraph(ancestors: readonly RawNode[]): RawNode | undefined {
  for (let index = ancestors.length - 1; index >= 0; index -= 1) {
    const node = ancestors[index]!
    if (nodeName(node) === 'w:p') return node
  }
  return undefined
}

/**
 * 替换一个段落里的所有占位符。
 *
 * 按 {@link branchGroups} 分组 → 拼文字 → 替换 → 写回第一个 `w:t`，其余清空。
 *
 * 只改 `w:t` 的文字，`w:rPr` 一个字不碰 —— 字体字号全部原样保留。
 *
 * @returns 替换了几处
 */
export function replaceInParagraph(
  paragraph: RawNode,
  values: Readonly<Record<string, string>>,
): number {
  let hits = 0
  // 只处理**外层** run（`w:p` 的直接子节点），不递归进文本框
  for (const run of childrenOf(paragraph)) {
    if (nodeName(run) !== 'w:r') continue
    for (const nodes of branchGroups(run)) {
      if (nodes.length === 0) continue
      const original = nodes.map(node => textOfT(node)).join('')
      if (!original.includes('{') && !original.includes('@')) continue

      const result = substitute(original, values)
      if (result.hits === 0) continue
      hits += result.hits

      setTextOfT(nodes[0]!, result.text)
      for (const node of nodes.slice(1)) setTextOfT(node, '')
    }
  }
  return hits
}

/**
 * 跨 run 清理空括号。
 *
 * ## 为什么要单独一遍
 *
 * 模板里辅导员那一行的括号和占位符**不在同一个 run**：
 *
 *     run[14] = " ("                 ← 左括号
 *     run[15] = "{@辅导员3电话@}"      ← 占位符（替换后变空）
 *     run[16] = ")"                  ← 右括号
 *
 * 按 run 分组永远拼不出 `()`，但页面上看起来就是一个空的 `()`。
 *
 * ## 做法
 *
 * 把段落里所有 `w:t` 按顺序拼成一条长串，在上面找 `(空白)` / `（空白）`，
 * 记下要删的字符区间，然后倒着把区间映射回各个 `w:t` 删掉。
 */
function collapseAcrossRuns(paragraph: RawNode): number {
  const texts = collectNodes(
    childrenOf(paragraph),
    node => nodeName(node) === 'w:t',
  ).map(item => item.node)
  if (texts.length === 0) return 0

  const full = texts.map(node => textOfT(node)).join('')
  if (!full.includes('(') && !full.includes('（')) return 0

  // 找出所有「括号里只有空白」
  const ranges: [number, number][] = []
  const pattern = /[（(]\s*[）)]/g
  let match: RegExpExecArray | null
  while ((match = pattern.exec(full)) !== null) {
    ranges.push([match.index, match.index + match[0].length])
  }
  if (ranges.length === 0) return 0

  // 每个 w:t 在长串里的区间
  const spans: [number, number][] = []
  let cursor = 0
  for (const node of texts) {
    const length = textOfT(node).length
    spans.push([cursor, cursor + length])
    cursor += length
  }

  // 倒序处理，避免前面的删除影响后面的下标
  for (const [start, end] of [...ranges].sort((a, b) => b[0] - a[0])) {
    for (let i = texts.length - 1; i >= 0; i -= 1) {
      const [spanStart, spanEnd] = spans[i]!
      if (spanEnd <= start || spanStart >= end) continue
      const localStart = Math.max(0, start - spanStart)
      const localEnd = Math.min(spanEnd - spanStart, end - spanStart)
      const current = textOfT(texts[i]!)
      setTextOfT(texts[i]!, current.slice(0, localStart) + current.slice(localEnd))
    }
  }

  return ranges.length
}

/** 取段落文字（跳过 `mc:Fallback`）。 */
export function paragraphText(paragraph: RawNode): string {
  const parts: string[] = []
  for (const item of collectNodes(childrenOf(paragraph), node => nodeName(node) === 'w:t')) {
    if (isInFallback(item.ancestors)) continue
    parts.push(textOfT(item.node))
  }
  return parts.join('')
}

/**
 * 去掉「两个括号之间什么都没有」。
 *
 * `{@班级名称2@}（@对应班级2的宿舍人数@）` 填成空之后会留下 `（）`，
 * 用户要求「整个括号去掉」。**只处理完全空的括号对** ——
 * `（6）` 这种有内容的不能动。
 *
 * ## ⚠️ 这里要**递归所有 run**，和替换不一样
 *
 * 替换时不能递归进文本框（否则会把文本框的文字当外层处理，见
 * `branchGroups` 的注释）。但清括号**必须**递归 ——
 * 辅导员那行在文本框里，`{@辅导员3电话@}` 替换成空串后留下的 ` ()`
 * 就在文本框内部的 run 上。只在外面清理的话括号留在纸上（踩过：
 * 用户截图发现「TS 版比 Python 版多一个（）」）。
 */
export function collapseEmptyBrackets(paragraph: RawNode): number {
  let removed = 0
  const allRuns = collectNodes(
    childrenOf(paragraph),
    node => nodeName(node) === 'w:r',
  ).map(item => item.node)

  /*
   * 第一遍：**跨 run** 清理。
   *
   * 模板里辅导员那一行的括号和占位符**在不同的 run 里**：
   *
   *     run[14] = " ("
   *     run[15] = "{@辅导员3电话@}"
   *     run[16] = ")"
   *
   * 按 run 分组拼不出 `()`，所以要先按段落把连续的同层 run 当成一组，
   * 整段拼起来找「括号里只有空白」的情况，再删掉对应的字符。
   */
  removed += collapseAcrossRuns(paragraph)

  // 第二遍：组内清理（兜底，处理同一 run 内的情况）
  for (const run of allRuns) {
    for (const nodes of branchGroups(run)) {
      if (nodes.length === 0) continue
      const original = nodes.map(node => textOfT(node)).join('')
      if (!original.includes('（）') && !original.includes('()')) continue

      /*
       * 清掉「括号里什么都没有」的情况。
       *
       * 模板里的括号有全角 `（）` 也有半角 `()`，两种都要认 ——
       * `{@辅导员3电话@}` 被替换成空串后会留下 ` ()`（半角），
       * 只处理全角的话页面上会多出一个空括号（踩过）。
       */
      const cleaned = original.replace(/（）|\(\s*\)/g, '')
      if (cleaned === original) continue
      removed += 1

      setTextOfT(nodes[0]!, cleaned)
      for (const node of nodes.slice(1)) setTextOfT(node, '')
    }
  }
  return removed
}
