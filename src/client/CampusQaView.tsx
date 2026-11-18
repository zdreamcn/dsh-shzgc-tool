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
import { renderAnswer, type ImaReference } from './answer-render.ts'
import { JOIN_QR_DATA_URL } from './join-qr-data.ts'

/**
 * 学校共享知识库的固定 ID。
 *
 * 「校内问答」只认这一间库（用户要求）。用 ID 匹配而不是库名 ——
 * 老师或管理员改了库名也不会失效。
 */
const SCHOOL_KB_ID = '7526750699412447'

/** 学校共享知识库的显示名（用于提示文案）。 */
const SCHOOL_KB_NAME = '石工程教师知识库'

/**
 * 申请加入用的二维码。
 *
 * 数据在 `join-qr-data.ts` 里是硬编码的 base64 字符串 ——
 * DSH 客户端的模块表只允许 react / react-dom / primitives，
 * 引入任何别的东西都会让插件加载失败。
 *
 * 换二维码用 `python scripts/encode-join-qr.py`。
 */
const JOIN_QR = JOIN_QR_DATA_URL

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

/**
 * 读一个 SSE 流，逐事件回调。
 *
 * ## 为什么不用 EventSource
 *
 * `EventSource` 只能发 GET，而我们的 `/ask` 是 POST（要传知识和问题）。
 * 所以用 `fetch` + `ReadableStream` 自己解析 SSE。
 *
 * ## SSE 格式
 *
 *     event: delta
 *     data: {"type":"delta","text":"根据"}
 *                             ← 空行表示一个事件结束
 *
 * 一个事件的数据可能被拆到多个 chunk 里，所以要按行缓冲。
 */
