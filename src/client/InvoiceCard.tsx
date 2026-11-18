/**
 * 发票卡片：列出所有发票 + 逐张下载。
 *
 * ## 界面
 *
 *     ┌──────────────────────────────────────────┐
 *     │ 下载发票                                  │
 *     │ ┌──────┬──────┬──────────┬──────────────┐│
 *     │ │ 年度 │ 金额 │ 状态     │ 操作         ││
 *     │ ├──────┼──────┼──────────┼──────────────┤│
 *     │ │ 2026 │ ¥40  │ 已开票   │ 下载▾        ││
 *     │ │ 2025 │ ¥40  │ 已开票   │ 下载▾        ││
 *     │ └──────┴──────┴──────────┴──────────────┘│
 *     └──────────────────────────────────────────┘
 *
 * 「下载▾」点开是小菜单：PDF / PNG 两种格式。
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { NS } from './locales.ts'
import { CODEX_UI_API_ENDPOINTS } from '../business-api.ts'

/** 一条发票。 */
type Invoice = {
  id: string
  year: string
  price: string
  head: string
  status: string
  item: string
  invoiceNo: string
  downloadUrl: string
}

type Phase = 'loading' | 'ready' | 'error'

export function InvoiceCard({ t }: { t: TranslateNS<typeof NS> }) {
  const [phase, setPhase] = useState<Phase>('loading')
  const [invoices, setInvoices] = useState<Invoice[]>([])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')
  const [message, setMessage] = useState('')

  /** 哪一行的格式菜单打开了。 */
  const [menuFor, setMenuFor] = useState('')

  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  const load = useCallback(async (): Promise<void> => {
    try {
      const response = await fetch(`${CODEX_UI_API_ENDPOINTS.preferences}/xjbt/invoices`)
      const data = JSON.parse(await response.text()) as {
        ok?: boolean
        error?: string
        invoices?: Invoice[]
      }
      if (!alive.current) return

      if (data.ok === true) {
        setInvoices(data.invoices ?? [])
        setPhase('ready')
        return
      }
      setError(data.error ?? t('continueEdu.loadFailed'))
      setPhase('error')
    } catch (cause) {
      if (!alive.current) return
      setError(cause instanceof Error ? cause.message : t('continueEdu.loadFailed'))
      setPhase('error')
    }
  }, [t])

  useEffect(() => {
    void load()
  }, [load])

  /** 点外面关菜单。 */
  useEffect(() => {
    if (menuFor === '') return
    const onPointerDown = (): void => { setMenuFor('') }
    document.addEventListener('mousedown', onPointerDown)
    return () => { document.removeEventListener('mousedown', onPointerDown) }
  }, [menuFor])

  const download = useCallback(async (invoice: Invoice, format: 'pdf' | 'png'): Promise<void> => {
    setMenuFor('')
    setBusy(invoice.id)
    setMessage('')
    setError('')

    try {
      const response = await fetch(`${CODEX_UI_API_ENDPOINTS.preferences}/xjbt/invoice-download`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ downloadUrl: invoice.downloadUrl, format }),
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
      const count = data.files?.length ?? 0
      setMessage(t('continueEdu.downloadDone')
        .replace('{count}', String(count))
        .replace('{dir}', data.directory ?? ''))
    } catch (cause) {
      if (!alive.current) return
      setError(cause instanceof Error ? cause.message : t('continueEdu.downloadFailed'))
    } finally {
      if (alive.current) setBusy('')
    }
  }, [t])

  return <section className="dcu-ce-card dcu-ce-wide">
    <style>{STYLE}</style>

    <h3>{t('continueEdu.invoiceTitle')}</h3>

    {phase === 'loading' && <p className="dcu-ce-hint">{t('continueEdu.loadingInvoices')}</p>}

    {phase === 'error' && <>
      <div className="dcu-ce-error" role="alert">{error}</div>
      <button type="button" className="dcu-ce-btn" onClick={() => { void load() }}>
        {t('continueEdu.retry')}
      </button>
    </>}

    {phase === 'ready' && (invoices.length === 0
      ? <p className="dcu-ce-hint">{t('continueEdu.noInvoice')}</p>
      : <table className="dcu-ce-table dcu-inv">
        <thead>
          <tr>
            <th>{t('continueEdu.year')}</th>
            <th>{t('continueEdu.invoiceAmount')}</th>
            <th>{t('continueEdu.invoiceStatus')}</th>
            <th>{t('continueEdu.invoiceOps')}</th>
          </tr>
        </thead>
        <tbody>
          {invoices.map(invoice => <tr key={invoice.id}>
            <td>{invoice.year}</td>
            <td>¥{invoice.price}</td>
            <td><span className="dcu-inv-ok">{invoice.status}</span></td>
            <td className="dcu-inv-ops">
              <div className="dcu-inv-menu-wrap"
                onMouseDown={event => { event.stopPropagation() }}>
                <button type="button" className="dcu-ce-link"
                  disabled={busy === invoice.id}
                  data-dcu-ce-invoice={invoice.id}
                  onClick={() => { setMenuFor(current => current === invoice.id ? '' : invoice.id) }}>
                  {busy === invoice.id ? t('continueEdu.downloading') : t('continueEdu.downloadWithFormat')}
                </button>

                {menuFor === invoice.id && <div className="dcu-inv-menu">
                  <button type="button" onClick={() => { void download(invoice, 'pdf') }}>
                    PDF
                  </button>
                  <button type="button" onClick={() => { void download(invoice, 'png') }}>
                    PNG
                  </button>
                </div>}
              </div>
            </td>
          </tr>)}
        </tbody>
      </table>)}

    {message !== '' && <div className="dcu-ce-done" role="status">{message}</div>}
  </section>
}

const STYLE = `
.dcu-inv td,.dcu-inv th{font-variant-numeric:tabular-nums}
.dcu-inv-ok{color:#146c2e;font-size:12px}
.dcu-inv-ops{white-space:nowrap}
.dcu-inv-menu-wrap{position:relative;display:inline-block}
.dcu-inv-menu{position:absolute;top:calc(100% + 4px);right:0;z-index:30;min-width:80px;
  background:var(--dcu-ttv-slot-bg,#fff);border:1px solid rgba(0,0,0,.14);border-radius:6px;
  box-shadow:0 8px 24px rgba(0,0,0,.14);padding:4px;display:flex;flex-direction:column}
.dcu-inv-menu button{border:none;background:none;color:inherit;text-align:left;padding:7px 12px;
  font-size:12.5px;cursor:pointer;border-radius:4px}
.dcu-inv-menu button:hover{background:rgba(0,0,0,.05)}
body[data-ds-dark-theme] .dcu-inv-menu{background:#1f2430;border-color:rgba(255,255,255,.16)}
body[data-ds-dark-theme] .dcu-inv-menu button:hover{background:rgba(255,255,255,.08)}
`
