import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { NS } from './locales.ts'
import type { WorkspaceState, WorkspaceTab } from './workspace-tabs.ts'
import type { WorkspaceStore } from './workspace-store.ts'
import { FloatingTabWindow } from './FloatingTabWindow.tsx'

const STYLE = `
.dcu-ws{display:flex;flex-direction:column;flex:1;height:100%;min-height:0;box-sizing:border-box;background:var(--dsw-alias-bg-base,#fff);color:var(--dsw-alias-label-primary,#23292b);font:14px/20px var(--dsw-font-family,system-ui)}
.dcu-ws-tabs{display:flex;align-items:stretch;gap:2px;flex:none;min-width:0;overflow-x:auto;overflow-y:hidden;box-sizing:border-box;scrollbar-width:thin;padding:6px 12px 0;border-bottom:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.08))}
.dcu-ws-tab{display:inline-flex;align-items:center;gap:6px;flex:none;max-width:220px;height:34px;padding:0 8px 0 12px;border:1px solid transparent;border-bottom:0;border-radius:8px 8px 0 0;background:transparent;color:var(--dsw-alias-label-secondary,#5b6263);font:inherit;font-size:13px;cursor:pointer;white-space:nowrap;user-select:none}
.dcu-ws-tab:hover{background:color-mix(in srgb,var(--dsw-alias-label-primary,#23292b) 5%,transparent)}
.dcu-ws-tab[aria-selected=true]{background:var(--dsw-alias-bg-base,#fff);border-color:var(--dsw-alias-border-l2,rgba(0,0,0,.1));color:var(--dsw-alias-label-primary,#23292b);font-weight:500;position:relative;top:1px}
.dcu-ws-tab[data-detaching=true]{opacity:.45;cursor:grabbing}
.dcu-ws-tab:focus-visible{outline:2px solid #0e6d28;outline-offset:-2px}
.dcu-ws-tab-label{overflow:hidden;text-overflow:ellipsis;pointer-events:none}
.dcu-ws-tab-close{display:grid;place-items:center;width:18px;height:18px;flex:none;padding:0;border:0;border-radius:4px;background:transparent;color:inherit;cursor:pointer;opacity:.55}
.dcu-ws-tab-close:hover{opacity:1;background:color-mix(in srgb,var(--dsw-alias-label-primary,#23292b) 10%,transparent)}
/*
 * 内容区：box-sizing 必须显式声明。
 * 宽度是 100%（继承 flex 列宽），若按 content-box 再加左右 20px 内边距，
 * 实际宽度就会超出容器 40px，窄窗口下直接冒出横向滚动条。
 * overflow-x 保持 auto 只是兜底，正常情况下不应出现。
 */
.dcu-ws-body{flex:1;min-width:0;min-height:0;overflow:auto;box-sizing:border-box;padding:16px 20px 24px}
.dcu-ws-body[data-pad=false]{padding:0}
/*
 * 每个选项卡一个 pane，全部常驻，靠 hidden 切换。
 * 用 display:none 而不是卸载，组件状态（已加载的数据、筛选条件、
 * 滚动位置）都能保住，切回来不用重新加载。
 * 用 height:100% 让可见 pane 撑满内容区，滚动仍交给 .dcu-ws-body。
 */
.dcu-ws-pane{height:100%;min-height:0;box-sizing:border-box}
.dcu-ws-pane[hidden]{display:none}
.dcu-ws-empty{display:grid;place-items:center;align-content:center;gap:6px;height:100%;min-height:240px;color:var(--dsw-alias-label-tertiary,#9aa0a1);font-size:13px;text-align:center}
/*
 * 课表页头。此前这三个 class 只有名字、没有任何样式规则，
 * 导致「学校课表」与副标题挤在同一行同字号，没有层级。
 *
 * 宽度：不再限制 max-width、不再居中（需求）。
 * 之前限了 1080px 并居中，宽屏下左右各留一大块空白；
 * 现在和学生工作那些页面一致，撑满内容区。
 */
.dcu-ws-timetable{width:100%}
.dcu-ws-timetable-head{display:flex;align-items:baseline;flex-wrap:wrap;gap:10px;margin:0 0 12px}
.dcu-ws-timetable-title{font-size:16px;line-height:24px;font-weight:600;color:var(--dsw-alias-label-primary,#23292b)}
.dcu-ws-timetable-sub{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary,#5b6263)}
`

/** 拖动超过该距离才认为是「拖出」，避免把点击误判成拖拽。 */
const DETACH_THRESHOLD = 24

export type WorkspaceContainerProps = {
  t: TranslateNS<typeof NS>
  store: WorkspaceStore
  /** 渲染选项卡内容；由调用方决定 builtin / settings 各自怎么渲染。 */
  renderTab: (tab: WorkspaceTab) => ReactNode
  /** 内容区是否需要内边距（设置页自带留白时为 false）。 */
  padded?: boolean
  /** 最后一个选项卡被关闭时回调，用于自动退回对话区，避免停在空工作台。 */
  onEmpty?: () => void
  /** 浮层缩回工作台时回调，用于确保主区域正显示工作台。 */
  onRestore?: () => void
}

/**
 * 统一工作台容器：只有选项卡条 + 内容区。
 *
 * 不再有分组标题行——顶部的【会话】【工作台】切换器已经表明当前在哪个区域。
 *
 * 选项卡可被鼠标拖出：按住拖动超过阈值即脱离选项卡条，
 * 变成一个页面内可拖动的浮层，原选项卡同时消失（浮层关闭即销毁）。
 */
