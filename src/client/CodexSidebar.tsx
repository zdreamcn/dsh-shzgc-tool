import { type GlobalPanelSource } from './global-panels.tsx'
import { Fragment, forwardRef, useCallback, useDeferredValue, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from 'react'
import {
  Input, SegmentedTabs, type SegmentedTab,
} from '@deepseek-ai/dsh-client-ui-primitives'
import {
  IconChevronRightOutlineMedium, IconFolderCloseMedium,
  IconNewChatOutlineMedium, IconPanelLeftOutlineMedium, IconSearchOutlineMedium, IconSlidersTwoOutlineMedium,
  IconUserOutlineMedium, type HostIcon,
} from './host-icons.ts'
import {
  BedDouble, Briefcase, CalendarDays, ClipboardList, FileBadge, FileCheck2, GraduationCap,
  IdCard, KeyRound, NotebookPen, Star, User, BookOpen, Phone, ChartLine, BookMarked } from 'lucide-react'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import type { PropsLocale, PropsRenderSlots, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { NS } from './locales.ts'
import { openSettingsRoot, openSettingsSection, routeOptionalSettingsSection } from './settings-navigation.ts'
import { filterSidebarSearchItems, type SidebarSearchItem } from './sidebar-search.ts'
import { EMPTY_COMPANION_TABS, type CompanionTabAvailability } from './companion-slots.ts'
import { ChannelBrowser } from './ChannelBrowser.tsx'
import { AccountBalanceCard } from './AccountBalanceCard.tsx'
/*
 * AccountActionsRow（未登录时的「登录 / 设置 / 意见反馈」一排）**不再挂在侧栏**：
 * 其中「登录」已由 LoginHubButton 接管，点击不再转发给宿主的 OAuth，
 * 而是打开能同时登录三个系统的统一弹窗。宿主自己的「更多」头像菜单保持原样，
 * 所以这里不再引用它 —— 组件文件保留，其它地方要用仍可直接引。
 */
import type { AccountRemote } from './account-balance.ts'
import { TimetableWindow } from './TimetableWindow.tsx'
import { LoginHubButton } from './LoginHubButton.tsx'
import { LoginHubDialog } from './LoginHubDialog.tsx'
import { claimAutoOpen, ensureLoginStatusLoaded, observeHostSignIn, openLoginHub, refreshLoginStatus, requireLogin, signedOutServices, useXiaoshigongRole } from './login-hub.ts'
import { fetchAccountName, type ProfileRemote } from './timetable-header.ts'
import { workspaceStore } from './workspace-store.ts'
import { WORKSPACE_PANEL_ID } from './workspace-panels.ts'
import type { WorkspaceTab } from './workspace-tabs.ts'
import { ScheduleBrowser } from './ScheduleBrowser.tsx'
import { isSidebarDragHandle, sidebarWidthDuringDrag, shouldCollapseOnSidebarDrag } from './sidebar-drag.ts'
import { applySidebarWidth, findSidebarFrame, parseSidebarGrid, SLIM_SIDEBAR_PX } from './sidebar-width.ts'
import { isTaskSession } from './workspace-browser.ts'
import { clearAutomationTaskSettingsRequest, requestAutomationTaskSettings } from './automation-task-settings.ts'
import type { UseSessionPendingInteraction, UseSessionStatus } from './session-pending.ts'
import { browserStorage, readTreeExpansionState, writeTreeExpansionState } from './tree-expansion.ts'
import { NEW_CONVERSATION_STYLE } from './new-conversation-style.ts'
import { NAV_HOME_STYLE } from './nav-home-style.ts'
import { COMPOSER_TOOL_MENU_STYLE } from './composer-tool-menus.ts'
import { DesktopNavigationControls, titlebarNavigationEnabled } from './DesktopNavigationControls.tsx'
import type { NavigationHistory } from './navigation-history.ts'
import { beginSidebarSession } from './sidebar-session.ts'
import { WorkspaceShortcutBridge } from './WorkspaceShortcutBridge.tsx'
import type { WorkspaceShortcutSource } from './workspace-shortcuts.ts'
import type { DraftPresenceSource, PrefillResult } from './new-conversation-draft.ts'
import { NavHome } from './NavHome.tsx'
import { ExpertHero } from './ExpertHero.tsx'
import { getCurrentSessionIsExpert, subscribeCurrentSessionIsExpert } from './expert-sessions.ts'
import type { FooterAction, FooterActionSource } from './footer-actions.ts'
import { BRAND_LOGO_URL, BRAND_NAME } from './branding/brand-asset.ts'

type CompanionTabSource = {
  getSnapshot: () => CompanionTabAvailability
  subscribe: (onStoreChange: () => void) => () => void
}

const subscribeEmptyCompanionTabs = (): (() => void) => () => {}
const getEmptyCompanionTabs = (): CompanionTabAvailability => EMPTY_COMPANION_TABS
const emptyFooterActions: readonly FooterAction[] = []
const getEmptyFooterActions = (): readonly FooterAction[] => emptyFooterActions
const SIDEBAR_COLLAPSE_SETTLE_MS = 500
const SIDEBAR_EXPANSION_STORAGE_KEY = 'dsh-codex-ui.sidebar-expansion.v1'
/**
 * 侧栏一级业务分组：教师工作、学生工作、通用功能。
 * 新增分组只需在 SIDEBAR_GROUPS 里加一项；展开状态是单一 id，新增项自动继承互斥规则。
 */
type SidebarGroupId = string

/** 分组二级条目：图标、文案键与点击行为集中描述，渲染只查表。 */
type MenuEntry = {
  key: string
  label: keyof typeof import('./locales.ts').zh
  icon: ReactNode
  run: () => void
}

/** 课表图标：日历。用日历而不是时钟，避免与「定时任务」的时钟图标混淆。 */
function TimetableIcon({ size = 16, className }: { size?: number; className?: string }) {
  return <CalendarDays size={size} className={className} strokeWidth={1.6} aria-hidden="true" />
}

/**
 * 教学设计图标：带笔的笔记本（lucide NotebookPen）。
 * 与课表的日历、教师分组的单人图标都能一眼区分开。
 */
function LessonDesignIcon({ size = 16, className }: { size?: number; className?: string }) {
  return <NotebookPen size={size} className={className} strokeWidth={1.6} aria-hidden="true" />
}

/** 校内问答图标：对话气泡 + 问号。 */
function CampusQaIcon({ size = 16, className }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none"
      className={className} aria-hidden="true">
      <path d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z" stroke="currentColor"
        strokeWidth="1.2" strokeLinejoin="round" />
      <path d="M7 5.6c0-.7.5-1.2 1.1-1.2s1.1.4 1.1 1.1c0 .8-.9.9-.9 1.7"
        stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" />
      <circle cx="8.1" cy="8.4" r=".65" fill="currentColor" />
    </svg>
  )
}

/**
 * 学生工作子菜单图标。
 *
 * 八个入口各用一个语义明确的 lucide 图标，避免都是同一个形状导致
 * 扫一眼分不清。统一 strokeWidth 1.6 对齐宿主图标线宽。
 */
type SidebarIconProps = { size?: number; className?: string }

function StudentProfileIcon({ size = 16, className }: SidebarIconProps) {
  return <IdCard size={size} className={className} strokeWidth={1.6} aria-hidden="true" />
}
function StudentGradeIcon({ size = 16, className }: SidebarIconProps) {
  return <ClipboardList size={size} className={className} strokeWidth={1.6} aria-hidden="true" />
}
function LeaveApprovalIcon({ size = 16, className }: SidebarIconProps) {
  return <FileBadge size={size} className={className} strokeWidth={1.6} aria-hidden="true" />
}
function SchoolCertificateIcon({ size = 16, className }: SidebarIconProps) {
  return <FileCheck2 size={size} className={className} strokeWidth={1.6} aria-hidden="true" />
}
function DormitoryIcon({ size = 16, className }: SidebarIconProps) {
  return <BedDouble size={size} className={className} strokeWidth={1.6} aria-hidden="true" />
}
function ClassTimetableIcon({ size = 16, className }: SidebarIconProps) {
  return <CalendarDays size={size} className={className} strokeWidth={1.6} aria-hidden="true" />
}
function KeyStudentIcon({ size = 16, className }: SidebarIconProps) {
  return <Star size={size} className={className} strokeWidth={1.6} aria-hidden="true" />
}
function InternshipIcon({ size = 16, className }: SidebarIconProps) {
  return <Briefcase size={size} className={className} strokeWidth={1.6} aria-hidden="true" />
}
/** 账号管理：两个人形，和「学生资料」的证件图标区分开（断言要求入口图标互不复用）。 */
function AccountAdminIcon({ size = 16, className }: SidebarIconProps) {
  return <KeyRound size={size} className={className} strokeWidth={1.6} aria-hidden="true" />
}

type SidebarGroupSpec = {
  id: SidebarGroupId
  /** 文案键；导航标题只从词典取值，避免硬编码中文。 */
  label: keyof typeof import('./locales.ts').zh
  Icon: HostIcon
  /** 二级条目所属位置：'empty' 占位、'general' 通用入口、'teacher' 教师工作、'students' 学生工作。 */
  items: 'empty' | 'general' | 'teacher' | 'students'
}

/**
 * 教师工作分组图标：单个用户（lucide User）。
 * 宿主图标库没有教务类图标，这里复用已打包的 lucide；描边对齐宿主的 1.6，避免粗细突兀。
 */
function TeacherWorkIcon({ size = 16, className }: { size?: number; className?: string }) {
  return <User size={size} className={className} strokeWidth={1.6} aria-hidden="true" />
}

/** 人培修订图标：书本 + 书签（lucide BookMarked），呼应「方案文档」。 */
function TalentPlanIcon({ size = 16 }: { size?: number }) {
  return <BookMarked size={size} strokeWidth={1.6} aria-hidden="true" />
}

/** 科研绘图图标：图表（lucide ChartLine），和数据类功能呼应。 */
function ResearchDrawingIcon({ size = 16 }: { size?: number }) {
  return <ChartLine size={size} strokeWidth={1.6} aria-hidden="true" />
}

/** 电信通讯图标：电话（lucide Phone）。 */
function TelecomIcon({ size = 16 }: { size?: number }) {
  return <Phone size={size} strokeWidth={1.6} aria-hidden="true" />
}

/** 继续教育图标：书本（lucide BookOpen），和课表/教学设计区分开。 */
function ContinueEduIcon({ size = 16 }: { size?: number }) {
  return <BookOpen size={size} strokeWidth={1.6} aria-hidden="true" />
}

/** 学生工作分组图标：学士帽（lucide GraduationCap），与教师单人图标形成明确区分。 */
function StudentWorkIcon({ size = 16, className }: { size?: number; className?: string }) {
  return <GraduationCap size={size} className={className} strokeWidth={1.6} aria-hidden="true" />
}

const SIDEBAR_GROUPS: readonly SidebarGroupSpec[] = [
  { id: 'teacher', label: 'sidebar.teacherWork', Icon: TeacherWorkIcon, items: 'teacher' },
  { id: 'students', label: 'sidebar.studentWork', Icon: StudentWorkIcon, items: 'students' },
  { id: 'general', label: 'sidebar.general', Icon: IconSlidersTwoOutlineMedium, items: 'general' },
]
const SIDEBAR_GROUP_IDS = SIDEBAR_GROUPS.map(group => group.id)
/**
 * 归为「自动化任务」顶层入口的面板 id。
 *
 * 这些是 dsh 官方的主区域面板，正式做法是让它们自己占满主区域，
 * 而不是塞进工作台（那样组件拿不到依赖，会渲染成空白）。
 */
const AUTOMATION_PANEL_IDS: ReadonlySet<string> = new Set(['automation', 'schedules', 'automation-schedule', 'automation-tasks'])
/** 最近一次进入的工作台分组：返回会话后再点【工作台】时回到同一个。 */

/** 读取当前展开的分组：同一时刻只允许一个，历史多开状态只保留第一个。 */
function readSidebarGroupOpen(ids: readonly SidebarGroupId[]): SidebarGroupId | null {
  const expanded = readTreeExpansionState(browserStorage(), SIDEBAR_EXPANSION_STORAGE_KEY)
  return ids.find(id => expanded[id] === true) ?? null
}

/** 写入时整体替换：只保留被选中的那一个，其余分组的旧标记一并清除。 */
function writeSidebarGroupOpen(id: SidebarGroupId | null): void {
  writeTreeExpansionState(browserStorage(), SIDEBAR_EXPANSION_STORAGE_KEY, id === null ? {} : { [id]: true })
}

type CodexSidebarInjected = {
  navigationHistory?: NavigationHistory
  workspaceShortcuts?: WorkspaceShortcutSource
  newConversationDraft?: DraftPresenceSource
  prefillNewConversation?: (text: string) => PrefillResult
  openSession: (sessionId: SessionId) => boolean | void
  startSession: (workspaceId?: WorkspaceId) => void
  /**
   * 打开带「人培修订专家」预设的新会话。
   *
   * 用原生会话而不是插件 Tab —— 专家要读 references、跑 Python 脚本、
   * 多轮补材料，这些都靠宿主的工具循环，自己实现不了。
   */
  launchExpertSession?: (prompt?: string) => void
  toggleSidebar: () => void
  archiveSession: (sessionId: SessionId) => Promise<void>
  canDeleteSession?: () => boolean
  deleteSession: (sessionId: SessionId) => Promise<void>
  forkSession: (sessionId: SessionId) => Promise<void>
  moveSession: (sessionId: SessionId, targetWorkspaceId: WorkspaceId) => Promise<void>
  renameSession: (sessionId: SessionId, title: string) => Promise<void>
  openPath: (path: string) => Promise<void> | void
  useSessionPendingInteraction?: UseSessionPendingInteraction
  useSessionStatus?: UseSessionStatus
  globalPanels?: GlobalPanelSource
  footerActions?: FooterActionSource
  selectPanel?: (id: string | null) => void
  usePanelInfo?: <T>(selector: (info: { activePanelId: string | null }) => T) => T
  companionSlots?: CompanionTabSource
  /** 宿主 `ctx.remote.account`：余额卡片用它调用 getBalance。 */
  accountRemote?: AccountRemote
}

export type CodexSidebarProps =
  Omit<PropsRuntime<'sidebar'>, 'usePanelInfo'>
  & PropsRenderSlots<'sidebar.panellist' | 'sidebar.workspaces' | 'sidebar.codex.directoryFlow' | 'sidebar.settings' | 'sidebar.footer.action' | 'sidebar.channels' | 'sidebar.schedule'>
  & PropsLocale<typeof NS>
  & CodexSidebarInjected

const emptyPanels: readonly import('./global-panels.tsx').GlobalPanel[] = []
const getEmptyPanels = () => emptyPanels
const useLegacyPanelInfo = <T,>(selector: (info: { activePanelId: string | null }) => T): T => selector({ activePanelId: null })

const stylesheet = `

.dcu-root{--dcu-sidebar-background:#f2f8f3;--dcu-sidebar-primary:#20372a;--dcu-sidebar-secondary:#5b6961;--dcu-sidebar-tertiary:#5b6961;--dcu-sidebar-navigation:#2b4234;--dcu-sidebar-icon:#40584a;--dcu-sidebar-hover:#e4f2e8;--dcu-sidebar-border:rgba(20,60,35,.11);--dcu-sidebar-brand:#15a93c;--dcu-sidebar-brand-strong:#0e6d28;--dcu-sidebar-brand-soft:#eef9f0;--dcu-sidebar-selected:#d5e9da;--dcu-sidebar-active:#c8e2cf;--dcu-tip-bg:#ffffff;--dcu-tip-shadow:0 10px 32px rgba(19,48,30,.22);width:100%;height:100%;min-width:0;box-sizing:border-box;display:flex;flex-direction:column;overflow:hidden;background:var(--dcu-sidebar-background);color:var(--dcu-sidebar-primary);font:14px/20px var(--dsw-font-family)}body[data-ds-dark-theme] .dcu-root{--dcu-sidebar-background:#171d19;--dcu-sidebar-primary:#d3ded7;--dcu-sidebar-secondary:#9aa9a0;--dcu-sidebar-tertiary:#94a29a;--dcu-sidebar-navigation:#d3ded7;--dcu-sidebar-icon:#a8b8af;--dcu-sidebar-hover:#222b26;--dcu-sidebar-border:rgba(255,255,255,.10);--dcu-sidebar-brand:#3fbb5e;--dcu-sidebar-brand-strong:#7cd394;--dcu-sidebar-brand-soft:#1c2a21;--dcu-sidebar-selected:#23332a;--dcu-sidebar-active:#2a3d31;--dcu-tip-bg:#242b27;--dcu-tip-shadow:0 10px 30px rgba(0,0,0,.36)}
/* 滤镜只作用于背景，避免为设置和搜索等 fixed 后代创建侧栏包含块。 */
body[data-we-sidebar-glass] .dcu-root{position:relative;background:transparent}body[data-we-sidebar-glass] .dcu-root::before{content:"";position:absolute;inset:0;z-index:0;pointer-events:none;background-color:color-mix(in srgb,var(--we-sidebar-color,#fff) calc(var(--we-sidebar-alpha,.15)*.66*100%),transparent);background-image:linear-gradient(180deg,rgba(255,255,255,calc(var(--we-sidebar-sheen,1)*.14)),rgba(255,255,255,calc(var(--we-sidebar-sheen,1)*.04)) 38%,rgba(255,255,255,calc(var(--we-sidebar-sheen,1)*.01)));-webkit-backdrop-filter:blur(var(--we-sidebar-blur,16px)) saturate(var(--we-sidebar-saturate,1.8)) brightness(var(--we-glass-brightness,1.04)) contrast(1.01);backdrop-filter:blur(var(--we-sidebar-blur,16px)) saturate(var(--we-sidebar-saturate,1.8)) brightness(var(--we-glass-brightness,1.04)) contrast(1.01);box-shadow:inset 0 1px 0 rgba(255,255,255,calc(var(--we-sidebar-sheen,1)*.32)),inset 0 -1px 0 rgba(255,255,255,calc(var(--we-sidebar-sheen,1)*.08)),inset 0 0 0 .5px rgba(255,255,255,calc(var(--we-sidebar-sheen,1)*.06))}body[data-ds-dark-theme][data-we-sidebar-glass] .dcu-root::before{background-color:color-mix(in srgb,var(--we-sidebar-color,#fff) calc(var(--we-sidebar-alpha,.15)*.33*100%),transparent)}body[data-we-appwindow][data-we-sidebar-glass] .dcu-root::before{-webkit-backdrop-filter:none;backdrop-filter:none}@supports not ((backdrop-filter:blur(1px)) or (-webkit-backdrop-filter:blur(1px))){body[data-we-sidebar-glass] .dcu-root{background:#f2f8f3}body[data-ds-dark-theme][data-we-sidebar-glass] .dcu-root{background:#171d19}body[data-we-sidebar-glass] .dcu-root::before{display:none}}
body[data-we-sidebar-glass] .dcu-expanded-shell,body[data-we-sidebar-glass] .dcu-compact-shell,body[data-we-sidebar-glass] .dcu-foot{position:relative}
.dcu-expanded-shell{display:flex;width:100%;min-height:0;flex:1 1 0;overflow:hidden;flex-direction:column;transform-origin:left center;transition:opacity 500ms cubic-bezier(.16,1,.3,1),transform 500ms cubic-bezier(.16,1,.3,1);animation:dcu-sidebar-expanded-in 500ms cubic-bezier(.16,1,.3,1)}.dcu-compact-shell{display:none;width:56px}.dcu-root.dcu-collapsing .dcu-expanded-shell{opacity:0;transform:translateX(-6px);pointer-events:none}.dcu-root.dcu-compact .dcu-expanded-shell{display:none}.dcu-root.dcu-compact .dcu-compact-shell{display:flex;min-height:0;flex:1;flex-direction:column;align-items:center;animation:dcu-sidebar-compact-in 140ms ease-out}@keyframes dcu-sidebar-expanded-in{from{opacity:0;transform:translateX(-6px)}to{opacity:1;transform:none}}@keyframes dcu-sidebar-compact-in{from{opacity:0;transform:translateX(-4px)}to{opacity:1;transform:none}}
.dcu-root *{box-sizing:border-box}.dcu-head{display:grid;grid-template-columns:minmax(0,1fr) auto auto;align-items:center;column-gap:8px;flex:none;height:var(--dcu-header-height,34px);padding:calc((var(--dcu-header-height,34px) - 28px)/2) 8px calc((var(--dcu-header-height,34px) - 28px)/2) 12px}.dcu-brand{border:0;background:transparent;color:inherit;padding:0;display:flex;align-items:center;min-width:0;overflow:hidden}.dcu-brand svg{display:block;width:auto;max-width:100%;height:24px;min-width:0}.dcu-head-actions{display:grid;grid-auto-flow:column;grid-auto-columns:28px;align-items:center;column-gap:8px;height:28px}
/* 学院品牌：顶部徽标 + 「小石工」文字；折叠窄轨只保留徽标（图标化，不重复无障碍名称）。 */.dcu-brand{gap:8px;border-radius:8px;cursor:pointer}
.dcu-brand:focus-visible{outline:2px solid var(--dcu-sidebar-primary);outline-offset:2px}
.dcu-brand img{display:block;flex:none;width:24px;height:24px;object-fit:contain;user-select:none;-webkit-user-drag:none}
.dcu-brand-name{min-width:0;overflow:hidden;color:var(--dcu-sidebar-primary);font-size:15px;font-weight:600;line-height:20px;letter-spacing:.02em;text-overflow:ellipsis;white-space:nowrap}
/* 头部的设置入口：紧跟品牌名，只占一个 28×28 图标位，和右侧两个图标按钮同高。
   槽位里渲染的是宿主的设置触发器（之前底部那份，带文字）；这里把它压成纯图标。 */
.dcu-head-settings{display:flex;align-items:center;justify-content:center;flex:none}
.dcu-head-settings>div{display:contents}
.dcu-head-settings .dcu-settings-trigger{width:28px;min-height:28px;height:28px;padding:0;border-radius:50%;justify-content:center;flex:none}
.dcu-head-settings .dcu-settings-trigger-content{display:flex;grid-template-columns:none;align-items:center;justify-content:center;width:auto;column-gap:0}
/* 只留齿轮：槽位即使收到 wide 也传 false，这里再兜一层，防止以后有人改回去。 */
.dcu-head-settings .dcu-settings-trigger-content>span{display:none}
.dcu-head-settings .dcu-settings-trigger-content svg{width:16px;height:16px}
/* 宿主连接状态指示器原本在底部设置行里；搬到头后它会多占一行，这里保持不侵入布局。 */
.dcu-head-settings [class*="_indicator"]{position:absolute;pointer-events:none;opacity:0}
.dcu-compact-brand{display:grid;place-items:center;width:36px;height:36px;flex:none;margin:2px 0 6px;border-radius:8px}
.dcu-compact-brand img{display:block;width:24px;height:24px;object-fit:contain;user-select:none;-webkit-user-drag:none}
.dcu-icon,.dcu-menu button,.dcu-footer-link{appearance:none;border:0;background:transparent;color:inherit;font:inherit;cursor:pointer}.dcu-icon{display:grid;place-items:center;width:36px;height:36px;border-radius:8px;color:var(--dcu-sidebar-icon)}.dcu-head .dcu-icon{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;margin:0;padding:0;border-radius:50%;line-height:0}.dcu-head .dcu-icon svg{display:block;width:16px;height:16px}
.dcu-icon:hover,.dcu-menu button:hover:not(:disabled),.dcu-footer-link:hover{background:var(--dcu-sidebar-hover);color:var(--dcu-sidebar-primary)}
.dcu-menu{padding:0 6px 8px;display:grid;gap:2px}.dcu-menu button,.dcu-footer-link{display:grid;grid-template-columns:20px minmax(0,1fr);column-gap:8px;align-items:center;width:100%;min-height:36px;padding:0 4px;border-radius:8px;color:var(--dcu-sidebar-navigation);font-size:14px;line-height:20px;text-align:left;font-weight:400}
.dcu-menu-icon{display:grid;place-items:center start;width:20px;height:20px}.dcu-menu-icon svg,.dcu-footer-link svg{display:block;width:16px;height:16px;color:var(--dcu-sidebar-icon)}.dcu-menu button:disabled{color:var(--dcu-sidebar-secondary);cursor:default;opacity:1}.dcu-menu button:disabled svg{color:var(--dcu-sidebar-secondary)}
/* 激活态与悬停态分离：此前两者共用 hover 色，选中无法与悬停区分；aria-current 也没有任何样式。 */
.dcu-menu button:hover:not(:disabled),.dcu-footer-link:hover{background:var(--dcu-sidebar-hover)}
.dcu-menu button[aria-current="page"]{background:var(--dcu-sidebar-selected);color:var(--dcu-sidebar-brand-strong);font-weight:600;box-shadow:inset 2px 0 0 var(--dcu-sidebar-brand)}
.dcu-menu button[aria-current="page"] svg{color:var(--dcu-sidebar-brand-strong)}
.dcu-menu button:focus-visible,.dcu-footer-link:focus-visible,.dcu-icon:focus-visible{outline:2px solid var(--dcu-sidebar-brand-strong);outline-offset:2px}
.dcu-extensions-group{display:grid}.dcu-extension-leading{position:relative;display:block;width:16px;height:16px}.dcu-extension-leading svg{position:absolute;inset:0;transition:opacity 140ms ease-out,transform 220ms cubic-bezier(.16,1,.3,1)}.dcu-extension-default-icon{opacity:1}.dcu-extension-state-arrow{opacity:0;transform:rotate(0)}.dcu-extensions-group:hover .dcu-extension-default-icon,.dcu-extensions-toggle:focus-visible .dcu-extension-default-icon{opacity:0}.dcu-extensions-group:hover .dcu-extension-state-arrow,.dcu-extensions-toggle:focus-visible .dcu-extension-state-arrow{opacity:1}.dcu-extensions-toggle[aria-expanded=true] .dcu-extension-state-arrow{transform:rotate(90deg)}.dcu-extension-panel{display:grid;grid-template-rows:1fr;opacity:1;transition:grid-template-rows 220ms cubic-bezier(.16,1,.3,1),opacity 160ms ease-out}.dcu-extension-panel[data-open=false]{grid-template-rows:0fr;opacity:0;pointer-events:none}.dcu-extension-panel-inner{position:relative;min-height:0;overflow:hidden}.dcu-extension-items{position:relative;display:grid;gap:1px;margin:1px 0 4px 28px}.dcu-extension-items::before{content:"";position:absolute;left:-16px;top:0;bottom:4px;width:1px;background:var(--dcu-sidebar-border)}.dcu-extension-items button{grid-template-columns:20px minmax(0,1fr);min-height:32px;color:var(--dcu-sidebar-secondary);font-size:13px;font-weight:400}
/* 教师/学生分组先占位：空分组隐藏树线，只留一行提示，避免看起来像加载失败。 */
.dcu-extension-items[data-empty=true]{margin-bottom:2px}.dcu-extension-items[data-empty=true]::before{display:none}.dcu-extension-empty{margin:0;padding:2px 4px;color:var(--dcu-sidebar-tertiary);font-size:12px;line-height:16px}
.dcu-workspaces{display:flex;min-height:0;flex:1;flex-direction:column;margin-top:2px;padding-top:8px;border-top:1px solid var(--dcu-sidebar-border)}.dcu-workspaces.dcu-workspaces-tabs{padding-top:0;border-top:0}.dcu-im-tabs{display:flex;margin:2px 8px 8px;padding:0}.dcu-im-tabs .dcu-im-segmented-tabs{width:100%;background:color-mix(in srgb,var(--dcu-sidebar-primary) 3%,transparent)!important;border-radius:8px!important;border:0.5px solid var(--dcu-sidebar-border)!important;box-sizing:border-box;padding:2px!important}.dcu-im-tabs .dcu-im-segmented-tabs>span{inset:2px auto 2px 2px!important;border-radius:6px!important;border:0.5px solid color-mix(in srgb,var(--dcu-sidebar-primary) 12%,transparent)!important;background:color-mix(in srgb,var(--dcu-sidebar-primary) 8%,transparent)!important;box-shadow:none!important}.dcu-im-tabs .dcu-im-segmented-tabs [role=tab]{display:inline-flex!important;align-items:center!important;justify-content:center!important;gap:5px!important;width:100%!important;height:26px!important;padding:0 6px!important;font-size:13px!important;line-height:18px!important;border-radius:6px!important;color:var(--dcu-sidebar-secondary);text-align:center!important}.dcu-im-tabs .dcu-im-segmented-tabs [role=tab]>*{display:inline-flex!important;align-items:center!important;justify-content:center!important}.dcu-im-tabs .dcu-im-segmented-tabs [role=tab]:hover{color:var(--dcu-sidebar-primary)}.dcu-im-tabs .dcu-im-segmented-tabs [role=tab][aria-selected=true]{color:var(--dcu-sidebar-primary)!important;font-weight:600}.dcu-native-workspaces{display:flex;min-height:0;flex:1}.dcu-native-workspaces>*{min-width:0;flex:1}.dcu-native-workspaces .ima-tabs,.dcu-native-workspaces [role=tablist]:not(.dcu-schedule-segmented-tabs){display:none!important}.dcu-schedule-browser{display:flex;min-height:0;flex:1;flex-direction:column}.dcu-native-workspaces .dcu-schedule-views{display:flex!important;flex:none;margin:2px 8px 8px;padding:0}.dcu-native-workspaces .dcu-schedule-views [role=tablist],.dcu-schedule-views .dcu-schedule-segmented-tabs{display:grid!important;width:100%;margin:0!important;padding:2px!important;background:color-mix(in srgb,var(--dcu-sidebar-primary) 3%,transparent)!important;border-radius:8px!important;border:0.5px solid var(--dcu-sidebar-border)!important;box-sizing:border-box}.dcu-schedule-views .dcu-schedule-segmented-tabs>span{inset:2px auto 2px 2px!important;border-radius:6px!important;border:0.5px solid color-mix(in srgb,var(--dcu-sidebar-primary) 12%,transparent)!important;background:color-mix(in srgb,var(--dcu-sidebar-primary) 8%,transparent)!important;box-shadow:none!important}.dcu-schedule-views .dcu-schedule-segmented-tabs [role=tab]{display:inline-flex!important;align-items:center!important;justify-content:center!important;gap:5px!important;width:100%!important;height:26px!important;padding:0 6px!important;font-size:13px!important;line-height:18px!important;border-radius:6px!important;color:var(--dcu-sidebar-secondary);font-weight:500;text-align:center!important}.dcu-schedule-views .dcu-schedule-segmented-tabs [role=tab]>*{display:inline-flex!important;align-items:center!important;justify-content:center!important}.dcu-schedule-views .dcu-schedule-segmented-tabs [role=tab]:hover{color:var(--dcu-sidebar-primary)}.dcu-schedule-views .dcu-schedule-segmented-tabs [role=tab][aria-selected=true]{color:var(--dcu-sidebar-primary)!important;font-weight:600}.dcu-schedule-pane{display:flex;min-height:0;flex:1}.dcu-schedule-pane>*{min-width:0;flex:1}.dcu-schedule-pane>[data-slot="sidebar.schedule"]{display:flex!important;width:100%;min-width:0;flex:1}.dcu-schedule-pane .dsh-st-rail{width:100%;min-width:0;padding:0;scrollbar-gutter:auto}.dcu-schedule-pane .dsh-st-overview{padding:2px 8px 14px;scrollbar-gutter:auto}.dcu-foot{display:grid;width:100%;gap:4px;padding:8px 6px 12px;border-top:1px solid var(--dcu-sidebar-border);transition:opacity 500ms cubic-bezier(.16,1,.3,1),transform 500ms cubic-bezier(.16,1,.3,1)}.dcu-root.dcu-collapsing>.dcu-foot{opacity:0;transform:translateX(-4px);pointer-events:none}.dcu-footer-actions:empty,.dcu-settings-seat:empty{display:none}.dcu-settings-seat>[data-dcu-settings-trigger]{width:100%;min-height:36px;padding-left:4px!important;color:var(--dcu-sidebar-navigation);font:14px/20px var(--dsw-font-family);font-weight:400}.dcu-compact{width:100%;align-items:flex-start;overflow:hidden;padding:calc((var(--dcu-header-height,34px) - 28px)/2) 0 8px}.dcu-compact-nav{display:flex;flex:1;min-height:0;flex-direction:column;align-items:center;gap:2px;overflow:auto;padding:6px 0}.dcu-compact .dcu-icon{width:36px;height:36px;flex:none}.dcu-compact .dcu-foot{width:36px;margin-top:auto;margin-left:10px;padding:8px 0;border-top:0}.dcu-compact .dcu-settings-seat{width:36px;overflow:hidden}.dcu-compact .dcu-settings-seat>[data-dcu-settings-trigger]{display:grid;place-items:center;width:36px;min-height:36px;padding:0!important;font-size:0!important;line-height:0}.dcu-compact .dcu-settings-seat>[data-dcu-settings-trigger] svg{width:16px;height:16px}.dcu-compact .dcu-footer-link{display:flex;justify-content:center;width:36px;padding:0;font-size:0}.dcu-compact .dcu-footer-link svg{width:16px;height:16px}
.dcu-settings-seat [data-slot="settings.trigger"]{color:var(--dcu-sidebar-navigation)}
.dcu-settings-seat [data-slot="settings.trigger"]>svg{color:var(--dcu-sidebar-icon)}
/* 宿主列负责缩放，宽态内容保持展开宽度，避免中文竖排与工作区逐帧重排。 */
.dcu-expanded-shell,.dcu-root:not(.dcu-compact)>.dcu-foot{width:var(--dcu-sidebar-expanded-width,240px);flex-shrink:0}
/* 宿主的「更多」头像菜单保持可见。
   以前未登录时会把它隐藏、改由本插件直出一排「登录 / 设置 / 意见反馈」；
   现在那排只剩「登录」且已由 LoginHubButton 接管，设置与意见反馈交还宿主 —— 
   所以这里**不能**再写隐藏它的规则，否则底部会少两个入口。 */
/* 未登录的一排动作按钮：登录、设置、意见反馈。 */
.dcu-account-actions{display:grid;grid-auto-flow:column;grid-auto-columns:minmax(0,1fr);gap:4px;margin:0 10px 8px}
.dcu-account-action{display:inline-flex;align-items:center;justify-content:center;gap:3px;min-width:0;height:30px;padding:0 2px;border:1px solid var(--dcu-sidebar-border);border-radius:8px;background:transparent;color:var(--dcu-sidebar-navigation);font:inherit;font-size:12px;line-height:18px;font-weight:400;cursor:pointer;white-space:nowrap;transition:background 140ms ease-out,color 140ms ease-out,border-color 140ms ease-out}
.dcu-account-action:hover{background:var(--dcu-sidebar-hover);color:var(--dcu-sidebar-primary)}
.dcu-account-action:focus-visible{outline:2px solid var(--dcu-sidebar-primary);outline-offset:1px}
.dcu-account-action svg{flex:none;width:15px;height:15px;color:var(--dcu-sidebar-icon)}
.dcu-account-action span{min-width:0;white-space:nowrap}
/* 统一登录按钮：宽态一行（图标 + 「登录」 + 三盏状态灯）。
   三盏灯位置固定对应 DeepSeek / 易班 / 教务，绿=已登录、黄=过期、红=未登录；
   数字角标已被灯取代 —— 数字只知道「几个」，灯能看出「哪个」。 */
.dcu-login-hub-entry{display:flex;align-items:center;gap:7px;width:calc(100% - 20px);margin:0 10px 8px;height:30px;padding:0 9px;box-sizing:border-box;border:1px solid var(--dcu-sidebar-border);border-radius:8px;background:transparent;color:var(--dcu-sidebar-navigation);font:inherit;font-size:12px;line-height:18px;cursor:pointer;transition:background 140ms ease-out,color 140ms ease-out,border-color 140ms ease-out}
.dcu-login-hub-entry:hover{background:var(--dcu-sidebar-hover);color:var(--dcu-sidebar-primary)}
.dcu-login-hub-entry:focus-visible{outline:2px solid var(--dcu-sidebar-primary);outline-offset:1px}
.dcu-login-hub-entry svg{flex:none;width:15px;height:15px;color:var(--dcu-sidebar-icon)}
.dcu-login-hub-entry>span:first-of-type{min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
/* 三盏灯：靠右排列，间距 5px，直径 7px。 */
.dcu-login-lights{margin-left:auto;flex:none;display:inline-flex;align-items:center;gap:5px}
.dcu-login-light{width:7px;height:7px;border-radius:50%;flex:none;background:#d93a3a;box-shadow:0 0 0 1px color-mix(in srgb,currentColor 18%,transparent)}
.dcu-login-light[data-light=in]{background:#12a150}
.dcu-login-light[data-light=expired]{background:#e0a02c}
.dcu-login-light[data-light=out]{background:#d93a3a}
body[data-ds-dark-theme] .dcu-login-light[data-light=in]{background:#3fce7c}
body[data-ds-dark-theme] .dcu-login-light[data-light=expired]{background:#e5b23c}
body[data-ds-dark-theme] .dcu-login-light[data-light=out]{background:#ff6b6b}
.dcu-compact-login{position:relative;display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;flex:none;margin:0;padding:0;border:0;border-radius:50%;background:transparent;color:var(--dcu-sidebar-navigation);cursor:pointer}
.dcu-compact-login:hover{background:var(--dcu-sidebar-hover);color:var(--dcu-sidebar-primary)}
.dcu-compact-login:focus-visible{outline:2px solid var(--dcu-sidebar-primary);outline-offset:1px}
.dcu-compact-login svg{width:16px;height:16px;color:var(--dcu-sidebar-icon)}
/* 窄轨：横向放不下「图标 + 三盏灯」，改成竖排三盏灯（占一列，高约 28px）。
   点这里同样打开统一弹窗，灯的顺序与宽态、与弹窗选项卡都一致。 */
.dcu-compact-login-stack{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px}
.dcu-compact-login-stack .dcu-login-light{width:6px;height:6px}
/* 余额卡片：头像上方、玻璃透明外框。标签一行，金额独占一行、加大字号并居中。 */
.dcu-balance{display:flex;flex-direction:column;align-items:center;gap:2px;margin:0 10px 8px;padding:8px 10px;border:1px solid color-mix(in srgb,var(--dcu-sidebar-primary) 14%,transparent);border-radius:10px;background:color-mix(in srgb,var(--dcu-sidebar-background) 42%,transparent);-webkit-backdrop-filter:blur(12px) saturate(1.6);backdrop-filter:blur(12px) saturate(1.6);box-shadow:inset 0 1px 0 rgba(255,255,255,.22),0 1px 2px rgba(31,39,36,.05);font-size:12px;line-height:18px;letter-spacing:.01em;text-align:center}
body[data-ds-dark-theme] .dcu-balance{border-color:rgba(255,255,255,.12);background:rgba(255,255,255,.05);box-shadow:inset 0 1px 0 rgba(255,255,255,.07),0 1px 2px rgba(0,0,0,.28)}
.dcu-balance-label{color:var(--dcu-sidebar-secondary);font-weight:400;font-size:12px;line-height:18px}
.dcu-balance-amount{display:block;width:100%;font-size:18px;line-height:26px;font-weight:600;font-variant-numeric:tabular-nums;white-space:nowrap;text-align:center}
.dcu-balance-amount[data-tone=green]{color:#12a150}
.dcu-balance-amount[data-tone=yellow]{color:#c08a00}
.dcu-balance-amount[data-tone=red]{color:#d93a3a}
.dcu-balance-amount[data-tone=gray]{color:var(--dcu-sidebar-tertiary,#5b6961)}
body[data-ds-dark-theme] .dcu-balance-amount[data-tone=green]{color:#3fce7c}
body[data-ds-dark-theme] .dcu-balance-amount[data-tone=yellow]{color:#e5b23c}
body[data-ds-dark-theme] .dcu-balance-amount[data-tone=red]{color:#ff6b6b}
.dcu-balance-pending{color:var(--dcu-sidebar-tertiary,#5b6961);font-weight:400}
@supports not ((backdrop-filter:blur(1px)) or (-webkit-backdrop-filter:blur(1px))){.dcu-balance{background:color-mix(in srgb,var(--dcu-sidebar-background) 92%,transparent)}body[data-ds-dark-theme] .dcu-balance{background:rgba(255,255,255,.08)}}
/* 对齐 Codex 的半秒布局节奏；显式声明避免依赖宿主主题的动画 token。 */
.dcu-root{position:relative}
.dcu-root.dcu-collapsing .dcu-compact-shell{position:absolute;left:0;top:calc(var(--dcu-sidebar-top-clearance,0px) + (var(--dcu-header-height,34px) - 28px)/2);bottom:8px;display:flex;flex-direction:column;align-items:center;animation:dcu-sidebar-compact-in 500ms cubic-bezier(.16,1,.3,1)}
.dcu-root.dcu-collapsing .dcu-compact-shell .dcu-icon{width:36px;height:36px;flex:none}.dcu-root .dcu-compact-shell>.dcu-icon,.dcu-root.dcu-collapsing .dcu-compact-shell>.dcu-icon{width:28px;height:28px;flex:none;margin:0;padding:0;border-radius:50%}
/* 收尾仅移除宽态层，窄轨不重复淡入，否则会在半秒处闪烁。 */
.dcu-root.dcu-compact .dcu-compact-shell{animation:none}
/* 原生交通灯覆盖网页顶部；宽态、窄轨和动画层共用宿主安全区，保持页脚在窗口内。 */
.dcu-root{--dcu-sidebar-top-clearance:0px}
html[data-platform=darwin]:not([data-fullscreen]) .dcu-root{--dcu-sidebar-top-clearance:var(--dsh-frame-top-clearance,48px);padding-top:var(--dcu-sidebar-top-clearance)}
html[data-platform=darwin]:not([data-fullscreen]) .dcu-root.dcu-compact{padding-top:calc(var(--dcu-sidebar-top-clearance) + (var(--dcu-header-height,34px) - 28px)/2)}
[data-dcu-codex-sidebar-initialized]{transition:grid-template-columns 500ms cubic-bezier(.16,1,.3,1)}
/* dsh-better-sidebar 的 #root 布局规则会覆盖 transition 简写；合并两侧过渡而非只争抢左栏。 */
#root [data-dcu-codex-sidebar-initialized]:not([data-dragging]){transition:grid-template-columns 500ms cubic-bezier(.16,1,.3,1),padding-right var(--ds-transition-duration-slow,.3s) var(--ds-ease-in-out,cubic-bezier(.4,0,.2,1))}
#root [data-dcu-codex-sidebar-initialized][data-dragging]{transition:none}
[data-dcu-codex-sidebar-initialized] [data-side="sidebar"]{transition:left 500ms cubic-bezier(.16,1,.3,1)}
[data-dcu-codex-sidebar-initialized][data-dragging],[data-dcu-codex-sidebar-initialized][data-dragging] [data-side="sidebar"]{transition:none}
@media (prefers-reduced-motion:reduce){[data-dcu-codex-sidebar-initialized],[data-dcu-codex-sidebar-initialized] [data-side="sidebar"],#root [data-dcu-codex-sidebar-initialized]:not([data-dragging]){transition:none}.dcu-root.dcu-collapsing .dcu-compact-shell{animation:none}}
.dcu-native-workspaces{flex-direction:column}.dcu-native-workspaces>[data-mcp-connector-top-mount=true]{flex:none}.dcu-root .mcpConnectorLauncher,.dcu-root [data-mcp-connector-top-mount=true]{display:none!important}
.dcu-dependency-notice{margin:0 10px 8px;border:1px solid var(--dcu-sidebar-border);border-radius:8px;padding:8px;color:var(--dcu-sidebar-secondary);font-size:12px;line-height:18px}
.dcu-search-scrim{position:fixed;z-index:10020;inset:0;display:flex;justify-content:center;align-items:flex-start;padding:72px 20px;background:color-mix(in srgb,#000 60%,transparent);animation:dcu-search-scrim-in 140ms ease-out}.dcu-search-dialog{width:min(560px,100%);max-height:min(640px,calc(100vh - 120px));overflow:auto;border:1px solid var(--dcu-sidebar-border);border-radius:16px;padding:10px;background:#ffffff;box-shadow:0 16px 40px rgba(0,0,0,.24);animation:dcu-search-dialog-in 180ms cubic-bezier(.16,1,.3,1)}body[data-ds-dark-theme] .dcu-search-dialog{background:#232323;border-color:rgba(255,255,255,.08);box-shadow:0 16px 40px rgba(0,0,0,.45)}@keyframes dcu-search-scrim-in{from{opacity:0}to{opacity:1}}@keyframes dcu-search-dialog-in{from{opacity:0;transform:translateY(-6px) scale(.985)}to{opacity:1}}.dcu-search-input{margin-bottom:8px}.dcu-search-section{padding:6px 0}.dcu-search-title{padding:0 8px 4px;color:var(--dcu-sidebar-tertiary);font-size:12px;font-weight:600}.dcu-search-row{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:12px;width:100%;min-height:34px;border:0;border-radius:8px;padding:6px 8px;background:transparent;color:var(--dcu-sidebar-primary);font:inherit;text-align:left;cursor:pointer}.dcu-search-row:hover,.dcu-search-row[data-active=true]{background:var(--dcu-sidebar-hover)}.dcu-search-main{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.dcu-search-detail{max-width:160px;overflow:hidden;color:var(--dcu-sidebar-tertiary);font-size:12px;text-overflow:ellipsis;white-space:nowrap}.dcu-search-empty{padding:18px 8px;color:var(--dcu-sidebar-tertiary);font-size:13px}@media (prefers-reduced-motion:reduce){.dcu-expanded-shell,.dcu-root.dcu-compact .dcu-compact-shell,.dcu-foot,.dcu-search-scrim,.dcu-search-dialog,.dcu-extension-panel,.dcu-extension-leading svg{animation:none;transition:none}}
[data-conversation-scroll]{--dsh-composer-card-max-width:calc(var(--dsh-chat-content-width) + 32px);--dsh-composer-side-clearance:24px;--dcu-composer-bg:var(--dsw-specific-input-major,#fff);--dcu-composer-shadow:0 0 0 1px #0000000a,0 2px 8px #0000000a,0 4px 80px 8px #00000006}
body[data-ds-dark-theme] [data-conversation-scroll]{--dcu-composer-bg:var(--dsw-alias-bg-layer-2,#242424);--dcu-composer-shadow:inset 0 0 1px #fff3}
[data-conversation-scroll] [data-composer-card]{padding-top:8px;gap:4px;border:0;border-radius:20px;background:var(--dcu-composer-bg);box-shadow:var(--dcu-composer-shadow)}
/* 官方附件轨道用 -6px 抵消 12px 行间距；本皮肤为 4px，改为 +2px 保留附件到正文的 6px。 */
[data-conversation-scroll] [data-composer-card]>[data-slot="conversation.input.attachments"]>:is([class$="_rail"],[class*="_rail_"]){margin-bottom:2px}
[data-conversation-scroll] [data-input-mirror]{min-height:44px}
[data-conversation-scroll] [data-composer-card] [data-input-scroll]{margin-right:0}
[data-conversation-scroll] [data-input-scroll] [data-lexical-editor=true]{min-height:44px;padding:0 12px}
[data-conversation-scroll] [data-composer-placeholder]{inset:0 12px auto}
[data-conversation-scroll] [data-composer-card]>[data-input-scroll]+div{padding:0 8px 8px;gap:5px}
[data-conversation-scroll] [data-composer-card]>[data-input-scroll]+div>div{gap:4px}
[data-conversation-scroll] [data-composer-card]>[data-input-scroll]+div>div>div{gap:4px}
[data-conversation-scroll] [data-composer-card]>[data-input-scroll]+div :is(button,select):not([role]){min-height:28px;height:28px}
/* 保留 Codex 黑白发送键；使用独立主题颜色，避免壁纸的透明表面令牌影响 currentColor 箭头。 */
[data-conversation-scroll] [data-composer-card]>[data-input-scroll]+div button[class$=_primary]{width:28px;transform:none;background:#0f1115;color:#fff}
[data-conversation-scroll] [data-composer-card]>[data-input-scroll]+div button[class$=_primary]:hover:not(:disabled){background:#40434a}
body[data-ds-dark-theme] [data-conversation-scroll] [data-composer-card]>[data-input-scroll]+div button[class$=_primary]{background:#fff;color:#0f1115}
body[data-ds-dark-theme] [data-conversation-scroll] [data-composer-card]>[data-input-scroll]+div button[class$=_primary]:hover:not(:disabled){background:#d5d7dc}
[data-conversation-scroll] [data-composer-card]>[data-input-scroll]+div :is(button,select):focus-visible{outline:2px solid var(--dsw-alias-label-secondary);outline-offset:2px}
@supports(corner-shape:superellipse(1.5)){[data-conversation-scroll] [data-composer-card]{border-radius:25px;corner-shape:superellipse(1.5)}}
@media(max-width:639px){[data-conversation-scroll]{--dcu-composer-shadow:0 0 0 1px #0000000a,0 2px 8px #0000000a,0 4px 40px 8px #00000006}}
@media(forced-colors:active){[data-conversation-scroll] [data-composer-card]{outline:1px solid CanvasText}}
html[data-dcu-official-turn-navigator-supported=true] .dcu-turn-navigator,html:has([data-dcu-official-turn-navigator]) .dcu-turn-navigator{display:none}
/* 输入区把 clearance 设成 24px 后，旧镜像公式会变成 -28px，整条导航滑进侧栏。至少留 12px，贴在会话列内侧。 */
[data-dcu-official-turn-navigator]{right:auto!important;left:max(12px,calc(12px - (var(--dsh-composer-side-clearance) + 16px)))!important}
/* 左移后的预览朝聊天内容区展开，外观和动画继续使用宿主规则。 */
[data-dcu-official-turn-navigator] [role=tooltip]{right:auto!important;left:calc(100% + 10px)!important}
`

function MenuIcon({ children }: { children: ReactNode }) { return <span className="dcu-menu-icon">{children}</span> }
function ScheduleIcon() {
  return <svg viewBox="0 0 16 16" width={16} height={16} fill="none" aria-hidden="true"><path fill="currentColor" d="M8 1.15A6.85 6.85 0 1 0 8 14.85 6.85 6.85 0 0 0 8 1.15Zm0 1.4a5.45 5.45 0 1 1 0 10.9 5.45 5.45 0 0 1 0-10.9Z" /><path fill="currentColor" d="M8.62 4.35H7.28v4.2l3.02 1.78.67-1.13-2.35-1.39V4.35Z" /></svg>
}
function ImAssistantIcon() {
  return <svg viewBox="0 0 16 16" width={16} height={16} fill="none" aria-hidden="true"><path fill="currentColor" d="M2.15 2.9h11.7v8.2H6.42L2.15 13.85V2.9Zm1.4 1.4v6.62l1.78-1.12h7.12V4.3H3.55Z" /></svg>
}

type SearchEntry = SidebarSearchItem & {
  readonly group: 'sessions' | 'settings' | 'actions'
  readonly detail?: string
  readonly run: () => void
}

type SidebarSearchHandle = { open: () => void }

type SidebarSearchProps = Pick<CodexSidebarProps, 'openSession' | 'startSession' | 't' | 'useSessions' | 'useWorkspaces'> & {
  imSettingsAvailable: boolean
  settingsSeat: RefObject<HTMLDivElement>
}

/** 搜索状态与大侧栏隔离：输入、悬停和开关弹窗都不能让工作区树跟着重渲染。 */
const SidebarSearch = forwardRef<SidebarSearchHandle, SidebarSearchProps>(function SidebarSearch(
  { imSettingsAvailable, openSession, startSession, t, useSessions, useWorkspaces, settingsSeat },
  ref,
) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const deferredQuery = useDeferredValue(query)
  const sessions = useSessions(state => state)
  const workspaces = useWorkspaces(state => state)

  const close = useCallback((): void => {
    setOpen(false)
    setQuery('')
    setActiveIndex(0)
  }, [])
  useImperativeHandle(ref, () => ({ open: () => { setOpen(true) } }), [])

  const selectSection = useCallback((label: string): void => {
    openSettingsSection(settingsSeat.current, label)
  }, [settingsSeat])
  const selectExternalSection = useCallback((label: string | readonly string[]): void => {
    openSettingsSection(settingsSeat.current, label, () => { selectSection(t('about.nav')) })
  }, [selectSection, settingsSeat, t])
  const openImSettings = useCallback((): void => {
    routeOptionalSettingsSection(
      imSettingsAvailable,
      () => { selectExternalSection([t('sidebar.imSettings'), 'IM助理']) },
      () => { selectSection(t('about.nav')) },
    )
  }, [imSettingsAvailable, selectExternalSection, selectSection, t])
  const openSettings = useCallback((): void => {
    openSettingsRoot(settingsSeat.current)
  }, [settingsSeat])

  const entries = useMemo<SearchEntry[]>(() => {
    const archived = new Set(workspaces.archivedSessionIds)
    const workspaceTitles = new Map(workspaces.items.flatMap(workspace => workspace.sessionIds.map(sessionId => [String(sessionId), workspace.title])))
    const sessionEntries = sessions.ids
      .map(id => sessions.byId[id])
      .filter((session): session is NonNullable<typeof session> => session !== undefined && !archived.has(session.id) && isTaskSession(session))
      .sort((left, right) => right.updatedAt - left.updatedAt)
      .map(session => ({ id: `session:${session.id}`, group: 'sessions' as const, label: session.displayTitle, keywords: `${session.cwd ?? ''} ${session.id}`, detail: workspaceTitles.get(String(session.id)) ?? session.cwd, run: () => { close(); openSession(session.id) } }))
    const settingEntries: SearchEntry[] = [
      { id: 'settings:root', group: 'settings', label: t('search.settings'), keywords: t('search.settings'), run: () => { close(); openSettings() } },
      { id: 'settings:experts', group: 'settings', label: t('sidebar.experts'), keywords: t('search.settings'), run: () => { close(); selectExternalSection(t('sidebar.experts')) } },
      { id: 'settings:skills', group: 'settings', label: t('sidebar.skills'), keywords: t('search.settings'), run: () => { close(); selectExternalSection(t('sidebar.skills')) } },
      { id: 'settings:plugin-config', group: 'settings', label: t('settings.pluginConfig'), keywords: t('search.settings'), run: () => { close(); openSettingsSection(settingsSeat.current, t('settings.pluginConfig')) } },
      { id: 'settings:connectors', group: 'settings', label: t('sidebar.connectors'), keywords: t('search.settings'), run: () => { close(); selectSection(t('sidebar.connectors')) } },
      { id: 'settings:schedule', group: 'settings', label: t('sidebar.schedule'), keywords: t('search.settings'), run: () => { close(); selectExternalSection(t('sidebar.schedule')) } },
      { id: 'settings:assistant', group: 'settings', label: t('sidebar.assistant'), keywords: t('search.settings'), run: () => { close(); openImSettings() } },
      { id: 'settings:about', group: 'settings', label: t('about.nav'), keywords: t('search.settings'), run: () => { close(); selectSection(t('about.nav')) } },
    ]
    return [...sessionEntries, ...settingEntries, { id: 'action:new', group: 'actions', label: t('sidebar.newTask'), keywords: t('search.actions'), run: () => { close(); startSession() } }]
  }, [close, openImSettings, openSession, openSettings, selectExternalSection, selectSection, sessions.byId, sessions.ids, startSession, t, workspaces.archivedSessionIds, workspaces.items])
  const results = useMemo(() => filterSidebarSearchItems(entries, deferredQuery).slice(0, 12), [deferredQuery, entries])

  useEffect(() => { setActiveIndex(0) }, [query, open])
  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') { event.preventDefault(); close(); return }
      if (event.key === 'ArrowDown') { event.preventDefault(); setActiveIndex(index => Math.min(index + 1, Math.max(0, results.length - 1))); return }
      if (event.key === 'ArrowUp') { event.preventDefault(); setActiveIndex(index => Math.max(index - 1, 0)); return }
      if (event.key === 'Enter') { const entry = results[activeIndex]; if (entry !== undefined) { event.preventDefault(); entry.run() } }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => { window.removeEventListener('keydown', onKeyDown) }
  }, [activeIndex, close, open, results])

  if (!open) return null
  return <div className="dcu-search-scrim" onMouseDown={(event) => { if (event.target === event.currentTarget) close() }}><section className="dcu-search-dialog" role="dialog" aria-modal="true" aria-label={t('sidebar.search')}><div className="dcu-search-input"><Input autoFocus icon={<IconSearchOutlineMedium size={16} />} value={query} placeholder={t('search.placeholder')} onChange={event => { setQuery(event.target.value) }} /></div>{results.length === 0 ? <div className="dcu-search-empty">{t('search.empty')}</div> : (['sessions', 'settings', 'actions'] as const).map(group => { const grouped = results.filter(entry => entry.group === group); if (grouped.length === 0) return null; return <section className="dcu-search-section" key={group}><div className="dcu-search-title">{t(`search.${group}`)}</div>{grouped.map(entry => { const index = results.indexOf(entry); return <button type="button" className="dcu-search-row" data-active={index === activeIndex} key={entry.id} onMouseEnter={() => { setActiveIndex(index) }} onClick={entry.run}><span className="dcu-search-main">{entry.label}</span>{entry.detail !== undefined && <span className="dcu-search-detail">{entry.detail}</span>}</button> })}</section> })}</section></div>
})

