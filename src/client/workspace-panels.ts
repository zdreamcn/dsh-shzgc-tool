import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-slots'
/** 插槽委托要求的文案绑定签名。 */
export type SlotLocaleBinder = (ns: string) => (key: string, params?: Record<string, unknown>) => string

/**
 * 为工作台里的设置分区准备文案绑定。
 *
 * 宿主的 locale.bind 返回命名空间专用类型，而插槽委托要求
 * `(ns: string) => translate`：两者结构一致、类型不同，
 * 集中在这里转换一次，避免调用方散落断言。
 */
export function slotLocaleBinder(bind: (ns: string) => unknown): SlotLocaleBinder {
  return bind as SlotLocaleBinder
}

/**
 * 把「工作台」注册成主区域面板。
 *
 * 宿主的主区域（MainPanel）实际渲染 `main` 插槽，并以 layout 的
 * `activePanelId` 作为 entryKey：
 *   renderSlot("main", {}, { entryKey: activePanelId ?? "conversation" })
 * 只要以 key 注册 main 条目（keyed 插槽按 options.key 匹配），
 * 再调用 layout.selectPanel(key)，对话区就会被工作台替换。
 *
 * 所有菜单分组共用这一个工作台，不再按分组拆多个面板。
 */

/** 工作台主区域面板 id。 */
export const WORKSPACE_PANEL_ID = 'dcu-workspace'

/** 该 id 是否属于工作台面板。 */
export function isWorkspacePanelId(id: string | null | undefined): boolean {
  return id === WORKSPACE_PANEL_ID
}

type MainSlotHost = {
  slots: {
    spec?: (name: string) => unknown
    inject: (name: 'main', factory: () => () => void) => () => void
    register: (options: { name: 'main'; key: string; order?: number; locale?: string }, component: unknown) => () => void
  }
}

/**
 * 注册工作台面板。
 * @returns 清理函数；宿主未声明 main 插槽时返回空函数（不影响插件其它功能）。
 */
export function registerWorkspacePanels(ctx: Context, render: (props?: unknown) => unknown): () => void {
  const host = ctx as unknown as MainSlotHost
  const declared = typeof host.slots.spec === 'function' ? host.slots.spec('main') !== undefined : true
  if (!declared) return () => {}
  const offs: (() => void)[] = []
  try {
    // inject 的返回值在宿主不同版本上可能不是函数，只在确实是函数时登记清理器，
    // 否则卸载时会抛 "off is not a function"。
    const result: unknown = host.slots.inject('main', () => host.slots.register(
      // keyed 插槽：宿主按 options.key 匹配 entryKey，必须用 key 而非 id。
      { name: 'main', key: WORKSPACE_PANEL_ID },
      // 宿主会把 renderSlot 等能力作为 props 注入进来，原样交给调用方使用。
      (props?: unknown) => render(props),
    ))
    if (typeof result === 'function') offs.push(result as () => void)
  } catch (error) {
    console.warn('[michengai-codex-ui] workspace panel register failed:', error)
  }
  return () => {
    for (const off of offs.reverse()) {
      try { off() } catch { /* 清理失败不阻断其它清理 */ }
    }
  }
}
