// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test } from 'vitest'
import { CodexSidebar } from '../src/client/CodexSidebar.tsx'
import { WorkspacePanel } from '../src/client/WorkspacePanel.tsx'
import { WORKSPACE_PANEL_ID } from '../src/client/workspace-panels.ts'
import { workspaceStore } from '../src/client/workspace-store.ts'
import { zh } from '../src/client/locales.ts'

const t = (k: string) => (zh as Record<string, string>)[k] ?? k

test('点击「学校课表」进入工作台，课表在工作台内渲染', async () => {
  window.localStorage.clear()
  window.localStorage.setItem('dsh-codex-ui.sidebar-expansion.v1', JSON.stringify({ teacher: true }))
  workspaceStore.closeAll()
  let panel: string | null = null
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const ws = document.createElement('div')
  const wsRoot = createRoot(ws)
  const sessions = { ids: [], byId: {} }
  const workspaces = { archivedSessionIds: [], items: [] }
  const accountRemote = {
    getProfile: async () => ({ ok: true, value: { status: 'ready', value: { id: 'u1', name: '张梦翔', contact: null } } }),
  }
  try {
    await act(async () => {
      root.render(createElement(CodexSidebar, {
        width: 240, collapsed: false, renderSlot: () => null, t,
        useSessions: (f: (s: typeof sessions) => unknown) => f(sessions),
        useWorkspaces: (f: (s: typeof workspaces) => unknown) => f(workspaces),
        openSession: () => {}, startSession: () => {}, toggleSidebar: () => {},
        archiveSession: async () => {}, deleteSession: async () => {}, forkSession: async () => {},
        renameSession: async () => {}, openPath: () => {},
        accountRemote,
        selectPanel: (id: string | null) => { panel = id },
      } as never))
      await Promise.resolve()
    })

    // 教师工作分组里应有「学校课表」
    const teacher = container.querySelector('.dcu-extensions-group[data-group="teacher"]')!
    const entry = [...teacher.querySelectorAll('button')].find(b => b.textContent === '学校课表')
    expect(entry).toBeDefined()

    // 点击后切到统一工作台，而不是弹浮动窗口
    await act(async () => { entry!.click() })
    expect(panel).toBe(WORKSPACE_PANEL_ID)
    expect(document.querySelector('.dcu-ttw')).toBeNull()

    // 工作台里渲染课表网格
    document.body.append(ws)
    await act(async () => { wsRoot.render(createElement(WorkspacePanel, { t })) })

    const heads = [...ws.querySelectorAll('.dcu-ttw-head')].map(n => n.textContent)
    const slots = [...ws.querySelectorAll('.dcu-ttw-slot')].map(n => n.textContent)
    console.log('选项卡:', JSON.stringify([...ws.querySelectorAll('.dcu-ws-tab-label')].map(n => n.textContent)))
    console.log('表头:', JSON.stringify(heads))
    expect(heads).toEqual(['周一', '周二', '周三', '周四', '周五'])
    expect(slots).toHaveLength(8)

    // 每格必须同时有课程名、授课人、地点、班级
    const cells = [...ws.querySelectorAll('.dcu-ttw-cell[data-empty="false"]')]
    console.log('有课格子数:', cells.length)
    expect(cells.length).toBeGreaterThan(10)
    for (const cell of cells.slice(0, 3)) {
      const metas = [...cell.querySelectorAll('.dcu-ttw-meta')].map(n => n.textContent)
      expect(metas.length).toBe(3)
    }
    const bgs = new Set(cells.map(c => c.getAttribute('style')))
    console.log('不同配色数:', bgs.size)
    expect(bgs.size).toBeGreaterThan(3)
  } finally {
    await act(async () => wsRoot.unmount())
    ws.remove()
    await act(async () => root.unmount())
    container.remove()
    workspaceStore.closeAll()
  }
})
