/**
 * 设置 → 本校账号 → 易班账号。
 *
 * 请假审批系统（易班）的登录入口。与教务账号分开管理：
 * 两者是不同的系统、不同的凭据，混在一起会互相干扰。
 *
 * 这里做三件事：
 *   - 显示当前登录状态（已登录 / 未登录 / 查询中）
 *   - 未登录时打开登录弹窗（验证码必须人工输入）
 *   - 已登录时可退出
 *
 * 保存的密码只用于下次预填，界面从不回显。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { NS } from './locales.ts'
import { YibanLoginDialog, fetchYibanStatus, logoutYiban, type YibanLoginStatus } from './YibanLoginDialog.tsx'
import { EXPORT_STYLE } from './BatchExportDialog.tsx'
import { TIMETABLE_SHARED_STYLE } from './timetable-shared-style.ts'

export function YibanAccountSection({ t }: { t: TranslateNS<typeof NS> }) {
  const [status, setStatus] = useState<YibanLoginStatus | undefined>(undefined)
  const [error, setError] = useState('')
  const [dialogOpen, setDialogOpen] = useState(false)
  const alive = useRef(true)

  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  const reload = useCallback(async () => {
    try {
      const next = await fetchYibanStatus()
      if (alive.current) { setStatus(next); setError('') }
    } catch (cause) {
      if (alive.current) setError(cause instanceof Error ? cause.message : t('yiban.statusFailed'))
    }
  }, [t])

  useEffect(() => { void reload() }, [reload])

  const logout = async (): Promise<void> => {
    await logoutYiban()
    await reload()
  }

  const loggedIn = status?.loggedIn === true

  return <div className="dcu-jwacct" data-dcu-yiban-account="">
    <style>{TIMETABLE_SHARED_STYLE}{EXPORT_STYLE}{ACCOUNT_STYLE}</style>
    <h2 className="dcu-jwacct-title">{t('yiban.accountTitle')}</h2>
    <p className="dcu-jwacct-desc">{t('yiban.accountDesc')}</p>

    <div className="dcu-jwacct-state" data-configured={loggedIn} data-dcu-yiban-state={loggedIn ? 'in' : 'out'}>
      {status === undefined
        ? t('yiban.stateUnknown')
        : loggedIn
          ? t('yiban.loggedInAs').replace('{name}', status.username === '' ? '—' : status.username)
          : t('yiban.stateOut')}
    </div>

    {error !== '' && <p className="dcu-jwacct-msg" data-kind="error" role="alert" data-dcu-yiban-error="">{error}</p>}

    <div className="dcu-jwacct-actions">
      {loggedIn
        ? <button type="button" className="dcu-jwacct-clear" data-dcu-yiban-logout="" onClick={() => { void logout() }}>
          {t('yiban.logout')}
        </button>
        : <button type="button" className="dcu-jwacct-save" data-dcu-yiban-open="" onClick={() => setDialogOpen(true)}>
          {t('yiban.openLogin')}
        </button>}
      <button type="button" className="dcu-jwacct-clear" onClick={() => { void reload() }}>{t('timetable.reload')}</button>
    </div>

    <p className="dcu-jwacct-note">{t('yiban.accountNote')}</p>

    {dialogOpen && <YibanLoginDialog
      t={t}
      initialUsername={status?.username ?? ''}
      hasSavedPassword={status?.hasSavedPassword === true}
      onClose={() => setDialogOpen(false)}
      onSuccess={() => { setDialogOpen(false); void reload() }}
    />}
  </div>
}

/** 复用教务账号分区的视觉规范，保证两个分区观感一致。 */
const ACCOUNT_STYLE = `
.dcu-jwacct{max-width:560px;font:13px/20px var(--dsw-font-family,system-ui);color:var(--dsw-alias-label-primary,#23292b)}
.dcu-jwacct-title{margin:0 0 6px;font-size:16px;font-weight:600}
.dcu-jwacct-desc{margin:0 0 14px;font-size:12px;line-height:19px;color:var(--dcu-sidebar-tertiary,#5b6961)}
body[data-ds-dark-theme] .dcu-jwacct-desc{color:rgba(255,255,255,.6)}
.dcu-jwacct-state{display:flex;flex-wrap:wrap;gap:8px;align-items:center;padding:9px 11px;margin-bottom:16px;border-radius:8px;font-size:12px;background:#eef7f0;color:#1d6b36;border:1px solid rgba(21,169,60,.2)}
.dcu-jwacct-state[data-configured=false]{background:#fdf3e2;color:#7a5312;border-color:rgba(186,124,26,.24)}
body[data-ds-dark-theme] .dcu-jwacct-state{background:rgba(21,169,60,.14);color:#a8e0b8;border-color:rgba(21,169,60,.26)}
body[data-ds-dark-theme] .dcu-jwacct-state[data-configured=false]{background:rgba(186,124,26,.14);color:#f0d3a4;border-color:rgba(186,124,26,.3)}
.dcu-jwacct-actions{display:flex;gap:8px;margin:4px 0 12px}
.dcu-jwacct-save,.dcu-jwacct-clear{appearance:none;font:inherit;font-size:13px;padding:7px 16px;border-radius:8px;cursor:pointer;border:1px solid rgba(0,0,0,.14);background:transparent;color:inherit}
.dcu-jwacct-save{border-color:transparent;background:#15a93c;color:#fff;font-weight:600}
.dcu-jwacct-save:hover:not(:disabled){background:#12902f}
.dcu-jwacct-clear:hover:not(:disabled){background:rgba(0,0,0,.05)}
.dcu-jwacct-save:disabled,.dcu-jwacct-clear:disabled{opacity:.55;cursor:default}
body[data-ds-dark-theme] .dcu-jwacct-clear{border-color:rgba(255,255,255,.18)}
.dcu-jwacct-msg{margin:0 0 12px;padding:7px 9px;border-radius:8px;font-size:12px;line-height:17px}
.dcu-jwacct-msg[data-kind=error]{background:rgba(186,50,50,.1);color:#a63232}
body[data-ds-dark-theme] .dcu-jwacct-msg[data-kind=error]{color:#f0a8a8}
.dcu-jwacct-note{margin:0;font-size:11.5px;line-height:17px;color:var(--dcu-sidebar-tertiary,#5b6961);opacity:.85}
`
