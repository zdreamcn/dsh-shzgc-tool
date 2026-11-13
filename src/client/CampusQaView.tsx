/**
 * 校内问答 —— 用腾讯 ima 问答知识库回答问题。
 *
 * ## 走哪条路
 *
 * **ima 网页端接口**（`/cgi-bin/assistant/qa`），不是官方 OpenAPI。
 *
 * 为什么不用官方 OpenAPI：它只开放了「文件名搜索」，**没有问答能力**。
 * 实测 `search_knowledge` 只匹配文件名（「图书馆」命中，「还书」「逾期」都是 0 条），
 * `highlight_content` 字段永远为空。ima 的问答能力只在网页端/客户端内部。
 *
 * 网页端接口能直接返回答案 + 检索改写后的 query，效果和 ima 网站一致。
 *
 * ## 登录态存哪
 *
 * **只存浏览器本地**（`localStorage`），不上传服务端、不落库。
 * 每次请求把整串 cookie 放在 `X-Ima-Cookie` 头里带给后端。
 *
 * 用户确认：「只存浏览器本地，更安全，换电脑重绑」。
 *
 * ## token 过期
 *
 *   token          2 小时  -> 后端自动用 refresh_token 续，前端无感
 *   refresh_token  30 天   -> 过期后弹窗让老师重新绑定
 *
 * 后端续期成功后会在响应头 `X-Ima-Token-Refresh` 带回新的 cookie 串，
 * 前端据此更新本地存储。
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { CODEX_UI_API_ENDPOINTS } from '../business-api.ts'
import { NS } from './locales.ts'

/** 浏览器本地存 ima 登录态的 key。 */
const STORAGE_KEY = 'dsh.ima.web.session'

/** ima 网页端知识库。 */
type ImaKb = {
  id: string
  name: string
  description: string
  newType: number | null
}

/** 后端返回的错误体。 */
type ErrorDetail = { code?: string; message?: string }

function loadCookie(): string {
  try {
    return window.localStorage.getItem(STORAGE_KEY) ?? ''
  } catch {
    return ''
  }
}

function saveCookie(value: string): void {
  window.localStorage.setItem(STORAGE_KEY, value)
}

function clearCookie(): void {
  window.localStorage.removeItem(STORAGE_KEY)
}

