/**
 * 分页页码序列的计算。
 *
 * 单独拆成纯函数，方便直接单测边界情况（页数少、页数多、当前页在头/中/尾）。
 *
 * 规则（与常见后台系统一致）：
 *   - 总页数不超过 maxButtons 时，全部显示；
 *   - 否则首末页始终显示，当前页左右各留 siblings 个；
 *   - 中间被省略的区间用 `null` 表示，渲染成「…」。
 *
 * 例：总 20 页、当前第 10 页、maxButtons 7
 *   → [1, null, 8, 9, 10, 11, 12, null, 20]
 */
export function buildPageList(input: {
  pageNum: number
  totalPages: number
  /** 页码按钮总数上限（含首末页与当前页），默认 7。 */
  maxButtons?: number
  /** 当前页左右各显示几个页码，默认 2。 */
  siblings?: number
}): (number | null)[] {
  const totalPages = Math.max(1, Math.trunc(input.totalPages))
  const pageNum = Math.min(Math.max(1, Math.trunc(input.pageNum)), totalPages)
  const maxButtons = Math.max(5, Math.trunc(input.maxButtons ?? 7))
  const siblings = Math.max(1, Math.trunc(input.siblings ?? 2))

  // 页数少，全显示
  if (totalPages <= maxButtons) {
    return Array.from({ length: totalPages }, (_, index) => index + 1)
  }

  // 首末页 + 当前页 + 左右 siblings，再留两个位置给省略号
  const windowSize = siblings * 2 + 3 // 首 + 末 + 当前 + 左右
  const pages = new Set<number>()
  pages.add(1)
  pages.add(totalPages)
  for (let offset = -siblings; offset <= siblings; offset += 1) {
    const page = pageNum + offset
    if (page >= 1 && page <= totalPages) pages.add(page)
  }

  /*
   * 靠近两端时把窗口往中间推，避免出现「1 … 2 3 4 5 … 20」
   * 这种左边只有省略号的空洞布局。
   */
  if (pageNum - siblings <= 2) {
    for (let page = 1; page <= Math.min(totalPages, windowSize - 2); page += 1) pages.add(page)
  }
  if (pageNum + siblings >= totalPages - 1) {
    for (let page = Math.max(1, totalPages - windowSize + 3); page <= totalPages; page += 1) pages.add(page)
  }

  const sorted = [...pages].sort((left, right) => left - right)
  const result: (number | null)[] = []
  for (let index = 0; index < sorted.length; index += 1) {
    const current = sorted[index]!
    const previous = sorted[index - 1]
    // 相邻页码之间断了 → 插一个省略号占位
    if (previous !== undefined && current - previous > 1) result.push(null)
    result.push(current)
  }
  return result
}

/** 把用户输入的页码夹到合法范围；非数字返回 undefined。 */
export function clampPageInput(text: string, totalPages: number): number | undefined {
  const trimmed = text.trim()
  if (trimmed === '' || !/^\d+$/.test(trimmed)) return undefined
  const value = Number(trimmed)
  if (!Number.isFinite(value)) return undefined
  return Math.min(Math.max(1, Math.trunc(value)), Math.max(1, Math.trunc(totalPages)))
}
