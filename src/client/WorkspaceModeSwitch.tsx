import { createElement, useSyncExternalStore } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { NS } from './locales.ts'
import { WORKSPACE_PANEL_ID } from './workspace-panels.ts'
import { workspaceStore } from './workspace-store.ts'
import type { WorkspaceState } from './workspace-tabs.ts'

const STYLE = `
.dcu-mode{display:inline-flex;align-items:center;gap:2px;height:28px;padding:2px;box-sizing:border-box;border-radius:8px;background:color-mix(in srgb,var(--dsw-alias-label-primary,#23292b) 6%,transparent);color:var(--dsw-alias-label-secondary,#5b6263);-webkit-app-region:no-drag;flex:none}
.dcu-mode-btn{appearance:none;display:inline-flex;align-items:center;gap:5px;height:24px;padding:0 10px;border:0;border-radius:6px;background:transparent;color:inherit;font:inherit;font-size:12.5px;line-height:18px;cursor:pointer;white-space:nowrap;transition:background 140ms ease-out,color 140ms ease-out}
.dcu-mode-btn:hover{opacity:1}
/* 选中态改为品牌绿浅底 + 深绿字；原「白底 + 灰字」与未选中区分度不足。
.dcu-mode-btn[aria-selected=true]{background:#eef9f0;color:#0e6d28;font-weight:600;box-shadow:inset 0 0 0 1px rgba(21,169,60,.22)}
body[data-ds-dark-theme] .dcu-mode-btn[aria-selected=true]{background:#1c2a21;color:#7cd394;box-shadow:inset 0 0 0 1px rgba(63,187,94,.3)}
.dcu-mode-btn:focus-visible{outline:2px solid #0e6d28;outline-offset:1px}
.dcu-mode-btn:disabled{opacity:.32;cursor:default}
.dcu-mode-count{font-size:11px;opacity:.7;font-variant-numeric:tabular-nums}
`

/**
 * 宿主 layout 的最小契约。
 *
 * 宿主把面板 id 标成内部 branded 类型 `MainPanelId`，第三方构造函数会被类型拒绝；
 * 这里用结构类型接住它，与仓库既有的 selectGlobalPanel 做法保持一致。
 */
export type LayoutHandle = {
  panelInfo: {
    getSnapshot: () => { activePanelId: string | null }
    subscribe: (listener: () => void) => () => void
  }
  selectPanel: (id: never) => void
}

/** 切换主区域面板；传 null 表示回到对话。 */
export function selectLayoutPanel(layout: LayoutHandle, id: string | null): void {
  ;(layout.selectPanel as (value: string | null) => void)(id)
}

/** 读取当前主区域面板 id；宿主结构异常时安全返回 null。 */
export function readActivePanelId(layout: LayoutHandle | undefined): string | null {
  try {
    return layout?.panelInfo.getSnapshot().activePanelId ?? null
  } catch {
    return null
  }
}

/**
 * 【会话】【工作台】切换器。
 *
 * 由 workspace-mode-slot 注册到宿主的 `conversation.header.leading` 插槽，
 * 成为会话顶栏 grid 的第一格，属于布局的一部分（用浮层会盖住标题）。
 *
 * 文案固定为「会话」「工作台」：所有菜单分组的子项都进同一个工作台。
 */
export function WorkspaceModeSwitch({ t, layout }: {
  t: TranslateNS<typeof NS>
  layout: LayoutHandle
}) {
  const workspace: WorkspaceState = useSyncExternalStore(workspaceStore.subscribe, workspaceStore.getSnapshot, workspaceStore.getSnapshot)
  const activePanelId = useSyncExternalStore(
    listener => layout.panelInfo.subscribe(listener),
    () => readActivePanelId(layout),
    () => null,
  )
  const active = activePanelId === WORKSPACE_PANEL_ID
  const hasTabs = workspace.tabs.length > 0

  return <div
    className="dcu-mode"
    role="tablist"
    aria-label={t('workspace.modeLabel')}
    data-dcu-mode-switch=""
  >
    <style>{STYLE}</style>
    <button type="button" role="tab" className="dcu-mode-btn" aria-selected={!active} data-mode="conversation"
      onClick={() => { selectLayoutPanel(layout, null) }}>{t('workspace.modeConversation')}</button>
    <button type="button" role="tab" className="dcu-mode-btn" aria-selected={active} data-mode="workspace"
      disabled={!hasTabs}
      onClick={() => { selectLayoutPanel(layout, WORKSPACE_PANEL_ID) }}>
      {t('workspace.modeWorkspace')}
      {hasTabs && <span className="dcu-mode-count">{workspace.tabs.length}</span>}
    </button>
  </div>
}

/** 供 .ts 入口使用的工厂：避免在 .ts 文件里写 JSX。 */
export function createWorkspaceModeSwitch(t: TranslateNS<typeof NS>, layout: LayoutHandle) {
  return createElement(WorkspaceModeSwitch, { t, layout })
}
