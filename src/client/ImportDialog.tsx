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
import { useCallback, useState } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { CODEX_UI_API_ENDPOINTS } from '../business-api.ts'
import { STUDENT_FIELDS } from '../local-student-schema.ts'
import { NS } from './locales.ts'
import { Z } from './dialog-style.ts'


/** 导入结果里的一行错误。 */
type ImportError = { field: string; message: string }

/** 一条更新的字段级变化：列名 → {before, after}。 */
type FieldChange = Record<string, { before: string; after: string }>

/**
 * 数据库列名 → 中文字段名。
 *
 * 后端返回的变更明细用的是**列名**（`phone`、`dorm_room`），
 * 直接显示给老师看不懂。这里映射成表单里用的中文标签，
 * 并对没登记的列做兜底（显示原名，总比空着强）。
 */
const COLUMN_LABELS: Record<string, string> = Object.fromEntries(
  STUDENT_FIELDS.flatMap(field => {
    // camelCase key → snake_case 列名，两种都登记，防止后端哪天变了
    const snake = field.key.replace(/[A-Z]/g, ch => `_${ch.toLowerCase()}`)
    return [[field.key, field.label], [snake, field.label]]
  }),
)

function FieldLabel({ column }: { column: string }) {
  const label = COLUMN_LABELS[column]
  return <span className="dcu-impdlg-change-field" title={column}>
    {label ?? column}
  </span>
}

/** 导入结果。 */
type ApplyResult = {
  /** 新增的条数。 */
  success: number
  failed: number
  /** 身份证命中已有学生、且确实改到了字段的条数。 */
  updated?: number
  /** 身份证命中、但所有字段都一模一样（原样重传），跳过没写库。 */
  unchanged?: number
  /**
   * 每条更新的明细。
   *
   * 只有数字的话，老师没法判断"我是不是改错地方了"；
   * 有了它才能显示「电话 130… → 139…」「宿舍号 102室 → (空)」。
   */
  updatedRows?: {
    row: number
    name: string
    studentNo: string
    changes: FieldChange
  }[]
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
  /**
   * 导入结束（成功或失败都算）时回调，由调用方决定要不要关掉弹窗。
   *
   * ## 为什么要把 `keepOpen` 传出去
   *
   * 以前是「有成功的就回调」，而调用方收到回调就关框 ——
   * 于是**部分成功**（比如成功 64、失败 136）时，弹窗连同失败明细
   * 一起被关掉了，老师根本看不到哪些行错了、也点不到「下载失败明细」。
   * 反过来「全部失败」时因为 success=0 不回调，框反而留着 —— 体验完全相反。
   *
   * 现在统一回调，并明确告诉调用方：**只要还有失败行，就别关**。
   */
  onDone: (result: ApplyResult, options: { keepOpen: boolean }) => void
  /**
   * 字典节点（学院/专业/班级/宿舍）。
   *
   * 本地预演要用它判断「填的学院存不存在、专业属不属于那个学院」。
   * 由上层从 `mode=dicts` 拉到后传进来；不传就只做格式和必填校验。
   */
  dictNodes?: Record<string, { id: string; name: string; parentId?: string | null }[]>
}

/**
 * 把「一行一条错误」的平铺列表按行号归并。
 *
 * 本地预演返回的是 `[{row, field, message}]`，
 * 而界面渲染用的是 `[{row, errors: [{field, message}]}]` —— 归并一下。
 */
