/**
 * 可输入 + 可滚动的下拉选择器。
 *
 * ## 为什么不用原生控件
 *
 * 之前字典字段用 `<input list>` + `<datalist>`。它的候选项列表**样式和滚动
 * 完全由浏览器控制**：民族有 56 项，展开后既滚不动、也拉不动、还没有滚动条 ——
 * CSS 对它无效（`datalist` 的弹层属于浏览器原生 UI，不在文档流里）。
 *
 * 原生 `<select>` 也一样：它的弹层由操作系统绘制，在滚动容器里可能被裁切，
 * 且同样无法定制。所以这里自己做——输入框 + 绝对定位的选项面板，
 * 滚动、高度、键盘都能控制。
 *
 * ## 行为
 *
 * - 点输入框或按 ↓ 展开
 * - 输入时按关键字过滤（既能选，也能直接输入字典里没有的新值）
 * - ↑↓ 移动、Enter 选中、Esc 关闭
 * - 面板固定最大高度 + `overflow:auto` → **一定能滚动**
 * - 点面板外部关闭
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { Z } from './dialog-style.ts'

/** 面板最大高度（px）。超过就出滚动条。 */
const PANEL_MAX_HEIGHT = 260

export function ComboSelect({ value, options, onChange, onBlur, placeholder, testId }: {
  value: string
  options: readonly string[]
  onChange: (next: string) => void
  /** 失焦回调（用于即时校验）。参数是当前值。 */
  onBlur?: (current: string) => void
  placeholder?: string
  testId?: string
}) {
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState(value)
  /** 当前高亮项在过滤结果里的下标。 */
  const [active, setActive] = useState(-1)
  const rootRef = useRef<HTMLDivElement | null>(null)
  const listRef = useRef<HTMLDivElement | null>(null)

  // 外部值变化时同步草稿（比如点了「清空」或换了学生）
  useEffect(() => { setDraft(value) }, [value])

  // 点外部关闭
  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent): void => {
      if (rootRef.current?.contains(event.target as Node) === true) return
      setOpen(false)
    }
    window.addEventListener('pointerdown', onPointerDown)
    return () => { window.removeEventListener('pointerdown', onPointerDown) }
  }, [open])

  /** 按输入内容过滤；没输入时显示全部。 */
  const filtered = useMemo(() => {
    const needle = draft.trim()
    if (needle === '' || needle === value) return options
    return options.filter(option => option.includes(needle))
  }, [options, draft, value])

  // 高亮项滚进可视区
  useEffect(() => {
    if (!open || active < 0) return
    const list = listRef.current
    const item = list?.children[active] as HTMLElement | undefined
    item?.scrollIntoView({ block: 'nearest' })
  }, [open, active])

  const commit = (next: string): void => {
    onChange(next)
    setDraft(next)
    setOpen(false)
    setActive(-1)
  }

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (!open) { setOpen(true); return }
      const delta = event.key === 'ArrowDown' ? 1 : -1
      setActive(previous => {
        const next = previous + delta
        if (next < 0) return filtered.length - 1
        if (next >= filtered.length) return 0
        return next
      })
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      /*
       * 有高亮项就选它；没有就**把当前输入原样提交** ——
       * 这是「允许填字典里没有的值」的关键，不然用户输入完按回车无效。
       */
      commit(active >= 0 && filtered[active] !== undefined ? filtered[active]! : draft)
      return
    }
    if (event.key === 'Escape') { setOpen(false); setDraft(value); return }
  }

  return <div className="dcu-combo" ref={rootRef} data-dcu-combo="">
    <input
      value={draft}
      data-dcu-stf-input={testId}
      placeholder={placeholder}
      autoComplete="off"
      onFocus={() => setOpen(true)}
      onClick={() => setOpen(true)}
      onChange={event => { setDraft(event.target.value); setOpen(true); setActive(-1) }}
      onKeyDown={onKeyDown}
      /*
       * 失焦不立刻关：否则点选项时面板先消失，点不到。
       * 同时触发上层校验 —— 但要等一会儿再报，因为点选项时也算失焦，
       * 立刻校验会在用户还没选完就闪一下错误。
       */
      onBlur={() => {
        const current = draft
        setTimeout(() => setOpen(false), 120)
        if (onBlur !== undefined) setTimeout(() => onBlur(current), 160)
      }}
    />
    <button type="button" className="dcu-combo-arrow" tabIndex={-1}
      aria-label="展开" onClick={() => setOpen(previous => !previous)}>▾</button>
    {open && <div className="dcu-combo-panel" ref={listRef} data-dcu-combo-panel=""
      style={{ maxHeight: PANEL_MAX_HEIGHT }}>
      {filtered.length === 0
        ? <div className="dcu-combo-empty">
          {draft.trim() === '' ? '（无可选项）' : `按 Enter 使用「${draft.trim()}」`}
        </div>
        : filtered.map((option, index) => <button type="button" key={option}
          className="dcu-combo-item"
          data-active={index === active}
          data-selected={option === value}
          onMouseEnter={() => setActive(index)}
          /* 用 mousedown 而不是 click：mousedown 早于 input 的 blur，选得中 */
          onMouseDown={event => { event.preventDefault(); commit(option) }}>
          {option}
        </button>)}
    </div>}
  </div>
}

