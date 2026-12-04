import { deepLinkAction, openConversation, openConversationWithDraft, selectGlobalPanel } from './session-navigation.ts'
import { createNavigationHistory } from './navigation-history.ts'
import { createWorkspaceShortcutSource } from './workspace-shortcuts.ts'
import { registerWorkspaceDirectoryFlow, WORKSPACE_DIRECTORY_FLOW } from './workspace-directory-flow.ts'
import { registerAfterOfficialWave } from './official-slot-shadow.ts'
import {
  archiveHostSession,
  currentSessionId,
  forkHostSession,
  isBlankOnboardingSession,
  isSessionArchived,
  probeService,
  renameHostSession,
  UnknownSessionError,
} from './session-host.ts'
import { createGlobalPanelSource } from './global-panels.tsx'
import { initializeComposerWidth, observeHeroWidthHandles } from './composer-width.ts'
import { browserStorage } from './tree-expansion.ts'
import { hideAccountMenuItem } from './account-actions.ts'
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-api-workspace-controller/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-chat/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import { CodexSidebar } from './CodexSidebar.tsx'
import { AboutSection } from './AboutSection.tsx'
import type { AccountRemote } from './account-balance.ts'
import { registerWorkspacePanels, slotLocaleBinder } from './workspace-panels.ts'
import { createPanelResolver, createWorkspacePanel } from './WorkspacePanel.tsx'
import { createWorkspaceModeSwitch } from './WorkspaceModeSwitch.tsx'
import { registerWorkspaceModeSwitch } from './workspace-mode-slot.ts'
import { CodexWorkspaceBrowser } from './CodexWorkspaceBrowser.tsx'
import { ConnectorsSection } from './ConnectorsSection.tsx'
import { en, NS, zh, type CodexUiKey } from './locales.ts'
import { createCompanionTabSource } from './companion-slots.ts'
import { createFooterActionSource, type FooterAction, type FooterActionSource } from './footer-actions.ts'
import { mirrorSlot, withSlotAliases } from './slot-mirror.tsx'
import { openPathInHost, type HostOpenPathConnection } from './host-open-path.ts'
import { observeSettingsNavIcons } from './settings-nav-icons.ts'
import { registerPluginConfigSection } from './plugin-config.ts'
import { registerSettingsPage } from './settings-page-registration.ts'
import { JwAccountSection } from './JwAccountSection.tsx'
import { YibanAccountSection } from './YibanAccountSection.tsx'
import { observeSlimSidebar } from './sidebar-width.ts'
import { observeConversationHeader } from './conversation-header.ts'
import { observeOfficialTurnNavigators } from './official-turn-navigator.ts'
import { TurnNavigator } from './TurnNavigator.tsx'
import { registerInputHistory } from './InputHistoryDock.tsx'
import { prefillNewConversation, createDraftPresenceSource } from './new-conversation-draft.ts'
import { observeComposerToolMenus } from './composer-tool-menus.ts'
import { hasConnectWorkspace, hasOpenWorkspace, hasStartSession, recentWorkspaceId, workspaceBaselinesReady } from './workspace-compat.ts'
import { HostActionError, type HostAction, UserFacingError } from './user-error.ts'
import { CODEX_UI_API_ENDPOINTS } from '../business-api.ts'
import { finishSessionMove, requestSessionMove, sessionMoveErrorKey, SessionMoveRequestError } from './session-move.ts'
import { hasArchiveSessionDelete } from './archive-session-delete.ts'
import { HeroBrandMark } from './branding/HeroBrandMark.tsx'
import { isExpertSession, markExpertSession, setCurrentSessionIsExpert, unmarkExpertSession } from './expert-sessions.ts'
import { observeHeroCopy } from './branding/HeroCopyPaint.ts'
import { directoryPickerAdapter, type DirectoryPicker } from './timetable-export.ts'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface SlotMap {
    'sidebar.codex.panellist': SlotMap['sidebar.panellist']
    'sidebar.codex.workspaces': SlotMap['sidebar.workspaces']
    'sidebar.codex.schedule': SlotMap['sidebar.schedule']
    'sidebar.codex.settings': SlotMap['sidebar.settings']
    'sidebar.codex.footer.action': SlotMap['sidebar.footer.action']
    'sidebar.schedule': {
      kind: 'single'
      scope: 'root'
      owner: {
        wide: boolean
        expandSidebar: () => void
        openSession: (sessionId: SessionId) => boolean | void
        renameSession: (sessionId: SessionId, title: string) => Promise<void>
        archiveSession: (sessionId: SessionId) => Promise<void>
        deleteSession: (sessionId: SessionId) => Promise<void>
        forkSession: (sessionId: SessionId) => Promise<void>
        moveSession: (sessionId: SessionId, targetWorkspaceId: WorkspaceId) => Promise<void>
        openPath: (path: string) => Promise<void> | void
        skin?: 'codex' | 'native'
        view?: 'runs' | 'overview'
        showViewSwitch?: boolean
        useSessions: unknown
        useWorkspaces: unknown
      }
    }
    'sidebar.channels': {
      kind: 'single'
      scope: 'root'
      owner: {
        wide: boolean
        expandSidebar: () => void
        openSession: (sessionId: SessionId) => boolean | void
        renameSession: (sessionId: SessionId, title: string) => Promise<void>
        archiveSession: (sessionId: SessionId) => Promise<void>
        deleteSession: (sessionId: SessionId) => Promise<void>
        forkSession: (sessionId: SessionId) => Promise<void>
        moveSession: (sessionId: SessionId, targetWorkspaceId: WorkspaceId) => Promise<void>
        openPath: (path: string) => Promise<void> | void
        skin?: 'codex' | 'native'
        useSessions: unknown
        useWorkspaces: unknown
      }
    }
  }
}

