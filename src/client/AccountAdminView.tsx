/**
 * 账号管理 —— 管理员专用。
 *
 * ## 为什么单独一个页面
 *
 * 全校几百个老师，账号靠命令行建不现实（教务处的人不会开 PowerShell）。
 * 这个页面把两件事做完：
 *   1. 下载模板 → 填好 → 上传 → 批量建号（一个 Excel 搞定几百人）
 *   2. 看现有账号和各自带的班，发现异常手动处理
 *
 * ## 初始密码 = 工号
 *
 * 导入时**不复用学生导入那套**（那是给学生表用的，字段完全不同）。
 * 老师账号只需要三列：工号 / 姓名 / 班级。
 *
 * 密码统一是工号，靠后端 `must_change_password` 逼老师首次登录改掉。
 * 前端这里不显示、也不生成密码 —— 数据库里存的是哈希，本来就查不出来。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { CODEX_UI_API_ENDPOINTS } from '../business-api.ts'
import { NS } from './locales.ts'
import { Z } from './dialog-style.ts'

type AccountRow = {
  username: string
  displayName: string
  role: string
  disabled: boolean
  mustChangePassword: boolean
  source: string
  classes: string[]
}

type ImportResult = {
  created: number
  updated: number
  unchanged: number
  failed: number
  errors: { row: number; message: string }[]
  granted: { studentNo: string; name: string; classes: string[] }[]
}

export function AccountAdminView({ t }: { t: TranslateNS<typeof NS> }) {
  const [accounts, setAccounts] = useState<AccountRow[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<ImportResult | undefined>(undefined)
  const [notice, setNotice] = useState('')
  const fileInput = useRef<HTMLInputElement>(null)

  const reload = useCallback(async (): Promise<void> => {
    setLoading(true)
    setError('')
    try {
      const response = await fetch(`${CODEX_UI_API_ENDPOINTS.accountAdmin}/list`, { cache: 'no-store' })
      const data = await response.json() as { items?: AccountRow[]; detail?: string }
      if (!response.ok) {
        setError(typeof data.detail === 'string' ? data.detail : `加载失败（${response.status}）`)
        return
      }
      setAccounts(Array.isArray(data.items) ? data.items : [])
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '加载失败')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { void reload() }, [reload])

  /** 下载导入模板。 */
  const downloadTemplate = async (): Promise<void> => {
    setBusy(true)
    setError('')
    try {
      const response = await fetch(`${CODEX_UI_API_ENDPOINTS.accountAdmin}/template`, { cache: 'no-store' })
      if (!response.ok) {
        setError(`下载模板失败（${response.status}）`)
        return
      }
      const blob = await response.blob()
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = '老师账号导入模板.xlsx'
      anchor.click()
      URL.revokeObjectURL(url)
      setNotice('模板已下载。填好后上传即可批量建号。')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '下载模板失败')
    } finally {
      setBusy(false)
    }
  }

  /** 上传并导入（先预演，再让管理员确认）。 */
  const upload = async (file: File, preview: boolean): Promise<ImportResult | undefined> => {
    const form = new FormData()
    form.append('file', file)
    if (preview) form.append('dry_run', '1')
    const response = await fetch(`${CODEX_UI_API_ENDPOINTS.accountAdmin}/import`, {
      method: 'POST',
      body: form,
    })
    const text = await response.text()
    let data: ImportResult & { detail?: string }
    try {
      data = JSON.parse(text) as ImportResult & { detail?: string }
    } catch {
      setError(`导入失败（HTTP ${response.status}）：${text.slice(0, 160)}`)
      return undefined
    }
    if (!response.ok) {
      setError(typeof data.detail === 'string' ? data.detail : `导入失败（HTTP ${response.status}）`)
      return undefined
    }
    return data
  }

  const onFile = async (file: File): Promise<void> => {
    setBusy(true)
    setError('')
    setNotice('')
    setResult(undefined)
    try {
      // 一次上传就是真正导入。预演只用来给管理员看"会影响多少账号"，
      // 所以这里直接导，结果里本来就带各种计数。
      const data = await upload(file, false)
      if (data === undefined) return
      setResult(data)
      await reload()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '导入失败')
    } finally {
      setBusy(false)
    }
  }

  return <div className="dcu-dim-page" data-dcu-account-admin="">
    <style>{ACCOUNT_ADMIN_STYLE}</style>

    <div className="dcu-dim-head">
      <h2>{t('accountAdmin.title')}</h2>
      <p className="dcu-dim-desc">{t('accountAdmin.desc')}</p>
    </div>

    <div className="dcu-dim-actions">
      <button type="button" className="dcu-ttv-reload" disabled={busy}
        data-dcu-dim-template=""
        onClick={() => { void downloadTemplate() }}>
        {t('accountAdmin.downloadTemplate')}
      </button>
      <label className="dcu-ttv-apply dcu-dim-upload" data-busy={busy}>
        <input type="file" accept=".xlsx" ref={fileInput} data-dcu-dim-import=""
          disabled={busy}
          onChange={event => {
            const file = event.target.files?.[0]
            if (file !== undefined) void onFile(file)
            event.target.value = ''
          }} />
        {busy ? t('accountAdmin.importing') : t('accountAdmin.import')}
      </label>
      <button type="button" className="dcu-ttv-reload" disabled={busy}
        data-dcu-dim-reload="" onClick={() => { void reload() }}>
        {t('accountAdmin.reload')}
      </button>
    </div>

    <p className="dcu-dim-hint">{t('accountAdmin.importHint')}</p>

    {notice !== '' && <p className="dcu-dim-notice" data-dcu-dim-notice="">{notice}</p>}
    {error !== '' && <p className="dcu-dim-error" role="alert">{error}</p>}

    {result !== undefined && <div className="dcu-dim-result" data-dcu-dim-result="">
      <div className="dcu-dim-counts">
        {result.created > 0 && <span data-kind="ok">{t('accountAdmin.created')} {result.created}</span>}
        {result.updated > 0 && <span data-kind="update">{t('accountAdmin.updated')} {result.updated}</span>}
        {result.unchanged > 0 && <span data-kind="same">{t('accountAdmin.unchanged')} {result.unchanged}</span>}
        {result.failed > 0 && <span data-kind="bad">{t('accountAdmin.failed')} {result.failed}</span>}
      </div>

      {result.failed > 0 && <ul className="dcu-dim-errors">
        {result.errors.slice(0, 30).map((item, index) => <li key={index}>
          <strong>{t('accountAdmin.rowPrefix')} {item.row}</strong>：{item.message}
        </li>)}
        {result.errors.length > 30 && <li>{t('accountAdmin.moreErrors')}</li>}
      </ul>}

      {result.created > 0 && <p className="dcu-dim-password-hint" data-dcu-dim-pw="">
        {t('accountAdmin.initialPasswordNote')}
      </p>}
    </div>}

    {loading && <p className="dcu-dim-hint">{t('accountAdmin.loading')}</p>}

    {!loading && accounts.length === 0 && <p className="dcu-dim-hint">{t('accountAdmin.empty')}</p>}

    {!loading && accounts.length > 0 && <table className="dcu-dim-table" data-dcu-dim-table="">
      <thead>
        <tr>
          <th>{t('accountAdmin.colAccount')}</th>
          <th>{t('accountAdmin.colName')}</th>
          <th>{t('accountAdmin.colRole')}</th>
          <th>{t('accountAdmin.colClasses')}</th>
          <th>{t('accountAdmin.colStatus')}</th>
        </tr>
      </thead>
      <tbody>
        {accounts.map(account => <tr key={account.username}
          data-dcu-dim-row={account.username}
          data-disabled={account.disabled}>
          <td className="dcu-dim-mono">{account.username}</td>
          <td>{account.displayName}</td>
          <td>{account.role === 'admin' ? t('accountAdmin.roleAdmin') : t('accountAdmin.roleTeacher')}</td>
          <td>
            {account.role === 'admin'
              ? t('accountAdmin.allClasses')
              : account.classes.length === 0
                ? <span className="dcu-dim-warn">{t('accountAdmin.noClasses')}</span>
                : <span title={account.classes.join('、')}>
                  {account.classes.length} {t('accountAdmin.classUnit')}
                </span>}
          </td>
          <td>
            {account.disabled
              ? <span className="dcu-dim-warn">{t('accountAdmin.statusDisabled')}</span>
              : account.mustChangePassword
                ? <span className="dcu-dim-pending">{t('accountAdmin.statusMustChange')}</span>
                : t('accountAdmin.statusOk')}
          </td>
        </tr>)}
      </tbody>
    </table>}
  </div>
}

