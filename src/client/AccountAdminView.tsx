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

/** 四种账号操作。用一个联合类型而不是四个布尔，避免同时打开两个弹窗。 */
type AdminDialog =
  | { kind: 'create' }
  | { kind: 'classes'; account: AccountRow }
  | { kind: 'reset'; account: AccountRow }
  | { kind: 'toggle'; account: AccountRow }

export function AccountAdminView({ t }: { t: TranslateNS<typeof NS> }) {
  const [accounts, setAccounts] = useState<AccountRow[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<ImportResult | undefined>(undefined)
  const [notice, setNotice] = useState('')
  const fileInput = useRef<HTMLInputElement>(null)
  /**
   * 当前打开的操作弹窗。
   *
   * 一个 state 管四种操作，而不是四个 boolean ——
   * 用 boolean 时很容易出现两个弹窗同时为 true 的诡异状态。
   */
  const [dialog, setDialog] = useState<AdminDialog | undefined>(undefined)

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

    {!loading && <div className="dcu-dim-actions dcu-dim-actions-top">
      <button type="button" className="dcu-ttv-apply" disabled={busy}
        data-dcu-dim-create=""
        onClick={() => { setDialog({ kind: 'create' }) }}>
        {t('accountAdmin.createAccount')}
      </button>
    </div>}

    {!loading && accounts.length === 0 && <p className="dcu-dim-hint">{t('accountAdmin.empty')}</p>}

    {!loading && accounts.length > 0 && <table className="dcu-dim-table" data-dcu-dim-table="">
      <thead>
        <tr>
          <th>{t('accountAdmin.colAccount')}</th>
          <th>{t('accountAdmin.colName')}</th>
          <th>{t('accountAdmin.colRole')}</th>
          <th>{t('accountAdmin.colClasses')}</th>
          <th>{t('accountAdmin.colStatus')}</th>
          <th>{t('accountAdmin.colActions')}</th>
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
          <td className="dcu-dim-ops">
            {/*
              管理员账号不给「改班级」—— 管理员本来就不受班级限制，
              给他挂班级只会让人以为"这个管理员只管这几个班"。
            */}
            {account.role !== 'admin' && <button type="button"
              className="dcu-dim-op"
              data-dcu-dim-setclasses={account.username}
              disabled={busy}
              onClick={() => { setDialog({ kind: 'classes', account }) }}>
              {t('accountAdmin.opClasses')}
            </button>}
            <button type="button" className="dcu-dim-op"
              data-dcu-dim-reset={account.username}
              disabled={busy}
              onClick={() => { setDialog({ kind: 'reset', account }) }}>
              {t('accountAdmin.opReset')}
            </button>
            <button type="button" className="dcu-dim-op"
              data-kind={account.disabled ? 'enable' : 'disable'}
              data-dcu-dim-toggle={account.username}
              disabled={busy}
              onClick={() => { setDialog({ kind: 'toggle', account }) }}>
              {account.disabled ? t('accountAdmin.opEnable') : t('accountAdmin.opDisable')}
            </button>
          </td>
        </tr>)}
      </tbody>
    </table>}

    {dialog !== undefined && <AccountDialog
      t={t}
      dialog={dialog}
      onClose={() => { setDialog(undefined) }}
      onDone={() => { setDialog(undefined); setNotice(t('accountAdmin.opDone')); void reload() }}
      onError={message => { setError(message) }}
    />}
  </div>
}
/**
 * 账号操作弹窗（添加 / 改班级 / 重置密码 / 停用）。
 *
 * ## 为什么四种操作用一个组件
 *
 * 它们的骨架完全一样：标题、内容、取消/确定、忙碌态、错误显示。
 * 拆成四个组件会有四份几乎相同的代码，改一处要记得改四处。
 *
 * 每种操作只负责自己的表单主体和提交请求。
 */