export const inject = ['slots', 'sessions', 'workspaces', 'layout', 'locale', 'connection', 'inputTriggers', 'conversation', 'remote.account']

type ArchiveRegistry = {
  deleteSession: (sessionId: SessionId) => Promise<
    { ok: true; value?: unknown }
    | { ok: false; error?: { message: string; code?: string; details?: unknown; isDSHRemoteError?: true } }
  >
}

function hasDeleteSession(value: unknown): value is ArchiveRegistry {
  return hasArchiveSessionDelete(value)
}

async function runHostAction<T>(action: HostAction, execute: () => Promise<T>): Promise<T> {
  try {
    return await execute()
  } catch (reason) {
    if (reason instanceof UserFacingError || reason instanceof HostActionError) throw reason
    throw new HostActionError(action, reason)
  }
}

/**
 * 新建任务前清掉当前空白会话的专家标记。
 *
 * ## 为什么
 *
 * DSH 会**复用空白会话**：用户点过「人培修订」建的空白会话，再点「新建任务」
 * 用的还是它 —— 不清标记的话，首页会一直显示成专家界面（用户实测的 bug）。
 *
 * ## 为什么只清空白会话
 *
 * 已经有内容的专家会话要保持标记：用户新建了任务之后切回那个老会话，
 * 首页还应该是专家内容。
 *
 * ## 为什么放在注入层而不是 startWorkspaceSession
 *
 * `startWorkspaceSession` 只负责导航，单元测试用最小的假 ctx 调它
 * （没有 `sessions` 服务）。在这里做副作用，不会误伤那些测试。
 */
function clearExpertMarkerOnNewTask(ctx: ClientContext): void {
  try {
    const listState = ctx.sessions.list.getSnapshot()
    if (isBlankOnboardingSession(listState)) {
      unmarkExpertSession(currentSessionId(listState))
    }
  } catch {
    /* 会话服务未就绪：跳过，不影响新建任务 */
  }
}

/** Archive Manager replaces the official ui-workspace row with this optional service. */
export function startWorkspaceSession(ctx: ClientContext, workspaceId?: WorkspaceId): void {
  const uiWorkspace = probeService(ctx, 'uiWorkspace')
  if (hasStartSession(uiWorkspace)) {
    uiWorkspace.startSession(workspaceId)
    return
  }
  if (hasStartSession(ctx.workspaces)) {
    ctx.workspaces.startSession(workspaceId)
    return
  }
  console.warn('DSH 工作空间服务尚未就绪，无法新建会话。')
}

/**
 * 人培修订专家的 Agent 预设 id。
 *
 * 由 bundle `@local/dsh-training-program-preset` 声明；
 * 预设里挂了 persona（专家人设）+ 知识库技能 + 工具箱。
 */
const TRAINING_PROGRAM_PRESET = 'training-program'

