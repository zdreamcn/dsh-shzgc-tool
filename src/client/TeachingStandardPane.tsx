/**
 * 专业教学标准：从 cvae.com.cn 拉数据，表格展示。
 *
 * ## 界面
 *
 *     ┌────────────────────────────────────────────────────────┐
 *     │ 标准类别[全部▾] 教育层次[高职专科▾] 专业大类[全部▾] [搜索]│
 *     ├────────────────────────────────────────────────────────┤
 *     │ 标准名称              │ 专业大类 │ 专业类 │ 层次 │ 发布  │
 *     ├────────────────────────────────────────────────────────┤
 *     │ 460204-新能源装备…    │ 装备制造 │ 机电… │ 高职 │02-11 │
 *     │ 500212-新能源汽车…    │ 交通运输 │ 道路… │ 高职 │02-11 │
 *     ├────────────────────────────────────────────────────────┤
 *     │                    ‹ 1 2 3 … 65 ›  共 1299 条          │
 *     └────────────────────────────────────────────────────────┘
 *
 * ## 为什么用表格
 *
 * 用户选的。1299 条数据要看「标准名 / 大类 / 专业类 / 层次 / 时间」，
 * 表格比卡片紧凑得多 —— 一屏能看 15 行，卡片只能看 4 个。
 *
 * ## 数据从哪来
 *
 * 全部经 Host 转发（`/preferences/cvae/*`）：
 *   · 接口要 AES 加密，密钥不该到前端
 *   · 对方证书链不完整，Host 侧处理 TLS
 *   · 对方没开 CORS
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { NS } from './locales.ts'
import { CODEX_UI_API_ENDPOINTS } from '../business-api.ts'

/** 一个字典项。 */
type Option = { dm: string, mc: string }

/** 列表里的一条。 */
type Standard = {
  id: string
  bzmc: string
  bzlbmc?: string
  zymc?: string
  zylmc?: string
  zydlmc?: string
  jyccmc?: string
  fbsj?: string
  fj?: string
}

const PAGE_SIZE = 20

