/**
 * 云端连接状态条（学生资料页顶部）。
 *
 * ## 为什么显示在这里
 *
 * 学生数据现在全在云端。连不上时如果只显示「暂无数据」，
 * 用户会以为没录学生 —— 实际上是网络/服务器问题。
 *
 * 这条横幅把两种情况分开：
 *   绿色：连接正常（可省略，只在展开时看地址）
 *   红色：连接失败 + **能照着做的**原因
 *
 * ## 为什么收起正常状态
 *
 * 正常时不打扰 —— 只在连不上时醒目提示。
 * 但保留一个可点的小字显示服务器地址，方便排查。
 *
 * ## 为什么错误文案要「翻译」一遍
 *
 * 以前直接把 `fetch failed` / `502` 这种原始错误丢给用户，他既不知道
 * 是网断了、服务器挂了、还是地址填错了，也不知道该做什么。现在把
 * 浏览器和 HTTP 层的原因归类成四种，每种给一句人话 + 一个动作建议：
 *
 * | 原始情况            | 归类       | 提示                                       |
 * |---------------------|------------|--------------------------------------------|
 * | fetch failed / 断网 | offline    | 连不上云端：检查网络后重试                 |
 * | 超时                | timeout    | 云端响应超时：换个网络或稍后重试           |
 * | 404 / 地址不对      | badAddress | 云端地址可能填错了：核对后点「改地址」     |
 * | 5xx                 | server     | 云端服务暂时不可用：稍后重试或联系管理员   |
 *
 * 原始错误不丢，收在 `title` 里，鼠标悬停仍能看到，排查时不至于两眼一抹黑。
 */
import { useCallback, useEffect, useState } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { CODEX_UI_API_ENDPOINTS } from '../business-api.ts'
import { NS } from './locales.ts'

type CloudStatus = {
  baseUrl: string
  reachable: boolean
  /** 原始错误（服务器或网络给的那句），排查时用。 */
  message: string
}

/** 失败原因的归类，界面据此选文案。 */
export type CloudFailureKind = 'offline' | 'timeout' | 'badAddress' | 'server'

/**
 * 把原始错误归类成可操作的原因。
 *
 * 关键字按实测常见的几种写：浏览器无网络时是 `fetch failed`，
 * 地址不通时可能是 `ENOTFOUND` / `getaddrinfo`，HTTP 层则是数字状态码。
 * 认不出来的一律当「服务器」—— 那是用户唯一能「等一等」的情况。
 */
export function classifyCloudFailure(message: string): CloudFailureKind {
  const text = message.toLowerCase()
  if (/timeout|超时|timed out|etimedout/.test(text)) return 'timeout'
  if (/404|not found|enotfound|getaddrinfo|invalid url|地址/.test(text)) return 'badAddress'
  if (/fetch failed|network|econnrefused|econnreset|网络|offline/.test(text)) return 'offline'
  return 'server'
}

const FAILURE_KEYS: Record<CloudFailureKind, 'cloud.fail.offline' | 'cloud.fail.timeout' | 'cloud.fail.badAddress' | 'cloud.fail.server'> = {
  offline: 'cloud.fail.offline',
  timeout: 'cloud.fail.timeout',
  badAddress: 'cloud.fail.badAddress',
  server: 'cloud.fail.server',
}

