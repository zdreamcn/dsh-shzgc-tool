/**
 * 科研绘图 —— SVG 编辑器。
 *
 * ## 功能
 *
 *   · 点元素选中（蓝色虚线高亮框）
 *   · 拖拽改位置（按住 Alt 锁定单方向）
 *   · 双击 `<text>` 改文字
 *   · 面板里改任意属性值（颜色、坐标、字号…）
 *   · 撤销 / 重做（Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y）
 *   · Esc 取消选中
 *
 * ## 架构：React 管外壳，DOM 管 SVG 内部
 *
 * SVG 是 `dangerouslySetInnerHTML` 塞进去的字符串，React 完全不知道
 * 里面有什么 —— 没法用 `onClick`。所以：
 *
 *   ① 事件用 `addEventListener` 直接挂到每个子元素
 *   ② 拖拽过程中**直接改 DOM 属性**（每帧 setState 会卡）
 *   ③ 松手时一次性同步到 React，并记一步撤销
 *
 * 用虚拟 DOM 去管几百个 SVG 元素会慢到不可用，编辑器类工具都得这么分。
 *
 * ## 高亮框为什么画在 SVG 内部
 *
 * 用 `getBBox()` 拿到元素在 SVG 坐标系里的外接矩形，然后**在同一个
 * SVG 里插一个 `<rect>`** 覆盖上去。不叠 HTML div —— SVG 有 viewBox
 * 缩放，HTML 叠加要自己算比例，容易错位；画在内部自然跟着缩放。
 *
 * ## 撤销为什么存整张源码
 *
 * 见 `svg-ops.ts` 里 `HistoryStack` 的说明 —— 快照比操作记录简单得多，
 * 一张图 15 KB，存 50 步不到 1 MB。
 */

import {
  Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState,
} from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { NS } from './locales.ts'
import { CODEX_UI_API_ENDPOINTS } from '../business-api.ts'
import {
  getPosition, HistoryStack, screenDeltaToUser, serializeSvg, setPosition,
} from './svg-ops.ts'

/** 能选中 / 拖动的元素类型。 */
const SELECTABLE = new Set([
  'text', 'circle', 'rect', 'ellipse', 'line', 'path', 'polygon', 'polyline', 'g',
])

/** 面板里属性的展示顺序（其余属性排在后面）。 */
const ATTR_ORDER = [
  'x', 'y', 'width', 'height',
  'cx', 'cy', 'r', 'rx', 'ry',
  'x1', 'y1', 'x2', 'y2',
  'fill', 'stroke', 'stroke-width', 'opacity', 'fill-opacity',
  'font-size', 'font-family', 'font-weight', 'text-anchor',
  'transform', 'points', 'd',
]

type AttributeRow = { name: string, value: string }

type ElementInfo = {
  tag: string
  content: string
  attrs: AttributeRow[]
  box: { x: number, y: number, width: number, height: number } | null
}

export type DrawingEditorViewProps = {
  t: TranslateNS<typeof NS>
  id: string
  onBack?: () => void
}

