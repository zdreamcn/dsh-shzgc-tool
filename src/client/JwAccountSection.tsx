import { useCallback, useEffect, useState } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { CODEX_UI_API_ENDPOINTS } from '../business-api.ts'
import { NS } from './locales.ts'

/**
 * 设置 → 本校账号密码。
 *
 * 教务平台的账号密码统一在这里管理：
 * 「教师工作」下所有教务功能共用这一份凭据，后续新增功能不必各自再问。
 *
 * 安全约定：GET 不返回密码，只回账号与是否已配置；
 * 保存时先由 Host 验证能否真正登录，验证通过才落盘。
 */
export function JwAccountSection({ t }: { t: TranslateNS<typeof NS> }) {
  const [loading, setLoading] = useState(true)
  const [configured, setConfigured] = useState(false)
  const [username, setUsername] = useState('')
  const [updatedAt, setUpdatedAt] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | undefined>(undefined)

  const load = useCallback(async (): Promise<void> => {
    setLoading(true)
    try {
      const response = await fetch(CODEX_UI_API_ENDPOINTS.jwCredentials, { cache: 'no-store' })
      if (response.status === 404) {
        setMessage({ kind: 'error', text: t('jw.account.backendMissing') })
        return
      }
      const data = await response.json() as Record<string, unknown>
      setConfigured(data.configured === true)
      setUsername(typeof data.username === 'string' ? data.username : '')
      setUpdatedAt(typeof data.updatedAt === 'string' ? data.updatedAt : '')
    } catch {
      setMessage({ kind: 'error', text: t('jw.account.backendMissing') })
    } finally {
      setLoading(false)
    }
  }, [t])

  useEffect(() => { void load() }, [load])

  const save = async (): Promise<void> => {
    if (username.trim() === '') { setMessage({ kind: 'error', text: t('jw.dialog.usernameRequired') }); return }
    if (password === '') { setMessage({ kind: 'error', text: t('jw.dialog.passwordRequired') }); return }
    setBusy(true)
    setMessage(undefined)
    try {
      const response = await fetch(CODEX_UI_API_ENDPOINTS.jwCredentials, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: username.trim(), password }),
      })
      const data = await response.json() as Record<string, unknown>
      if (response.ok && data.ok === true) {
        setPassword('')
        setConfigured(true)
        setUpdatedAt(typeof data.updatedAt === 'string' ? data.updatedAt : '')
        setMessage({ kind: 'ok', text: t('jw.account.saved') })
        return
      }
      setMessage({ kind: 'error', text: typeof data.error === 'string' ? data.error : t('jw.account.saveFailed') })
    } catch {
      setMessage({ kind: 'error', text: t('jw.account.saveFailed') })
    } finally {
      setBusy(false)
    }
  }

  const clear = async (): Promise<void> => {
    setBusy(true)
    setMessage(undefined)
    try {
      const response = await fetch(CODEX_UI_API_ENDPOINTS.jwCredentials, { method: 'DELETE' })
      const data = await response.json() as Record<string, unknown>
      if (response.ok && data.ok === true) {
        setConfigured(false)
        setUpdatedAt('')
        setPassword('')
        setMessage({ kind: 'ok', text: t('jw.account.cleared') })
        return
      }
      setMessage({ kind: 'error', text: typeof data.error === 'string' ? data.error : t('jw.account.saveFailed') })
    } catch {
      setMessage({ kind: 'error', text: t('jw.account.saveFailed') })
    } finally {
      setBusy(false)
    }
  }

  if (loading) {
    return <div className="dcu-jwacct" data-dcu-jw-account="">
      <p className="dcu-jwacct-status">{t('jw.account.loading')}</p>
    </div>
  }

  return <div className="dcu-jwacct" data-dcu-jw-account="">
    <style>{ACCOUNT_STYLE}</style>
    <h2 className="dcu-jwacct-title">{t('jw.account.title')}</h2>
    <p className="dcu-jwacct-desc">{t('jw.account.desc')}</p>

    <div className="dcu-jwacct-state" data-configured={configured}>
      {configured
        ? t('jw.account.configured').replace('{user}', username)
        : t('jw.account.notConfigured')}
      {updatedAt !== '' && <span className="dcu-jwacct-time">{t('jw.account.updatedAt').replace('{time}', updatedAt.replace('T', ' ').slice(0, 19))}</span>}
    </div>

    <label className="dcu-jwacct-field">
      <span>{t('jw.dialog.username')}</span>
      <input
        type="text"
        autoComplete="username"
        value={username}
        data-dcu-jw-acct-username=""
        disabled={busy}
        onChange={event => { setUsername(event.target.value) }}
      />
    </label>
    <label className="dcu-jwacct-field">
      <span>{t('jw.dialog.password')}</span>
      <input
        type="password"
        autoComplete="current-password"
        value={password}
        placeholder={configured ? t('jw.account.passwordKeep') : ''}        data-dcu-jw-acct-password=""
        disabled={busy}
        onChange={event => { setPassword(event.target.value) }}
      />
    </label>

    {message !== undefined && <p className="dcu-jwacct-msg" data-kind={message.kind} role={message.kind === 'error' ? 'alert' : undefined}>{message.text}</p>}

    <div className="dcu-jwacct-actions">
      <button type="button" className="dcu-jwacct-save" onClick={() => { void save() }} disabled={busy} data-dcu-jw-acct-save="">
        {busy ? t('jw.account.saving') : t('jw.account.save')}
      </button>
      <button type="button" className="dcu-jwacct-clear" onClick={() => { void clear() }} disabled={busy || !configured}>
        {t('jw.account.clear')}
      </button>
    </div>

    <p className="dcu-jwacct-note">{t('jw.account.storageNote')}</p>
  </div>
}

