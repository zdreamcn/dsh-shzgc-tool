/**
 * 人培修订：上传人才培养方案 → 对照专业教学标准查缺。
 *
 * ## 界面
 *
 *     ┌──────────────────────────────────────────────────────┐
 *     │ ┌──────────────────────────────────────────────────┐ │
 *     │ │        拖拽 Word / PDF 到这里，或点击选择         │ │
 *     │ └──────────────────────────────────────────────────┘ │
 *     │                                                      │
 *     │ ✓ 新能源装备技术专业人才培养方案.docx · 4787 字       │
 *     │                                                      │
 *     │ 对照标准  [新能源装备技术专业教学标准 ▾]  [搜索其他]  │
 *     │                                                      │
 *     │ [开始查缺分析]                                        │
 *     ├──────────────────────────────────────────────────────┤
 *     │ 总体评价：方案整体符合，学时安排偏少                  │
 *     │                                                      │
 *     │ 培养目标                                      ⚠ 不足 │
 *     │   标准要求：培养德智体美劳全面发展的高素质技术…       │
 *     │   方案内容：本专业培养适应…                          │
 *     │   建议：补充「德智体美劳」和「高素质技术技能人才」表述 │
 *     └──────────────────────────────────────────────────────┘
 *
 * ## 为什么先上传再选标准
 *
 * 传完文件第一件事就是「对照哪个标准」。自动从方案文字里抓专业名
 * 匹配掉这一步，能省掉「先选标准再上传」的来回。匹配不准可以改。
 *
 * ## 结果为什么用卡片而不是表格
 *
 * 每条要展示三段文字（标准要求 / 方案内容 / 建议），表格放不下。
 * 卡片可以按维度分组，一眼看出哪里缺、哪里不足。
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { NS } from './locales.ts'
import { CODEX_UI_API_ENDPOINTS } from '../business-api.ts'

/** 一个维度的检查结果（和 Host 的 `ReviewItem` 对齐）。 */
type ReviewItem = {
  dimension: string
  status: 'match' | 'insufficient' | 'missing'
  requirement: string
  planContent: string
  suggestion: string
}

type ReviewResult = {
  verdict: string
  items: ReviewItem[]
}

/** 自动匹配出来的标准候选。 */
type Candidate = { id: string, bzmc: string, zymc: string }

type Phase = 'idle' | 'uploading' | 'ready' | 'analyzing' | 'done' | 'error'

