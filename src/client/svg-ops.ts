/**
 * 科研绘图：SVG 编辑器的 DOM 操作层。
 *
 * ## 为什么不放在组件里
 *
 * 这些都是**纯 DOM 操作**，和 React 没关系：
 *   · 读/写元素位置
 *   · 按元素类型决定改哪个属性
 *   · 序列化回 SVG 源码
 *
 * 拆出来有两个好处：
 *   ① 可以单测（jsdom 之外也能测纯函数部分）
 *   ② 以后接撤销/重做时不用在组件里翻半天
 *
 * ## 一个关键约定：元素类型决定改哪个属性
 *
 * | 元素 | 移动要改 |
 * |---|---|
 * | `rect` `text` `image` `use` | `x` `y` |
 * | `circle` `ellipse` | `cx` `cy` |
 * | `line` | `x1` `y1` `x2` `y2`（两端一起动） |
 * | `path` `polygon` `polyline` `g` | `transform: translate(x,y)` |
 *
 * 最后一行是重点：`path` 的坐标都编在 `d` 属性里，直接改 `x`/`y` 没用
 * （它根本没有这两个属性）。只能给 `transform`，或者重写整个 `d`
 * （复杂且容易改坏）。用 `transform` 是标准做法。
 */

/*
 * ⚠️ **本文件里的 `getPosition` / `setPosition` 不要用来做拖拽**。
 *
 * 它们读/写元素的**属性**（`x` / `cx` / `transform` 里的 translate），
 * 但元素的实际位置经常和属性值不一致：
 *
 *   · `<text transform="translate(200,150)">` 没有 x/y → 读出 0,0
 *   · `<path d="M100,100 …">` 没有 x/y → 读出 0,0
 *   · `<g>` 里的 `<rect x="0">` → 读出 0，实际在父级偏移之后
 *
 * 用「读位置 → 加位移 → 写回」会让元素瞬移到画布角落 ——
 * 就是「一拖就消失」的根因。
 *
 * 拖拽请用 `svg-drag.ts` 的 `translateElement()`（叠加 transform，不需要
 * 知道元素原本在哪）。这两个函数保留只是给面板显示用。
 */

import { adjustColor } from './svg-colors.ts'

/** 一个元素的当前位置（`x2`/`y2` 只有 `line` 用）。 */
export type ElementPosition = {
  x: number
  y: number
  x2?: number
  y2?: number
}

/** 解析 `translate(a,b)` 里的两个数。没有就返回 `[0, 0]`。 */
function parseTranslate(transform: string): [number, number] {
  const match = /translate\(\s*([-+]?[\d.]+)\s*[,\s]\s*([-+]?[\d.]+)\s*\)/.exec(transform)
  if (match === null) {
    /* 只给了 `translate(x)` 的写法：y 默认 0 */
    const single = /translate\(\s*([-+]?[\d.]+)\s*\)/.exec(transform)
    return single === null ? [0, 0] : [Number(single[1]), 0]
  }
  return [Number(match[1]), Number(match[2])]
}

/** 读数字属性，读不到当 0。 */
function numberAttr(element: Element, name: string): number {
  const raw = element.getAttribute(name)
  if (raw === null) return 0
  const value = Number.parseFloat(raw)
  return Number.isFinite(value) ? value : 0
}

/**
 * 读元素位置。
 *
 * 对于 `path`/`polygon`/`g` 这些，读的是 `transform` 里的 `translate`。
 */
export function getPosition(element: Element): ElementPosition {
  switch (element.tagName.toLowerCase()) {
    case 'circle':
    case 'ellipse':
      return { x: numberAttr(element, 'cx'), y: numberAttr(element, 'cy') }

    case 'line':
      return {
        x: numberAttr(element, 'x1'),
        y: numberAttr(element, 'y1'),
        x2: numberAttr(element, 'x2'),
        y2: numberAttr(element, 'y2'),
      }

    case 'path':
    case 'polygon':
    case 'polyline':
    case 'g': {
      const [x, y] = parseTranslate(element.getAttribute('transform') ?? '')
      return { x, y }
    }

    default:
      return { x: numberAttr(element, 'x'), y: numberAttr(element, 'y') }
  }
}

/**
 * 把元素移到绝对位置。
 *
 * @param element 目标元素
 * @param position 目标位置（`line` 的 `x2`/`y2` 也要给，否则两端不会一起动）
 */
