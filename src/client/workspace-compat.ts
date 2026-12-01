import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'

/**
 * 新会话的初始选项。
 *
 * 对应 DSH 的 `StartSessionOptions`：
 *
 *     interface DraftInitializationOptions {
 *       readonly prompt?: string
 *       readonly clearPreviousDraft?: boolean
 *     }
 *     interface StartSessionOptions extends DraftInitializationOptions {
 *       readonly agentPreset?: string
 *     }
 *
 * 这里只声明**实际用到的**三个字段。旧版宿主不认这些参数时会忽略，
 * 不会报错 —— 所以调用方不需要按版本分支。
 */
export type WorkspaceStartOptions = {
  /** 会话运行的 Agent 预设 id；不传给宿主默认。 */
  agentPreset?: string
  /** 预填进输入框的开场白。 */
  prompt?: string
  /** 清掉会话里已存在的草稿；只在给了 prompt 时才有意义。 */
  clearPreviousDraft?: boolean
}

export type WorkspaceStartService = {
  startSession: (workspaceId?: WorkspaceId, options?: WorkspaceStartOptions) => void
}

export type WorkspaceConnectService = {
  connectWorkspace: (workspaceId: WorkspaceId) => Promise<SessionId>
}

export type WorkspaceRefreshService = {
  refresh: () => Promise<void>
}

export function hasStartSession(value: unknown): value is WorkspaceStartService {
  return value !== null && typeof value === 'object' && 'startSession' in value && typeof value.startSession === 'function'
}

export function hasConnectWorkspace(value: unknown): value is WorkspaceConnectService {
  return value !== null && typeof value === 'object' && 'connectWorkspace' in value && typeof value.connectWorkspace === 'function'
}

export type WorkspaceOpenService = {
  /**
   * 打开/新建工作区会话。
   *
   * 第三个参数是 DSH 的 `Pick<StartSessionOptions, 'agentPreset'>` ——
   * 用它指定这次会话跑哪个 Agent 预设。
   */
  openWorkspace: (
    workspaceId: WorkspaceId,
    beforeOpen?: (sessionId: SessionId) => void,
    options?: { agentPreset?: string },
  ) => unknown
}

export function hasOpenWorkspace(value: unknown): value is WorkspaceOpenService {
  return value !== null && typeof value === 'object' && 'openWorkspace' in value && typeof value.openWorkspace === 'function'
}

export function hasWorkspaceRefresh(value: unknown): value is WorkspaceRefreshService {
  return value !== null && typeof value === 'object' && 'refresh' in value && typeof value.refresh === 'function'
}

/** 与 DSH 官方最近工作区策略一致；时间相同时保留 Host 工作区顺序。 */
export function recentWorkspaceId(
  workspaces: readonly { workspaceId: WorkspaceId; sessionIds: readonly SessionId[]; createdAt: string }[],
  sessions: Readonly<Record<string, { updatedAt: number }>>,
): WorkspaceId | undefined {
  let selected: WorkspaceId | undefined
  let selectedTime = Number.NEGATIVE_INFINITY
  for (const workspace of workspaces) {
    let latest = Number.NEGATIVE_INFINITY
    for (const sessionId of workspace.sessionIds) {
      const session = sessions[sessionId]
      if (session !== undefined) latest = Math.max(latest, session.updatedAt)
    }
    if (latest === Number.NEGATIVE_INFINITY) latest = Date.parse(workspace.createdAt)
    if (selected === undefined || latest > selectedTime) {
      selected = workspace.workspaceId
      selectedTime = latest
    }
  }
  return selected
}

/** 旧版提供聚合字段；alpha.5 起由工作区和会话两个 Store 分别报告基线阶段。 */
export function workspaceBaselinesReady(workspaces: object, sessions: object): boolean {
  if ('baselinesReady' in workspaces) return workspaces.baselinesReady === true
  return 'phase' in workspaces && workspaces.phase === 'ready' && 'phase' in sessions && sessions.phase === 'ready'
}
