/**
 * 科研绘图 —— SVG 编辑器。
 *
 * ## 布局照抄原编辑器（`编辑器 - 精简.html`）
 *
 *     ┌────────────────────────────────────────────────────────┐
 *     │ ← 返回  #142                     [↶][↷][复制][PNG][JPG]│
 *     ├────────────────────────────────────────────────────────┤
 *     │ 颜色  色调 [──●──] ●●●●●●● 纯色                        │
 *     │ 文字  放大 [──●──] 重置                                │
 *     │ 画板  清晰度 [──●──] 宽 [──●──] 高 [──●──] 重置        │
 *     │ 字体  [加载本地字体] [下拉]                             │
 *     ├───────────────────────────────┬────────────────────────┤
 *     │ 实时预览                       │ SVG 代码 / 元素属性     │
 *     │  ┌─────────────────────────┐  │ ┌────────────────────┐ │
 *     │  │      SVG 画布            │  │ │ textarea           │ │
 *     │  └─────────────────────────┘  │ └────────────────────┘ │
 *     └───────────────────────────────┴────────────────────────┘
 *
 * ## 色调为什么要「滑块预览 + 松手才写回」
 *
 * 原编辑器用 CSS `filter: hue-rotate()` 做实时预览 —— 便宜、无延迟。
 * 但 filter 只影响显示，导出的 PNG 里没有。
 *
 * 所以松手（`onMouseUp`）时才真正遍历所有 `fill`/`stroke` 改颜色，
 * 然后清掉 filter。拖动过程只动滤镜，不碰 DOM 树 ——
 * 一张图有几百个带颜色的元素，每动一像素就遍历一遍会卡死。
 *
 * ## 架构：React 管外壳，DOM 管 SVG 内部
 *
 * SVG 是字符串塞进去的，React 不知道里面有什么 —— 没法用 `onClick`。
 * 所以事件用 `addEventListener` 挂，拖拽中直接改 DOM 属性
 * （每帧 setState 会卡），松手时一次性同步到面板。
 */

import {
  Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState,
} from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { NS } from './locales.ts'
import { CODEX_UI_API_ENDPOINTS } from '../business-api.ts'
import {
  applyGlobalColor, HistoryStack, readCanvasSize, resizeCanvas,
  scaleText, serializeSvg,
} from './svg-ops.ts'
import { translateElement } from './svg-drag.ts'
import { screenDeltaToUserSafe } from './svg-scale.ts'
import { AI_DIALOG_STYLE, AiEditDialog } from './AiEditDialog.tsx'

/** 能选中 / 拖动的元素类型。 */
const SELECTABLE = new Set([
  'text', 'circle', 'rect', 'ellipse', 'line', 'path', 'polygon', 'polyline', 'g',
])

/** 面板里属性的展示顺序。 */
const ATTR_ORDER = [
  'x', 'y', 'width', 'height',
  'cx', 'cy', 'r', 'rx', 'ry',
  'x1', 'y1', 'x2', 'y2',
  'fill', 'stroke', 'stroke-width', 'opacity', 'fill-opacity',
  'font-size', 'font-family', 'font-weight', 'text-anchor',
  'transform', 'points', 'd',
]

