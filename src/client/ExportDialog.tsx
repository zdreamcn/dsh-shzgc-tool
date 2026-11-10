/**
 * 导出对话框：选字段 → 导出 .xlsx。
 *
 * ## 需求
 *
 *   • 导出成真正的 .xlsx，**所有字段都是文本格式**
 *   • 点导出时可以选择导出哪些字段
 *   • **每次都重置为全选**（不记忆上次选择）
 *
 * ## 交互
 *
 *   顶部：[全选] [全不选]      已选 N / 共 M 个字段
 *   中间：按 7 个分组列出，每组有「全选」勾选框，可折叠
 *   底部：[取消] [导出]
 *
 * 分组**复用录入表单的 GROUPS**（基础信息 / 社媒信息 / 招生信息 /
 * 户籍与地址 / 家校联系 / 资助与缴费 / 备注），这样两边看到的分类一致，
 * 不会出现「导出这里归到别的组」的困惑。
 */
import { useMemo, useState } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { CODEX_UI_API_ENDPOINTS } from '../business-api.ts'
import { TEMPLATE_FIELDS, type StudentFieldKey } from '../local-student-schema.ts'
import { GROUP_OF } from './StudentFormPanel.tsx'
import { NS } from './locales.ts'
import { Z } from './dialog-style.ts'

/** 分组顺序：和录入表单保持一致。 */
const GROUP_ORDER: string[] = [
  '基础信息', '社媒信息', '招生信息', '户籍与地址', '家校联系', '资助与缴费', '备注',
]

type Props = {
  t: TranslateNS<typeof NS>
  /**
   * 可选的班级名（当前用户能看到的班）。
   *
   * 由调用方从**已经加载好的学生列表**里提取 ——
   * 不额外请求接口：那份数据本来就在手上，再打一次接口纯属浪费。
   */
  classOptions?: string[]
  /** 关闭对话框（取消/导出后）。 */
  onClose: () => void
  /** 导出成功后的回调（用于显示提示）。 */
  onDone?: (info: {
    students: number
    photos: number
    missing: number
    /** 下载的文件名（外面用它做 Toast 文案）。 */
    filename: string
    /** 文件大小（字节）。 */
    size: number
  }) => void
}