export function TeachingStandardPane({ t }: { t: TranslateNS<typeof NS> }) {
  /* 字典 */
  const [categories, setCategories] = useState<Option[]>([])
  const [levels, setLevels] = useState<Option[]>([])
  const [majorCategories, setMajorCategories] = useState<Option[]>([])

  /* 筛选条件 */
  const [category, setCategory] = useState('')
  const [level, setLevel] = useState('')
  const [majorCategory, setMajorCategory] = useState('')
  const [keyword, setKeyword] = useState('')
  /** 「点了搜索」时才生效的条件 —— 输入框里改了但没点搜索，列表不该动。 */
  const [applied, setApplied] = useState({ category: '', level: '', majorCategory: '', keyword: '' })

  /* 数据 */
  const [list, setList] = useState<Standard[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [phase, setPhase] = useState<'loading' | 'ready' | 'error'>('loading')
  const [error, setError] = useState('')

  /** 详情弹窗。 */
  const [detail, setDetail] = useState<Standard | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)

  /**
   * 正文阅读器。
   *
   * `null` = 没打开；`'loading'` = 正在提取；数组 = 提取好了。
   * 用三种形态而不是两个变量，是为了避免「loading 为 true 但 pages 为空」
   * 这种中间态的判断。
   */
  const [pages, setPages] = useState<{ page: number, text: string }[] | null | 'loading'>(null)

  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  /* ---- 拉字典 ---- */
  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const response = await fetch(`${CODEX_UI_API_ENDPOINTS.preferences}/cvae/dicts`)
        const data = JSON.parse(await response.text()) as {
          ok?: boolean
          categories?: Option[]
          levels?: Option[]
          majorCategories?: Option[]
        }
        if (cancelled || data.ok !== true) return
        setCategories(data.categories ?? [])
        setLevels(data.levels ?? [])
        setMajorCategories(data.majorCategories ?? [])
      } catch {
        /* 字典拉不到不影响列表，只是下拉框空着 */
      }
    })()
    return () => { cancelled = true }
  }, [])

  /* ---- 教育层次变了 → 重拉专业大类 ---- */
  useEffect(() => {
    if (level === '') return
    let cancelled = false
    void (async () => {
      try {
        const response = await fetch(
          `${CODEX_UI_API_ENDPOINTS.preferences}/cvae/dicts?level=${encodeURIComponent(level)}`,
        )
        const data = JSON.parse(await response.text()) as { ok?: boolean, majorCategories?: Option[] }
        if (cancelled || data.ok !== true) return
        setMajorCategories(data.majorCategories ?? [])
        /* 换了层次，原来的大类可能不存在了 */
        setMajorCategory('')
        setApplied(current => ({ ...current, level, majorCategory: '' }))
        setPage(1)
      } catch {
        /* 忽略 */
      }
    })()
    return () => { cancelled = true }
  }, [level])

  /* ---- 拉列表 ---- */
  const load = useCallback(async (): Promise<void> => {
    setPhase('loading')
    setError('')
    try {
      const response = await fetch(`${CODEX_UI_API_ENDPOINTS.preferences}/cvae/standards`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          page,
          pageSize: PAGE_SIZE,
          category: applied.category,
          level: applied.level,
          majorCategory: applied.majorCategory,
          keyword: applied.keyword,
        }),
      })
      const data = JSON.parse(await response.text()) as {
        ok?: boolean
        error?: string
        total?: number
        list?: Standard[]
      }
      if (!alive.current) return

      if (data.ok !== true) {
        setError(data.error ?? t('standard.loadFailed'))
        setPhase('error')
        return
      }
      setList(data.list ?? [])
      setTotal(data.total ?? 0)
      setPhase('ready')
    } catch (cause) {
      if (!alive.current) return
      setError(cause instanceof Error ? cause.message : t('standard.loadFailed'))
      setPhase('error')
    }
  }, [page, applied, t])

  useEffect(() => {
    void load()
  }, [load])

  /** 点「搜索」：把当前条件应用上去，回到第 1 页。 */
  const search = useCallback((): void => {
    setApplied({ category, level, majorCategory, keyword })
    setPage(1)
  }, [category, level, majorCategory, keyword])

  /** 点「重置」。 */
  const reset = useCallback((): void => {
    setCategory('')
    setLevel('')
    setMajorCategory('')
    setKeyword('')
    setApplied({ category: '', level: '', majorCategory: '', keyword: '' })
    setPage(1)
  }, [])

  /**
   * 加载正文文字。
   *
   * 走 Host 的 `/cvae/standard-text` —— 那边用 pdfjs 的
   * `getTextContent()` 提取（纯 JS，不需要 canvas）。
   */
  const loadText = useCallback(async (item: Standard): Promise<void> => {
    setPages('loading')
    try {
      const response = await fetch(
        `${CODEX_UI_API_ENDPOINTS.preferences}/cvae/standard-text?id=${encodeURIComponent(item.id)}`,
      )
      const data = JSON.parse(await response.text()) as {
        ok?: boolean
        error?: string
        pages?: { page: number, text: string }[]
      }
      if (!alive.current) return
      if (data.ok !== true) {
        setPages([])
        return
      }
      setPages(data.pages ?? [])
    } catch {
      if (alive.current) setPages([])
    }
  }, [])

  /**
   * 下载附件。
   *
   * ## 为什么不用 `<a href>` 直接指过去
   *
   *   · 浏览器会**打开** PDF 而不是下载（还开个新标签）
   *   · 出错没有任何提示
   *   · 拿不到进度
   *
   * 走 fetch 拿 blob 再触发保存：能提示进度、能报错、
   * 而且文件名由 Host 的 `content-disposition` 决定。
   */
  const [downloading, setDownloading] = useState(false)
  const download = useCallback(async (item: Standard): Promise<void> => {
    if (item.fj === undefined || item.fj === '' || downloading) return
    setDownloading(true)
    try {
      /*
       * `title` 传给 Host —— 它用标准名称当文件名
       *（对方给的附件 id 是一串十六进制，没法用）。
       */
      const href = `${CODEX_UI_API_ENDPOINTS.preferences}/cvae/file`
        + `?fj=${encodeURIComponent(item.fj)}`
        + `&title=${encodeURIComponent(item.bzmc)}`

      const response = await fetch(href)
      if (!response.ok) {
        throw new Error(`HTTP ${String(response.status)}`)
      }

      /* 文件名优先用 content-disposition，拿不到就用标准名 */
      const disposition = response.headers.get('content-disposition') ?? ''
      const matched = /filename\*=UTF-8''([^;]+)/i.exec(disposition)
      const fallback = `${item.bzmc}.pdf`
      const fileName = matched?.[1] !== undefined
        ? decodeURIComponent(matched[1])
        : fallback

      const blob = await response.blob()
      const blobUrl = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = blobUrl
      anchor.download = fileName
      document.body.appendChild(anchor)
      anchor.click()
      document.body.removeChild(anchor)
      /* 稍后再 revoke —— 立即 revoke 在有些浏览器上会打断下载 */
      setTimeout(() => { URL.revokeObjectURL(blobUrl) }, 4000)
    } catch (error) {
      /* 失败就把错误显示在弹窗里，别静默 */
      setError(error instanceof Error ? error.message : t('standard.downloadFailed'))
    } finally {
      if (alive.current) setDownloading(false)
    }
  }, [downloading, t])

  /** 复制全文。 */
  const copyAll = useCallback((): void => {
    if (pages === null || pages === 'loading') return
    const text = pages.map(item => item.text).join('\n\n')
    void navigator.clipboard.writeText(text)
  }, [pages])

  /** 打开详情。 */
  const openDetail = useCallback(async (item: Standard): Promise<void> => {
    /* 先用列表里的数据把弹窗打开，详情回来再补全 —— 避免点了没反应 */
    setDetail(item)
    setDetailLoading(true)
    try {
      const response = await fetch(
        `${CODEX_UI_API_ENDPOINTS.preferences}/cvae/standard?id=${encodeURIComponent(item.id)}`,
      )
      const data = JSON.parse(await response.text()) as { ok?: boolean, standard?: Standard }
      if (!alive.current) return
      if (data.ok === true && data.standard !== undefined) setDetail(data.standard)
    } catch {
      /* 保持列表里的数据 */
    } finally {
      if (alive.current) setDetailLoading(false)
    }
  }, [])

  return <div className="dcu-std" data-dcu-standard="">
    <style>{STYLE}</style>

    {/* 筛选栏 */}
    <div className="dcu-std-filters">
      <label>
        <span>{t('standard.category')}</span>
        <select value={category} data-dcu-std-category=""
          onChange={event => { setCategory(event.target.value) }}>
          <option value="">{t('standard.all')}</option>
          {categories.map(item => <option key={item.dm} value={item.dm}>{item.mc}</option>)}
        </select>
      </label>

      <label>
        <span>{t('standard.level')}</span>
        <select value={level} data-dcu-std-level=""
          onChange={event => { setLevel(event.target.value) }}>
          <option value="">{t('standard.all')}</option>
          {levels.map(item => <option key={item.dm} value={item.dm}>{item.mc}</option>)}
        </select>
      </label>

      <label>
        <span>{t('standard.majorCategory')}</span>
        <select value={majorCategory} data-dcu-std-major=""
          onChange={event => { setMajorCategory(event.target.value) }}>
          <option value="">{t('standard.all')}</option>
          {majorCategories.map(item => <option key={item.dm} value={item.dm}>{item.mc}</option>)}
        </select>
      </label>

      <label className="dcu-std-grow">
        <span>{t('standard.keyword')}</span>
        <input type="text" value={keyword} data-dcu-std-keyword=""
          placeholder={t('standard.keywordPlaceholder')}
          onChange={event => { setKeyword(event.target.value) }}
          onKeyDown={event => { if (event.key === 'Enter') search() }}
        />
      </label>

      <button type="button" className="dcu-std-btn dcu-std-primary" data-dcu-std-search=""
        disabled={phase === 'loading'}
        onClick={search}>
        {phase === 'loading' ? t('standard.loading') : t('standard.search')}
      </button>
      <button type="button" className="dcu-std-btn" onClick={reset}>
        {t('standard.reset')}
      </button>
    </div>

    {/* 表格 */}
    {phase === 'error'
      ? <div className="dcu-std-error" role="alert">{error}</div>
      : <>
        <div className="dcu-std-tablewrap">
          <table className="dcu-std-table">
            <thead>
              <tr>
                <th>{t('standard.name')}</th>
                <th>{t('standard.colMajorCategory')}</th>
                <th>{t('standard.colMajorClass')}</th>
                <th>{t('standard.colLevel')}</th>
                <th>{t('standard.colDate')}</th>
              </tr>
            </thead>
            <tbody>
              {list.map(item => <tr key={item.id} data-dcu-std-row={item.id}
                onClick={() => { void openDetail(item) }}>
                <td className="dcu-std-name" title={item.bzmc}>{item.bzmc}</td>
                <td>{item.zydlmc ?? '—'}</td>
                <td>{item.zylmc ?? '—'}</td>
                <td>{item.jyccmc ?? '—'}</td>
                <td className="dcu-std-date">{item.fbsj ?? '—'}</td>
              </tr>)}
            </tbody>
          </table>
        </div>

        {/* 分页 */}
        <div className="dcu-std-footer">
          <span className="dcu-std-total">{t('standard.total').replace('{n}', String(total))}</span>
          <div className="dcu-std-pager">
            <button type="button" disabled={page <= 1}
              onClick={() => { setPage(current => Math.max(1, current - 1)) }}>‹</button>
            <span>{page} / {Math.max(1, Math.ceil(total / PAGE_SIZE))}</span>
            <button type="button" disabled={page >= Math.ceil(total / PAGE_SIZE)}
              onClick={() => { setPage(current => current + 1) }}>›</button>
          </div>
        </div>
      </>}

    {/* 详情弹窗 */}
    {detail !== null && <div className="dcu-std-mask" role="dialog" aria-modal="true"
      onMouseDown={event => {
        if (event.target === event.currentTarget) { setDetail(null); setPages(null) }
      }}>
      <div className="dcu-std-panel">
        <header className="dcu-std-panel-head">
          <h3>{detail.bzmc}</h3>
          <button type="button" className="dcu-std-close" onClick={() => { setDetail(null); setPages(null) }}>×</button>
        </header>

        <div className="dcu-std-panel-body">
          {detailLoading && <p className="dcu-std-hint">{t('standard.loading')}</p>}

          {/* 阅读器：整篇连续滚动，部分页 */}
          {pages !== null && <div className="dcu-std-reader">
            {pages === 'loading'
              ? <p className="dcu-std-hint">{t('standard.extracting')}</p>
              : pages.length === 0
                ? <p className="dcu-std-hint">{t('standard.extractFailed')}</p>
                : <>
                  <div className="dcu-std-reader-bar">
                    <button type="button" className="dcu-std-btn" onClick={copyAll}>
                      {t('standard.copyAll')}
                    </button>
                  </div>
                  {/*
                   * 整篇的 `<pre>` —— 不用分页。
                   * 页与页之间用空行隔开（原文本身有页眉页脚页码，
                   * 再加分隔线反而乱）。
                   */}
                  <pre className="dcu-std-reader-text" data-dcu-std-text="">
                    {pages.map(item => item.text).join('\n\n')}
                  </pre>
                </>}
          </div>}

          {/* 字段表：看正文时收起来，避免抢地方 */}
          {pages === null && <dl className="dcu-std-fields">
            <dt>{t('standard.category')}</dt>
            <dd>{detail.bzlbmc ?? '—'}</dd>

            <dt>{t('standard.fieldMajor')}</dt>
            <dd>{detail.zymc ?? '—'}</dd>

            <dt>{t('standard.colMajorClass')}</dt>
            <dd>{detail.zylmc ?? '—'}</dd>

            <dt>{t('standard.colMajorCategory')}</dt>
            <dd>{detail.zydlmc ?? '—'}</dd>

            <dt>{t('standard.colLevel')}</dt>
            <dd>{detail.jyccmc ?? '—'}</dd>

            <dt>{t('standard.colDate')}</dt>
            <dd>{detail.fbsj ?? '—'}</dd>
          </dl>}
        </div>

        <footer className="dcu-std-panel-foot">
          {detail.fj !== undefined && detail.fj !== ''
            ? <>
              <button type="button" className="dcu-std-btn dcu-std-primary"
                data-dcu-std-read=""
                onClick={() => { void loadText(detail) }}>
                {t('standard.read')}
              </button>
              <button type="button" className="dcu-std-btn"
                data-dcu-std-download=""
                disabled={downloading}
                onClick={() => { void download(detail) }}>
                {downloading ? t('standard.downloading') : t('standard.download')}
              </button>
            </>
            : <span className="dcu-std-hint">{t('standard.noAttachment')}</span>}
          <button type="button" className="dcu-std-btn" onClick={() => { setDetail(null); setPages(null) }}>
            {t('standard.close')}
          </button>
        </footer>
      </div>
    </div>}
  </div>
}