async function readEventStream(
  response: Response,
  onEvent: (name: string, payload: Record<string, unknown>) => void,
): Promise<void> {
  const body = response.body
  if (body === null) return
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''

  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })

    // 按空行切事件
    let boundary = buffer.indexOf('\n\n')
    while (boundary >= 0) {
      const chunk = buffer.slice(0, boundary)
      buffer = buffer.slice(boundary + 2)

      let name = 'message'
      let data = ''
      for (const line of chunk.split('\n')) {
        if (line.startsWith('event: ')) name = line.slice(7).trim()
        else if (line.startsWith('data: ')) data += line.slice(6)
      }
      if (data !== '') {
        try {
          onEvent(name, JSON.parse(data) as Record<string, unknown>)
        } catch {
          // 不是 JSON 就跳过
        }
      }
      boundary = buffer.indexOf('\n\n')
    }
  }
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
  const [references, setReferences] = useState<ImaReference[]>([])
  /** 过程提示：正在搜索 / 检索词 / 正在阅读。 */
  const [stage, setStage] = useState('')
  const [searchTerms, setSearchTerms] = useState('')
  const [readingHint, setReadingHint] = useState('')
  /** hover 中的引用 index（空 = 不显示卡片）。 */
  const [hoverRef, setHoverRef] = useState('')
  const [hoverPos, setHoverPos] = useState<{ x: number; y: number }>({ x: 0, y: 0 })
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [expired, setExpired] = useState(false)
  const [bindingNow, setBindingNow] = useState(false)
  /** 是否已经在学校共享知识库里。 */
  const [joined, setJoined] = useState(false)
  /** 申请加入弹窗是否打开。 */
  const [joinOpen, setJoinOpen] = useState(false)
  /** 二维码（base64，不含 data: 前缀）。 */
  const [qrImage, setQrImage] = useState('')
  /** 绑定会话 id，轮询用。 */
  const [qrSessionId, setQrSessionId] = useState('')
  const [qrStatus, setQrStatus] = useState<'idle' | 'loading' | 'waiting' | 'failed'>('idle')
  /** 二维码生成的已等秒数，用来显示"正在启动浏览器 → 加载登录页"。 */
  const [qrWaitSeconds, setQrWaitSeconds] = useState(0)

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
      // 按固定 ID 判断老师是否已加入学校的共享知识库
      const inSchool = items.some(kb => kb.id === SCHOOL_KB_ID)
      setJoined(inSchool)
      // 默认选第一个共享库，没有就选第一个
      setSelectedKb(prev => {
        // 学校库优先（正常情况下它一定存在）
        if (items.some(kb => kb.id === SCHOOL_KB_ID)) return SCHOOL_KB_ID
        if (prev !== '' && items.some(kb => kb.id === prev)) return prev
        const shared = items.find(kb => kb.newType === 1002)
        return items.length === 0 ? '' : (shared ?? items[0]).id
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
    setQrWaitSeconds(0)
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
   * 二维码生成期间计时。
   *
   * 生成要 3-8 秒（起 headless 浏览器 + 加载 ima 登录页 + 等二维码渲染），
   * 光显示一行灰字老师会以为卡死。这里每秒更新一次，用来切换提示文案。
   */
  useEffect(() => {
    if (qrStatus !== 'loading') return
    const timer = setInterval(() => { setQrWaitSeconds(prev => prev + 1) }, 1000)
    return () => { clearInterval(timer) }
  }, [qrStatus])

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
    setReferences([])
    setHoverRef('')
    setStage('connecting')
    setSearchTerms('')
    setReadingHint('')
    setAskedQuestion(text)

    /*
     * 流式提问。
     *
     * ima 一次问答要 17 秒左右（实测），但它是边想边吐的。
     * 后端和 Host 已经改成逐块转发，这里用 fetch + ReadableStream
     * 边收边更新界面：
     *   status   → 「正在搜索知识库…」
     *   query    → 「检索：图书馆 借阅 规定」
     *   reading  → 「正在浏览资料」
     *   delta    → 答案逐字追加
     *   references → 引用列表
     *   done     → 收尾
     */
    try {
      const response = await fetch(`${CODEX_UI_API_ENDPOINTS.imaWeb}/ask`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-ima-cookie': cookie,
        },
        body: JSON.stringify({ knowledgeBaseIds: [selectedKb], question: text }),
      })

      const renewed = response.headers.get('X-Ima-Token-Refresh') ?? ''
      if (renewed !== '') {
        saveCookie(renewed)
        setCookie(renewed)
      }

      if (!response.ok) {
        const raw = await response.text()
        let detail: unknown = null
        try {
          detail = (JSON.parse(raw) as { detail?: unknown }).detail
        } catch {
          detail = null
        }
        const message = typeof detail === 'string'
          ? detail
          : (detail as ErrorDetail | undefined)?.message ?? `HTTP ${response.status}`
        const code = (detail as ErrorDetail | undefined)?.code ?? ''
        const error = new Error(message) as Error & { code?: string }
        error.code = code
        throw error
      }

      await readEventStream(response, (name, payload) => {
        if (name === 'status') {
          setStage(String(payload['stage'] ?? 'searching'))
          return
        }
        if (name === 'query') {
          const terms = String(payload['text'] ?? '')
          if (terms !== '') setSearchTerms(prev => prev === '' ? terms : prev)
          return
        }
        if (name === 'reading') {
          const hint = String(payload['text'] ?? '')
          if (hint !== '') setReadingHint(hint)
          return
        }
        if (name === 'delta') {
          const piece = String(payload['text'] ?? '')
          if (piece !== '') setAnswer(prev => prev + piece)
          return
        }
        if (name === 'references') {
          setReferences((payload['items'] as ImaReference[] | undefined) ?? [])
          return
        }
        if (name === 'done') {
          const finalAnswer = String(payload['answer'] ?? '')
          if (finalAnswer !== '') setAnswer(finalAnswer)
          setStage('')
          return
        }
        if (name === 'error') {
          /*
           * ## ima 把「凭证无效」说成「服务繁忙」
           *
           * token 过期时 ima 返回 `code=41 服务繁忙，请稍后重试` ——
           * 不是在说服务器忙，是登录失效了。
           *
           * 这种情况必须触发「重新扫码」，否则老师会一直重试
           *（踩过：老师看到「服务繁忙」，反复点搜索，其实该重新扫码）。
           *
           * Host 侧已经把 `code=41` 翻译成 `ima-login-expired`（走
           * JSON 响应的接口）。但**流式接口**的 HTTP 状态码是 200，
           * 错误只能通过 `error` 事件传过来 —— 这里补一道识别。
           */
          const message = String(payload['message'] ?? t('campusQa.bindFailed'))
          if (/繁忙|登录.*过期|重新扫码|凭证/i.test(message)) {
            const expiredError = new Error(message) as Error & { code?: string }
            expiredError.code = 'ima-login-expired'
            throw expiredError
          }
          throw new Error(message)
        }
      })
      setStage('')
    } catch (cause) {
      setStage('')
      handleError(cause)
    } finally {
      setAsking(false)
    }
  }

  /*
   * **只展示共享知识库**（用户要求）。
   *
   * `newType === 1002` 是 ima 的共享库标记；个人库（1001）、订阅库（1004）
   * 都不显示。理由是「校内问答」要回答的是学校的规章制度，
   * 老师自己的私人资料不该混进来，界面也更干净。
   */
  const shared = useMemo(
    () => knowledgeBases.filter(kb => kb.newType === 1002),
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
        {bound && <button type="button" className="dcu-ttv-reload"
          data-dcu-cqa-join="" onClick={() => { setJoinOpen(true) }}>
          {t('campusQa.joinApply')}
        </button>}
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

        {/*
          二维码生成中。
          要 3-8 秒（起 headless 浏览器 → 加载 ima 登录页 → 等二维码渲染），
          期间必须有明显的动效，否则老师会以为系统卡死。
        */}
        {qrStatus === 'loading' && <div className="dcu-cqa-qrloading"
          data-dcu-cqa-qrloading="">
          {/* 二维码位置的骨架框 + 转圈 */}
          <div className="dcu-cqa-qrskeleton">
            <span className="dcu-cqa-qrspinner" aria-hidden="true" />
          </div>
          <p className="dcu-cqa-qrstage">
            {qrWaitSeconds < 2
              ? t('campusQa.qrStage1')
              : qrWaitSeconds < 5
                ? t('campusQa.qrStage2')
                : t('campusQa.qrStage3')}
            <span className="dcu-cqa-qrdots" aria-hidden="true">
              <i /><i /><i />
            </span>
          </p>
          <p className="dcu-cqa-qrwaited">
            {t('campusQa.qrWaited').replace('{n}', String(qrWaitSeconds))}
          </p>
        </div>}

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

      {/*
        没加入学校共享知识库时的提示。
        比原来的空文案更明确：告诉老师下一步该干什么。
      */}
      {!loading && !joined && error === '' && <section className="dcu-cqa-notjoined"
        data-dcu-cqa-notjoined="">
        <strong>{t('campusQa.notJoinedTitle').replace('{name}', SCHOOL_KB_NAME)}</strong>
        <p className="dcu-cqa-hint">{t('campusQa.notJoinedHint')}</p>
        <button type="button" className="dcu-ttv-apply" data-dcu-cqa-join-hint=""
          onClick={() => { setJoinOpen(true) }}>{t('campusQa.joinNow')}</button>
      </section>}

      {!loading && shared.length > 0 && <section className="dcu-cqa-section">
        <h4>{t('campusQa.shared')}</h4>
        <div className="dcu-cqa-grid">{shared.map(renderCard)}</div>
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
          {/*
            过程提示：ima 要 17 秒左右，中间必须让老师看到进展。
            顺序是「正在搜索 → 检索词 → 正在阅读 → 答案逐字出现」。
          */}
          {asking && <div className="dcu-cqa-steps-live" data-dcu-cqa-progress="">
            <p className="dcu-cqa-stagelive">
              <span className="dcu-cqa-spinner" aria-hidden="true" />
              {stage === 'connecting' ? t('campusQa.stageConnecting') : t('campusQa.stageSearching')}
            </p>
            {searchTerms !== '' && <p className="dcu-cqa-stageitem">
              <span className="dcu-cqa-stagelabel">{t('campusQa.stageQuery')}</span>
              {searchTerms}
            </p>}
            {readingHint !== '' && <p className="dcu-cqa-stageitem">
              <span className="dcu-cqa-stagelabel">{t('campusQa.stageReading')}</span>
              {readingHint}
            </p>}
          </div>}

          {asking
            ? (answer !== '' && <div className="dcu-cqa-answerbody dcu-cqa-streaming">
                <div dangerouslySetInnerHTML={{
                  __html: renderAnswer(answer, references),
                }} />
                <span className="dcu-cqa-caret" aria-hidden="true" />
              </div>)
            : <>
              {/* 答案本体：marked 渲染的 HTML，引用上标可 hover */}
              <div className="dcu-cqa-answerbody"
                data-dcu-cqa-answerbody=""
                onMouseOver={event => {
                  const target = event.target as HTMLElement
                  if (!target.classList.contains('dcu-cqa-ref')) return
                  const index = target.dataset['ref'] ?? ''
                  if (index === '') return
                  const rect = target.getBoundingClientRect()
                  setHoverRef(index)
                  setHoverPos({ x: rect.left, y: rect.bottom + 8 })
                }}
                onMouseOut={event => {
                  const target = event.target as HTMLElement
                  if (!target.classList.contains('dcu-cqa-ref')) return
                  setHoverRef('')
                }}
                dangerouslySetInnerHTML={{
                  __html: renderAnswer(answer, references),
                }} />

              {/* 「已浏览」那一行：ima 网页端也有，让老师知道查了哪些文件 */}
              {references.length > 0 && <p className="dcu-cqa-browsed">
                {t('campusQa.browsed')}
                {references.map((ref, position) => <span key={ref.index}>
                  <em className="dcu-cqa-browsedname">{ref.title}</em>
                  {position < references.length - 1 ? '、' : ''}
                </span>)}
              </p>}
            </>}
        </div>
      </section>}

      {/*
        引用卡片：hover 上标时显示。
        用 fixed 定位跟着上标走，避免被答案区裁剪。
      */}
      {hoverRef !== '' && (() => {
        const reference = references.find(item => item.index === hoverRef)
        if (reference === undefined) return null
        return <div className="dcu-cqa-refcard" data-dcu-cqa-refcard=""
          style={{ left: `${hoverPos.x}px`, top: `${hoverPos.y}px` }}>
          <strong className="dcu-cqa-refcardtitle">{reference.title}</strong>
          {reference.content !== '' && <p className="dcu-cqa-refcardtext">
            {reference.content}
          </p>}
          <div className="dcu-cqa-refcardfoot">
            {reference.logoUrl !== '' && <img src={reference.logoUrl} alt=""
              className="dcu-cqa-refcardlogo" />}
            {reference.source !== '' && <span className="dcu-cqa-refcardsrc">
              {reference.source}
            </span>}
            {reference.knowledgeBase !== '' && <span className="dcu-cqa-refcardkb">
              {reference.knowledgeBase}
            </span>}
          </div>
        </div>
      })()}
    </>}

    {/* 申请加入弹窗 */}
    {joinOpen && <div className="dcu-cqa-mask" onClick={event => {
      if (event.target === event.currentTarget) setJoinOpen(false)
    }}>
      <div className="dcu-cqa-join" role="dialog" aria-modal="true"
        data-dcu-cqa-joindialog="">
        <div className="dcu-cqa-joinhead">
          <strong>{t('campusQa.joinTitle').replace('{name}', SCHOOL_KB_NAME)}</strong>
          <button type="button" className="dcu-cqa-joinclose"
            onClick={() => { setJoinOpen(false) }} aria-label={t('campusQa.cancel')}>×</button>
        </div>
        <ol className="dcu-cqa-steps">
          <li>{t('campusQa.joinStep1')}</li>
          <li>{t('campusQa.joinStep2')}</li>
          <li>{t('campusQa.joinStep3')}</li>
        </ol>
        <div className="dcu-cqa-joinqr">
          <img src={JOIN_QR} alt={t('campusQa.joinTitle').replace('{name}', SCHOOL_KB_NAME)} />
        </div>
        <p className="dcu-cqa-hint dcu-cqa-joinhint">{t('campusQa.joinApprove')}</p>
        <div className="dcu-cqa-joinactions">
          <button type="button" className="dcu-ttv-reload"
            onClick={() => { setJoinOpen(false) }}>{t('campusQa.cancel')}</button>
          <button type="button" className="dcu-ttv-apply"
            data-dcu-cqa-refresh-after-join=""
            onClick={() => {
              setJoinOpen(false)
              void loadKnowledgeBases(cookie)
            }}>{t('campusQa.joinedRefresh')}</button>
        </div>
      </div>
    </div>}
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
/* 二维码生成中的动画 */
.dcu-cqa-qrloading{display:flex;flex-direction:column;align-items:center;gap:10px;
  width:100%;padding:8px 0 4px}
