/**
 * 把拖拽平移接到一个滚动容器上。
 *
 * 用原生事件监听而不是 React 的 onPointerDown：拖拽过程中要监听
 * window 上的移动与抬起（指针可能移出容器），并且要能
 * preventDefault 掉文字选择，用原生更直接。
 */
import { useEffect, useRef } from 'react'
import { beginDrag, clampScroll, dragScroll, passedThreshold, type DragState } from './timetable-drag.ts'

/**
 * @param scrollRef 滚动容器（同时是拖拽区域）
 * @param enabled 是否启用；内容不足以滚动时可以传 false
 */
export function useDragScroll(
  scrollRef: React.RefObject<HTMLElement | null>,
  enabled = true,
): void {
  /** 当前拖拽状态；undefined 表示没在拖。 */
  const drag = useRef<DragState | undefined>(undefined)
  /** 拖拽中给容器加 data 属性，样式据此切换「抓手」光标。 */
  const dragging = useRef(false)

  useEffect(() => {
    const element = scrollRef.current
    if (element === null || !enabled) return

    const setDragging = (value: boolean): void => {
      if (dragging.current === value) return
      dragging.current = value
      if (value) element.setAttribute('data-dragging', 'true')
      else element.removeAttribute('data-dragging')
    }

    const onPointerDown = (event: PointerEvent): void => {
      // 只响应左键；中键用于滚动条等原生行为
      if (event.button !== 0) return
      // 点在滚动条上时不接管，否则会与原生拖滚动条打架
      const rect = element.getBoundingClientRect()
      const onHorizontalBar = event.clientY >= rect.top + element.clientHeight
      const onVerticalBar = event.clientX >= rect.left + element.clientWidth
      if (onHorizontalBar || onVerticalBar) return

      drag.current = beginDrag(event.clientX, event.clientY, element.scrollLeft, element.scrollTop)
    }

    const onPointerMove = (event: PointerEvent): void => {
      const state = drag.current
      if (state === undefined) return
      // 越过阈值才开始真正拖拽并阻止选中
      if (!state.active && !passedThreshold(state, event.clientX, event.clientY)) return
      state.active = true
      setDragging(true)
      event.preventDefault()
      const next = dragScroll(state, event.clientX, event.clientY)
      const maxLeft = element.scrollWidth - element.clientWidth
      const maxTop = element.scrollHeight - element.clientHeight
      element.scrollLeft = clampScroll(next.scrollLeft, maxLeft)
      element.scrollTop = clampScroll(next.scrollTop, maxTop)
    }

    const finish = (): void => {
      drag.current = undefined
      setDragging(false)
    }

    const onPointerUp = (): void => { finish() }
    const onPointerCancel = (): void => { finish() }
    const onKeyDown = (event: KeyboardEvent): void => {
      // Esc 中断拖拽，避免「松手没收到」时卡住
      if (event.key === 'Escape') finish()
    }
    /** 拖拽中禁用文字选择，松手后恢复。 */
    const onSelectStart = (event: Event): void => {
      if (dragging.current) event.preventDefault()
    }

    element.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('pointerup', onPointerUp)
    window.addEventListener('pointercancel', onPointerCancel)
    window.addEventListener('keydown', onKeyDown)
    document.addEventListener('selectstart', onSelectStart)
    return () => {
      element.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pointercancel', onPointerCancel)
      window.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('selectstart', onSelectStart)
      element.removeAttribute('data-dragging')
    }
  }, [scrollRef, enabled])
}
