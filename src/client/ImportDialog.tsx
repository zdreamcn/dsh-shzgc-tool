/**
 * Excel 批量导入对话框。
 *
 * ## 流程（需求：不做预览，选完文件直接导）
 *
 *   老师点「通过 Excel 批量导入」→ 选文件
 *     ↓
 *   自动上传 + 导入（`/api/import/apply`）
 *     ↓
 *   弹出结果：成功 N 条 / 失败 M 条
 *     ↓
 *   有失败 → 显示「下载失败明细」按钮
 *   老师下载 → 改 → 重新导入
 *
 * ## 失败明细长什么样
 *
 *   只给**失败的行**（文件小，老师只改这些）
 *   · 出错的单元格 → **红色字体**
 *   · 整行 → **黄色背景**
 *   · 最后加一列「问题说明」，写清楚每个字段错在哪
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { CODEX_UI_API_ENDPOINTS } from '../business-api.ts'
import { NS } from './locales.ts'
import { Z } from './dialog-style.ts'


/** 导入结果里的一行错误。 */
type ImportError = { field: string; message: string }

/** 导入结果。 */
type ApplyResult = {
  success: number
  failed: number
  errors: {
    row: number
    errors: ImportError[]
    /** 这一行错在哪些字段（字段中文名），前端按这个标红格子。 */
    fields?: string[]
    /** 这一行的原始数据（表头 -> 值），失败明细要用。 */
    values?: Record<string, string>
  }[]
}

type Props = {
  t: TranslateNS<typeof NS>
  /** 选好的 Excel 文件。 */
  file: File
  onClose: () => void
  /** 导入成功后回调（刷新列表）。 */
  onDone: (result: ApplyResult) => void
}

/**
 * 把文件读成 base64（不含 data: 前缀）。
 *
 * 为什么不用 FormData：multipart 在 DSH 的 Host 那层会挂住不返回
 *（浏览器里连请求都看不到）。走 JSON 是项目里验证过的方式。
 */
async function fileToBase64(file: File): Promise<string> {
  const buffer = await file.arrayBuffer()
  const bytes = new Uint8Array(buffer)
  /* 分块转，避免 String.fromCharCode(...大数组) 撑爆调用栈 */
  const chunk = 0x8000
  let binary = ''
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}