export const COMBO_STYLE = `
.dcu-combo{position:relative;display:flex;align-items:center;flex:1;min-width:0}
.dcu-combo input{flex:1;min-width:0;padding-right:30px}
.dcu-combo-arrow{
  position:absolute;right:4px;top:50%;transform:translateY(-50%);
  appearance:none;width:22px;height:22px;border:0;border-radius:6px;
  background:transparent;color:var(--dcu-ttv-slot,#7d8c84);
  font-size:11px;line-height:1;cursor:pointer;
  display:grid;place-items:center;
  transition:background .15s ease,color .15s ease;
}
.dcu-combo-arrow:hover{background:rgba(0,0,0,.06);color:#127a2e}
body[data-ds-dark-theme] .dcu-combo-arrow:hover{background:rgba(255,255,255,.08);color:#7fd79a}
/*
  选项面板：**固定最大高度 + overflow:auto**。
  这是解决「滚不动」的关键 —— 原生 datalist 的弹层不在文档流里，CSS 管不到。
*/
.dcu-combo-panel{
  position:absolute;left:0;right:0;top:calc(100% + 4px);z-index:${Z.combo};
  overflow-y:auto;overscroll-behavior:contain;padding:5px;
  border-radius:10px;border:1px solid rgba(0,0,0,.1);
  background:var(--dsw-alias-bg-base,#fff);
  box-shadow:0 12px 32px rgba(0,0,0,.16),0 2px 6px rgba(0,0,0,.06);
}
body[data-ds-dark-theme] .dcu-combo-panel{background:#242827;border-color:rgba(255,255,255,.14)}
.dcu-combo-item{
  appearance:none;display:block;width:100%;text-align:left;
  font:inherit;font-size:13px;line-height:1.5;
  padding:8px 10px;border:0;border-radius:7px;
  background:transparent;color:inherit;cursor:pointer;
  white-space:nowrap;overflow:hidden;text-overflow:ellipsis;
  transition:background .1s ease;
}
.dcu-combo-item[data-active=true]{background:rgba(21,169,60,.12)}
.dcu-combo-item[data-selected=true]{color:#127a2e;font-weight:600;background:rgba(21,169,60,.08)}
body[data-ds-dark-theme] .dcu-combo-item[data-selected=true]{color:#7fd79a;background:rgba(127,215,154,.1)}
.dcu-combo-empty{padding:10px 10px;font-size:12px;line-height:1.5;color:var(--dcu-ttv-slot,#7d8c84)}
`