export function TalentPlanPane({ t }: { t: TranslateNS<typeof NS> }) {
  const [phase, setPhase] = useState<Phase>('idle')
  const [error, setError] = useState('')

  /* 方案 */
  const [planText, setPlanText] = useState('')
  const [planFileName, setPlanFileName] = useState('')
  const [planLength, setPlanLength] = useState(0)

  /* 对照标准 */
  const [candidates, setCandidates] = useState<Candidate[]>([])
  const [standardId, setStandardId] = useState('')
  /** 手动搜索的结果（点「搜索其他」后才有）。 */
  const [searching, setSearching] = useState(false)
  const [keyword, setKeyword] = useState('')
  const [searchResults, setSearchResults] = useState<Candidate[]>([])

  /* 分析 */
  const [streamChars, setStreamChars] = useState(0)
  const [result, setResult] = useState<ReviewResult | null>(null)

  const abort = useRef<AbortController | null>(null)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      abort.current?.abort()
    }
  }, [])

  /** 统一的错误显示。 */
  const fail = useCallback((message: string): void => {
    setError(message)
    setPhase('error')
  }, [])

  /** 上传 + 提取 + 自动匹配标准。 */
  const upload = useCallback(async (file: File): Promise<void> => {
    setPhase('uploading')
    setError('')
    setResult(null)
    setSearchResults([])
    setKeyword('')

    try {
      /* 读成 base64 */
      const buffer = await file.arrayBuffer()
      const bytes = new Uint8Array(buffer)
      let binary = ''
      /*
       * 分块转二进制串。
       *
       * `String.fromCharCode(...chunk)` 是**展开参数**——块太大会
       * 撞 V8 的参数个数上限（约 65535）直接 RangeError。
       * 取 8 KB 留足余量。
       */
      const CHUNK = 0x2000
      for (let index = 0; index < bytes.length; index += CHUNK) {
        binary += String.fromCharCode(...bytes.subarray(index, index + CHUNK))
      }
      const base64 = btoa(binary)

      const response = await fetch(`${CODEX_UI_API_ENDPOINTS.preferences}/talent-plan/upload`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: file.name, data: base64 }),
      })
      /*
       * 先拿原始文本再解析 —— 空响应会 `JSON.parse('')` 抛
       * 「Unexpected end of JSON input」，那个提示对老师毫无意义。
       */
      const raw = await response.text()
      if (raw.trim() === '') {
        throw new Error(
          `服务没有返回内容（HTTP ${response.status}）。文件可能过大，或格式不受支持。`,
        )
      }
      let data: {
        ok?: boolean
        error?: string
        text?: string
        length?: number
        candidates?: Candidate[]
      }
      try {
        data = JSON.parse(raw) as typeof data
      } catch {
        throw new Error(`服务返回的不是 JSON（HTTP ${response.status}）：${raw.slice(0, 120)}`)
      }
      if (!alive.current) return
      if (data.ok !== true) {
        fail(data.error ?? t('talentPlan.uploadFailed'))
        return
      }

      setPlanText(data.text ?? '')
      setPlanLength(data.length ?? 0)
      setPlanFileName(file.name)
      setCandidates(data.candidates ?? [])
      setStandardId(data.candidates?.[0]?.id ?? '')
      setPhase('ready')
    } catch (cause) {
      if (!alive.current) return
      fail(cause instanceof Error ? cause.message : t('talentPlan.uploadFailed'))
    }
  }, [fail, t])

  /** 手动搜标准。 */
  const search = useCallback(async (): Promise<void> => {
    if (keyword.trim() === '') return
    setSearching(true)
    try {
      const response = await fetch(`${CODEX_UI_API_ENDPOINTS.preferences}/cvae/standards`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ page: 1, pageSize: 8, keyword: keyword.trim() }),
      })
      const data = JSON.parse(await response.text()) as {
        ok?: boolean
        list?: { id: string, bzmc: string, zymc?: string }[]
      }
      if (!alive.current) return
      setSearchResults((data.list ?? []).map(item => ({
        id: item.id,
        bzmc: item.bzmc,
        zymc: item.zymc ?? '',
      })))
    } catch {
      if (alive.current) setSearchResults([])
    } finally {
      if (alive.current) setSearching(false)
    }
  }, [keyword])

  /** 开始查缺分析（SSE）。 */
  const analyze = useCallback(async (): Promise<void> => {
    if (standardId === '') {
      fail(t('talentPlan.needStandard'))
      return
    }
    setPhase('analyzing')
    setError('')
    setStreamChars(0)
    setResult(null)

    const controller = new AbortController()
    abort.current = controller

    try {
      const response = await fetch(`${CODEX_UI_API_ENDPOINTS.preferences}/talent-plan/review`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ planText, planFileName, standardId }),
        signal: controller.signal,
      })
      if (!response.ok || response.body === null) {
        throw new Error(`请求失败（HTTP ${response.status}）`)
      }

      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      let chars = 0
      let parsed: ReviewResult | null = null
      let hostError: string | undefined
      let rawText = ''

      const handleBlock = (block: string): void => {
        let event = 'message'
        const dataLines: string[] = []
        for (const line of block.split('\n')) {
          if (line.startsWith('event:')) event = line.slice(6).trim()
          else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim())
        }
        if (dataLines.length === 0) return

        let payload: unknown
        try {
          payload = JSON.parse(dataLines.join('\n'))
        } catch {
          return
        }

        if (event === 'delta') {
          const delta = (payload as { text?: unknown }).text
          if (typeof delta === 'string') {
            chars += delta.length
            rawText += delta
            setStreamChars(chars)
          }
          return
        }
        if (event === 'done') {
          const value = (payload as { result?: unknown }).result
          if (value !== null && typeof value === 'object') {
            const record = value as { verdict?: unknown, items?: unknown }
            parsed = {
              verdict: typeof record.verdict === 'string' ? record.verdict : '',
              items: Array.isArray(record.items) ? record.items as ReviewItem[] : [],
            }
          }
          return
        }
        if (event === 'error') {
          const message = (payload as { message?: unknown }).message
          hostError = typeof message === 'string' ? message : t('talentPlan.analyzeFailed')
        }
      }

      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })

        let index = buffer.search(/\r?\n\r?\n/)
        while (index >= 0) {
          const block = buffer.slice(0, index)
          const separator = buffer.slice(index).match(/^\r?\n\r?\n/)![0]
          buffer = buffer.slice(index + separator.length)
          handleBlock(block)
          index = buffer.search(/\r?\n\r?\n/)
        }
      }
      if (buffer.trim() !== '') handleBlock(buffer)
      if (!alive.current) return

      if (hostError !== undefined) {
        fail(hostError)
        return
      }
      if (parsed === null) {
        /*
         * 模型没按 JSON 输出（偶尔会发生）。把原始文本当错误详情
         * 露出来，至少老师能看到内容，不用重跑一次。
         */
        setError(`${t('talentPlan.badOutput')}\n\n${rawText.slice(0, 2000)}`)
        setPhase('error')
        return
      }
      setResult(parsed)
      setPhase('done')
    } catch (cause) {
      if (!alive.current) return
      /* 用户自己取消的不算错误 */
      if (cause instanceof DOMException && cause.name === 'AbortError') {
        setPhase('ready')
        return
      }
      fail(cause instanceof Error ? cause.message : t('talentPlan.analyzeFailed'))
    } finally {
      abort.current = null
    }
  }, [planText, planFileName, standardId, fail, t])

  /** 重新开始（清空所有状态）。 */
  const reset = useCallback((): void => {
    abort.current?.abort()
    setPhase('idle')
    setError('')
    setPlanText('')
    setPlanFileName('')
    setPlanLength(0)
    setCandidates([])
    setStandardId('')
    setSearchResults([])
    setKeyword('')
    setResult(null)
    setStreamChars(0)
  }, [])

  /** 状态标签。 */
  const statusLabel = (status: ReviewItem['status']): string => {
    if (status === 'match') return t('talentPlan.statusMatch')
    if (status === 'insufficient') return t('talentPlan.statusInsufficient')
    return t('talentPlan.statusMissing')
  }

  const statusIcon = (status: ReviewItem['status']): string => {
    if (status === 'match') return '✓'
    if (status === 'insufficient') return '⚠'
    return '✕'
  }

  const currentStandard = candidates.find(item => item.id === standardId)
    ?? searchResults.find(item => item.id === standardId)

  return <div className="dcu-tp-pane" data-dcu-talent-review="">
    <style>{STYLE}</style>

    <div className="dcu-tp-scroll">
      {/* ---- 上传区 ---- */}
      {phase === 'idle' || phase === 'uploading'
        ? <label
          className={phase === 'uploading' ? 'dcu-tp-drop dcu-tp-drop-busy' : 'dcu-tp-drop'}
          data-dcu-tp-drop=""
          onDragOver={event => { event.preventDefault() }}
          onDrop={event => {
            event.preventDefault()
            if (phase === 'uploading') return
            const file = event.dataTransfer.files[0]
            if (file !== undefined) void upload(file)
          }}
        >
          <input
            type="file"
            /*
             * **不收 .doc** —— 旧版 Word 是 OLE 二进制格式（不是 zip），
             * `extractFileText` 读不了。传了就必然报错。
             * 要读全文得在 Word 里另存为 .docx。
             */
            accept=".docx,.pdf,.txt,.md"
            hidden
            onChange={event => {
              const file = event.target.files?.[0]
              if (file !== undefined) void upload(file)
              event.target.value = ''
            }}
          />
          <span className="dcu-tp-drop-icon">📄</span>
          <span className="dcu-tp-drop-title">
            {phase === 'uploading' ? t('talentPlan.uploading') : t('talentPlan.dropHint')}
          </span>
          <span className="dcu-tp-drop-sub">{t('talentPlan.dropSub')}</span>
        </label>
        : <>
          {/* ---- 已上传 ---- */}
          <div className="dcu-tp-file">
            <span className="dcu-tp-file-ok">✓</span>
            <span className="dcu-tp-file-name" title={planFileName}>{planFileName}</span>
            <span className="dcu-tp-file-size">
              {t('talentPlan.chars').replace('{n}', String(planLength))}
            </span>
            <button type="button" className="dcu-tp-btn" onClick={reset}>
              {t('talentPlan.reset')}
            </button>
          </div>

          {/* ---- 对照标准 ---- */}
          <div className="dcu-tp-standard">
            <div className="dcu-tp-standard-row">
              <label className="dcu-tp-label">{t('talentPlan.standard')}</label>
              {candidates.length > 0
                ? <select
                  className="dcu-tp-select"
                  data-dcu-tp-standard=""
                  value={standardId}
                  onChange={event => { setStandardId(event.target.value) }}
                >
                  {candidates.map(item => <option key={item.id} value={item.id}>
                    {item.bzmc}
                  </option>)}
                </select>
                : <span className="dcu-tp-hint">{t('talentPlan.noCandidate')}</span>}
              <button
                type="button"
                className="dcu-tp-btn"
                onClick={() => { setSearchResults([]); setKeyword('') }}
              >
                {t('talentPlan.searchOther')}
              </button>
            </div>

            {/* 手动搜索（点了「搜索其他」就一直显示） */}
            <div className="dcu-tp-standard-row">
              <input
                type="text"
                className="dcu-tp-input"
                placeholder={t('talentPlan.searchPlaceholder')}
                value={keyword}
                onChange={event => { setKeyword(event.target.value) }}
                onKeyDown={event => { if (event.key === 'Enter') void search() }}
              />
              <button type="button" className="dcu-tp-btn"
                disabled={searching || keyword.trim() === ''}
                onClick={() => { void search() }}>
                {searching ? t('talentPlan.searching') : t('talentPlan.search')}
              </button>
            </div>

            {searchResults.length > 0 && <div className="dcu-tp-results">
              {searchResults.map(item => <button
                key={item.id}
                type="button"
                className={item.id === standardId
                  ? 'dcu-tp-result dcu-tp-result-active'
                  : 'dcu-tp-result'}
                onClick={() => {
                  /* 选中手动搜的结果 —— 塞进候选表，下拉也能显示 */
                  if (!candidates.some(existing => existing.id === item.id)) {
                    setCandidates(current => [...current, item])
                  }
                  setStandardId(item.id)
                }}
              >
                {item.bzmc}
              </button>)}
            </div>}
          </div>

          {/* ---- 操作 ---- */}
          <div className="dcu-tp-actions">
            <button
              type="button"
              className="dcu-tp-btn dcu-tp-primary"
              data-dcu-tp-analyze=""
              disabled={phase === 'analyzing' || standardId === ''}
              onClick={() => { void analyze() }}
            >
              {phase === 'analyzing' ? t('talentPlan.analyzing') : t('talentPlan.analyze')}
            </button>
            {phase === 'analyzing' && <span className="dcu-tp-hint">
              {t('talentPlan.received').replace('{n}', String(streamChars))}
            </span>}
            {phase === 'analyzing' && <button
              type="button"
              className="dcu-tp-btn"
              onClick={() => { abort.current?.abort() }}
            >
              {t('talentPlan.cancel')}
            </button>}
          </div>
        </>}

      {/* ---- 错误 ---- */}
      {error !== '' && <div className="dcu-tp-error" role="alert">
        {error.split('\n').map((line, index) => <p key={index}>{line}</p>)}
      </div>}

      {/* ---- 结果 ---- */}
      {result !== null && <>
        {result.verdict !== '' && <div className="dcu-tp-verdict">
          <span className="dcu-tp-verdict-label">{t('talentPlan.verdict')}</span>
          {result.verdict}
        </div>}

        {result.items.length === 0
          ? <p className="dcu-tp-hint">{t('talentPlan.emptyResult')}</p>
          : <div className="dcu-tp-items">
            {result.items.map((item, index) => <div
              key={`${item.dimension}-${index}`}
              className="dcu-tp-item"
              data-status={item.status}
            >
              <div className="dcu-tp-item-head">
                <span className="dcu-tp-item-dim">{item.dimension}</span>
                <span className="dcu-tp-item-status">
                  {statusIcon(item.status)} {statusLabel(item.status)}
                </span>
              </div>
              {item.requirement !== '' && <div className="dcu-tp-item-row">
                <span className="dcu-tp-item-key">{t('talentPlan.requirement')}</span>
                <span className="dcu-tp-item-val">{item.requirement}</span>
              </div>}
              {item.planContent !== '' && <div className="dcu-tp-item-row">
                <span className="dcu-tp-item-key">{t('talentPlan.planContent')}</span>
                <span className="dcu-tp-item-val">{item.planContent}</span>
              </div>}
              {item.suggestion !== '' && <div className="dcu-tp-item-row">
                <span className="dcu-tp-item-key">{t('talentPlan.suggestion')}</span>
                <span className="dcu-tp-item-val">{item.suggestion}</span>
              </div>}
            </div>)}
          </div>}
      </>}
    </div>
  </div>
}

