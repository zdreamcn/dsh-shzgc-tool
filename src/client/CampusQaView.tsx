/**
 * 校内问答 —— 用腾讯 ima 的知识库回答老师的问题。
 *
 * ## 数据从哪来
 *
 * 老师自己的 **ima 账号**。他要在
 * <https://ima.qq.com/agent-interface> 拿到 `Client ID` + `API Key`
 * 填进来，我们才能以**他本人**的身份调 ima OpenAPI ——
 * 能看哪些知识库、能读哪些文件，完全由他在 ima 那边的身份决定。
 *
 * ## 凭证存哪
 *
 * **只存浏览器本地**（`localStorage`），不发到服务端保存。
 * 用户确认：「只存浏览器本机，更安全，换电脑重填」。
 *
 * Host 只在转发时把凭证透传给 `ima.qq.com`，**不落库、不写日志**。
 *
 * ## 为什么不直接 fetch ima
 *
 * `ima.qq.com` 的 OpenAPI 没有 CORS 头，浏览器直接调会被拦。
 * 所以走 Host 的 `/api/ima/wiki/{action}` 代理。
 *
 * ## 为什么不做"扫码登录自动获取"
 *
 * ima 的 API Key 是由**本地 ima 客户端**生成的（点获取才弹出来），
 * 腾讯没有提供"扫码换 Key"的接口。所以只能让老师自己去点一次。
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { CODEX_UI_API_ENDPOINTS } from '../business-api.ts'
import { NS } from './locales.ts'

/** 浏览器本地存 ima 凭证的 key。 */
const STORAGE_KEY = 'dsh.ima.credentials'

/** ima 知识库。 */
type ImaKb = {
  kbId: string
  kbName: string
  baseType: string
  contentCount: string
  description: string
  roleType: string
}

type Credentials = { clientId: string; apiKey: string }

/** 一条搜索结果。 */
type AskDoc = {
  mediaId: string
  title: string
  snippet: string
  matched: boolean
  downloadUrl: string
  note: string
}

/** 从 localStorage 读凭证。读不到或格式坏掉都返回空。 */
function loadCredentials(): Credentials {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (raw === null || raw === '') return { clientId: '', apiKey: '' }
    const parsed = JSON.parse(raw) as Partial<Credentials>
    return {
      clientId: typeof parsed.clientId === 'string' ? parsed.clientId : '',
      apiKey: typeof parsed.apiKey === 'string' ? parsed.apiKey : '',
    }
  } catch {
    return { clientId: '', apiKey: '' }
  }
}

function saveCredentials(value: Credentials): void {
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(value))
}

function clearCredentials(): void {
  window.localStorage.removeItem(STORAGE_KEY)
}

