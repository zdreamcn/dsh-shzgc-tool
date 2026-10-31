/**
 * 可维护字典的管理界面。
 *
 * ## 为什么需要
 *
 * 需求里「学院 / 专业 / 班级 / 校区 / 宿舍楼 / 宿舍号 / 专业代码」都写着
 * 「码表维护，可自由增删」。录入界面用 `datalist` 允许临时输入，
 * 但那些临时值不会自动成为字典项 —— 用户需要一个地方把它们**沉淀**下来，
 * 否则每次都要手打一遍。
 *
 * ## 与录入界面的分工
 *
 *   - 录入界面：能直接输入新值（不卡住工作流）
 *   - 这里：把常用值正式加进字典，之后下拉里就有
 *
 * 两个口子都要有：只有管理界面会让录入变慢，只有自由输入则字典永远是空的。
 */
import { useState } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { NS } from './locales.ts'

/** 7 类可维护字典的中文名（与 schema 里的 dictCategory 对应）。 */
const CATEGORIES: { key: string; label: string; hint?: string }[] = [
  { key: 'college', label: '学院' },
  { key: 'major', label: '专业', hint: '与「专业代码」一一对应时建议两处都加' },
  { key: 'majorCode', label: '专业代码' },
  { key: 'class', label: '班级' },
  { key: 'campus', label: '校区' },
  { key: 'dormBuilding', label: '宿舍楼' },
  { key: 'dormRoom', label: '宿舍号' },
  { key: 'nation', label: '民族', hint: '已预置 56 个，一般不用改' },
]

export function DictManager({ t, dicts, onAdd, onRemove, onClose, busy }: {
  t: TranslateNS<typeof NS>
  dicts: Record<string, string[]>
  onAdd: (category: string, value: string) => void
  onRemove: (category: string, value: string) => void
  onClose: () => void
  busy: boolean
}) {
  const [category, setCategory] = useState(CATEGORIES[0]!.key)
  const [draft, setDraft] = useState('')

  const values = dicts[category] ?? []
  const current = CATEGORIES.find(item => item.key === category)

  const submit = (): void => {
    const value = draft.trim()
    if (value === '' || busy) return
    onAdd(category, value)
    setDraft('')
  }

  return <div className="dcu-dict-mask" role="dialog" aria-modal="true"
    aria-label="字典管理" data-dcu-dict-manager="" onClick={onClose}>
    <style>{DICT_STYLE}</style>
    <div className="dcu-dict-panel" onClick={event => event.stopPropagation()}>
      <div className="dcu-dict-head">
        <strong>字典管理</strong>
        <button type="button" className="dcu-exp-close" aria-label={t('timetable.export.close')}
          onClick={onClose}>×</button>
      </div>

      <div className="dcu-dict-body">
        {/* 左侧：分类 */}
        <div className="dcu-dict-cats">
          {CATEGORIES.map(item => <button type="button" key={item.key}
            data-dcu-dict-cat={item.key} data-active={item.key === category}
            onClick={() => { setCategory(item.key); setDraft('') }}>
            {item.label}
            <span className="dcu-dict-count">{(dicts[item.key] ?? []).length}</span>
          </button>)}
        </div>

        {/* 右侧：该分类的取值 */}
        <div className="dcu-dict-values">
          {current?.hint !== undefined && <p className="dcu-dict-hint">{current.hint}</p>}
          <div className="dcu-dict-add">
            <input value={draft} data-dcu-dict-input="" placeholder={`新增${current?.label ?? ''}…`}
              onChange={event => setDraft(event.target.value)}
              onKeyDown={event => { if (event.key === 'Enter') submit() }} />
            <button type="button" className="dcu-ttv-apply" disabled={busy || draft.trim() === ''}
              data-dcu-dict-add="" onClick={submit}>添加</button>
          </div>
          {values.length === 0
            ? <p className="dcu-dict-empty">还没有任何取值。录入时可以直接输入，再回这里沉淀下来。</p>
            : <ul className="dcu-dict-list">
              {values.map(value => <li key={value} data-dcu-dict-item={value}>
                <span>{value}</span>
                <button type="button" className="dcu-dict-del" title="删除"
                  disabled={busy} onClick={() => onRemove(category, value)}>×</button>
              </li>)}
            </ul>}
        </div>
      </div>
    </div>
  </div>
}

