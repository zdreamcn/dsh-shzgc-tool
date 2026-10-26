/**
 * 请假审批页面：登录状态 + 登录入口。
 *
 * 目前只做到「能登录并保持会话」；审批业务（待办列表、提交等）
 * 需要先确认学校侧的具体接口，暂不臆造。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { NS } from './locales.ts'
import { fetchYibanStatus, logoutYiban, type YibanLoginStatus } from './YibanLoginDialog.tsx'
import { YibanLoginDialog } from './YibanLoginDialog.tsx'
import { EXPORT_STYLE } from './BatchExportDialog.tsx'
import { TIMETABLE_SHARED_STYLE } from './timetable-shared-style.ts'

export function LeaveApprovalView({ t }: { t: TranslateNS<typeof NS> }) {
  const [status, setStatus] = useState<YibanLoginStatus | undefined>(undefined)
  const [error, setError] = useState('')
  const [dialogOpen, setDialogOpen] = useState(false)
  /**
   * 是否已自动弹过登录框。
   *
   * 用 ref 而不是 state：它只影响「要不要再弹」，不参与渲染。
   * 有了它，用户手动关掉弹窗后能安静看页面说明，不会被立刻再弹一次。
   */
  const autoOpened = useRef(false)
  const alive = useRef(true)

  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  const reload = useCallback(async () => {
    try {
      const next = await fetchYibanStatus()
      if (!alive.current) return
      setStatus(next)
      setError('')
      /*
       * 未登录且还没自动弹过 → 直接弹登录框。
       * 这个页面的全部内容都依赖登录态，先给一个空壳再让用户点一下
       * 只是多一次点击，所以进入即弹。
       */
      if (!next.loggedIn && !autoOpened.current) {
        autoOpened.current = true
        setDialogOpen(true)
      }
    } catch (cause) {
      if (alive.current) setError(cause instanceof Error ? cause.message : t('yiban.statusFailed'))
    }
  }, [t])

  useEffect(() => { void reload() }, [reload])

  const logout = async (): Promise<void> => {
    await logoutYiban()
    // 主动退出后允许再次自动弹登录框，符合「退出就要重新登录」的预期
    autoOpened.current = false
    await reload()
  }

  return <div className="dcu-yiban-page" data-dcu-yiban-page="">
    <style>{TIMETABLE_SHARED_STYLE}{EXPORT_STYLE}{YIBAN_STYLE}</style>

    <div className="dcu-yiban-card" data-dcu-yiban-card="">
      <div className="dcu-yiban-card-head">
        <strong>{t('yiban.systemName')}</strong>
        <span className="dcu-yiban-badge" data-dcu-yiban-state={status?.loggedIn === true ? 'in' : 'out'}>
          {status === undefined
            ? t('yiban.stateUnknown')
            : status.loggedIn ? t('yiban.stateIn') : t('yiban.stateOut')}
        </span>
      </div>

      {status?.loggedIn === true && <p className="dcu-yiban-account" data-dcu-yiban-account="">
        {t('yiban.loggedInAs').replace('{name}', status.username === '' ? '—' : status.username)}
      </p>}

      {error !== '' && <p className="dcu-yiban-msg" role="alert" data-dcu-yiban-error="">{error}</p>}

      <div className="dcu-yiban-actions">
        {status?.loggedIn === true
          ? <button type="button" className="dcu-ttv-reload" data-dcu-yiban-logout="" onClick={() => { void logout() }}>
            {t('yiban.logout')}
          </button>
          : <button type="button" className="dcu-ttv-apply" data-dcu-yiban-open="" onClick={() => setDialogOpen(true)}>
            {t('yiban.openLogin')}
          </button>}
        <button type="button" className="dcu-ttv-reload" onClick={() => { void reload() }}>{t('timetable.reload')}</button>
      </div>

      {/*
        审批业务尚未实现：明确说明，而不是放一个空列表让人以为「没有待办」。
        学校侧的审批接口需要先确认，不臆造。
      */}
      <p className="dcu-yiban-pending" data-dcu-yiban-pending="">{t('yiban.featurePending')}</p>
      {/* 登录入口已移到设置里，这里说明一句，避免用户找不到「账号管理」 */}
      <p className="dcu-yiban-pending" data-dcu-yiban-where="">{t('yiban.loginMoved')}</p>
    </div>

    {dialogOpen && <YibanLoginDialog
      t={t}
      initialUsername={status?.username ?? ''}
      hasSavedPassword={status?.hasSavedPassword === true}
      onClose={() => setDialogOpen(false)}
      onSuccess={() => { setDialogOpen(false); void reload() }}
    />}
  </div>
}