/** 调 `/api/ima-web/*`。 */
async function callImaWeb(
  path: string,
  body: Record<string, unknown>,
  cookie: string,
): Promise<{ data: unknown; newCookie: string }> {
  const response = await fetch(`${CODEX_UI_API_ENDPOINTS.imaWeb}${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-ima-cookie': cookie,
    },
    body: JSON.stringify(body),
  })
  const newCookie = response.headers.get('X-Ima-Token-Refresh') ?? ''
  const text = await response.text()
  let payload: unknown = null
  try {
    payload = JSON.parse(text)
  } catch {
    payload = null
  }
  if (!response.ok) {
    const detail = (payload as { detail?: unknown } | null)?.detail
    const message = typeof detail === 'string'
      ? detail
      : (detail as ErrorDetail | undefined)?.message ?? `HTTP ${response.status}`
    const code = (detail as ErrorDetail | undefined)?.code ?? ''
    const error = new Error(message) as Error & { code?: string }
    error.code = code
    throw error
  }
  return { data: payload, newCookie }
}

export function CampusQaView({ t }: { t: TranslateNS<typeof NS> }) {
  const [cookie, setCookie] = useState('')
  const [draft, setDraft] = useState('')
  const [binding, setBinding] = useState(false)
  const [knowledgeBases, setKnowledgeBases] = useState<ImaKb[]>([])
  const [selectedKb, setSelectedKb] = useState('')
  const [question, setQuestion] = useState('')
  const [asking, setAsking] = useState(false)
  const [answer, setAnswer] = useState('')
  const [askedQuestion, setAskedQuestion] = useState('')
  const [searchQueries, setSearchQueries] = useState<string[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [expired, setExpired] = useState(false)
  const [bindingNow, setBindingNow] = useState(false)
  /** 二维码（base64，不含 data: 前缀）。 */
  const [qrImage, setQrImage] = useState('')
  /** 绑定会话 id，轮询用。 */
  const [qrSessionId, setQrSessionId] = useState('')
  const [qrStatus, setQrStatus] = useState<'idle' | 'loading' | 'waiting' | 'failed'>('idle')

  const bound = cookie !== ''

  useEffect(() => {
    const saved = loadCookie()
    setCookie(saved)
    setBinding(saved === '')
  }, [])

  /** 统一处理"登录过期"。 */
  const handleError = useCallback((cause: unknown): void => {
    const err = cause as Error & { code?: string }
    const message = err instanceof Error ? err.message : String(cause)
    setError(message)
    if (err?.code === 'ima-login-expired' || err?.code === 'ima-not-bound') {
      setExpired(true)
      setBinding(true)
      setDraft('')
      clearCookie()
      setCookie('')
      setKnowledgeBases([])
      setSelectedKb('')
    }
  }, [])

  /** 拉知识库。 */
  const loadKnowledgeBases = useCallback(async (value: string): Promise<void> => {
    setLoading(true)
    setError('')
    try {
      const { data, newCookie } = await callImaWeb('/knowledge-bases', {}, value)
      if (newCookie !== '') {
        saveCookie(newCookie)
        setCookie(newCookie)
      }
      const items = (data as { items?: ImaKb[] }).items ?? []
      setKnowledgeBases(items)
      // 默认选第一个共享库，没有就选第一个
      setSelectedKb(prev => {
        if (items.length === 0) return ''
        if (prev !== '' && items.some(kb => kb.id === prev)) return prev
        const shared = items.find(kb => kb.newType === 1002)
        return (shared ?? items[0]).id
      })
    } catch (cause) {
      setKnowledgeBases([])
      handleError(cause)
    } finally {
      setLoading(false)
    }
  }, [handleError])

  useEffect(() => {
    if (cookie !== '') void loadKnowledgeBases(cookie)
    // selectedKb 由上面的函数内部处理，不需要进依赖
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cookie])

  /**
   * 扫码绑定：让 Host 起一个浏览器窗口，老师登录后我们读 cookie。
   *
   * ## 为什么不是前端自己扫码
   *
   * 扫码换 code 需要微信开放平台资质，我们没有。所以由 Host 起一个
   * **本机浏览器**，老师在里头正常登录 ima，Host 用 CDP 把 cookie 读出来。
   *
   * 老师全程只做一件事：扫码。
   */
  /**
   * 扫码绑定：后台起一个 **headless** 浏览器，把二维码截出来显示在页面上。
   *
   * ## 为什么要后台浏览器
   *
   * 微信的扫码 `code` 走 `redirect_uri`（ima 自己的域名），父页面跨域
   * 拿不到。所以必须有个受控浏览器旁听 `auth_login` 拿 token。
   * 用 headless 模式老师完全看不到它。
   */
  const bindByScan = async (): Promise<void> => {
    setBindingNow(true)
    setQrStatus('loading')
    setQrImage('')
    setQrSessionId('')
    setError('')
    try {
      const response = await fetch(`${CODEX_UI_API_ENDPOINTS.imaWeb}/qr/start`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      })
      const payload = await response.json() as {
        ok?: boolean
        sessionId?: string
        qr?: string
        detail?: ErrorDetail
      }
      if (!response.ok || payload.qr === undefined || payload.sessionId === undefined) {
        throw new Error(payload.detail?.message ?? t('campusQa.bindFailed'))
      }
      setQrImage(payload.qr)
      setQrSessionId(payload.sessionId)
      setQrStatus('waiting')
    } catch (cause) {
      setQrStatus('failed')
      setError(cause instanceof Error ? cause.message : t('campusQa.bindFailed'))
    } finally {
      setBindingNow(false)
    }
  }

  /*
   * 轮询扫码结果。
   *
   * 1500ms 一次，失败或成功就停。成功后把 cookie 存本地并结束绑定流程。
   */
  useEffect(() => {
    if (qrSessionId === '') return
    let alive = true
    const timer = setInterval(() => {
      void (async () => {
        try {
          const response = await fetch(
            `${CODEX_UI_API_ENDPOINTS.imaWeb}/qr/status?id=${encodeURIComponent(qrSessionId)}`,
            { method: 'POST' })
          if (!alive) return
          const payload = await response.json() as {
            status?: 'waiting' | 'success' | 'failed' | 'expired'
            cookie?: string
            message?: string
            detail?: ErrorDetail
          }
          if (!response.ok) {
            setQrStatus('failed')
            setError(payload.detail?.message ?? t('campusQa.bindFailed'))
            setQrSessionId('')
            return
          }
          if (payload.status === 'success' && payload.cookie !== undefined) {
            saveCookie(payload.cookie)
            setCookie(payload.cookie)
            setBinding(false)
            setExpired(false)
            setQrStatus('idle')
            setQrImage('')
            setQrSessionId('')
            return
          }
          if (payload.status === 'failed' || payload.status === 'expired') {
            setQrStatus('failed')
            setError(payload.message ?? t('campusQa.bindFailed'))
            setQrImage('')
            setQrSessionId('')
          }
        } catch {
          if (alive) {
            setQrStatus('failed')
            setError(t('campusQa.bindFailed'))
            setQrSessionId('')
          }
        }
      })()
    }, 1500)
    return () => { alive = false; clearInterval(timer) }
  }, [qrSessionId, t])

  const submitManual = (): void => {
    const value = draft.trim()
    if (value === '') {
      setError(t('campusQa.cookieRequired'))
      return
    }
    saveCookie(value)
    setCookie(value)
    setBinding(false)
    setExpired(false)
    setError('')
  }

  const forget = (): void => {
    clearCookie()
    setCookie('')
    setDraft('')
    setKnowledgeBases([])
    setSelectedKb('')
    setAnswer('')
    setAskedQuestion('')
    setExpired(false)
    setError('')
    setBinding(true)
  }

  const ask = async (): Promise<void> => {
    const text = question.trim()
    if (selectedKb === '') {
      setError(t('campusQa.pickKbFirst'))
      return
    }
    if (text === '') {
      setError(t('campusQa.typeQuestion'))
      return
    }
    setAsking(true)
    setError('')
    setAnswer('')
    setSearchQueries([])
    setAskedQuestion(text)
    try {
      const { data, newCookie } = await callImaWeb('/ask', {
        knowledgeBaseIds: [selectedKb],
        question: text,
      }, cookie)
      if (newCookie !== '') {
        saveCookie(newCookie)
        setCookie(newCookie)
      }
      const payload = data as { answer?: string; searchQueries?: string[] }
      setAnswer(payload.answer ?? '')
      setSearchQueries(payload.searchQueries ?? [])
    } catch (cause) {
      handleError(cause)
    } finally {
      setAsking(false)
    }
  }

  const shared = useMemo(
    () => knowledgeBases.filter(kb => kb.newType === 1002),
    [knowledgeBases],
  )
  const personal = useMemo(
    () => knowledgeBases.filter(kb => kb.newType !== 1002),
    [knowledgeBases],
  )

  const renderCard = (kb: ImaKb): JSX.Element => <article key={kb.id}
    className="dcu-cqa-card"
    data-dcu-cqa-kb={kb.id}
    data-selected={selectedKb === kb.id}
    role="button"
    tabIndex={0}
    onClick={() => { setSelectedKb(kb.id) }}
    onKeyDown={event => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault()
        setSelectedKb(kb.id)
      }
    }}>
    <strong>{kb.name}</strong>
    {kb.description !== '' && <p className="dcu-cqa-kbdesc">{kb.description}</p>}
  </article>

  return <div className="dcu-cqa-page">
    <style>{CAMPUS_QA_STYLE}</style>

    <header className="dcu-cqa-head">
      <div>
        <h3>{t('campusQa.title')}</h3>
        <p className="dcu-cqa-sub">{t('campusQa.subtitle')}</p>
      </div>
      <div className="dcu-cqa-actions">
        {bound && !binding && <button type="button" className="dcu-ttv-reload"
          disabled={loading} onClick={() => { void loadKnowledgeBases(cookie) }}>
          {loading ? t('campusQa.loading') : t('campusQa.refresh')}
        </button>}
        {bound && !binding && <button type="button" className="dcu-ttv-reload"
          onClick={() => { setBinding(true) }}>{t('campusQa.reconfigure')}</button>}
        {bound && <button type="button" className="dcu-ttv-reload" onClick={forget}>
          {t('campusQa.forget')}
        </button>}
      </div>
    </header>

    {expired && <p className="dcu-cqa-error" role="alert">{t('campusQa.expired')}</p>}

    {binding && <section className="dcu-cqa-config">
      <h4>{t('campusQa.bindTitle')}</h4>
      <p className="dcu-cqa-hint">{t('campusQa.bindHint')}</p>

      {/* 主路径：扫码 */}
      <div className="dcu-cqa-bindrow">
        {/* 没开始：显示按钮 */}
        {qrStatus === 'idle' && <button type="button" className="dcu-ttv-apply"
          data-dcu-cqa-bind=""
          disabled={bindingNow} onClick={() => { void bindByScan() }}>
          {t('campusQa.bindScan')}
        </button>}

        {/* 正在起浏览器截二维码 */}
        {qrStatus === 'loading' && <span className="dcu-cqa-wait">
          {t('campusQa.qrLoading')}
        </span>}

        {/* 二维码就绪：直接显示在页面上，老师扫这里 */}
        {qrStatus === 'waiting' && qrImage !== '' && <div className="dcu-cqa-qr">
          <img src={`data:image/png;base64,${qrImage}`} alt="ima 登录二维码"
            data-dcu-cqa-qr="" />
          <p className="dcu-cqa-qrhint">{t('campusQa.qrHint')}</p>
        </div>}

        {qrStatus === 'failed' && <button type="button" className="dcu-ttv-apply"
          data-dcu-cqa-bind=""
          onClick={() => { void bindByScan() }}>{t('campusQa.qrRetry')}</button>}

        {bound && qrStatus === 'idle' && <button type="button" className="dcu-ttv-reload"
          onClick={() => { setBinding(false) }}>{t('campusQa.cancel')}</button>}
      </div>

      {/* 兜底：手动粘贴 */}
      <details className="dcu-cqa-manual">
        <summary>{t('campusQa.manualSummary')}</summary>
        <ol className="dcu-cqa-steps">
          <li>{t('campusQa.bindStep1')}</li>
          <li>{t('campusQa.bindStep2')}</li>
          <li>{t('campusQa.bindStep3')}</li>
        </ol>
        <a className="dcu-cqa-link" href="https://ima.qq.com" target="_blank" rel="noreferrer">
          {t('campusQa.openIma')}
        </a>
        <label className="dcu-cqa-field">
          <span>{t('campusQa.cookieLabel')}</span>
          <textarea value={draft} rows={3} spellCheck={false}
            data-dcu-cqa-cookie=""
            placeholder={t('campusQa.cookiePlaceholder')}
            onChange={event => { setDraft(event.target.value) }} />
        </label>
        <div className="dcu-cqa-actions">
          <button type="button" className="dcu-ttv-reload" data-dcu-cqa-save=""
            onClick={submitManual}>{t('campusQa.saveManual')}</button>
        </div>
      </details>

      <p className="dcu-cqa-hint">{t('campusQa.storageHint')}</p>
    </section>}

    {error !== '' && !expired && <p className="dcu-cqa-error" role="alert">{error}</p>}

    {bound && !binding && <>
      {loading && <p className="dcu-cqa-hint">{t('campusQa.loading')}</p>}

      {!loading && knowledgeBases.length === 0 && error === '' && <p className="dcu-cqa-hint">
        {t('campusQa.empty')}
      </p>}

      {!loading && shared.length > 0 && <section className="dcu-cqa-section">
        <h4>{t('campusQa.shared')}</h4>
        <div className="dcu-cqa-grid">{shared.map(renderCard)}</div>
      </section>}

      {!loading && personal.length > 0 && <section className="dcu-cqa-section">
        <h4>{t('campusQa.personal')}</h4>
        <div className="dcu-cqa-grid">{personal.map(renderCard)}</div>
      </section>}

      <section className="dcu-cqa-ask">
        <label className="dcu-cqa-field">
          <span>{t('campusQa.question')}</span>
          <div className="dcu-cqa-askrow">
            <input value={question} data-dcu-cqa-question="" disabled={asking}
              placeholder={selectedKb === ''
                ? t('campusQa.pickKbFirst')
                : t('campusQa.questionPlaceholder')}
              onChange={event => { setQuestion(event.target.value) }}
              onKeyDown={event => {
                if (event.key === 'Enter' && !asking) void ask()
              }} />
            <button type="button" className="dcu-ttv-apply" data-dcu-cqa-ask=""
              disabled={asking || selectedKb === ''}
              onClick={() => { void ask() }}>
              {asking ? t('campusQa.searching') : t('campusQa.search')}
            </button>
          </div>
        </label>
      </section>

      {askedQuestion !== '' && (asking || answer !== '') && <section className="dcu-cqa-results">
        <div className="dcu-cqa-answer" data-dcu-cqa-answer="">
          <div className="dcu-cqa-answerhead">
            <strong>{t('campusQa.answer')}</strong>
            {searchQueries.length > 0 && <em className="dcu-cqa-model">
              {searchQueries[0]}
            </em>}
          </div>
          <p className="dcu-cqa-answertext">
            {asking ? t('campusQa.thinking') : answer}
          </p>
        </div>
      </section>}
    </>}
  </div>
}

const CAMPUS_QA_STYLE = `
.dcu-cqa-page{padding:18px 22px;max-width:1200px;font-size:13px}
.dcu-cqa-head{display:flex;align-items:flex-start;gap:16px;margin-bottom:14px}
.dcu-cqa-head h3{margin:0 0 4px;font-size:16px}
.dcu-cqa-sub{margin:0;font-size:12px;color:var(--dcu-ttv-slot,#6d7a72);line-height:1.6}
body[data-ds-dark-theme] .dcu-cqa-sub{color:rgba(255,255,255,.55)}
.dcu-cqa-actions{display:flex;gap:8px;margin-left:auto;flex-wrap:wrap}
.dcu-cqa-config{border:1px solid rgba(0,0,0,.1);border-radius:10px;padding:14px 16px;margin-bottom:16px}
body[data-ds-dark-theme] .dcu-cqa-config{border-color:rgba(255,255,255,.14)}
.dcu-cqa-config h4{margin:0 0 10px;font-size:14px}
.dcu-cqa-steps{margin:0 0 10px;padding-left:20px;line-height:1.9;font-size:12.5px}
.dcu-cqa-bindrow{display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:12px}
.dcu-cqa-wait{font-size:12px;color:var(--dcu-ttv-slot,#6d7a72)}
.dcu-cqa-qr{display:flex;flex-direction:column;align-items:center;gap:10px;
  width:100%;padding:8px 0 4px}
.dcu-cqa-qr img{width:200px;height:auto;image-rendering:pixelated;
  border-radius:8px;background:#fff;padding:8px;box-shadow:0 1px 6px rgba(0,0,0,.08)}
.dcu-cqa-qrhint{margin:0;font-size:12px;color:var(--dcu-ttv-slot,#6d7a72)}
body[data-ds-dark-theme] .dcu-cqa-qrhint{color:rgba(255,255,255,.55)}
body[data-ds-dark-theme] .dcu-cqa-wait{color:rgba(255,255,255,.5)}
.dcu-cqa-manual{margin-top:6px;padding-top:10px;border-top:1px dashed rgba(0,0,0,.1)}
body[data-ds-dark-theme] .dcu-cqa-manual{border-top-color:rgba(255,255,255,.12)}
.dcu-cqa-manual summary{cursor:pointer;font-size:12.5px;color:#15a93c;margin-bottom:10px}
.dcu-cqa-link{display:inline-block;margin-bottom:12px;color:#15a93c;font-size:12.5px}
.dcu-cqa-field{display:flex;flex-direction:column;gap:5px;margin-bottom:12px;max-width:640px}
.dcu-cqa-field span{font-size:12.5px;font-weight:600}
.dcu-cqa-field input,.dcu-cqa-field textarea{padding:7px 9px;border:1px solid rgba(0,0,0,.18);
  border-radius:7px;font-size:12.5px;font-family:ui-monospace,monospace;resize:vertical}
body[data-ds-dark-theme] .dcu-cqa-field input,body[data-ds-dark-theme] .dcu-cqa-field textarea{
  background:rgba(255,255,255,.06);border-color:rgba(255,255,255,.18);color:inherit}
.dcu-cqa-hint{margin:6px 0;font-size:12px;color:var(--dcu-ttv-slot,#6d7a72);line-height:1.7}
body[data-ds-dark-theme] .dcu-cqa-hint{color:rgba(255,255,255,.5)}
.dcu-cqa-error{margin:8px 0;padding:8px 12px;border-radius:8px;background:rgba(192,54,44,.1);
  color:#c0362c;font-size:12.5px;line-height:1.7}
.dcu-cqa-section{margin-bottom:18px}
.dcu-cqa-section h4{margin:0 0 10px;font-size:13.5px}
.dcu-cqa-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:10px}
.dcu-cqa-card{border:1px solid rgba(0,0,0,.1);border-radius:10px;padding:12px 14px;
  background:rgba(255,255,255,.6);cursor:pointer;transition:border-color .15s,background .15s}
body[data-ds-dark-theme] .dcu-cqa-card{background:rgba(255,255,255,.05);border-color:rgba(255,255,255,.14)}
.dcu-cqa-card:hover{border-color:#15a93c}
.dcu-cqa-card[data-selected="true"]{border-color:#15a93c;background:rgba(21,169,60,.08)}
.dcu-cqa-card strong{display:block;font-size:13.5px}
.dcu-cqa-kbdesc{margin:6px 0 0;font-size:12px;line-height:1.6;color:var(--dcu-ttv-slot,#6d7a72)}
body[data-ds-dark-theme] .dcu-cqa-kbdesc{color:rgba(255,255,255,.55)}
.dcu-cqa-ask{margin:18px 0;padding-top:14px;border-top:1px dashed rgba(0,0,0,.1)}
body[data-ds-dark-theme] .dcu-cqa-ask{border-top-color:rgba(255,255,255,.12)}
.dcu-cqa-askrow{display:flex;gap:8px;align-items:center}
.dcu-cqa-askrow input{flex:1}
.dcu-cqa-answer{border:1px solid rgba(21,169,60,.35);background:rgba(21,169,60,.06);
  border-radius:10px;padding:14px 16px}
.dcu-cqa-answerhead{display:flex;align-items:center;gap:10px;margin-bottom:8px}
.dcu-cqa-answerhead strong{font-size:13.5px}
.dcu-cqa-model{margin-left:auto;font-style:normal;font-size:11px;
  color:var(--dcu-ttv-slot,#6d7a72);max-width:60%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
body[data-ds-dark-theme] .dcu-cqa-model{color:rgba(255,255,255,.45)}
.dcu-cqa-answertext{margin:0;font-size:13.5px;line-height:1.85;white-space:pre-wrap}
`
