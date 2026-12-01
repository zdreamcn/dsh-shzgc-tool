/**
 * 「哪些会话是专家会话」的记录。
 *
 * ## 为什么需要它
 *
 * 宿主的 hero 槽位只传 `size` / `className`，**不告诉我们会话用的哪个预设**。
 * 而我们要在专家会话的首页换成「专家用法 + 快速话术」、并且不显示学校
 * logo 和导航站 —— 就得自己记。
 *
 * ## 记什么
 *
 * 点「人培修订」菜单时用 `openWorkspace(workspaceId, beforeOpen, { agentPreset })`
 * 建会话，`beforeOpen` 回调能拿到 sessionId，把它写进 localStorage。
 * 之后 hero 渲染时比对「当前会话 id 是否在记录里」。
 *
 * ## 为什么要 localStorage
 *
 * 重启 DSH 后会话还在，但模块级 Set 早清了。持久化之后，旧会话的首页
 * 也能正确显示专家内容。
 *
 * ## 上限
 *
 * 留最近 200 个。超了丢最旧的 —— 老师日常不会有 200 个专家会话。
 */

const STORAGE_KEY = 'dcu-expert-sessions'
const LIMIT = 200

/** 内存副本；localStorage 不可用时退化成纯内存（当次有效）。 */
let ids: string[] = load()

function load(): string[] {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY)
    if (raw === null || raw === undefined) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter((item): item is string => typeof item === 'string')
  } catch {
    return []
  }
}

function persist(): void {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(ids))
  } catch {
    /* 隐私模式 / 配额满：内存里记着也够当次用 */
  }
}

/** 把一个会话标记成专家会话。 */
export function markExpertSession(sessionId: string): void {
  if (sessionId === '' || ids.includes(sessionId)) return
  ids = [...ids, sessionId].slice(-LIMIT)
  persist()
}

/** 这个会话是不是专家会话。 */
export function isExpertSession(sessionId: string | undefined): boolean {
  if (sessionId === undefined || sessionId === '') return false
  return ids.includes(sessionId)
}


/* ---------------- 当前会话的专家状态（给 React 订阅） ---------------- */

/**
 * 当前选中的会话是不是专家会话。
 *
 * 由 index.ts 订阅 ctx.sessions.list 维护；组件用
 * useCurrentSessionIsExpert() 读。放在模块级是因为 hero 槽位组件
 * 拿不到 ctx，只能用这个共享 store。
 */
let currentIsExpert = false
const listeners = new Set<() => void>()

/** 更新状态；值没变就不通知，避免无谓重渲染。 */
export function setCurrentSessionIsExpert(value: boolean): void {
  if (currentIsExpert === value) return
  currentIsExpert = value
  for (const listener of listeners) listener()
}

/** 订阅入口，配合 useSyncExternalStore 使用（组件里不要直接调）。 */
export function subscribeCurrentSessionIsExpert(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** 读取当前值（组件里不要直接调，用 hook）。 */
export function getCurrentSessionIsExpert(): boolean {
  return currentIsExpert
}

/**
 * 取消一个会话的专家标记。
 *
 * ## 为什么需要
 *
 * DSH 的**空白会话会被复用**：点「人培修订」建了空白会话 A 并标记，
 * 再点「新建任务」时用的还是 A —— 标记没清，首页就显示成了专家界面
 *（用户实测反馈）。
 *
 * 所以「新建任务」前必须清掉当前空白会话的标记。
 */
export function unmarkExpertSession(sessionId: string | undefined): void {
  if (sessionId === undefined || sessionId === '') return
  if (!ids.includes(sessionId)) return
  ids = ids.filter(item => item !== sessionId)
  persist()
}
