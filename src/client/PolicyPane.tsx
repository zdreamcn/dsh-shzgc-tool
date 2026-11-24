/**
 * 政策文件（通知公告）。
 *
 * ## 界面
 *
 *     ┌──────────────────────────────────────────────────┐
 *     │ 中共中央、国务院印发《教育强国建设规划纲要…》     │
 *     │ 通知公告 · 2025-10-13                            │
 *     ├──────────────────────────────────────────────────┤
 *     │ 教育部等九部门关于加快推进教育数字化的意见         │
 *     │ 通知公告 · 2025-10-13                            │
 *     ├──────────────────────────────────────────────────┤
 *     │                        ‹ 1 / 1 ›  共 14 条       │
 *     └──────────────────────────────────────────────────┘
 *            ↓ 点一条
 *     ┌──────────────────────────────────────────────────┐
 *     │ 中共中央、国务院印发《教育强国建设规划纲要…》 [×] │
 *     ├──────────────────────────────────────────────────┤
 *     │ 通知公告 · 2025-10-13 · 来源：教育部              │
 *     ├──────────────────────────────────────────────────┤
 *     │ 近日，中共中央、国务院印发了《教育强国建设规划…》 │
 *     │                                                  │
 *     │ 　　《纲要》坚持以习近平新时代中国特色社会主义思想 │
 *     │ 为指导，深入贯彻党的二十大和二十届…              │
 *     └──────────────────────────────────────────────────┘
 *
 * ## 为什么用「列表 + 弹窗」而不是表格
 *
 * 政策文件只有 14 条，而且标题很长（三四十字）——
 * 表格会把标题挤成两行还看不全。列表每行一条，标题能显示完整。
 *
 * ## 正文是 HTML
 *
 * Host 已经净化过（去 style / class / on*），只留 `p` / `strong` /
 * `ul` / `table` 这些结构性标签。前端用 `dangerouslySetInnerHTML`
 * 渲染 —— 净化在 Host 做，前端不再二次处理。
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { NS } from './locales.ts'
import { CODEX_UI_API_ENDPOINTS } from '../business-api.ts'

/** 一条政策文件。 */
type Policy = {
  id: string
  xwbt: string
  lmmc?: string
  fbrq?: string
  xwly?: string
  tzlj?: string
  /** 净化后的 HTML。 */
  xwnr?: string
}

const PAGE_SIZE = 20

