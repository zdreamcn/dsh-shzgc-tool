import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-slots'

/**
 * 把【会话】/【分组名】切换器注册进宿主会话顶栏。
 *
 * 宿主的会话顶栏是一个 CSS Grid：
 *   <header>
 *     <div class="headerLeading" data-conversation-header-leading>{renderSlot('conversation.header.leading')}</div>
 *     <div class="titleRow">{renderSlot('conversation.session.header')}</div>
 *   </header>
 * 其中第一格（`grid-area:1/1`）+ `padding-inline-start` 预留给标题前的控件。
 *
 * 走这个插槽而不是绝对定位，切换器就是布局的一部分，
 * 不会盖住会话标题、智能体团队等既有信息（用浮层时曾出现穿模）。
 */
export const WORKSPACE_MODE_SLOT = 'conversation.header.leading'

type ModeSlotHost = {
  slots: {
    spec?: (name: string) => unknown
    inject: (name: string, factory: () => (() => void) | undefined) => unknown
    register: (options: { name: string; id?: string; order?: number; locale?: string }, component: unknown) => () => void
  }
}

/**
 * 注册切换器。
 * @returns 清理函数；宿主未声明该插槽时返回空函数（不影响插件其它功能）。
 */
export function registerWorkspaceModeSwitch(ctx: Context, render: () => unknown): () => void {
  const host = ctx as unknown as ModeSlotHost
  try {
    const declared = typeof host.slots.spec === 'function' ? host.slots.spec(WORKSPACE_MODE_SLOT) !== undefined : true
    if (!declared) return () => {}
    const result: unknown = host.slots.inject(WORKSPACE_MODE_SLOT, () => host.slots.register(
      { name: WORKSPACE_MODE_SLOT, id: 'dcu-workspace-mode', order: 10 },
      () => render(),
    ))
    return typeof result === 'function' ? result as () => void : () => {}
  } catch (error) {
    // 顶栏插槽不可用时不应拖垮整个插件，但要留痕便于排查。
    console.warn('[michengai-codex-ui] workspace mode switch register failed:', error)
    return () => {}
  }
}