/**
 * 打开一个**带专家预设**的新会话。
 *
 * ## 为什么用 startSession 而不是 openWorkspace
 *
 * `startSession(workspaceId?, { agentPreset, prompt })` 一步完成三件事：
 *   ① 新建会话（缺省继承当前/最近的工作区，不用自己算）
 *   ② 会话跑指定的 Agent 预设（这是「默认调用这个专家」的落点）
 *   ③ 把开场白预填进输入框（`prompt` + `clearPreviousDraft`）
 *
 * `openWorkspace` 也能带 `agentPreset`，但要自己处理「打开后写草稿」
 * 的回调时序，多一层出错机会。
 *
 * ## 拿不到服务时
 *
 * 只 console.warn —— 界面已经点了按钮，此时抛错用户也看不懂。
 * 用户看到的是「没反应」，至少控制台有线索。
 */
function startExpertSession(ctx: ClientContext, presetId: string, prompt?: string): void {
  /*
   * 目标工作区的取法照抄 startPromptSessionWith：
   * 当前会话挂在哪个工作区 → 否则最近活跃 → 都没有就只能盲建。
   */
  const workspaces = ctx.workspaces.list.getSnapshot()
  const sessionSnapshot = ctx.sessions.list.getSnapshot()
  const selectedSessionId = currentSessionId(sessionSnapshot)
  const selectedWorkspaceId = selectedSessionId === undefined
    ? undefined
    : workspaces.items.find(workspace =>
      workspace.sessionIds.includes(selectedSessionId as SessionId))?.workspaceId
  const baselinesReady = workspaceBaselinesReady(workspaces, sessionSnapshot)
  const targetWorkspaceId = selectedWorkspaceId
    ?? (baselinesReady ? recentWorkspaceId(workspaces.items, sessionSnapshot.byId) : undefined)

  const uiWorkspace = probeService(ctx, 'uiWorkspace')

  /*
   * 优先 openWorkspace：它的 eforeOpen 回调能拿到 sessionId，
   * 才能把会话标成「专家会话」（首页换内容靠这个标记）。
   * startSession 不返回 id，只能盲建，标记不了。
   */
  if (targetWorkspaceId !== undefined && hasOpenWorkspace(uiWorkspace)) {
    void Promise.resolve(uiWorkspace.openWorkspace(
      targetWorkspaceId,
      sessionId => { markExpertSession(sessionId) },
      { agentPreset: presetId },
    )).catch((error: unknown) => {
      console.error('打开专家会话失败：', error)
    })
    return
  }

  /* 拿不到工作区就退回盲建：会话能开，但首页换不了内容 */
  const target = hasStartSession(uiWorkspace)
    ? uiWorkspace
    : (hasStartSession(ctx.workspaces) ? ctx.workspaces : undefined)
  if (target === undefined) {
    console.warn('DSH 工作空间服务尚未就绪，无法打开专家会话。')
    return
  }
  target.startSession(undefined, {
    agentPreset: presetId,
    ...(prompt === undefined || prompt === ''
      ? {}
      : { prompt, clearPreviousDraft: true }),
  })
}

/** 一段提示词带进新会话时的文案口径：连接器与教学设计各自的措辞不同，逻辑共用。 */
type PromptSessionKeys = {
  empty: CodexUiKey
  workspacesLoading: CodexUiKey
  workspaceRequired: CodexUiKey
  workspaceUnavailable: CodexUiKey
  conversationUnavailable: CodexUiKey
  sessionPending: CodexUiKey
}

const CONNECTOR_PROMPT_KEYS: PromptSessionKeys = {
  empty: 'connectors.promptRequired',
  workspacesLoading: 'connectors.workspacesLoading',
  workspaceRequired: 'connectors.workspaceRequired',
  workspaceUnavailable: 'connectors.workspaceUnavailable',
  conversationUnavailable: 'connectors.conversationUnavailable',
  sessionPending: 'connectors.sessionPending',
}

const LESSON_DESIGN_PROMPT_KEYS: PromptSessionKeys = {
  empty: 'lessonDesign.errorUnavailable',
  workspacesLoading: 'connectors.workspacesLoading',
  workspaceRequired: 'connectors.workspaceRequired',
  workspaceUnavailable: 'connectors.workspaceUnavailable',
  conversationUnavailable: 'connectors.conversationUnavailable',
  sessionPending: 'connectors.sessionPending',
}

/**
 * 把一段提示词带进新会话并写好草稿。
 *
 * 连接器示例 Prompt 与「教学设计」的生成动作共用这一条通道：
 * 都要求「打开一个仍持有 binding 的会话 → 在该 binding 的输入框写草稿」，
 * 否则草稿会写到上一个会话或直接丢失。两条路径分别抽出来只会各写一遍同样的坑。
 */