export function ImportDialog({ t, file, onClose, onDone }: Props) {
  const [result, setResult] = useState<ApplyResult | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [progress, setProgress] = useState('正在上传…')
  /** 正在生成失败明细（要请求后端，可能要几秒）。 */
  const [downloading, setDownloading] = useState(false)
  /** 操作成功的提示（比如「已下载 xxx.xlsx」）。 */
  const [notice, setNotice] = useState('')
  const startedRef = useRef(false)

  /** 真正导入。 */
  const doApply = useCallback(async (): Promise<void> => {
    setBusy(true)
    setError('')
    try {
      setProgress('正在读取文件…')
      const base64 = await fileToBase64(file)
      setProgress('正在导入，请稍候…')
      const response = await fetch(`${CODEX_UI_API_ENDPOINTS.studentLocal}?mode=import-apply`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ filename: file.name, data: base64 }),
      })
      /*
       * Host 出错时可能返回纯文本（401 未登录、502 连不上云端），
       * 直接 `response.json()` 会抛异常，界面只能显示「导入失败」，
       * 看不到真正原因 —— 先读文本再尝试解析。
       */
      const text = await response.text()
      let data: (ApplyResult & { error?: string; detail?: unknown }) | undefined
      try {
        data = JSON.parse(text) as ApplyResult & { error?: string; detail?: unknown }
      } catch {
        setError(text.trim() === ''
          ? `导入失败（HTTP ${response.status}）`
          : `导入失败（HTTP ${response.status}）：${text.slice(0, 200)}`)
        return
      }
      if (!response.ok || data.error !== undefined) {
        const detail = data.detail === undefined ? '' : String(data.detail)
        setError(data.error ?? (detail !== '' ? detail : `导入失败（HTTP ${response.status}）`))
        return
      }
      /*
       * **校验形状再存进 state**。
       * 之前直接把 data 塞进去，万一 errors 不是数组，
       * 渲染时抛异常 —— 整个页面树崩掉，用户看到「弹框突然没了、屏幕变灰」。
       */
      if (!Array.isArray(data.errors)
        || typeof data.success !== 'number'
        || typeof data.failed !== 'number') {
        setError(`云端返回的数据格式不对：${text.slice(0, 200)}`)
        return
      }
      setResult({
        success: data.success,
        failed: data.failed,
        errors: data.errors.map(item => ({
          row: Number(item?.row ?? 0),
          errors: Array.isArray(item?.errors)
            ? item.errors.map(err => ({
              field: String(err?.field ?? ''),
              message: String(err?.message ?? ''),
            }))
            : [],
          /*
           * **这两个必须一起带过来**，否则「失败明细」里只有行号、没有值
           *（踩过：下载出来的 Excel 全黄底、一个字都没有）。
           */
          fields: Array.isArray(item?.fields)
            ? item.fields.map(value => String(value))
            : [],
          values: item?.values !== null && typeof item?.values === 'object'
            ? item.values as Record<string, string>
            : {},
        })),
      })
      /* 有成功的就通知外面刷新列表 */
      if (data.success > 0) onDone(data as ApplyResult)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '导入失败')
    } finally {
      setBusy(false)
    }
  }, [file, onDone])

  /*
   * 打开就自动开始（需求：不做预览，选完文件直接导）。
   *
   * startedRef 挡重复：React 18 严格模式下 effect 会跑两次。
   */
  useEffect(() => {
    if (!startedRef.current) {
      startedRef.current = true
      void doApply()
    }
  }, [doApply])

  /**
   * 下载失败明细：**在原文件上标色**。
   *
   * 调用后端 `/import/error-report`，它用 openpyxl 打开老师上传的那个 xlsx，
   * 把出错的格子改成红字、问题行改成黄底，再插一个「错误说明」sheet 返回。
   *
   * ## 为什么不自己在前端生成
   *
   * 自己重新拼一份 Excel 的话：
   *   · 列顺序、列宽、格式都要对一遍，容易和模板有偏差
   *   · 地址字段在模板里拆成「籍贯省/市/区」，取不到值就会空一片（踩过）
   *   · 行号对不上，老师说「第 10 行」时不知道指哪个
   *
   * 直接改原文件，老师改完**直接把这个文件重新上传**就行。
   */
  const downloadFailures = async (): Promise<void> => {
    if (result === undefined) return
    setDownloading(true)
    setError('')
    setNotice('')
    try {
      const base64 = await fileToBase64(file)
      const response = await fetch(
        `${CODEX_UI_API_ENDPOINTS.studentLocal}?mode=import-error-report`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ filename: file.name, data: base64 }),
        })
      if (!response.ok) {
        const text = await response.text()
        let detail = text.slice(0, 150)
        try {
          const parsed = JSON.parse(text) as { error?: string; detail?: string }
          detail = parsed.error ?? parsed.detail ?? detail
        } catch { /* 不是 JSON，用原文 */ }
        throw new Error(`生成失败明细失败：${detail}`)
      }
      const blob = await response.blob()
      /* 拿到 0 字节肯定是出错了，别让浏览器下个空文件 */
      if (blob.size === 0) {
        throw new Error('云端返回的文件是空的，请重试')
      }
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      /* 文件名带原文件名，老师一眼知道是哪个文件改出来的 */
      const downloadName = `失败明细-${file.name}`
      link.download = downloadName
      document.body.appendChild(link)
      link.click()
      link.remove()
      URL.revokeObjectURL(url)
      /* 提示成功：老师知道文件已经下了（不然点了没反应会怀疑） */
      setNotice(`已下载「${downloadName}」（${Math.round(blob.size / 1024)} KB），` +
        '用 Excel 打开看「错误说明」sheet。')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '生成失败明细失败')
    } finally {
      setDownloading(false)
    }
  }

  return <div className="dcu-impdlg-mask" data-dcu-import-dialog=""
    onClick={event => { if (event.target === event.currentTarget && !busy) onClose() }}>
    <div className="dcu-impdlg" role="dialog" aria-modal="true" aria-label="导入结果">
      <h3 className="dcu-impdlg-title">导入结果</h3>
      <p className="dcu-impdlg-file">{file.name}（{Math.round(file.size / 1024)} KB）</p>

      {busy && <p className="dcu-impdlg-hint" data-dcu-import-progress="">{progress}</p>}

      {result !== undefined && <>
        <div className="dcu-impdlg-summary" data-dcu-import-summary="">
          <span className="dcu-impdlg-ok">成功 {result.success} 条</span>
          {result.failed > 0 && <span className="dcu-impdlg-bad">
            失败 {result.failed} 条
          </span>}
        </div>

        {result.failed > 0 && <>
          <p className="dcu-impdlg-hint">
            失败的行在下面列着。点「下载失败明细」拿到 Excel：
            <strong>有问题的格子是红字，有问题的行是黄底</strong>，改完重新导入即可。
            最后一列「问题说明」写清了每个字段错在哪。
            <br />
            <strong>性别、出生日期、专业代码、三个户籍判断</strong>
            这几列是系统自动算的，空着不用管。
          </p>
          <div className="dcu-impdlg-body" data-dcu-import-rows="">
            {result.errors.map(item => <div key={item.row}
              className="dcu-impdlg-row" data-ok="false" data-dcu-import-row={item.row}>
              <span className="dcu-impdlg-lineno">第 {item.row} 行</span>
              <ul className="dcu-impdlg-errors">
                {item.errors.map((err, index) => <li key={index}
                  title={`${err.field}：${err.message}`}>
                  <strong>{err.field}</strong>：{err.message}
                </li>)}
              </ul>
            </div>)}
          </div>
        </>}

        {result.failed === 0 && <p className="dcu-impdlg-hint">
          全部导入成功。
        </p>}
      </>}

      {notice !== '' && <p className="dcu-impdlg-notice" data-dcu-import-notice="">{notice}</p>}
      {error !== '' && <p className="dcu-impdlg-error" role="alert">{error}</p>}

      <div className="dcu-impdlg-actions">
        {result !== undefined && result.failed > 0 && <button type="button"
          className="dcu-impdlg-download" disabled={busy || downloading}
          data-dcu-import-download=""
          onClick={() => { void downloadFailures() }}>
          {downloading ? '生成中…' : '下载失败明细'}
        </button>}
        <button type="button" className="dcu-impdlg-submit" disabled={busy}
          data-dcu-import-close="" onClick={onClose}>
          {busy ? '导入中…' : '关闭'}
        </button>
      </div>
    </div>
  </div>
}

