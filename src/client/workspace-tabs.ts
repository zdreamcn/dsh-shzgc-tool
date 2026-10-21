/**
 * 工作台状态：所有菜单分组的子项共用同一个选项卡列表。
 *
 * 设计要点：
 * - 选项卡按「点击先后」排列，先点先放，不重排；
 * - 同一子项重复点击只激活已有选项卡，不重复添加；
 * - 关闭当前选项卡后自动切到相邻项，全部关闭则回到空态；
 * - 状态持久化到 localStorage，刷新或重载插件后恢复。
 *
 * 用模块级 store + useSyncExternalStore：切换选项卡不会重渲染整棵侧栏。
 */

/** 一个已打开的选项卡。 */
export type WorkspaceTab = {
  /** 子项稳定键，例如 'timetable'、'connectors'。 */
  id: string
  /** 子项文案键，渲染时再取词典，避免语言切换后显示旧文案。 */
  labelKey: string
  /** 内容类型：'builtin' 小石工自己渲染；'settings' 宿主设置分区；'panel' 其他插件注册的主区域面板。 */
  kind: 'builtin' | 'settings' | 'panel'
  /** kind 为 settings 时对应的宿主设置分区 id。 */
  sectionId?: string
  /** kind 为 panel 时对应的宿主主区域面板 id（如自动化任务）。 */
  panelId?: string
}

/** 工作台状态：单一选项卡列表。 */
export type WorkspaceState = {
  tabs: readonly WorkspaceTab[]
  /** 当前激活的选项卡 id；无选项卡时为 null。 */
  activeId: string | null
}

// v3：清掉 v2 遗留的、指向已下线入口的选项卡（标签会显示成键名）。
export const WORKSPACE_STORAGE_KEY = 'dsh-codex-ui.workspace-tabs.v3'

const EMPTY: WorkspaceState = { tabs: [], activeId: null }

export function emptyWorkspaceState(): WorkspaceState {
  return EMPTY
}

/**
 * 打开或激活一个选项卡。
 * @returns 新状态；若该选项卡已激活且内容未变则原样返回，避免无意义的重渲染。
 */
export function openTab(state: WorkspaceState, tab: WorkspaceTab): WorkspaceState {
  const existing = state.tabs.find(item => item.id === tab.id)
  if (existing !== undefined) {
    // 已存在：更新文案等字段（语言切换后 labelKey 可能变），并激活。
    const unchanged = existing.labelKey === tab.labelKey
      && existing.kind === tab.kind
      && existing.sectionId === tab.sectionId
      && existing.panelId === tab.panelId
    if (unchanged && state.activeId === tab.id) return state
    return { tabs: unchanged ? state.tabs : state.tabs.map(item => (item.id === tab.id ? tab : item)), activeId: tab.id }
  }
  return { tabs: [...state.tabs, tab], activeId: tab.id }
}

/**
 * 把选项卡放回指定下标位置并激活。
 *
 * 用于「浮层缩回工作台」：让选项卡回到它拖出去时的位置，
 * 而不是像 openTab 那样一律追加到末尾。
 */
export function restoreTab(state: WorkspaceState, tab: WorkspaceTab, index: number): WorkspaceState {
  const rest = state.tabs.filter(item => item.id !== tab.id)
  const at = Math.max(0, Math.min(Math.trunc(index), rest.length))
  return { tabs: [...rest.slice(0, at), tab, ...rest.slice(at)], activeId: tab.id }
}

/** 切换到已存在的选项卡；不存在则忽略。 */
export function activateTab(state: WorkspaceState, id: string): WorkspaceState {
  if (state.activeId === id || !state.tabs.some(item => item.id === id)) return state
  return { ...state, activeId: id }
}

/**
 * 关闭一个选项卡。
 * 关闭的是当前项时，优先切到右侧邻居，其次左侧；全关后 activeId 为 null。
 */
export function closeTab(state: WorkspaceState, id: string): WorkspaceState {
  const index = state.tabs.findIndex(item => item.id === id)
  if (index === -1) return state
  const tabs = state.tabs.filter(item => item.id !== id)
  if (state.activeId !== id) return { tabs, activeId: state.activeId }
  const next = tabs[index] ?? tabs[index - 1]
  return { tabs, activeId: next?.id ?? null }
}

/** 关闭全部选项卡。 */
export function closeAllTabs(state: WorkspaceState): WorkspaceState {
  return state.tabs.length === 0 && state.activeId === null ? state : EMPTY
}

/** 当前激活的选项卡；无则为 undefined。 */
export function activeTab(state: WorkspaceState): WorkspaceTab | undefined {
  if (state.activeId === null) return undefined
  return state.tabs.find(item => item.id === state.activeId)
}

/**
 * 校验并规范化一条持久化的选项卡。
 *
 * `known` 提供当前仍受支持的文案键集合：旧版本写进去、后来被删掉的键
 * （例如某个已下线的入口）必须丢弃，否则标签会直接显示成键名本身。
 */
function normalizeTab(value: unknown, known?: ReadonlySet<string>): WorkspaceTab | undefined {
  if (value === null || typeof value !== 'object') return undefined
  const tab = value as Partial<WorkspaceTab>
  if (typeof tab.id !== 'string' || tab.id === '') return undefined
  if (typeof tab.labelKey !== 'string' || tab.labelKey === '') return undefined
  if (known !== undefined && !known.has(tab.labelKey)) return undefined
  if (tab.kind !== 'builtin' && tab.kind !== 'settings' && tab.kind !== 'panel') return undefined
  if (tab.kind === 'settings' && (typeof tab.sectionId !== 'string' || tab.sectionId === '')) return undefined
  if (tab.kind === 'panel' && (typeof tab.panelId !== 'string' || tab.panelId === '')) return undefined
  return {
    id: tab.id,
    labelKey: tab.labelKey,
    kind: tab.kind,
    ...(tab.kind === 'settings' ? { sectionId: tab.sectionId } : {}),
    ...(tab.kind === 'panel' ? { panelId: tab.panelId } : {}),
  }
}

/**
 * 从持久化内容恢复；任何损坏都退回空状态，不抛错。
 *
 * @param known 当前仍受支持的文案键集合。传入后，旧版本残留、后来被删掉的
 *   入口会被自动丢弃，避免标签显示成 `sidebar.xxx` 这种键名本身。
 */
export function parseWorkspaceState(raw: string | null, known?: ReadonlySet<string>): WorkspaceState {
  if (raw === null || raw.trim() === '') return EMPTY
  try {
    const parsed = JSON.parse(raw) as { tabs?: unknown; activeId?: unknown }
    if (!Array.isArray(parsed.tabs)) return EMPTY
    const tabs: WorkspaceTab[] = []
    const seen = new Set<string>()
    for (const item of parsed.tabs) {
      const tab = normalizeTab(item, known)
      // 结构校验与去重：坏数据一律丢弃，避免渲染出空白选项卡。
      if (tab === undefined || seen.has(tab.id)) continue
      seen.add(tab.id)
      tabs.push(tab)
    }
    const activeId = typeof parsed.activeId === 'string' && seen.has(parsed.activeId) ? parsed.activeId : (tabs[0]?.id ?? null)
    return { tabs, activeId }
  } catch {
    return EMPTY
  }
}

/** 序列化，只保留可恢复的字段。 */
export function serializeWorkspaceState(state: WorkspaceState): string {
  return JSON.stringify({ tabs: state.tabs, activeId: state.activeId })
}
