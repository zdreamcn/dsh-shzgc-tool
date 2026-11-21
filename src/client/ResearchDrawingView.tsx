/**
 * 科研绘图 —— 模板列表。
 *
 * ## 界面
 *
 *     ┌────────────────────────────────────────────────┐
 *     │ 科研绘图                         [搜索____]     │
 *     ├────────────────────────────────────────────────┤
 *     │ ┌──────┐ ┌──────┐ ┌──────┐ ┌──────┐           │
 *     │ │[缩略]│ │[缩略]│ │[缩略]│ │[缩略]│           │
 *     │ │ 标题 │ │ 标题 │ │ 标题 │ │ 标题 │           │
 *     │ └──────┘ └──────┘ └──────┘ └──────┘           │
 *     │ ...                                   共 186  │
 *     ├────────────────────────────────────────────────┤
 *     │          ‹  1  2  3 ... 8  ›                   │
 *     └────────────────────────────────────────────────┘
 *
 * ## 缩略图为什么用 `<img>` 而不是内联 SVG
 *
 * 每张 SVG 有 800-1600 个元素。一页 24 张内联进 DOM 就是 2-4 万个
 * 节点，滚动会卡。`<img src="data:image/svg+xml,...">` 由浏览器
 * 原生栅格化，DOM 里只有一个 `<img>`。
 *
 * 缩略图也不需要交互 —— 交互在编辑器里做。
 *
 * ## 数据什么时候来
 *
 * 进页面拉一次 `drawings/list`（只有标题和搜索文字，几十 KB）。
 * SVG 本身**点开某张才读** —— 186 张合计 2.93 MB，全下太重。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { NS } from './locales.ts'
import { CODEX_UI_API_ENDPOINTS } from '../business-api.ts'

/** 一张图的元信息。 */
type Drawing = {
  id: string
  title: string
  text: string
}

/** 每页多少张。 */
const PAGE_SIZE = 24

/** 由 WorkspacePanel 通过 props 传下来，用来切换到编辑页。 */
export type ResearchDrawingViewProps = {
  t: TranslateNS<typeof NS>
  /** 打开某张图的编辑器。传 undefined 表示回到列表。 */
  onOpen?: (id: string) => void
}