export function DrawingEditorView({ t, id, onBack }: DrawingEditorViewProps) {
  const [svg, setSvg] = useState('')
  const [phase, setPhase] = useState<'loading' | 'ready' | 'error'>('loading')
  const [error, setError] = useState('')
  const [info, setInfo] = useState<ElementInfo | null>(null)
  const [elementCount, setElementCount] = useState(0)
  /** 拖拽中：给 body 加类，改光标。 */
  const [dragging, setDragging] = useState(false)
  const [historyState, setHistoryState] = useState({ canUndo: false, canRedo: false })

  const canvas = useRef<HTMLDivElement | null>(null)
  const selected = useRef<Element | null>(null)
  const highlight = useRef<SVGRectElement | null>(null)
  const history = useRef(new HistoryStack(50))
  /** 当前 SVG 根节点（序列化用）。 */
  const svgRoot = useRef<SVGSVGElement | null>(null)

  /* ---------------- 加载 ---------------- */

  useEffect(() => {
    let cancelled = false
    setPhase('loading')
    setSvg('')
    setInfo(null)
    setElementCount(0)
    history.current.clear()
    setHistoryState({ canUndo: false, canRedo: false })

    void (async () => {
      try {
        const response = await fetch(
          `${CODEX_UI_API_ENDPOINTS.preferences}/drawings/item?id=${encodeURIComponent(id)}`,
        )
        const data = JSON.parse(await response.text()) as {
          ok?: boolean
          error?: string
          svg?: string
        }
        if (cancelled) return

        if (data.ok !== true || typeof data.svg !== 'string' || data.svg === '') {
          setError(data.error ?? t('editor.loadFailed'))
          setPhase('error')
          return
        }
        setSvg(data.svg)
        setPhase('ready')
      } catch (cause) {
        if (cancelled) return
        setError(cause instanceof Error ? cause.message : t('editor.loadFailed'))
        setPhase('error')
      }
    })()

    return () => { cancelled = true }
  }, [id, t])

  /* ---------------- 读元素信息 ---------------- */

  const describe = useCallback((element: Element): ElementInfo => {
    const tag = element.tagName.toLowerCase()

    const attrs: AttributeRow[] = []
    for (const name of ATTR_ORDER) {
      const value = element.getAttribute(name)
      if (value !== null && value.trim() !== '') attrs.push({ name, value })
    }
    /* 剩下的属性补在后面（自定义属性、data-*、id…） */
    for (const attr of [...element.attributes]) {
      if (ATTR_ORDER.includes(attr.name)) continue
      if (attr.value.includes('dcu-de')) continue
      attrs.push({ name: attr.name, value: attr.value })
    }

    let box: ElementInfo['box'] = null
    const graphics = element as SVGGraphicsElement
    if (typeof graphics.getBBox === 'function') {
      try {
        const raw = graphics.getBBox()
        box = {
          x: Math.round(raw.x * 10) / 10,
          y: Math.round(raw.y * 10) / 10,
          width: Math.round(raw.width * 10) / 10,
          height: Math.round(raw.height * 10) / 10,
        }
      } catch {
        box = null
      }
    }

    return {
      tag,
      content: tag === 'text' ? (element.textContent ?? '').trim() : '',
      attrs,
      box,
    }
  }, [])

  /* ---------------- 高亮框 ---------------- */

  const clearHighlight = useCallback((): void => {
    highlight.current?.remove()
    highlight.current = null
    selected.current?.classList.remove('dcu-de-selected')
    selected.current = null
  }, [])

  const drawHighlight = useCallback((element: Element): void => {
    const root = svgRoot.current
    if (root === null) return

    highlight.current?.remove()
    highlight.current = null
    const previous = selected.current
    if (previous !== null && previous !== element) {
      previous.classList.remove('dcu-de-selected')
    }

    selected.current = element
    element.classList.add('dcu-de-selected')

    const graphics = element as SVGGraphicsElement
    if (typeof graphics.getBBox !== 'function') return

    let box: DOMRect
    try {
      box = graphics.getBBox()
    } catch {
      /* 不可见元素 getBBox 会抛错 */
      return
    }
    if (box.width === 0 && box.height === 0) return

    const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect')
    const pad = Math.max(box.width, box.height) * 0.02 + 2
    rect.setAttribute('class', 'dcu-de-highlight')
    rect.setAttribute('x', String(box.x - pad))
    rect.setAttribute('y', String(box.y - pad))
    rect.setAttribute('width', String(box.width + pad * 2))
    rect.setAttribute('height', String(box.height + pad * 2))
    rect.setAttribute('fill', 'none')
    rect.setAttribute('stroke', '#286aff')
    rect.setAttribute('stroke-width', '1.5')
    rect.setAttribute('stroke-dasharray', '6 4')
    rect.setAttribute('vector-effect', 'non-scaling-stroke')
    rect.setAttribute('pointer-events', 'none')
    root.append(rect)
    highlight.current = rect
  }, [])

  /** 拖拽 / 改属性后刷新高亮框和面板。 */
  const refresh = useCallback((): void => {
    const element = selected.current
    if (element === null) return
    drawHighlight(element)
    setInfo(describe(element))
  }, [drawHighlight, describe])

  /* ---------------- 撤销点 ---------------- */

  const commitHistory = useCallback((): void => {
    const root = svgRoot.current
    if (root === null) return
    history.current.commit(serializeSvg(root))
    setHistoryState({ canUndo: history.current.canUndo, canRedo: history.current.canRedo })
  }, [])

  /* ---------------- 挂事件 ---------------- */

  useLayoutEffect(() => {
    const host = canvas.current
    if (host === null || phase !== 'ready') return

    const root = host.querySelector('svg')
    if (root === null) return
    svgRoot.current = root

    /* 自适应容器：去掉写死的宽高，保留 viewBox */
    root.removeAttribute('width')
    root.removeAttribute('height')
    root.setAttribute('preserveAspectRatio', 'xMidYMid meet')

    const elements = [...root.querySelectorAll('*')]
      .filter(node => SELECTABLE.has(node.tagName.toLowerCase()))
    setElementCount(elements.length)

    let moved = false

    /* ---------- 选中 ---------- */

    const selectAt = (target: Element): void => {
      const tag = target.tagName.toLowerCase()
      const element = tag === 'tspan' ? (target.closest('text') ?? target) : target
      if (!SELECTABLE.has(element.tagName.toLowerCase())) return
      drawHighlight(element)
      setInfo(describe(element))
    }

    const onClick = (event: Event): void => {
      const target = event.target as Element | null
      if (target === null) return
      /* 拖拽结束后浏览器还会补发一次 click —— 别让它重置面板 */
      if (moved) return
      selectAt(target)
      event.stopPropagation()
    }

    /* ---------- 拖拽 ---------- */

    let startX = 0
    let startY = 0
    let startPos: ReturnType<typeof getPosition> | null = null
    let dragElement: Element | null = null
    let active = false

    const onMouseDown = (raw: Event): void => {
      const event = raw as MouseEvent
      if (event.button !== 0) return

      const target = event.target as Element | null
      if (target === null) return
      const tag = target.tagName.toLowerCase()
      const element = tag === 'tspan' ? (target.closest('text') ?? target) : target
      if (!SELECTABLE.has(element.tagName.toLowerCase())) return

      event.preventDefault()
      event.stopPropagation()

      selectAt(element)

      active = true
      moved = false
      dragElement = element
      startX = event.clientX
      startY = event.clientY
      startPos = getPosition(element)
      setDragging(true)
    }

    const onMouseMove = (raw: Event): void => {
      const event = raw as MouseEvent
      if (!active || dragElement === null || startPos === null) return

      const dxScreen = event.clientX - startX
      const dyScreen = event.clientY - startY

      /* 移动不超过 3 像素不算拖，避免手抖把元素挪走 */
      if (!moved && Math.abs(dxScreen) < 3 && Math.abs(dyScreen) < 3) return

      /* 第一次真正移动时才记撤销点（之前只是点了一下） */
      if (!moved) {
        moved = true
        commitHistory()
      }

      let dx = dxScreen
      let dy = dyScreen

      /* 按住 Alt 锁定单方向 */
      if (event.altKey) {
        if (Math.abs(dx) > Math.abs(dy)) dy = 0
        else dx = 0
      }

      /* 屏幕像素 → SVG 用户坐标 */
      const mapped = screenDeltaToUser(root, dx, dy)

      setPosition(dragElement, {
        x: startPos.x + mapped.dx,
        y: startPos.y + mapped.dy,
        x2: startPos.x2 === undefined ? undefined : startPos.x2 + mapped.dx,
        y2: startPos.y2 === undefined ? undefined : startPos.y2 + mapped.dy,
      })

      /* 拖拽中只移高亮框，不 setState（每帧 setState 会卡） */
      const rect = highlight.current
      if (rect !== null) {
        try {
          const box = (dragElement as SVGGraphicsElement).getBBox()
          const pad = Math.max(box.width, box.height) * 0.02 + 2
          rect.setAttribute('x', String(box.x - pad))
          rect.setAttribute('y', String(box.y - pad))
          rect.setAttribute('width', String(box.width + pad * 2))
          rect.setAttribute('height', String(box.height + pad * 2))
        } catch {
          /* 不管 */
        }
      }
    }

    const onMouseUp = (): void => {
      if (!active) return
      active = false
      setDragging(false)

      if (moved && dragElement !== null) {
        /* 松手时把最终位置同步到面板 */
        setInfo(describe(dragElement))
        setHistoryState({ canUndo: history.current.canUndo, canRedo: history.current.canRedo })
      }
      dragElement = null
      startPos = null
      /* click 在这之后才到，留一个 tick 再清标记 */
      window.setTimeout(() => { moved = false }, 0)
    }

    /* ---------- 双击改文字 ---------- */

    const onDblClick = (event: Event): void => {
      const target = event.target as Element | null
      if (target === null) return
      const tag = target.tagName.toLowerCase()
      const element = tag === 'tspan' ? (target.closest('text') ?? target) : target
      if (element.tagName.toLowerCase() !== 'text') return

      event.preventDefault()
      event.stopPropagation()

      const textElement = element as SVGTextElement
      const next = window.prompt(t('editor.editText'), textElement.textContent ?? '')
      if (next === null) return

      commitHistory()
      textElement.textContent = next
      refresh()
    }

    /* ---------- 点空白取消选中 ---------- */

    const onCanvasClick = (): void => {
      clearHighlight()
      setInfo(null)
    }

    for (const element of elements) {
      element.addEventListener('mousedown', onMouseDown)
      element.addEventListener('click', onClick)
      element.addEventListener('dblclick', onDblClick)
    }
    host.addEventListener('click', onCanvasClick)
    /* mousemove/up 挂 window —— 鼠标移出画布也能继续拖 */
    window.addEventListener('mousemove', onMouseMove)
    window.addEventListener('mouseup', onMouseUp)

    return () => {
      for (const element of elements) {
        element.removeEventListener('mousedown', onMouseDown)
        element.removeEventListener('click', onClick)
        element.removeEventListener('dblclick', onDblClick)
      }
      host.removeEventListener('click', onCanvasClick)
      window.removeEventListener('mousemove', onMouseMove)
      window.removeEventListener('mouseup', onMouseUp)
      highlight.current?.remove()
      highlight.current = null
      selected.current?.classList.remove('dcu-de-selected')
      selected.current = null
      svgRoot.current = null
    }
  }, [phase, svg, t, drawHighlight, describe, clearHighlight, commitHistory, refresh])

  /* ---------------- 改属性 ---------------- */

  const applyAttribute = useCallback((name: string, value: string): void => {
    const element = selected.current
    if (element === null) return

    commitHistory()
    const trimmed = value.trim()
    if (trimmed === '') element.removeAttribute(name)
    else element.setAttribute(name, trimmed)

    refresh()
    setHistoryState({ canUndo: history.current.canUndo, canRedo: history.current.canRedo })
  }, [commitHistory, refresh])

  /* ---------------- 改文字（面板按钮） ---------------- */

  const editText = useCallback((): void => {
    const element = selected.current
    if (element === null || element.tagName.toLowerCase() !== 'text') return

    const next = window.prompt(t('editor.editText'), element.textContent ?? '')
    if (next === null) return

    commitHistory()
    element.textContent = next
    refresh()
  }, [t, commitHistory, refresh])

  /* ---------------- 撤销 / 重做 ---------------- */

  const applySource = useCallback((source: string): void => {
    setSvg(source)
    setInfo(null)
    setHistoryState({ canUndo: history.current.canUndo, canRedo: history.current.canRedo })
  }, [])

  const undo = useCallback((): void => {
    const root = svgRoot.current
    if (root === null) return
    const previous = history.current.undo(serializeSvg(root))
    if (previous === undefined) return
    applySource(previous)
  }, [applySource])

  const redo = useCallback((): void => {
    const root = svgRoot.current
    if (root === null) return
    const next = history.current.redo(serializeSvg(root))
    if (next === undefined) return
    applySource(next)
  }, [applySource])

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      /* 输入框里打字时不拦 */
      const target = event.target as HTMLElement | null
      if (target !== null && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return

      if (event.key === 'Escape') {
        clearHighlight()
        setInfo(null)
        return
      }
      const withModifier = event.ctrlKey || event.metaKey
      if (withModifier && event.key.toLowerCase() === 'z') {
        event.preventDefault()
        if (event.shiftKey) redo()
        else undo()
        return
      }
      if (withModifier && event.key.toLowerCase() === 'y') {
        event.preventDefault()
        redo()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('keydown', onKey) }
  }, [undo, redo, clearHighlight])

  /* ---------------- 渲染 ---------------- */

  const reload = useCallback((): void => {
    setPhase('loading')
    setSvg('')
  }, [])

  if (phase === 'loading') {
    return <div className="dcu-de-center">
      <p className="dcu-de-hint">{t('editor.loading')}</p>
    </div>
  }

  if (phase === 'error') {
    return <div className="dcu-de-center">
      <div className="dcu-de-error" role="alert">{error}</div>
      <div className="dcu-de-row">
        <button type="button" className="dcu-de-btn" onClick={reload}>{t('editor.retry')}</button>
        {onBack !== undefined && <button type="button" className="dcu-de-btn" onClick={onBack}>
          {t('editor.back')}
        </button>}
      </div>
    </div>
  }

  return <div className="dcu-de" data-dcu-drawing-editor="">
    <style>{STYLE}</style>

    <header className="dcu-de-header">
      <button type="button" className="dcu-de-back" data-dcu-de-back="" onClick={onBack}>
        ← {t('editor.back')}
      </button>
      <div className="dcu-de-title">
        <span className="dcu-de-id">#{id}</span>
        <span className="dcu-de-meta">
          {t('editor.elements').replace('{n}', String(elementCount))}
        </span>
      </div>
      <div className="dcu-de-actions">
        <button type="button" className="dcu-de-btn" data-dcu-de-undo=""
          disabled={!historyState.canUndo}
          title={t('editor.undoHint')}
          onClick={undo}>
          ↶ {t('editor.undo')}
        </button>
        <button type="button" className="dcu-de-btn" data-dcu-de-redo=""
          disabled={!historyState.canRedo}
          title={t('editor.redoHint')}
          onClick={redo}>
          ↷ {t('editor.redo')}
        </button>
      </div>
    </header>

    <div className={dragging ? 'dcu-de-body dcu-de-dragging' : 'dcu-de-body'}>
      <aside className="dcu-de-panel">
        {info === null
          ? <div className="dcu-de-empty">
            <p className="dcu-de-hint">{t('editor.pickHint')}</p>
          </div>
          : <>
            <div className="dcu-de-sect">
              <h3>{t('editor.element')}</h3>
              <div className="dcu-de-tag">&lt;{info.tag}&gt;</div>
              {info.content !== '' && <div className="dcu-de-content">
                <span>{info.content}</span>
                <button type="button" className="dcu-de-edit-text" onClick={editText}>
                  {t('editor.editTextBtn')}
                </button>
              </div>}
              {info.box !== null && <div className="dcu-de-box">
                {t('editor.bbox')
                  .replace('{x}', String(info.box.x))
                  .replace('{y}', String(info.box.y))
                  .replace('{w}', String(info.box.width))
                  .replace('{h}', String(info.box.height))}
              </div>}
            </div>

            <div className="dcu-de-sect">
              <h3>{t('editor.attributes')}</h3>
              {info.attrs.length === 0
                ? <p className="dcu-de-hint">{t('editor.noAttributes')}</p>
                : <div className="dcu-de-attrs">
                  {info.attrs.map(attr => <Fragment key={`${attr.name}:${attr.value}`}>
                    <label htmlFor={`dcu-de-attr-${attr.name}`}>{attr.name}</label>
                    <input
                      id={`dcu-de-attr-${attr.name}`}
                      type="text"
                      defaultValue={attr.value}
                      data-dcu-de-attr={attr.name}
                      onBlur={(event) => {
                        if (event.target.value !== attr.value) {
                          applyAttribute(attr.name, event.target.value)
                        }
                      }}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') event.currentTarget.blur()
                      }}
                    />
                  </Fragment>)}
                </div>}
            </div>
          </>}
      </aside>

      <div className="dcu-de-canvas" ref={canvas}>
        <div className="dcu-de-svg-host" dangerouslySetInnerHTML={{ __html: svg }} />
      </div>
    </div>
  </div>
}

