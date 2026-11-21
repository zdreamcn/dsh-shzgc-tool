/**
 * 科研绘图 —— SVG 编辑器（第 2 步：骨架）。
 *
 * ## 这一步做什么
 *
 *   · 打开某张图，把 SVG 渲染到画布
 *   · 点击元素 → 高亮 + 右上角属性面板显示它的关键属性
 *   · 返回按钮回到列表
 *   · 顶部显示图名、编号、元素总数
 *
 * ## 这一步不做
 *
 *   · 拖拽、改属性、配色、字体、导出 —— 第 3、4 步
 *
 * ## 为什么选中用 DOM 操作而不是 React state
 *
 * SVG 是 `dangerouslySetInnerHTML` 塞进去的字符串，React 完全不知道
 * 里面有什么元素 —— 没法用 `onClick`。所以：
 *
 *   ① 用 `addEventListener` 直接挂在 SVG 子元素上
 *   ② 选中状态用 CSS 类表达（`.dcu-de-selected`）
 *   ③ 把选中的属性**读出来**存进 React state，供右侧面板显示
 *
 * 这是「React 管外壳、DOM 管 SVG 内部」的分工。编辑器这类工具
 * 都必须这样 —— 用 React 虚拟 DOM 去管几百个 SVG 元素会慢到不可用。
 *
 * ## 高亮框怎么画
 *
 * 用 `getBBox()` 拿到元素在 SVG 坐标系里的外接矩形，
 * 然后**在同一个 SVG 里插一个 `<rect>`** 覆盖上去。
 *
 * 为什么不叠一个 HTML 的 div：SVG 的坐标系和屏幕像素不是一回事
 * （有 viewBox 缩放），用 HTML 叠加要自己算缩放比例，容易错位。
 * 在 SVG 内部画就自然跟着缩放走。
 */

import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { NS } from './locales.ts'
import { CODEX_UI_API_ENDPOINTS } from '../business-api.ts'

/** 编辑器里能选中的元素类型（和原编辑器一致）。 */
const SELECTABLE = new Set([
  'text', 'circle', 'rect', 'ellipse', 'line', 'path', 'polygon', 'polyline', 'g',
])

/** 选中元素后要读出来的属性。 */
type ElementInfo = {
  /** 标签名，小写（`text`、`rect`…）。 */
  tag: string
  /** 这个元素自己的文字（只有 `<text>` 有）。 */
  content: string
  /** 关键属性，按面板展示顺序。 */
  attrs: { name: string, value: string }[]
  /** `getBBox()` 的结果（SVG 坐标系）。 */
  box: { x: number, y: number, width: number, height: number } | null
}

export type DrawingEditorViewProps = {
  t: TranslateNS<typeof NS>
  /** 要编辑的图编号。 */
  id: string
  /** 返回列表。 */
  onBack?: () => void
}