export function setPosition(element: Element, position: ElementPosition): void {
  const { x, y } = position
  const round = (value: number): string => String(Math.round(value * 100) / 100)

  switch (element.tagName.toLowerCase()) {
    case 'circle':
    case 'ellipse':
      element.setAttribute('cx', round(x))
      element.setAttribute('cy', round(y))
      break

    case 'line':
      element.setAttribute('x1', round(x))
      element.setAttribute('y1', round(y))
      if (position.x2 !== undefined) element.setAttribute('x2', round(position.x2))
      if (position.y2 !== undefined) element.setAttribute('y2', round(position.y2))
      break

    case 'path':
    case 'polygon':
    case 'polyline':
    case 'g': {
      /*
       * 保留 transform 里的其它函数（`rotate`、`scale`），
       * 只替换 `translate`。顺序有讲究：`translate` 放前面，
       * 否则会先旋转再平移，位置和想象的不一样。
       */
      const existing = element.getAttribute('transform') ?? ''
      const others = existing.replace(/translate\([^)]*\)\s*/g, '').trim()
      const translate = `translate(${round(x)},${round(y)})`
      element.setAttribute('transform', others === '' ? translate : `${translate} ${others}`)
      break
    }

    default:
      element.setAttribute('x', round(x))
      element.setAttribute('y', round(y))
  }
}

/**
 * 把屏幕上的鼠标位移换算成 SVG 用户坐标里的位移。
 *
 * ## 为什么不能直接用 `event.clientX` 的差值
 *
 * SVG 有 `viewBox` 缩放 —— 画布可能被放大或缩小显示。
 * 屏幕移动 10 像素，在 SVG 坐标里可能等于 20 或 5。
 *
 * 用 `getScreenCTM()` 拿到「SVG 坐标 → 屏幕坐标」的变换矩阵，
 * 取它的逆矩阵，把屏幕位移投回去。
 */
export function screenDeltaToUser(
  svg: SVGSVGElement,
  dx: number,
  dy: number,
): { dx: number, dy: number } {
  const ctm = svg.getScreenCTM()
  if (ctm === null) return { dx, dy }

  const inverse = ctm.inverse()
  /* 只变换方向向量（第 4 个参数 0 表示不当成点） */
  const point = svg.createSVGPoint()
  point.x = dx
  point.y = dy
  const mapped = point.matrixTransform(inverse)
  return { dx: mapped.x, dy: mapped.y }
}

/**
 * 把 `<svg>` 序列化回字符串。
 *
 * ## 清理工作
 *
 * 导出的 SVG 里不能带编辑器自己的痕迹：
 *   · 高亮框 `.dcu-de-highlight`
 *   · 选中类 `.dcu-de-selected`
 *
 * 否则用户导出的图里会多一个蓝色虚线框。
 *
 * ## 为什么要补 `width`/`height` 和 `xmlns`
 *
 * 编辑时为了让 SVG 自适应容器，把根标签的 `width`/`height` 删掉了。
 * 导出时要加回来，否则别的软件打开会当成 0×0。
 * `xmlns` 是 SVG 命名空间声明，独立的 `.svg` 文件必须有。
 */
export function serializeSvg(root: SVGSVGElement): string {
  /* 克隆一份再清理，不动界面上那个 */
  const clone = root.cloneNode(true) as SVGSVGElement

  clone.querySelectorAll('.dcu-de-highlight').forEach(node => { node.remove() })
  clone.querySelectorAll('.dcu-de-selected').forEach(node => {
    node.classList.remove('dcu-de-selected')
    /* 类名空了就把属性删掉，别留一个 class="" */
    if (node.getAttribute('class') === '') node.removeAttribute('class')
  })

  /* viewBox 有就按它写回宽高 */
  const viewBox = clone.getAttribute('viewBox')
  if (viewBox !== null) {
    const parts = viewBox.trim().split(/[\s,]+/).map(Number)
    if (parts.length === 4 && parts.every(Number.isFinite)) {
      clone.setAttribute('width', String(parts[2]))
      clone.setAttribute('height', String(parts[3]))
    }
  }

  if (!clone.hasAttribute('xmlns')) {
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
  }

  return new XMLSerializer().serializeToString(clone)
}

