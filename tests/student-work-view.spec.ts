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

test('未实现的入口点开后显示「功能建设中」', async () => {
  const view = await mountSidebar()
  try {
    const group = view.sidebar.querySelector('.dcu-extensions-group[data-group="students"]')!
    // 班级课表已实现，不在本用例范围内
    for (const [label, id] of ENTRIES.filter(([, key]) => key !== 'class-timetable' && key !== 'leave-approval')) {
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

test('八个入口各自打开独立的标签页，互不串台', async () => {
  const view = await mountSidebar()
  try {
    const group = view.sidebar.querySelector('.dcu-extensions-group[data-group="students"]')!
    for (const [label, id] of ENTRIES.filter(([, key]) => key !== 'class-timetable' && key !== 'leave-approval')) {
      const entry = [...group.querySelectorAll('button')].find(node => node.textContent?.trim() === label)!
      await act(async () => { entry.click() })
      await act(async () => { await Promise.resolve() })
      // 当前可见的只有刚点的那个，不能同时出现别的页面
      const pages = [...view.workspace.querySelectorAll('[data-dcu-under-construction]')]
        .map(node => node.getAttribute('data-dcu-under-construction'))
      expect(pages, `点「${label}」后只应显示 ${id}，实际 ${pages.join(',')}`).toEqual([id])
    }
  } finally {
    view.unmount()
  }
})