const ACCOUNT_STYLE = `
.dcu-jwacct{max-width:560px;font:13px/20px var(--dsw-font-family,system-ui);color:var(--dsw-alias-label-primary,#23292b)}
.dcu-jwacct-title{margin:0 0 6px;font-size:16px;font-weight:600}
.dcu-jwacct-desc{margin:0 0 14px;font-size:12px;line-height:19px;color:var(--dcu-sidebar-tertiary,#5b6961)}
body[data-ds-dark-theme] .dcu-jwacct-desc{color:rgba(255,255,255,.6)}
.dcu-jwacct-state{display:flex;flex-wrap:wrap;gap:8px;align-items:center;padding:9px 11px;margin-bottom:16px;border-radius:8px;font-size:12px;background:#eef7f0;color:#1d6b36;border:1px solid rgba(21,169,60,.2)}
.dcu-jwacct-state[data-configured=false]{background:#fdf3e2;color:#7a5312;border-color:rgba(186,124,26,.24)}
body[data-ds-dark-theme] .dcu-jwacct-state{background:rgba(21,169,60,.14);color:#a8e0b8;border-color:rgba(21,169,60,.26)}
body[data-ds-dark-theme] .dcu-jwacct-state[data-configured=false]{background:rgba(186,124,26,.14);color:#f0d3a4;border-color:rgba(186,124,26,.3)}
.dcu-jwacct-time{opacity:.7}
.dcu-jwacct-field{display:flex;flex-direction:column;gap:5px;margin-bottom:12px;font-size:12px}
.dcu-jwacct-field input{font:inherit;font-size:13px;padding:7px 9px;border-radius:8px;border:1px solid rgba(0,0,0,.16);background:var(--dsw-alias-bg-base,#fff);color:inherit;outline:none;max-width:320px}
.dcu-jwacct-field input:focus{border-color:#15a93c;box-shadow:0 0 0 3px rgba(21,169,60,.16)}
body[data-ds-dark-theme] .dcu-jwacct-field input{background:#1b201d;border-color:rgba(255,255,255,.18)}
.dcu-jwacct-actions{display:flex;gap:8px;margin:4px 0 12px}
.dcu-jwacct-save,.dcu-jwacct-clear{appearance:none;font:inherit;font-size:13px;padding:7px 16px;border-radius:8px;cursor:pointer;border:1px solid rgba(0,0,0,.14);background:transparent;color:inherit}
.dcu-jwacct-save{border-color:transparent;background:#15a93c;color:#fff;font-weight:600}
.dcu-jwacct-save:hover:not(:disabled){background:#12902f}
.dcu-jwacct-clear:hover:not(:disabled){background:rgba(0,0,0,.05)}
.dcu-jwacct-save:disabled,.dcu-jwacct-clear:disabled{opacity:.55;cursor:default}
body[data-ds-dark-theme] .dcu-jwacct-clear{border-color:rgba(255,255,255,.18)}
.dcu-jwacct-msg{margin:0 0 12px;padding:7px 9px;border-radius:8px;font-size:12px;line-height:17px}
.dcu-jwacct-msg[data-kind=ok]{background:rgba(21,169,60,.12);color:#1d6b36}
.dcu-jwacct-msg[data-kind=error]{background:rgba(186,50,50,.1);color:#a63232}
body[data-ds-dark-theme] .dcu-jwacct-msg[data-kind=ok]{color:#a8e0b8}
body[data-ds-dark-theme] .dcu-jwacct-msg[data-kind=error]{color:#f0a8a8}
.dcu-jwacct-note{margin:0;font-size:11.5px;line-height:17px;color:var(--dcu-sidebar-tertiary,#5b6961);opacity:.85}
`