const STYLE = `
.dcu-tp-pane{display:flex;flex-direction:column;height:100%;min-height:0}
.dcu-tp-scroll{flex:1;min-height:0;overflow-y:auto;padding:16px 20px;display:flex;flex-direction:column;gap:14px}

/* ---- 上传区 ---- */
.dcu-tp-drop{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;padding:40px 20px;border:2px dashed rgba(0,0,0,.18);border-radius:12px;cursor:pointer;transition:border-color .15s,background .15s;text-align:center}
.dcu-tp-drop:hover{border-color:#16a34a;background:rgba(22,163,74,.04)}
.dcu-tp-drop-busy{cursor:default;opacity:.65}
.dcu-tp-drop-icon{font-size:30px;opacity:.6}
.dcu-tp-drop-title{font-size:13.5px;font-weight:500}
.dcu-tp-drop-sub{font-size:11.5px;color:var(--dcu-ttv-slot-text,#9ca3af)}

/* ---- 已上传 ---- */
.dcu-tp-file{display:flex;align-items:center;gap:10px;padding:10px 12px;border-radius:8px;background:rgba(22,163,74,.07);font-size:12.5px}
.dcu-tp-file-ok{color:#16a34a;font-weight:600}
.dcu-tp-file-name{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:500}
.dcu-tp-file-size{color:var(--dcu-ttv-slot-text,#6b7280);white-space:nowrap}

/* ---- 标准选择 ---- */
.dcu-tp-standard{display:flex;flex-direction:column;gap:8px}
.dcu-tp-standard-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.dcu-tp-label{font-size:12px;color:var(--dcu-ttv-slot-text,#6b7280);min-width:60px}
.dcu-tp-select,.dcu-tp-input{padding:6px 10px;border:1px solid rgba(0,0,0,.16);border-radius:6px;background:transparent;color:inherit;font-size:12.5px;outline:none}
.dcu-tp-select{flex:1;min-width:200px}
.dcu-tp-input{flex:1;min-width:200px}
.dcu-tp-select:focus,.dcu-tp-input:focus{border-color:#16a34a}
.dcu-tp-results{display:flex;flex-direction:column;gap:2px;max-height:200px;overflow-y:auto;padding:4px;border:1px solid rgba(0,0,0,.1);border-radius:8px}
.dcu-tp-result{padding:7px 10px;border:none;border-radius:6px;background:transparent;color:inherit;font:inherit;font-size:12.5px;text-align:left;cursor:pointer}
.dcu-tp-result:hover{background:rgba(22,163,74,.08)}
.dcu-tp-result-active{background:rgba(22,163,74,.14);font-weight:500}

/* ---- 按钮 ---- */
.dcu-tp-btn{padding:5px 14px;border:1px solid rgba(0,0,0,.16);border-radius:6px;background:transparent;color:inherit;font:inherit;font-size:12.5px;cursor:pointer;white-space:nowrap}
.dcu-tp-btn:hover:not(:disabled){background:rgba(0,0,0,.04)}
.dcu-tp-btn:disabled{opacity:.45;cursor:default}
.dcu-tp-primary{background:#16a34a;border-color:#16a34a;color:#fff}
.dcu-tp-primary:hover:not(:disabled){background:#15803d}
.dcu-tp-actions{display:flex;align-items:center;gap:10px}
.dcu-tp-hint{margin:0;font-size:12px;color:var(--dcu-ttv-slot-text,#9ca3af)}

/* ---- 错误 ---- */
.dcu-tp-error{font-size:12.5px;color:#c00000;background:rgba(192,0,0,.06);border-left:3px solid #c00000;padding:9px 11px;border-radius:4px}
.dcu-tp-error p{margin:0 0 6px}
.dcu-tp-error p:last-child{margin-bottom:0}

/* ---- 结果 ---- */
.dcu-tp-verdict{font-size:13px;line-height:1.7;padding:11px 13px;border-radius:8px;background:rgba(22,163,74,.07);border-left:3px solid #16a34a}
.dcu-tp-verdict-label{font-weight:600;margin-right:6px}
.dcu-tp-items{display:flex;flex-direction:column;gap:10px}
.dcu-tp-item{border:1px solid rgba(0,0,0,.1);border-radius:8px;padding:11px 13px;display:flex;flex-direction:column;gap:7px}
.dcu-tp-item[data-status=insufficient]{border-left:3px solid #f59e0b}
.dcu-tp-item[data-status=missing]{border-left:3px solid #dc2626}
.dcu-tp-item[data-status=match]{border-left:3px solid #16a34a}
.dcu-tp-item-head{display:flex;align-items:center;justify-content:space-between;gap:10px}
.dcu-tp-item-dim{font-size:13.5px;font-weight:600}
.dcu-tp-item-status{font-size:12px;white-space:nowrap}
.dcu-tp-item[data-status=insufficient] .dcu-tp-item-status{color:#b45309}
.dcu-tp-item[data-status=missing] .dcu-tp-item-status{color:#b91c1c}
.dcu-tp-item[data-status=match] .dcu-tp-item-status{color:#15803d}
.dcu-tp-item-row{display:flex;gap:8px;font-size:12.5px;line-height:1.75}
.dcu-tp-item-key{flex:none;width:64px;color:var(--dcu-ttv-slot-text,#6b7280)}
.dcu-tp-item-val{flex:1;word-break:break-word}

body[data-ds-dark-theme] .dcu-tp-drop{border-color:rgba(255,255,255,.18)}
body[data-ds-dark-theme] .dcu-tp-drop:hover{border-color:#22c55e;background:rgba(22,163,74,.1)}
body[data-ds-dark-theme] .dcu-tp-select,
body[data-ds-dark-theme] .dcu-tp-input,
body[data-ds-dark-theme] .dcu-tp-btn,
body[data-ds-dark-theme] .dcu-tp-results{border-color:rgba(255,255,255,.16)}
body[data-ds-dark-theme] .dcu-tp-btn:hover:not(:disabled){background:rgba(255,255,255,.08)}
body[data-ds-dark-theme] .dcu-tp-item{border-color:rgba(255,255,255,.12)}
body[data-ds-dark-theme] .dcu-tp-file{background:rgba(22,163,74,.14)}
`