/** 预设色相（和原编辑器一致）：红橙黄绿蓝紫粉。 */
const PRESET_HUES = [0, 30, 60, 120, 200, 280, 320] as const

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
  const [source, setSource] = useState('')
  const [phase, setPhase] = useState<'loading' | 'ready' | 'error'>('loading')
  const [error, setError] = useState('')
  const [info, setInfo] = useState<ElementInfo | null>(null)
  const [elementCount, setElementCount] = useState(0)
  const [dragging, setDragging] = useState(false)
  const [historyState, setHistoryState] = useState({ canUndo: false, canRedo: false })

  /* 工具栏状态 */
  const [hue, setHue] = useState(0)
  const [textScale, setTextScale] = useState(100)
  const [quality, setQuality] = useState(6)
  const [canvasWidth, setCanvasWidth] = useState(1200)
  const [canvasHeight, setCanvasHeight] = useState(800)
  const [fonts, setFonts] = useState<string[]>([])
  const [fontsLoading, setFontsLoading] = useState(false)
  /** AI 弹窗是否打开。 */
  const [aiOpen, setAiOpen] = useState(false)
  /** 模板自带的那段说明（从 txt 末尾读出来的）。 */
  const [templatePrompt, setTemplatePrompt] = useState('')


  const canvas = useRef<HTMLDivElement | null>(null)
  const selected = useRef<Element | null>(null)
  const highlight = useRef<SVGRectElement | null>(null)
  const history = useRef(new HistoryStack(50))
  const svgRoot = useRef<SVGSVGElement | null>(null)
  /** 文字缩放基准：每次应用后重置为 100。 */
  const textScaleRef = useRef(100)
  /** 加载时的原始画板尺寸（「重置」按钮要退回这里）。 */
  const originalSize = useRef<{ width: number, height: number } | null>(null)
  /** 已经应用到 DOM 的累计色相（滑块是绝对值，DOM 里是累加结果）。 */
  const appliedHue = useRef(0)

  /* ---------------- 加载 ---------------- */

  useEffect(() => {
    let cancelled = false
    setPhase('loading')
    setSource('')
    setInfo(null)
    setElementCount(0)
    setHue(0)
    appliedHue.current = 0
    setTextScale(100)
    textScaleRef.current = 100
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
          prompt?: string
        }
        if (cancelled) return

        if (data.ok !== true || typeof data.svg !== 'string' || data.svg === '') {
          setError(data.error ?? t('editor.loadFailed'))
          setPhase('error')
          return
        }
        setSource(data.svg)
        setTemplatePrompt(typeof data.prompt === 'string' ? data.prompt : '')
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

  const refresh = useCallback((): void => {
    const element = selected.current
    if (element === null) return
    drawHighlight(element)
    setInfo(describe(element))
  }, [drawHighlight, describe])

  /* ---------------- 撤销点 / 同步 ---------------- */

  const commitHistory = useCallback((): void => {
    const root = svgRoot.current
    if (root === null) return
    history.current.commit(serializeSvg(root))
    setHistoryState({ canUndo: history.current.canUndo, canRedo: history.current.canRedo })
  }, [])

  /**
   * 操作后刷新撤销/重做按钮的可用状态。
   *
   * ## ⚠️ 这里**不能** `setSource()`
   *
   * `source` 是「加载时的初值」，只在换图或 undo/redo 时变。
   * 每次改完都更新它，会让下面挂载事件的 effect 重跑（依赖 source），
   * 卸载再重挂所有监听器 —— 拖一次就断一次，选中也丢。
   *
   * 改动已经在 DOM 上了，画布不需要重渲染。
   */
  const syncAfterEdit = useCallback((): void => {
    setHistoryState({ canUndo: history.current.canUndo, canRedo: history.current.canRedo })
  }, [])

  /* ---------------- 挂事件 ---------------- */

  useLayoutEffect(() => {
    const host = canvas.current
    if (host === null || phase !== 'ready' || source === '') return

    /*
     * 手动插入 SVG 内容（React 不再管这个容器）。
     *
     * `source` 只在「换图」和「undo/redo」时变，所以这里不会频繁执行。
     * 拖拽 / 改属性只是改 DOM，不触发这个 effect。
     */
    /*
     * 插内容可能抛错（内容非法时）。用 try/catch 兜住 ——
     * effect 里抛未捕获的异常会让 React 卸载整个组件树，
     * 表现就是「弹窗和编辑器一起消失」。
     */
    try {
      host.innerHTML = `<div class="dcu-de-svg-host">${source}</div>`
    } catch (cause) {
      console.error('[editor] 插入 SVG 失败', cause)
      setError('图形内容无法显示，请重试或换一张模板。')
      setPhase('error')
      return
    }

    const root = host.querySelector('svg')
    if (root === null) {
      setError('图形内容为空，请重试或换一张模板。')
      setPhase('error')
      return
    }
    svgRoot.current = root

    root.setAttribute('preserveAspectRatio', 'xMidYMid meet')

    const size = readCanvasSize(root)
    setCanvasWidth(size.width)
    setCanvasHeight(size.height)
    /*
     * 记下原始尺寸给「重置」用。
     * 只在 `source` 变化（换图 / undo / redo）时更新 —— 那时确实
     * 应该以新内容为准。普通改尺寸不触发这个 effect。
     */
    originalSize.current = { width: size.width, height: size.height }

    const elements = [...root.querySelectorAll('*')]
      .filter(node => SELECTABLE.has(node.tagName.toLowerCase()))
    setElementCount(elements.length)

    let moved = false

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
      if (moved) return
      selectAt(target)
      event.stopPropagation()
    }

    /* ----- 拖拽 ----- */

    let startX = 0
    let startY = 0
    /*
     * 拖动中记录「上一次鼠标位置」，每帧算增量。
     *
     * 为什么不用 startPos：
     * `getPosition` 读的是属性，元素靠 `transform` 定位时读出来是 0，
     * 一拖就跳到画布角落（详见 `svg-drag.ts` 的说明）。
     * 现在的做法是**每帧只加位移增量**，不需要知道元素原本在哪。
     */
    let lastX = 0
    let lastY = 0
    let dragElement: Element | null = null
    let active = false

    const onMouseDown = (raw: Event): void => {
      const event = raw as MouseEvent
      if (event.button !== 0) return

      /*
       * ⚠️ **必须掐断冒泡**。
       *
       * 点 `<g>` 里的 `<rect>` 时，事件会依次触发 rect 和 g 的
       * mousedown。不加 stopPropagation 的话第二次会覆盖
       * dragElement（变成 g），于是拖的是整个分组 —— 界面上就是
       * 「一拖就乱跑/消失」。
       *
       * 这里用 closest 再从 DOM 里反查一次，确保处理的是**最内层**
       * 那个可选元素。
       */
      const target = event.target as Element | null
      if (target === null) return

      /* 找到 target 自己（或最近的 text 父级）—— 不往上找 g */
      const ownTag = target.tagName.toLowerCase()
      let element: Element | null = null
      if (SELECTABLE.has(ownTag)) {
        element = target
      } else if (ownTag === 'tspan') {
        element = target.closest('text')
      }
      if (element === null) return

      event.preventDefault()
      event.stopPropagation()

      selectAt(element)

      active = true
      moved = false
      dragElement = element
      startX = event.clientX
      startY = event.clientY
      lastX = event.clientX
      lastY = event.clientY
      setDragging(true)
    }

    const onMouseMove = (raw: Event): void => {
      const event = raw as MouseEvent
      if (!active || dragElement === null) return

      const totalX = event.clientX - startX
      const totalY = event.clientY - startY
      if (!moved && Math.abs(totalX) < 3 && Math.abs(totalY) < 3) return

      if (!moved) {
        moved = true
        commitHistory()
      }

      /* 这一帧相对上一帧的位移 */
      let stepX = event.clientX - lastX
      let stepY = event.clientY - lastY
      lastX = event.clientX
      lastY = event.clientY

      /* 按住 Alt 锁定单方向 */
      if (event.altKey) {
        if (Math.abs(stepX) > Math.abs(stepY)) stepY = 0
        else stepX = 0
      }

      /*
       * 屏幕像素 → SVG 用户坐标。
       *
       * ⚠️ 不能用 `getScreenCTM().inverse()` —— 实测在这个环境里
       * 换算出来的位移差 200 多倍（日志：屏幕动 1px → 映射 207），
       * 元素一秒就飞出画布。
       *
       * `screenDeltaToUserSafe` 只取缩放比做乘法，不碰矩阵求逆。
       */
      const mapped = screenDeltaToUserSafe(root, stepX, stepY)

      /*
       * 只加增量，不动 x/y —— 见 `svg-drag.ts`。
       * 这样 `text`/`path`/`<g>` 里靠 transform 定位的元素都不会跳。
       */
      const before = dragElement.getAttribute('transform') ?? '(无)'
      translateElement(dragElement, mapped.dx, mapped.dy)
      const after = dragElement.getAttribute('transform') ?? '(无)'
      const ctm = root.getScreenCTM()
      console.log('[拖拽]', {
        屏幕增量: [stepX, stepY],
        映射增量: [mapped.dx.toFixed(2), mapped.dy.toFixed(2)],
        变换前: before,
        变换后: after,
        视图框: root.getAttribute('viewBox'),
        实际尺寸: `${root.clientWidth}x${root.clientHeight}`,
        CTM: ctm === null ? 'null' : { a: ctm.a.toFixed(3), d: ctm.d.toFixed(3), e: ctm.e.toFixed(1), f: ctm.f.toFixed(1) },
      })

      /* 拖拽中只移高亮框，不 setState */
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
        setInfo(describe(dragElement))
        syncAfterEdit()
      }
      dragElement = null
      window.setTimeout(() => { moved = false }, 0)
    }

    /* ----- 双击改文字 ----- */

    /*
     * 双击改文字：在文字上方盖一个 `<input>`。
     *
     * 不用 `window.prompt()` —— DSH 的壳里 prompt 可能被屏蔽，
     * 而且它是同步阻塞的，夹在 mousedown/mouseup 之间会让拖拽
     * 状态机错乱。
     *
     * 原编辑器也是这么做的（`startEditingText`）：用
     * `getBoundingClientRect()` 把输入框对齐到文字的位置。
     */
    const onDblClick = (event: Event): void => {
      const target = event.target as Element | null
      if (target === null) return
      const ownTag = target.tagName.toLowerCase()
      const element = ownTag === 'tspan'
        ? target.closest('text')
        : (ownTag === 'text' ? target : null)
      if (element === null) return

      event.preventDefault()
      event.stopPropagation()

      const textElement = element as SVGTextElement
      startInlineEdit(textElement)
    }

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
  }, [phase, source, t, drawHighlight, describe, clearHighlight, commitHistory, refresh, syncAfterEdit])

  /* ---------------- 色调 ---------------- */

  /** 拖动中：只加 CSS 滤镜。 */
  const previewHue = useCallback((value: number): void => {
    setHue(value)
    const host = canvas.current
    if (host === null) return
    host.style.filter = value === 0 ? '' : `hue-rotate(${value}deg) saturate(0.9) brightness(1.05)`
  }, [])

  /**
   * 松手：真正把颜色写进 SVG，然后清滤镜。
   *
   * ## 滑块为什么不归零
   *
   * 之前结束后 `setHue(0)`，滑块「啪」跳回 0 —— 用户的第一反应是
   * 「这滑块坏了」。而且想再微调得从头拖。
   *
   * 现在滑块停在原位：颜色已经写进 SVG 了，滑块只是「上次调了多少」。
   *
   * ## 为什么传的是「增量」而不是「绝对值」
   *
   * 每次松手都把偏移量写进 DOM 了，所以下一次拖动的 `value` 是
   * **在上一次结果上再偏多少** —— 直接用即可。
   * 界面上的滑块值也累计：`hue` 显示当前位置，但实际应用到 DOM 的
   * 是两次之间的差。
   */
  const commitHue = useCallback((value: number): void => {
    const root = svgRoot.current
    const host = canvas.current
    if (root === null) return

    /*
     * 算出这次相对上次的增量。`appliedHue` 记录「已经应用到 DOM 的
     * 累计色相」，滑块值 `value` 是用户看到的当前值。
     */
    const delta = value - appliedHue.current

    if (delta !== 0) {
      commitHistory()
      applyGlobalColor(root, { hue: delta, saturation: 90, lightness: 105 })
      appliedHue.current = value
      refresh()
      syncAfterEdit()
    }

    /* 写回后必须清滤镜 —— 否则颜色被应用两次 */
    if (host !== null) host.style.filter = ''
    setHue(value)
  }, [commitHistory, refresh, syncAfterEdit])

  const applyPreset = useCallback((presetHue: number): void => {
    const root = svgRoot.current
    const host = canvas.current
    if (root === null) return

    commitHistory()
    applyGlobalColor(root, { hue: presetHue, saturation: 100, lightness: 100 })
    refresh()
    syncAfterEdit()

    if (host !== null) host.style.filter = ''
    /* 预设是「按这个色相重新上色」，不是叠加 —— 累计值归零 */
    appliedHue.current = 0
    setHue(0)
  }, [commitHistory, refresh, syncAfterEdit])

  /** 纯色：饱和度压到 0，变黑白灰。 */
  const applyGrayscale = useCallback((): void => {
    const root = svgRoot.current
    if (root === null) return
    commitHistory()
    applyGlobalColor(root, { hue: 0, saturation: 0, lightness: 100 })
    refresh()
    syncAfterEdit()
  }, [commitHistory, refresh, syncAfterEdit])

  /* ---------------- 文字缩放 ---------------- */

  const previewTextScale = useCallback((value: number): void => {
    setTextScale(value)
    const root = svgRoot.current
    if (root === null) return
    const ratio = value / textScaleRef.current
    if (ratio === 1) return
    scaleText(root, ratio)
    textScaleRef.current = value
  }, [])

  const commitTextScale = useCallback((value: number): void => {
    if (value !== 100) {
      /* 缩放已经在 preview 里做过了，这里只补记历史 */
      syncAfterEdit()
    }
    refresh()
  }, [refresh, syncAfterEdit])

  /**
   * 重置文字大小。
   *
   * 之前只把滑块拨回 100% —— 什么都没还原，看起来就是「按钮失效」。
   *
   * 现在真的反向缩放回去：当前基准是 `textScaleRef`，
   * 要回到 100 就乘 `100 / textScaleRef`。
   */
  const resetTextScale = useCallback((): void => {
    const root = svgRoot.current
    const current = textScaleRef.current

    if (root !== null && current !== 100) {
      commitHistory()
      scaleText(root, 100 / current)
      syncAfterEdit()
      refresh()
    }

    setTextScale(100)
    textScaleRef.current = 100
  }, [commitHistory, syncAfterEdit, refresh])

  /* ---------------- 画板 ---------------- */

  const applyCanvasSize = useCallback((width: number, height: number): void => {
    setCanvasWidth(width)
    setCanvasHeight(height)
    const root = svgRoot.current
    if (root === null) return
    resizeCanvas(root, width, height)
  }, [])

  const commitCanvasSize = useCallback((): void => {
    syncAfterEdit()
    refresh()
  }, [syncAfterEdit, refresh])

  /**
   * 重置画板尺寸。
   *
   * 之前只把滑块拨回当前值 —— 等于什么都没做，看起来是「按钮失效」。
   *
   * 现在真的还原成**加载时的原始尺寸**。原始尺寸在插入 SVG 时
   * 存进 `originalSize`，改过多少次都能退回去。
   */
  const restoreCanvasSize = useCallback((): void => {
    const root = svgRoot.current
    const original = originalSize.current
    if (root === null || original === null) return

    commitHistory()
    resizeCanvas(root, original.width, original.height)
    setCanvasWidth(original.width)
    setCanvasHeight(original.height)
    syncAfterEdit()
    refresh()
  }, [commitHistory, syncAfterEdit, refresh])

  /* ---------------- 改属性 ---------------- */

  const applyAttribute = useCallback((name: string, value: string): void => {
    const element = selected.current
    if (element === null) return

    commitHistory()
    const trimmed = value.trim()
    if (trimmed === '') element.removeAttribute(name)
    else element.setAttribute(name, trimmed)

    refresh()
    syncAfterEdit()
  }, [commitHistory, refresh, syncAfterEdit])

  /**
   * 在文字上方盖一个 `<input>`，直接改内容。
   *
   * ## 为什么不用 `window.prompt()`
   *
   * DSH 的壳里 prompt 可能被屏蔽；即使弹出来，它是**同步阻塞**的 ——
   * 夹在 mousedown/mouseup 之间会让拖拽状态机错乱（上一次的
   * `moved` 标记还没清，下一次 click 就被当成拖拽结尾吞掉）。
   *
   * ## 做法（照原编辑器的 `startEditingText`）
   *
   *   ① `getBoundingClientRect()` 拿到文字在屏幕上的位置
   *   ② 在 `document.body` 上绝对定位一个 input，盖在上面
   *   ③ 回车 / 失焦提交，Esc 取消
   *   ④ 提交后移除 input、恢复原文字
   *
   * 用 `document.body` 而不是画布容器：input 不受 SVG 的 viewBox
   * 缩放影响，用屏幕坐标定位最省事。
   */
  const startInlineEdit = useCallback((textElement: SVGTextElement): void => {
    /* 已经有一个在编辑了就收掉 */
    const existing = document.querySelector('.dcu-de-textedit')
    if (existing !== null) existing.remove()

    const rect = textElement.getBoundingClientRect()
    const original = textElement.textContent ?? ''

    const input = document.createElement('input')
    input.className = 'dcu-de-textedit'
    input.value = original
    input.spellcheck = false

    /*
     * 宽度至少 80px，否则太短不好输。
     * 高度跟字号走，但给个下限 20px。
     */
    const width = Math.max(80, rect.width + 24)
    const height = Math.max(20, rect.height)

    input.style.position = 'fixed'
    input.style.left = `${rect.left}px`
    input.style.top = `${rect.top}px`
    input.style.width = `${width}px`
    input.style.height = `${height}px`
    input.style.zIndex = '99999'
    input.style.boxSizing = 'border-box'
    input.style.padding = '0 4px'
    input.style.border = '2px solid #286aff'
    input.style.borderRadius = '3px'
    input.style.background = '#fff'
    input.style.color = '#111'
    input.style.font = 'inherit'
    input.style.fontSize = `${Math.max(11, Math.min(28, rect.height * 0.85))}px`
    input.style.outline = 'none'
    input.style.textAlign = (textElement.getAttribute('text-anchor') === 'middle')
      ? 'center'
      : ((textElement.getAttribute('text-anchor') === 'end') ? 'right' : 'left')

    let done = false

    const finish = (commit: boolean): void => {
      if (done) return
      done = true

      /* 先移除输入框，避免下面改 textContent 时它还在抢焦点 */
      input.remove()

      if (commit) {
        const next = input.value
        if (next !== original) {
          commitHistory()
          textElement.textContent = next
          refresh()
          syncAfterEdit()
        }
      }
    }

    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault()
        finish(true)
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        finish(false)
      }
      /* 别让画布的快捷键（Ctrl+Z）在输入时触发 */
      event.stopPropagation()
    })

    input.addEventListener('blur', () => { finish(true) })

    document.body.append(input)
    input.focus()
    input.select()
  }, [commitHistory, refresh, syncAfterEdit])

  const editText = useCallback((): void => {
    const element = selected.current
    if (element === null || element.tagName.toLowerCase() !== 'text') return
    /* 和双击走同一条路径 */
    startInlineEdit(element as SVGTextElement)
  }, [startInlineEdit])

  /**
   * 给 AI 弹窗用：读当前画布内容。
   *
   * 用回调而不是让弹窗自己找 DOM —— 弹窗不该知道画布在哪。
   */
  const getCurrentSvg = useCallback((): string => {
    const root = svgRoot.current
    return root === null ? '' : serializeSvg(root)
  }, [])

  /**
   * 给 AI 弹窗用：描述当前选中的元素。
   *
   * AI 需要知道「这个」指什么 —— 只发整张 SVG 的话，
   * 用户说「把这个改成蓝色」AI 不知道改哪个。
   */
  const getSelectedForAi = useCallback((): {
    tag: string
    attrs: Record<string, string>
    text?: string
  } | undefined => {
    const element = selected.current
    if (element === null) return undefined

    const attrs: Record<string, string> = {}
    for (const attr of [...element.attributes]) {
      /* 跳过编辑器自己的标记 */
      if (attr.value.includes('dcu-de')) continue
      attrs[attr.name] = attr.value
    }

    const tag = element.tagName.toLowerCase()
    return {
      tag,
      attrs,
      ...(tag === 'text' ? { text: (element.textContent ?? '').trim() } : {}),
    }
  }, [])

  /* ---------------- 撤销 ---------------- */

  /**
   * 整棵替换画布内容（undo / redo 用）。
   *
   * 直接改容器 innerHTML，不经过 React state —— 理由见渲染那段的注释。
   * 换完让 effect 重跑（`setSource` 会触发，因为依赖里有它），
   * 由 effect 重新挂事件监听。
   */
  const applySource = useCallback((next: string): void => {
    /*
     * 先校验这段内容能变成一个合法的 SVG 元素。
     *
     * 如果不校验，坏内容会在下面挂载 effect 的
     * `host.innerHTML = ...` 那一步抛异常 —— effect 里抛错会让
     * React 卸载整个组件树，弹窗和编辑器一起消失（用户看到的「崩了」）。
     */
    try {
      const probe = document.createElement('div')
      probe.innerHTML = next
      if (probe.querySelector('svg') === null) {
        setError('AI 返回的内容不是有效的 SVG。')
        setPhase('error')
        return
      }
    } catch (cause) {
      console.error('[editor] SVG 校验失败', cause)
      setError('AI 返回的内容无法解析。')
      setPhase('error')
      return
    }

    setSource(next)
    setInfo(null)
    setHistoryState({ canUndo: history.current.canUndo, canRedo: history.current.canRedo })
  }, [])

  /**
   * 应用 AI 生成的结果。
   *
   * 和 undo / redo 走同一条路：整棵替换画布内容，记一步撤销。
   * 用户不满意可以 Ctrl+Z 退回去。
   */
  const applyAiResult = useCallback((next: string): void => {
    const root = svgRoot.current
    if (root === null) return

    /* 先记当前状态，才能撤销 */
    commitHistory()
    applySource(next)
  }, [commitHistory, applySource])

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

  /* ---------------- 字体 ---------------- */

  const loadFonts = useCallback(async (): Promise<void> => {
    setFontsLoading(true)
    try {
      /*
       * Chrome/Edge 有 `queryLocalFonts()`，要用户授权。
       * Firefox/Safari 没有 → 退化成空列表，界面提示不支持。
       */
      const anyWindow = window as unknown as {
        queryLocalFonts?: () => Promise<{ family: string }[]>
      }
      if (typeof anyWindow.queryLocalFonts !== 'function') {
        setFonts([])
        return
      }
      const list = await anyWindow.queryLocalFonts()
      const families = [...new Set(list.map(item => item.family))].sort((a, b) => a.localeCompare(b))
      setFonts(families)
    } catch {
      setFonts([])
    } finally {
      setFontsLoading(false)
    }
  }, [])

  const applyFont = useCallback((family: string): void => {
    const root = svgRoot.current
    if (root === null || family === '') return
    commitHistory()
    for (const element of root.querySelectorAll('text')) {
      element.setAttribute('font-family', family)
    }
    refresh()
    syncAfterEdit()
  }, [commitHistory, refresh, syncAfterEdit])

  /* ---------------- 导出 ---------------- */

  const downloadImage = useCallback((format: 'png' | 'jpg'): void => {
    const root = svgRoot.current
    if (root === null) return

    const text = serializeSvg(root)
    const size = readCanvasSize(root)
    const scale = quality

    const image = new Image()
    const url = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(text)}`

    image.onload = (): void => {
      const target = document.createElement('canvas')
      target.width = size.width * scale
      target.height = size.height * scale

      const context = target.getContext('2d')
      if (context === null) return

      /* JPG 没有透明通道，先铺白底 */
      if (format === 'jpg') {
        context.fillStyle = '#ffffff'
        context.fillRect(0, 0, target.width, target.height)
      }
      context.drawImage(image, 0, 0, target.width, target.height)

      const mime = format === 'png' ? 'image/png' : 'image/jpeg'
      const link = document.createElement('a')
      link.download = `drawing-${id}-${size.width}x${size.height}@${scale}x.${format}`
      link.href = target.toDataURL(mime, 0.95)
      link.click()
    }

    image.src = url
  }, [quality, id])

  const copySvg = useCallback((): void => {
    const root = svgRoot.current
    if (root === null) return
    void navigator.clipboard.writeText(serializeSvg(root))
  }, [])

  /* ---------------- 渲染 ---------------- */

  if (phase === 'loading') {
    return <div className="dcu-de-center">
      <p className="dcu-de-hint">{t('editor.loading')}</p>
    </div>
  }

  if (phase === 'error') {
    return <div className="dcu-de-center">
      <div className="dcu-de-error" role="alert">{error}</div>
      <div className="dcu-de-row">
        <button type="button" className="dcu-de-btn" data-dcu-de-retry="" onClick={() => {
          setError('')
          setPhase('loading')
          setSource('')
        }}>
          {t('editor.retry')}
        </button>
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
      <div className="dcu-de-brand">
        <span className="dcu-de-mark">SVG</span>
        {/*
         * 不显示 `#编号` —— 那是内部的文件名，老师不需要知道。
         * 元素个数留着，说明这张图有多复杂。
         */}
        <span className="dcu-de-name">{elementCount} {t('editor.elementUnit')}</span>
      </div>
      <div className="dcu-de-actions">
        <button type="button" className="dcu-de-btn" data-dcu-de-undo=""
          disabled={!historyState.canUndo} title={t('editor.undoHint')} onClick={undo}>
          ↶
        </button>
        <button type="button" className="dcu-de-btn" data-dcu-de-redo=""
          disabled={!historyState.canRedo} title={t('editor.redoHint')} onClick={redo}>
          ↷
        </button>
        <button type="button" className="dcu-de-ai" data-dcu-de-ai=""
          onClick={() => { setAiOpen(true) }}>
          🤖 {t('ai.button')}
        </button>
        <button type="button" className="dcu-de-btn" onClick={copySvg}>{t('editor.copySvg')}</button>
        <button type="button" className="dcu-de-primary" data-dcu-de-png=""
          onClick={() => { downloadImage('png') }}>
          {t('editor.downloadPng')}
        </button>
        <button type="button" className="dcu-de-ghost" onClick={() => { downloadImage('jpg') }}>
          {t('editor.downloadJpg')}
        </button>
      </div>
    </header>

    <div className="dcu-de-toolbar">
      <div className="dcu-de-group">
        <div className="dcu-de-group-label">{t('editor.groupColor')}</div>
        <div className="dcu-de-toolrow">
          <label>{t('editor.hue')}</label>
          <input type="range" min="0" max="360" value={hue} data-dcu-de-hue=""
            onChange={(event) => { previewHue(Number(event.target.value)) }}
            onMouseUp={(event) => { commitHue(Number((event.target as HTMLInputElement).value)) }}
            onTouchEnd={(event) => { commitHue(Number((event.target as HTMLInputElement).value)) }}
          />
          <span className="dcu-de-val">{hue}°</span>
          <div className="dcu-de-swatches">
            {PRESET_HUES.map(value => <button
              key={value}
              type="button"
              className="dcu-de-swatch"
              title={`${value}°`}
              style={{ background: `hsl(${value} 70% 55%)` }}
              onClick={() => { applyPreset(value) }}
            />)}
            <button type="button" className="dcu-de-quiet" onClick={applyGrayscale}>
              {t('editor.grayscale')}
            </button>
          </div>
        </div>
      </div>

      <div className="dcu-de-group">
        <div className="dcu-de-group-label">{t('editor.groupText')}</div>
        <div className="dcu-de-toolrow">
          <label>{t('editor.textScale')}</label>
          <input type="range" min="50" max="200" value={textScale} data-dcu-de-textscale=""
            onChange={(event) => { previewTextScale(Number(event.target.value)) }}
            onMouseUp={(event) => { commitTextScale(Number((event.target as HTMLInputElement).value)) }}
            onTouchEnd={(event) => { commitTextScale(Number((event.target as HTMLInputElement).value)) }}
          />
          <span className="dcu-de-val">{textScale}%</span>
          <button type="button" className="dcu-de-quiet" onClick={resetTextScale}>
            {t('editor.reset')}
          </button>
        </div>
      </div>

      <div className="dcu-de-group">
        <div className="dcu-de-group-label">{t('editor.groupCanvas')}</div>
        <div className="dcu-de-toolrow">
          <label>{t('editor.quality')}</label>
          <input type="range" min="1" max="10" value={quality}
            onChange={(event) => { setQuality(Number(event.target.value)) }} />
          <span className="dcu-de-val">{quality}×</span>
        </div>
        <div className="dcu-de-toolrow">
          <label>{t('editor.width')}</label>
          <input type="range" min="300" max="2000" value={Math.min(2000, canvasWidth)}
            onChange={(event) => { applyCanvasSize(Number(event.target.value), canvasHeight) }}
            onMouseUp={commitCanvasSize}
          />
          <span className="dcu-de-val">{canvasWidth}px</span>
        </div>
        <div className="dcu-de-toolrow">
          <label>{t('editor.height')}</label>
          <input type="range" min="300" max="2000" value={Math.min(2000, canvasHeight)}
            onChange={(event) => { applyCanvasSize(canvasWidth, Number(event.target.value)) }}
            onMouseUp={commitCanvasSize}
          />
          <span className="dcu-de-val">{canvasHeight}px</span>
          <button type="button" className="dcu-de-quiet" onClick={restoreCanvasSize}>
            {t('editor.reset')}
          </button>
        </div>
      </div>

      <div className="dcu-de-group">
        <div className="dcu-de-group-label">{t('editor.groupFont')}</div>
        <div className="dcu-de-toolrow">
          <button type="button" className="dcu-de-btn" onClick={() => { void loadFonts() }}
            disabled={fontsLoading}>
            {fontsLoading ? t('editor.loading2') : t('editor.loadFonts')}
          </button>
          <select className="dcu-de-select"
            disabled={fonts.length === 0}
            onChange={(event) => { applyFont(event.target.value) }}>
            <option value="">
              {fonts.length === 0 ? t('editor.noFonts') : t('editor.pickFont')}
            </option>
            {fonts.map(family => <option key={family} value={family}>{family}</option>)}
          </select>
        </div>
      </div>
    </div>

    <div className={dragging ? 'dcu-de-body dcu-de-dragging' : 'dcu-de-body'}>
      <div className="dcu-de-preview">
        <div className="dcu-de-panelhead">
          <span>{t('editor.preview')}</span>
          <span className="dcu-de-panelhint">{t('editor.previewHint')}</span>
        </div>
        {/*
         * ⚠️ **这里不能有 `dangerouslySetInnerHTML`**。
         *
         * React 每次重渲染都会用它重设 innerHTML —— 我拖拽 / 改属性
         * 直接改的 DOM 就被覆盖了，表现为「拖完弹回原位」「滑块没反应」。
         *
         * 改成：容器留空，由下面的 effect 手动 `innerHTML = source` 插一次。
         * 之后 React 再重渲染也不会碰内容（它看到一个空 div）。
         */}
        <div className="dcu-de-canvas" ref={canvas} />
      </div>

      <div className="dcu-de-side">
        <div className="dcu-de-panelhead">
          <span>{t('editor.attributes2')}</span>
        </div>

        <div className="dcu-de-props">
          {info === null
            ? <p className="dcu-de-hint dcu-de-props-empty">{t('editor.pickHint')}</p>
            : <>
              <div className="dcu-de-prophead">
                <span className="dcu-de-tag">&lt;{info.tag}&gt;</span>
                {info.content !== '' && <span className="dcu-de-proptext" title={info.content}>
                  {info.content}
                </span>}
              </div>
              {info.content !== '' && <button type="button" className="dcu-de-quiet"
                style={{ marginBottom: 8 }} onClick={editText}>
                {t('editor.editTextBtn')}
              </button>}
              {info.box !== null && <div className="dcu-de-proptext">
                {t('editor.bbox')
                  .replace('{x}', String(info.box.x))
                  .replace('{y}', String(info.box.y))
                  .replace('{w}', String(info.box.width))
                  .replace('{h}', String(info.box.height))}
              </div>}
              <div className="dcu-de-attrs">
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
              </div>
            </>}
        </div>
      </div>
    </div>

    {aiOpen && <AiEditDialog
      t={t}
      endpoint={CODEX_UI_API_ENDPOINTS.preferences}
      getSvg={getCurrentSvg}
      templatePrompt={templatePrompt}
      selected={getSelectedForAi()}
      onApply={applyAiResult}
      onClose={() => { setAiOpen(false) }}
    />}
  </div>
}

