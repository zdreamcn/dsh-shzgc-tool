/**
 * 请假审批系统（易班）登录弹窗。
 *
 * 验证码由服务端判定，前端无法绕过，所以这里的设计是：
 *   - 弹窗打开时自动拉一张验证码，**放大显示**（原图只有 75×30，直接看很难辨认）
 *   - 「换一张」在同一会话内重新取图，旧验证码随之失效
 *   - 账号密码可勾选「记住」，存本机 Profile，下次预填
 *
 * 登录成功只表示拿到了会话 Cookie；后续业务功能另做。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { NS } from './locales.ts'
import { CODEX_UI_API_ENDPOINTS } from '../business-api.ts'
import { DIALOG_SHARED_STYLE, YIBAN_LOGIN_STYLE } from './dialog-style.ts'

export type YibanLoginStatus = {
  loggedIn: boolean
  username: string
  loggedInAt: string
  hasSavedPassword: boolean
}

/** 查登录状态。 */
export async function fetchYibanStatus(): Promise<YibanLoginStatus> {
  const response = await fetch(CODEX_UI_API_ENDPOINTS.yibanLogin, { cache: 'no-store' })
  if (!response.ok) throw new Error(`状态查询失败（${response.status}）`)
  const data = await response.json() as Partial<YibanLoginStatus> & { ok?: boolean }
  return {
    loggedIn: data.loggedIn === true,
    username: typeof data.username === 'string' ? data.username : '',
    loggedInAt: typeof data.loggedInAt === 'string' ? data.loggedInAt : '',
    hasSavedPassword: data.hasSavedPassword === true,
  }
}

type CaptchaPayload = { ok?: boolean; sessionId?: string; image?: string; error?: string }

/** 取一张新验证码（不带 sessionId 即新建会话）。 */
export async function fetchCaptcha(sessionId?: string): Promise<{ sessionId: string; image: string }> {
  const body: Record<string, unknown> = sessionId === undefined
    ? { action: 'captcha' }
    : { action: 'refresh', sessionId }
  const response = await fetch(CODEX_UI_API_ENDPOINTS.yibanLogin, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  const data = await response.json() as CaptchaPayload
  if (data.ok !== true || typeof data.sessionId !== 'string' || typeof data.image !== 'string') {
    throw new Error(data.error ?? '获取验证码失败。')
  }
  return { sessionId: data.sessionId, image: data.image }
}

export type LoginSubmitResult = { ok: boolean; error: string; username: string }

/** 提交登录。 */
export async function submitYibanLogin(input: {
  sessionId: string
  username: string
  password: string
  captcha: string
  remember: boolean
}): Promise<LoginSubmitResult> {
  const response = await fetch(CODEX_UI_API_ENDPOINTS.yibanLogin, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'login', ...input }),
  })
  const data = await response.json() as { ok?: boolean; error?: string; username?: string }
  return {
    ok: data.ok === true,
    error: typeof data.error === 'string' ? data.error : '',
    username: typeof data.username === 'string' ? data.username : '',
  }
}

/** 退出登录（清除会话，保留已存账号密码）。 */
export async function logoutYiban(): Promise<void> {
  await fetch(CODEX_UI_API_ENDPOINTS.yibanLogin, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'logout' }),
  })
}

export type YibanLoginDialogProps = {
  t: TranslateNS<typeof NS>
  /** 已保存的用户名，用于预填。 */
  initialUsername: string
  /** 是否已保存过密码。 */
  hasSavedPassword: boolean
  onClose: () => void
  /** 登录成功回调。 */
  onSuccess: (username: string) => void
}

