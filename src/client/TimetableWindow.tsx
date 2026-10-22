import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { createPortal } from 'react-dom'
import {
  clampPosition, defaultPosition, fitToViewport, isDragMove, keyboardStep, parseStoredPosition,
  type Point, type Size,
} from './timetable-geometry.ts'
import { NS } from './locales.ts'

/** 位置持久化键，前缀与仓库其它偏好保持一致。 */
export const TIMETABLE_POSITION_KEY = 'dsh-codex-ui.timetable-window.v1'

/** 窗口尺寸：默认高度容纳 8 节 + 表头，同时不超出常见笔记本可视区。 */
const WINDOW_SIZE: Size = { width: 820, height: 760 }

/** 视口比该宽度更窄时收窄窗口，避免小屏溢出。 */
const MIN_WINDOW_WIDTH = 420

const STYLE = `
.dcu-ttw{position:fixed;z-index:1050;display:flex;flex-direction:column;box-sizing:border-box;border:1px solid color-mix(in srgb,var(--dcu-sidebar-primary,#20372a) 16%,transparent);border-radius:14px;overflow:hidden;color:var(--dsw-alias-label-primary,#393d3e);background:color-mix(in srgb,#fff 72%,transparent);-webkit-backdrop-filter:blur(22px) saturate(1.7);backdrop-filter:blur(22px) saturate(1.7);box-shadow:0 18px 44px rgba(31,39,36,.22),0 2px 6px rgba(31,39,36,.10);font:13px/20px var(--dsw-font-family,system-ui)}
.dcu-ttw[data-dragging=true]{will-change:transform;user-select:none}
.dcu-ttw[data-dragging=true] *{cursor:grabbing!important}
body[data-ds-dark-theme] .dcu-ttw{background:rgba(36,40,39,.78);border-color:rgba(255,255,255,.12);box-shadow:0 18px 44px rgba(0,0,0,.5),0 2px 6px rgba(0,0,0,.3)}
@supports not ((backdrop-filter:blur(1px)) or (-webkit-backdrop-filter:blur(1px))){.dcu-ttw{background:#fff}body[data-ds-dark-theme] .dcu-ttw{background:#242827}}
.dcu-ttw-bar{display:flex;align-items:center;gap:8px;height:44px;flex:none;padding:0 8px 0 12px;cursor:grab;touch-action:none}
.dcu-ttw-bar:active{cursor:grabbing}
.dcu-ttw-title{display:flex;align-items:baseline;gap:8px;min-width:0;flex:1}
.dcu-ttw-title strong{font-size:14px;font-weight:600}
.dcu-ttw-sub{color:var(--dcu-sidebar-tertiary,#5b6961);font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dcu-ttw-close{appearance:none;display:grid;place-items:center;width:28px;height:28px;flex:none;padding:0;border:0;border-radius:8px;background:transparent;color:var(--dcu-sidebar-secondary,#676b6c);cursor:pointer}
.dcu-ttw-close:hover{background:color-mix(in srgb,var(--dcu-sidebar-primary,#20372a) 8%,transparent);color:var(--dcu-sidebar-primary,#20372a)}
.dcu-ttw-close:focus-visible{outline:2px solid #0f6fe0;outline-offset:1px}
.dcu-ttw-body{flex:1;min-height:0;overflow:auto;padding:0 12px 12px}
/* 课表网格样式已迁到 TimetableGrid.tsx，随组件自身携带，保证在任意容器里都正确渲染。 */
`

type Props = {
  t: TranslateNS<typeof NS>
  title: string
  subtitle?: string
  onClose: () => void
  children: ReactNode
}

/**
 * 半透明、可拖动的浮动窗口。
 *
 * 用 createPortal 挂到 body：侧栏与工作区的祖先都有 overflow:hidden，
 * 放在里面一定会被裁剪。层级 1050 位于设置页(1000)之上、全局搜索(10020) 之下。
 *
 * 拖动使用 window 捕获阶段监听 + pointer capture，
 * 与仓库既有的 sidebar-drag 约定一致，能阻止宿主标题栏拖拽区抢走指针。
 */
