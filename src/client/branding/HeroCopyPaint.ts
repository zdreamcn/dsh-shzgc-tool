/**
 * 新建页 hero 文案改写：把宿主的「探索未至之境 / 预览版」换成学院品牌文案。
 *
 * 这两条文案来自 `@deepseek-ai/dsh-client-ui-conversation` 自己的 locale（namespace `conversation`
 * 的 `hero.headline` / `hero.preview`），而 `ctx.locale.register()` 对同一个 (ns, locale) 会直接抛错，
 * 所以无法用更晚注册的词典覆盖。这里改为最小侵入的 DOM painting：
 *
 * - 只改标题组里两个叶子 span 的**文本节点 data**（不替换节点、不动结构），绝不搬移/重建 React
 *   管理的节点（否则宿主重渲染会因节点父级脱钩抛 NotFoundError，整页白屏）。
 * - MutationObserver + requestAnimationFrame 合并重绘（与 conversation-header.ts 同款节流），
 *   宿主每次重渲染把文案改回官方值后会自动再次上色。
 * - 幂等：文本已经是目标值时不再写 DOM，因此自身写入触发的回调会在下一帧自然收敛，不会死循环。
 * - 可回退：disposer 断开监听，并把仍挂载的 span 还原成上色前记录的原文。
 *
 * 类名是 CSS Modules 哈希（如 `pXSMma_titleGroup`），哈希前缀每次构建可能变化，
 * 因此沿用仓库既有写法：属性子串选择器，不写死哈希。
 */
import { HERO_BADGE, HERO_HEADLINE } from './brand-asset.ts'

/** hero 标题组选择器（宿主 `<span class="_titleGroup">`）。 */
export const HERO_TITLE_GROUP_SELECTOR = '[class*="_titleGroup"]'

/** hero「预览版」徽章选择器（宿主 `<span class="_previewBadge">`）。 */
export const HERO_PREVIEW_BADGE_SELECTOR = '[class*="_previewBadge"]'

/** hero 标题行选择器，用于确认 titleGroup 确实处在宿主标题结构里。 */
export const HERO_HEADLINE_ROW_SELECTOR = '[class*="_headline"]'

/** 上色记录：元素 → 上色前的原文。回退时写回原文，元素被卸载后清理。 */
type PaintedText = {
  /** 上色前该 span 的原文。 */
  original: string
}

/**
 * 每个观察者各自持有一份记录，避免重复注册（如开发期 effect 重跑）时互相还原。
 * 无参 `paintHeroCopy()` 使用这份模块级记录。
 */
const defaultRecords = new Map<Element, PaintedText>()

/**
 * 读出 span 里唯一的文本节点；结构不是「单个纯文本叶子」时返回 undefined。
 * @param span - 目标 span。
 * @returns 文本节点，或 undefined（含元素子节点 / 多子节点 / 空）。
 */
function soleTextNode(span: Element): Text | undefined {
  const children = span.childNodes
  if (children.length !== 1) return undefined
  const only = children[0]
  return only.nodeType === 3 ? only as Text : undefined
}

/**
 * 把一个 span 上色，返回本次是否真正写了 DOM。
 *
 * 改写走文本节点的 `data` 而不是 `textContent`：后者会用新节点替换旧节点，
 * 在宿主 React 的重渲染里留下脱钩的 fiber 引用，容易触发 NotFoundError。
 * 保留原文本节点身份，React 后续重渲染仍能正常写回官方文案（观察者会再上色）。
 * 只有文本与目标不一致时才赋值，保证重复调用是幂等的。
 * 原文只在实际写入前记录：若文本已经是目标值（另一个观察者先上了色），就不覆盖记录，
 * 避免把「已上色的文案」当成原文，disposer 时还原成错的字符串。
 * @param span - 目标叶子 span。
 * @param target - 期望文案。
 * @param records - 上色记录表。
 * @returns 1 表示本次写入，0 表示已是目标值或结构不符未动。
 */
function paintSpan(span: Element, target: string, records: Map<Element, PaintedText>): number {
  // 只改纯文本叶子：宿主结构若变了（多出子元素），宁可不动也不破坏 React 的子树。
  const node = soleTextNode(span)
  if (node === undefined) return 0
  if (node.data === target) return 0
  if (!records.has(span)) records.set(span, { original: node.data })
  node.data = target
  return 1
}

/**
 * 清理已经离开文档的上色记录（宿主切换会话/重渲染后旧 span 会被卸载）。
 * @param records - 上色记录表。
 */
function prunePainted(records: Map<Element, PaintedText>): void {
  for (const span of records.keys()) {
    if (!span.isConnected) records.delete(span)
  }
}

/**
 * 找出 hero 标题结构里的「标题 span」与「徽章 span」。
 * 标题 span 在宿主里没有 class（`<span>{t('hero.headline')}</span>`），所以按 titleGroup 的
 * 直接子元素里排除徽章来定位。
 * @param doc - 待扫描的文档。
 * @returns 逐个标题组的 span 对；hero 不存在时返回空数组。
 */