function groupErrorsByRow(
  items: readonly { row: number; field: string; message: string }[],
): { row: number; errors: { field: string; message: string }[] }[] {
  const byRow = new Map<number, { field: string; message: string }[]>()
  for (const item of items) {
    const list = byRow.get(item.row) ?? []
    list.push({ field: item.field, message: item.message })
    byRow.set(item.row, list)
  }
  return [...byRow.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([row, errors]) => ({ row, errors }))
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


/** 预演结果（dry_run 返回，不落库）。 */
type PreviewResult = {
  success: number
  updated: number
  unchanged: number
  failed: number
  /** 每条更新的字段级变化，用来展示「改了什么」。 */
  updatedRows: ApplyResult['updatedRows']
}

export function ImportDialog({ t, file, onClose, onDone, dictNodes }: Props) {
  const [result, setResult] = useState<ApplyResult | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [progress, setProgress] = useState('正在上传…')
  /** 正在生成失败明细（要请求后端，可能要几秒）。 */
  const [downloading, setDownloading] = useState(false)
  /** 操作成功的提示（比如「已下载 xxx.xlsx」）。 */
  const [notice, setNotice] = useState('')

  /**
   * 预演结果。有值且尚未确认时，界面停在「预演确认」这一步。
   *
   * ## 为什么不再让用户选「新增 / 更新」
   *
   * 老师的工作流是「导出 → 改 → 整张传回」，传回来的是这批学生的完整状态。
   * 让他每次先想"这次是新增还是更新"是多余的心智负担 ——
   * 系统看身份证号就知道：没有就新增、有且内容变了就更新、
   * 有但一模一样就跳过。
   */
  const [preview, setPreview] = useState<PreviewResult | undefined>(undefined)
  /** 是否已开始（预演或真导入）。没开始时停在「说明 + 开始」这一步。 */
  const [started, setStarted] = useState(false)

  /**
   * 调一次导入接口。
   *
   * @param asPreview true 时带 `dryRun`，后端跑完整体回滚，只返回统计。
   * @returns 解析后的响应；形状不对或 HTTP 失败时返回 undefined（已 setError）。
   */
  const callApply = useCallback(async (asPreview: boolean): Promise<ApplyResult | undefined> => {
    /*
     * ## 预演在本地跑，正式导入才上传
     *
     * 原来「预演」是传文件到后端跑一遍再回滚 —— 老师要等好几秒才能
     * 看到哪一行错了，而且同一个文件会被传**两次**（预演一次、正式一次）。
     *
     * 现在：
     *   · 预演：本地读 Excel + 校验，50ms 出结果
     *   · 正式：才把文件传给后端写库
     *
     * ## 为什么写库仍在后端
     *
     * 唯一性（学号/身份证重复）、班级权限、事务 —— 都需要全局视角，
     * 只能在服务端做。本地只做「格式对不对、字段全不全、字典里有没有」。
     */
    if (asPreview) {
      setProgress('正在检查（不会写入）…')
      const base64 = await fileToBase64(file)
      try {
        const response = await fetch(
          `${CODEX_UI_API_ENDPOINTS.studentCloud}/import-preview`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              filename: file.name,
              data: base64,
              // 字典数据用来判断「学院/专业/班级是否存在」。
              // 前端页面加载时已经从 `mode=dicts` 拉过一份，这里顺手带上。
              nodes: dictNodes ?? {},
            }),
          })
        const text = await response.text()
        const data = JSON.parse(text) as {
          ok?: boolean
          total?: number
          passed?: number
          failed?: number
          errors?: { row: number; field: string; message: string }[]
          error?: string
        }
        if (!response.ok || data.ok !== true) {
          setError(data.error ?? `检查失败（HTTP ${response.status}）`)
          return undefined
        }

        const errors = Array.isArray(data.errors) ? data.errors : []
        // 本地预演只报「哪一行有什么问题」，不做「新增/更新/跳过」的统计 ——
        // 那要查数据库才知道，属于正式导入的事
        return {
          success: typeof data.passed === 'number' ? data.passed : 0,
          failed: typeof data.failed === 'number' ? data.failed : errors.length,
          errors: groupErrorsByRow(errors),
        }
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : '检查失败。')
        return undefined
      }
    }

    setProgress('正在导入，请稍候…')
    const base64 = await fileToBase64(file)
    const response = await fetch(`${CODEX_UI_API_ENDPOINTS.studentCloud}?mode=import-apply`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        filename: file.name,
        data: base64,
        // 不传 mode：后端默认 auto（按身份证号自动判断新增/更新/跳过）
        dryRun: false,
      }),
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
      return undefined
    }
    if (!response.ok || data.error !== undefined) {
      const detail = data.detail === undefined ? '' : String(data.detail)
      setError(data.error ?? (detail !== '' ? detail : `导入失败（HTTP ${response.status}）`))
      return undefined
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
      return undefined
    }
    return {
      success: data.success,
      failed: data.failed,
      updated: typeof data.updated === 'number' ? data.updated : undefined,
      unchanged: typeof data.unchanged === 'number' ? data.unchanged : undefined,
      updatedRows: Array.isArray(data.updatedRows)
        ? data.updatedRows.map(item => ({
          row: Number(item?.row ?? 0),
          name: String(item?.name ?? ''),
          studentNo: String(item?.studentNo ?? ''),
          changes: (item?.changes !== null && typeof item?.changes === 'object'
            ? item.changes
            : {}) as FieldChange,
        }))
        : undefined,
      errors: data.errors.map(item => ({
        row: Number(item?.row ?? 0),
        errors: Array.isArray(item?.errors)
          ? item.errors.map(err => ({
            field: String(err?.field ?? ''),
            message: String(err?.message ?? ''),
          }))
          : [],
      })),
    }
  }, [dictNodes, file])
  /** 真正导入，把结果落到界面。 */
  const doApply = useCallback(async (): Promise<void> => {
    setBusy(true)
    setError('')
    try {
      setProgress('正在读取文件…')
      const data = await callApply(false)
      if (data === undefined) return
      setResult(data)
      setPreview(undefined)
      /*
       * **成功和失败都要回调**，交给调用方决定关不关。
       *
       * 以前写的是 `if (data.success > 0) onDone(...)`，而调用方收到就关框：
       *   · 部分成功（64 成功 / 136 失败）→ 关框 → 失败明细看不到 ← 用户反馈的问题
       *   · 全部失败 → 不回调 → 框留着 → 反而能看到
       * 两个结果正好相反，就是因为这个条件只看了 success。
       */
      onDone(data, { keepOpen: data.failed > 0 })
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '导入失败')
    } finally {
      setBusy(false)
    }
  }, [callApply, onDone])

  /**
   * 跑一次预演。
   *
   * 每次都先预演 —— 因为「更新」是整行覆盖，
   * 老师要先看到「新增 32 / 更新 5 / 无变化 163」再点确认。
   */
  const doPreview = useCallback(async (): Promise<void> => {
    setBusy(true)
    setError('')
    try {
      setProgress('正在读取文件…')
      const data = await callApply(true)
      if (data === undefined) return
      setPreview({
        success: data.success,
        updated: data.updated ?? 0,
        unchanged: data.unchanged ?? 0,
        failed: data.failed,
        updatedRows: data.updatedRows,
      })
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '预演失败')
    } finally {
      setBusy(false)
    }
  }, [callApply])

  /*
   * **不再一打开就自动导入。**
   *
   * 原来的写法是「弹窗出现 → effect 立刻跑」，
   * 用户反馈过「我还没看清楚，就已经开始导了」。
   *
   * 现在：点「开始导入」→ 先预演（不写库）→ 看结果 → 点「确认导入」才真写。
   * 两下点击，换来的是老师明确知道这次会改动什么。
   */
  const start = (): void => {
    setStarted(true)
    setError('')
    setNotice('')
    void doPreview()
  }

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
      /*
       * **把这次导入的失败行号一起传过去**，后端按它删行标色。
       *
       * 以前只传文件，后端拿到后**重新校验一遍**。问题在于：
       * 重新校验时，刚导入成功的那批已经进库了，于是被判「学号/身份证重复」——
       * 结果导出的明细里全是"重复"，行数也远多于界面显示的失败数
       *（用户反馈：显示失败 132，下载却有 200 行）。
       *
       * 现在以**这一次导入的结果**为准，两边必然一致。
       * 顺带传错误原因，「错误说明」sheet 里的文案也和界面上一模一样。
       */
      const failedRows = result.errors.map(item => ({
        row: item.row,
        errors: item.errors,
      }))
      const response = await fetch(
        `${CODEX_UI_API_ENDPOINTS.studentCloud}?mode=import-error-report`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ filename: file.name, data: base64, failedRows }),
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
      <h3 className="dcu-impdlg-title">
        {preview !== undefined ? '确认导入' : result !== undefined ? '导入结果' : '批量导入'}
      </h3>
      <p className="dcu-impdlg-file">{file.name}（{Math.round(file.size / 1024)} KB）</p>

      {/*
        开始前只说明系统会怎么处理，**不让用户选模式**。
        老师的工作流是「导出 → 改 → 整张传回」，传回来的是这批学生的完整状态，
        系统按身份证号自己判断：没有就新增、有且变了就更新、有但一样就跳过。
      */}
      {!started && <div className="dcu-impdlg-intro" data-dcu-import-intro="">
        <p className="dcu-impdlg-hint">
          系统会按<strong>身份证号</strong>自动判断每一行：
        </p>
        <ul className="dcu-impdlg-intro-list">
          <li><span data-kind="ok">新增</span>库里没有这个身份证号</li>
          <li><span data-kind="update">更新</span>有，且内容有变化（整行覆盖）</li>
          <li><span data-kind="same">跳过</span>有，且内容完全一样（不会改写）</li>
        </ul>
        <p className="dcu-impdlg-hint">
          点「开始导入」后会先预览<strong>会改什么</strong>，你确认了才真正写入。
        </p>

        <div className="dcu-impdlg-actions dcu-impdlg-actions-inline">
          <button type="button" className="dcu-impdlg-download" disabled={busy}
            data-dcu-import-dismiss="" onClick={onClose}>
            取消
          </button>
          <button type="button" className="dcu-impdlg-submit" disabled={busy}
            data-dcu-import-start="" onClick={start}>
            开始导入
          </button>
        </div>
      </div>}

      {busy && <p className="dcu-impdlg-hint" data-dcu-import-progress="">{progress}</p>}

      {/*
        预演面板：每次导入都会先到这里。
        把「会更新 N 条」和「具体改了哪些字段」摆在确认之前。
      */}
      {preview !== undefined && <>
        <div className="dcu-impdlg-preview" data-dcu-import-preview="">
          <div className="dcu-impdlg-preview-row">
            <span>将<strong>新增</strong></span>
            <b data-kind="ok">{preview.success} 条</b>
          </div>
          <div className="dcu-impdlg-preview-row">
            <span>将<strong>更新</strong>（整行覆盖）</span>
            <b data-kind="update">{preview.updated} 条</b>
          </div>
          {preview.unchanged > 0 && <div className="dcu-impdlg-preview-row">
            <span>已存在且<strong>完全没变</strong>（跳过不写）</span>
            <b data-kind="same">{preview.unchanged} 条</b>
          </div>}
          <div className="dcu-impdlg-preview-row">
            <span>会失败</span>
            <b data-kind="bad">{preview.failed} 条</b>
          </div>
        </div>

        {/*
          字段级变更明细。
          只有「更新 5 条」这种数字，老师没法判断"我是不是改错地方了"；
          看到「宿舍号变了 132 条」才能意识到表填错了。
        */}
        {(preview.updatedRows ?? []).length > 0 && <details className="dcu-impdlg-changes"
          data-dcu-import-changes="" open={(preview.updatedRows ?? []).length <= 10}>
          <summary>查看改了哪些字段（{preview.updatedRows?.length} 条）</summary>
          <ul className="dcu-impdlg-change-list">
            {(preview.updatedRows ?? []).slice(0, 50).map(item => <li key={item.row}>
              <span className="dcu-impdlg-change-who">
                {item.name}（{item.studentNo}）
              </span>
              <ul>
                {Object.entries(item.changes).map(([column, diff]) => <li key={column}>
                  <FieldLabel column={column} />
                  <span className="dcu-impdlg-change-old">{diff.before === '' ? '（空）' : diff.before}</span>
                  <span className="dcu-impdlg-change-arrow">→</span>
                  <span className="dcu-impdlg-change-new" data-empty={diff.after === ''}>
                    {diff.after === '' ? '（清空）' : diff.after}
                  </span>
                </li>)}
              </ul>
            </li>)}
          </ul>
          {(preview.updatedRows ?? []).length > 50 && <p className="dcu-impdlg-hint">
            只显示前 50 条，其余 {((preview.updatedRows?.length ?? 0) - 50)} 条同样会更新。
          </p>}
        </details>}

        <p className="dcu-impdlg-warn" data-dcu-import-warn="">
          ⚠️ <strong>更新是整行覆盖</strong>：表里这一行填成什么样，库里就变成什么样，
          包括<strong>留空的格子会被清空</strong>。请确认表里这些学生的其余字段是最新的。
        </p>

        <div className="dcu-impdlg-actions">
          <button type="button" className="dcu-impdlg-download" disabled={busy}
            data-dcu-import-cancel=""
            onClick={() => { setPreview(undefined); onClose() }}>
            取消
          </button>
          <button type="button" className="dcu-impdlg-submit" disabled={busy}
            data-dcu-import-confirm=""
            onClick={() => { void doApply() }}>
            {busy ? '导入中…' : '确认导入'}
          </button>
        </div>
      </>}

      {result !== undefined && <>
        <div className="dcu-impdlg-summary" data-dcu-import-summary="">
          {result.success > 0 && <span className="dcu-impdlg-ok">新增 {result.success} 条</span>}
          {(result.updated ?? 0) > 0 && <span className="dcu-impdlg-ok">
            更新 {result.updated} 条
          </span>}
          {(result.unchanged ?? 0) > 0 && <span className="dcu-impdlg-same">
            未变 {result.unchanged} 条
          </span>}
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
          {result.updated !== undefined && result.updated > 0
            ? '全部处理完成，没有失败的行。'
            : '全部导入成功。'}
        </p>}
      </>}

      {notice !== '' && <p className="dcu-impdlg-notice" data-dcu-import-notice="">{notice}</p>}
      {error !== '' && <p className="dcu-impdlg-error" role="alert">{error}</p>}

      {/*
        底部按钮：
          · 还没开始        → 不显示（选择区里已有「取消 / 开始导入」）
          · 预演确认阶段    → 不显示（预演区自己带「取消 / 确认导入」）
          · 导入完成后      → 显示「下载失败明细 / 关闭」
      */}
      {started && preview === undefined && <div className="dcu-impdlg-actions">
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
      </div>}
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
/* 「未变」用中性灰：既不是成功也不是失败，别跟新增混成一个颜色 */
.dcu-impdlg-same{color:var(--dcu-ttv-slot,#6d7a72);font-weight:500}
/* 预演结果：每行「项目 — 数量」，数量右对齐 */
.dcu-impdlg-preview{display:flex;flex-direction:column;gap:6px;padding:12px 14px;margin-bottom:10px;border-radius:8px;background:rgba(0,0,0,.03);font-size:13px}
body[data-ds-dark-theme] .dcu-impdlg-preview{background:rgba(255,255,255,.05)}
.dcu-impdlg-preview-row{display:flex;align-items:baseline;justify-content:space-between;gap:12px}
.dcu-impdlg-preview-row b{font-variant-numeric:tabular-nums;font-weight:600}
.dcu-impdlg-preview-row b[data-kind=ok]{color:#128a34}
.dcu-impdlg-preview-row b[data-kind=update]{color:#c07c00}
.dcu-impdlg-preview-row b[data-kind=same]{color:var(--dcu-ttv-slot,#6d7a72)}
.dcu-impdlg-preview-row b[data-kind=bad]{color:#c0362c}
body[data-ds-dark-theme] .dcu-impdlg-preview-row b[data-kind=ok]{color:#7fd79a}
body[data-ds-dark-theme] .dcu-impdlg-preview-row b[data-kind=update]{color:#e5b23c}
body[data-ds-dark-theme] .dcu-impdlg-preview-row b[data-kind=bad]{color:#ff8a8f}
/* 覆盖风险提示：黄底，和「失败红」区分开 —— 这不是错误，是要你确认的风险 */
/* 开始前的说明：三行规则 + 开始按钮 */
.dcu-impdlg-intro{margin:4px 0 8px}
.dcu-impdlg-intro-list{margin:6px 0 10px;padding-left:0;list-style:none;display:flex;flex-direction:column;gap:4px;font-size:12px;color:var(--dcu-ttv-slot,#5b6961)}
.dcu-impdlg-intro-list li{display:flex;align-items:baseline;gap:8px}
.dcu-impdlg-intro-list span{flex:none;min-width:32px;font-weight:600}
.dcu-impdlg-intro-list span[data-kind=ok]{color:#128a34}
.dcu-impdlg-intro-list span[data-kind=update]{color:#c07c00}
.dcu-impdlg-intro-list span[data-kind=same]{color:var(--dcu-ttv-slot,#6d7a72)}
body[data-ds-dark-theme] .dcu-impdlg-intro-list span[data-kind=ok]{color:#7fd79a}
body[data-ds-dark-theme] .dcu-impdlg-intro-list span[data-kind=update]{color:#e5b23c}
/* 变更明细：默认收起，条数少时展开 */
.dcu-impdlg-changes{margin:0 0 12px;border:1px solid rgba(0,0,0,.1);border-radius:8px;padding:8px 11px;font-size:12px}
body[data-ds-dark-theme] .dcu-impdlg-changes{border-color:rgba(255,255,255,.14)}
.dcu-impdlg-changes>summary{cursor:pointer;font-weight:600;color:var(--dcu-ttv-head,#41524a);list-style:none}
.dcu-impdlg-changes>summary::-webkit-details-marker{display:none}
.dcu-impdlg-changes>summary::before{content:'▸ ';display:inline-block;transition:transform 120ms}
.dcu-impdlg-changes[open]>summary::before{transform:rotate(90deg)}
.dcu-impdlg-change-list{margin:8px 0 0;padding:0;list-style:none;max-height:260px;overflow:auto;display:flex;flex-direction:column;gap:8px}
.dcu-impdlg-change-list>li{padding-bottom:6px;border-bottom:1px dashed rgba(0,0,0,.08)}
body[data-ds-dark-theme] .dcu-impdlg-change-list>li{border-bottom-color:rgba(255,255,255,.1)}
.dcu-impdlg-change-who{font-weight:600;color:var(--dcu-ttv-head,#41524a)}
body[data-ds-dark-theme] .dcu-impdlg-change-who{color:#c9d6d0}
.dcu-impdlg-change-list ul{margin:3px 0 0;padding-left:14px;list-style:none;display:flex;flex-direction:column;gap:2px}
.dcu-impdlg-change-list ul li{display:flex;align-items:baseline;gap:6px;flex-wrap:wrap}
.dcu-impdlg-change-field{flex:none;min-width:96px;color:var(--dcu-ttv-slot,#6d7a72)}
.dcu-impdlg-change-old{color:var(--dcu-ttv-slot,#8a948e);text-decoration:line-through}
.dcu-impdlg-change-arrow{color:var(--dcu-ttv-slot,#8a948e)}
.dcu-impdlg-change-new{color:#128a34;font-weight:500}
/* 清空用红色、加「（清空）」字样：这是最容易出事的变化 */
.dcu-impdlg-change-new[data-empty=true]{color:#c0362c;text-decoration:none}
body[data-ds-dark-theme] .dcu-impdlg-change-new{color:#7fd79a}
body[data-ds-dark-theme] .dcu-impdlg-change-new[data-empty=true]{color:#ff8a8f}
/* 选择区里的那排按钮：贴着最后一张卡片，不要再占一行外边距 */
.dcu-impdlg-actions-inline{margin-top:2px}
.dcu-impdlg-warn{margin:0 0 12px;padding:9px 11px;border-radius:8px;font-size:12px;line-height:18px;background:rgba(224,160,44,.12);color:#7a5312;border:1px solid rgba(186,124,26,.24)}
body[data-ds-dark-theme] .dcu-impdlg-warn{background:rgba(186,124,26,.14);color:#f0d3a4;border-color:rgba(186,124,26,.3)}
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