/**
 * 撤销/重做栈。
 *
 * ## 为什么存「源码快照」而不是「操作记录」
 *
 * 操作记录（command pattern）省内存，但每加一种编辑动作就要写一对
 * 正向/反向操作 —— 改坐标、改颜色、改文字、复制、删除…十几对，
 * 且一旦漏写反向操作就有隐蔽 bug。
 *
 * 快照简单粗暴：每次操作前把整张 SVG 序列化存起来。一张图约 15 KB，
 * 存 50 步不到 1 MB，可接受。
 *
 * ## 为什么不做「合并连续操作」
 *
 * 拖拽过程中会连续触发几十次 `mousemove`。如果每次都存快照，
 * 一次拖拽就吃掉几十个历史栈位置。
 *
 * 所以拖拽**只在开始前存一次**（`commit()` 在 mousedown 时调，
 * 不是 mousemove）。
 */
export class HistoryStack {
  private readonly limit: number
  private past: string[] = []
  private future: string[] = []

  constructor(limit = 50) {
    this.limit = limit
  }

  /** 记一步（把**操作前**的源码存进来）。会清空 redo 分支。 */
  commit(snapshot: string): void {
    /* 和栈顶一样就不存 —— 避免点一下没动也占一格 */
    if (this.past[this.past.length - 1] === snapshot) return
    this.past.push(snapshot)
    if (this.past.length > this.limit) this.past.shift()
    this.future = []
  }

  /**
   * 撤销。
   *
   * @param current 当前源码（要推进 redo 栈）
   * @returns 上一步的源码；没有可撤销的返回 `undefined`
   */
  undo(current: string): string | undefined {
    const previous = this.past.pop()
    if (previous === undefined) return undefined
    this.future.push(current)
    return previous
  }

  /**
   * 重做。
   *
   * @param current 当前源码（要推回 undo 栈）
   * @returns 下一步的源码；没有可重做的返回 `undefined`
   */
  redo(current: string): string | undefined {
    const next = this.future.pop()
    if (next === undefined) return undefined
    this.past.push(current)
    return next
  }

  get canUndo(): boolean {
    return this.past.length > 0
  }

  get canRedo(): boolean {
    return this.future.length > 0
  }

  clear(): void {
    this.past = []
    this.future = []
  }
}

/* ============================================================
 * 全局操作（对应原编辑器的色调 / 单色 / 灰阶 / 文字缩放 / 画板）
 * ============================================================ */

/**
 * 把整张图里所有 `fill` / `stroke` 按规则换色。
 *
 * ## 处理三处
 *
 *   ① 元素上的 `fill` / `stroke` 属性
 *   ② 元素 `style=""` 内联里的 `fill:` / `stroke:`
 *   ③ `<style>` 标签里的 CSS（原编辑器也处理了，很多素材用类选择器）
 *
 * `none` 和 `transparent` 跳过 —— 那是「不描边」的意思，不是颜色。
 *
 * @param root SVG 根节点
 * @param transform 颜色变换函数，返回 `undefined` 表示不改
 * @returns 改动了几处
 */
export function recolorAll(
  root: SVGSVGElement,
  transform: (color: string) => string | undefined,
): number {
  let changed = 0

  /** 改一个属性值。 */
  const applyAttr = (element: Element, name: 'fill' | 'stroke'): void => {
    const value = element.getAttribute(name)
    if (value === null) return
    if (value === 'none' || value === 'transparent') return
    const next = transform(value)
    if (next === undefined || next === value) return
    element.setAttribute(name, next)
    changed += 1
  }

  for (const element of [root, ...root.querySelectorAll('*')]) {
    applyAttr(element, 'fill')
    applyAttr(element, 'stroke')

    /* 内联 style 里的 fill:/stroke: */
    const style = element.getAttribute('style')
    if (style !== null && /(fill|stroke)\s*:/.test(style)) {
      const next = style.replace(
        /(fill|stroke)(\s*:\s*)([^;]+)/gi,
        (whole, property: string, sep: string, rawValue: string) => {
          const value = rawValue.trim()
          if (value === 'none' || value === 'transparent') return whole
          const transformed = transform(value)
          if (transformed === undefined) return whole
          return `${property}${sep}${transformed}`
        },
      )
      if (next !== style) {
        element.setAttribute('style', next)
        changed += 1
      }
    }
  }

  /* <style> 标签 */
  for (const styleElement of root.querySelectorAll('style')) {
    const css = styleElement.textContent ?? ''
    if (!/(fill|stroke)\s*:/.test(css)) continue

    const next = css.replace(
      /(fill|stroke)(\s*:\s*)([^;}\s]+)/gi,
      (whole, property: string, sep: string, rawValue: string) => {
        const value = rawValue.trim()
        if (value === 'none' || value === 'transparent') return whole
        const transformed = transform(value)
        if (transformed === undefined) return whole
        return `${property}${sep}${transformed}`
      },
    )
    if (next !== css) {
      styleElement.textContent = next
      changed += 1
    }
  }

  return changed
}