export function WorkspaceContainer({ t, store, renderTab, padded = true, onEmpty, onRestore }: WorkspaceContainerProps) {
  const state: WorkspaceState = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  /** 已拖出为浮层的选项卡。 */
  const [detached, setDetached] = useState<readonly WorkspaceTab[]>([])
  /** 每个拖出的选项卡原先在选项卡条里的下标，缩回时按原位置放回。 */
  const detachedIndex = useRef(new Map<string, number>())
  const [draggingId, setDraggingId] = useState<string | null>(null)

  /*
   * 选项卡被关到空时自动退回对话区。
   * 否则主区域会停在工作台、只显示一句空态，看起来像「卡在空白页」。
   *
   * 但「全部选项卡都被拖成浮层」不算空：此时工作台仍是浮层内容的家，
   * 触发回会话会让「缩回工作台」无处可回，因此排除这种情况。
   */
  useEffect(() => {
    if (state.tabs.length === 0 && detached.length === 0) onEmpty?.()
  }, [state.tabs.length, detached.length, onEmpty])

  const startDrag = useCallback((tab: WorkspaceTab, event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    const startX = event.clientX
    const startY = event.clientY
    let moved = false
    const onMove = (moveEvent: PointerEvent): void => {
      if (moved) return
      if (Math.abs(moveEvent.clientX - startX) < DETACH_THRESHOLD && Math.abs(moveEvent.clientY - startY) < DETACH_THRESHOLD) return
      moved = true
      setDraggingId(tab.id)
      // 拖出：内容搬到浮层，原选项卡移除；记下原下标，缩回时按原位置放回。
      const index = store.getSnapshot().tabs.findIndex(item => item.id === tab.id)
      detachedIndex.current.set(tab.id, index < 0 ? Number.MAX_SAFE_INTEGER : index)
      setDetached(list => (list.some(item => item.id === tab.id) ? list : [...list, tab]))
      store.close(tab.id)
    }
    const onUp = (): void => {
      window.removeEventListener('pointermove', onMove, true)
      window.removeEventListener('pointerup', onUp, true)
      window.removeEventListener('pointercancel', onUp, true)
      setDraggingId(null)
    }
    window.addEventListener('pointermove', onMove, true)
    window.addEventListener('pointerup', onUp, true)
    window.addEventListener('pointercancel', onUp, true)
  }, [store])

  const current = state.activeId === null ? undefined : state.tabs.find(item => item.id === state.activeId)

  return <div className="dcu-ws" data-dcu-workspace="">
    <style>{STYLE}</style>
    {state.tabs.length > 0 && <div className="dcu-ws-tabs" role="tablist" aria-label={t('workspace.tabsLabel')}>
      {state.tabs.map(tab => {
        const selected = tab.id === state.activeId
        return <div key={tab.id} className="dcu-ws-tab" role="tab" aria-selected={selected} tabIndex={selected ? 0 : -1}
          data-tab={tab.id}
          data-detaching={draggingId === tab.id}
          title={t('workspace.dragOutHint')}
          onPointerDown={event => { startDrag(tab, event) }}
          onClick={() => { store.activate(tab.id) }}
          onKeyDown={event => {
            if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); store.activate(tab.id) }
          }}
        >
          <span className="dcu-ws-tab-label">{t(tab.labelKey as keyof typeof import('./locales.ts').zh)}</span>
          <button type="button" className="dcu-ws-tab-close" aria-label={t('workspace.closeTab')}
            onClick={event => { event.stopPropagation(); store.close(tab.id) }}>
            <svg viewBox="0 0 12 12" width="10" height="10" aria-hidden="true"><path d="M3 3l6 6M9 3l-6 6" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></svg>
          </button>
        </div>
      })}
    </div>}
    <div className="dcu-ws-body" data-pad={padded}>
      {current === undefined && state.tabs.length === 0
        ? <div className="dcu-ws-empty"><span>{t('workspace.noTabs')}</span></div>
        : null}
      {/*
        所有已打开的选项卡**都保持挂载**，只切换可见性。
        之前只渲染当前活动的那一个，切走就卸载 —— 于是切回来时
        组件重建、useEffect 重跑，学生成绩要重新探测角色+拉字典（近 9 秒），
        课表要重新拉数据，感觉像「没关掉却还在重新加载」。
        改成全部保留后，切回已加载过的页面是瞬时的，滚动位置、
        已填的筛选条件也都还在。
      */}
      {state.tabs.map(tab => (
        <div
          key={tab.id}
          className="dcu-ws-pane"
          data-dcu-ws-pane={tab.id}
          data-active={tab.id === state.activeId}
          hidden={tab.id !== state.activeId}
        >
          {renderTab(tab)}
        </div>
      ))}
    </div>
    {detached.map(tab => <FloatingTabWindow
      key={tab.id}
      t={t}
      title={t(tab.labelKey as keyof typeof import('./locales.ts').zh)}
      onClose={() => { setDetached(list => list.filter(item => item.id !== tab.id)) }}
      /* 缩回工作台：把选项卡按原位置插回并激活，浮层同时销毁。 */
      onMinimize={() => {
        setDetached(list => list.filter(item => item.id !== tab.id))
        const index = detachedIndex.current.get(tab.id) ?? Number.MAX_SAFE_INTEGER
        detachedIndex.current.delete(tab.id)
        store.restore(tab, index)
        // 若之前因拖空而退回了对话区，这里顺带切回工作台。
        onRestore?.()
      }}
    >
      {renderTab(tab)}
    </FloatingTabWindow>)}
  </div>
}
