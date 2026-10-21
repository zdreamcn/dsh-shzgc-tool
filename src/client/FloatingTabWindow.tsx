import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { createPortal } from 'react-dom'
import { NS } from './locales.ts'
import { clampPosition, defaultPosition, fitToViewport, keyboardStep, type Point, type Size } from './timetable-geometry.ts'

const STYLE = `
.dcu-ftw{position:fixed;z-index:1050;display:flex;flex-direction:column;box-sizing:border-box;border:1px solid color-mix(in srgb,var(--dcu-sidebar-primary,#393d3e) 16%,transparent);border-radius:12px;overflow:hidden;color:var(--dsw-alias-label-primary,#23292b);background:color-mix(in srgb,#fff 88%,transparent);-webkit-backdrop-filter:blur(20px) saturate(1.6);backdrop-filter:blur(20px) saturate(1.6);box-shadow:0 18px 44px rgba(31,39,36,.24),0 2px 6px rgba(31,39,36,.10);font:13px/20px var(--dsw-font-family,system-ui)}
.dcu-ftw[data-dragging=true]{will-change:transform;user-select:none}
body[data-ds-dark-theme] .dcu-ftw{background:rgba(36,40,39,.9);border-color:rgba(255,255,255,.12);box-shadow:0 18px 44px rgba(0,0,0,.5)}
@supports not ((backdrop-filter:blur(1px)) or (-webkit-backdrop-filter:blur(1px))){.dcu-ftw{background:#fff}body[data-ds-dark-theme] .dcu-ftw{background:#242827}}
.dcu-ftw-bar{display:flex;align-items:center;gap:8px;height:40px;flex:none;padding:0 8px 0 14px;cursor:grab;touch-action:none;border-bottom:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.08))}
.dcu-ftw-bar:active{cursor:grabbing}
.dcu-ftw-title{flex:1;min-width:0;font-size:13px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dcu-ftw-close{appearance:none;display:grid;place-items:center;width:26px;height:26px;flex:none;padding:0;border:0;border-radius:7px;background:transparent;color:var(--dcu-sidebar-secondary,#676b6c);cursor:pointer}
.dcu-ftw-close:hover{background:color-mix(in srgb,var(--dcu-sidebar-primary,#393d3e) 8%,transparent);color:var(--dcu-sidebar-primary,#393d3e)}
.dcu-ftw-close:focus-visible{outline:2px solid #0f6fe0;outline-offset:1px}
.dcu-ftw-body{flex:1;min-height:0;overflow:auto;padding:12px 16px}
`

/** 浮层默认尺寸。 */
const SIZE: Size = { width: 720, height: 480 }

/**
 * 从工作台拖出的选项卡浮层。
 *
 * 用 createPortal 挂到 body：工作台与侧栏祖先都有 overflow:hidden，放里面会被裁剪。
 * 拖动沿用仓库既有的 pointer capture + 边界钳制约定。
 */
export function FloatingTabWindow({ t, title, onClose, children }: {
  t: TranslateNS<typeof NS>
  title: string
  onClose: () => void
  children: ReactNode
}) {
  const [position, setPosition] = useState<Point | undefined>(undefined)
  const [size, setSize] = useState<Size>(SIZE)
  const [dragging, setDragging] = useState(false)
  const offset = useRef<Point>({ x: 0, y: 0 })

  useLayoutEffect(() => {
    const viewport = { width: window.innerWidth, height: window.innerHeight }
    const next = {
      width: Math.min(SIZE.width, Math.max(360, viewport.width - 48)),
      height: Math.min(SIZE.height, Math.max(280, viewport.height - 48)),
    }
    setSize(next)
    setPosition(defaultPosition(next, viewport))
  }, [])

  // 视口变化时把浮层拉回可见范围。
  useEffect(() => {
    const onResize = (): void => {
      setPosition(current => (current === undefined ? current : fitToViewport(current, size, { width: window.innerWidth, height: window.innerHeight })))
    }
    window.addEventListener('resize', onResize)
    return () => { window.removeEventListener('resize', onResize) }
  }, [size])

  // Esc 关闭：只在焦点位于浮层内时响应，避免和搜索框抢 Esc。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      const active = document.activeElement
      if (active instanceof Node && document.getElementById('dcu-ftw-root')?.contains(active) === true) {
        event.preventDefault()
        onClose()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => { document.removeEventListener('keydown', onKeyDown) }
  }, [onClose])

  const onPointerDown = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !event.isPrimary || position === undefined) return
    const target = event.target as Element
    if (target.closest('button,input,select,textarea,a[href]') !== null) return
    event.preventDefault()
    offset.current = { x: event.clientX - position.x, y: event.clientY - position.y }
    setDragging(true)
    event.currentTarget.setPointerCapture?.(event.pointerId)
  }, [position])

  useEffect(() => {
    if (!dragging) return
    const onMove = (event: PointerEvent): void => {
      setPosition(clampPosition(
        { x: event.clientX - offset.current.x, y: event.clientY - offset.current.y },
        size,
        { width: window.innerWidth, height: window.innerHeight },
      ))
    }
    const onUp = (): void => { setDragging(false) }
    // 捕获阶段监听，先于其它拖拽区处理。
    window.addEventListener('pointermove', onMove, true)
    window.addEventListener('pointerup', onUp, true)
    window.addEventListener('pointercancel', onUp, true)
    return () => {
      window.removeEventListener('pointermove', onMove, true)
      window.removeEventListener('pointerup', onUp, true)
      window.removeEventListener('pointercancel', onUp, true)
    }
  }, [dragging, size])

  const onKeyDown = useCallback((event: React.KeyboardEvent<HTMLDivElement>) => {
    const deltas: Record<string, Point> = {
      ArrowLeft: { x: -1, y: 0 }, ArrowRight: { x: 1, y: 0 },
      ArrowUp: { x: 0, y: -1 }, ArrowDown: { x: 0, y: 1 },
    }
    const delta = deltas[event.key]
    if (delta === undefined || position === undefined) return
    event.preventDefault()
    const step = keyboardStep(event.shiftKey)
    setPosition(clampPosition(
      { x: position.x + delta.x * step, y: position.y + delta.y * step },
      size,
      { width: window.innerWidth, height: window.innerHeight },
    ))
  }, [position, size])

  if (position === undefined) return null
  return createPortal(
    <div
      id="dcu-ftw-root"
      className="dcu-ftw"
      data-dcu-floating-tab=""
      data-dragging={dragging}
      role="dialog"
      aria-label={title}
      aria-modal={false}
      style={{ left: `${position.x}px`, top: `${position.y}px`, width: `${size.width}px`, height: `${size.height}px` }}
    >
      <style>{STYLE}</style>
      <div className="dcu-ftw-bar" tabIndex={0} onPointerDown={onPointerDown} onKeyDown={onKeyDown}
        aria-roledescription={t('workspace.dragHandle')}>
        <span className="dcu-ftw-title">{title}</span>
        <button type="button" className="dcu-ftw-close" aria-label={t('workspace.closeFloating')} onClick={onClose}>
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
        </button>
      </div>
      <div className="dcu-ftw-body">{children}</div>
    </div>,
    document.body,
  )
}