/** 全局调色的参数。 */
export type ColorAdjustment = {
  /** 色相偏移（度）。 */
  hue: number
  /** 饱和度百分比（100 = 不变）。 */
  saturation: number
  /** 亮度百分比（100 = 不变）。 */
  lightness: number
}

/**
 * 给整张图换个色调。
 *
 * 就是 `recolorAll` + `adjustColor` 的组合，单独包一层是为了让调用处
 * 读起来像一件事。
 */
export function applyGlobalColor(root: SVGSVGElement, adjustment: ColorAdjustment): number {
  return recolorAll(root, color =>
    adjustColor(color, adjustment.hue, adjustment.saturation, adjustment.lightness))
}

/**
 * 全部文字统一放大/缩小。
 *
 * ## 为什么按元素算而不是改 `<svg>` 的 font-size
 *
 * 素材里每个 `<text>` 都自带 `font-size="14"` 这样的绝对值和
 * `font-family`，继承不生效 —— 只能逐个改。
 *
 * 没写 `font-size` 的元素用浏览器算出来的实际值（`getComputedStyle`），
 * 否则会漏掉那些靠 CSS 类定字号的。
 *
 * @param root SVG 根节点
 * @param scale 缩放倍数（1 = 不变）
 * @returns 改了几个
 */
export function scaleText(root: SVGSVGElement, scale: number): number {
  let changed = 0

  for (const element of root.querySelectorAll('text')) {
    const attr = element.getAttribute('font-size')
    let base: number

    if (attr !== null) {
      base = Number.parseFloat(attr)
      if (!Number.isFinite(base)) continue
    } else {
      /*
       * 没有 `font-size` 属性：用计算值。但计算值可能是 `14px` 这种，
       * 也可能继承了 `<svg>` 的默认 16px —— 无论如何取数字即可。
       */
      const computed = window.getComputedStyle(element as Element).fontSize
      base = Number.parseFloat(computed)
      if (!Number.isFinite(base) || base <= 0) continue
    }

    const next = Math.round(base * scale * 100) / 100
    element.setAttribute('font-size', String(next))
    changed += 1
  }

  return changed
}

/**
 * 改画板尺寸。
 *
 * `viewBox` 要一起改，否则改的只是显示大小、图形不会跟着放大。
 * 原编辑器的 `adjustCanvasSize` 也是这么做的。
 *
 * @param root SVG 根节点
 * @param width 新宽度
 * @param height 新高度
 */
export function resizeCanvas(root: SVGSVGElement, width: number, height: number): void {
  const safeWidth = Math.max(1, Math.round(width))
  const safeHeight = Math.max(1, Math.round(height))

  root.setAttribute('width', String(safeWidth))
  root.setAttribute('height', String(safeHeight))

  /*
   * viewBox 保留原有的原点（`min-x min-y`），只换宽高 ——
   * 有些素材的 viewBox 起点是负数（比如 `-633.89 -103.27 ...`），
   * 直接写成 `0 0 w h` 会让整个图形移位。
   */
  const viewBox = root.getAttribute('viewBox')
  let minX = 0
  let minY = 0
  if (viewBox !== null) {
    const parts = viewBox.trim().split(/[\s,]+/).map(Number)
    if (parts.length === 4 && parts.every(Number.isFinite)) {
      minX = parts[0]!
      minY = parts[1]!
    }
  }
  root.setAttribute('viewBox', `${minX} ${minY} ${safeWidth} ${safeHeight}`)
}

/** 读当前画板尺寸（从 `viewBox` 推，没有就退回 `width`/`height`）。 */
export function readCanvasSize(root: SVGSVGElement): { width: number, height: number } {
  const viewBox = root.getAttribute('viewBox')
  if (viewBox !== null) {
    const parts = viewBox.trim().split(/[\s,]+/).map(Number)
    if (parts.length === 4 && parts.every(Number.isFinite)) {
      return { width: Math.round(parts[2]!), height: Math.round(parts[3]!) }
    }
  }
  return {
    width: Math.round(Number.parseFloat(root.getAttribute('width') ?? '1200') || 1200),
    height: Math.round(Number.parseFloat(root.getAttribute('height') ?? '800') || 800),
  }
}
