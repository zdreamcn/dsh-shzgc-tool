/**
 * 修：屏幕位移 → SVG 坐标的换算。
 *
 * ## 日志暴露的问题
 *
 *     "屏幕增量": [-1, 0]
 *     "映射增量": ["-207.77", "238.82"]     ← 差 200 多倍
 *     "变换前": "translate(-20566.11,23649.1)"
 *
 * 元素每帧被推出去 200+ 像素，一秒就飞到画布外 —— 用户看到的就是「消失」。
 *
 * ## 根因：`getScreenCTM().inverse()` 混进了元素自身的变换
 *
 * `getScreenCTM()` 返回的是「**该元素**的用户坐标 → 屏幕坐标」矩阵。
 * 它包含了元素自己的 `transform`（以及所有祖先的）。
 *
 * 拖动时元素一直在加 `translate`，于是 CTM 一直在变 —— 用它的逆矩阵
 * 去换算下一帧的位移，等于**每帧都在放大上一次的位移**：
 *
 *     第 1 帧: translate(0,0)      → 加 (-207,238)
 *     第 2 帧: translate(-207,238) → 加 (-207,238)  ← CTM 变了，比例也变了
 *     …
 *     第 N 帧: translate(-20566,23649)
 *
 * ## 正确做法：只取「缩放比」，不取完整逆矩阵
 *
 * 屏幕像素和 SVG 用户坐标的关系就是**一个缩放比**（viewBox 到显示尺寸）。
 * 拿这个比例相乘即可，不需要矩阵求逆，也不会被元素的 translate 影响。
 *
 * 从 `getScreenCTM()` 里取 `a`（x 缩放）和 `d`（y 缩放）两个分量 ——
 * `translate` 只影响 `e`/`f`，不影响 `a`/`d`。所以即使元素的 translate
 * 天天变，缩放比是稳定的。
 *
 * 前提是**用 SVG 根节点**的 CTM（根节点自己的 transform 一般只有 viewBox
 * 映射）。调用处传的是 `root`，符合。
 *
 * ## 退化路径
 *
 * CTM 拿不到（`null`）时，用 `clientWidth / viewBox宽` 自己算 —— 这是
 * 浏览器显示 SVG 的实际比例，同样不受元素 transform 影响。
 */

/**
 * 算屏幕像素 → SVG 用户坐标的缩放比。
 *
 * @param svg SVG 根节点
 * @returns `{ sx, sy }`：1 屏幕像素等于多少用户单位
 */
export function screenToUserScale(svg: SVGSVGElement): { sx: number, sy: number } {
  const ctm = svg.getScreenCTM()

  /*
   * `a` 是 x 轴缩放，`d` 是 y 轴缩放。
   * translate 只改 `e`/`f`，所以这两个分量不受元素位置影响。
   */
  if (ctm !== null && ctm.a !== 0 && ctm.d !== 0) {
    return { sx: 1 / Math.abs(ctm.a), sy: 1 / Math.abs(ctm.d) }
  }

  /* 退化：用显示尺寸和 viewBox 的比值 */
  const viewBox = svg.getAttribute('viewBox')
  let width = 0
  let height = 0
  if (viewBox !== null) {
    const parts = viewBox.trim().split(/[\s,]+/).map(Number)
    if (parts.length === 4 && parts.every(Number.isFinite)) {
      width = parts[2]!
      height = parts[3]!
    }
  }

  const displayWidth = svg.clientWidth || svg.getBoundingClientRect().width
  const displayHeight = svg.clientHeight || svg.getBoundingClientRect().height

  if (width > 0 && height > 0 && displayWidth > 0 && displayHeight > 0) {
    return { sx: width / displayWidth, sy: height / displayHeight }
  }

  /* 全都不行就当作 1:1 */
  return { sx: 1, sy: 1 }
}

/**
 * 把屏幕位移换算成 SVG 用户坐标的位移。
 *
 * 只做乘法，不做矩阵求逆 —— 见文件头部的说明。
 */
export function screenDeltaToUserSafe(
  svg: SVGSVGElement,
  dx: number,
  dy: number,
): { dx: number, dy: number } {
  const { sx, sy } = screenToUserScale(svg)

  /*
   * ## 保险：限制单次换算的幅度
   *
   * 正常情况下 `sx`/`sy` 在 0.1~10 之间（viewBox 和显示尺寸的比值）。
   * 但 `getScreenCTM()` 在某些环境（iframe、页面 CSS transform、
   * 浏览器缩放）下会返回离谱的值 —— 实测出现过屏幕动 1px、
   * 换算结果 207 的情况，元素一秒飞出画布。
   *
   * 这里把比例夹在 [0.02, 50]：
   *
   *   · 最坏情况 1 屏幕像素 = 50 用户单位 —— 拖 10px 走 500 单位，
   *     夸张但可接受（能看见元素在哪，用户可以拖回来）
   *   · 而不是 1 像素 = 200 单位，一帧就无影无踪
   *
   * 这个夹紧只是兜底，不解决换算本身的误差 —— 真正的修正是
   * 上面只用 `a`/`d` 分量（不用完整逆矩阵）。
   */
  const clamp = (value: number): number => Math.min(50, Math.max(0.02, value))

  return { dx: dx * clamp(sx), dy: dy * clamp(sy) }
}
