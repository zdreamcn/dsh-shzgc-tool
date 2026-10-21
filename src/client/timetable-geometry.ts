/**
 * 课表窗口的位置计算：纯函数，方便单测。
 *
 * 统一使用「左上角坐标 + 视口边界钳制」，不用 right/bottom 锚定：
 * 换到更小的屏幕时，右/下锚定的窗口会整体跑到屏幕外，
 * 而左上角 + clamp 总能把它拉回可见区域。
 */

export type Point = { x: number; y: number }
export type Size = { width: number; height: number }
export type Viewport = { width: number; height: number }

/** 窗口与视口边缘保留的最小安全间距。 */
export const WINDOW_MARGIN = 8

/** 把坐标钳制在视口内，保证窗口完整可见。 */
export function clampPosition(next: Point, size: Size, viewport: Viewport, margin = WINDOW_MARGIN): Point {
  const maxX = Math.max(margin, viewport.width - size.width - margin)
  const maxY = Math.max(margin, viewport.height - size.height - margin)
  return {
    x: Math.min(Math.max(margin, next.x), maxX),
    y: Math.min(Math.max(margin, next.y), maxY),
  }
}

/**
 * 首次打开时的默认位置：视口居中略偏上，避免遮住输入区。
 */
export function defaultPosition(size: Size, viewport: Viewport): Point {
  return clampPosition({
    x: Math.round((viewport.width - size.width) / 2),
    y: Math.max(WINDOW_MARGIN, Math.round((viewport.height - size.height) / 2.4)),
  }, size, viewport)
}

/** 位移超过该阈值才算拖动，避免把单击误判成拖动。 */
export const DRAG_THRESHOLD = 3

/** 是否已经构成拖动。 */
export function isDragMove(start: Point, current: Point, threshold = DRAG_THRESHOLD): boolean {
  return Math.abs(current.x - start.x) > threshold || Math.abs(current.y - start.y) > threshold
}

/** 键盘移动步长：方向键 10px，按住 Shift 为 1px 精调。 */
export function keyboardStep(shiftKey: boolean): number {
  return shiftKey ? 1 : 10
}

/** 面积变化或视口变化后重新校正，防止窗口超出可视范围。 */
export function fitToViewport(position: Point, size: Size, viewport: Viewport): Point {
  return clampPosition(position, size, viewport)
}

/** 浮层与视口边缘之间需要留出的总空余（左右各一份）。 */
export const FLOATING_GUTTER = 24

/**
 * 让浮层尺寸自适应视口。
 *
 * 关键：不能给宽度/高度设「最小可读值」再取 max —— 视口比最小值还小时，
 * 窗口就会比视口更宽，浏览器立刻出现横向/纵向滚动条。
 * 这里严格保证 size ≤ 视口 - 留白，宁可窄一点也不撑出滚动条。
 */
export function fitSize(preferred: Size, viewport: Viewport, gutter = FLOATING_GUTTER): Size {
  // 视口异常（如 0 或非有限值）时退回一个保守尺寸，避免算出 0 宽高。
  const width = Number.isFinite(viewport.width) && viewport.width > 0 ? viewport.width : preferred.width + gutter
  const height = Number.isFinite(viewport.height) && viewport.height > 0 ? viewport.height : preferred.height + gutter
  return {
    width: Math.max(1, Math.min(preferred.width, width - gutter)),
    height: Math.max(1, Math.min(preferred.height, height - gutter)),
  }
}

/** 读取当前视口；非浏览器环境或 innerWidth 为 0 时依次兜底。 */
export function readViewport(): Viewport {
  if (typeof window === 'undefined') return { width: 0, height: 0 }
  const doc = typeof document === 'undefined' ? undefined : document.documentElement
  return {
    width: window.innerWidth || doc?.clientWidth || 0,
    height: window.innerHeight || doc?.clientHeight || 0,
  }
}

/** 可调整大小的方向。 */
export type ResizeEdge = 'n' | 's' | 'e' | 'w' | 'nw' | 'ne' | 'sw' | 'se'

/**
 * 按拖动方向调整尺寸。
 *
 * 向北/西拉伸时要同时移动左上角，否则窗口会「反向生长」。
 * 结果同时受三种约束：最小尺寸、视口边界、以及不能越过对边。
 */
export function resizeByEdge(
  origin: { position: Point; size: Size },
  edge: ResizeEdge,
  delta: Point,
  viewport: Viewport,
  min: Size = { width: 240, height: 160 },
  margin = WINDOW_MARGIN,
): { position: Point; size: Size } {
  let { x, y } = origin.position
  let { width, height } = origin.size

  if (edge.includes('e')) width = origin.size.width + delta.x
  if (edge.includes('s')) height = origin.size.height + delta.y
  if (edge.includes('w')) {
    width = origin.size.width - delta.x
    x = origin.position.x + delta.x
  }
  if (edge.includes('n')) {
    height = origin.size.height - delta.y
    y = origin.position.y + delta.y
  }

  // 缩到最小尺寸时，向左/上拉伸不能继续移动原点，否则会「边缩边跑」。
  if (edge.includes('w')) x = Math.min(x, origin.position.x + origin.size.width - min.width)
  if (edge.includes('n')) y = Math.min(y, origin.position.y + origin.size.height - min.height)

  // 不超过视口可用范围。
  width = Math.min(Math.max(min.width, width), Math.max(min.width, viewport.width - margin * 2))
  height = Math.min(Math.max(min.height, height), Math.max(min.height, viewport.height - margin * 2))

  // 原点不能跑到视口外。
  x = Math.max(margin, Math.min(x, Math.max(margin, viewport.width - width - margin)))
  y = Math.max(margin, Math.min(y, Math.max(margin, viewport.height - height - margin)))

  return { position: { x, y }, size: { width, height } }
}

/** 序列化读回的位置，只接受合法数值，损坏数据一律忽略。 */
export function parseStoredPosition(raw: string | null): Point | undefined {
  if (raw === null || raw.trim() === '') return undefined
  try {
    const parsed = JSON.parse(raw) as { x?: unknown; y?: unknown }
    if (typeof parsed.x !== 'number' || typeof parsed.y !== 'number') return undefined
    if (!Number.isFinite(parsed.x) || !Number.isFinite(parsed.y)) return undefined
    return { x: parsed.x, y: parsed.y }
  } catch {
    return undefined
  }
}