export const IMPORT_DIALOG_STYLE = `
.dcu-impdlg-mask{position:fixed;inset:0;z-index:${Z.dialog};display:grid;place-items:center;padding:24px;background:rgba(15,23,20,.42);-webkit-backdrop-filter:blur(2px);backdrop-filter:blur(2px)}
.dcu-impdlg{width:min(720px,100%);max-height:min(86vh,760px);box-sizing:border-box;display:flex;flex-direction:column;padding:20px 22px;border-radius:14px;background:var(--dsw-alias-bg-base,#fff);border:1px solid rgba(0,0,0,.08);box-shadow:0 20px 48px rgba(20,30,26,.24);font:13px/20px var(--dsw-font-family,system-ui);color:var(--dsw-alias-label-primary,#23292b)}
body[data-ds-dark-theme] .dcu-impdlg{background:#242827;border-color:rgba(255,255,255,.14);color:#e6ebe8}
.dcu-impdlg-title{margin:0 0 4px;font-size:15px;font-weight:600}
.dcu-impdlg-file{margin:0 0 14px;font-size:12px;color:var(--dcu-sidebar-tertiary,#5b6961)}
body[data-ds-dark-theme] .dcu-impdlg-file{color:rgba(255,255,255,.55)}
.dcu-impdlg-hint{margin:8px 0;font-size:12px;color:var(--dcu-sidebar-tertiary,#7a8781);line-height:18px}
.dcu-impdlg-summary{display:flex;align-items:center;gap:16px;flex-wrap:wrap;padding:9px 12px;margin-bottom:10px;border-radius:8px;background:rgba(0,0,0,.03);font-size:13px}
body[data-ds-dark-theme] .dcu-impdlg-summary{background:rgba(255,255,255,.05)}
.dcu-impdlg-ok{color:#128a34;font-weight:600}
.dcu-impdlg-bad{color:#c0362c;font-weight:600}
body[data-ds-dark-theme] .dcu-impdlg-ok{color:#7fd79a}
body[data-ds-dark-theme] .dcu-impdlg-bad{color:#ff8a8f}
.dcu-impdlg-body{flex:1;min-height:0;overflow:auto;border:1px solid rgba(0,0,0,.08);border-radius:10px;padding:6px 10px}
body[data-ds-dark-theme] .dcu-impdlg-body{border-color:rgba(255,255,255,.12)}
.dcu-impdlg-row{display:flex;gap:10px;padding:7px 0;border-bottom:1px solid rgba(0,0,0,.05);font-size:12.5px;align-items:flex-start}
.dcu-impdlg-row:last-child{border-bottom:none}
body[data-ds-dark-theme] .dcu-impdlg-row{border-bottom-color:rgba(255,255,255,.07)}
.dcu-impdlg-row[data-ok="false"]{background:rgba(192,54,44,.04)}
/*
 * 文件名/行号那一列不能用固定宽度：身份证号当文件名有 22 个字符，
 * 固定 64px 会溢出和右边文字叠在一起（踩过）。
 */
.dcu-impdlg-lineno{flex:none;min-width:64px;max-width:220px;word-break:break-all;font-variant-numeric:tabular-nums;color:var(--dcu-sidebar-tertiary,#7a8781);font-size:12px}
.dcu-impdlg-row > .dcu-impdlg-ok-text,
.dcu-impdlg-row > .dcu-impdlg-errors{flex:1;min-width:0}
.dcu-impdlg-ok-text{color:#3d4a44}
body[data-ds-dark-theme] .dcu-impdlg-ok-text{color:#c9d6d0}
.dcu-impdlg-errors{margin:0;padding-left:16px;color:#a63232}
body[data-ds-dark-theme] .dcu-impdlg-errors{color:#f0a8a8}
/* 单条错误最多两行，超出省略（后端已经截断到 40 字，这是第二道防线） */
.dcu-impdlg-errors li{margin:0 0 2px;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;word-break:break-all}
.dcu-impdlg-notice{margin:10px 0 0;padding:7px 9px;border-radius:8px;font-size:12px;background:rgba(21,169,60,.1);color:#128a34}
body[data-ds-dark-theme] .dcu-impdlg-notice{background:rgba(127,215,154,.14);color:#7fd79a}
.dcu-impdlg-error{margin:10px 0 0;padding:7px 9px;border-radius:8px;font-size:12px;background:rgba(186,50,50,.1);color:#a63232}
body[data-ds-dark-theme] .dcu-impdlg-error{background:rgba(220,90,90,.16);color:#f0a8a8}
.dcu-impdlg-actions{display:flex;justify-content:flex-end;gap:8px;margin-top:14px}
.dcu-impdlg-download{margin-right:auto;appearance:none;font:inherit;font-size:12.5px;padding:6px 12px;border-radius:8px;cursor:pointer;border:1px solid rgba(21,169,60,.4);background:rgba(21,169,60,.08);color:#128a34}
.dcu-impdlg-download:hover:not(:disabled){background:rgba(21,169,60,.16)}
body[data-ds-dark-theme] .dcu-impdlg-download{color:#7fd79a;border-color:rgba(127,215,154,.35);background:rgba(127,215,154,.1)}
.dcu-impdlg-submit{appearance:none;font:inherit;font-size:13px;padding:7px 16px;border-radius:8px;cursor:pointer;border:1px solid transparent;background:#15a93c;color:#fff;font-weight:600}
.dcu-impdlg-submit:hover:not(:disabled){background:#12902f}
.dcu-impdlg-submit:disabled,.dcu-impdlg-download:disabled{opacity:.6;cursor:default}
`
