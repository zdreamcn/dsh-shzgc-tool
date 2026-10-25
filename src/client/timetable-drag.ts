/**
 * 课表拖拽平移（抓手效果）。
 *
 * 需求：鼠标左键按住可拖动课表，像用手抓住纸面挪动。
 *
 * 几个必须处理的细节：
 *   1. 阈值：按下后移动超过 N px 才算拖拽，否则视为点击 —— 否则轻点
 *      格子也会被当成拖动，导致点选失灵。
 *   2. 拖拽中要阻止文字选中，否则会选中一片格子文字，观感很差。
 *   3. 松手与取消（Esc / 指针离开窗口）都要正确收尾，不能卡住光标。
 *   4. 不用 pointer capture：课表在滚动容器里，capture 会干扰滚动条的
 *      原生行为；改用 window 上的监听，覆盖拖出容器的情况。
 */

/** 超过这个位移才算「拖拽」，否则按点击处理。 */
export const DRAG_THRESHOLD_PX = 3

export type DragOrigin = {
  /** 指针按下时的屏幕坐标。 */
  x: number
  y: number
  /** 按下时滚动容器的 scrollLeft / scrollTop。 */
  scrollLeft: number
  scrollTop: number
}

export type DragState = {
  /** 是否已经越过阈值、进入真正的拖拽。 */
  active: boolean
  origin: DragOrigin
}

/** 开始一次可能的拖拽。 */
export function beginDrag(x: number, y: number, scrollLeft: number, scrollTop: number): DragState {
  return { active: false, origin: { x, y, scrollLeft, scrollTop } }
}

/**
 * 拖拽过程中的新滚动位置。
 *
 * 方向是「反的」：指针往右拖，内容跟着往右走，也就是 scrollLeft 减小。
 * 这正是抓手挪动纸面的直觉。
 *
 * @returns 新的 scrollLeft / scrollTop，以及是否已越过阈值
 */
export function dragScroll(state: DragState, x: number, y: number): {
  active: boolean
  scrollLeft: number
  scrollTop: number
} {
  const dx = x - state.origin.x
  const dy = y - state.origin.y
  const moved = Math.abs(dx) >= DRAG_THRESHOLD_PX || Math.abs(dy) >= DRAG_THRESHOLD_PX
  return {
    active: state.active || moved,
    scrollLeft: state.origin.scrollLeft - dx,
    scrollTop: state.origin.scrollTop - dy,
  }
}

/** 是否已越过拖拽阈值。 */
export function passedThreshold(state: DragState, x: number, y: number): boolean {
  return Math.abs(x - state.origin.x) >= DRAG_THRESHOLD_PX
    || Math.abs(y - state.origin.y) >= DRAG_THRESHOLD_PX
}

/**
 * 把滚动位置夹在合法范围内。
 *
 * 浏览器对越界值会自行收敛，但显式夹紧能避免拖拽结束后出现
 * 「回弹」的视觉跳动。
 */
export function clampScroll(value: number, max: number): number {
  if (!Number.isFinite(value)) return 0
  if (value < 0) return 0
  if (value > max) return Math.max(0, max)
  return value
}
