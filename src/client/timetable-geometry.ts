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
