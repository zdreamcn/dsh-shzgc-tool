import {
  WORKSPACE_STORAGE_KEY, activateTab, closeAllTabs, closeTab, emptyWorkspaceState, openTab,
  parseWorkspaceState, restoreTab, serializeWorkspaceState,
  type WorkspaceState, type WorkspaceTab,
} from './workspace-tabs.ts'
import { browserStorage } from './tree-expansion.ts'
import { zh } from './locales.ts'

/**
 * 工作台的运行时 store。
 *
 * 放在模块级而不是 React state：切换器、侧栏子菜单、主区域面板三处都要读它，
 * 且切换很频繁，必须避免把整棵侧栏拖进重渲染。
 */
export type WorkspaceStore = {
  getSnapshot: () => WorkspaceState
  subscribe: (listener: () => void) => () => void
  open: (tab: WorkspaceTab) => void
  /** 把选项卡放回指定下标并激活（浮层缩回工作台时用）。 */
  restore: (tab: WorkspaceTab, index: number) => void
  activate: (id: string) => void
  close: (id: string) => void
  closeAll: () => void
}

/** 从 localStorage 恢复；损坏数据退回空状态。 */
/**
 * 从 localStorage 恢复；损坏数据退回空状态。
 *
 * 传入当前受支持的文案键：旧版本写进去、后来被删掉的入口会被丢弃，
 * 否则标签会显示成 `sidebar.xxx` 这样的键名本身。
 */
function readInitial(): WorkspaceState {
  const storage = browserStorage()
  if (storage === undefined) return emptyWorkspaceState()
  try {
    return parseWorkspaceState(storage.getItem(WORKSPACE_STORAGE_KEY), new Set(Object.keys(zh)))
  } catch {
    return emptyWorkspaceState()
  }
}

export function createWorkspaceStore(): WorkspaceStore {
  let state = readInitial()
  const listeners = new Set<() => void>()
  const commit = (next: WorkspaceState): void => {
    if (next === state) return
    state = next
    const storage = browserStorage()
    if (storage !== undefined) {
      try { storage.setItem(WORKSPACE_STORAGE_KEY, serializeWorkspaceState(next)) } catch { /* 配额满时忽略 */ }
    }
    for (const listener of listeners) listener()
  }
  return {
    getSnapshot: () => state,
    subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener) } },
    open: tab => { commit(openTab(state, tab)) },
    restore: (tab, index) => { commit(restoreTab(state, tab, index)) },
    activate: id => { commit(activateTab(state, id)) },
    close: id => { commit(closeTab(state, id)) },
    closeAll: () => { commit(closeAllTabs(state)) },
  }
}

/** 全局单例：三处消费者共享同一份状态。 */
export const workspaceStore = createWorkspaceStore()