const STYLE = `
.dcu-de{display:flex;flex-direction:column;height:100%;min-height:0;background:transparent}
.dcu-de-center{display:flex;flex-direction:column;align-items:center;gap:14px;padding:48px 20px}
.dcu-de-row{display:flex;gap:10px}

.dcu-de-header{display:flex;align-items:center;gap:14px;padding:10px 16px;border-bottom:1px solid rgba(0,0,0,.08);flex:none}
.dcu-de-back{padding:5px 10px;border:1px solid rgba(0,0,0,.14);border-radius:6px;background:transparent;color:inherit;font-size:12.5px;cursor:pointer}
.dcu-de-back:hover{background:rgba(0,0,0,.04)}
.dcu-de-title{display:flex;align-items:center;gap:10px;font-size:13px}
.dcu-de-id{font-weight:600;font-variant-numeric:tabular-nums}
.dcu-de-meta{font-size:12px;color:var(--dcu-ttv-slot-text,#6b7280);font-variant-numeric:tabular-nums}
.dcu-de-actions{margin-left:auto;display:flex;gap:8px}

.dcu-de-body{display:flex;flex:1;min-height:0}
.dcu-de-dragging .dcu-de-canvas{cursor:grabbing}

.dcu-de-panel{width:280px;flex:none;border-right:1px solid rgba(0,0,0,.08);overflow-y:auto;padding:14px}
.dcu-de-sect{margin-bottom:18px}
.dcu-de-sect h3{margin:0 0 8px;font-size:12px;font-weight:600;color:var(--dcu-ttv-slot-text,#6b7280);letter-spacing:.03em}
.dcu-de-tag{display:inline-block;padding:2px 8px;border-radius:4px;background:rgba(40,106,255,.1);color:#286aff;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px}
.dcu-de-content{margin-top:8px;padding:7px 9px;border-radius:5px;background:rgba(0,0,0,.03);font-size:12.5px;line-height:1.6;word-break:break-all;display:flex;flex-direction:column;gap:6px}
.dcu-de-edit-text{align-self:flex-start;padding:2px 8px;border:1px solid rgba(0,0,0,.14);border-radius:4px;background:transparent;color:inherit;font-size:11.5px;cursor:pointer}
.dcu-de-edit-text:hover{background:rgba(0,0,0,.05)}
.dcu-de-box{margin-top:8px;font-size:11.5px;color:var(--dcu-ttv-slot-text,#6b7280);font-variant-numeric:tabular-nums}

.dcu-de-attrs{display:grid;grid-template-columns:auto 1fr;gap:5px 8px;align-items:center;font-size:12px}
.dcu-de-attrs label{color:var(--dcu-ttv-slot-text,#6b7280);font-family:ui-monospace,SFMono-Regular,Consolas,monospace;white-space:nowrap}
.dcu-de-attrs input{width:100%;min-width:0;padding:3px 6px;border:1px solid rgba(0,0,0,.14);border-radius:4px;background:transparent;color:inherit;font-size:12px;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;outline:none}
.dcu-de-attrs input:focus{border-color:#286aff}
.dcu-de-empty{padding:20px 0;text-align:center}

.dcu-de-canvas{flex:1;min-width:0;overflow:auto;padding:20px;display:flex;align-items:flex-start;justify-content:center;background:rgba(0,0,0,.02)}
.dcu-de-svg-host{width:100%;max-width:100%;display:flex;align-items:flex-start;justify-content:center}
.dcu-de-svg-host>svg{max-width:100%;height:auto;background:#fff;box-shadow:0 2px 12px rgba(0,0,0,.08);border-radius:4px;touch-action:none}
/* 选中元素：淡色投影提示，真正的高亮框是那个虚线 rect */
.dcu-de-svg-host .dcu-de-selected{filter:drop-shadow(0 0 2px rgba(40,106,255,.7))}
/* 可拖动元素给个移动光标 */
.dcu-de-svg-host svg text,.dcu-de-svg-host svg rect,.dcu-de-svg-host svg circle,
.dcu-de-svg-host svg ellipse,.dcu-de-svg-host svg path,.dcu-de-svg-host svg polygon,
.dcu-de-svg-host svg polyline,.dcu-de-svg-host svg line,.dcu-de-svg-host svg g{cursor:move}

.dcu-de-hint{margin:0;font-size:12.5px;line-height:1.7;color:var(--dcu-ttv-slot-text,#6b7280)}
.dcu-de-error{font-size:13px;color:#c00000;background:rgba(192,0,0,.06);border-left:3px solid #c00000;padding:9px 11px;border-radius:4px}
.dcu-de-btn{padding:5px 11px;border:1px solid rgba(0,0,0,.16);border-radius:6px;background:transparent;color:inherit;font-size:12.5px;cursor:pointer}
.dcu-de-btn:hover:not(:disabled){background:rgba(0,0,0,.04)}
.dcu-de-btn:disabled{opacity:.4;cursor:default}

body[data-ds-dark-theme] .dcu-de-header{border-bottom-color:rgba(255,255,255,.1)}
body[data-ds-dark-theme] .dcu-de-panel{border-right-color:rgba(255,255,255,.1)}
body[data-ds-dark-theme] .dcu-de-canvas{background:rgba(255,255,255,.03)}
body[data-ds-dark-theme] .dcu-de-svg-host>svg{background:#fff}
body[data-ds-dark-theme] .dcu-de-content{background:rgba(255,255,255,.06)}
body[data-ds-dark-theme] .dcu-de-attrs input{border-color:rgba(255,255,255,.16)}
body[data-ds-dark-theme] .dcu-de-btn{border-color:rgba(255,255,255,.16)}
body[data-ds-dark-theme] .dcu-de-btn:hover:not(:disabled){background:rgba(255,255,255,.08)}
`