export function ResearchDrawingView({ t, onOpen }: ResearchDrawingViewProps) {
  const [all, setAll] = useState<Drawing[]>([])
  const [phase, setPhase] = useState<'loading' | 'ready' | 'error'>('loading')
  const [error, setError] = useState('')
  const [keyword, setKeyword] = useState('')
  const [page, setPage] = useState(1)

  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  const load = useCallback(async (): Promise<void> => {
    setPhase('loading')
    setError('')
    try {
      const response = await fetch(`${CODEX_UI_API_ENDPOINTS.preferences}/drawings/list`)
      const data = JSON.parse(await response.text()) as {
        ok?: boolean
        error?: string
        drawings?: Drawing[]
      }
      if (!alive.current) return

      if (data.ok !== true) {
        setError(data.error ?? t('drawing.loadFailed'))
        setPhase('error')
        return
      }
      setAll(data.drawings ?? [])
      setPhase('ready')
    } catch (cause) {
      if (!alive.current) return
      setError(cause instanceof Error ? cause.message : t('drawing.loadFailed'))
      setPhase('error')
    }
  }, [t])

  useEffect(() => {
    void load()
  }, [load])

  /** 搜索：标题或全文任一命中。 */
  const filtered = useMemo(() => {
    const words = keyword.trim().toLowerCase()
    if (words === '') return all
    return all.filter(item =>
      item.title.toLowerCase().includes(words)
      || item.text.toLowerCase().includes(words)
      || item.id === words,
    )
  }, [all, keyword])

  /* 搜索条件变了就回到第一页 */
  useEffect(() => {
    setPage(1)
  }, [keyword])

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE))
  const safePage = Math.min(page, totalPages)
  const pageItems = filtered.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE)

  /**
   * 把 SVG 源码转成可以直接放进 `<img src>` 的 data URL。
   *
   * ## 两个坑
   *
   * ① 不能直接 `encodeURIComponent` 整个字符串 —— 那样体积翻三倍。
   *    用 `btoa` 转 base64 更紧凑，但要先处理中文：`btoa` 只接受
   *    Latin-1，中文会抛 `InvalidCharacterError`。
   *
   * ② 所以先用 `TextEncoder` 转成字节，再逐字节拼成二进制字符串，
   *    最后 `btoa`。
   */
  const svgToDataUrl = useCallback((svg: string): string => {
    const bytes = new TextEncoder().encode(svg)
    let binary = ''
    /* 分块拼，避免 `String.fromCharCode(...bigArray)` 爆栈 */
    const chunk = 0x8000
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
    }
    return `data:image/svg+xml;base64,${btoa(binary)}`
  }, [])

  if (phase === 'loading') {
    return <div className="dcu-rd-center">
      <p className="dcu-rd-hint">{t('drawing.loading')}</p>
    </div>
  }

  if (phase === 'error') {
    return <div className="dcu-rd-center">
      <div className="dcu-rd-error" role="alert">{error}</div>
      <button type="button" className="dcu-rd-btn" onClick={() => { void load() }}>
        {t('drawing.retry')}
      </button>
    </div>
  }

  return <div className="dcu-rd" data-dcu-research-drawing="">
    <style>{STYLE}</style>

    <header className="dcu-rd-header">
      <h2>{t('drawing.title')}</h2>
      <div className="dcu-rd-tools">
        <input
          type="text"
          className="dcu-rd-search"
          placeholder={t('drawing.searchPlaceholder')}
          value={keyword}
          data-dcu-rd-search=""
          onChange={(event) => { setKeyword(event.target.value) }}
        />
        <span className="dcu-rd-count">
          {t('drawing.count')
            .replace('{n}', String(filtered.length))
            .replace('{total}', String(all.length))}
        </span>
      </div>
    </header>

    {filtered.length === 0
      ? <p className="dcu-rd-hint dcu-rd-empty">{t('drawing.empty')}</p>
      : <div className="dcu-rd-grid">
        {pageItems.map(item => <button
          key={item.id}
          type="button"
          className="dcu-rd-card"
          data-dcu-rd-card={item.id}
          title={item.title}
          onClick={() => { onOpen?.(item.id) }}
        >
          {/*
           * 缩略图：这里不放 SVG 源码，只放 id。
           * 真正的 data URL 在下面的 `CardThumb` 里按需生成 ——
           * 186 张一次性转 base64 会卡住主线程。
           */}
          <CardThumb id={item.id} toDataUrl={svgToDataUrl} placeholder={t('drawing.preview')} />
          <span className="dcu-rd-card-title">{item.title === '' ? `#${item.id}` : item.title}</span>
          <span className="dcu-rd-card-id">#{item.id}</span>
        </button>)}
      </div>}

    {totalPages > 1 && <nav className="dcu-rd-pager">
      <button type="button" className="dcu-rd-page-btn"
        disabled={safePage <= 1}
        onClick={() => { setPage(safePage - 1) }}>
        ‹
      </button>
      {pageNumbers(safePage, totalPages).map((value, index) =>
        value === 0
          ? <span key={`gap-${index}`} className="dcu-rd-gap">…</span>
          : <button
            key={value}
            type="button"
            className={value === safePage ? 'dcu-rd-page-btn dcu-rd-page-active' : 'dcu-rd-page-btn'}
            onClick={() => { setPage(value) }}
          >
            {value}
          </button>,
      )}
      <button type="button" className="dcu-rd-page-btn"
        disabled={safePage >= totalPages}
        onClick={() => { setPage(safePage + 1) }}>
        ›
      </button>
    </nav>}
  </div>
}

/**
 * 缩略图：只在本卡片可见时才去读 SVG 并转成 data URL。
 *
 * ## 为什么不一次性全读
 *
 * 一页 24 张，每张 15 KB、转 base64 后会更大。一次性全读要发 24 个
 * 请求 + 24 次 base64 编码，主线程会卡一下。
 *
 * 用 `IntersectionObserver` 让可见的才加载，滚到哪读到哪。
 */
function CardThumb({ id, toDataUrl, placeholder }: {
  id: string
  toDataUrl(svg: string): string
  placeholder: string
}) {
  const [url, setUrl] = useState('')
  const holder = useRef<HTMLSpanElement | null>(null)

  useEffect(() => {
    const element = holder.current
    if (element === null) return

    let cancelled = false

    const load = async (): Promise<void> => {
      try {
        const response = await fetch(
          `${CODEX_UI_API_ENDPOINTS.preferences}/drawings/item?id=${encodeURIComponent(id)}`,
        )
        const data = JSON.parse(await response.text()) as { ok?: boolean; svg?: string }
        if (cancelled) return
        if (data.ok === true && typeof data.svg === 'string') {
          setUrl(toDataUrl(data.svg))
        }
      } catch {
        /* 单张失败就显示占位，不影响整个列表 */
      }
    }

    /* 不支持 IntersectionObserver 就直接加载 */
    if (typeof IntersectionObserver === 'undefined') {
      void load()
      return () => { cancelled = true }
    }

    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue
        observer.disconnect()
        void load()
        return
      }
    }, { rootMargin: '200px' })

    observer.observe(element)

    return () => {
      cancelled = true
      observer.disconnect()
    }
  }, [id, toDataUrl])

  return <span className="dcu-rd-thumb" ref={holder}>
    {url === ''
      ? <span className="dcu-rd-thumb-empty">{placeholder}</span>
      : <img src={url} alt="" loading="lazy" draggable={false} />}
  </span>
}

/**
 * 页码序列：首页、末页、当前页附近几个，中间用 0 表示省略号。
 *
 *     [1, 0, 4, 5, 6, 0, 8]
 */
