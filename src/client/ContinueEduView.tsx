/**
 * 继续教育 —— 卡片式面板。
 *
 * ## 老师看到的
 *
 *     未登录  →  账号密码表单
 *     已登录  →  四个卡片：
 *
 *        ① 年度学时（2022-2026 表格）
 *        ② 下载证书
 *        ③ 公需课 / 专业课进度
 *        ④ 下载发票
 *
 * ## 为什么不用浏览器
 *
 * 所有数据都由 Host 用 HTTP 拉取（见 `jxjy-client.ts` / `jxjy-annual.ts`），
 * 前端只负责显示。老师看不到任何浏览器窗口。
 *
 * ## 当前完成度
 *
 *   · 登录、年度学时  —— **已打通**
 *   · 证书 / 进度 / 发票 —— 接口还在做，先显示「开发中」
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { NS } from './locales.ts'
import { CODEX_UI_API_ENDPOINTS } from '../business-api.ts'
import { CertificatePicker } from './CertificatePicker.tsx'
import { InvoiceCard } from './InvoiceCard.tsx'
import { ExamCard } from './ExamCard.tsx'

/** 一个年度的学时记录。 */
type AnnualRecord = {
  year: string
  publicHours: string
  majorHours: string
  totalHours: string
}

/**
 * 当年的学时要求。
 *
 * 从界面截图确认：公需课 30、专业课 60、合计 90。
 *
 * 这几个数是**人社局规定**，不随年度变化 —— 所以写死在代码里，
 * 不从接口取（接口只返回「已完成多少」，不返回「要求多少」）。
 */
const REQUIRED_PUBLIC = 30
const REQUIRED_MAJOR = 60
const REQUIRED_TOTAL = 90

/**
 * 把 `'30'` 这种字符串转成数字。
 *
 * 接口返回的是字符串（可能带空格），也可能空着。
 * 转不出来就返回 `NaN` —— 调用方用 `Number.isFinite` 判断，
 * 这样「没有数据」不会因为当成 0 而误标红。
 */
function toNumber(text: string): number {
  const trimmed = text.trim()
  if (trimmed === '') return Number.NaN
  const value = Number(trimmed)
  return Number.isFinite(value) ? value : Number.NaN
}

/**
 * 是否达标。
 *
 * ⚠️ 只有**明确小于要求**才算不达标。
 * 值为 `NaN`（接口没给数）时不标红 —— 否则页面一加载满屏红字，
 * 老师会以为学时全丢了。
 */
function isBelow(text: string, required: number): boolean {
  const value = toNumber(text)
  return Number.isFinite(value) && value < required
}

type Phase = 'loading' | 'need-login' | 'ready' | 'error'