async function startPromptSessionWith(
  ctx: ClientContext,
  t: (key: CodexUiKey) => string,
  promptText: string,
  keys: PromptSessionKeys,
  /** 草稿写入后回调会话 id：教学设计用它把该会话登记成「必须走内置教案技能」。 */
  onSession?: (sessionId: string) => void,
): Promise<void> {
  const prompt = promptText.trim()
  if (prompt === '') throw new UserFacingError(t(keys.empty))
  const workspaces = ctx.workspaces.list.getSnapshot()
  const sessionSnapshot = ctx.sessions.list.getSnapshot()
  const selectedSessionId = currentSessionId(sessionSnapshot)
  const currentWorkspaceId = selectedSessionId === undefined
    ? undefined
    : workspaces.items.find(workspace => workspace.sessionIds.includes(selectedSessionId as SessionId))?.workspaceId
  const baselinesReady = workspaceBaselinesReady(workspaces, sessionSnapshot)
  const targetWorkspaceId = currentWorkspaceId ?? (baselinesReady ? recentWorkspaceId(workspaces.items, sessionSnapshot.byId) : undefined)
  if (targetWorkspaceId === undefined && !baselinesReady) throw new UserFacingError(t(keys.workspacesLoading))
  if (targetWorkspaceId === undefined) throw new UserFacingError(t(keys.workspaceRequired))
  const uiWorkspace = probeService(ctx, 'uiWorkspace')
  const conversation = ctx.get('conversation')
  if (conversation === undefined) throw new UserFacingError(t(keys.conversationUnavailable))
  try {
    if (hasOpenWorkspace(uiWorkspace)) {
      await Promise.resolve(uiWorkspace.openWorkspace(targetWorkspaceId, id => {
        const binding = ctx.sessions.binding(id)
        if (binding?.ctx === undefined) throw new UnknownSessionError()
        conversation.input.for(binding.ctx as ClientContext).setDraft(prompt)
        onSession?.(id)
      }))
      selectGlobalPanel(ctx.layout, null)
      return
    }
    const workspaceNavigation = hasConnectWorkspace(uiWorkspace) ? uiWorkspace : hasConnectWorkspace(ctx.workspaces) ? ctx.workspaces : undefined
    if (workspaceNavigation === undefined) throw new UserFacingError(t(keys.workspaceUnavailable))
    const sessionId = await workspaceNavigation.connectWorkspace(targetWorkspaceId)
    await openConversationWithDraft(ctx, ctx.layout, ctx.sessions, sessionId, binding => {
      if (binding.ctx === undefined) throw new UnknownSessionError()
      conversation.input.for(binding.ctx as ClientContext).setDraft(prompt)
      onSession?.(sessionId)
    })
  } catch (reason) {
    if (reason instanceof UnknownSessionError) throw new UserFacingError(t(keys.sessionPending))
    throw reason
  }
}

/**
 * 把会话登记成「教学设计发起」。
 *
 * 登记失败不能连带让生成失败：提示词已经写进输入框了，用户照样能继续；
 * 只是少了那层「必须加载技能」的硬拦，所以这里只记日志。
 */
async function markLessonDesignSessionOnHost(sessionId: string): Promise<void> {
  try {
    await fetch(CODEX_UI_API_ENDPOINTS.lessonDesignSession, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId }),
      cache: 'no-store',
    })
  } catch {
    // 网络层失败：守卫会退化成不拦，不影响已写入的草稿。
  }
}