/** 登录卡片与弹窗的样式。 */
export const YIBAN_STYLE = `
.dcu-yiban-page{display:flex;flex-direction:column;gap:12px;padding:4px 0}
.dcu-yiban-card{display:flex;flex-direction:column;gap:10px;padding:16px 18px;border-radius:10px;border:1px solid rgba(0,0,0,.08);background:var(--dsw-alias-bg-base,#fff);max-width:640px}
body[data-ds-dark-theme] .dcu-yiban-card{background:#1e2222;border-color:rgba(255,255,255,.1)}
.dcu-yiban-card-head{display:flex;align-items:center;gap:10px}
.dcu-yiban-card-head strong{font-size:14px;font-weight:600}
.dcu-yiban-badge{font-size:11.5px;padding:2px 8px;border-radius:999px;border:1px solid rgba(0,0,0,.12);color:var(--dcu-ttw-slot,#5b6961)}
.dcu-yiban-badge[data-dcu-yiban-state=in]{color:#127a2e;border-color:rgba(21,169,60,.45);background:rgba(21,169,60,.1)}
.dcu-yiban-badge[data-dcu-yiban-state=out]{color:#b0546e;border-color:rgba(176,84,110,.4);background:rgba(176,84,110,.08)}
body[data-ds-dark-theme] .dcu-yiban-badge[data-dcu-yiban-state=in]{color:#7fd79a}
.dcu-yiban-account{margin:0;font-size:12.5px;color:var(--dcu-ttw-head,#41524a)}
body[data-ds-dark-theme] .dcu-yiban-account{color:#c3cec7}
.dcu-yiban-actions{display:flex;gap:8px;flex-wrap:wrap}
.dcu-yiban-pending{margin:2px 0 0;font-size:12px;line-height:1.7;color:var(--dcu-ttw-slot,#5b6961);padding-top:8px;border-top:1px dashed rgba(0,0,0,.08)}
body[data-ds-dark-theme] .dcu-yiban-pending{border-color:rgba(255,255,255,.1);color:#94a29a}

/* ---- 登录弹窗 ---- */
.dcu-yiban-panel{width:min(460px,100%)}
.dcu-yiban-body{display:flex;flex-direction:column;gap:12px;padding:14px}
.dcu-yiban-field{display:flex;flex-direction:column;gap:5px;font-size:12px;color:var(--dcu-ttw-slot,#5b6961)}
.dcu-yiban-field input[type=text],.dcu-yiban-field input[type=password]{font:inherit;font-size:13px;padding:6px 9px;border-radius:6px;border:1px solid rgba(0,0,0,.14);background:var(--dsw-alias-bg-base,#fff);color:inherit;outline:none}
.dcu-yiban-field input:focus{border-color:#15a93c;box-shadow:0 0 0 3px rgba(21,169,60,.16)}
body[data-ds-dark-theme] .dcu-yiban-field input[type=text],body[data-ds-dark-theme] .dcu-yiban-field input[type=password]{background:#242827;border-color:rgba(255,255,255,.18);color:#e6ebe8}
.dcu-yiban-captcha-row{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
/*
 * 验证码放大显示：原图 75×30 直接看几乎认不出。
 * pixelated 让放大后边缘保持硬朗，而不是插值糊成一团。
 */
.dcu-yiban-captcha{width:260px;height:104px;object-fit:fill;image-rendering:pixelated;border-radius:6px;border:1px solid rgba(0,0,0,.12);background:#fff;cursor:pointer}
body[data-ds-dark-theme] .dcu-yiban-captcha{border-color:rgba(255,255,255,.18)}
.dcu-yiban-captcha-empty{display:inline-flex;align-items:center;justify-content:center;width:260px;height:104px;border-radius:6px;border:1px dashed rgba(0,0,0,.14);font-size:12px;color:var(--dcu-ttw-slot,#5b6961)}
.dcu-yiban-remember{display:flex;align-items:center;gap:6px;font-size:12px;color:var(--dcu-ttw-head,#41524a)}
body[data-ds-dark-theme] .dcu-yiban-remember{color:#c3cec7}
.dcu-yiban-hint{margin:0;font-size:11px;line-height:1.6;color:var(--dcu-ttw-slot,#78857e)}
.dcu-yiban-msg{margin:0;padding:0 14px 10px;font-size:12px;color:#b0546e}
.dcu-yiban-msg[data-ok=true]{color:#127a2e}
body[data-ds-dark-theme] .dcu-yiban-msg[data-ok=true]{color:#7fd79a}
`