export function ContinueEduView({ t }: { t: TranslateNS<typeof NS> }) {
  const [phase, setPhase] = useState<Phase>('loading')
  const [account, setAccount] = useState('')
  const [annual, setAnnual] = useState<AnnualRecord[]>([])
  const [error, setError] = useState('')

  /* 登录表单 */
  const [formAccount, setFormAccount] = useState('')
  const [formPassword, setFormPassword] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [loginError, setLoginError] = useState('')

  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  /** 拉总览数据。 */
  const loadOverview = useCallback(async (): Promise<void> => {
    try {
      const response = await fetch(`${CODEX_UI_API_ENDPOINTS.preferences}/xjbt/overview`)
      const text = await response.text()
      let data: {
        ok?: boolean
        code?: string
        error?: string
        account?: string
        annual?: AnnualRecord[]
      }
      try {
        data = JSON.parse(text) as typeof data
      } catch {
        throw new Error(`服务返回异常（HTTP ${response.status}）`)
      }
      if (!alive.current) return

      if (data.ok === true) {
        setAccount(data.account ?? '')
        setAnnual(data.annual ?? [])
        /* 成功就把上次的错误清掉，别让红字残留 */
        setError('')
        setPhase('ready')
        return
      }
      if (data.code === 'need-login') {
        /*
         * 需要登录 → 显示登录表单。
         *
         * ⚠️ 这里**不设 error** —— 用户看到「请先登录」红框会
         * 以为出错了，而实际上只是还没登录。直接给表单最直观。
         */
        setError('')
        setPhase('need-login')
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
    void loadOverview()
  }, [loadOverview])

  /** 提交登录。 */
  const submitLogin = useCallback(async (): Promise<void> => {
    if (formAccount.trim() === '' || formPassword === '') {
      setLoginError(t('continueEdu.needBothFields'))
      return
    }
    setSubmitting(true)
    setLoginError('')

    try {
      const response = await fetch(`${CODEX_UI_API_ENDPOINTS.preferences}/xjbt/jxjy-login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ account: formAccount.trim(), password: formPassword }),
      })
      const data = JSON.parse(await response.text()) as { ok?: boolean; error?: string }
      if (!alive.current) return

      if (data.ok !== true) {
        setLoginError(data.error ?? t('continueEdu.loginFailed'))
        setSubmitting(false)
        return
      }

      setFormPassword('')
      setPhase('loading')
      await loadOverview()
    } catch (cause) {
      if (!alive.current) return
      setLoginError(cause instanceof Error ? cause.message : t('continueEdu.loginFailed'))
    } finally {
      if (alive.current) setSubmitting(false)
    }
  }, [formAccount, formPassword, loadOverview, t])

  /** 退出。 */
  const logout = useCallback(async (): Promise<void> => {
    try {
      await fetch(`${CODEX_UI_API_ENDPOINTS.preferences}/xjbt/jxjy-logout`, { method: 'POST' })
    } catch {
      /* 忽略 */
    }
    if (!alive.current) return
    setPhase('need-login')
    setAnnual([])
  }, [])

  /*
   * 只显示最新一年。
   *
   * 为什么不再列五年：老师每次来只看「今年够不够」，
   * 五年的表反倒要把视线往下移。历年数据还在（证书/发票按年选），
   * 只是不在这一块展示。
   *
   * `annual` 是接口给的顺序（实测从新到旧），再兜一层按年份倒序，
   * 防止哪天接口改顺序导致显示错年份。
   */
  const latest = annual.length === 0
    ? undefined
    : [...annual].sort((a, b) => Number(b.year) - Number(a.year))[0]

  const publicShort = latest !== undefined && isBelow(latest.publicHours, REQUIRED_PUBLIC)
  const majorShort = latest !== undefined && isBelow(latest.majorHours, REQUIRED_MAJOR)
  const totalShort = latest !== undefined && isBelow(latest.totalHours, REQUIRED_TOTAL)

  return <div className="dcu-ce" data-dcu-continue-edu="">
    <style>{STYLE}</style>

    {phase === 'loading' && <div className="dcu-ce-center">
      <p className="dcu-ce-hint">{t('continueEdu.loading')}</p>
    </div>}

    {phase === 'error' && <div className="dcu-ce-center">
      <div className="dcu-ce-error" role="alert">{error}</div>
      <button type="button" className="dcu-ce-btn" onClick={() => { void loadOverview() }}>
        {t('continueEdu.retry')}
      </button>
    </div>}

    {phase === 'need-login' && <div className="dcu-ce-login">
      <h2>{t('continueEdu.loginTitle')}</h2>
      <p className="dcu-ce-hint">{t('continueEdu.loginHint')}</p>

      <label className="dcu-ce-field">
        <span>{t('continueEdu.account')}</span>
        <input
          type="text"
          autoComplete="username"
          value={formAccount}
          data-dcu-ce-account=""
          onChange={event => { setFormAccount(event.target.value) }}
          disabled={submitting}
        />
      </label>

      <label className="dcu-ce-field">
        <span>{t('continueEdu.password')}</span>
        <input
          type="password"
          autoComplete="current-password"
          value={formPassword}
          data-dcu-ce-password=""
          onChange={event => { setFormPassword(event.target.value) }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') { event.preventDefault(); void submitLogin() }
          }}
          disabled={submitting}
        />
      </label>

      {loginError !== '' && <div className="dcu-ce-error" role="alert">{loginError}</div>}

      <button type="button" className="dcu-ce-btn dcu-ce-primary" data-dcu-ce-login=""
        disabled={submitting}
        onClick={() => { void submitLogin() }}>
        {submitting ? t('continueEdu.loggingIn') : t('continueEdu.login')}
      </button>

      <p className="dcu-ce-note">{t('continueEdu.saveNote')}</p>
    </div>}

    {phase === 'ready' && <>
      <header className="dcu-ce-header">
        <div>
          <strong>{t('continueEdu.title')}</strong>
          {account !== '' && <span className="dcu-ce-account">{account}</span>}
        </div>
        <button type="button" className="dcu-ce-link" onClick={() => { void logout() }}>
          {t('continueEdu.logout')}
        </button>
      </header>

      <div className="dcu-ce-grid">
        {/* ① 年度学时 */}
        <section className="dcu-ce-card dcu-ce-wide">
          <h3>{t('continueEdu.annualTitle')}</h3>
          {latest === undefined
            ? <p className="dcu-ce-hint">{t('continueEdu.noData')}</p>
            : <table className="dcu-ce-table">
              <thead>
                <tr>
                  <th>{t('continueEdu.year')}</th>
                  <th>{t('continueEdu.publicHours')}</th>
                  <th>{t('continueEdu.majorHours')}</th>
                  <th>{t('continueEdu.totalHours')}</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>{latest.year}</td>
                  <td className={publicShort ? 'dcu-ce-short' : undefined}>
                    {latest.publicHours}
                  </td>
                  <td className={majorShort ? 'dcu-ce-short' : undefined}>
                    {latest.majorHours}
                  </td>
                  <td className={totalShort ? 'dcu-ce-short' : undefined}>
                    <strong>{latest.totalHours}</strong>
                  </td>
                </tr>
              </tbody>
            </table>}

          {latest !== undefined && (publicShort || majorShort || totalShort) && <p className="dcu-ce-require">
            {t('continueEdu.requirement')
              .replace('{p}', String(REQUIRED_PUBLIC))
              .replace('{m}', String(REQUIRED_MAJOR))
              .replace('{t}', String(REQUIRED_TOTAL))}
          </p>}
        </section>

        {/* ② 证书 */}
        <section className="dcu-ce-card">
          <h3>{t('continueEdu.certificateTitle')}</h3>
          <p className="dcu-ce-hint">{t('continueEdu.certificateDesc')}</p>
          <CertificatePicker t={t} years={annual.map(record => record.year)} />
        </section>

        {/* ③ 待参加考试 */}
        <ExamCard t={t} />

        {/* ④ 发票 */}
        <InvoiceCard t={t} />
      </div>
    </>}
  </div>
}

const STYLE = `
.dcu-ce{display:flex;flex-direction:column;gap:14px;padding:20px;max-width:980px;margin:0 auto;width:100%}
.dcu-ce-center{display:flex;flex-direction:column;align-items:center;gap:14px;padding:48px 20px}

/* 登录表单 */
.dcu-ce-login{max-width:400px;margin:0 auto;display:flex;flex-direction:column;gap:12px;padding-top:24px}
.dcu-ce-login h2{margin:0 0 4px;font-size:17px;font-weight:600}
.dcu-ce-field{display:flex;flex-direction:column;gap:6px}
.dcu-ce-field span{font-size:12.5px;color:var(--dcu-ttv-slot-text,#4b5563)}
.dcu-ce-field input{padding:9px 11px;border:1px solid rgba(0,0,0,.18);border-radius:6px;font-size:14px;background:transparent;color:inherit;outline:none}
.dcu-ce-field input:focus{border-color:#286aff}

.dcu-ce-btn{padding:9px 18px;border:1px solid rgba(0,0,0,.16);border-radius:6px;background:transparent;color:inherit;font-size:14px;cursor:pointer}
.dcu-ce-btn:hover:not(:disabled){background:rgba(0,0,0,.04)}
.dcu-ce-btn:disabled{opacity:.55;cursor:default}
.dcu-ce-primary{background:#286aff;border-color:#286aff;color:#fff;font-weight:500}
.dcu-ce-primary:hover:not(:disabled){background:#1a56d6}

.dcu-ce-hint{margin:0;font-size:12.5px;line-height:1.7;color:var(--dcu-ttv-slot-text,#6b7280)}
.dcu-ce-note{margin:0;font-size:11.5px;line-height:1.7;color:var(--dcu-ttv-slot-text,#9ca3af)}
.dcu-ce-error{font-size:13px;color:#c00000;background:rgba(192,0,0,.06);border-left:3px solid #c00000;padding:9px 11px;border-radius:4px}

/* 头部 */
.dcu-ce-header{display:flex;align-items:center;justify-content:space-between;padding-bottom:10px;border-bottom:1px solid rgba(0,0,0,.08)}
.dcu-ce-header strong{font-size:15px}
.dcu-ce-account{margin-left:10px;font-size:12.5px;color:var(--dcu-ttv-slot-text,#6b7280)}
.dcu-ce-link{border:none;background:none;color:#286aff;font-size:12.5px;cursor:pointer;padding:4px}
.dcu-ce-link:hover{text-decoration:underline}

/* 卡片 */
.dcu-ce-grid{display:grid;grid-template-columns:repeat(2,1fr);gap:12px}
.dcu-ce-card{border:1px solid rgba(0,0,0,.1);border-radius:8px;padding:14px 16px;display:flex;flex-direction:column;gap:8px}
.dcu-ce-card h3{margin:0;font-size:13.5px;font-weight:600}
.dcu-ce-wide{grid-column:1 / -1}
.dcu-ce-todo{margin:0;font-size:12px;color:#a16207;background:rgba(234,179,8,.1);padding:6px 9px;border-radius:4px;align-self:flex-start}

/* 表格 */
.dcu-ce-table{width:100%;border-collapse:collapse;font-size:13px;font-variant-numeric:tabular-nums}
.dcu-ce-table th{text-align:left;font-weight:500;color:var(--dcu-ttv-slot-text,#6b7280);padding:6px 8px;border-bottom:1px solid rgba(0,0,0,.1);font-size:12px}
.dcu-ce-table td{padding:6px 8px;border-bottom:1px solid rgba(0,0,0,.05)}
.dcu-ce-table tr:last-child td{border-bottom:none}

/* 学时不足：红色 + 加粗，一眼能看出哪一项没达标 */
.dcu-ce-short{color:#c00000;font-weight:600}
body[data-ds-dark-theme] .dcu-ce-short{color:#ff8f8f}

/* 达标要求提示 */
.dcu-ce-require{margin:8px 0 0;font-size:12px;line-height:1.7;color:#a16207;
  background:rgba(234,179,8,.1);padding:7px 10px;border-radius:4px}
body[data-ds-dark-theme] .dcu-ce-require{color:#e3b341;background:rgba(234,179,8,.12)}

@media (max-width:720px){
  .dcu-ce-grid{grid-template-columns:1fr}
}

/* 深色主题 */
body[data-ds-dark-theme] .dcu-ce-card,
body[data-ds-dark-theme] .dcu-ce-field input{border-color:rgba(255,255,255,.16)}
body[data-ds-dark-theme] .dcu-ce-header{border-bottom-color:rgba(255,255,255,.1)}
body[data-ds-dark-theme] .dcu-ce-table th,
body[data-ds-dark-theme] .dcu-ce-table td{border-bottom-color:rgba(255,255,255,.08)}
`
