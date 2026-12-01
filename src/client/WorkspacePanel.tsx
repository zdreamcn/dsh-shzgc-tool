import { createElement, useSyncExternalStore, type ReactNode } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import type { WorkspaceTab } from './workspace-tabs.ts'
import { WorkspaceContainer } from './WorkspaceContainer.tsx'
import { TalentPlanView } from './TalentPlanView.tsx'
import { TimetableView } from './TimetableView.tsx'
import { MyClassesTimetableView } from './MyClassesTimetableView.tsx'
import { LeaveApprovalView } from './LeaveApprovalView.tsx'
import { GradesView } from './GradesView.tsx'
import { AccountAdminView } from './AccountAdminView.tsx'
import { CertificateView } from './CertificateView.tsx'
import { CampusQaView } from './CampusQaView.tsx'
import { ContinueEduView } from './ContinueEduView.tsx'
import { TelecomView } from './TelecomView.tsx'
import { ResearchDrawingTab } from './ResearchDrawingTab.tsx'
import { DormitoryView } from './DormitoryView.tsx'
import { StudentProfileView } from './StudentProfileView.tsx'
import { LessonDesignView } from './LessonDesignView.tsx'
import { workspaceStore } from './workspace-store.ts'
import { DelegatedOfficialSlot, type PluginConfigLocale, type PluginConfigSlots } from './PluginConfigSection.tsx'
import { settingsPageStyles } from './settings-page-styles.ts'
import { NS } from './locales.ts'
import { WORKSPACE_PANEL_ID } from './workspace-panels.ts'

/** 渲染宿主设置分区与插件面板所需的插槽能力。 */
export type SettingsSectionHost = {
  slots: PluginConfigSlots
  bindLocale?: PluginConfigLocale
  /** 从 main 插槽取出某个面板的组件与绑定好的 props。 */
  resolvePanel?: (panelId: string) => { component: unknown; props: Record<string, unknown> } | undefined
  /** 切回对话区；选项卡全部关闭时用。 */
  selectPanel?: (id: string | null) => void
  /**
   * 把一段提示词带进新会话（教学设计等自有页面的「生成」动作）。
   * 与连接器示例 Prompt 共用同一条打开会话并写草稿的通道；
   * 缺省时页面会明确提示不可用，而不是静默失败。
   */
  startPromptSession?: (prompt: string) => Promise<void>
  /**
   * 弹系统「选择文件夹」对话框（宿主 uiWorkspace.pickDirectory）。
   * 课表导出 PDF 用它决定落盘位置；缺省时导出会明确提示不可用。
   */
  pickDirectory?: () => Promise<string | null>
}

/**
 * 学生工作下的标签页 id。
 *
 * 与侧栏 STUDENT_MENU_ENTRIES 一一对应；集中在这里，避免两边各写一份
 * 字符串导致「点了打不开」或「打开了却没内容」。
 */
const STUDENT_WORK_TAB_IDS: ReadonlySet<string> = new Set([
  'student-profile', 'student-grade', 'leave-approval', 'school-certificate',
  'dormitory', 'class-timetable', 'key-student', 'internship', 'account-admin',
])

/**
 * 学生工作下尚未实现的页面。
 *
 * 明确写「功能建设中」，而不是渲染空白或一个假的空表格：
 * 空白会让人以为加载失败，假表格会让人以为「真的没有数据」，
 * 两者都比直说没做完更糟。
 */
function UnderConstructionView({ t, tabId, labelKey }: { t: TranslateNS<typeof NS>; tabId: string; labelKey: string }) {
  return <div className="dcu-ws-under" data-dcu-under-construction={tabId}>
    <style>{UNDER_CONSTRUCTION_STYLE}</style>
    <strong>{t(labelKey as Parameters<typeof t>[0])}</strong>
    <p>{t('studentWork.building')}</p>
  </div>
}

/** 「功能建设中」页面的样式：居中的说明卡，不铺满整屏。 */
const UNDER_CONSTRUCTION_STYLE = `
.dcu-ws-under{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;height:100%;min-height:260px;padding:40px 24px;text-align:center}
.dcu-ws-under strong{font-size:15px;font-weight:600;color:var(--dsw-alias-label-primary,#23292b)}
body[data-ds-dark-theme] .dcu-ws-under strong{color:#e6ebe8}
.dcu-ws-under p{margin:0;font-size:13px;line-height:1.7;color:var(--dsw-alias-label-secondary,#5b6263);max-width:420px}
body[data-ds-dark-theme] .dcu-ws-under p{color:rgba(255,255,255,.62)}
`