export function PolicyPane({ t }: { t: TranslateNS<typeof NS> }) {
  const [list, setList] = useState<Policy[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [phase, setPhase] = useState<'loading' | 'ready' | 'error'>('loading')
  const [error, setError] = useState('')

  /** 详情弹窗。 */
  const [detail, setDetail] = useState<Policy | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)

  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  /* ---- 拉列表 ---- */
  useEffect(() => {
    let cancelled = false
    setPhase('loading')
    void (async () => {
      try {
        const response = await fetch(`${CODEX_UI_API_ENDPOINTS.preferences}/cvae/policies`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ page, pageSize: PAGE_SIZE }),
        })
        const data = JSON.parse(await response.text()) as {
          ok?: boolean
          error?: string
          total?: number
          list?: Policy[]
        }
        if (cancelled) return
        if (data.ok !== true) {
          setError(data.error ?? t('policy.loadFailed'))
          setPhase('error')
          return
        }
        setList(data.list ?? [])
        setTotal(data.total ?? 0)
        setPhase('ready')
      } catch (cause) {
        if (cancelled) return
        setError(cause instanceof Error ? cause.message : t('policy.loadFailed'))
        setPhase('error')
      }
    })()
    return () => { cancelled = true }
  }, [page, t])

  /** 打开详情（拉全文）。 */
  const openDetail = useCallback(async (item: Policy): Promise<void> => {
    /* 先用列表数据开弹窗，全文回来再补 —— 避免点了没反应 */
    setDetail(item)
    setDetailLoading(true)
    try {
      const response = await fetch(
        `${CODEX_UI_API_ENDPOINTS.preferences}/cvae/policy?id=${encodeURIComponent(item.id)}`,
      )
      const data = JSON.parse(await response.text()) as { ok?: boolean, policy?: Policy }
      if (!alive.current) return
      if (data.ok === true && data.policy !== undefined) setDetail(data.policy)
    } catch {
      /* 保持列表里的数据（至少能看到摘要） */
    } finally {
      if (alive.current) setDetailLoading(false)
    }
  }, [])

  /** 日期只取前 10 位（`2025-10-13 00:00:00` → `2025-10-13`）。 */
  const day = (value: string | undefined): string =>
    (value ?? '').slice(0, 10)

  return <div className="dcu-pol" data-dcu-policy="">
    <style>{STYLE}</style>

    {phase === 'error'
      ? <div className="dcu-pol-error" role="alert">{error}</div>
      : <>
        <div className="dcu-pol-scroll">
          {phase === 'loading' && list.length === 0
            ? <p className="dcu-pol-hint">{t('policy.loading')}</p>
            : list.map(item => <button
              key={item.id}
              type="button"
              className="dcu-pol-item"
              data-dcu-pol-item={item.id}
              onClick={() => { void openDetail(item) }}
            >
              <span className="dcu-pol-title">{item.xwbt}</span>
              <span className="dcu-pol-meta">
                {item.lmmc ?? t('policy.column')}
                {' · '}
                {day(item.fbrq)}
                {item.xwly !== undefined && item.xwly !== '' && item.xwly !== '00' && item.xwly !== '22'
                  ? ` · ${item.xwly}`
                  : ''}
              </span>
            </button>)}
        </div>

        <div className="dcu-pol-footer">
          <span className="dcu-pol-total">{t('policy.total').replace('{n}', String(total))}</span>
          <div className="dcu-pol-pager">
            <button type="button" disabled={page <= 1}
              onClick={() => { setPage(current => Math.max(1, current - 1)) }}>‹</button>
            <span>{page} / {Math.max(1, Math.ceil(total / PAGE_SIZE))}</span>
            <button type="button" disabled={page >= Math.ceil(total / PAGE_SIZE)}
              onClick={() => { setPage(current => current + 1) }}>›</button>
          </div>
        </div>
      </>}

    {/* 详情弹窗 */}
    {detail !== null && <div className="dcu-pol-mask" role="dialog" aria-modal="true"
      onMouseDown={event => {
        if (event.target === event.currentTarget) setDetail(null)
      }}>
      <div className="dcu-pol-panel">
        <header className="dcu-pol-panel-head">
          <h3>{detail.xwbt}</h3>
          <button type="button" className="dcu-pol-close"
            onClick={() => { setDetail(null) }}>×</button>
        </header>

        <div className="dcu-pol-panel-meta">
          {detail.lmmc ?? t('policy.column')}
          {' · '}
          {day(detail.fbrq)}
          {detail.xwly !== undefined && detail.xwly !== '' && detail.xwly !== '00' && detail.xwly !== '22'
            ? ` · ${detail.xwly}`
            : ''}
        </div>

        <div className="dcu-pol-panel-body">
          {detailLoading && <p className="dcu-pol-hint">{t('policy.loadingFull')}</p>}
          {/*
           * 正文：Host 已经净化过（去 style/class/on*），只留结构性标签。
           */}
          {detail.xwnr !== undefined && detail.xwnr !== ''
            ? <div
              className="dcu-pol-content"
              data-dcu-pol-content=""
              /* eslint-disable-next-line react/no-danger */
              dangerouslySetInnerHTML={{ __html: detail.xwnr }}
            />
            : detailLoading
              ? null
              : <p className="dcu-pol-hint">{t('policy.empty')}</p>}
        </div>

        <footer className="dcu-pol-panel-foot">
          {detail.tzlj !== undefined && detail.tzlj !== '' && <a
            className="dcu-pol-btn"
            href={detail.tzlj}
            target="_blank"
            rel="noopener noreferrer"
          >
            {t('policy.openSource')}
          </a>}
          <button type="button" className="dcu-pol-btn" onClick={() => { setDetail(null) }}>
            {t('policy.close')}
          </button>
        </footer>
      </div>
    </div>}
  </div>
}