/** 替换 DSH 的官方 sidebar 插槽，不修改 DSH 源码或会话数据。 */
export function apply(ctx: ClientContext): void {
  Object.assign(globalThis, { __dcuCurrentSessionId: currentSessionId })
  const widthStorage = browserStorage()
  if (widthStorage) initializeComposerWidth(widthStorage)
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'michengai-codex-ui: dictionaries')
  const t = ctx.locale.bind(NS)
  /**
   * 「教学设计」的生成动作：把表单内容带进新会话。
   * 与连接器示例 Prompt 共用同一条通道，只是错误文案按教学设计的口径取；
   * 草稿写入后把该会话登记成「教学设计发起」，Host 端守卫据此强制走内置教案技能。
   */
  const startLessonDesignPromptSession = (prompt: string): Promise<void> =>
    startPromptSessionWith(ctx, t, prompt, LESSON_DESIGN_PROMPT_KEYS, sessionId => {
      void markLessonDesignSessionOnHost(sessionId)
    })
  /**
   * 课表导出 PDF 的「另存为」目录选择。
   * 走宿主 uiWorkspace.pickDirectory（原生文件夹对话框）；宿主没提供时
   * 返回 undefined，界面据此提示「当前环境不支持」，而不是静默失败。
   */
  ctx.effect(() => observeHeroWidthHandles(t('home.resizeInput')), 'michengai-codex-ui: hero width handles')
  registerInputHistory(ctx)
  registerSettingsPage(ctx)
  registerPluginConfigSection(ctx)
  // 业务工作台：注册成主区域面板，由侧栏子菜单通过 layout.selectPanel 切换。
  // 设置分区借用 settings.section 插槽渲染；插件面板（如自动化任务）借用宿主注入的 renderSlot。
  ctx.effect(() => registerWorkspacePanels(ctx, props => createWorkspacePanel(
    ctx.locale.bind(NS),
    {
      slots: ctx.slots,
      bindLocale: slotLocaleBinder(ns => ctx.locale.bind(ns)),
      resolvePanel: createPanelResolver(ctx.slots),
      // 教学设计等自有页面的「生成」动作：带提示词进新会话。
      startPromptSession: startLessonDesignPromptSession,
      // 课表导出 PDF 的「另存为」：弹宿主原生目录选择框。
      pickDirectory: directoryPickerAdapter(probeService(ctx, 'uiWorkspace') as DirectoryPicker | undefined),
      // 复用既有的 layout 适配函数，不自行绕过官方类型。
      selectPanel: id => { selectGlobalPanel(ctx.layout, id) },
    },
    /* 人培修订选项卡的「开始对话」：开带专家预设的原生会话 */
    (prompt?: string) => { startExpertSession(ctx, TRAINING_PROGRAM_PRESET, prompt) },
  )), 'michengai-codex-ui: workspace panels')
  // 切换器注册到会话顶栏第一格；点击通过 layout.selectPanel 切换主区域。
  // layout 本身是 store，直接交给组件订阅当前面板 id，无需外部传参。
  ctx.effect(() => registerWorkspaceModeSwitch(ctx, () => createWorkspaceModeSwitch(ctx.locale.bind(NS), ctx.layout)), 'michengai-codex-ui: workspace mode switch')
  // Host 与客户端共用 Cordis 的服务名；此处读取的是客户端 RPC 外观，而非 HostConnectionService。
  const connectionService: unknown = ctx.get('connection')
  const connection = connectionService as HostOpenPathConnection
  // 账号 RPC 与官方账号设置页同源：inject 'remote.account' 后从 remote 服务上取 account。
  const accountRemote = (probeService(ctx, 'remote') as { account?: AccountRemote } | undefined)?.account
  const openPath = (path: string): Promise<void> => openPathInHost(connection, path)
  ctx.effect(() => observeSlimSidebar(), 'michengai-codex-ui: slim sidebar')
  ctx.effect(() => observeSettingsNavIcons(), 'michengai-codex-ui: settings nav icons')
  ctx.effect(() => observeComposerToolMenus({ search: t('home.projectSearch'), empty: t('home.projectEmpty') }), 'michengai-codex-ui: composer tool menus')
  ctx.effect(() => observeConversationHeader(), 'michengai-codex-ui: conversation header')
  ctx.effect(() => observeOfficialTurnNavigators(), 'michengai-codex-ui: official turn navigator')
  /*
   * 藏掉宿主账号菜单里的「意见反馈」。
   *
   * 那个菜单（设置 / 意见反馈 / 登录）是宿主 ui-settings-account 渲染的，
   * 插件没有注册入口也没有开关 —— 只能等它弹出后把目标项藏起来。
   * 停用插件即恢复。
   */
  ctx.effect(() => hideAccountMenuItem('contact'), 'michengai-codex-ui: hide feedback menu item')

  // 会话首页品牌：logo 走宿主的 hero 单槽位，文案走 DOM 上色（locale key 归 ui-conversation 所有，重复注册会抛错）。
  ctx.slots.inject('conversation.hero.brand.mark', () => ctx.slots.register({
    name: 'conversation.hero.brand.mark', locale: NS,
  }, HeroBrandMark))
  ctx.effect(() => observeHeroCopy(), 'michengai-codex-ui: brand hero copy')
  /*
   * 跟踪「当前会话是不是专家会话」。
   *
   * hero 槽位组件拿不到 ctx（宿主的 props 只有 size / className），
   * 所以在这里订阅会话列表，把结果写进 `expert-sessions.ts` 的模块级 store，
   * 组件用 `useSyncExternalStore` 读。
   */
  ctx.effect(() => {
    const sync = (): void => {
      /* 复用现成的 currentSessionId —— 它已经处理了 current / retainedBy 的优先级 */
      setCurrentSessionIsExpert(isExpertSession(currentSessionId(ctx.sessions.list.getSnapshot())))
    }
    sync()
    return ctx.sessions.list.subscribe(sync)
  }, 'michengai-codex-ui: expert session state')
  const newConversationDraft = createDraftPresenceSource(ctx.sessions.list, () => {
    const id = currentSessionId(ctx.sessions.list.getSnapshot())
    const binding = id === undefined ? undefined : ctx.sessions.binding(id as SessionId)
    return binding === undefined ? undefined : ctx.conversation.input.for(binding.ctx).state
  })
  const companionSlots = createCompanionTabSource(ctx.slots)
  const globalPanels = createGlobalPanelSource(ctx.slots, ctx.locale)
  const footerActions = createFooterActionSource(ctx.slots)
  const navigationHistory = createNavigationHistory(ctx.sessions.list, id => openConversation(ctx, ctx.layout, id))
  ctx.effect(() => () => { navigationHistory.dispose() }, 'michengai-codex-ui: navigation history')
  const workspaceShortcuts = createWorkspaceShortcutSource(ctx.slots)
  ctx.effect(() => () => { workspaceShortcuts.dispose() }, 'michengai-codex-ui: workspace shortcuts')
  registerWorkspaceDirectoryFlow(ctx)
  const ownSidebarChildren = {
    [WORKSPACE_DIRECTORY_FLOW]: { kind: 'single' as const, scope: 'root' as const },
    'sidebar.channels': { kind: 'single' as const, scope: 'root' as const },
    'sidebar.schedule': { kind: 'single' as const, scope: 'root' as const },
  }
  const sharedSidebarChildren = {
    'sidebar.panellist': { kind: 'list' as const, scope: 'root' as const },
    'sidebar.workspaces': { kind: 'single' as const, scope: 'root' as const },
    'sidebar.settings': { kind: 'single' as const, scope: 'root' as const },
    'sidebar.footer.action': { kind: 'list' as const, scope: 'root' as const },
  }
  const sidebarSlotAliases = {
    'sidebar.panellist': 'sidebar.codex.panellist',
    'sidebar.workspaces': 'sidebar.codex.workspaces',
    'sidebar.schedule': 'sidebar.codex.schedule',
    'sidebar.settings': 'sidebar.codex.settings',
    'sidebar.footer.action': 'sidebar.codex.footer.action',
  }
  const sidebarAliasChildren = {
    'sidebar.codex.panellist': { kind: 'list' as const, scope: 'root' as const },
    'sidebar.codex.workspaces': { kind: 'single' as const, scope: 'root' as const },
    'sidebar.codex.schedule': { kind: 'single' as const, scope: 'root' as const },
    'sidebar.codex.settings': { kind: 'single' as const, scope: 'root' as const },
    'sidebar.codex.footer.action': { kind: 'list' as const, scope: 'root' as const },
  }
  const aliasedSidebar = withSlotAliases(CodexSidebar, sidebarSlotAliases)
  const officialSidebarReady = (): boolean => ctx.slots.spec?.('sidebar.workspaces') !== undefined
  ctx.slots.inject('sidebar', () => registerAfterOfficialWave(ctx.slots, 'sidebar', officialSidebarReady, (timedOut = false) => {
    const declared = (name: string): boolean => {
      const spec = ctx.slots.spec as ((this: unknown, key: string) => unknown) | undefined
      return typeof spec === 'function' && spec.call(ctx.slots, name) !== undefined
    }
    // 0.2 官方侧栏已经声明 panellist。重复声明会让本插件激活失败。
    const allSidebarChildren = { ...sharedSidebarChildren, ...ownSidebarChildren, ...sidebarAliasChildren }
    const children: Partial<typeof allSidebarChildren> = {}
    const candidates = timedOut ? { ...ownSidebarChildren, ...sidebarAliasChildren } : allSidebarChildren
    for (const [name, spec] of Object.entries(candidates)) {
      if (!declared(name)) Object.assign(children, { [name]: spec })
    }
    const register = (next: Partial<typeof allSidebarChildren>): () => void => {
      try {
        const unregister = ctx.slots.register({
          name: 'sidebar', priority: -1, registrant: 'michengai-codex-ui', locale: NS,
          children: next,
          inject: () => ({
            newConversationDraft,
            navigationHistory,
            workspaceShortcuts,
            prefillNewConversation: (text: string) => {
              const id = currentSessionId(ctx.sessions.list.getSnapshot())
              const binding = id === undefined ? undefined : ctx.sessions.binding(id as SessionId)
              return prefillNewConversation(binding === undefined ? undefined : ctx.conversation.input.for(binding.ctx), text)
            },
            openSession: (sessionId: SessionId) => openConversation(ctx, ctx.layout, sessionId),
            startSession: (workspaceId?: WorkspaceId) => {
              clearExpertMarkerOnNewTask(ctx)
              startWorkspaceSession(ctx, workspaceId)
            },
            /* 人培修订：直接建原生会话并挂专家预设 */
            launchExpertSession: (prompt?: string) => { startExpertSession(ctx, TRAINING_PROGRAM_PRESET, prompt) },
            toggleSidebar: () => { ctx.layout.toggleSidebar() },
            archiveSession,
            canDeleteSession: () => hasArchiveSessionDelete(ctx.get('remote.workspaceRegistry')),
            deleteSession,
            forkSession,
            moveSession,
            renameSession,
            openPath,
            companionSlots,
            globalPanels,
            footerActions,
            // 余额卡片与官方「账号」设置页共用 ctx.remote.account。
            accountRemote: accountRemote,
            selectPanel: (id: string | null) => { selectGlobalPanel(ctx.layout, id) },
          }),
        }, aliasedSidebar as typeof CodexSidebar)
        const mirrors: (() => void)[] = []
        try {
          for (const [source, target] of Object.entries(sidebarSlotAliases)) {
            // 官方声明可晚于超时兜底；随声明挂载镜像，避免晚到的贡献永久缺席。
            if (typeof ctx.slots.spec === 'function') mirrors.push(ctx.slots.inject(source as keyof typeof sidebarSlotAliases, () => mirrorSlot({ slots: ctx.slots }, source, target)))
          }
        } catch (error) {
          for (const dispose of mirrors.reverse()) dispose()
          unregister()
          throw error
        }
        return () => { for (const dispose of mirrors.reverse()) dispose(); unregister() }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        const conflict = /slot "([^"]+)" is already declared/.exec(message)
        const conflictKey = conflict === null ? undefined : Object.keys(next).find(key => key === conflict[1]) as keyof typeof allSidebarChildren | undefined
        if (conflictKey === undefined || next[conflictKey] === undefined) throw error
        const rest = { ...next }
        delete rest[conflictKey]
        return register(rest)
      }
    }
    return register(children)
  }, true))

  ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({
    name: 'conversation.session.header.utilities', id: 'turn-navigator', order: 100, locale: NS,
  }, TurnNavigator))

  const forkSession = async (sessionId: SessionId): Promise<void> => {
    await runHostAction('fork', () => forkHostSession(ctx, sessionId))
  }
  const renameSession = async (sessionId: SessionId, title: string): Promise<void> => {
    await runHostAction('rename', async () => {
      try {
        await renameHostSession(ctx, sessionId, title)
      } catch (reason) {
        if (reason instanceof UnknownSessionError) throw new UserFacingError(t('sessions.unknown'))
        throw reason
      }
    })
  }
  const deleteSession = async (sessionId: SessionId): Promise<void> => {
    const registry = ctx.get('remote.workspaceRegistry')
    if (!hasDeleteSession(registry)) throw new UserFacingError(t('sessions.deleteUnavailable'))
    await runHostAction('delete', async () => {
      const result = await registry.deleteSession(sessionId)
      if (!result.ok) throw result.error === undefined
        ? new UserFacingError(t('sessions.deleteUnavailable'))
        : result.error
    })
  }
  const archiveSession = (sessionId: SessionId): Promise<void> => runHostAction('archive', () => archiveHostSession(ctx, sessionId))
  const moveSession = async (sessionId: SessionId, targetWorkspaceId: WorkspaceId): Promise<void> => {
    try {
      await requestSessionMove(sessionId, targetWorkspaceId)
    } catch (error) {
      if (!(error instanceof SessionMoveRequestError)) throw error
      throw new UserFacingError(t(sessionMoveErrorKey(error.code)))
    }
    finishSessionMove({
      sessionId,
      currentUrl: window.location.href,
      navigate: url => { window.location.replace(url) },
    })
  }
  const startConnectorPromptSession = async (promptText: string): Promise<void> => {
    await startPromptSessionWith(ctx, t, promptText, CONNECTOR_PROMPT_KEYS)
  }
  ctx.slots.inject('sidebar.workspaces', () => ctx.slots.register({
    name: 'sidebar.workspaces', priority: -1, locale: NS,
    inject: () => ({
      archiveSession,
      canDeleteSession: () => hasArchiveSessionDelete(ctx.get('remote.workspaceRegistry')),
      deleteSession,
      deleteWorkspace: (workspaceId: WorkspaceId) => ctx.workspaces.delete(workspaceId),
      forkSession,
      moveSession,
      openPath,
      openSession: (sessionId: SessionId) => openConversation(ctx, ctx.layout, sessionId),
      renameSession,
      renameWorkspace: (workspaceId: WorkspaceId, title: string) => ctx.workspaces.rename(workspaceId, title),
      insertWorkspaceBefore: (workspaceId: WorkspaceId, beforeWorkspaceId?: WorkspaceId) => ctx.workspaces.insertBefore(workspaceId, beforeWorkspaceId),
      insertSessionBefore: (workspaceId: WorkspaceId, sessionId: SessionId, beforeSessionId?: SessionId) => ctx.workspaces.insertSessionBefore(workspaceId, sessionId, beforeSessionId),
      startSession: (workspaceId?: WorkspaceId) => { startWorkspaceSession(ctx, workspaceId) },
      workspaceShortcuts,
    }),
  }, CodexWorkspaceBrowser))

  ctx.effect(() => {
    if (typeof window === 'undefined') return () => {}
    const sessionId = new URL(window.location.href).searchParams.get('session') as SessionId | null
    if (sessionId === null || sessionId === '') return () => {}
    const cleanSessionDeepLink = (): void => {
      try {
        const currentUrl = new URL(window.location.href)
        currentUrl.searchParams.delete('session')
        window.history.replaceState(null, '', currentUrl.pathname + currentUrl.search + currentUrl.hash)
      } catch {}
    }
    let opened = false
    const openDeepLink = (): void => {
      if (opened) return
      const decision = deepLinkAction(ctx.sessions.list.getSnapshot().byId, isSessionArchived(ctx, sessionId), sessionId)
      if (decision === 'wait') return
      opened = true
      // 归档判断必须早于 byId：已释放的归档会话不在 byId 里，
      // 提前 return 会让深链永远清不掉，桌面壳会反复重载同一地址。
      if (decision === 'clean') {
        cleanSessionDeepLink()
        return
      }
      if (!openConversation(ctx, ctx.layout, sessionId)) cleanSessionDeepLink()
    }
    openDeepLink()
    return ctx.sessions.list.subscribe(openDeepLink)
  }, 'michengai-codex-ui: session deep link')

  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section', id: 'connectors', order: 30, label: () => t('sidebar.connectors'),
    ...({ icon: 'connector' } as Record<string, unknown>),
    inject: () => ({ sessionStore: ctx.sessions.list, startPromptSession: startConnectorPromptSession, t }),
  }, ConnectorsSection))
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section', id: 'about', order: Number.MAX_SAFE_INTEGER, label: () => t('about.nav'), locale: NS,
  }, AboutSection))
  /*
   * 设置 → 本校账号：教务凭据的全局管理入口。
   * 后续「教师工作」新增的教务功能都复用这份凭据，不再各自索要账号密码。
   */
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section', id: 'jw-account', order: 31, label: () => t('jw.account.nav'), locale: NS,
    inject: () => ({ t }),
  }, JwAccountSection))
  /*
   * 设置 → 本校账号 → 易班账号。
   *
   * 请假审批系统是独立于教务的系统，凭据与登录态都单独管理，
   * 因此放在同一菜单下但作为独立分区，避免与教务账号混在一起。
   */
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section', id: 'yiban-account', order: 32, label: () => t('yiban.accountNav'), locale: NS,
    inject: () => ({ t }),
  }, YibanAccountSection))
}