export function YibanLoginDialog({
  t, initialUsername, hasSavedPassword, onClose, onSuccess,
}: YibanLoginDialogProps) {
  const [sessionId, setSessionId] = useState('')
  const [image, setImage] = useState('')
  const [username, setUsername] = useState(initialUsername)
  const [password, setPassword] = useState('')
  const [captcha, setCaptcha] = useState('')
  const [remember, setRemember] = useState(hasSavedPassword)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [ok, setOk] = useState(false)
  const alive = useRef(true)

  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  /**
   * 拉验证码。首次新建会话，换图时复用同一会话。
   *
   * @param keepMessage 为 true 时不清空提示文字。
   *   登录失败后要保留服务端给的原因，否则换图时那句「验证码错误」
   *   会被 load 开头的一句 setMessage('') 抹掉，用户看不到失败原因。
   */
  const load = useCallback(async (reuse: string, keepMessage = false) => {
    try {
      if (!keepMessage) setMessage('')
      const result = await fetchCaptcha(reuse === '' ? undefined : reuse)
      if (!alive.current) return
      setSessionId(result.sessionId)
      setImage(result.image)
      // 换图后旧的输入已失效，清空避免用户以为是新的
      if (reuse !== '') setCaptcha('')
    } catch (error) {
      if (!alive.current) return
      setMessage(error instanceof Error ? error.message : t('yiban.captchaFailed'))
    }
  }, [t])

  // 打开时自动取一张
  useEffect(() => { void load('') }, [load])

  const submit = async (): Promise<void> => {
    if (busy) return
    if (username.trim() === '') { setMessage(t('yiban.needUsername')); return }
    /*
     * 密码留空是**允许**的：勾过「保存密码」时 Host 会用已存的那份。
     * 之前这里强制非空，导致「明明保存了密码还得手输一遍」。
     * 只有既没保存、又没填，才提示必填。
     */
    if (password === '' && !hasSavedPassword) { setMessage(t('yiban.needPassword')); return }
    if (captcha.trim().length < 4) { setMessage(t('yiban.needCaptcha')); return }
    setBusy(true)
    setMessage('')
    try {
      const result = await submitYibanLogin({ sessionId, username, password, captcha, remember })
      if (!alive.current) return
      if (result.ok) {
        setOk(true)
        setMessage(t('yiban.loginOk'))
        onSuccess(result.username)
        return
      }
      setMessage(result.error)
      // 登录失败后验证码通常已失效，自动换一张省一次点击；
      // keepMessage 保证上面那句失败原因不被清掉
      await load(sessionId, true)
    } catch (error) {
      if (!alive.current) return
      setMessage(error instanceof Error ? error.message : t('yiban.loginFailed'))
    } finally {
      if (alive.current) setBusy(false)
    }
  }

  return <div className="dcu-exp-mask" role="dialog" aria-modal="true" aria-label={t('yiban.title')} data-dcu-yiban-login="">
    {/*
      登录框**自带样式**，不再依赖宿主页面。

      之前 `.dcu-exp-*` 在两个页面各定义了一份、`.dcu-yiban-*` 只在请假审批里，
      结果同一个组件在请假审批（宽 460px）和学生资料（宽 720px、圆角 14px、
      还缺一半样式）里长得不一样。现在无论从哪里打开都一致。
    */}
    <style>{DIALOG_SHARED_STYLE}{YIBAN_LOGIN_STYLE}</style>
    <div className="dcu-exp-panel dcu-yiban-panel">
      <div className="dcu-exp-head">
        <strong>{t('yiban.title')}</strong>
        <button type="button" className="dcu-exp-close" onClick={onClose} aria-label={t('timetable.export.close')}>×</button>
      </div>

      <div className="dcu-yiban-body">
        <label className="dcu-yiban-field">
          <span>{t('yiban.username')}</span>
          <input
            type="text"
            value={username}
            data-dcu-yiban-username=""
            autoComplete="username"
            onChange={event => setUsername(event.target.value)}
          />
        </label>

        <label className="dcu-yiban-field">
          <span>{t('yiban.password')}</span>
          <input
            type="password"
            value={password}
            data-dcu-yiban-password=""
            autoComplete="current-password"
            /* 已保存密码时明确告诉用户「不用再输」，否则他会以为必须重填 */
            placeholder={hasSavedPassword ? t('yiban.passwordSaved') : ''}
            onChange={event => setPassword(event.target.value)}
            onKeyDown={event => { if (event.key === 'Enter') void submit() }}
          />
        </label>

        <div className="dcu-yiban-field">
          <span>{t('yiban.captcha')}</span>
          <div className="dcu-yiban-captcha-row">
            {/*
              验证码原图只有 75×30，直接显示几乎无法辨认。
              这里固定放大到 260×104，用 pixelated 保持像素清晰而不是糊成一团。
            */}
            {image === ''
              ? <span className="dcu-yiban-captcha-empty">{t('yiban.captchaLoading')}</span>
              : <img
                className="dcu-yiban-captcha"
                src={image}
                alt={t('yiban.captcha')}
                data-dcu-yiban-captcha=""
                title={t('yiban.captchaHint')}
              />}
            <button
              type="button"
              className="dcu-ttv-reload"
              data-dcu-yiban-refresh=""
              onClick={() => { void load(sessionId) }}
            >{t('yiban.refreshCaptcha')}</button>
          </div>
          <input
            type="text"
            value={captcha}
            data-dcu-yiban-captcha-input=""
            placeholder={t('yiban.captchaPlaceholder')}
            autoComplete="off"
            maxLength={8}
            onChange={event => setCaptcha(event.target.value)}
            onKeyDown={event => { if (event.key === 'Enter') void submit() }}
          />
        </div>

        <label className="dcu-yiban-remember">
          <input
            type="checkbox"
            checked={remember}
            data-dcu-yiban-remember=""
            onChange={event => setRemember(event.target.checked)}
          />
          <span>{t('yiban.remember')}</span>
        </label>

        <p className="dcu-yiban-hint">{t('yiban.storageHint')}</p>
      </div>

      {message !== '' && <p className="dcu-yiban-msg" role="status" data-dcu-yiban-msg="" data-ok={ok}>
        {message}
      </p>}

      <div className="dcu-exp-foot">
        <span className="dcu-exp-gap" />
        <button type="button" className="dcu-exp-cancel" onClick={onClose}>{t('timetable.export.cancel')}</button>
        <button
          type="button"
          className="dcu-exp-go"
          data-dcu-yiban-submit=""
          disabled={busy || ok}
          onClick={() => { void submit() }}
        >{busy ? t('yiban.loggingIn') : t('yiban.login')}</button>
      </div>
    </div>
  </div>
}