const STYLE = `
.dcu-pol{display:flex;flex-direction:column;height:100%;min-height:0;padding:16px 20px;gap:12px}

/* ---- 列表 ---- */
.dcu-pol-scroll{flex:1;min-height:0;overflow-y:auto;display:flex;flex-direction:column;gap:2px}
.dcu-pol-item{display:flex;flex-direction:column;gap:4px;padding:11px 12px;border:none;border-radius:8px;background:transparent;color:inherit;text-align:left;cursor:pointer;font:inherit;transition:background .12s}
.dcu-pol-item:hover{background:rgba(22,163,74,.07)}
.dcu-pol-title{font-size:13.5px;font-weight:500;line-height:1.6}
.dcu-pol-meta{font-size:11.5px;color:var(--dcu-ttv-slot-text,#9ca3af)}

/* ---- 底栏 ---- */
.dcu-pol-footer{display:flex;align-items:center;gap:12px;flex:none;font-size:12px}
.dcu-pol-total{color:var(--dcu-ttv-slot-text,#6b7280)}
.dcu-pol-pager{margin-left:auto;display:flex;align-items:center;gap:8px}
.dcu-pol-pager button{width:28px;height:26px;border:1px solid rgba(0,0,0,.14);border-radius:6px;background:transparent;color:inherit;cursor:pointer}
.dcu-pol-pager button:hover:not(:disabled){background:rgba(0,0,0,.05)}
.dcu-pol-pager button:disabled{opacity:.35;cursor:default}
.dcu-pol-pager span{font-variant-numeric:tabular-nums}

/* ---- 提示 / 错误 ---- */
.dcu-pol-hint{margin:0;font-size:12.5px;color:var(--dcu-ttv-slot-text,#9ca3af);padding:8px 0}
.dcu-pol-error{font-size:12.5px;color:#c00000;background:rgba(192,0,0,.06);border-left:3px solid #c00000;padding:9px 11px;border-radius:4px}

/* ---- 详情弹窗 ---- */
.dcu-pol-mask{position:fixed;inset:0;z-index:99800;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.34);padding:24px}
.dcu-pol-panel{width:100%;max-width:760px;max-height:88vh;display:flex;flex-direction:column;border-radius:12px;background:var(--dcu-pol-bg,#fff);box-shadow:0 18px 48px rgba(0,0,0,.22);overflow:hidden}
.dcu-pol-panel-head{display:flex;align-items:flex-start;gap:10px;padding:14px 16px 8px;flex:none}
.dcu-pol-panel-head h3{margin:0;font-size:15px;font-weight:600;line-height:1.55;flex:1}
.dcu-pol-close{flex:none;width:26px;height:26px;border:none;border-radius:6px;background:transparent;color:inherit;font-size:18px;line-height:1;cursor:pointer}
.dcu-pol-close:hover{background:rgba(0,0,0,.06)}
.dcu-pol-panel-meta{padding:0 16px 10px;font-size:11.5px;color:var(--dcu-ttv-slot-text,#9ca3af);border-bottom:1px solid rgba(0,0,0,.08);flex:none}
.dcu-pol-panel-body{padding:14px 18px;overflow-y:auto;flex:1;min-height:0}

/* ---- 正文排版 ---- */
.dcu-pol-content{font-size:13.5px;line-height:2;word-break:break-word;user-select:text;cursor:text}
.dcu-pol-content p{margin:0 0 12px}
.dcu-pol-content p:last-child{margin-bottom:0}
.dcu-pol-content h4{margin:16px 0 8px;font-size:14px;font-weight:600}
.dcu-pol-content strong,.dcu-pol-content b{font-weight:600}
.dcu-pol-content ul,.dcu-pol-content ol{margin:0 0 12px;padding-left:24px}
.dcu-pol-content li{margin-bottom:4px}
.dcu-pol-content table{border-collapse:collapse;width:100%;margin:0 0 12px;font-size:12.5px}
.dcu-pol-content td,.dcu-pol-content th{border:1px solid rgba(0,0,0,.13);padding:6px 9px;text-align:left}
.dcu-pol-content th{background:rgba(0,0,0,.03);font-weight:600}
.dcu-pol-content a{color:#286aff;text-decoration:none}
.dcu-pol-content a:hover{text-decoration:underline}

/* ---- 弹窗底部 ---- */
.dcu-pol-panel-foot{display:flex;align-items:center;gap:10px;padding:11px 16px;border-top:1px solid rgba(0,0,0,.08);flex:none}
.dcu-pol-btn{padding:5px 14px;border:1px solid rgba(0,0,0,.16);border-radius:6px;background:transparent;color:inherit;font-size:12.5px;cursor:pointer;text-decoration:none;display:inline-flex;align-items:center;font:inherit}
.dcu-pol-btn:hover{background:rgba(0,0,0,.04)}
.dcu-pol-panel-foot .dcu-pol-btn:last-child{margin-left:auto}

body[data-ds-dark-theme] .dcu-pol-panel{--dcu-pol-bg:#1e1f22}
body[data-ds-dark-theme] .dcu-pol-item:hover{background:rgba(22,163,74,.14)}
body[data-ds-dark-theme] .dcu-pol-pager button,body[data-ds-dark-theme] .dcu-pol-btn{border-color:rgba(255,255,255,.16)}
body[data-ds-dark-theme] .dcu-pol-pager button:hover:not(:disabled),body[data-ds-dark-theme] .dcu-pol-btn:hover,body[data-ds-dark-theme] .dcu-pol-close:hover{background:rgba(255,255,255,.08)}
body[data-ds-dark-theme] .dcu-pol-panel-meta,body[data-ds-dark-theme] .dcu-pol-panel-foot{border-color:rgba(255,255,255,.1)}
body[data-ds-dark-theme] .dcu-pol-content td,body[data-ds-dark-theme] .dcu-pol-content th{border-color:rgba(255,255,255,.14)}
body[data-ds-dark-theme] .dcu-pol-content th{background:rgba(255,255,255,.05)}
`