function pageNumbers(current: number, total: number): number[] {
  if (total <= 7) return Array.from({ length: total }, (_, index) => index + 1)

  const pages = new Set<number>([1, total, current])
  for (const delta of [-1, 1, -2, 2]) {
    const value = current + delta
    if (value >= 1 && value <= total) pages.add(value)
  }

  const sorted = [...pages].sort((a, b) => a - b)
  const result: number[] = []
  let previous = 0
  for (const value of sorted) {
    if (previous !== 0 && value - previous > 1) result.push(0)
    result.push(value)
    previous = value
  }
  return result
}

const STYLE = `
.dcu-rd{display:flex;flex-direction:column;gap:14px;padding:20px;max-width:1280px;margin:0 auto;width:100%}
.dcu-rd-center{display:flex;flex-direction:column;align-items:center;gap:14px;padding:48px 20px}

.dcu-rd-header{display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap;padding-bottom:10px;border-bottom:1px solid rgba(0,0,0,.08)}
.dcu-rd-header h2{margin:0;font-size:16px;font-weight:600}
.dcu-rd-tools{display:flex;align-items:center;gap:12px}
.dcu-rd-search{padding:7px 11px;border:1px solid rgba(0,0,0,.18);border-radius:6px;font-size:13px;background:transparent;color:inherit;outline:none;width:220px}
.dcu-rd-search:focus{border-color:#286aff}
.dcu-rd-count{font-size:12.5px;color:var(--dcu-ttv-slot-text,#6b7280);font-variant-numeric:tabular-nums;white-space:nowrap}

.dcu-rd-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:14px}
.dcu-rd-card{display:flex;flex-direction:column;gap:6px;padding:0;border:1px solid rgba(0,0,0,.1);border-radius:8px;background:transparent;color:inherit;cursor:pointer;overflow:hidden;text-align:left;transition:border-color .15s,box-shadow .15s}
.dcu-rd-card:hover{border-color:#286aff;box-shadow:0 4px 14px rgba(40,106,255,.12)}
.dcu-rd-thumb{display:flex;align-items:center;justify-content:center;aspect-ratio:4/3;background:#fff;border-bottom:1px solid rgba(0,0,0,.06);overflow:hidden}
.dcu-rd-thumb img{width:100%;height:100%;object-fit:contain;display:block}
.dcu-rd-thumb-empty{font-size:11.5px;color:#9ca3af}
.dcu-rd-card-title{padding:0 10px;font-size:12.5px;line-height:1.5;overflow:hidden;text-overflow:ellipsis;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;min-height:37px}
.dcu-rd-card-id{padding:0 10px 9px;font-size:11px;color:var(--dcu-ttv-slot-text,#9ca3af);font-variant-numeric:tabular-nums}

.dcu-rd-pager{display:flex;align-items:center;justify-content:center;gap:6px;padding-top:6px}
.dcu-rd-page-btn{min-width:32px;height:30px;padding:0 8px;border:1px solid rgba(0,0,0,.14);border-radius:6px;background:transparent;color:inherit;font-size:12.5px;cursor:pointer;font-variant-numeric:tabular-nums}
.dcu-rd-page-btn:hover:not(:disabled){background:rgba(0,0,0,.04)}
.dcu-rd-page-btn:disabled{opacity:.4;cursor:default}
.dcu-rd-page-active{background:#286aff;border-color:#286aff;color:#fff;font-weight:500}
.dcu-rd-gap{color:var(--dcu-ttv-slot-text,#9ca3af);font-size:12.5px;padding:0 2px}

.dcu-rd-hint{margin:0;font-size:12.5px;line-height:1.7;color:var(--dcu-ttv-slot-text,#6b7280)}
.dcu-rd-empty{padding:40px 0;text-align:center}
.dcu-rd-error{font-size:13px;color:#c00000;background:rgba(192,0,0,.06);border-left:3px solid #c00000;padding:9px 11px;border-radius:4px}
.dcu-rd-btn{padding:7px 15px;border:1px solid rgba(0,0,0,.16);border-radius:6px;background:transparent;color:inherit;font-size:13px;cursor:pointer}

@media (max-width:640px){
  .dcu-rd-grid{grid-template-columns:repeat(auto-fill,minmax(150px,1fr))}
  .dcu-rd-search{width:150px}
}

body[data-ds-dark-theme] .dcu-rd-header{border-bottom-color:rgba(255,255,255,.1)}
body[data-ds-dark-theme] .dcu-rd-search{border-color:rgba(255,255,255,.16)}
body[data-ds-dark-theme] .dcu-rd-card{border-color:rgba(255,255,255,.12)}
body[data-ds-dark-theme] .dcu-rd-thumb{background:#fff}
body[data-ds-dark-theme] .dcu-rd-page-btn{border-color:rgba(255,255,255,.16)}
body[data-ds-dark-theme] .dcu-rd-page-btn:hover:not(:disabled){background:rgba(255,255,255,.08)}
`