const STYLE = `
.dcu-de{display:flex;flex-direction:column;height:100%;min-height:0;background:transparent;font-size:13px}
.dcu-de-center{display:flex;flex-direction:column;align-items:center;gap:14px;padding:48px 20px}
.dcu-de-row{display:flex;gap:10px}

/* ---- 顶栏 ---- */
.dcu-de-header{display:flex;align-items:center;gap:14px;padding:10px 16px;border-bottom:1px solid rgba(0,0,0,.08);flex:none;flex-wrap:wrap}
.dcu-de-back{padding:5px 10px;border:1px solid rgba(0,0,0,.14);border-radius:6px;background:transparent;color:inherit;font-size:12.5px;cursor:pointer}
.dcu-de-back:hover{background:rgba(0,0,0,.04)}
.dcu-de-brand{display:flex;align-items:center;gap:9px}
.dcu-de-mark{width:28px;height:28px;border-radius:7px;background:linear-gradient(135deg,#286aff,#6a5cff);color:#fff;font-size:9.5px;font-weight:700;display:flex;align-items:center;justify-content:center;letter-spacing:.04em}
.dcu-de-name{font-size:12.5px;font-weight:500;font-variant-numeric:tabular-nums}
.dcu-de-actions{margin-left:auto;display:flex;gap:7px;align-items:center}
.dcu-de-btn{padding:5px 11px;border:1px solid rgba(0,0,0,.16);border-radius:6px;background:transparent;color:inherit;font-size:12.5px;cursor:pointer}
.dcu-de-btn:hover:not(:disabled){background:rgba(0,0,0,.04)}
.dcu-de-btn:disabled{opacity:.4;cursor:default}
.dcu-de-primary{padding:5px 13px;border:none;border-radius:6px;background:#286aff;color:#fff;font-size:12.5px;font-weight:500;cursor:pointer}
.dcu-de-primary:hover{background:#1a5ae8}
.dcu-de-ai{padding:5px 13px;border:none;border-radius:6px;background:linear-gradient(135deg,#7c5cff,#286aff);color:#fff;font-size:12.5px;font-weight:500;cursor:pointer}
.dcu-de-ai:hover{filter:brightness(1.1)}
.dcu-de-ghost{padding:5px 11px;border:1px solid rgba(0,0,0,.16);border-radius:6px;background:transparent;color:inherit;font-size:12.5px;cursor:pointer}
.dcu-de-ghost:hover{background:rgba(0,0,0,.04)}
.dcu-de-quiet{padding:2px 8px;border:1px solid rgba(0,0,0,.14);border-radius:4px;background:transparent;color:inherit;font-size:11.5px;cursor:pointer;white-space:nowrap}
.dcu-de-quiet:hover{background:rgba(0,0,0,.05)}

/* ---- 工具栏 ---- */
.dcu-de-toolbar{display:flex;flex-wrap:wrap;gap:0;padding:8px 16px;border-bottom:1px solid rgba(0,0,0,.08);flex:none;background:rgba(0,0,0,.015)}
.dcu-de-group{padding:0 18px 0 0;margin-right:18px;border-right:1px solid rgba(0,0,0,.07);display:flex;flex-direction:column;gap:5px;justify-content:center}
.dcu-de-group:last-child{border-right:none;margin-right:0}
.dcu-de-group-label{font-size:10.5px;font-weight:600;color:var(--dcu-ttv-slot-text,#6b7280);letter-spacing:.06em}
.dcu-de-toolrow{display:flex;align-items:center;gap:7px;font-size:12px;white-space:nowrap}
.dcu-de-toolrow label{color:var(--dcu-ttv-slot-text,#6b7280);min-width:34px}
.dcu-de-toolrow input[type=range]{width:105px;accent-color:#286aff;cursor:pointer}
.dcu-de-val{font-variant-numeric:tabular-nums;min-width:38px;font-size:11.5px;color:var(--dcu-ttv-slot-text,#6b7280)}
.dcu-de-swatches{display:flex;gap:4px;margin-left:4px;align-items:center}
.dcu-de-swatch{width:17px;height:17px;border-radius:4px;border:1px solid rgba(0,0,0,.12);cursor:pointer;padding:0}
.dcu-de-swatch:hover{transform:scale(1.15)}
.dcu-de-select{max-width:180px;padding:3px 7px;border:1px solid rgba(0,0,0,.16);border-radius:5px;background:transparent;color:inherit;font-size:12px;outline:none}
.dcu-de-select:disabled{opacity:.5}

/* ---- 主体 ---- */
.dcu-de-body{display:flex;flex:1;min-height:0;gap:0}
.dcu-de-dragging .dcu-de-canvas{cursor:grabbing}
.dcu-de-preview{flex:1;min-width:0;display:flex;flex-direction:column}
.dcu-de-panelhead{display:flex;align-items:center;gap:10px;padding:7px 14px;border-bottom:1px solid rgba(0,0,0,.06);font-size:12px;font-weight:500;flex:none}
.dcu-de-panelhint{font-size:11px;font-weight:400;color:var(--dcu-ttv-slot-text,#9ca3af);margin-left:auto}
.dcu-de-canvas{flex:1;min-height:0;overflow:auto;padding:20px;display:flex;align-items:flex-start;justify-content:center;background:rgba(0,0,0,.02)}
.dcu-de-svg-host{width:100%;display:flex;align-items:flex-start;justify-content:center}
.dcu-de-svg-host>svg{max-width:100%;height:auto;background:#fff;box-shadow:0 2px 12px rgba(0,0,0,.08);border-radius:4px;touch-action:none}
.dcu-de-svg-host .dcu-de-selected{filter:drop-shadow(0 0 2px rgba(40,106,255,.7))}
.dcu-de-svg-host svg text,.dcu-de-svg-host svg rect,.dcu-de-svg-host svg circle,
.dcu-de-svg-host svg ellipse,.dcu-de-svg-host svg path,.dcu-de-svg-host svg polygon,
.dcu-de-svg-host svg polyline,.dcu-de-svg-host svg line,.dcu-de-svg-host svg g{cursor:move}

/* ---- 右侧 ---- */
.dcu-de-side{width:300px;flex:none;border-left:1px solid rgba(0,0,0,.08);display:flex;flex-direction:column;min-height:0}
.dcu-de-props{flex:1;min-height:0;overflow-y:auto;padding:12px 14px}
.dcu-de-props-empty{margin-top:24px;text-align:center}
.dcu-de-prophead{display:flex;align-items:center;gap:8px;margin-bottom:8px;flex-wrap:wrap}
.dcu-de-tag{display:inline-block;padding:2px 8px;border-radius:4px;background:rgba(40,106,255,.1);color:#286aff;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:11.5px}
.dcu-de-proptext{font-size:11.5px;color:var(--dcu-ttv-slot-text,#6b7280);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:170px;font-variant-numeric:tabular-nums}
.dcu-de-attrs{display:grid;grid-template-columns:auto 1fr;gap:5px 8px;align-items:center;margin-top:10px}
.dcu-de-attrs label{color:var(--dcu-ttv-slot-text,#6b7280);font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:11.5px;white-space:nowrap}
.dcu-de-attrs input{width:100%;min-width:0;padding:3px 6px;border:1px solid rgba(0,0,0,.14);border-radius:4px;background:transparent;color:inherit;font-size:11.5px;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;outline:none}
.dcu-de-attrs input:focus{border-color:#286aff}

.dcu-de-hint{margin:0;font-size:12px;line-height:1.7;color:var(--dcu-ttv-slot-text,#6b7280)}
.dcu-de-error{font-size:13px;color:#c00000;background:rgba(192,0,0,.06);border-left:3px solid #c00000;padding:9px 11px;border-radius:4px}

body[data-ds-dark-theme] .dcu-de-header,body[data-ds-dark-theme] .dcu-de-toolbar,body[data-ds-dark-theme] .dcu-de-side{border-color:rgba(255,255,255,.1)}
body[data-ds-dark-theme] .dcu-de-toolbar{background:rgba(255,255,255,.02)}
body[data-ds-dark-theme] .dcu-de-canvas{background:rgba(255,255,255,.03)}
body[data-ds-dark-theme] .dcu-de-svg-host>svg{background:#fff}
body[data-ds-dark-theme] .dcu-de-btn,body[data-ds-dark-theme] .dcu-de-ghost,body[data-ds-dark-theme] .dcu-de-select,body[data-ds-dark-theme] .dcu-de-quiet,body[data-ds-dark-theme] .dcu-de-attrs input{border-color:rgba(255,255,255,.16)}
body[data-ds-dark-theme] .dcu-de-btn:hover:not(:disabled),body[data-ds-dark-theme] .dcu-de-ghost:hover{background:rgba(255,255,255,.08)}
body[data-ds-dark-theme] .dcu-de-group{border-right-color:rgba(255,255,255,.08)}
${AI_DIALOG_STYLE}
`