const STYLE = `
.dcu-std{display:flex;flex-direction:column;gap:12px;padding:16px 20px;height:100%;min-height:0}

/* ---- 筛选栏 ---- */
.dcu-std-filters{display:flex;align-items:flex-end;gap:10px;flex-wrap:wrap;flex:none}
.dcu-std-filters label{display:flex;flex-direction:column;gap:3px;font-size:11.5px}
.dcu-std-filters label>span{color:var(--dcu-ttv-slot-text,#6b7280)}
.dcu-std-filters select,.dcu-std-filters input{padding:5px 9px;border:1px solid rgba(0,0,0,.16);border-radius:6px;background:transparent;color:inherit;font-size:12.5px;outline:none;min-width:120px}
.dcu-std-filters input:focus,.dcu-std-filters select:focus{border-color:#16a34a}
.dcu-std-grow{flex:1;min-width:180px}
.dcu-std-grow input{width:100%;box-sizing:border-box}

.dcu-std-btn{padding:5px 14px;border:1px solid rgba(0,0,0,.16);border-radius:6px;background:transparent;color:inherit;font-size:12.5px;cursor:pointer;white-space:nowrap;text-decoration:none;display:inline-flex;align-items:center}
.dcu-std-btn:hover:not(:disabled){background:rgba(0,0,0,.04)}
.dcu-std-btn:disabled{opacity:.45;cursor:default}
.dcu-std-primary{background:#16a34a;border-color:#16a34a;color:#fff}
.dcu-std-primary:hover:not(:disabled){background:#15803d}

/* ---- 表格 ---- */
.dcu-std-tablewrap{flex:1;min-height:0;overflow:auto;border:1px solid rgba(0,0,0,.08);border-radius:8px}
.dcu-std-table{width:100%;border-collapse:collapse;font-size:12.5px}
.dcu-std-table thead th{position:sticky;top:0;background:rgba(0,0,0,.03);padding:8px 10px;text-align:left;font-weight:600;white-space:nowrap;border-bottom:1px solid rgba(0,0,0,.08);z-index:1}
.dcu-std-table tbody td{padding:7px 10px;border-bottom:1px solid rgba(0,0,0,.05);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:380px}
.dcu-std-table tbody tr{cursor:pointer}
.dcu-std-table tbody tr:hover{background:rgba(22,163,74,.06)}
.dcu-std-table tbody tr:last-child td{border-bottom:none}
.dcu-std-name{max-width:420px !important}
.dcu-std-date{font-variant-numeric:tabular-nums;color:var(--dcu-ttv-slot-text,#6b7280)}

/* ---- 底栏 ---- */
.dcu-std-footer{display:flex;align-items:center;gap:12px;flex:none;font-size:12px}
.dcu-std-total{color:var(--dcu-ttv-slot-text,#6b7280)}
.dcu-std-pager{margin-left:auto;display:flex;align-items:center;gap:8px}
.dcu-std-pager button{width:28px;height:26px;border:1px solid rgba(0,0,0,.14);border-radius:6px;background:transparent;color:inherit;cursor:pointer}
.dcu-std-pager button:hover:not(:disabled){background:rgba(0,0,0,.05)}
.dcu-std-pager button:disabled{opacity:.35;cursor:default}
.dcu-std-pager span{font-variant-numeric:tabular-nums}

/* ---- 错误 / 提示 ---- */
.dcu-std-error{font-size:12.5px;color:#c00000;background:rgba(192,0,0,.06);border-left:3px solid #c00000;padding:9px 11px;border-radius:4px}
.dcu-std-hint{margin:0;font-size:12px;color:var(--dcu-ttv-slot-text,#9ca3af)}

/* ---- 详情弹窗 ---- */
.dcu-std-mask{position:fixed;inset:0;z-index:99800;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.34);padding:24px}
.dcu-std-panel{width:100%;max-width:720px;max-height:88vh;display:flex;flex-direction:column;border-radius:12px;background:var(--dcu-std-bg,#fff);box-shadow:0 18px 48px rgba(0,0,0,.22);overflow:hidden}
.dcu-std-panel-head{display:flex;align-items:flex-start;gap:10px;padding:14px 16px;border-bottom:1px solid rgba(0,0,0,.08);flex:none}
.dcu-std-panel-head h3{margin:0;font-size:14px;font-weight:600;line-height:1.5;flex:1}
.dcu-std-close{flex:none;width:26px;height:26px;border:none;border-radius:6px;background:transparent;color:inherit;font-size:18px;line-height:1;cursor:pointer}
.dcu-std-close:hover{background:rgba(0,0,0,.06)}
.dcu-std-panel-body{padding:14px 16px;overflow-y:auto;flex:1;min-height:0}
/* ---- 正文阅读器 ---- */
.dcu-std-reader{display:flex;flex-direction:column;gap:10px;min-height:0;flex:1}
.dcu-std-reader-bar{display:flex;align-items:center;gap:8px;flex:none}
.dcu-std-reader-page{font-size:12px;color:var(--dcu-ttv-slot-text,#6b7280);font-variant-numeric:tabular-nums;min-width:80px;text-align:center}
.dcu-std-reader-text{margin:0;padding:14px 18px;border:1px solid rgba(0,0,0,.08);border-radius:8px;background:rgba(0,0,0,.02);font-family:inherit;font-size:13.5px;line-height:2;white-space:pre-wrap;word-break:break-word;overflow-y:auto;flex:1;min-height:0;max-height:58vh;user-select:text;cursor:text}
.dcu-std-fields{display:grid;grid-template-columns:auto 1fr;gap:8px 16px;margin:0;font-size:12.5px}
.dcu-std-fields dt{color:var(--dcu-ttv-slot-text,#6b7280);white-space:nowrap}
.dcu-std-fields dd{margin:0}
.dcu-std-panel-foot{display:flex;align-items:center;gap:10px;padding:11px 16px;border-top:1px solid rgba(0,0,0,.08);flex:none}
.dcu-std-panel-foot .dcu-std-btn:last-child{margin-left:auto}

body[data-ds-dark-theme] .dcu-std-panel{--dcu-std-bg:#1e1f22}
body[data-ds-dark-theme] .dcu-std-filters select,body[data-ds-dark-theme] .dcu-std-filters input{border-color:rgba(255,255,255,.16)}
body[data-ds-dark-theme] .dcu-std-tablewrap{border-color:rgba(255,255,255,.1)}
body[data-ds-dark-theme] .dcu-std-table thead th{background:rgba(255,255,255,.05);border-bottom-color:rgba(255,255,255,.1)}
body[data-ds-dark-theme] .dcu-std-table tbody td{border-bottom-color:rgba(255,255,255,.06)}
body[data-ds-dark-theme] .dcu-std-table tbody tr:hover{background:rgba(22,163,74,.12)}
body[data-ds-dark-theme] .dcu-std-btn,body[data-ds-dark-theme] .dcu-std-pager button{border-color:rgba(255,255,255,.16)}
body[data-ds-dark-theme] .dcu-std-btn:hover:not(:disabled),body[data-ds-dark-theme] .dcu-std-pager button:hover:not(:disabled){background:rgba(255,255,255,.08)}
body[data-ds-dark-theme] .dcu-std-panel-head,body[data-ds-dark-theme] .dcu-std-panel-foot{border-color:rgba(255,255,255,.1)}
body[data-ds-dark-theme] .dcu-std-close:hover{background:rgba(255,255,255,.1)}
body[data-ds-dark-theme] .dcu-std-reader-text{border-color:rgba(255,255,255,.1);background:rgba(255,255,255,.04)}
`
