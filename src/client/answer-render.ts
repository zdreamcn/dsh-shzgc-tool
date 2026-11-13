/**
 * 把 ima 的答案渲染成 HTML：Markdown + 引用上标。
 *
 * ## 为什么不用 Wrapper 组件
 *
 * 答案是 ima 生成的 Markdown，需要：
 *   1. `marked` 渲染（标题/加粗/列表/表格）
 *   2. 把 `[1](@index-ref?id=1)` 换成可 hover 的上标
 *   3. 清洗危险标签（答案里出现 `<script>` 之类）
 *
 * 第 2 步必须在 Markdown 渲染**之前**做 —— `marked` 会把
 * `[1](@index-ref?id=1)` 当成普通链接渲染成 `<a>`，那样就没法挂 hover 了。
 */
import { marked } from 'marked'

/** 一条引用信息（后端从 `referenceIndexes` 事件里解析出来的）。 */
export type ImaReference = {
  index: string
  title: string
  content: string
  source: string
  knowledgeBase: string
  logoUrl: string
}

/** ima 答案里引用标记的样式。 */
const REF_PATTERN = /\[(\d+)\]\(@index-ref\?id=(\d+)\)/g

/**
 * 把答案渲染成 HTML。
 *
 * @param answer      ima 返回的 Markdown 原文
 * @param references  引用信息（`index` 对应 `[N](@index-ref?id=N)` 的 N）
 */
export function renderAnswer(answer: string, references: readonly ImaReference[]): string {
  /*
   * ① 先把引用标记换成占位符。
   *
   * 用 `<sup>` + `data-ref` 属性，前端事件委托读它来显示卡片。
   * 占位符里避免出现 Markdown 特殊字符，防止被 marked 二次处理。
   */
  const known = new Set(references.map(item => item.index))
  const withRefs = answer.replace(REF_PATTERN, (_match, _label: string, id: string) => {
    // 没有对应引用的标记直接去掉，别让老师看到空洞的上标
    if (!known.has(id)) return ''
    return `<sup class="dcu-cqa-ref" data-ref="${id}">${id}</sup>`
  })

  /*
   * ② marked 渲染。
   *
   * `breaks: true` —— 让单个换行也成段（ima 的答案经常一行一句）。
   * `gfm: true` —— 表格、删除线。
   */
  marked.setOptions({ gfm: true, breaks: true })
  const html = marked.parse(withRefs, { async: false }) as string

  /*
   * ③ 清洗。
   *
   * 答案来自 ima，理论上安全，但渲染成 HTML 前把脚本类和内联事件去掉，
   * 免得哪天 ima 的答案里混进奇怪的东西。
   */
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<iframe[\s\S]*?<\/iframe>/gi, '')
    .replace(/\son\w+\s*=\s*"[^"]*"/gi, '')
    .replace(/\son\w+\s*=\s*'[^']*'/gi, '')
    .replace(/javascript:/gi, '')
}
