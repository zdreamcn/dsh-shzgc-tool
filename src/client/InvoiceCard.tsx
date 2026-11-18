/**
 * 下载发票：年份多选弹窗。
 *
 * ## 交互（和「下载证书」保持一致）
 *
 * 点「下载发票」→ 弹出浮层：
 *
 *     ┌─────────────────────────┐
 *     │ 选择年度                 │
 *     │ ☐ 全部                  │
 *     │ ☐ 2026  ☐ 2025  ☐ 2024  │
 *     │ ☐ 2023  ☐ 2022          │
 *     │ ─────────────────────── │
 *     │ 文件会保存到系统的「下载」文件夹。│
 *     │           [取消] [下载]  │
 *     └─────────────────────────┘
 *
 * ## 只有 PDF
 *
 * 用户要求「只选年份，固定 PDF」。服务端其实也能出 PNG，
 * 但界面上不暴露 —— 少一个选择，老师少想一件事。
 *
 * ## 一次下多年份
 *
 * Host 那边按 `items` 逐个下载。每个 PDF 约 150 KB，
 * 五个年份也就 750 KB，不用担心。
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { NS } from './locales.ts'
import { CODEX_UI_API_ENDPOINTS } from '../business-api.ts'

/** 一条发票（列表接口的字段）。 */
type InvoiceRow = {
  id: string
  year: string
  price: string
  head: string
  status: string
  item: string
  invoiceNo: string
  downloadUrl: string
}

export function InvoiceCard({ t }: { t: TranslateNS<typeof NS> }) {
  const [invoices, setInvoices] = useState<InvoiceRow[]>([])
  const [loadError, setLoadError] = useState('')
  const [loaded, setLoaded] = useState(false)

  /* 弹窗 */
  const [open, setOpen] = useState(false)
  const [selected, setSelected] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')

  const boxRef = useRef<HTMLDivElement | null>(null)

  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  /** 拉列表（进页面时一次）。 */
  const load = useCallback(async (): Promise<void> => {
    try {
      const response = await fetch(`${CODEX_UI_API_ENDPOINTS.preferences}/xjbt/invoices`)
      const data = JSON.parse(await response.text()) as {
        ok?: boolean
        error?: string
        invoices?: InvoiceRow[]
      }
      if (!alive.current) return

      if (data.ok === true) {
        setInvoices(data.invoices ?? [])
        setLoadError('')
      } else {
        setLoadError(data.error ?? t('continueEdu.loadFailed'))
      }
      setLoaded(true)
    } catch (cause) {
      if (!alive.current) return
      setLoadError(cause instanceof Error ? cause.message : t('continueEdu.loadFailed'))
      setLoaded(true)
    }
  }, [t])

  useEffect(() => {
    void load()
  }, [load])

  /* 打开时清空选择（和证书一致：不预选） */
  useEffect(() => {
    if (open) {
      setSelected([])
      setMessage('')
      setError('')
    }
  }, [open])

  /* 点外面关闭 */
  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: MouseEvent): void => {
      const box = boxRef.current
      if (box === null) return
      if (box.contains(event.target as Node)) return
      setOpen(false)
    }
    document.addEventListener('mousedown', onPointerDown)
    return () => { document.removeEventListener('mousedown', onPointerDown) }
  }, [open])

  const allSelected = invoices.length > 0 && selected.length === invoices.length

  const toggleAll = useCallback((): void => {
    setSelected(allSelected ? [] : invoices.map(invoice => invoice.year))
  }, [allSelected, invoices])

  const toggleYear = useCallback((year: string): void => {
    setSelected(current => current.includes(year)
      ? current.filter(item => item !== year)
      : [...current, year])
  }, [])

  /** 下载选中年份的发票。 */
  const download = useCallback(async (): Promise<void> => {
    if (selected.length === 0) {
      setError(t('continueEdu.selectAtLeastOne'))
      return
    }
    setBusy(true)
    setError('')
    setMessage('')

    try {
      const targets = invoices.filter(invoice => selected.includes(invoice.year))

      const response = await fetch(`${CODEX_UI_API_ENDPOINTS.preferences}/xjbt/invoice-download`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          items: targets.map(invoice => ({
            downloadUrl: invoice.downloadUrl,
            year: invoice.year,
          })),
        }),
      })
      const data = JSON.parse(await response.text()) as {
        ok?: boolean
        error?: string
        directory?: string
        files?: { path: string; bytes: number }[]
      }
      if (!alive.current) return

      if (data.ok !== true) {
        setError(data.error ?? t('continueEdu.downloadFailed'))
        return
      }
      setMessage(t('continueEdu.downloadDone')
        .replace('{count}', String(data.files?.length ?? 0))
        .replace('{dir}', data.directory ?? ''))
    } catch (cause) {
      if (!alive.current) return
      setError(cause instanceof Error ? cause.message : t('continueEdu.downloadFailed'))
    } finally {
      if (alive.current) setBusy(false)
    }
  }, [invoices, selected, t])

  return <section className="dcu-ce-card dcu-ce-wide">
    <style>{STYLE}</style>

    <h3>{t('continueEdu.invoiceTitle')}</h3>

    {!loaded && <p className="dcu-ce-hint">{t('continueEdu.loadingInvoices')}</p>}

    {loaded && loadError !== '' && <div className="dcu-ce-error" role="alert">{loadError}</div>}

    {loaded && loadError === '' && <p className="dcu-ce-hint">
      {invoices.length === 0
        ? t('continueEdu.noInvoice')
        : t('continueEdu.invoiceSummary')
          .replace('{count}', String(invoices.length))
          .replace('{total}', invoices
            .reduce((sum, item) => sum + Number(item.price === '' ? 0 : item.price), 0)
            .toFixed(2))}
    </p>}

    {loaded && loadError === '' && invoices.length > 0 && <div className="dcu-ce-picker">
      <button type="button" className="dcu-ce-btn dcu-ce-primary" data-dcu-ce-invoice-open=""
        onClick={() => { setOpen(value => !value) }}>
        {t('continueEdu.downloadInvoice')}
      </button>

      {open && <div className="dcu-ce-pop" ref={boxRef} role="dialog" aria-modal="false">
        <h4>{t('continueEdu.chooseYears')}</h4>

        <label className="dcu-ce-check dcu-ce-check-all">
          <input type="checkbox" checked={allSelected} onChange={toggleAll} />
          <span>{t('continueEdu.selectAll')}</span>
        </label>

        <div className="dcu-ce-years">
          {invoices.map(invoice => <label key={invoice.id} className="dcu-ce-check">
            <input
              type="checkbox"
              checked={selected.includes(invoice.year)}
              data-dcu-ce-invoice-year={invoice.year}
              onChange={() => { toggleYear(invoice.year) }}
            />
            <span>{invoice.year}</span>
          </label>)}
        </div>

        <p className="dcu-ce-dir-note">{t('continueEdu.savedToDownloads')}</p>

        {error !== '' && <div className="dcu-ce-error" role="alert">{error}</div>}
        {message !== '' && <div className="dcu-ce-done" role="status">{message}</div>}

        <div className="dcu-ce-actions">
          <button type="button" className="dcu-ce-btn" disabled={busy}
            onClick={() => { setOpen(false) }}>
            {t('continueEdu.cancel')}
          </button>
          <button type="button" className="dcu-ce-btn dcu-ce-primary" data-dcu-ce-invoice-download=""
            disabled={busy}
            onClick={() => { void download() }}>
            {busy ? t('continueEdu.downloading') : t('continueEdu.download')}
          </button>
        </div>
      </div>}
    </div>}
  </section>
}

