/**
 * 拖拽：统一用 `transform` 平移，不碰 x/y。
 *
 * ## 为什么不能用「读 x/y → 加位移 → 写回 x/y」
 *
 * `getPosition()` 读的是元素属性，但**元素在屏幕上的实际位置**和
 * 属性值经常不一样：
 *
 * | 情况 | 属性值 | 实际位置 |
 * |---|---|---|
 * | `<text transform="translate(200,150)">` | 没有 x/y → **0,0** | (200,150) |
 * | `<path d="M100,100 …">` | 没有 x/y → **0,0** | (100,100) |
 * | `<rect x="0" y="0">` 在 `<g transform="translate(510,255)">` 里 | (0,0) | (510,255) |
 *
 * 于是拖 1 像素时：
 *
 *     newX = 0 + 1 = 1
 *     setAttribute('x', 1)
 *     → 元素从 (200,150) 瞬移到 (1,1)   ← 用户看到「消失 / 跳到别处」
 *
 * ## 改法：只用 `transform: translate()` 叠加
 *
 * `translate` 是**相对变换**，在原有变换基础上叠加即可，不需要知道
 * 元素原本在哪。所以：
 *
 *   · `text` 靠 transform 定位  → 叠加后仍然正确
 *   · `path` 的 `d` 坐标        → 完全不用动
 *   · 在 `<g>` 里的元素         → 叠加自己的 translate，父级变换照旧生效
 *
 * ## 顺序问题
 *
 * SVG 的 transform 列表**从右往左**作用。把 `translate` 写在最前面，
 * 意味着「先做元素原本的 rotate/scale，再整体平移」——
 * 符合直觉（保持朝向，只改位置）。
 */

/** 解析 `translate(a,b)` 里的两个数。没有就返回 `[0, 0]`。 */
export function parseTranslate(transform: string): [number, number] {
  const match = /translate\(\s*([-+]?[\d.]+)\s*[,\s]\s*([-+]?[\d.]+)\s*\)/.exec(transform)
  if (match === null) {
    /* 只给了 `translate(x)` 的写法：y 默认 0 */
    const single = /translate\(\s*([-+]?[\d.]+)\s*\)/.exec(transform)
    return single === null ? [0, 0] : [Number(single[1]), 0]
  }
  return [Number(match[1]), Number(match[2])]
}

/**
 * 把元素平移一段距离（叠加到现有 `transform` 上）。
 *
 * @param element 目标元素
 * @param dx SVG 用户坐标下的水平位移
 * @param dy SVG 用户坐标下的垂直位移
 */
export function translateElement(element: Element, dx: number, dy: number): void {
  const round = (value: number): string => String(Math.round(value * 100) / 100)

  const existing = element.getAttribute('transform') ?? ''
  const [currentX, currentY] = parseTranslate(existing)

  /* 去掉旧的 translate，保留 rotate / scale / matrix 等 */
  const others = existing.replace(/translate\([^)]*\)\s*/g, '').trim()

  const translate = `translate(${round(currentX + dx)},${round(currentY + dy)})`

  element.setAttribute('transform', others === '' ? translate : `${translate} ${others}`)
}

/** 读元素当前 `translate` 的累计值（面板显示用）。 */
export function readTranslate(element: Element): { x: number, y: number } {
  const [x, y] = parseTranslate(element.getAttribute('transform') ?? '')
  return { x, y }
}