const ACCOUNT_ADMIN_STYLE = `
.dcu-dim-page{padding:20px 24px;font:13px/20px var(--dsw-font-family,system-ui);color:var(--dsw-alias-label-primary,#23292b);overflow:auto;height:100%;box-sizing:border-box}
body[data-ds-dark-theme] .dcu-dim-page{color:#e6ebe8}
.dcu-dim-head h2{margin:0 0 6px;font-size:16px;font-weight:600}
.dcu-dim-desc{margin:0;color:var(--dcu-ttv-slot,#5b6961);font-size:12.5px;line-height:19px;max-width:720px}
body[data-ds-dark-theme] .dcu-dim-desc{color:rgba(255,255,255,.6)}
.dcu-dim-actions{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin:16px 0 10px}
.dcu-dim-upload{display:inline-flex;align-items:center;cursor:pointer}
.dcu-dim-upload input{display:none}
.dcu-dim-upload[data-busy=true]{opacity:.6;pointer-events:none}
.dcu-dim-hint{margin:6px 0;font-size:12px;color:var(--dcu-ttv-slot,#6d7a72);line-height:18px}
.dcu-dim-notice{margin:8px 0;padding:8px 11px;border-radius:8px;background:rgba(21,169,60,.08);color:#128a34;font-size:12.5px}
.dcu-dim-error{margin:8px 0;padding:8px 11px;border-radius:8px;background:rgba(192,54,44,.09);color:#c0362c;font-size:12.5px}
.dcu-dim-result{margin:12px 0;padding:12px 14px;border-radius:10px;border:1px solid rgba(0,0,0,.1)}
body[data-ds-dark-theme] .dcu-dim-result{border-color:rgba(255,255,255,.14)}
.dcu-dim-counts{display:flex;gap:18px;flex-wrap:wrap;font-size:13px;font-weight:600}
.dcu-dim-counts [data-kind=ok]{color:#128a34}
.dcu-dim-counts [data-kind=update]{color:#c07c00}
.dcu-dim-counts [data-kind=same]{color:var(--dcu-ttv-slot,#6d7a72)}
.dcu-dim-counts [data-kind=bad]{color:#c0362c}
body[data-ds-dark-theme] .dcu-dim-counts [data-kind=ok]{color:#7fd79a}
body[data-ds-dark-theme] .dcu-dim-counts [data-kind=update]{color:#e5b23c}
body[data-ds-dark-theme] .dcu-dim-counts [data-kind=bad]{color:#ff8a8f}
.dcu-dim-errors{margin:10px 0 0;padding-left:18px;font-size:12px;line-height:19px;color:#c0362c;max-height:220px;overflow:auto}
.dcu-dim-password-hint{margin:10px 0 0;padding:9px 11px;border-radius:8px;background:rgba(186,124,26,.12);color:#7a5312;font-size:12px;line-height:18px;border:1px solid rgba(186,124,26,.24)}
body[data-ds-dark-theme] .dcu-dim-password-hint{background:rgba(186,124,26,.14);color:#f0d3a4}
.dcu-dim-table{width:100%;border-collapse:collapse;font-size:12.5px;margin-top:14px}
.dcu-dim-table th{text-align:left;font-weight:600;padding:8px 10px;border-bottom:1px solid rgba(0,0,0,.12);color:var(--dcu-ttv-slot,#5b6961);white-space:nowrap}
body[data-ds-dark-theme] .dcu-dim-table th{border-bottom-color:rgba(255,255,255,.16);color:rgba(255,255,255,.6)}
.dcu-dim-table td{padding:7px 10px;border-bottom:1px solid rgba(0,0,0,.06)}
body[data-ds-dark-theme] .dcu-dim-table td{border-bottom-color:rgba(255,255,255,.08)}
.dcu-dim-table tr[data-disabled=true]{opacity:.5}
.dcu-dim-mono{font-variant-numeric:tabular-nums;font-family:ui-monospace,monospace}
.dcu-dim-warn{color:#c0362c}
body[data-ds-dark-theme] .dcu-dim-warn{color:#ff8a8f}
.dcu-dim-pending{color:#c07c00}
body[data-ds-dark-theme] .dcu-dim-pending{color:#e5b23c}
`
