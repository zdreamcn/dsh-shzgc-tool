import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { createPortal } from 'react-dom'
import { NS } from './locales.ts'
import { clampPosition, defaultPosition, fitSize, fitToViewport, keyboardStep, readViewport, resizeByEdge, type Point, type ResizeEdge, type Size } from './timetable-geometry.ts'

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
/* 「缩回工作台」与「关闭」视觉一致，但语义不同：前者恢复选项卡，后者销毁内容。 */
.dcu-ftw-min{appearance:none;display:grid;place-items:center;width:26px;height:26px;flex:none;padding:0;border:0;border-radius:7px;background:transparent;color:var(--dcu-sidebar-secondary,#676b6c);cursor:pointer}
.dcu-ftw-min:hover{background:color-mix(in srgb,var(--dcu-sidebar-primary,#393d3e) 8%,transparent);color:var(--dcu-sidebar-primary,#393d3e)}
.dcu-ftw-min:focus-visible{outline:2px solid #0f6fe0;outline-offset:1px}
/*
 * 内容区。
 *
 * 横向溢出有两类来源，分别处理：
 * 1) 我们自己的容器叠加留白 —— 用下面的 .dcu-settings-inner 覆盖解决（主因）；
 * 2) 插件页面内部的固定宽度元素 —— 无法预知，交给 overflow-x:auto 兜底，
 *    让它在必要时可横向滚动，而不是把内容直接裁掉（裁掉会看不到按钮）。
 * 纵向长列表照常滚动。
 */
.dcu-ftw-body{flex:1;min-width:0;min-height:0;overflow-y:auto;overflow-x:auto;box-sizing:border-box;padding:12px 16px;overscroll-behavior:contain}
/*
 * 内容自适应：让插件页面按容器宽度重新排布，而不是按自己的固定宽度溢出。
 * - 直接子元素铺满、允许收缩；
 * - 网格列与弹性行遇到空间不足时收窄/换行，不撑破容器。
 */
.dcu-ftw-body>*{max-width:100%;box-sizing:border-box}
.dcu-ftw-body :is(table,pre){max-width:100%}
.dcu-ftw-body :is(img,video,canvas,svg){max-width:100%}
/*
 * 浮层里已经有一层 12/16px 内边距，设置分区自带的 .dcu-settings-inner 还有 48px。
 * 两层叠加（左右共 128px）会把可用宽度吃掉一大截，页面被迫压窄后溢出。
 * 这里把它收成与浮层协调的留白，并放开 864px 的最大宽度限制 —— 在浮层里没有意义。
 */
.dcu-ftw-body .dcu-settings-inner{padding:8px 4px;width:100%;max-width:none;margin:0;box-sizing:border-box}
.dcu-ftw-body :is(ul,ol){max-width:100%}
/* 四角/四边可拖动改变大小，光标提示可调整方向。 */
.dcu-ftw-grip{position:absolute;z-index:2;touch-action:none}
.dcu-ftw-grip[data-edge=n]{top:0;left:10px;right:10px;height:6px;cursor:ns-resize}
.dcu-ftw-grip[data-edge=s]{bottom:0;left:10px;right:10px;height:6px;cursor:ns-resize}
.dcu-ftw-grip[data-edge=w]{left:0;top:10px;bottom:10px;width:6px;cursor:ew-resize}
.dcu-ftw-grip[data-edge=e]{right:0;top:10px;bottom:10px;width:6px;cursor:ew-resize}
.dcu-ftw-grip[data-edge=nw]{top:0;left:0;width:14px;height:14px;cursor:nwse-resize}
.dcu-ftw-grip[data-edge=ne]{top:0;right:0;width:14px;height:14px;cursor:nesw-resize}
.dcu-ftw-grip[data-edge=sw]{bottom:0;left:0;width:14px;height:14px;cursor:nesw-resize}
.dcu-ftw-grip[data-edge=se]{bottom:0;right:0;width:14px;height:14px;cursor:nwse-resize}
/* 右下角画一个视觉提示，告诉用户这里能拉。 */
.dcu-ftw-grip[data-edge=se]::after{content:"";position:absolute;right:3px;bottom:3px;width:8px;height:8px;border-right:2px solid color-mix(in srgb,var(--dcu-sidebar-secondary,#676b6c) 45%,transparent);border-bottom:2px solid color-mix(in srgb,var(--dcu-sidebar-secondary,#676b6c) 45%,transparent);border-radius:0 0 2px 0}
`

/** 浮层默认尺寸：足够容纳两列卡片布局，同时不撑满屏幕。 */
const SIZE: Size = { width: 900, height: 620 }

/** 缩小时的下限：低于这个值内容会难以使用。 */
const MIN_SIZE: Size = { width: 320, height: 240 }

/** 八向调整大小的热区顺序。 */
const RESIZE_EDGES: readonly ResizeEdge[] = ['n', 's', 'e', 'w', 'nw', 'ne', 'sw', 'se']

/**
 * 从工作台拖出的选项卡浮层。
 *
 * 用 createPortal 挂到 body：工作台与侧栏祖先都有 overflow:hidden，放里面会被裁剪。
 * 拖动沿用仓库既有的 pointer capture + 边界钳制约定。
 */
export function FloatingTabWindow({ t, title, onClose, onMinimize, children }: {
  t: TranslateNS<typeof NS>
  title: string
  /** 关闭：浮层内容销毁，不再回到工作台。 */
  onClose: () => void
  /** 缩回工作台：内容恢复成一个选项卡。 */
  onMinimize: () => void
  children: ReactNode
}) {
  const [position, setPosition] = useState<Point | undefined>(undefined)
  const [size, setSize] = useState<Size>(SIZE)
  const [dragging, setDragging] = useState(false)
  const [resizing, setResizing] = useState<ResizeEdge | null>(null)
  const offset = useRef<Point>({ x: 0, y: 0 })
  /** 调整大小开始时的位置与尺寸，用于按位移增量计算，避免累积误差。 */
  const originRef = useRef<{ position: Point; size: Size } | undefined>(undefined)

  useLayoutEffect(() => {
    const next = fitSize(SIZE, readViewport())
    setSize(next)
    setPosition(defaultPosition(next, readViewport()))
  }, [])

  // 视口变化时同时重算尺寸并拉回可见范围：只挪位置不缩尺寸，小窗口下仍会溢出。
  useEffect(() => {
    const onResize = (): void => {
      const viewport = readViewport()
      const next = fitSize(size, viewport)
      setSize(current => (current.width === next.width && current.height === next.height ? current : next))
      setPosition(current => (current === undefined ? current : fitToViewport(current, next, viewport)))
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

  /** 开始从某条边/角调整大小。 */
  const startResize = useCallback((edge: ResizeEdge, event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || position === undefined) return
    event.preventDefault()
    event.stopPropagation()
    originRef.current = { position, size }
    setResizing(edge)
    const startX = event.clientX
    const startY = event.clientY
    const onMove = (moveEvent: PointerEvent): void => {
      const origin = originRef.current
      if (origin === undefined) return
      const next = resizeByEdge(
        origin,
        edge,
        { x: moveEvent.clientX - startX, y: moveEvent.clientY - startY },
        readViewport(),
        MIN_SIZE,
      )
      setPosition(next.position)
      setSize(next.size)
    }
    const onUp = (): void => {
      originRef.current = undefined
      setResizing(null)
      window.removeEventListener('pointermove', onMove, true)
      window.removeEventListener('pointerup', onUp, true)
      window.removeEventListener('pointercancel', onUp, true)
    }
    window.addEventListener('pointermove', onMove, true)
    window.addEventListener('pointerup', onUp, true)
    window.addEventListener('pointercancel', onUp, true)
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
      data-resizing={resizing ?? undefined}
      style={{ left: `${position.x}px`, top: `${position.y}px`, width: `${size.width}px`, height: `${size.height}px` }}
    >
      <style>{STYLE}</style>
      {/* 八向调整大小的热区：贴在边框内侧，不影响内容点击。 */}
      {RESIZE_EDGES.map(edge => <div key={edge} className="dcu-ftw-grip" data-edge={edge}
        title={t('workspace.resizeHint')}
        onPointerDown={event => { startResize(edge, event) }} />)}
      <div className="dcu-ftw-bar" tabIndex={0} onPointerDown={onPointerDown} onKeyDown={onKeyDown}
        aria-roledescription={t('workspace.dragHandle')}>
        <span className="dcu-ftw-title">{title}</span>
        <button type="button" className="dcu-ftw-min" aria-label={t('workspace.minimizeFloating')}
          title={t('workspace.minimizeFloating')} onClick={onMinimize}>
          {/* 一条横线：通用的「最小化」符号 */}
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M4 8h8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
        </button>
        <button type="button" className="dcu-ftw-close" aria-label={t('workspace.closeFloating')} onClick={onClose}>
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
        </button>
      </div>
      <div className="dcu-ftw-body">{children}</div>
    </div>,
    document.body,
  )
}