const STYLE = `
.dcu-ce-picker{position:relative;display:inline-block}
.dcu-ce-pop{position:absolute;top:calc(100% + 8px);left:0;z-index:40;min-width:300px;max-width:360px;
  background:var(--dcu-ttv-slot-bg,#fff);border:1px solid rgba(0,0,0,.14);border-radius:8px;
  box-shadow:0 10px 32px rgba(0,0,0,.16);padding:14px;display:flex;flex-direction:column;gap:10px}
.dcu-ce-pop h4{margin:0;font-size:13px;font-weight:600}
.dcu-ce-check{display:flex;align-items:center;gap:7px;font-size:13px;cursor:pointer;user-select:none}
.dcu-ce-check input{width:15px;height:15px;cursor:pointer;margin:0}
.dcu-ce-check-all{padding-bottom:8px;border-bottom:1px solid rgba(0,0,0,.08);font-weight:500}
.dcu-ce-years{display:grid;grid-template-columns:repeat(auto-fill,minmax(78px,1fr));gap:7px 10px}
.dcu-ce-dir-note{margin:0;font-size:11.5px;line-height:1.6;padding-top:6px;border-top:1px solid rgba(0,0,0,.08);color:var(--dcu-ttv-slot-text,#6b7280)}
.dcu-ce-done{font-size:12px;color:#146c2e;background:rgba(20,108,46,.08);padding:7px 9px;border-radius:4px;line-height:1.6}
.dcu-ce-actions{display:flex;justify-content:flex-end;gap:8px;padding-top:4px}
body[data-ds-dark-theme] .dcu-ce-pop{background:#1f2430;border-color:rgba(255,255,255,.16)}
body[data-ds-dark-theme] .dcu-ce-check-all,
body[data-ds-dark-theme] .dcu-ce-dir-note{border-color:rgba(255,255,255,.1)}
`