const DICT_STYLE = `
.dcu-dict-mask{position:fixed;inset:0;z-index:1250;display:grid;place-items:center;padding:24px;background:rgba(12,20,16,.42);-webkit-backdrop-filter:blur(2px);backdrop-filter:blur(2px)}
.dcu-dict-panel{display:flex;flex-direction:column;width:min(720px,100%);height:min(520px,86vh);border-radius:14px;background:var(--dsw-alias-bg-base,#fff);box-shadow:0 24px 64px rgba(16,24,20,.28);overflow:hidden}
body[data-ds-dark-theme] .dcu-dict-panel{background:#1e2222}
.dcu-dict-head{display:flex;align-items:center;padding:12px 16px;border-bottom:1px solid rgba(0,0,0,.08)}
.dcu-dict-head strong{flex:1;font-size:13.5px}
body[data-ds-dark-theme] .dcu-dict-head{border-bottom-color:rgba(255,255,255,.1)}
.dcu-dict-body{display:flex;min-height:0;flex:1}
.dcu-dict-cats{display:flex;flex-direction:column;gap:2px;width:150px;flex:none;padding:8px;border-right:1px solid rgba(0,0,0,.08);overflow:auto}
body[data-ds-dark-theme] .dcu-dict-cats{border-right-color:rgba(255,255,255,.1)}
.dcu-dict-cats button{appearance:none;display:flex;align-items:center;gap:6px;font:inherit;font-size:12.5px;padding:7px 10px;border:0;border-radius:7px;background:transparent;color:inherit;cursor:pointer;text-align:left}
.dcu-dict-cats button:hover{background:rgba(0,0,0,.04)}
.dcu-dict-cats button[data-active=true]{background:rgba(21,169,60,.12);color:#127a2e;font-weight:600}
body[data-ds-dark-theme] .dcu-dict-cats button:hover{background:rgba(255,255,255,.06)}
body[data-ds-dark-theme] .dcu-dict-cats button[data-active=true]{color:#7fd79a}
.dcu-dict-count{margin-left:auto;font-size:11px;opacity:.6;font-variant-numeric:tabular-nums}
.dcu-dict-values{display:flex;flex-direction:column;gap:8px;flex:1;min-width:0;padding:12px;overflow:auto}
.dcu-dict-hint{margin:0;font-size:11.5px;color:var(--dcu-ttv-slot,#78857e)}
.dcu-dict-add{display:flex;gap:6px}
.dcu-dict-add input{flex:1;font:inherit;font-size:12.5px;padding:5px 9px;border-radius:6px;border:1px solid rgba(0,0,0,.16);background:var(--dsw-alias-bg-base,#fff);color:inherit;outline:none}
.dcu-dict-add input:focus{border-color:#15a93c;box-shadow:0 0 0 3px rgba(21,169,60,.16)}
body[data-ds-dark-theme] .dcu-dict-add input{background:#242827;border-color:rgba(255,255,255,.18);color:#e6ebe8}
.dcu-dict-list{display:flex;flex-direction:column;gap:2px;margin:0;padding:0;list-style:none}
.dcu-dict-list li{display:flex;align-items:center;gap:8px;padding:5px 8px;border-radius:6px;font-size:12.5px}
.dcu-dict-list li:hover{background:rgba(0,0,0,.04)}
body[data-ds-dark-theme] .dcu-dict-list li:hover{background:rgba(255,255,255,.06)}
.dcu-dict-list li span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dcu-dict-del{appearance:none;flex:none;width:20px;height:20px;border:0;border-radius:5px;background:transparent;color:var(--dcu-ttv-slot,#9aa0a1);font-size:14px;line-height:1;cursor:pointer}
.dcu-dict-del:hover{background:rgba(217,83,79,.15);color:#c0392b}
.dcu-dict-empty{margin:0;font-size:12px;color:var(--dcu-ttv-slot,#78857e);line-height:1.7}
`