/**
 * 插件面板无法在工作台内渲染时的兜底。
 *
 * 宿主的 renderSlot 受「只允许渲染自己条目声明的子槽」约束，
 * 跨条目借用 main 可能被拒。此时明确告知并提供回到原生界面的按钮，
 * 而不是留一片空白让人猜。
 */
function EmbedFallbackNotice({ t, panelId }: { t: TranslateNS<typeof NS>; panelId: string }) {
  return <div className="dcu-ws-embed-fallback" data-dcu-embed-fallback={panelId}
    style={{ display: 'grid', placeItems: 'center', alignContent: 'center', gap: 10, height: '100%', minHeight: 240, padding: 32, textAlign: 'center', color: 'var(--dsw-alias-label-secondary,#5b6263)', fontSize: 13 }}>
    <span>{t('workspace.embedUnavailable')}</span>
  </div>
}

/**
 * 取出 main 插槽里某个面板条目的组件与它需要的 props。
 *
 * 面板组件的 props 不是白给的：它自己在 register 时声明了 inject / store / hooks，
 * 宿主平时会把这些绑定好后注入。这里手工做同样的绑定，
 * 否则组件拿到空 props，渲染出来就是空白（这正是之前的表现）。
 *
 * 绑定策略与仓库既有实现（plugin-config.ts 嵌入官方插件页）保持一致。
 */
export function createPanelResolver(slots: unknown): (panelId: string) => { component: unknown; props: Record<string, unknown> } | undefined {
  type Entry = {
    component?: unknown
    options: { key?: string; id?: string }
    inject?: unknown
    store?: unknown
    locale?: string
  }
  const ledger = slots as { entriesOfSlot?: (name: string) => readonly Entry[] } | undefined
  return panelId => {
    let entries: readonly Entry[] = []
    try {
      entries = ledger?.entriesOfSlot?.('main') ?? []
    } catch {
      return undefined
    }
    const entry = entries.find(item => (item.options.key ?? item.options.id) === panelId)
    if (entry === undefined || typeof entry.component !== 'function') return undefined
    const props: Record<string, unknown> = {}
    // store：原样透传，组件自己订阅。
    if (entry.store !== undefined) props.store = entry.store
    // inject：调用一次拿到能力面，hooks 需要按 use<Name> 绑定成派生 hook。
    if (typeof entry.inject === 'function') {
      try {
        const face = (entry.inject as () => Record<string, unknown>)()
        if (face !== null && typeof face === 'object') {
          const { hooks, keyedHooks, ...rest } = face as { hooks?: Record<string, unknown>; keyedHooks?: Record<string, unknown> }
          Object.assign(props, rest)
          for (const source of [hooks, keyedHooks]) {
            for (const [name, value] of Object.entries(source ?? {})) {
              if (isSnapshotSource(value)) props[hookPropName(name)] = bindSnapshotHook(value)
            }
          }
        }
      } catch (error) {
        console.warn('[michengai-codex-ui] panel inject failed:', panelId, error)
      }
    }
    return { component: entry.component, props }
  }
}

type SnapshotSource = { getSnapshot: () => unknown; subscribe: (listener: () => void) => () => void }

function isSnapshotSource(value: unknown): value is SnapshotSource {
  if (value === null || typeof value !== 'object') return false
  const source = value as Partial<SnapshotSource>
  return typeof source.getSnapshot === 'function' && typeof source.subscribe === 'function'
}

/** 把 store 源绑定成 `use<Name>` 形式的 React hook。 */
function bindSnapshotHook(source: SnapshotSource) {
  const subscribe = (listener: () => void) => source.subscribe(listener)
  const getSnapshot = () => source.getSnapshot()
  return function useSelected(selector: (value: unknown) => unknown = value => value) {
    return useSyncExternalStore(subscribe, () => selector(getSnapshot()), () => selector(getSnapshot()))
  }
}

/** 与宿主约定一致：use 前缀把能力名转成 hook prop 名。 */
function hookPropName(name: string): string {
  return `use${name[0]?.toUpperCase() ?? ''}${name.slice(1)}`
}

