/**
 * 继续教育 —— 打开继续教育平台，并自动注入辅助脚本。
 *
 * ## 老师看到的流程
 *
 *     点「继续教育」
 *        ↓
 *     页面显示「正在打开浏览器…」
 *        ↓
 *     本机 Edge 弹出，打开继续教育登录页
 *        ↓
 *     老师自己输账号密码
 *        ↓
 *     登录后进课程页，脚本自动生效
 *
 * ## 为什么不用油猴
 *
 * 油猴本身也是往页面注入代码。我们直接用浏览器的调试协议注入，
 * 效果一样但不用分发扩展、不受油猴版本 UI 变化影响。
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { NS } from './locales.ts'
import { CODEX_UI_API_ENDPOINTS } from '../business-api.ts'

/** 继续教育平台登录页。 */
const LOGIN_URL = 'https://jxjy.xjbthrss.cn/'

type State = 'idle' | 'opening' | 'opened' | 'error'

export function ContinueEduView({ t }: { t: TranslateNS<typeof NS> }) {
  const [state, setState] = useState<State>('idle')
  const [error, setError] = useState('')
  const [browser, setBrowser] = useState('')
  /** 没找到浏览器时给个下载链接。 */
  const [downloadUrl, setDownloadUrl] = useState('')
  const alive = useRef(true)

  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  const open = useCallback(async (): Promise<void> => {
    setState('opening')
    setError('')
    setDownloadUrl('')
    try {
      const response = await fetch(
        `${CODEX_UI_API_ENDPOINTS.preferences}/xjbt/continue-edu`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ url: LOGIN_URL }),
        })
      const text = await response.text()
      let data: {
        ok?: boolean
        browser?: string
        error?: string
        code?: string
        downloadUrl?: string
      }
      try {
        data = JSON.parse(text) as typeof data
      } catch {
        throw new Error(text.trim() === ''
          ? `打开失败（HTTP ${response.status}）`
          : `打开失败：${text.slice(0, 150)}`)
      }
      if (!alive.current) return
      if (data.ok === true) {
        setBrowser(data.browser ?? '')
        setState('opened')
        return
      }
      setError(data.error ?? t('continueEdu.failed'))
      if (data.code === 'no-browser' && data.downloadUrl !== undefined) {
        setDownloadUrl(data.downloadUrl)
      }
      setState('error')
    } catch (cause) {
      if (!alive.current) return
      setError(cause instanceof Error ? cause.message : t('continueEdu.failed'))
      setState('error')
    }
  }, [t])

  return <div className="dcu-ce-page" data-dcu-continue-edu="">
    <style>{STYLE}</style>

    <section className="dcu-ce-card">
      <h2>{t('continueEdu.title')}</h2>
      <p className="dcu-ce-desc">{t('continueEdu.desc')}</p>

      <ol className="dcu-ce-steps">
        <li>{t('continueEdu.step1')}</li>
        <li>{t('continueEdu.step2')}</li>
        <li>{t('continueEdu.step3')}</li>
      </ol>

      {state === 'opening' && <p className="dcu-ce-status" data-dcu-ce-status="opening">
        {t('continueEdu.opening')}
      </p>}

      {state === 'opened' && <p className="dcu-ce-status" data-dcu-ce-status="opened" data-ok="true">
        {t('continueEdu.opened').replace('{browser}', browser)}
      </p>}

      {state === 'error' && <div className="dcu-ce-error" data-dcu-ce-status="error" role="alert">
        <p>{error}</p>
        {downloadUrl !== '' && <a href={downloadUrl} target="_blank" rel="noreferrer noopener">
          {t('continueEdu.downloadEdge')}
        </a>}
      </div>}

      <button type="button" className="dcu-ttv-apply" data-dcu-ce-open=""
        disabled={state === 'opening'}
        onClick={() => { void open() }}>
        {state === 'opening' ? t('continueEdu.opening') : t('continueEdu.open')}
      </button>

      <p className="dcu-ce-note">{t('continueEdu.note')}</p>
    </section>
  </div>
}

const STYLE = `
.dcu-ce-page{display:flex;justify-content:center;padding:24px}
.dcu-ce-card{max-width:640px;width:100%;display:flex;flex-direction:column;gap:14px}
.dcu-ce-card h2{margin:0;font-size:16px}
.dcu-ce-desc{margin:0;font-size:13px;line-height:1.7;color:var(--dcu-ttv-slot-text,#4b5563)}
.dcu-ce-steps{margin:0;padding-left:20px;font-size:13px;line-height:2;color:var(--dcu-ttv-slot-text,#4b5563)}
.dcu-ce-status{margin:0;font-size:13px;color:#166534}
.dcu-ce-status[data-ok=true]{background:rgba(21,169,60,.08);padding:8px 10px;border-radius:4px}
.dcu-ce-error{margin:0;font-size:13px;color:#c00000;background:rgba(192,0,0,.06);padding:10px;border-radius:4px;border-left:3px solid #c00000}
.dcu-ce-error p{margin:0 0 6px}
.dcu-ce-error a{color:#c00000;text-decoration:underline}
.dcu-ce-note{margin:0;font-size:11.5px;line-height:1.7;color:var(--dcu-ttv-slot-text,#6b7280)}
body[data-ds-dark-theme] .dcu-ce-desc,
body[data-ds-dark-theme] .dcu-ce-steps{color:rgba(255,255,255,.7)}
body[data-ds-dark-theme] .dcu-ce-note{color:rgba(255,255,255,.5)}
body[data-ds-dark-theme] .dcu-ce-status{color:#7ee787}
`

