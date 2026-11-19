/**
 * 考试卡片：待参加 / 已通过数量，点数字跳转到对应站点。
 *
 * ## 界面
 *
 *     待参加考试
 *     ┌────────────────────────────────────┐
 *     │ 公需课  待参加 0 · 已通过 5   [去考试] │
 *     │ 专业课  待参加 0 · 已通过 0   [去考试] │
 *     └────────────────────────────────────┘
 *
 * 「待参加 N」这个数字**可点**，点了用系统浏览器打开 `my/exam` 页面。
 *
 * ## 为什么用浏览器打开而不是内嵌
 *
 * 考试页需要真正做题（可能有视频、监考、计时），
 * 内嵌 iframe 十有八九会出问题。直接交给浏览器最稳。
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { NS } from './locales.ts'
import { CODEX_UI_API_ENDPOINTS } from '../business-api.ts'

/** 一个站点的考试统计。 */
type ExamSite = {
  joined?: number
  passed?: number
  examUrl?: string
  error?: string
}

type Phase = 'loading' | 'ready' | 'error'

export function ExamCard({ t }: { t: TranslateNS<typeof NS> }) {
  const [phase, setPhase] = useState<Phase>('loading')
  const [gxk, setGxk] = useState<ExamSite>({})
  const [zyk, setZyk] = useState<ExamSite>({})
  const [error, setError] = useState('')

  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  const load = useCallback(async (): Promise<void> => {
    try {
      const response = await fetch(`${CODEX_UI_API_ENDPOINTS.preferences}/xjbt/exams`)
      const data = JSON.parse(await response.text()) as {
        ok?: boolean
        error?: string
        gxk?: ExamSite
        zyk?: ExamSite
      }
      if (!alive.current) return

      if (data.ok !== true) {
        setError(data.error ?? t('continueEdu.loadFailed'))
        setPhase('error')
        return
      }
      setGxk(data.gxk ?? {})
      setZyk(data.zyk ?? {})
      setPhase('ready')
    } catch (cause) {
      if (!alive.current) return
      setError(cause instanceof Error ? cause.message : t('continueEdu.loadFailed'))
      setPhase('error')
    }
  }, [t])

  useEffect(() => {
    void load()
  }, [load])

  /** 用系统浏览器打开考试页。 */
  const openExam = useCallback((url: string): void => {
    /* 交给宿主：`window.open` 在这里会被拦，用 <a> 更稳 */
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.target = '_blank'
    anchor.rel = 'noreferrer noopener'
    anchor.click()
  }, [])

  /** 渲染一个站点的一行。 */
  const renderSite = (site: ExamSite, label: string, testId: string) => {
    if (site.error !== undefined) {
      return <div className="dcu-exam-row" key={testId}>
        <span className="dcu-exam-name">{label}</span>
        <span className="dcu-exam-err">{site.error}</span>
      </div>
    }

    const joined = site.joined ?? 0
    const passed = site.passed ?? 0
    const url = site.examUrl ?? ''

    return <div className="dcu-exam-row" key={testId}>
      <span className="dcu-exam-name">{label}</span>

      <span className="dcu-exam-counts">
        <button
          type="button"
          className={joined > 0 ? 'dcu-exam-link dcu-exam-todo' : 'dcu-exam-link'}
          data-dcu-ce-exam={testId}
          title={t('continueEdu.goExam')}
          onClick={() => { if (url !== '') openExam(url) }}
        >
          {t('continueEdu.examJoined')} <strong>{joined}</strong>
        </button>
        <span className="dcu-exam-sep">·</span>
        <span className="dcu-exam-passed">
          {t('continueEdu.examPassed')} {passed}
        </span>
      </span>
    </div>
  }

  return <section className="dcu-ce-card">
    <style>{STYLE}</style>

    <h3>{t('continueEdu.examTitle')}</h3>

    {phase === 'loading' && <p className="dcu-ce-hint">{t('continueEdu.loadingExams')}</p>}

    {phase === 'error' && <>
      <div className="dcu-ce-error" role="alert">{error}</div>
      <button type="button" className="dcu-ce-btn" onClick={() => { void load() }}>
        {t('continueEdu.retry')}
      </button>
    </>}

    {phase === 'ready' && <>
      {renderSite(gxk, t('continueEdu.examGxk'), 'gxk')}
      {renderSite(zyk, t('continueEdu.examZyk'), 'zyk')}
      <p className="dcu-ce-hint dcu-exam-tip">{t('continueEdu.examTip')}</p>
    </>}
  </section>
}

const STYLE = `
.dcu-exam-row{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:7px 0;border-bottom:1px solid rgba(0,0,0,.05)}
.dcu-exam-row:last-of-type{border-bottom:none}
.dcu-exam-name{font-size:13px;flex-shrink:0}
.dcu-exam-counts{display:flex;align-items:center;gap:8px;font-size:13px}
.dcu-exam-link{border:none;background:none;color:#286aff;font-size:13px;cursor:pointer;padding:2px 4px;border-radius:4px}
.dcu-exam-link:hover{background:rgba(40,106,255,.08);text-decoration:underline}
.dcu-exam-todo strong{color:#c00000}
.dcu-exam-sep{color:var(--dcu-ttv-slot-text,#9ca3af)}
.dcu-exam-passed{color:var(--dcu-ttv-slot-text,#6b7280);font-size:12.5px}
.dcu-exam-err{color:#c00000;font-size:12px}
.dcu-exam-tip{margin-top:6px}
body[data-ds-dark-theme] .dcu-exam-row{border-bottom-color:rgba(255,255,255,.08)}
body[data-ds-dark-theme] .dcu-exam-todo strong{color:#ff8f8f}
`