/**
 * 某个选项卡的内容。
 *
 * - builtin：小石工自有页面（如课表），直接渲染；
 * - settings：把宿主对应的设置分区搬进工作台内容区。
 *   设置导航里这些分区已不再出现，因此页面上只有这一份实例。
 */
function renderTabContent(
  tab: WorkspaceTab,
  t: TranslateNS<typeof NS>,
  host: SettingsSectionHost | undefined,
  launchExpertSession?: (prompt?: string) => void,
) {
  if (tab.kind === 'settings') {
    const sectionId = tab.sectionId ?? tab.id
    /*
     * 复用插件配置页的插槽委托：按 id 取出对应设置分区并注入其所需能力。
     *
     * 外层套 .dcu-settings-inner：设置页的左右上下留白、最大宽度与居中
     * 都由这个容器提供（padding 48px、width min(100%,864px)、margin auto）。
     * 少了它，搬进工作台的页面会贴边、内容被拉满整行，与设置页完全不同。
     * data-settings-section 与设置页保持同一命名，使分区专属样式继续命中。
     *
     * host 缺失时仍渲染容器（内容为空）：便于定位是「没挂上插槽」还是「没渲染」。
     */
    return <div className="dcu-settings-inner dcu-ws-settings" data-settings-section={sectionId}>
      {host !== undefined && <DelegatedOfficialSlot
        slots={host.slots}
        name="settings.section"
        owner={{}}
        opts={{ only: sectionId }}
        bindLocale={host.bindLocale}
      />}
    </div>
  }
  if (tab.kind === 'panel') {
    const panelId = tab.panelId ?? tab.id
    /*
     * 其他插件注册的主区域面板（如「自动化任务」）。
     *
     * 面板内容注册在 main 插槽，key 与侧栏 id 相同；sidebar.panellist 只提供图标。
     *
     * 但宿主限制 renderSlot 只能渲染本条目声明过的子槽，跨条目借用 main 会得到空。
     * 正确做法参照仓库既有先例（plugin-config.ts 嵌入官方插件页）：
     * 从 entriesOfSlot('main') 里取出该条目的 component，自己 createElement 渲染。
     * 组件需要的 props 来自条目自己的 inject/store/hooks，必须一并绑定。
     */
    const entry = host?.resolvePanel?.(panelId)
    if (entry === undefined) return <EmbedFallbackNotice t={t} panelId={panelId} />
    return <div className="dcu-ws-panel" data-dcu-workspace-panel={panelId}>
      {createElement(entry.component as never, entry.props)}
    </div>
  }
  if (tab.id === 'timetable') {
    /*
     * 课表内容取自教务系统当前登录用户的课表（Host 端保持登录态）。
     * 默认显示当前学年当前学期，学年学期可在页头切换。
     * 数据源不可达时 TimetableView 会明确报错，不会渲染成「没有课」。
     */
    return <TimetableView t={t} pickDirectory={host?.pickDirectory} />
  }  if (tab.id === 'lesson-design') {
    /*
     * 教学设计：只收集基础信息，再由「生成教学设计」把内容带进新会话，
     * 由教案技能按学校模板产出文档。这里不直接生成文件，
     * 也不经过教务登录——它只读用户自己填的内容。
     */
    return <LessonDesignView t={t} startPromptSession={host?.startPromptSession} />
  }
  /*
   * 学生工作的八个入口：目前只建入口，内容尚未实现。
   * 明确提示「功能建设中」，不渲染空表格假装有数据。
   */
  /*
   * 学生工作的「带班课表」不是班级课表列表，而是按天看自己带的几个班。
   * 首次进入先勾选班级，之后默认停在今天，可左右切换星期。
   */
  if (tab.id === 'class-timetable') {
    return <MyClassesTimetableView t={t} />
  }
  /*
   * 请假审批：目前只做到登录与保持会话。
   * 审批业务依赖学校侧接口，确认后再补，不臆造空列表。
   */
  if (tab.id === 'leave-approval') {
    return <LeaveApprovalView t={t} />
  }
  /*
   * 学生成绩：正方教务 N309003「查询学生成绩」，只读。
   * 数据范围是「自己带的班」，只做按需查询。
   */
  if (tab.id === 'student-grade') {
    return <GradesView t={t} />
  }
  /*
   * 学生资料：两个选项卡。
   *   「易班采集数据」读学校易班学工系统（需要先登录易班）
   *   「本地自建数据」存在本机，自己录入/导入/编辑
   */
  if (tab.id === 'dormitory') {
    return <DormitoryView t={t} />
  }
  if (tab.id === 'school-certificate') {
    return <CertificateView t={t} />
  }
  /*
   * 校内问答：用老师自己的 ima 知识库，不读学校数据。
   * 所以这里不拦登录 —— 页面自己处理"没配 Key"的状态。
   */
  if (tab.id === 'campus-qa') {
    return <CampusQaView t={t} />
  }
  /*
   * 继续教育：打开继续教育平台 + 注入辅助脚本。
   *
   * 不读学校数据、不拦登录 —— 老师在弹出的浏览器窗口里自己登录。
   */
  if (tab.id === 'continue-edu') {
    return <ContinueEduView t={t} />
  }
  /* 电信通讯：学生电话导出 / 拨号 */
  if (tab.id === 'telecom') {
    return <TelecomView t={t} />
  }
  /*
   * 科研绘图：列表 ↔ 编辑器。
   *
   * 用一个 `ResearchDrawingTab` 包住两页 —— 状态（当前打开哪张）
   * 存在它里面，切回列表时不用重新加载 186 条索引。
   */
  if (tab.id === 'research-drawing') {
    return <ResearchDrawingTab t={t} />
  }
  /* 人培修订：三个选项卡（人培修订 / 专业教学标准 / 政策文件） */
  if (tab.id === 'talent-plan') {
    return <TalentPlanView t={t} launchExpertSession={launchExpertSession} />
  }
  if (tab.id === 'account-admin') {
    return <AccountAdminView t={t} />
  }
  if (tab.id === 'student-profile') {
    /*
     * `onLeave` 给「强制登录」和「没分配班级」这两个出口用：
     * 用户不想登录时，点一下能退回会话页，而不是被卡在这个空白页里。
     *
     * 为什么用 `selectPanel(null)` 而不是切换标签页：工作台整个面板是
     * 宿主 main 插槽的一个条目，置空就是"回到会话"。
     */
    return <StudentProfileView t={t} onLeave={() => { host?.selectPanel?.(null) }} />
  }
  if (STUDENT_WORK_TAB_IDS.has(tab.id)) {
    return <UnderConstructionView t={t} tabId={tab.id} labelKey={tab.labelKey} />
  }
  return null
}

