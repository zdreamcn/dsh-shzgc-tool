// @vitest-environment jsdom
/**
 * 学生工作八个入口的界面级验证。
 *
 * 断言级测试只能证明「源码里有这行」；这里真正渲染侧栏、展开学生工作、
 * 逐个点击，确认标签页确实被打开、内容确实显示「功能建设中」。
 * 之前的导出弹窗 bug 就是「源码有、但没渲染到用户看到的分支上」，
 * 因此这一层不能省。
 */
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test } from 'vitest'
import { CodexSidebar } from '../src/client/CodexSidebar.tsx'
import { WorkspacePanel } from '../src/client/WorkspacePanel.tsx'
import { workspaceStore } from '../src/client/workspace-store.ts'
import { zh } from '../src/client/locales.ts'

const t = ((key: string) => (zh as Record<string, string>)[key] ?? key) as never

const ENTRIES = [
  ['学生资料', 'student-profile'],
  ['学生成绩', 'student-grade'],
  ['请假审批', 'leave-approval'],
  ['在校证明', 'school-certificate'],
  ['宿舍管理', 'dormitory'],
  ['带班课表', 'class-timetable'],
  ['重点学生', 'key-student'],
  ['实习就业', 'internship'],
] as const

type Harness = {
  sidebar: HTMLDivElement
  workspace: HTMLDivElement
  unmount: () => void
}

async function mountSidebar(): Promise<Harness> {
  window.localStorage.clear()
  window.localStorage.setItem('dsh-codex-ui.sidebar-expansion.v1', JSON.stringify({ students: true }))
  workspaceStore.closeAll()

  const sidebar = document.createElement('div')
  const workspace = document.createElement('div')
  document.body.append(sidebar)
  document.body.append(workspace)
  const sidebarRoot = createRoot(sidebar)
  const workspaceRoot = createRoot(workspace)

  const sessions = { ids: [], byId: {} }
  const workspaces = { archivedSessionIds: [], items: [] }
  const accountRemote = {
    getProfile: async () => ({ ok: true, value: { status: 'ready', value: { id: 'u1', name: '张梦翔', contact: null } } }),
  }
  await act(async () => {
    sidebarRoot.render(createElement(CodexSidebar, {
      width: 240, collapsed: false, renderSlot: () => null, t,
      useSessions: (f: (s: typeof sessions) => unknown) => f(sessions),
      useWorkspaces: (f: (s: typeof workspaces) => unknown) => f(workspaces),
      openSession: () => {}, startSession: () => {}, toggleSidebar: () => {},
      archiveSession: async () => {}, deleteSession: async () => {}, forkSession: async () => {},
      renameSession: async () => {}, openPath: () => {},
      accountRemote,
      selectPanel: () => {},
    } as never))
    await Promise.resolve()
  })
  await act(async () => { workspaceRoot.render(createElement(WorkspacePanel, { t })) })

  return {
    sidebar,
    workspace,
    unmount: () => {
      act(() => sidebarRoot.unmount())
      act(() => workspaceRoot.unmount())
      sidebar.remove()
      workspace.remove()
      workspaceStore.closeAll()
    },
  }
}

test('学生工作分组下渲染出八个入口', async () => {
  const view = await mountSidebar()
  try {
    const group = view.sidebar.querySelector('.dcu-extensions-group[data-group="students"]')
    expect(group, '必须存在学生工作分组').not.toBeNull()
    const labels = [...group!.querySelectorAll('button')].map(node => node.textContent?.trim())
    for (const [label] of ENTRIES) {
      expect(labels, `缺少入口「${label}」`).toContain(label)
    }
  } finally {
    view.unmount()
  }
})

/** 已实现的入口：不显示「建设中」，各有自己的真实页面。 */
const IMPLEMENTED = new Set([
  'class-timetable', 'leave-approval', 'student-grade', 'student-profile',
  // 在校证明已实现（生成 PDF 打印盖章），不再走「功能建设中」
  'school-certificate',
  // 宿舍管理已实现（按宿舍楼/房间分组查看 + 批量换宿舍）
  'dormitory',
])

test('未实现的入口点开后显示「功能建设中」', async () => {
  const view = await mountSidebar()
  try {
    const group = view.sidebar.querySelector('.dcu-extensions-group[data-group="students"]')!
    // 班级课表、请假审批、学生成绩都已实现，不在本用例范围内
    for (const [label, id] of ENTRIES.filter(([, key]) => !IMPLEMENTED.has(key))) {
      const entry = [...group.querySelectorAll('button')].find(node => node.textContent?.trim() === label)
      expect(entry, `缺少入口「${label}」`).toBeDefined()

      await act(async () => { entry!.click() })
      await act(async () => { await Promise.resolve() })

      // 工作台里必须出现该页面，且明确写「建设中」，不能空白
      const page = view.workspace.querySelector(`[data-dcu-under-construction="${id}"]`)
      expect(page, `点「${label}」后应打开对应页面（${id}）`).not.toBeNull()
      expect(page!.textContent).toContain(label)
      expect(page!.textContent).toContain('建设中')
    }
  } finally {
    view.unmount()
  }
})

/**
 * 学生成绩是已实现的页面，点开必须渲染真实界面而不是「建设中」。
 *
 * 它不依赖登录态就能渲染外壳（未登录时显示查询区 + 提示），
 * 所以这里可以断言界面元素存在。
 */
test('学生成绩：点开渲染真实查询界面，不是「建设中」', async () => {
  const view = await mountSidebar()
  try {
    const group = view.sidebar.querySelector('.dcu-extensions-group[data-group="students"]')!
    const entry = [...group.querySelectorAll('button')].find(node => node.textContent?.trim() === '学生成绩')!
    await act(async () => { entry.click() })
    await act(async () => { await Promise.resolve() })

    // 不能是占位页
    expect(view.workspace.querySelector('[data-dcu-under-construction="student-grade"]')).toBeNull()
    // 必须是真实页面，且带筛选区和「仅含我带的班」说明
    expect(view.workspace.querySelector('[data-dcu-grade-page]')).not.toBeNull()
    expect(view.workspace.querySelector('[data-dcu-grade-filters]')).not.toBeNull()
    expect(view.workspace.textContent).toContain('仅含我带的班')
  } finally {
    view.unmount()
  }
})

test('八个入口各自打开独立的标签页，互不串台', async () => {
  const view = await mountSidebar()
  try {
    const group = view.sidebar.querySelector('.dcu-extensions-group[data-group="students"]')!
    for (const [label, id] of ENTRIES.filter(([, key]) => !IMPLEMENTED.has(key))) {
      const entry = [...group.querySelectorAll('button')].find(node => node.textContent?.trim() === label)!
      await act(async () => { entry.click() })
      await act(async () => { await Promise.resolve() })
      /*
       * 所有打开过的选项卡都常驻挂载（切走只 hidden，不卸载），
       * 这样切回来不用重新加载。所以「互不串台」现在应当按
       * **可见的** pane 来判断，而不是看 DOM 里还存在几个。
       */
      const panes = [...view.workspace.querySelectorAll('[data-dcu-ws-pane]')]
      const visible = panes.filter(node => node.getAttribute('data-active') === 'true')
      expect(visible.length, `点「${label}」时应当恰好一个 pane 可见`).toBe(1)
      const pages = [...visible[0]!.querySelectorAll('[data-dcu-under-construction]')]
        .map(node => node.getAttribute('data-dcu-under-construction'))
      expect(pages, `点「${label}」后可见的应是 ${id}，实际 ${pages.join(',')}`).toEqual([id])
    }
  } finally {
    view.unmount()
  }
})
