import { useEffect, useRef, useState } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { NS } from './locales.ts'
import { dismissJwDialog, submitJwCredentials, useJwGuard } from './jw-guard.ts'
import { Z } from './dialog-style.ts'

/**
 * 教务账号密码弹窗。
 *
 * 全局挂一份（在工作台根下渲染），由 jw-guard 的 store 控制显隐：
 * 侧栏点击「教师工作」子项时若未登录就会打开它。
 *
 * 用原生 dialog 语义 + role=alertdialog，Esc 可关；
 * 密码框不做任何回显/记忆，提交后由 Host 落盘，页面不保存。
 */
export function JwCredentialDialog({ t }: { t: TranslateNS<typeof NS> }) {
  const { dialogOpen, dialogError, pending } = useJwGuard()
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [localError, setLocalError] = useState('')
  const usernameRef = useRef<HTMLInputElement>(null)

  // 打开时聚焦账号框，并清掉上一次的密码，避免误提交。
  useEffect(() => {
    if (!dialogOpen) return
    setPassword('')
    setLocalError('')
    const timer = window.setTimeout(() => { usernameRef.current?.focus() }, 30)
    return () => { window.clearTimeout(timer) }
  }, [dialogOpen])

  useEffect(() => {
    if (!dialogOpen) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        dismissJwDialog()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => { document.removeEventListener('keydown', onKeyDown) }
  }, [dialogOpen])

  if (!dialogOpen) return null

  const submit = async (): Promise<void> => {
    if (username.trim() === '') { setLocalError(t('jw.dialog.usernameRequired')); return }
    if (password === '') { setLocalError(t('jw.dialog.passwordRequired')); return }
    setLocalError('')
    await submitJwCredentials(username.trim(), password)
  }

  const error = localError !== '' ? localError : dialogError

  return <div className="dcu-jwdlg-mask" role="presentation" onMouseDown={event => {
    // 只有点在遮罩本身（不是弹窗内部）才关闭，避免拖动选中文本时误关。
    if (event.target === event.currentTarget) dismissJwDialog()
  }}>
    <style>{DIALOG_STYLE}</style>
    <div
      className="dcu-jwdlg"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="dcu-jwdlg-title"
      data-dcu-jw-dialog=""
    >
      <h3 id="dcu-jwdlg-title" className="dcu-jwdlg-title">{t('jw.dialog.title')}</h3>
      <p className="dcu-jwdlg-desc">{t('jw.dialog.desc')}</p>

      <label className="dcu-jwdlg-field">
        <span>{t('jw.dialog.username')}</span>
        <input
          ref={usernameRef}
          type="text"
          autoComplete="username"
          value={username}
          data-dcu-jw-username=""
          disabled={pending}
          onChange={event => { setUsername(event.target.value) }}
          onKeyDown={event => { if (event.key === 'Enter') void submit() }}
        />
      </label>
      <label className="dcu-jwdlg-field">
        <span>{t('jw.dialog.password')}</span>
        <input
          type="password"
          autoComplete="current-password"
          value={password}
          data-dcu-jw-password=""
          disabled={pending}
          onChange={event => { setPassword(event.target.value) }}
          onKeyDown={event => { if (event.key === 'Enter') void submit() }}
        />
      </label>

      {error !== '' && <p className="dcu-jwdlg-error" role="alert" data-dcu-jw-error="">{error}</p>}

      <div className="dcu-jwdlg-actions">
        <button type="button" className="dcu-jwdlg-cancel" onClick={dismissJwDialog} disabled={pending}>
          {t('jw.dialog.cancel')}
        </button>
        <button
          type="button"
          className="dcu-jwdlg-submit"
          onClick={() => { void submit() }}
          disabled={pending}
          data-dcu-jw-submit=""
        >
          {pending ? t('jw.dialog.submitting') : t('jw.dialog.submit')}
        </button>
      </div>
    </div>
  </div>
}

const DIALOG_STYLE = `
.dcu-jwdlg-mask{position:fixed;inset:0;z-index:${Z.dialog};display:grid;place-items:center;padding:24px;background:rgba(15,23,20,.42);-webkit-backdrop-filter:blur(2px);backdrop-filter:blur(2px)}
.dcu-jwdlg{width:min(420px,100%);box-sizing:border-box;padding:20px 22px;border-radius:14px;background:var(--dsw-alias-bg-base,#fff);border:1px solid rgba(0,0,0,.08);box-shadow:0 20px 48px rgba(20,30,26,.24);font:13px/20px var(--dsw-font-family,system-ui);color:var(--dsw-alias-label-primary,#23292b)}
body[data-ds-dark-theme] .dcu-jwdlg{background:#242827;border-color:rgba(255,255,255,.14);color:#e6ebe8}
.dcu-jwdlg-title{margin:0 0 6px;font-size:15px;font-weight:600}
.dcu-jwdlg-desc{margin:0 0 14px;font-size:12px;line-height:18px;color:var(--dcu-sidebar-tertiary,#5b6961)}
body[data-ds-dark-theme] .dcu-jwdlg-desc{color:rgba(255,255,255,.6)}
.dcu-jwdlg-field{display:flex;flex-direction:column;gap:5px;margin-bottom:12px;font-size:12px}
.dcu-jwdlg-field input{font:inherit;font-size:13px;padding:7px 9px;border-radius:8px;border:1px solid rgba(0,0,0,.16);background:#fff;color:inherit;outline:none}
.dcu-jwdlg-field input:focus{border-color:#15a93c;box-shadow:0 0 0 3px rgba(21,169,60,.16)}
body[data-ds-dark-theme] .dcu-jwdlg-field input{background:#1b201d;border-color:rgba(255,255,255,.18)}
.dcu-jwdlg-error{margin:0 0 12px;padding:7px 9px;border-radius:8px;font-size:12px;line-height:17px;background:rgba(186,50,50,.1);color:#a63232}
body[data-ds-dark-theme] .dcu-jwdlg-error{background:rgba(220,90,90,.16);color:#f0a8a8}
.dcu-jwdlg-actions{display:flex;justify-content:flex-end;gap:8px;margin-top:4px}
.dcu-jwdlg-cancel,.dcu-jwdlg-submit{appearance:none;font:inherit;font-size:13px;padding:7px 16px;border-radius:8px;cursor:pointer;border:1px solid rgba(0,0,0,.14);background:transparent;color:inherit}
.dcu-jwdlg-cancel:hover{background:rgba(0,0,0,.05)}
.dcu-jwdlg-submit{border-color:transparent;background:#15a93c;color:#fff;font-weight:600}
.dcu-jwdlg-submit:hover:not(:disabled){background:#12902f}
.dcu-jwdlg-submit:disabled,.dcu-jwdlg-cancel:disabled{opacity:.6;cursor:default}
body[data-ds-dark-theme] .dcu-jwdlg-cancel{border-color:rgba(255,255,255,.18)}
body[data-ds-dark-theme] .dcu-jwdlg-cancel:hover{background:rgba(255,255,255,.08)}
`