/** Codex 风格的 DSH 侧栏，只替换导航外观，项目浏览和设置仍由 DSH 官方组件提供。 */
export function CodexSidebar({ workspaceShortcuts, navigationHistory, globalPanels, footerActions, selectPanel, usePanelInfo = useLegacyPanelInfo, collapsed, width, openSession, startSession, toggleSidebar, archiveSession, canDeleteSession, deleteSession, forkSession, moveSession, renameSession, openPath, companionSlots, accountRemote, renderSlot, t, useSessions, useSessionPendingInteraction, useSessionStatus, useWorkspaces, prefillNewConversation, newConversationDraft , launchExpertSession}: CodexSidebarProps) {
  const panels = useSyncExternalStore(globalPanels?.subscribe ?? subscribeEmptyCompanionTabs, globalPanels?.getSnapshot ?? getEmptyPanels, globalPanels?.getSnapshot ?? getEmptyPanels)
  /*
   * 「自动化任务」从「通用功能」里独立出来，单独做成顶层菜单项。
   * 其余插件面板仍留在通用功能分组下面。
   */
  const automationPanels = [...panels].filter(panel => AUTOMATION_PANEL_IDS.has(panel.id)).sort((left, right) => left.order - right.order)
  const extensionPanels = [...panels].filter(panel => !AUTOMATION_PANEL_IDS.has(panel.id)).sort((left, right) => left.order - right.order)
  const visibleFooterActions = useSyncExternalStore(footerActions?.subscribe ?? subscribeEmptyCompanionTabs, footerActions?.getSnapshot ?? getEmptyFooterActions, footerActions?.getSnapshot ?? getEmptyFooterActions)
  /*
   * 小石工账号身份：决定「账号管理」这一项要不要出现在菜单里。
   *
   * **必须挂在组件顶层**，不能写在下面 `STUDENT_MENU_ENTRIES` 那个数组里 ——
   * 那个数组的初始化代码在渲染期执行，写在那儿等于每次渲染都新订阅一次，
   * 侧栏会被反复重渲染（footer 的 renderSlot 调用次数会暴涨，测试会炸）。
   */
  const isXsgAdmin = useXiaoshigongRole() === 'admin'
  const activePanelId = usePanelInfo(info => info.activePanelId)
  const panelActive = activePanelId !== null && activePanelId !== ''
  const compact = collapsed || width < 80
  const [visualCompact, setVisualCompact] = useState(compact)
  const [collapsing, setCollapsing] = useState(false)
  const settingsSeat = useRef<HTMLDivElement>(null)
  const search = useRef<SidebarSearchHandle>(null)
  const openSearch = (): void => {
    workspaceShortcuts?.getSnapshot().bindings?.closeAddWorkspace()
    search.current?.open()
  }
  const toggleSidebarRef = useRef(toggleSidebar)
  /** selectPanel 放进 ref：菜单回调不随 props 变化重建，避免子项数组每次重渲染。 */
  const selectPanelRef = useRef(selectPanel)
  selectPanelRef.current = selectPanel
  toggleSidebarRef.current = toggleSidebar
  const expandSidebar = useCallback((): void => { toggleSidebarRef.current() }, [])
  /*
   * 登录中心的启动接线：
   *   1. 首次挂载后查一次三个系统的登录态（串行、带缓存，见 login-hub.ts）。
   *   2. 观察宿主 DeepSeek 登录态：宿主自己的 OAuth 走完没有任何回调，
   *      DOM 上那个 data-signed-out 消失是唯一可用的信号。
   *   3. 启动后**第一次进入工作台**时，只要还有没登录的系统就自动弹一次。
   *      整个运行周期只弹这一次：用户关掉之后不再骚扰，改成靠按钮角标提示。
   */
  const autoOpenArmed = claimAutoOpen
  useEffect(() => {
    ensureLoginStatusLoaded()
    const off = observeHostSignIn()
    autoOpenArmed()
    void refreshLoginStatus().then(next => {
      // 用完名额才判断：否则三个都登录着也会白白占掉这次机会。
      if (signedOutServices(next).length > 0) openLoginHub()
    })
    return off
  }, [autoOpenArmed])
  const [openGroup, setOpenGroup] = useState<SidebarGroupId | null>(() => readSidebarGroupOpen(SIDEBAR_GROUP_IDS))
  /** 手风琴：点已展开的分组会收起，点另一个分组会先收起原来那个。 */
  const toggleGroup = useCallback((id: SidebarGroupId): void => {
    setOpenGroup(current => {
      const next = current === id ? null : id
      writeSidebarGroupOpen(next)
      return next
    })
  }, [])
  const [imTab, setImTab] = useState<'tasks' | 'channels' | 'schedule'>('tasks')
  /** 登录用户名称，用于表头「{name}的课表」；未登录时退回通用标题。 */
  const [accountName, setAccountName] = useState<string | undefined>(undefined)
  useEffect(() => {
    let alive = true
    void fetchAccountName(accountRemote as ProfileRemote | undefined).then(name => { if (alive) setAccountName(name) })
    return () => { alive = false }
  }, [accountRemote])
  const timetableTitle = accountName === undefined
    ? t('timetable.windowTitle')
    : t('timetable.titleOf').replace('{name}', accountName)
  const beginSession = useCallback((workspaceId?: WorkspaceId): void => {
    beginSidebarSession(setImTab, startSession, workspaceId)
  }, [startSession])
  const companionTabs = useSyncExternalStore(
    companionSlots?.subscribe ?? subscribeEmptyCompanionTabs,
    companionSlots?.getSnapshot ?? getEmptyCompanionTabs,
    companionSlots?.getSnapshot ?? getEmptyCompanionTabs,
  )
  const showChannels = companionTabs.channels
  const showSchedule = companionTabs.schedule
  const showCompanionTabs = showChannels || showSchedule
  const imTabItems = useMemo<readonly [SegmentedTab<'tasks' | 'channels' | 'schedule'>, ...SegmentedTab<'tasks' | 'channels' | 'schedule'>[]]>(() => {
    const items: SegmentedTab<'tasks' | 'channels' | 'schedule'>[] = [
      {
        value: 'tasks',
        id: 'dcu-tab-tasks',
        panelId: 'dcu-panel-tasks',
        label: (
          <span style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 5, whiteSpace: 'nowrap' }}>
            <IconFolderCloseMedium size={14} />
            <span>{t('sidebar.tasksTab')}</span>
          </span>
        ),
      },
    ]
    if (showChannels) {
      items.push({
        value: 'channels',
        id: 'dcu-tab-channels',
        panelId: 'dcu-panel-channels',
        label: (
          <span style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 5, whiteSpace: 'nowrap' }}>
            <svg viewBox="0 0 16 16" width={14} height={14} fill="none" aria-hidden="true">
              <path fill="currentColor" d="M2.15 2.9h11.7v8.2H6.42L2.15 13.85V2.9Zm1.4 1.4v6.62l1.78-1.12h7.12V4.3H3.55Z" />
            </svg>
            <span>{t('sidebar.channelsTab')}</span>
          </span>
        ),
      })
    }
    if (showSchedule) {
      items.push({
        value: 'schedule',
        id: 'dcu-tab-schedule',
        panelId: 'dcu-panel-schedule',
        label: (
          <span style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 5, whiteSpace: 'nowrap' }}>
            <ScheduleIcon />
            <span>{t('sidebar.scheduleTab')}</span>
          </span>
        ),
      })
    }
    return items as [SegmentedTab<'tasks' | 'channels' | 'schedule'>, ...SegmentedTab<'tasks' | 'channels' | 'schedule'>[]]
  }, [showChannels, showSchedule, t])
  const selectSection = (label: string): void => { openSettingsSection(settingsSeat.current, label) }
  const selectExternalSection = (label: string | readonly string[]): void => {
    openSettingsSection(settingsSeat.current, label, () => { selectSection(t('about.nav')) })
  }
  const openImSettings = (): void => {
    routeOptionalSettingsSection(
      showChannels,
      () => { selectExternalSection([t('sidebar.imSettings'), 'IM助理']) },
      () => { selectSection(t('about.nav')) },
    )
  }
  useEffect(() => {
    if (imTab === 'channels' && !showChannels) setImTab('tasks')
    if (imTab === 'schedule' && !showSchedule) setImTab('tasks')
  }, [imTab, showChannels, showSchedule])
  /**
   * 打开一个工作台选项卡：登记后把主区域切到工作台。
   * 所有分组的子项共用同一个工作台，不再按分组区分。
   */
  const openWorkspaceTab = useCallback((tab: WorkspaceTab): void => {
    workspaceStore.open(tab)
    selectPanelRef.current?.(WORKSPACE_PANEL_ID)
  }, [])
  /**
   * 「通用功能」的入口。
   *
   * 这些页面本质是宿主设置分区：设置导航里已不再出现它们，
   * 点击后把对应分区搬进工作台内容区（页面上只有这一份实例）。
   * 移除了「定时任务」——它绑定的是已卸载的第三方插件，没有对应界面。
   * 移除了「插件管理」——它复制的是宿主 plugin-manager 的主面板，而本 profile
   * 没有安装该面板（host `plugins` id 不存在），点进去只有空白页；
   * 插件相关操作已由 设置 → 内置插件 承担，无需重复入口。
   * 移除了「技能」「连接器」——用户要求从通用功能里删掉。
   * 这两个分区在设置导航里本来就是隐藏的（见 HIDDEN_SETTINGS_SECTION_IDS），
   * 所以现在没有任何入口，但宿主仍注册它们、程序化跳转仍可用。
   */
  const GENERAL_MENU_ENTRIES: readonly MenuEntry[] = [
    { key: 'experts', label: 'sidebar.experts', icon: <IconUserOutlineMedium size={16} />, run: () => { openWorkspaceTab({ id: 'experts', labelKey: 'sidebar.experts', kind: 'settings', sectionId: 'agency-agents' }) } },
    { key: 'assistant', label: 'sidebar.assistant', icon: <ImAssistantIcon />, run: () => { openWorkspaceTab({ id: 'assistant', labelKey: 'sidebar.assistant', kind: 'settings', sectionId: 'im-assistant' }) } },
  ]
  /**
   * 「教师工作」子项的统一入口守卫。
   *
   * 每个子项在打开前都先确认**它自己声明的**依赖已登录（现在只有教务）：
   * 已登录 → 直接打开；未登录 → Host 用已存凭据自动登录；
   * 还是进不去 → 打开统一登录弹窗并激活教务选项卡，登录成功后用户再点一次即可。
   *
   * 这里不等待用户填完再打开页面，避免弹窗与工作台切换互相打断。
   */
  const guardedRun = useCallback((service: 'jw' | 'yiban', open: () => void) => () => {
    void (async () => {
      try {
        const ready = await requireLogin(service)
        if (ready) open()
      } catch (error) {
        // 守卫自身失败（如 Host 未加载）时仍然打开页面，由页面显示具体错误，
        // 否则用户点了没反应，比看到错误更难排查。
        console.warn('[小石工] 登录检查失败：', error)
        open()
      }
    })()
  }, [])
  /** 教师工作的子菜单。每个子项打开前都要确保教务已登录（见 guardedRun）。 */
  const TEACHER_MENU_ENTRIES: readonly MenuEntry[] = [
    { key: 'timetable', label: 'sidebar.timetable', icon: <TimetableIcon size={16} />, run: guardedRun('jw', () => { openWorkspaceTab({ id: 'timetable', labelKey: 'sidebar.timetable', kind: 'builtin' }) }) },
    // 「教学设计」只收集用户自己填的信息，不读教务数据，因此**不走登录守卫**；
    // 让它先弹登录框只会挡住本来能用的功能。
    { key: 'lesson-design', label: 'sidebar.lessonDesign', icon: <LessonDesignIcon size={16} />, run: () => { openWorkspaceTab({ id: 'lesson-design', labelKey: 'sidebar.lessonDesign', kind: 'builtin' }) } },
    /*
     * 校内问答：用老师**自己的** ima 知识库回答。
     *
     * 不读教务/易班数据，凭证由老师自己填在页面里（存浏览器本地），
     * 所以**不走登录守卫** —— 否则还没登录的新老师连配 Key 都做不了。
     */
    { key: 'campus-qa', label: 'sidebar.campusQa', icon: <CampusQaIcon size={16} />, run: () => { openWorkspaceTab({ id: 'campus-qa', labelKey: 'sidebar.campusQa', kind: 'builtin' }) } },
    /*
     * 继续教育：打开继续教育平台 + 注入辅助脚本。
     *
     * **不走登录守卫**：它不读教务/易班数据，凭证由老师在弹出的
     * 浏览器窗口里自己输 —— 加守卫只会挡住本来能用的功能。
     */
    { key: 'continue-edu', label: 'sidebar.continueEdu', icon: <ContinueEduIcon size={16} />, run: () => { openWorkspaceTab({ id: 'continue-edu', labelKey: 'sidebar.continueEdu', kind: 'builtin' }) } },
    /*
     * 科研绘图：**占位**，点开显示「功能建设中」。
     *
     * 不走登录守卫 —— 画图不读教务/易班数据，加守卫只会挡住
     * 本来能用的功能。将来做出来时把 run 换成真实视图即可，
     * 菜单结构不用再动。
     */
    { key: 'research-drawing', label: 'sidebar.researchDrawing', icon: <ResearchDrawingIcon size={16} />, run: () => { openWorkspaceTab({ id: 'research-drawing', labelKey: 'sidebar.researchDrawing', kind: 'builtin' }) } },
    /*
     * 人培修订：直接打开**带专家预设的原生会话**。
     *
     * 不再进插件 Tab —— 专家要读 60 KB 知识库、跑 Python 校验脚本、
     * 多轮补材料，全靠宿主的工具循环。插件自己实现不了这些，
     * 硬做等于把它退化成聊天机器人。
     *
     * 不走登录守卫：修订方案不读教务/易班数据。
     */
    { key: 'talent-plan', label: 'sidebar.talentPlan', icon: <TalentPlanIcon size={16} />, run: () => { launchExpertSession?.() } },
    /* 两个查询工具留在插件工作台里（表格 / 全文阅读，不需要会话） */
    { key: 'teaching-standard', label: 'sidebar.teachingStandard', icon: <BookOpen size={16} strokeWidth={1.6} />, run: () => { openWorkspaceTab({ id: 'teaching-standard', labelKey: 'sidebar.teachingStandard', kind: 'builtin' }) } },
    { key: 'policy-docs', label: 'sidebar.policyDocs', icon: <FileBadge size={16} strokeWidth={1.6} />, run: () => { openWorkspaceTab({ id: 'policy-docs', labelKey: 'sidebar.policyDocs', kind: 'builtin' }) } },
  ]
  /**
   * 打开学生工作下的某个标签页。
   *
   * 这里**不做**统一的登录守卫：学生工作里能用的几个页面依赖的系统并不一样
   * （学生成绩、带班课表要教务；请假审批、学生资料要易班；还有两个页面什么都不读）。
   * 依赖由**页面自己声明**，在页面内用 `requireLogin()` 拦 ——
   * 在菜单层一刀切会挡住本来能用的功能。
   */
  const openStudentTab = (id: string, labelKey: string): void => {
    openWorkspaceTab({ id, labelKey, kind: 'builtin' })
  }
  /**
   * 学生工作的子菜单。
   *
   * 目前只建入口，内容尚未实现：点开是工作台里的一个标签页，页面明确
   * 显示「功能建设中」，而不是空白或假装能用的空表格。
   * 后续实现时把 run 换成真实视图即可，菜单结构不用再动。
   */
  const STUDENT_MENU_ENTRIES: readonly MenuEntry[] = [
    { key: 'student-profile', label: 'sidebar.studentProfile', icon: <StudentProfileIcon size={16} />, run: () => { openStudentTab('student-profile', 'sidebar.studentProfile') } },
    { key: 'student-grade', label: 'sidebar.studentGrade', icon: <StudentGradeIcon size={16} />, run: () => { openStudentTab('student-grade', 'sidebar.studentGrade') } },
    { key: 'leave-approval', label: 'sidebar.leaveApproval', icon: <LeaveApprovalIcon size={16} />, run: () => { openStudentTab('leave-approval', 'sidebar.leaveApproval') } },
    { key: 'school-certificate', label: 'sidebar.schoolCertificate', icon: <SchoolCertificateIcon size={16} />, run: () => { openStudentTab('school-certificate', 'sidebar.schoolCertificate') } },
    { key: 'dormitory', label: 'sidebar.dormitory', icon: <DormitoryIcon size={16} />, run: () => { openStudentTab('dormitory', 'sidebar.dormitory') } },
    { key: 'class-timetable', label: 'sidebar.classTimetable', icon: <ClassTimetableIcon size={16} />, run: () => { openStudentTab('class-timetable', 'sidebar.classTimetable') } },
    /*
     * 电信通讯：从云端学生数据取电话，导出 vcf / 拨号。
     *
     * 不读教务/易班，只读小石工云端数据 —— 所以不走登录守卫，
     * 页面自己处理「云端账号没登」的状态。
     */
    { key: 'telecom', label: 'sidebar.telecom', icon: <TelecomIcon size={16} />, run: () => { openStudentTab('telecom', 'sidebar.telecom') } },
    /*
     * 「重点学生」「实习就业」已按用户要求**删除**（2026-11-13）。
     *
     * 这两个入口原来只是占位（点开显示「功能建设中」），用户还没做这两个
     * 功能的需求。删掉比留一个空壳更干净 —— 老师点进去看到"建设中"
     * 会以为坏了。
     *
     * 对应的图标组件（KeyStudentIcon / InternshipIcon）暂时留着：
     * 以后要恢复时直接把这行加回来即可，不用重画图标。
     */
    /*
     * 账号管理：只有管理员能看到。
     *
     * 为什么放这里而不是设置页：设置页要走一整套插槽委托，
     * 而这里是现成的工作台标签页 —— 加一行菜单就能用。
     */
    ...(isXsgAdmin
      ? [{
        key: 'account-admin',
        label: 'sidebar.accountAdmin' as const,
        icon: <AccountAdminIcon size={16} />,
        run: () => { openStudentTab('account-admin', 'sidebar.accountAdmin') },
      }]
      : []),
  ]
  /** 分组 → 二级条目；新增分组只需在此登记，渲染保持数据驱动。 */
  const GROUP_ENTRIES: Readonly<Record<SidebarGroupSpec['items'], readonly MenuEntry[]>> = {
    empty: [],
    general: GENERAL_MENU_ENTRIES,
    teacher: TEACHER_MENU_ENTRIES,
    students: STUDENT_MENU_ENTRIES,
  }
  useEffect(() => {
    let startX = 0
    let startWidth = SLIM_SIDEBAR_PX
    let dragging = false
    let pointerId: number | undefined
    let frame: HTMLElement | undefined
    let handle: HTMLElement | undefined
    const stopHostDrag = (event: PointerEvent): void => {
      event.preventDefault()
      event.stopPropagation()
    }
    const finishDrag = (): void => {
      frame?.removeAttribute('data-dragging')
      handle?.removeAttribute('data-dragging')
      if (handle !== undefined && pointerId !== undefined && handle.hasPointerCapture?.(pointerId)) {
        handle.releasePointerCapture(pointerId)
      }
      dragging = false
      pointerId = undefined
      frame = undefined
      handle = undefined
    }
    const onDown = (event: PointerEvent): void => {
      if (dragging || !isSidebarDragHandle(event.target)) return
      const nextFrame = findSidebarFrame(document)
      const tracks = nextFrame === undefined ? undefined : parseSidebarGrid(nextFrame.style.gridTemplateColumns)
      const nextHandle = event.target instanceof Element
        ? event.target.closest<HTMLElement>('[data-side="sidebar"]') ?? undefined
        : undefined
      if (nextFrame === undefined || tracks === undefined || nextHandle === undefined) return
      stopHostDrag(event)
      dragging = true
      pointerId = event.pointerId
      startX = event.clientX
      startWidth = tracks.sidebar
      frame = nextFrame
      handle = nextHandle
      frame.setAttribute('data-dragging', '')
      handle.setAttribute('data-dragging', 'true')
      try { handle.setPointerCapture(event.pointerId) } catch { /* 窗口级监听仍可完成当前拖拽。 */ }
    }
    const onMove = (event: PointerEvent): void => {
      if (!dragging || event.pointerId !== pointerId || frame === undefined) return
      stopHostDrag(event)
      applySidebarWidth(frame, sidebarWidthDuringDrag(startWidth, startX, event.clientX))
    }
    const onUp = (event: PointerEvent): void => {
      if (!dragging || event.pointerId !== pointerId) return
      stopHostDrag(event)
      if (frame !== undefined) applySidebarWidth(frame, sidebarWidthDuringDrag(startWidth, startX, event.clientX))
      const collapse = shouldCollapseOnSidebarDrag(startWidth, startX, event.clientX)
      finishDrag()
      if (collapse) window.requestAnimationFrame(() => { window.requestAnimationFrame(() => { toggleSidebarRef.current() }) })
    }
    const onCancel = (event: PointerEvent): void => {
      if (event.pointerId !== pointerId) return
      stopHostDrag(event)
      finishDrag()
    }
    window.addEventListener('pointerdown', onDown, true)
    window.addEventListener('pointermove', onMove, true)
    window.addEventListener('pointerup', onUp, true)
    window.addEventListener('pointercancel', onCancel, true)
    return () => {
      finishDrag()
      window.removeEventListener('pointerdown', onDown, true)
      window.removeEventListener('pointermove', onMove, true)
      window.removeEventListener('pointerup', onUp, true)
      window.removeEventListener('pointercancel', onCancel, true)
    }
  }, [])
  useLayoutEffect(() => {
    if (!compact) {
      setCollapsing(false)
      setVisualCompact(false)
      return
    }
    if (visualCompact) {
      setCollapsing(false)
      return
    }
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true) {
      setCollapsing(false)
      setVisualCompact(true)
      return
    }
    setCollapsing(true)
    const timer = window.setTimeout(() => {
      setVisualCompact(true)
      setCollapsing(false)
    }, SIDEBAR_COLLAPSE_SETTLE_MS)
    return () => { window.clearTimeout(timer) }
  }, [compact, visualCompact])
  const workspaceSlot = useMemo(() => {
    const owner = { wide: true, expandSidebar, panelActive }
    return renderSlot('sidebar.workspaces', owner)
  }, [expandSidebar, panelActive, renderSlot])
  const scheduleOverviewSlot = useMemo(
    () => renderSlot('sidebar.schedule', {
      wide: true,
      expandSidebar,
      openSession,
      archiveSession,
      deleteSession,
      forkSession,
      moveSession,
      renameSession,
      openPath,
      useSessions,
      useWorkspaces,
      view: 'overview',
      showViewSwitch: false,
    }),
    [archiveSession, companionTabs.schedule, deleteSession, expandSidebar, forkSession, moveSession, openPath, openSession, renameSession, renderSlot, useSessions, useWorkspaces],
  )

  return <aside className={`dcu-root${visualCompact ? ' dcu-compact' : ''}${collapsing ? ' dcu-collapsing' : ''}`} aria-label={t('sidebar.label')}>
    <style>{stylesheet}</style>
    {navigationHistory && titlebarNavigationEnabled() && <DesktopNavigationControls history={navigationHistory} t={t} />}
    {/*
      【会话】【分组名】切换器不再由侧栏渲染：
      它注册到宿主会话顶栏的 conversation.header.leading 插槽，
      成为顶栏 grid 第一格的自然内容，不会盖住标题等既有信息。
      见 index.ts 的 registerWorkspaceModeSwitch。
    */}
    <style>{NEW_CONVERSATION_STYLE}</style>
    {/* 导航样式必须排在 NEW_CONVERSATION_STYLE 后面：它靠同级选择器的先后顺序
        把 hero 容器从 768px 放宽到 1080px，顺序反了就不生效。 */}
    <style>{NAV_HOME_STYLE}</style>
    <style>{COMPOSER_TOOL_MENU_STYLE}</style>
    {/*
      专家会话的首页换成「专家用法 + 快速话术」，不显示导航站。
      判断依据是 expert-sessions 的 store（index.ts 订阅会话列表维护）。
    */}
    {useSyncExternalStore(
      subscribeCurrentSessionIsExpert,
      getCurrentSessionIsExpert,
      getCurrentSessionIsExpert,
    )
      ? <ExpertHero t={t} onPick={text => { prefillNewConversation?.(text) }} />
      : <NavHome t={t} draftSource={newConversationDraft} />}
    <div className="dcu-expanded-shell">
    <header className="dcu-head"><button type="button" className="dcu-brand" aria-label={t('sidebar.newTask')} onClick={() => { beginSession() }}><img src={BRAND_LOGO_URL} alt="" aria-hidden="true" draggable={false} decoding="async" /><span className="dcu-brand-name">{BRAND_NAME}</span></button>{/*
      设置入口紧跟在「小石工」后面（需求：从底部搬上来，只留齿轮图标、不要文字）。
      这里仍然是宿主 `sidebar.settings` 槽位的锚点，弹窗本体没动 ——
      搬的只是外观位置，设置页的打开/关闭/深链跳转全部照旧。
      收进窄轨时它自动变成 28×28 的圆形图标按钮，和右边两个图标按钮同高。
    */}<div ref={settingsSeat} className="dcu-settings-seat dcu-head-settings">{renderSlot('sidebar.settings', { wide: false })}</div><div className="dcu-head-actions"><button type="button" className="dcu-icon" aria-label={t('sidebar.collapse')} onClick={toggleSidebar}><IconPanelLeftOutlineMedium size={16} /></button><button type="button" className="dcu-icon" aria-label={t('sidebar.search')} onClick={openSearch}><IconSearchOutlineMedium size={16} /></button></div></header>
    <nav className="dcu-menu" aria-label={t('sidebar.mainMenu')}>
      <button type="button" onClick={() => { beginSession() }}><MenuIcon><IconNewChatOutlineMedium size={16} /></MenuIcon>{t('sidebar.newTask')}</button>
      {/*
        「自动化任务」是 dsh 官方的主区域面板，从「通用功能」里独立出来做顶层入口。
        点击仍走官方原生行为（selectPanel 到该面板），不做内嵌，避免组件拿不到依赖而空白。
      */}
      {automationPanels.map(panel => <button key={panel.id} type="button" aria-current={activePanelId === panel.id ? 'page' : undefined}
        onClick={() => { selectPanelRef.current?.(panel.id) }}>
        <MenuIcon>{renderSlot('sidebar.panellist', { size: 16, active: activePanelId === panel.id }, { only: panel.id })}</MenuIcon>{panel.label}
      </button>)}
      {SIDEBAR_GROUPS.map(group => {
        const open = openGroup === group.id
        const panelId = `dcu-group-${group.id}`
        return <div className="dcu-extensions-group" data-group={group.id} key={group.id}>
          <button type="button" className="dcu-extensions-toggle" aria-expanded={open} aria-controls={panelId} onClick={() => { toggleGroup(group.id) }}><MenuIcon><span className="dcu-extension-leading"><group.Icon className="dcu-extension-default-icon" size={16} /><IconChevronRightOutlineMedium className="dcu-extension-state-arrow" /></span></MenuIcon>{t(group.label)}</button>
          <div id={panelId} className="dcu-extension-panel" data-open={open} aria-hidden={!open}><div className="dcu-extension-panel-inner"><div className="dcu-extension-items" data-empty={GROUP_ENTRIES[group.items].length === 0}>{GROUP_ENTRIES[group.items].map(entry => <button type="button" key={entry.key} tabIndex={open ? 0 : -1} onClick={entry.run}><MenuIcon>{entry.icon}</MenuIcon>{t(entry.label)}</button>)}{group.items === 'general' && extensionPanels.map(panel => <button key={panel.id} type="button" tabIndex={open ? 0 : -1} aria-current={activePanelId === panel.id ? 'page' : undefined} onClick={() => { selectPanelRef.current?.(panel.id) }}><MenuIcon>{renderSlot('sidebar.panellist', { size: 16, active: activePanelId === panel.id }, { only: panel.id })}</MenuIcon>{panel.label}</button>)}{GROUP_ENTRIES[group.items].length === 0 && <p className="dcu-extension-empty">{t('sidebar.groupEmpty')}</p>}</div></div></div>
        </div>
      })}
    </nav>
    <div className={showCompanionTabs ? "dcu-workspaces dcu-workspaces-tabs" : "dcu-workspaces"}>
      {showCompanionTabs && <div className="dcu-im-tabs">
        <SegmentedTabs
          className="dcu-im-segmented-tabs"
          label={t('sidebar.tasksTab')}
          value={imTab}
          onChange={next => { setImTab(next) }}
          items={imTabItems}
        />
      </div>}
      {imTab === 'channels' && showChannels
        ? <div className="dcu-native-workspaces"><ChannelBrowser openSession={openSession} archiveSession={archiveSession} deleteSession={deleteSession} canDeleteSession={canDeleteSession} forkSession={forkSession} moveSession={moveSession} renameSession={renameSession} useSessions={useSessions} useSessionPendingInteraction={useSessionPendingInteraction} useSessionStatus={useSessionStatus} useWorkspaces={useWorkspaces} panelActive={panelActive} t={t} /></div>
        : imTab === 'schedule' && showSchedule
          ? <div className="dcu-native-workspaces"><ScheduleBrowser openSession={openSession} archiveSession={archiveSession} deleteSession={deleteSession} canDeleteSession={canDeleteSession} forkSession={forkSession} moveSession={moveSession} renameSession={renameSession} useSessions={useSessions} useSessionPendingInteraction={useSessionPendingInteraction} useSessionStatus={useSessionStatus} useWorkspaces={useWorkspaces} panelActive={panelActive} t={t} overviewContent={scheduleOverviewSlot} openTaskSettings={(request) => {
              openSettingsSection(settingsSeat.current, t('sidebar.schedule'), () => { clearAutomationTaskSettingsRequest(); selectSection(t('about.nav')) }, () => { requestAutomationTaskSettings(request) })
            }} /></div>
          : <div className="dcu-native-workspaces">{workspaceSlot}</div>}
    </div>
    </div>
    <div className="dcu-compact-shell"><button type="button" className="dcu-icon" aria-label={t('sidebar.expand')} onClick={toggleSidebar}><IconPanelLeftOutlineMedium size={16} /></button><span className="dcu-compact-brand" aria-hidden="true"><img src={BRAND_LOGO_URL} alt="" draggable={false} decoding="async" /></span><nav className="dcu-compact-nav" aria-label={t('sidebar.mainMenu')}><button type="button" className="dcu-icon" aria-label={t('sidebar.newTask')} onClick={() => { beginSession() }}><IconNewChatOutlineMedium size={16} /></button><button type="button" className="dcu-icon" aria-label={t('sidebar.search')} onClick={openSearch}><IconSearchOutlineMedium size={16} /></button>{/* 窄轨：「自动化任务」独立顶层项 + 通用功能里的插件面板，均按官方原生行为切主区域。 */}{automationPanels.map(panel => <button key={panel.id} type="button" className="dcu-icon" aria-label={panel.label} title={panel.label} aria-current={activePanelId === panel.id ? 'page' : undefined} onClick={() => { selectPanelRef.current?.(panel.id) }}>{renderSlot('sidebar.panellist', { size: 16, active: activePanelId === panel.id }, { only: panel.id })}</button>)}{extensionPanels.map(panel => <button key={panel.id} type="button" className="dcu-icon" aria-label={panel.label} title={panel.label} onClick={() => { selectPanel?.(panel.id) }}>{renderSlot('sidebar.panellist', { size: 16, active: activePanelId === panel.id }, { only: panel.id })}</button>)}</nav></div>
    <footer className="dcu-foot">{!visualCompact && <AccountBalanceCard account={accountRemote} t={t} />}<LoginHubButton t={t} compact={visualCompact} /><div className="dcu-footer-actions">{footerActions === undefined ? renderSlot('sidebar.footer.action', { wide: !visualCompact }) : visibleFooterActions.map(action => <Fragment key={action.id}>{renderSlot('sidebar.footer.action', { wide: !visualCompact }, { only: action.id })}</Fragment>)}</div></footer>
    {/* 逐条 only:id 各生成一个 data-slot 锚点；插件可能给锚点写 width:100%，footer-actions 必须保持竖排。 */}
    <SidebarSearch ref={search} imSettingsAvailable={showChannels} settingsSeat={settingsSeat} openSession={openSession} startSession={beginSession} t={t} useSessions={useSessions} useWorkspaces={useWorkspaces} />
    {workspaceShortcuts && <WorkspaceShortcutBridge source={workspaceShortcuts} openSearch={openSearch} startSession={id => { beginSession(id as WorkspaceId) }} renderDirectoryFlow={owner => renderSlot('sidebar.codex.directoryFlow', owner)} t={t} />}
    {/* 统一登录：侧栏按钮打开它，任何页面缺登录时也弹它。全局只挂这一份。
        原来的 JwCredentialDialog 已不再挂在侧栏 —— 教务登录也由这里统一承载，
        各页面调 requireLogin('jw') 即可，不再各弹各的框。 */}
    <LoginHubDialog t={t} />
  </aside>
}








CodexSidebar.displayName = 'michengai-codex-ui'