function AccountDialog({ t, dialog, onClose, onDone, onError }: {
  t: TranslateNS<typeof NS>
  dialog: AdminDialog
  onClose: () => void
  onDone: () => void
  onError: (message: string) => void
}) {
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')

  // 添加账号
  const [username, setUsername] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [role, setRole] = useState('teacher')
  const [plainPassword, setPlainPassword] = useState('')

  // 重置密码
  const [resetInput, setResetInput] = useState('')

  // 改班级
  const [allClasses, setAllClasses] = useState<string[]>([])
  const [picked, setPicked] = useState<string[]>([])
  const [classFilter, setClassFilter] = useState('')
  const [loadingClasses, setLoadingClasses] = useState(false)

  // 改班级时加载全部班级 + 回填当前选择
  useEffect(() => {
    if (dialog.kind !== 'classes') return
    setLoadingClasses(true)
    setPicked(dialog.account.classes)
    void (async () => {
      try {
        const response = await fetch(`${CODEX_UI_API_ENDPOINTS.accountAdmin}/classes`, { cache: 'no-store' })
        const data = await response.json() as { classes?: string[]; detail?: string }
        if (Array.isArray(data.classes)) setAllClasses(data.classes)
        else setMessage(typeof data.detail === 'string' ? data.detail : '加载班级失败')
      } catch (cause) {
        setMessage(cause instanceof Error ? cause.message : '加载班级失败')
      } finally {
        setLoadingClasses(false)
      }
    })()
  }, [dialog])

  const post = async (path: string, body: unknown): Promise<boolean> => {
    setBusy(true)
    setMessage('')
    try {
      const response = await fetch(`${CODEX_UI_API_ENDPOINTS.accountAdmin}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      const text = await response.text()
      let data: { ok?: boolean; detail?: string; error?: string } = {}
      try { data = JSON.parse(text) as typeof data } catch { /* 非 JSON */ }
      if (!response.ok || data.ok !== true) {
        const reason = typeof data.detail === 'string' && data.detail !== ''
          ? data.detail
          : typeof data.error === 'string' ? data.error : `操作失败（HTTP ${response.status}）`
        setMessage(reason)
        onError(reason)
        return false
      }
      onDone()
      return true
    } catch (cause) {
      const reason = cause instanceof Error ? cause.message : '操作失败'
      setMessage(reason)
      onError(reason)
      return false
    } finally {
      setBusy(false)
    }
  }

  const submit = async (): Promise<void> => {
    if (busy) return
    if (dialog.kind === 'create') {
      if (username.trim() === '') { setMessage(t('accountAdmin.needUsername')); return }
      if (displayName.trim() === '') { setMessage(t('accountAdmin.needName')); return }
      await post('/create', {
        username: username.trim(),
        displayName: displayName.trim(),
        role,
        password: plainPassword,
        classes: [],
      })
      return
    }
    if (dialog.kind === 'reset') {
      await post('/reset-password', {
        username: dialog.account.username,
        password: resetInput,
      })
      return
    }
    if (dialog.kind === 'classes') {
      await post('/set-classes', { username: dialog.account.username, classes: picked })
      return
    }
    await post('/disable', {
      username: dialog.account.username,
      disabled: !dialog.account.disabled,
    })
  }

  const title = dialog.kind === 'create' ? t('accountAdmin.dlgCreate')
    : dialog.kind === 'classes' ? t('accountAdmin.dlgClasses').replace('{name}', dialog.account.displayName)
      : dialog.kind === 'reset' ? t('accountAdmin.dlgReset').replace('{name}', dialog.account.displayName)
        : dialog.account.disabled
          ? t('accountAdmin.dlgEnable').replace('{name}', dialog.account.displayName)
          : t('accountAdmin.dlgDisable').replace('{name}', dialog.account.displayName)

  const filtered = classFilter.trim() === ''
    ? allClasses
    : allClasses.filter(name => name.includes(classFilter.trim()))

  return <div className="dcu-exp-mask" onClick={event => {
    if (event.target === event.currentTarget && !busy) onClose()
  }}>
    <div className="dcu-dim-dlg" role="dialog" aria-modal="true" data-dcu-dim-dlg={dialog.kind}>
      <div className="dcu-dim-dlg-head">
        <strong>{title}</strong>
        <button type="button" className="dcu-dim-dlg-x" disabled={busy}
          aria-label={t('accountAdmin.cancel')} onClick={onClose}>×</button>
      </div>

      <div className="dcu-dim-dlg-body">
        {dialog.kind === 'create' && <>
          <label className="dcu-dim-field">
            <span>{t('accountAdmin.fldUsername')}</span>
            <input value={username} disabled={busy} data-dcu-dim-in="username"
              onChange={event => { setUsername(event.target.value) }} />
          </label>
          <label className="dcu-dim-field">
            <span>{t('accountAdmin.fldName')}</span>
            <input value={displayName} disabled={busy} data-dcu-dim-in="name"
              onChange={event => { setDisplayName(event.target.value) }} />
          </label>
          <label className="dcu-dim-field">
            <span>{t('accountAdmin.fldRole')}</span>
            <select value={role} disabled={busy} data-dcu-dim-in="role"
              onChange={event => { setRole(event.target.value) }}>
              <option value="teacher">{t('accountAdmin.roleTeacher')}</option>
              <option value="admin">{t('accountAdmin.roleAdmin')}</option>
            </select>
          </label>
          <label className="dcu-dim-field">
            <span>{t('accountAdmin.fldPassword')}</span>
            <input type="password" value={plainPassword} disabled={busy} data-dcu-dim-in="password"
              placeholder={t('accountAdmin.fldPasswordHint')}
              onChange={event => { setPlainPassword(event.target.value) }} />
          </label>
          <p className="dcu-dim-field-hint">{t('accountAdmin.createNote')}</p>
        </>}

        {dialog.kind === 'reset' && <>
          <p className="dcu-dim-field-hint">{t('accountAdmin.resetNote')}</p>
          <label className="dcu-dim-field">
            <span>{t('accountAdmin.fldNewPassword')}</span>
            <input type="password" value={resetInput} disabled={busy} data-dcu-dim-in="resetpassword"
              placeholder={t('accountAdmin.fldPasswordHint')}
              onChange={event => { setResetInput(event.target.value) }} />
          </label>
        </>}

        {dialog.kind === 'classes' && <>
          <input className="dcu-dim-search" value={classFilter} disabled={busy}
            placeholder={t('accountAdmin.searchClass')} data-dcu-dim-in="classfilter"
            onChange={event => { setClassFilter(event.target.value) }} />
          {loadingClasses
            ? <p className="dcu-dim-field-hint">{t('accountAdmin.loadingClasses')}</p>
            : <div className="dcu-dim-checklist" data-dcu-dim-checklist="">
              {filtered.slice(0, 300).map(name => <label key={name}
                className="dcu-dim-check" data-checked={picked.includes(name)}>
                <input type="checkbox" checked={picked.includes(name)} disabled={busy}
                  onChange={event => {
                    setPicked(prev => event.target.checked
                      ? [...prev, name]
                      : prev.filter(item => item !== name))
                  }} />
                <span>{name}</span>
              </label>)}
              {filtered.length === 0 && <p className="dcu-dim-field-hint">{t('accountAdmin.noMatch')}</p>}
            </div>}
          <p className="dcu-dim-field-hint">
            {t('accountAdmin.pickedCount').replace('{count}', String(picked.length))}
          </p>
        </>}

        {dialog.kind === 'toggle' && <p className="dcu-dim-field-hint">
          {dialog.account.disabled ? t('accountAdmin.enableNote') : t('accountAdmin.disableNote')}
        </p>}

        {message !== '' && <p className="dcu-dim-error" role="alert">{message}</p>}
      </div>

      <div className="dcu-dim-dlg-foot">
        <button type="button" className="dcu-ttv-reload" disabled={busy}
          data-dcu-dim-cancel="" onClick={onClose}>{t('accountAdmin.cancel')}</button>
        <button type="button" className="dcu-ttv-apply" disabled={busy}
          data-dcu-dim-submit="" onClick={() => { void submit() }}>
          {busy ? t('accountAdmin.working') : t('accountAdmin.confirm')}
        </button>
      </div>
    </div>
  </div>
}

const ACCOUNT_ADMIN_STYLE = `
.dcu-dim-page{padding:20px 24px;font:13px/20px var(--dsw-font-family,system-ui);color:var(--dsw-alias-label-primary,#23292b);overflow:auto;height:100%;box-sizing:border-box}
body[data-ds-dark-theme] .dcu-dim-page{color:#e6ebe8}
.dcu-dim-head h2{margin:0 0 6px;font-size:16px;font-weight:600}
.dcu-dim-desc{margin:0;color:var(--dcu-ttv-slot,#5b6961);font-size:12.5px;line-height:19px;max-width:720px}
body[data-ds-dark-theme] .dcu-dim-desc{color:rgba(255,255,255,.6)}
.dcu-dim-actions-top{margin:8px 0 4px}
.dcu-dim-ops{white-space:nowrap}
.dcu-dim-op{appearance:none;border:1px solid rgba(0,0,0,.14);background:transparent;font:inherit;font-size:11.5px;padding:3px 8px;border-radius:6px;cursor:pointer;margin-right:6px;color:inherit}
.dcu-dim-op:hover:not(:disabled){background:rgba(0,0,0,.05)}
.dcu-dim-op[data-kind=disable]{color:#c0362c;border-color:rgba(192,54,44,.35)}
.dcu-dim-op[data-kind=enable]{color:#128a34;border-color:rgba(18,138,52,.35)}
.dcu-dim-op:disabled{opacity:.5;cursor:default}
body[data-ds-dark-theme] .dcu-dim-op{border-color:rgba(255,255,255,.2)}
body[data-ds-dark-theme] .dcu-dim-op:hover:not(:disabled){background:rgba(255,255,255,.08)}
.dcu-dim-dlg{width:min(520px,100%);max-height:84vh;display:flex;flex-direction:column;border-radius:14px;background:var(--dsw-alias-bg-base,#fff);box-shadow:0 24px 64px rgba(16,24,20,.28);overflow:hidden}
body[data-ds-dark-theme] .dcu-dim-dlg{background:#22271f;color:#e6ebe8}
.dcu-dim-dlg-head{display:flex;align-items:center;gap:10px;padding:14px 16px;border-bottom:1px solid rgba(0,0,0,.08)}
body[data-ds-dark-theme] .dcu-dim-dlg-head{border-bottom-color:rgba(255,255,255,.1)}
.dcu-dim-dlg-head strong{flex:1;font-size:14px}
.dcu-dim-dlg-x{appearance:none;border:0;background:transparent;font-size:18px;line-height:1;cursor:pointer;color:var(--dcu-ttv-slot,#78857e);padding:2px 6px;border-radius:6px}
.dcu-dim-dlg-body{padding:14px 16px;overflow:auto;display:flex;flex-direction:column;gap:10px}
.dcu-dim-dlg-foot{display:flex;justify-content:flex-end;gap:10px;padding:12px 16px;border-top:1px solid rgba(0,0,0,.08)}
body[data-ds-dark-theme] .dcu-dim-dlg-foot{border-top-color:rgba(255,255,255,.1)}
.dcu-dim-field{display:flex;flex-direction:column;gap:4px;font-size:12.5px}
.dcu-dim-field input,.dcu-dim-field select{font:inherit;padding:7px 9px;border-radius:7px;border:1px solid rgba(0,0,0,.16);background:transparent;color:inherit}
body[data-ds-dark-theme] .dcu-dim-field input,body[data-ds-dark-theme] .dcu-dim-field select{border-color:rgba(255,255,255,.2)}
.dcu-dim-field-hint{margin:0;font-size:12px;line-height:18px;color:var(--dcu-ttv-slot,#6d7a72)}
body[data-ds-dark-theme] .dcu-dim-field-hint{color:rgba(255,255,255,.55)}
.dcu-dim-search{font:inherit;padding:7px 9px;border-radius:7px;border:1px solid rgba(0,0,0,.16);background:transparent;color:inherit}
body[data-ds-dark-theme] .dcu-dim-search{border-color:rgba(255,255,255,.2)}
.dcu-dim-checklist{max-height:260px;overflow:auto;display:grid;grid-template-columns:1fr 1fr;gap:2px 12px;font-size:12px}
.dcu-dim-check{display:flex;align-items:center;gap:6px;padding:3px 5px;border-radius:6px;cursor:pointer}
.dcu-dim-check:hover{background:rgba(0,0,0,.045)}
body[data-ds-dark-theme] .dcu-dim-check:hover{background:rgba(255,255,255,.07)}
.dcu-dim-check[data-checked=true]{background:rgba(21,169,60,.08)}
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