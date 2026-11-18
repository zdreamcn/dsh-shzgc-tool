/**
 * 下载证书：年份多选弹窗。
 *
 * ## 交互
 *
 * 点「下载证书」→ 弹出浮层：
 *
 *     ┌─────────────────────────┐
 *     │ 选择年度                 │
 *     │ ☑ 全部                  │
 *     │ ☑ 2026  ☑ 2025  ☑ 2024  │
 *     │ ☑ 2023  ☑ 2022          │
 *     │                         │
 *     │ [选目录]  [取消] [下载]  │
 *     └─────────────────────────┘
 *
 * 下载完显示「已保存到 xxx 目录，共 N 个文件」。
 *
 * ## 为什么自己画浮层而不是用组件的 Popconfirm
 *
 * 「继续教育」是个整页视图（不是表格里的一格），用 Popconfirm 需要
 * 找一个锚点元素并处理定位 —— 自己画一个居中的浮层更简单也更稳，
 * 而且能放复选框组。
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { NS } from './locales.ts'
import { CODEX_UI_API_ENDPOINTS } from '../business-api.ts'

/** 下载结果。 */
type DownloadResult = {
  ok?: boolean
  error?: string
  code?: string
  directory?: string
  files?: { year: number; path: string; bytes: number }[]
}