export function CloudBanner({ t }: { t: TranslateNS<typeof NS> }) {
  const [status, setStatus] = useState<CloudStatus | undefined>(undefined)
  const [showDetail, setShowDetail] = useState(false)
  /** 正在改地址。 */
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(async (): Promise<void> => {
    try {
      const response = await fetch(
        `${CODEX_UI_API_ENDPOINTS.studentCloud}?${new URLSearchParams({ mode: 'cloud-status' })}`,
        { cache: 'no-store' },
      )
      const data = await response.json() as Record<string, unknown>
      if (data.ok !== true) return
      setStatus({
        baseUrl: typeof data.baseUrl === 'string' ? data.baseUrl : '',
        reachable: data.reachable === true,
        message: typeof data.message === 'string' ? data.message : '',
      })
      setDraft(typeof data.baseUrl === 'string' ? data.baseUrl : '')
    } catch {
      /* 连 Host 都失败：不显示横幅，让列表自己报错 */
    }
  }, [])

  useEffect(() => { void load() }, [load])

  const save = async (): Promise<void> => {
    const url = draft.trim()
    if (url === '') return
    setBusy(true)
    try {
      const response = await fetch(
        `${CODEX_UI_API_ENDPOINTS.studentCloud}?${new URLSearchParams({ mode: 'cloud-config' })}`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ baseUrl: url }),
        },
      )
      const data = await response.json() as Record<string, unknown>
      if (data.ok === true) {
        setStatus({
          baseUrl: typeof data.baseUrl === 'string' ? data.baseUrl : url,
          reachable: data.reachable === true,
          message: typeof data.message === 'string' ? data.message : '',
        })
        setEditing(false)
      }
    } finally {
      setBusy(false)
    }
  }

  /* 状态还没拿到（刚打开）：不显示，避免闪一下 */
  if (status === undefined) return null

  /* 连接正常 + 没展开详情：只在最右侧显示一个很小的地址，不占视觉重量 */
  if (status.reachable && !showDetail && !editing) {
    return <div className="dcu-cloud-bar" data-ok="true" data-dcu-cloud-bar="ok">
      <span className="dcu-cloud-bar-text">{t('cloud.connected')}</span>
      <button type="button" className="dcu-cloud-bar-link"
        onClick={() => setShowDetail(true)}>{t('cloud.view')}</button>
    </div>
  }

  const failure = status.reachable ? 'server' : classifyCloudFailure(status.message)

  return <div className="dcu-cloud-bar" data-ok={status.reachable} data-dcu-cloud-bar={status.reachable ? 'ok' : 'error'}>
    <span className="dcu-cloud-bar-text" title={status.message}>
      {status.reachable
        ? t('cloud.connected')
        /* 归类之后的一句人话 + 该做什么；原始错误收进 title，悬停仍能看到 */
        : t(FAILURE_KEYS[failure])}
    </span>

    {editing
      ? <>
        <input className="dcu-cloud-bar-input" type="url" value={draft}
          placeholder="https://shzgczyjsxy-dsh.nobody.icu"
          onChange={event => setDraft(event.target.value)}
          spellCheck={false} />
        <button type="button" className="dcu-cloud-bar-link" disabled={busy}
          onClick={() => { void save() }}>{busy ? t('cloud.saving') : t('cloud.save')}</button>
        <button type="button" className="dcu-cloud-bar-link"
          onClick={() => { setEditing(false); setDraft(status.baseUrl) }}>{t('cloud.cancel')}</button>
      </>
      : <>
        <span className="dcu-cloud-bar-url">{status.baseUrl}</span>
        <button type="button" className="dcu-cloud-bar-link"
          onClick={() => setEditing(true)}>{t('cloud.editAddress')}</button>
        <button type="button" className="dcu-cloud-bar-link"
          onClick={() => { void load() }}>{t('cloud.retry')}</button>
        {status.reachable && <button type="button" className="dcu-cloud-bar-link"
          onClick={() => setShowDetail(false)}>{t('cloud.collapse')}</button>}
      </>}
  </div>
}

export const CLOUD_BANNER_STYLE = `
.dcu-cloud-bar{
  display:flex;align-items:center;gap:8px;flex-wrap:wrap;
  flex:none;padding:6px 10px;margin-bottom:6px;border-radius:8px;
  font-size:11.5px;border:1px solid rgba(21,169,60,.25);
  background:rgba(21,169,60,.06);color:var(--dcu-ttw-slot,#3d4a44);
}
/* 连不上：红色醒目 */
.dcu-cloud-bar[data-ok="false"]{
  border-color:rgba(209,52,56,.35);background:rgba(209,52,56,.08);color:#8f2420;
}
body[data-ds-dark-theme] .dcu-cloud-bar{
  border-color:rgba(127,215,154,.25);background:rgba(127,215,154,.08);color:#c9d6d0;
}
body[data-ds-dark-theme] .dcu-cloud-bar[data-ok="false"]{
  border-color:rgba(255,138,143,.35);background:rgba(255,138,143,.1);color:#ffb3b6;
}
.dcu-cloud-bar-text{flex:0 0 auto;font-weight:500}
.dcu-cloud-bar-url{
  flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;
  color:var(--dcu-ttw-slot,#6d7a72);font-size:11px;
}
.dcu-cloud-bar-input{
  flex:1;min-width:180px;font:inherit;font-size:11.5px;
  padding:3px 8px;border-radius:6px;
  border:1px solid rgba(0,0,0,.16);background:#fff;color:inherit;outline:none;
}
body[data-ds-dark-theme] .dcu-cloud-bar-input{background:#242827;border-color:rgba(255,255,255,.18);color:#e6ebe8}
.dcu-cloud-bar-link{
  appearance:none;font:inherit;font-size:11.5px;font-weight:500;
  padding:2px 8px;border-radius:6px;border:1px solid transparent;
  background:transparent;color:inherit;cursor:pointer;flex:none;
}
.dcu-cloud-bar-link:hover{border-color:currentColor;opacity:.8}
`