export function TimetableWindow({ t, title, subtitle, onClose, children }: Props) {
  const box = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState<Point | undefined>(undefined)
  const [size, setSize] = useState<Size>(WINDOW_SIZE)
  const [dragging, setDragging] = useState(false)
  const offset = useRef<Point>({ x: 0, y: 0 })

  // 首帧按当前视口算出默认位置，并优先恢复上次位置。
  useLayoutEffect(() => {
    const viewport = { width: window.innerWidth, height: window.innerHeight }
    const width = Math.min(WINDOW_SIZE.width, Math.max(MIN_WINDOW_WIDTH, viewport.width - 24))
    const next = { width, height: Math.min(WINDOW_SIZE.height, Math.max(320, viewport.height - 24)) }
    setSize(next)
    const stored = parseStoredPosition(window.localStorage.getItem(TIMETABLE_POSITION_KEY))
    setPosition(stored === undefined ? defaultPosition(next, viewport) : fitToViewport(stored, next, viewport))
  }, [])

  // 视口变化时把窗口重新拉回可见范围。
  useEffect(() => {
    const onResize = (): void => {
      setPosition(current => current === undefined ? current : fitToViewport(current, size, { width: window.innerWidth, height: window.innerHeight }))
    }
    window.addEventListener('resize', onResize)
    return () => { window.removeEventListener('resize', onResize) }
  }, [size])

  // Esc 关闭：只在焦点位于窗口内时响应，避免和搜索框抢 Esc。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && box.current?.contains(document.activeElement) === true) {
        event.preventDefault()
        onClose()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => { document.removeEventListener('keydown', onKeyDown) }
  }, [onClose])

  const persist = useCallback((next: Point): void => {
    try { window.localStorage.setItem(TIMETABLE_POSITION_KEY, JSON.stringify(next)) } catch { /* 存储不可用时忽略 */ }
  }, [])

  const onPointerDown = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !event.isPrimary) return
    const target = event.target as Element
    // 按钮等交互元素不触发拖动。
    if (target.closest('button,input,select,textarea,a[href],[data-no-drag]') !== null) return
    if (position === undefined) return
    event.preventDefault()
    offset.current = { x: event.clientX - position.x, y: event.clientY - position.y }
    setDragging(true)
    const handle = event.currentTarget
    handle.setPointerCapture?.(event.pointerId)
  }, [position])

  useEffect(() => {
    if (!dragging) return
    const onMove = (event: PointerEvent): void => {
      const next = {
        x: event.clientX - offset.current.x,
        y: event.clientY - offset.current.y,
      }
      setPosition(clampPosition(next, size, { width: window.innerWidth, height: window.innerHeight }))
    }
    const onUp = (): void => {
      setDragging(false)
      setPosition(current => {
        if (current !== undefined) persist(current)
        return current
      })
    }
    // 捕获阶段监听，先于宿主标题栏的拖拽区处理。
    window.addEventListener('pointermove', onMove, true)
    window.addEventListener('pointerup', onUp, true)
    window.addEventListener('pointercancel', onUp, true)
    return () => {
      window.removeEventListener('pointermove', onMove, true)
      window.removeEventListener('pointerup', onUp, true)
      window.removeEventListener('pointercancel', onUp, true)
    }
  }, [dragging, persist, size])

  // 键盘移动：方向键 10px，Shift + 方向键 1px。
  const onKeyDown = useCallback((event: React.KeyboardEvent<HTMLDivElement>) => {
    const deltas: Record<string, Point> = {
      ArrowLeft: { x: -1, y: 0 }, ArrowRight: { x: 1, y: 0 },
      ArrowUp: { x: 0, y: -1 }, ArrowDown: { x: 0, y: 1 },
    }
    const delta = deltas[event.key]
    if (delta === undefined || position === undefined) return
    event.preventDefault()
    const step = keyboardStep(event.shiftKey)
    const next = clampPosition({ x: position.x + delta.x * step, y: position.y + delta.y * step }, size, { width: window.innerWidth, height: window.innerHeight })
    setPosition(next)
    persist(next)
  }, [persist, position, size])

  if (position === undefined) return null
  return createPortal(
    <div
      ref={box}
      className="dcu-ttw"
      data-dcu-timetable=""
      data-dragging={dragging}
      role="dialog"
      aria-label={title}
      aria-modal={false}
      style={{ left: `${position.x}px`, top: `${position.y}px`, width: `${size.width}px`, height: `${size.height}px` }}
    >
      <style>{STYLE}</style>
      <div
        className="dcu-ttw-bar"
        data-dcu-ttw-handle=""
        tabIndex={0}
        aria-roledescription={t('timetable.dragHandle')}
        onPointerDown={onPointerDown}
        onKeyDown={onKeyDown}
      >
        <span className="dcu-ttw-title">
          <strong>{title}</strong>
          {subtitle !== undefined && <span className="dcu-ttw-sub">{subtitle}</span>}
        </span>
        <button type="button" className="dcu-ttw-close" aria-label={t('timetable.close')} onClick={onClose}>
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
        </button>
      </div>
      <div className="dcu-ttw-body">{children}</div>
    </div>,
    document.body,
  )
}

/** 导出拖动判定，供测试复用同一阈值语义。 */
export { isDragMove }