export function CertificatePicker({
  t,
  years,
}: {
  t: TranslateNS<typeof NS>
  /** 可选年份（来自年度学时表）。 */
  years: readonly string[]
}) {
  const [open, setOpen] = useState(false)
  const [selected, setSelected] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')

  /** 选中的输出目录（空 = 用默认目录）。 */
  const [directory, setDirectory] = useState('')

  const boxRef = useRef<HTMLDivElement | null>(null)

  /* 打开时默认全选 */
  useEffect(() => {
    if (open) {
      setSelected([...years])
      setMessage('')
      setError('')
    }
  }, [open, years])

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

  const allSelected = years.length > 0 && selected.length === years.length

  const toggleAll = useCallback((): void => {
    setSelected(allSelected ? [] : [...years])
  }, [allSelected, years])

  const toggleYear = useCallback((year: string): void => {
    setSelected((current) => current.includes(year)
      ? current.filter(item => item !== year)
      : [...current, year])
  }, [])

  /** 选输出目录。 */
  const chooseDirectory = useCallback(async (): Promise<void> => {
    try {
      const response = await fetch(`${CODEX_UI_API_ENDPOINTS.preferences}/pick-directory`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title: t('continueEdu.pickDirectory') }),
      })
      const data = JSON.parse(await response.text()) as { ok?: boolean; directory?: string }
      if (data.ok === true && typeof data.directory === 'string' && data.directory !== '') {
        setDirectory(data.directory)
      }
    } catch {
      /* 用户取消或接口不可用 —— 保持默认目录 */
    }
  }, [t])

  /** 下载。 */
  const download = useCallback(async (): Promise<void> => {
    if (selected.length === 0) {
      setError(t('continueEdu.selectAtLeastOne'))
      return
    }
    setBusy(true)
    setError('')
    setMessage('')

    try {
      const response = await fetch(`${CODEX_UI_API_ENDPOINTS.preferences}/xjbt/certificate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          years: selected.map(Number),
          ...(directory === '' ? {} : { directory }),
        }),
      })
      const data = JSON.parse(await response.text()) as DownloadResult

      if (data.ok !== true) {
        setError(data.error ?? t('continueEdu.downloadFailed'))
        if (data.code === 'need-login') setOpen(false)
        return
      }

      const count = data.files?.length ?? 0
      setMessage(t('continueEdu.downloadDone')
        .replace('{count}', String(count))
        .replace('{dir}', data.directory ?? ''))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('continueEdu.downloadFailed'))
    } finally {
      setBusy(false)
    }
  }, [directory, selected, t])

  return <div className="dcu-ce-picker">
    <style>{PICKER_STYLE}</style>

    <button type="button" className="dcu-ce-btn dcu-ce-primary" data-dcu-ce-cert-open=""
      onClick={() => { setOpen(value => !value) }}>
      {t('continueEdu.downloadCertificate')}
    </button>

    {open && <div className="dcu-ce-pop" ref={boxRef} role="dialog" aria-modal="false">
      <h4>{t('continueEdu.chooseYears')}</h4>

      <label className="dcu-ce-check dcu-ce-check-all">
        <input type="checkbox" checked={allSelected} onChange={toggleAll} />
        <span>{t('continueEdu.selectAll')}</span>
      </label>

      <div className="dcu-ce-years">
        {years.map(year => <label key={year} className="dcu-ce-check">
          <input
            type="checkbox"
            checked={selected.includes(year)}
            data-dcu-ce-year={year}
            onChange={() => { toggleYear(year) }}
          />
          <span>{year}</span>
        </label>)}
      </div>

      <div className="dcu-ce-dir">
        <span className="dcu-ce-dir-path" title={directory}>
          {directory === '' ? t('continueEdu.defaultDirectory') : directory}
        </span>
        <button type="button" className="dcu-ce-link" onClick={() => { void chooseDirectory() }}>
          {t('continueEdu.changeDirectory')}
        </button>
      </div>

      {error !== '' && <div className="dcu-ce-error" role="alert">{error}</div>}
      {message !== '' && <div className="dcu-ce-done" role="status">{message}</div>}

      <div className="dcu-ce-actions">
        <button type="button" className="dcu-ce-btn" disabled={busy}
          onClick={() => { setOpen(false) }}>
          {t('continueEdu.cancel')}
        </button>
        <button type="button" className="dcu-ce-btn dcu-ce-primary" data-dcu-ce-cert-download=""
          disabled={busy}
          onClick={() => { void download() }}>
          {busy ? t('continueEdu.downloading') : t('continueEdu.download')}
        </button>
      </div>
    </div>}
  </div>
}

const PICKER_STYLE = `
.dcu-ce-picker{position:relative;display:inline-block}
.dcu-ce-pop{position:absolute;top:calc(100% + 8px);left:0;z-index:40;min-width:300px;max-width:360px;
  background:var(--dcu-ttv-slot-bg,#fff);border:1px solid rgba(0,0,0,.14);border-radius:8px;
  box-shadow:0 10px 32px rgba(0,0,0,.16);padding:14px;display:flex;flex-direction:column;gap:10px}
.dcu-ce-pop h4{margin:0;font-size:13px;font-weight:600}
.dcu-ce-check{display:flex;align-items:center;gap:7px;font-size:13px;cursor:pointer;user-select:none}
.dcu-ce-check input{width:15px;height:15px;cursor:pointer;margin:0}
.dcu-ce-check-all{padding-bottom:8px;border-bottom:1px solid rgba(0,0,0,.08);font-weight:500}
.dcu-ce-years{display:grid;grid-template-columns:repeat(auto-fill,minmax(78px,1fr));gap:7px 10px}
.dcu-ce-dir{display:flex;align-items:center;gap:8px;font-size:11.5px;padding-top:4px;border-top:1px solid rgba(0,0,0,.08)}
.dcu-ce-dir-path{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dcu-ttv-slot-text,#6b7280)}
.dcu-ce-done{font-size:12px;color:#146c2e;background:rgba(20,108,46,.08);padding:7px 9px;border-radius:4px;line-height:1.6}
.dcu-ce-actions{display:flex;justify-content:flex-end;gap:8px;padding-top:4px}
body[data-ds-dark-theme] .dcu-ce-pop{background:#1f2430;border-color:rgba(255,255,255,.16)}
body[data-ds-dark-theme] .dcu-ce-check-all,
body[data-ds-dark-theme] .dcu-ce-dir{border-color:rgba(255,255,255,.1)}
`