/**
 * 统一工作台面板。
 *
 * 由 workspace-panels 注册到主区域；所有分组的子项共用同一个选项卡列表。
 */
export function WorkspacePanel({ t, settingsHost, launchExpertSession }: {
  t: TranslateNS<typeof NS>
  settingsHost?: SettingsSectionHost
  /** 打开带人培修订专家预设的原生会话（由 index.ts 注入）。 */
  launchExpertSession?: (prompt?: string) => void
}) {
  const state = useSyncExternalStore(workspaceStore.subscribe, workspaceStore.getSnapshot, workspaceStore.getSnapshot)
  /*
   * 设置分区自带 .dcu-settings-inner 的 48px 留白，
   * 内容区不能再叠一层内边距，否则会变成双倍边距。
   */
  const activeKind = state.tabs.find(tab => tab.id === state.activeId)?.kind
  // 设置分区沿用设置页的样式表：.dcu-settings-inner 的留白/最大宽度/居中都在里面。
  return <>
    <style>{settingsPageStyles}</style>
    <WorkspaceContainer
      t={t}
      store={workspaceStore}
      padded={activeKind !== 'settings'}
      onEmpty={() => { settingsHost?.selectPanel?.(null) }}
      onRestore={() => { settingsHost?.selectPanel?.(WORKSPACE_PANEL_ID) }}
      renderTab={tab => renderTabContent(tab, t, settingsHost, launchExpertSession)}
    />
  </>
}

/** 供 .ts 入口使用的工厂：避免在 .ts 文件里写 JSX。 */
export function createWorkspacePanel(
  t: TranslateNS<typeof NS>,
  settingsHost?: SettingsSectionHost,
  launchExpertSession?: (prompt?: string) => void,
) {
  return createElement(WorkspacePanel, { t, settingsHost, launchExpertSession })
}