export function ExportDialog({ t, classOptions = [], onClose, onDone }: Props) {
  /**
   * 已选字段。
   *
   * **每次打开都是全选**（需求：不记忆上次选择）——
   * 所以初始值直接用全部字段，不用读任何存储。
   */
  const [selected, setSelected] = useState<Set<string>>(
    () => new Set(TEMPLATE_FIELDS.map(field => field.key)),
  )
  /** 折叠起来的分组（默认全展开）。 */
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  /**
   * 导出范围。
   *
   * 默认「全部班级」—— 保持老行为（以前就是导出全部），
   * 想让老师选班级时才多点两下。
   */
  const [scope, setScope] = useState<'all' | 'class'>('all')
  /** 勾选的班级名（scope === 'class' 时生效）。 */
  const [pickedClasses, setPickedClasses] = useState<string[]>([])

  /** 按分组归类字段。 */
  const groups = useMemo(() => {
    const map = new Map<string, typeof TEMPLATE_FIELDS[number][]>()
    for (const field of TEMPLATE_FIELDS) {
      const group = GROUP_OF.get(field.key as StudentFieldKey) ?? '基础信息'
      const list = map.get(group)
      if (list === undefined) map.set(group, [field])
      else list.push(field)
    }
    // 按 GROUP_ORDER 排，未知分组放最后
    const ordered: { title: string; fields: typeof TEMPLATE_FIELDS[number][] }[] = []
    for (const title of GROUP_ORDER) {
      const fields = map.get(title)
      if (fields !== undefined) ordered.push({ title, fields })
    }
    for (const [title, fields] of map) {
      if (!GROUP_ORDER.includes(title)) ordered.push({ title, fields })
    }
    return ordered
  }, [])

  const total = TEMPLATE_FIELDS.length
  const selectedCount = selected.size
  const allSelected = selectedCount === total

  const toggleOne = (key: string): void => {
    setSelected(prev => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  /** 整组全选 / 全不选。 */
  const toggleGroup = (keys: readonly string[]): void => {
    setSelected(prev => {
      const next = new Set(prev)
      const allIn = keys.every(key => next.has(key))
      for (const key of keys) {
        if (allIn) next.delete(key)
        else next.add(key)
      }
      return next
    })
  }

  const doExport = async (): Promise<void> => {
    if (selectedCount === 0) {
      setError('至少要选一个字段')
      return
    }
    /*
     * 选了「指定班级」但一个都没勾：直接拦。
     *
     * 不拦的话会走"不传班级 = 导出全部"的逻辑，
     * 老师以为在导某个班，实际把全校导走了 —— 反直觉且危险。
     */
    if (scope === 'class' && pickedClasses.length === 0) {
      setError('请至少选择一个班级')
      return
    }
    setBusy(true)
    setError('')
    try {
      /*
       * 字段按 TEMPLATE_FIELDS 的原始顺序传（不是用户勾选顺序），
       * 这样导出的列顺序和录入表单一致。
       */
      const keys = TEMPLATE_FIELDS
        .map(field => field.key)
        .filter(key => selected.has(key))

      const url = `${CODEX_UI_API_ENDPOINTS.studentCloud}?${new URLSearchParams({
        mode: 'export',
        fields: keys.join(','),
        /*
         * 班级范围：逗号分隔的班级名。不传 = 全部。
         * 后端还会按权限再过滤一次 —— 老师永远导不到别人的班。
         */
        ...(scope === 'class' ? { classes: pickedClasses.join(',') } : {}),
      })}`

      /*
       * **用 fetch 而不是 <a download>**。
       *
       * `<a download>` 点击后浏览器自己去拿，前端**既拿不到文件大小、
       * 也不知道成功还是失败** —— 导入/导出这类操作需要明确反馈，
       * 所以先 fetch 成 Blob，再触发下载。
       * 导出的是 xlsx（几百 KB），占内存可以接受。
       */
      const response = await fetch(url)
      if (!response.ok) {
        const text = await response.text()
        throw new Error(text.trim() === ''
          ? `导出失败（HTTP ${response.status}）`
          : `导出失败：${text.slice(0, 150)}`)
      }
      const blob = await response.blob()
      if (blob.size === 0) throw new Error('导出的文件是空的，请重试')

      /* 从 content-disposition 里取文件名（后端会带） */
      const disposition = response.headers.get('content-disposition') ?? ''
      const match = /filename\*=UTF-8''([^;]+)/i.exec(disposition)
      const filename = match === null
        ? `学生数据-${new Date().toISOString().slice(0, 10)}.xlsx`
        : decodeURIComponent(match[1]!)

      const objectUrl = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = objectUrl
      link.download = filename
      document.body.appendChild(link)
      link.click()
      link.remove()
      URL.revokeObjectURL(objectUrl)

      /* 成功回调：外面弹 Toast，说清文件名和大小 */
      onDone?.({ students: 0, photos: 0, missing: 0, filename, size: blob.size })
      onClose()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '导出失败')
    } finally {
      setBusy(false)
    }
  }

  return <div className="dcu-expdlg-mask" data-dcu-export-dialog=""
    onClick={event => { if (event.target === event.currentTarget && !busy) onClose() }}>
    <div className="dcu-expdlg" role="dialog" aria-modal="true" aria-label="导出学生数据">
      <h3 className="dcu-expdlg-title">导出学生数据</h3>
      <p className="dcu-expdlg-desc">
        导出为 Excel（.xlsx），所有字段按文本保存 ——
        身份证号、学号、电话不会因位数太长被 Excel 改成科学计数。
      </p>

      {/*
        导出范围：全部 / 指定班级。
        班级列表只包含**当前用户能看到的班**（后端已按权限裁剪），
        所以这里不用再判权限。
      */}
      <div className="dcu-expdlg-scope" data-dcu-export-scope="">
        <div className="dcu-expdlg-scope-tabs">
          <button type="button" data-active={scope === 'all'} disabled={busy}
            data-dcu-export-scope-all=""
            onClick={() => { setScope('all') }}>
            全部班级
          </button>
          <button type="button" data-active={scope === 'class'} disabled={busy}
            data-dcu-export-scope-class=""
            onClick={() => { setScope('class') }}>
            指定班级
          </button>
        </div>
        {scope === 'class' && <div className="dcu-expdlg-scope-list">
          {classOptions.length === 0
            ? <p className="dcu-expdlg-scope-empty">没有可选班级（可能还没分配到班级）</p>
            : classOptions.map(name => <label key={name} className="dcu-expdlg-check"
              data-checked={pickedClasses.includes(name)}>
              <input type="checkbox" checked={pickedClasses.includes(name)} disabled={busy}
                data-dcu-export-class={name}
                onChange={event => {
                  setPickedClasses(prev => event.target.checked
                    ? [...prev, name]
                    : prev.filter(item => item !== name))
                }} />
              <span>{name}</span>
            </label>)}
        </div>}
        {scope === 'class' && classOptions.length > 0 && <p className="dcu-expdlg-scope-hint">
          已选 {pickedClasses.length} 个班级
          {pickedClasses.length === 0 && '（至少选一个）'}
        </p>}
      </div>

      {/* 全选 / 全不选 */}
      <div className="dcu-expdlg-bar">
        <label className="dcu-expdlg-check">
          <input type="checkbox" checked={allSelected}
            data-dcu-export-all=""
            onChange={() => {
              setSelected(allSelected
                ? new Set()
                : new Set(TEMPLATE_FIELDS.map(field => field.key)))
            }} />
          <span>全选</span>
        </label>
        <button type="button" className="dcu-expdlg-link" disabled={busy}
          onClick={() => setSelected(new Set())}>全不选</button>
        <span className="dcu-expdlg-count" data-dcu-export-count="">
          已选 {selectedCount} / {total} 个字段
        </span>
      </div>

      {/* 分组列表 */}
      <div className="dcu-expdlg-body">
        {groups.map(group => {
          const keys = group.fields.map(field => field.key)
          const checkedInGroup = keys.filter(key => selected.has(key)).length
          const allInGroup = checkedInGroup === keys.length
          const isCollapsed = collapsed.has(group.title)
          return <section key={group.title} className="dcu-expdlg-group">
            <div className="dcu-expdlg-group-head">
              <label className="dcu-expdlg-check">
                <input type="checkbox" checked={allInGroup}
                  ref={element => {
                    /* 部分选中显示为「半选」 */
                    if (element !== null) {
                      element.indeterminate = checkedInGroup > 0 && !allInGroup
                    }
                  }}
                  data-dcu-export-group={group.title}
                  onChange={() => toggleGroup(keys)} />
                <span>{group.title}</span>
              </label>
              <span className="dcu-expdlg-group-count">{checkedInGroup}/{keys.length}</span>
              <button type="button" className="dcu-expdlg-link"
                onClick={() => setCollapsed(prev => {
                  const next = new Set(prev)
                  if (next.has(group.title)) next.delete(group.title)
                  else next.add(group.title)
                  return next
                })}>
                {isCollapsed ? '展开' : '收起'}
              </button>
            </div>
            {!isCollapsed && <div className="dcu-expdlg-fields">
              {group.fields.map(field => <label key={field.key} className="dcu-expdlg-check dcu-expdlg-field">
                <input type="checkbox" checked={selected.has(field.key)}
                  data-dcu-export-field={field.key}
                  onChange={() => toggleOne(field.key)} />
                <span>{field.label}</span>
              </label>)}
            </div>}
          </section>
        })}
      </div>

      {error !== '' && <p className="dcu-expdlg-error" role="alert">{error}</p>}

      <div className="dcu-expdlg-actions">
        <button type="button" className="dcu-expdlg-cancel" disabled={busy}
          data-dcu-export-cancel="" onClick={onClose}>取消</button>
        <button type="button" className="dcu-expdlg-submit"
          disabled={busy || selectedCount === 0}
          data-dcu-export-submit="" onClick={() => { void doExport() }}>
          {busy ? '导出中…' : `导出（${selectedCount} 个字段）`}
        </button>
      </div>
    </div>
  </div>
}

export const EXPORT_DIALOG_STYLE = `
.dcu-expdlg-mask{position:fixed;inset:0;z-index:${Z.dialog};display:grid;place-items:center;padding:24px;background:rgba(15,23,20,.42);-webkit-backdrop-filter:blur(2px);backdrop-filter:blur(2px)}
.dcu-expdlg{width:min(760px,100%);max-height:min(86vh,760px);box-sizing:border-box;display:flex;flex-direction:column;padding:20px 22px;border-radius:14px;background:var(--dsw-alias-bg-base,#fff);border:1px solid rgba(0,0,0,.08);box-shadow:0 20px 48px rgba(20,30,26,.24);font:13px/20px var(--dsw-font-family,system-ui);color:var(--dsw-alias-label-primary,#23292b)}
body[data-ds-dark-theme] .dcu-expdlg{background:#242827;border-color:rgba(255,255,255,.14);color:#e6ebe8}
.dcu-expdlg-title{margin:0 0 6px;font-size:15px;font-weight:600}
.dcu-expdlg-desc{margin:0 0 14px;font-size:12px;line-height:18px;color:var(--dcu-sidebar-tertiary,#5b6961)}
body[data-ds-dark-theme] .dcu-expdlg-desc{color:rgba(255,255,255,.6)}
/* 顶部工具条 */
.dcu-expdlg-bar{display:flex;align-items:center;gap:12px;flex-wrap:wrap;padding:8px 10px;margin-bottom:10px;border-radius:8px;background:rgba(21,169,60,.06);border:1px solid rgba(21,169,60,.2)}
.dcu-expdlg-count{margin-left:auto;font-size:12px;color:var(--dcu-sidebar-tertiary,#5b6961);font-variant-numeric:tabular-nums}
body[data-ds-dark-theme] .dcu-expdlg-count{color:rgba(255,255,255,.6)}
/* 勾选项 */
.dcu-expdlg-check{display:inline-flex;align-items:center;gap:6px;cursor:pointer;font-size:12.5px}
.dcu-expdlg-check input{width:14px;height:14px;margin:0;accent-color:#15a93c;cursor:pointer}
/* 分组 */
.dcu-expdlg-body{flex:1;min-height:0;overflow:auto;border:1px solid rgba(0,0,0,.08);border-radius:10px;padding:4px 12px}
body[data-ds-dark-theme] .dcu-expdlg-body{border-color:rgba(255,255,255,.12)}
.dcu-expdlg-group{padding:10px 0;border-bottom:1px solid rgba(0,0,0,.06)}
.dcu-expdlg-group:last-child{border-bottom:none}
body[data-ds-dark-theme] .dcu-expdlg-group{border-bottom-color:rgba(255,255,255,.08)}
.dcu-expdlg-group-head{display:flex;align-items:center;gap:10px}
.dcu-expdlg-group-head .dcu-expdlg-check{font-weight:600;font-size:13px}
.dcu-expdlg-group-count{font-size:11.5px;color:var(--dcu-sidebar-tertiary,#7a8781);font-variant-numeric:tabular-nums}
body[data-ds-dark-theme] .dcu-expdlg-group-count{color:rgba(255,255,255,.45)}
.dcu-expdlg-group-head .dcu-expdlg-link{margin-left:auto}
.dcu-expdlg-fields{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:6px 14px;margin-top:8px;padding-left:2px}
.dcu-expdlg-field{font-weight:400;font-size:12px}
/* 链接式按钮 */
.dcu-expdlg-link{appearance:none;font:inherit;font-size:12px;padding:2px 6px;border-radius:6px;border:1px solid transparent;background:transparent;color:#15a93c;cursor:pointer}
.dcu-expdlg-link:hover{background:rgba(21,169,60,.1)}
.dcu-expdlg-link:disabled{opacity:.5;cursor:default}
/* 错误 */
.dcu-expdlg-error{margin:10px 0 0;padding:7px 9px;border-radius:8px;font-size:12px;background:rgba(186,50,50,.1);color:#a63232}
body[data-ds-dark-theme] .dcu-expdlg-error{background:rgba(220,90,90,.16);color:#f0a8a8}
/* 底部按钮 */
.dcu-expdlg-actions{display:flex;justify-content:flex-end;gap:8px;margin-top:14px}
.dcu-expdlg-cancel,.dcu-expdlg-submit{appearance:none;font:inherit;font-size:13px;padding:7px 16px;border-radius:8px;cursor:pointer;border:1px solid rgba(0,0,0,.14);background:transparent;color:inherit}
.dcu-expdlg-cancel:hover{background:rgba(0,0,0,.05)}
.dcu-expdlg-submit{border-color:transparent;background:#15a93c;color:#fff;font-weight:600}
.dcu-expdlg-submit:hover:not(:disabled){background:#12902f}
.dcu-expdlg-submit:disabled,.dcu-expdlg-cancel:disabled{opacity:.6;cursor:default}
body[data-ds-dark-theme] .dcu-expdlg-cancel{border-color:rgba(255,255,255,.18)}
body[data-ds-dark-theme] .dcu-expdlg-cancel:hover{background:rgba(255,255,255,.08)}
.dcu-expdlg-scope{margin:10px 0 12px;padding:10px 12px;border-radius:9px;background:rgba(0,0,0,.03)}
body[data-ds-dark-theme] .dcu-expdlg-scope{background:rgba(255,255,255,.05)}
.dcu-expdlg-scope-tabs{display:flex;gap:8px;margin-bottom:8px}
.dcu-expdlg-scope-tabs button{appearance:none;font:inherit;font-size:12.5px;padding:5px 12px;border-radius:7px;border:1px solid rgba(0,0,0,.14);background:transparent;color:inherit;cursor:pointer}
.dcu-expdlg-scope-tabs button[data-active=true]{background:#15a93c;border-color:#15a93c;color:#fff;font-weight:600}
body[data-ds-dark-theme] .dcu-expdlg-scope-tabs button{border-color:rgba(255,255,255,.2)}
.dcu-expdlg-scope-list{display:grid;grid-template-columns:1fr 1fr;gap:2px 12px;max-height:150px;overflow:auto;font-size:12.5px}
.dcu-expdlg-scope-empty,.dcu-expdlg-scope-hint{margin:4px 0 0;font-size:12px;color:var(--dcu-ttv-slot,#6d7a72)}
body[data-ds-dark-theme] .dcu-expdlg-scope-empty,body[data-ds-dark-theme] .dcu-expdlg-scope-hint{color:rgba(255,255,255,.55)}
.dcu-expdlg-check[data-checked=true]{background:rgba(21,169,60,.08);border-radius:6px}
`