.dcu-cqa-qrskeleton{position:relative;width:216px;height:216px;border-radius:10px;
  background:linear-gradient(110deg,rgba(0,0,0,.04) 8%,rgba(0,0,0,.08) 18%,rgba(0,0,0,.04) 33%);
  background-size:200% 100%;animation:dcu-cqa-shimmer 1.4s linear infinite;
  display:flex;align-items:center;justify-content:center}
body[data-ds-dark-theme] .dcu-cqa-qrskeleton{
  background:linear-gradient(110deg,rgba(255,255,255,.06) 8%,rgba(255,255,255,.12) 18%,rgba(255,255,255,.06) 33%);
  background-size:200% 100%}
@keyframes dcu-cqa-shimmer{0%{background-position:200% 0}100%{background-position:-200% 0}}
.dcu-cqa-qrspinner{width:28px;height:28px;border-radius:50%;
  border:3px solid rgba(21,169,60,.2);border-top-color:#15a93c;
  animation:dcu-cqa-spin .8s linear infinite}
.dcu-cqa-qrstage{display:flex;align-items:center;gap:2px;margin:0;font-size:12.5px;
  color:var(--dcu-ttv-slot,#6d7a72)}
body[data-ds-dark-theme] .dcu-cqa-qrstage{color:rgba(255,255,255,.6)}
.dcu-cqa-qrdots{display:inline-flex;gap:2px;margin-left:2px}
.dcu-cqa-qrdots i{width:3px;height:3px;border-radius:50%;background:currentColor;
  opacity:.3;animation:dcu-cqa-dot 1.2s ease-in-out infinite}
.dcu-cqa-qrdots i:nth-child(2){animation-delay:.2s}
.dcu-cqa-qrdots i:nth-child(3){animation-delay:.4s}
@keyframes dcu-cqa-dot{0%,80%,100%{opacity:.25}40%{opacity:1}}
.dcu-cqa-qrwaited{margin:0;font-size:11.5px;color:var(--dcu-ttv-slot,#8a948e)}
body[data-ds-dark-theme] .dcu-cqa-qrwaited{color:rgba(255,255,255,.38)}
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
/* 未加入提示 */
.dcu-cqa-notjoined{padding:18px 20px;border:1px solid rgba(255,193,7,.5);
  background:rgba(255,193,7,.08);border-radius:10px;margin-bottom:16px}
.dcu-cqa-notjoined strong{display:block;font-size:13.5px;margin-bottom:8px}
.dcu-cqa-notjoined .dcu-ttv-apply{margin-top:6px}
/* 申请弹窗 */
.dcu-cqa-mask{position:fixed;inset:0;z-index:70;display:flex;align-items:center;
  justify-content:center;background:rgba(0,0,0,.42)}
.dcu-cqa-join{width:min(420px,92vw);max-height:88vh;overflow:auto;padding:18px 20px 16px;
  border-radius:12px;background:#fff;box-shadow:0 12px 40px rgba(0,0,0,.24)}
body[data-ds-dark-theme] .dcu-cqa-join{background:#2a2d2c}
.dcu-cqa-joinhead{display:flex;align-items:flex-start;gap:12px;margin-bottom:10px}
.dcu-cqa-joinhead strong{flex:1;font-size:14px;line-height:1.5}
.dcu-cqa-joinclose{flex:none;width:24px;height:24px;padding:0;border:0;border-radius:6px;
  background:transparent;color:inherit;font-size:18px;line-height:1;cursor:pointer;opacity:.6}
.dcu-cqa-joinclose:hover{opacity:1;background:rgba(0,0,0,.06)}
.dcu-cqa-joinqr{display:flex;justify-content:center;margin:6px 0 12px}
.dcu-cqa-joinqr img{width:220px;height:auto;border-radius:10px;background:#fff;
  padding:6px;box-shadow:0 1px 8px rgba(0,0,0,.1)}
.dcu-cqa-joinhint{margin:0 0 14px!important}
.dcu-cqa-joinactions{display:flex;justify-content:flex-end;gap:8px}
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
/* 过程提示 */
.dcu-cqa-steps-live{margin:0 0 12px;padding:10px 12px;border-radius:8px;
  background:rgba(21,169,60,.06);border:1px dashed rgba(21,169,60,.3)}
.dcu-cqa-stagelive{display:flex;align-items:center;gap:8px;margin:0;font-size:12.5px;
  font-weight:600;color:#15a93c}
.dcu-cqa-stageitem{margin:6px 0 0;font-size:12px;line-height:1.7;
  color:var(--dcu-ttv-slot,#6d7a72);padding-left:20px}
body[data-ds-dark-theme] .dcu-cqa-stageitem{color:rgba(255,255,255,.55)}
.dcu-cqa-stagelabel{margin-right:6px;font-weight:600;color:var(--dcu-ttv-slot,#414a44)}
body[data-ds-dark-theme] .dcu-cqa-stagelabel{color:rgba(255,255,255,.7)}
.dcu-cqa-spinner{flex:none;width:12px;height:12px;border-radius:50%;
  border:2px solid rgba(21,169,60,.25);border-top-color:#15a93c;
  animation:dcu-cqa-spin .7s linear infinite}
@keyframes dcu-cqa-spin{to{transform:rotate(360deg)}}
/* 流式输出的光标 */
.dcu-cqa-streaming{position:relative}
.dcu-cqa-caret{display:inline-block;width:2px;height:1em;margin-left:2px;
  background:#15a93c;vertical-align:text-bottom;animation:dcu-cqa-blink 1s steps(2) infinite}
@keyframes dcu-cqa-blink{50%{opacity:0}}
/* marked 渲染出来的内容 */
.dcu-cqa-answerbody{font-size:13.5px;line-height:1.85}
.dcu-cqa-answerbody p{margin:0 0 10px}
.dcu-cqa-answerbody p:last-child{margin-bottom:0}
.dcu-cqa-answerbody h1,.dcu-cqa-answerbody h2,.dcu-cqa-answerbody h3,
.dcu-cqa-answerbody h4{margin:16px 0 8px;font-size:14px;font-weight:600;line-height:1.5}
.dcu-cqa-answerbody h1:first-child,.dcu-cqa-answerbody h2:first-child,
.dcu-cqa-answerbody h3:first-child{margin-top:0}
.dcu-cqa-answerbody ul,.dcu-cqa-answerbody ol{margin:0 0 10px;padding-left:22px}
.dcu-cqa-answerbody li{margin:4px 0}
.dcu-cqa-answerbody strong{font-weight:600}
.dcu-cqa-answerbody table{border-collapse:collapse;margin:10px 0;font-size:12.5px;width:auto}
.dcu-cqa-answerbody th,.dcu-cqa-answerbody td{border:1px solid rgba(0,0,0,.15);
  padding:6px 10px;text-align:left}
body[data-ds-dark-theme] .dcu-cqa-answerbody th,
body[data-ds-dark-theme] .dcu-cqa-answerbody td{border-color:rgba(255,255,255,.18)}
.dcu-cqa-answerbody th{background:rgba(0,0,0,.04);font-weight:600}
body[data-ds-dark-theme] .dcu-cqa-answerbody th{background:rgba(255,255,255,.06)}
.dcu-cqa-answerbody code{background:rgba(0,0,0,.06);padding:1px 5px;border-radius:4px;
  font-family:ui-monospace,monospace;font-size:12.5px}
body[data-ds-dark-theme] .dcu-cqa-answerbody code{background:rgba(255,255,255,.1)}
.dcu-cqa-answerbody a{color:#15a93c;text-decoration:none}
.dcu-cqa-answerbody blockquote{margin:8px 0;padding-left:12px;
  border-left:3px solid rgba(21,169,60,.4);color:var(--dcu-ttv-slot,#6d7a72)}
/* 引用上标 */
.dcu-cqa-ref{display:inline-block;margin:0 1px;padding:0 4px;border-radius:4px;
  background:rgba(21,169,60,.14);color:#15a93c;font-size:10.5px;font-weight:600;
  line-height:1.5;cursor:pointer;vertical-align:super;user-select:none}
.dcu-cqa-ref:hover{background:rgba(21,169,60,.26)}
/* 「已浏览」行 */
.dcu-cqa-browsed{margin:12px 0 0;font-size:12px;color:var(--dcu-ttv-slot,#6d7a72);line-height:1.7}
body[data-ds-dark-theme] .dcu-cqa-browsed{color:rgba(255,255,255,.5)}
.dcu-cqa-browsedname{font-style:normal;color:#15a93c}
/* 引用卡片 */
.dcu-cqa-refcard{position:fixed;z-index:60;max-width:380px;padding:12px 14px;
  border-radius:10px;background:#fff;box-shadow:0 6px 24px rgba(0,0,0,.16);
  border:1px solid rgba(0,0,0,.08);pointer-events:none}
body[data-ds-dark-theme] .dcu-cqa-refcard{background:#2a2d2c;border-color:rgba(255,255,255,.14)}
.dcu-cqa-refcardtitle{display:block;font-size:12.5px;line-height:1.6;margin-bottom:8px}
.dcu-cqa-refcardtext{margin:0 0 10px;padding:8px 10px;border-radius:6px;
  background:rgba(0,0,0,.03);font-size:12px;line-height:1.75;
  max-height:180px;overflow:auto}
body[data-ds-dark-theme] .dcu-cqa-refcardtext{background:rgba(255,255,255,.06)}
.dcu-cqa-refcardfoot{display:flex;align-items:center;gap:8px;font-size:11px;
  color:var(--dcu-ttv-slot,#6d7a72)}
body[data-ds-dark-theme] .dcu-cqa-refcardfoot{color:rgba(255,255,255,.45)}
.dcu-cqa-refcardlogo{width:14px;height:14px;border-radius:3px}
.dcu-cqa-refcardsrc{font-weight:600}
.dcu-cqa-refcardkb{margin-left:auto}
`