export function collectHeroCopySpans(doc: Document = document): { headline: Element; badge: Element }[] {
  const pairs: { headline: Element; badge: Element }[] = []
  for (const group of doc.querySelectorAll(HERO_TITLE_GROUP_SELECTOR)) {
    // 结构守卫：titleGroup 必须位于宿主的 headline 行内，避免误伤其它同名类名的组件。
    if (group.closest(HERO_HEADLINE_ROW_SELECTOR) === null) continue
    const children = Array.from(group.children)
    const badge = children.find(child => child.matches(HERO_PREVIEW_BADGE_SELECTOR))
    if (badge === undefined) continue
    const headline = children.find(child => child !== badge)
    if (headline === undefined) continue
    pairs.push({ headline, badge })
  }
  return pairs
}

/**
 * 把一份记录表对应的 hero 文案上色一次，返回本次改写的节点数。
 * @param doc - 待上色的文档。
 * @param records - 上色记录表。
 * @returns 本次实际写入文本的节点数量。
 */
function paintInto(doc: Document, records: Map<Element, PaintedText>): number {
  let changed = 0
  for (const { headline, badge } of collectHeroCopySpans(doc)) {
    changed += paintSpan(headline, HERO_HEADLINE, records)
    changed += paintSpan(badge, HERO_BADGE, records)
  }
  if (changed > 0) prunePainted(records)
  return changed
}

/**
 * 同步上色一次（不装监听），返回本次改写的节点数。
 * 供自检脚本与 MutationObserver 共用；hero 不存在时安静返回 0。
 * @param doc - 待上色的文档，默认当前文档。
 * @returns 本次实际写入文本的节点数量。
 */
export function paintHeroCopy(doc: Document = document): number {
  return paintInto(doc, defaultRecords)
}

/**
 * 把记录表里仍挂载的 span 还原成原文并清空记录（disposer 专用）。
 * 同 paintSpan，走原文本节点的 `data`，不替换节点。
 * @param records - 上色记录表。
 */
function restoreRecords(records: Map<Element, PaintedText>): void {
  for (const [span, record] of records) {
    if (!span.isConnected) continue
    const node = soleTextNode(span)
    if (node !== undefined) node.data = record.original
    else span.textContent = record.original
  }
  records.clear()
}

/** 判断一条 mutation 是否可能影响 hero 文案，避免流式回答也触发全文档重绘。 */
function isHeroCopyNode(node: Node): boolean {
  const element = node instanceof Element ? node : (node.parentElement ?? null)
  if (element === null) return false
  if (element.closest(HERO_TITLE_GROUP_SELECTOR) !== null) return true
  return element.querySelector(`${HERO_TITLE_GROUP_SELECTOR},${HERO_PREVIEW_BADGE_SELECTOR}`) !== null
}

/** 过滤 mutation 记录：只有标题组相关的变更才值得排一帧。 */
function mutationsTouchHeroCopy(records: readonly MutationRecord[]): boolean {
  for (const record of records) {
    if (isHeroCopyNode(record.target)) return true
    for (const node of record.addedNodes) {
      if (isHeroCopyNode(node)) return true
    }
    for (const node of record.removedNodes) {
      if (isHeroCopyNode(node)) return true
    }
  }
  return false
}

/**
 * 观察新建页 hero 并持续把官方文案上色成学院品牌文案。
 * @param doc - 目标文档，默认当前文档；head 或 body 未就绪时退化为空操作。
 * @returns 断开观察、取消待执行帧并还原原文的 disposer。
 */
export function observeHeroCopy(doc: Document = document): () => void {
  if (typeof window === 'undefined' || doc.body === null) return () => {}
  // 每个观察者独立记账：重复注册（开发期 effect 重跑）时互不干扰，各自 disposal 只还原自己的写入。
  const records = new Map<Element, PaintedText>()
  let applying = false
  let frame: number | undefined
  let warned = false

  const run = (): void => {
    frame = undefined
    if (applying) return
    applying = true
    try {
      paintInto(doc, records)
    } catch (error) {
      // 观察回调里抛错会连带打断宿主的渲染队列，这里只记录一次。
      if (!warned) {
        warned = true
        console.warn('DSH 品牌文案上色失败：', error)
      }
    } finally {
      applying = false
    }
  }

  const sync = (): void => {
    if (frame !== undefined) return
    frame = window.requestAnimationFrame(run)
  }

  sync()
  const observer = new MutationObserver(recordsBatch => {
    if (mutationsTouchHeroCopy(recordsBatch)) sync()
  })
  observer.observe(doc.body, { childList: true, subtree: true, characterData: true })
  return () => {
    observer.disconnect()
    if (frame !== undefined) window.cancelAnimationFrame(frame)
    frame = undefined
    try {
      restoreRecords(records)
    } catch {
      // 回退失败不应阻断插件停用流程。
    }
  }
}