export function DrawingEditorView({ t, id, onBack }: DrawingEditorViewProps) {
  const [svg, setSvg] = useState('')
  const [phase, setPhase] = useState<'loading' | 'ready' | 'error'>('loading')
  const [error, setError] = useState('')
  const [info, setInfo] = useState<ElementInfo | null>(null)
  /** 画布上有多少个可选中元素（显示在标题旁边）。 */
  const [elementCount, setElementCount] = useState(0)

  const canvas = useRef<HTMLDivElement | null>(null)
  /** 当前选中的 DOM 元素。用 ref 因为不需要触发重渲染。 */
  const selected = useRef<Element | null>(null)
  /** 高亮框（插在 SVG 里的 `<rect>`）。 */
  const highlight = useRef<SVGRectElement | null>(null)

  /* ---------------- 加载 ---------------- */

  useEffect(() => {
    let cancelled = false
    setPhase('loading')
    setSvg('')
    setInfo(null)
    setElementCount(0)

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

  /* ---------------- 给 SVG 元素挂事件 ---------------- */

  /**
   * **为什么用 `useLayoutEffect` 而不是 `useEffect`**
   *
   * `useLayoutEffect` 在浏览器绘制前执行，此时 SVG 已经在 DOM 里了。
   * 用 `useEffect` 的话，图片会先闪一下不带选中功能的状态。
   */
  useLayoutEffect(() => {
    const host = canvas.current
    if (host === null || phase !== 'ready') return

    const root = host.querySelector('svg')
    if (root === null) return

    /*
     * 让 SVG 自适应容器：
     *   · 去掉写死的宽高，由 CSS 控制
     *   · 保留 viewBox（那是坐标系的定义，不能动）
     */
    root.removeAttribute('width')
    root.removeAttribute('height')
    root.setAttribute('preserveAspectRatio', 'xMidYMid meet')

    /* 在高亮框之前先清掉可能残留的 */
    root.querySelectorAll('.dcu-de-highlight').forEach(node => { node.remove() })

    const elements = [...root.querySelectorAll('*')]
      .filter(node => SELECTABLE.has(node.tagName.toLowerCase()))

    setElementCount(elements.length)

    /** 清除高亮。 */
    const clearHighlight = (): void => {
      highlight.current?.remove()
      highlight.current = null
      selected.current?.classList.remove('dcu-de-selected')
      selected.current = null
    }

    /** 画高亮框。 */
    const drawHighlight = (element: Element): void => {
      clearHighlight()
      selected.current = element
      element.classList.add('dcu-de-selected')

      /*
       * `getBBox()` 只有 SVGGraphicsElement 才有。
       * `<g>` 也有（它是容器，bbox 是所有子元素的总和）。
       */
      const graphics = element as SVGGraphicsElement
      if (typeof graphics.getBBox !== 'function') return

      let box: DOMRect | { x: number, y: number, width: number, height: number }
      try {
        box = graphics.getBBox()
      } catch {
        /* 元素不可见（display:none）时 getBBox 会抛错 */
        return
      }
      if (box.width === 0 && box.height === 0) return

      /* 高亮框画在同一层，带 4px 呼吸余量 */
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
    }

    /** 读元素属性给右侧面板。 */
    const describe = (element: Element): ElementInfo => {
      const tag = element.tagName.toLowerCase()

      /* 面板里按这个顺序展示 */
      const ORDER = [
        'x', 'y', 'width', 'height',
        'cx', 'cy', 'r', 'rx', 'ry',
        'x1', 'y1', 'x2', 'y2',
        'points', 'd',
        'fill', 'stroke', 'stroke-width', 'opacity', 'fill-opacity',
        'font-size', 'font-family', 'font-weight', 'text-anchor',
        'transform',
      ]

      const attrs: { name: string, value: string }[] = []
      for (const name of ORDER) {
        const value = element.getAttribute(name)
        if (value !== null && value.trim() !== '') {
          attrs.push({ name, value: value.length > 60 ? `${value.slice(0, 60)}…` : value })
        }
      }
      /*
       * 把没列进 ORDER 的属性也补在后面 —— 否则自定义属性看不见，
       * 排查问题时抓瞎。
       */
      for (const attr of [...element.attributes]) {
        if (ORDER.includes(attr.name)) continue
        if (attr.name === 'class' && attr.value.includes('dcu-de')) continue
        attrs.push({
          name: attr.name,
          value: attr.value.length > 60 ? `${attr.value.slice(0, 60)}…` : attr.value,
        })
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
    }

    const onClick = (event: Event): void => {
      const target = event.target as Element | null
      if (target === null) return

      const tag = target.tagName.toLowerCase()
      if (!SELECTABLE.has(tag)) return

      /*
       * 点 `<text>` 外面的 `<tspan>` 时，选中它所属的 `<text>` ——
       * tspan 不是独立可选元素，选它没意义。
       */
      const element = tag === 'tspan' ? (target.closest('text') ?? target) : target

      drawHighlight(element)
      setInfo(describe(element))
      event.stopPropagation()
    }

    /* 点画布空白处取消选中 */
    const onCanvasClick = (): void => {
      clearHighlight()
      setInfo(null)
    }

    for (const element of elements) {
      element.addEventListener('click', onClick)
    }
    /* 挂在画布容器上（不是 SVG 上，否则会被上面的 stopPropagation 挡住） */
    host.addEventListener('click', onCanvasClick)

    /*
     * 键盘 Delete 删除选中元素 —— 先只做「取消选中」，
     * 删除放第 3 步（要和撤销一起做，否则误删没法恢复）。
     */
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        clearHighlight()
        setInfo(null)
      }
    }
    window.addEventListener('keydown', onKey)

    return () => {
      for (const element of elements) {
        element.removeEventListener('click', onClick)
      }
      host.removeEventListener('click', onCanvasClick)
      window.removeEventListener('keydown', onKey)
      highlight.current?.remove()
      highlight.current = null
      selected.current = null
    }
  }, [phase, svg])

  /* ---------------- 渲染 ---------------- */

  const reload = useCallback((): void => {
    /* 换个 key 强制重跑加载 effect */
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
        {/* 下载 PNG / 复制源码放第 4 步 */}
      </div>
    </header>

    <div className="dcu-de-body">
      <aside className="dcu-de-panel">
        {info === null
          ? <div className="dcu-de-empty">
            <p>{t('editor.pickHint')}</p>
          </div>
          : <>
            <div className="dcu-de-sect">
              <h3>{t('editor.element')}</h3>
              <div className="dcu-de-tag">&lt;{info.tag}&gt;</div>
              {info.content !== '' && <div className="dcu-de-content">{info.content}</div>}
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
                : <dl className="dcu-de-attrs">
                  {info.attrs.map(attr => <Fragment key={attr.name}>
                    <dt>{attr.name}</dt>
                    <dd title={attr.value}>{attr.value}</dd>
                  </Fragment>)}
                </dl>}
            </div>
          </>}
      </aside>

      <div className="dcu-de-canvas" ref={canvas}>
        {/* 内联 SVG —— 选中高亮也画在它内部 */}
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

.dcu-de-panel{width:260px;flex:none;border-right:1px solid rgba(0,0,0,.08);overflow-y:auto;padding:14px}
.dcu-de-sect{margin-bottom:18px}
.dcu-de-sect h3{margin:0 0 8px;font-size:12px;font-weight:600;color:var(--dcu-ttv-slot-text,#6b7280);text-transform:uppercase;letter-spacing:.03em}
.dcu-de-tag{display:inline-block;padding:2px 8px;border-radius:4px;background:rgba(40,106,255,.1);color:#286aff;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px}
.dcu-de-content{margin-top:8px;padding:7px 9px;border-radius:5px;background:rgba(0,0,0,.03);font-size:12.5px;line-height:1.6;word-break:break-all}
.dcu-de-box{margin-top:8px;font-size:11.5px;color:var(--dcu-ttv-slot-text,#6b7280);font-variant-numeric:tabular-nums}
.dcu-de-attrs{display:grid;grid-template-columns:auto 1fr;gap:4px 10px;margin:0;font-size:12px}
.dcu-de-attrs dt{color:var(--dcu-ttv-slot-text,#6b7280);font-family:ui-monospace,SFMono-Regular,Consolas,monospace}
.dcu-de-attrs dd{margin:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:ui-monospace,SFMono-Regular,Consolas,monospace}
.dcu-de-empty{padding:20px 0;text-align:center}

.dcu-de-canvas{flex:1;min-width:0;overflow:auto;padding:20px;display:flex;align-items:flex-start;justify-content:center;background:rgba(0,0,0,.02)}
.dcu-de-svg-host{width:100%;max-width:100%;display:flex;align-items:flex-start;justify-content:center}
.dcu-de-svg-host>svg{max-width:100%;height:auto;background:#fff;box-shadow:0 2px 12px rgba(0,0,0,.08);border-radius:4px}
/* 选中元素：给个淡色描边提示，真正的高亮框是那个虚线 rect */
.dcu-de-svg-host .dcu-de-selected{filter:drop-shadow(0 0 2px rgba(40,106,255,.7))}

.dcu-de-hint{margin:0;font-size:12.5px;line-height:1.7;color:var(--dcu-ttv-slot-text,#6b7280)}
.dcu-de-error{font-size:13px;color:#c00000;background:rgba(192,0,0,.06);border-left:3px solid #c00000;padding:9px 11px;border-radius:4px}
.dcu-de-btn{padding:7px 15px;border:1px solid rgba(0,0,0,.16);border-radius:6px;background:transparent;color:inherit;font-size:13px;cursor:pointer}

body[data-ds-dark-theme] .dcu-de-header{border-bottom-color:rgba(255,255,255,.1)}
body[data-ds-dark-theme] .dcu-de-panel{border-right-color:rgba(255,255,255,.1)}
body[data-ds-dark-theme] .dcu-de-canvas{background:rgba(255,255,255,.03)}
body[data-ds-dark-theme] .dcu-de-svg-host>svg{background:#fff}
body[data-ds-dark-theme] .dcu-de-content{background:rgba(255,255,255,.06)}
`