/** 调 Host 的 ima 代理。 */
async function callIma(
  action: string,
  body: Record<string, unknown>,
  credentials: Credentials,
): Promise<unknown> {
  const response = await fetch(`${CODEX_UI_API_ENDPOINTS.ima}/wiki/${action}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-ima-client-id': credentials.clientId,
      'x-ima-api-key': credentials.apiKey,
    },
    body: JSON.stringify(body),
  })
  const text = await response.text()
  let payload: unknown = null
  try {
    payload = JSON.parse(text)
  } catch {
    payload = null
  }
  if (!response.ok) {
    const detail = (payload as { detail?: unknown } | null)?.detail
    throw new Error(typeof detail === 'string' ? detail : `HTTP ${response.status}`)
  }
  return payload
}

export function CampusQaView({ t }: { t: TranslateNS<typeof NS> }) {
  const [credentials, setCredentials] = useState<Credentials>({ clientId: '', apiKey: '' })
  const [draft, setDraft] = useState<Credentials>({ clientId: '', apiKey: '' })
  const [configuring, setConfiguring] = useState(false)
  const [knowledgeBases, setKnowledgeBases] = useState<ImaKb[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  /* ---- 提问 ---- */
  const [selectedKb, setSelectedKb] = useState('')
  const [question, setQuestion] = useState('')
  const [asking, setAsking] = useState(false)
  const [docs, setDocs] = useState<AskDoc[]>([])
  const [askedQuestion, setAskedQuestion] = useState('')
  const [expandedDoc, setExpandedDoc] = useState('')
  const [answer, setAnswer] = useState('')
  const [answerModel, setAnswerModel] = useState('')

  /* 打开页面时读一次本地凭证 */
  useEffect(() => {
    const saved = loadCredentials()
    setCredentials(saved)
    setDraft(saved)
    setConfiguring(saved.clientId === '' || saved.apiKey === '')
  }, [])

  /** 拉知识库列表。 */
  const loadKnowledgeBases = useCallback(async (value: Credentials): Promise<void> => {
    setLoading(true)
    setError('')
    setNotice('')
    try {
      /*
       * ⚠️ ima 的 `limit` **上限是 20**（超过返回
       * `invalid SearchKnowledgeBaseReq.Limit: value must be inside range (0, 20]`）。
       * 所以这里固定 20，靠 `cursor` 翻页把全部知识库拉完。
       */
      const collected: Record<string, string>[] = []
      let cursor = ''
      for (let page = 0; page < 10; page += 1) {
        const payload = await callIma(
          'search_knowledge_base',
          { query: '', cursor, limit: 20 },
          value,
        ) as { data?: { info_list?: Record<string, string>[]; cursor?: string } }
        const list = payload.data?.info_list ?? []
        collected.push(...list)
        const next = payload.data?.cursor ?? ''
        if (next === '' || next === cursor || list.length === 0) break
        cursor = next
      }

      setKnowledgeBases(collected.map(item => ({
        kbId: item.kb_id ?? '',
        kbName: item.kb_name ?? '',
        baseType: item.base_type ?? '',
        contentCount: item.content_count ?? '0',
        description: item.description ?? '',
        roleType: item.role_type ?? '',
      })))
      setNotice(t('campusQa.loaded').replace('{n}', String(collected.length)))
    } catch (cause) {
      setKnowledgeBases([])
      setError(cause instanceof Error ? cause.message : t('campusQa.failed'))
    } finally {
      setLoading(false)
    }
  }, [t])

  /* 有凭证就直接拉一次 */
  useEffect(() => {
    if (credentials.clientId !== '' && credentials.apiKey !== '') {
      void loadKnowledgeBases(credentials)
    }
  }, [credentials, loadKnowledgeBases])

  /** 提问：调后端的 /ask（搜索 + 抽片段）。 */
  const askQuestion = async (): Promise<void> => {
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
    setNotice('')
    setDocs([])
    setAnswer('')
    setAnswerModel('')
    setAskedQuestion(text)
    try {
      /*
       * 调 `/answer`（Host 侧）：它先让后端检索，再用 DSH 自己的模型
       * 生成答案。后端只有检索能力 —— 模型在 Host（`ctx.llm`）。
       */
      const response = await fetch(`${CODEX_UI_API_ENDPOINTS.ima}/answer`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-ima-client-id': credentials.clientId,
          'x-ima-api-key': credentials.apiKey,
        },
        body: JSON.stringify({ knowledgeBaseId: selectedKb, question: text }),
      })
      const payload = await response.json() as {
        detail?: unknown
        answer?: string
        model?: string
        documents?: AskDoc[]
      }
      if (!response.ok) {
        const detail = payload.detail
        throw new Error(typeof detail === 'string' ? detail : `HTTP ${response.status}`)
      }
      setAnswer(payload.answer ?? '')
      setAnswerModel(payload.model ?? '')
      setDocs(payload.documents ?? [])
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('campusQa.failed'))
    } finally {
      setAsking(false)
    }
  }

  const submitCredentials = (): void => {
    const value = { clientId: draft.clientId.trim(), apiKey: draft.apiKey.trim() }
    if (value.clientId === '' || value.apiKey === '') {
      setError(t('campusQa.needBoth'))
      return
    }
    saveCredentials(value)
    setCredentials(value)
    setConfiguring(false)
  }

  const forget = (): void => {
    clearCredentials()
    const empty = { clientId: '', apiKey: '' }
    setCredentials(empty)
    setDraft(empty)
    setKnowledgeBases([])
    setConfiguring(true)
    setNotice('')
    setError('')
  }

  const configured = credentials.clientId !== '' && credentials.apiKey !== ''
  const shared = useMemo(
    () => knowledgeBases.filter(kb => kb.baseType !== '个人知识库'),
    [knowledgeBases],
  )
  const personal = useMemo(
    () => knowledgeBases.filter(kb => kb.baseType === '个人知识库'),
    [knowledgeBases],
  )

  return <div className="dcu-cqa-page">
    <style>{CAMPUS_QA_STYLE}</style>

    <header className="dcu-cqa-head">
      <div>
        <h3>{t('campusQa.title')}</h3>
        <p className="dcu-cqa-sub">{t('campusQa.subtitle')}</p>
      </div>
      <div className="dcu-cqa-actions">
        {configured && !configuring && <button type="button" className="dcu-ttv-reload"
          disabled={loading} onClick={() => { void loadKnowledgeBases(credentials) }}>
          {loading ? t('campusQa.loading') : t('campusQa.refresh')}
        </button>}
        {configured && !configuring && <button type="button" className="dcu-ttv-reload"
          onClick={() => { setConfiguring(true) }}>{t('campusQa.reconfigure')}</button>}
        {configured && <button type="button" className="dcu-ttv-reload" onClick={forget}>
          {t('campusQa.forget')}
        </button>}
      </div>
    </header>

    {configuring && <section className="dcu-cqa-config">
      <h4>{t('campusQa.configTitle')}</h4>
      <ol className="dcu-cqa-steps">
        <li>{t('campusQa.step1')}</li>
        <li>{t('campusQa.step2')}</li>
        <li>{t('campusQa.step3')}</li>
      </ol>
      <a className="dcu-cqa-link" href="https://ima.qq.com/agent-interface"
        target="_blank" rel="noreferrer">{t('campusQa.openIma')}</a>

      <label className="dcu-cqa-field">
        <span>{t('campusQa.clientId')}</span>
        <input value={draft.clientId} spellCheck={false}
          data-dcu-cqa-clientid=""
          onChange={event => {
            setDraft(prev => ({ ...prev, clientId: event.target.value }))
          }} />
      </label>
      <label className="dcu-cqa-field">
        <span>{t('campusQa.apiKey')}</span>
        <input value={draft.apiKey} spellCheck={false} type="password"
          data-dcu-cqa-apikey=""
          onChange={event => {
            setDraft(prev => ({ ...prev, apiKey: event.target.value }))
          }} />
      </label>
      <p className="dcu-cqa-hint">{t('campusQa.storageHint')}</p>
      <div className="dcu-cqa-actions">
        {configured && <button type="button" className="dcu-ttv-reload"
          onClick={() => { setConfiguring(false) }}>{t('campusQa.cancel')}</button>}
        <button type="button" className="dcu-ttv-apply" data-dcu-cqa-save=""
          onClick={submitCredentials}>{t('campusQa.save')}</button>
      </div>
    </section>}

    {error !== '' && <p className="dcu-cqa-error" role="alert">{error}</p>}
    {notice !== '' && <p className="dcu-cqa-notice">{notice}</p>}

    {configured && !configuring && <>
      {loading && <p className="dcu-cqa-hint">{t('campusQa.loading')}</p>}

      {!loading && knowledgeBases.length === 0 && error === '' && <p className="dcu-cqa-hint">
        {t('campusQa.empty')}
      </p>}

      {!loading && shared.length > 0 && <section className="dcu-cqa-section">
        <h4>{t('campusQa.shared')}</h4>
        <div className="dcu-cqa-grid">
          {shared.map(kb => <article key={kb.kbId} className="dcu-cqa-card"
            data-dcu-cqa-kb={kb.kbId}
            data-selected={selectedKb === kb.kbId}
            role="button" tabIndex={0}
            onClick={() => { setSelectedKb(kb.kbId) }}
            onKeyDown={event => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault()
                setSelectedKb(kb.kbId)
              }
            }}>
            <strong>{kb.kbName}</strong>
            <p className="dcu-cqa-kbmeta">
              {kb.baseType} · {t('campusQa.items').replace('{n}', kb.contentCount)}
              {kb.roleType !== '' ? ` · ${kb.roleType}` : ''}
            </p>
            {kb.description !== '' && <p className="dcu-cqa-kbdesc">{kb.description}</p>}
          </article>)}
        </div>
      </section>}

      {!loading && personal.length > 0 && <section className="dcu-cqa-section">
        <h4>{t('campusQa.personal')}</h4>
        <div className="dcu-cqa-grid">
          {personal.map(kb => <article key={kb.kbId} className="dcu-cqa-card"
            data-dcu-cqa-kb={kb.kbId}
            data-selected={selectedKb === kb.kbId}
            role="button" tabIndex={0}
            onClick={() => { setSelectedKb(kb.kbId) }}
            onKeyDown={event => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault()
                setSelectedKb(kb.kbId)
              }
            }}>
            <strong>{kb.kbName}</strong>
            <p className="dcu-cqa-kbmeta">
              {kb.baseType} · {t('campusQa.items').replace('{n}', kb.contentCount)}
              {kb.roleType !== '' ? ` · ${kb.roleType}` : ''}
            </p>
            {kb.description !== '' && <p className="dcu-cqa-kbdesc">{kb.description}</p>}
          </article>)}
        </div>
      </section>}

      {/* 提问区 */}
      <section className="dcu-cqa-ask">
        <label className="dcu-cqa-field">
          <span>{t('campusQa.question')}</span>
          <div className="dcu-cqa-askrow">
            <input
              value={question}
              data-dcu-cqa-question=""
              placeholder={selectedKb === ''
                ? t('campusQa.pickKbFirst')
                : t('campusQa.questionPlaceholder')}
              disabled={asking}
              onChange={event => { setQuestion(event.target.value) }}
              onKeyDown={event => {
                if (event.key === 'Enter' && !asking) void askQuestion()
              }} />
            <button type="button" className="dcu-ttv-apply" data-dcu-cqa-ask=""
              disabled={asking || selectedKb === ''}
              onClick={() => { void askQuestion() }}>
              {asking ? t('campusQa.searching') : t('campusQa.search')}
            </button>
          </div>
        </label>
        <p className="dcu-cqa-hint">{t('campusQa.searchHint')}</p>
      </section>

      {/* 结果 */}
      {!asking && askedQuestion !== '' && <section className="dcu-cqa-results">
        {/* 答案（模型生成） */}
        {answer !== '' && <div className="dcu-cqa-answer" data-dcu-cqa-answer="">
          <div className="dcu-cqa-answerhead">
            <strong>{t('campusQa.answer')}</strong>
            {answerModel !== '' && <em className="dcu-cqa-model">{answerModel}</em>}
          </div>
          <p className="dcu-cqa-answertext">{answer}</p>
        </div>}

        <h4 className="dcu-cqa-refhead">
          {t('campusQa.results').replace('{q}', askedQuestion)
            .replace('{n}', String(docs.length))}
        </h4>

        {docs.length === 0 && <p className="dcu-cqa-hint">{t('campusQa.noResult')}</p>}

        {docs.map((doc, index) => {
          const open = expandedDoc === doc.mediaId
          return <article key={doc.mediaId} className="dcu-cqa-doc"
            data-dcu-cqa-doc={doc.mediaId}>
            <header className="dcu-cqa-dochead">
              <strong>{index + 1}. {doc.title}</strong>
              <div className="dcu-cqa-docactions">
                {doc.snippet !== '' && <button type="button" className="dcu-ttv-reload"
                  onClick={() => { setExpandedDoc(open ? '' : doc.mediaId) }}>
                  {open ? t('campusQa.collapse') : t('campusQa.expand')}
                </button>}
                {doc.downloadUrl !== '' && <a className="dcu-cqa-link"
                  href={doc.downloadUrl} target="_blank" rel="noreferrer">
                  {t('campusQa.openFile')}
                </a>}
              </div>
            </header>
            {doc.note !== '' && <p className="dcu-cqa-hint">{doc.note}</p>}
            {doc.snippet !== '' && (open
              ? <pre className="dcu-cqa-snippet">{doc.snippet}</pre>
              : <p className="dcu-cqa-snippet-short">
                {doc.snippet.slice(0, 160).replace(/\s+/g, ' ')}…
              </p>)}
          </article>
        })}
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
.dcu-cqa-link{color:#15a93c;font-size:12.5px}
.dcu-cqa-config .dcu-cqa-link{display:inline-block;margin-bottom:12px}
.dcu-cqa-field{display:flex;flex-direction:column;gap:5px;margin-bottom:12px;max-width:520px}
.dcu-cqa-field span{font-size:12.5px;font-weight:600}
.dcu-cqa-field input{padding:7px 9px;border:1px solid rgba(0,0,0,.18);border-radius:7px;font-size:13px}
body[data-ds-dark-theme] .dcu-cqa-field input{background:rgba(255,255,255,.06);border-color:rgba(255,255,255,.18);color:inherit}
.dcu-cqa-hint{margin:6px 0;font-size:12px;color:var(--dcu-ttv-slot,#6d7a72);line-height:1.7}
body[data-ds-dark-theme] .dcu-cqa-hint{color:rgba(255,255,255,.5)}
.dcu-cqa-error{margin:8px 0;padding:8px 12px;border-radius:8px;background:rgba(192,54,44,.1);color:#c0362c;font-size:12.5px}
.dcu-cqa-notice{margin:8px 0;padding:8px 12px;border-radius:8px;background:rgba(21,169,60,.1);color:#15a93c;font-size:12.5px}
.dcu-cqa-section{margin-bottom:18px}
.dcu-cqa-section h4{margin:0 0 10px;font-size:13.5px}
.dcu-cqa-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:10px}
.dcu-cqa-card{border:1px solid rgba(0,0,0,.1);border-radius:10px;padding:12px 14px;background:rgba(255,255,255,.6)}
body[data-ds-dark-theme] .dcu-cqa-card{background:rgba(255,255,255,.05);border-color:rgba(255,255,255,.14)}
.dcu-cqa-card strong{display:block;font-size:13.5px;margin-bottom:4px}
.dcu-cqa-kbmeta{margin:0;font-size:11.5px;color:var(--dcu-ttv-slot,#6d7a72)}
body[data-ds-dark-theme] .dcu-cqa-kbmeta{color:rgba(255,255,255,.5)}
.dcu-cqa-kbdesc{margin:6px 0 0;font-size:12px;line-height:1.6;color:var(--dcu-ttv-slot,#6d7a72)}
.dcu-cqa-card{cursor:pointer;transition:border-color .15s,background .15s}
.dcu-cqa-card:hover{border-color:#15a93c}
.dcu-cqa-card[data-selected="true"]{border-color:#15a93c;background:rgba(21,169,60,.08)}
.dcu-cqa-ask{margin:18px 0;padding-top:14px;border-top:1px dashed rgba(0,0,0,.1)}
body[data-ds-dark-theme] .dcu-cqa-ask{border-top-color:rgba(255,255,255,.12)}
.dcu-cqa-askrow{display:flex;gap:8px;align-items:center}
.dcu-cqa-askrow input{flex:1;padding:8px 10px;border:1px solid rgba(0,0,0,.18);border-radius:7px;font-size:13px}
body[data-ds-dark-theme] .dcu-cqa-askrow input{background:rgba(255,255,255,.06);border-color:rgba(255,255,255,.18);color:inherit}
.dcu-cqa-results h4{margin:0 0 10px;font-size:13.5px}
.dcu-cqa-refhead{margin-top:16px!important}
.dcu-cqa-answer{border:1px solid rgba(21,169,60,.35);background:rgba(21,169,60,.06);
  border-radius:10px;padding:14px 16px;margin-bottom:8px}
.dcu-cqa-answerhead{display:flex;align-items:center;gap:10px;margin-bottom:8px}
.dcu-cqa-answerhead strong{font-size:13.5px}
.dcu-cqa-model{margin-left:auto;font-style:normal;font-size:11px;
  color:var(--dcu-ttv-slot,#6d7a72);font-family:ui-monospace,monospace}
body[data-ds-dark-theme] .dcu-cqa-model{color:rgba(255,255,255,.45)}
.dcu-cqa-answertext{margin:0;font-size:13.5px;line-height:1.85;white-space:pre-wrap}
.dcu-cqa-doc{border:1px solid rgba(0,0,0,.1);border-radius:10px;padding:12px 14px;margin-bottom:10px}
body[data-ds-dark-theme] .dcu-cqa-doc{border-color:rgba(255,255,255,.14)}
.dcu-cqa-dochead{display:flex;gap:12px;align-items:flex-start;margin-bottom:6px}
.dcu-cqa-dochead strong{flex:1;font-size:13px;line-height:1.5}
.dcu-cqa-docactions{display:flex;gap:8px;flex:none;align-items:center}
.dcu-cqa-snippet{margin:8px 0 0;padding:10px 12px;border-radius:8px;background:rgba(0,0,0,.03);
  font-family:inherit;font-size:12.5px;line-height:1.75;white-space:pre-wrap;max-height:340px;overflow:auto}
body[data-ds-dark-theme] .dcu-cqa-snippet{background:rgba(255,255,255,.05)}
.dcu-cqa-snippet-short{margin:6px 0 0;font-size:12.5px;line-height:1.7;color:var(--dcu-ttv-slot,#6d7a72)}
body[data-ds-dark-theme] .dcu-cqa-snippet-short{color:rgba(255,255,255,.55)}
body[data-ds-dark-theme] .dcu-cqa-kbdesc{color:rgba(255,255,255,.55)}
`
