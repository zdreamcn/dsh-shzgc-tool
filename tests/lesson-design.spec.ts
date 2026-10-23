// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test } from 'vitest'
import { LessonDesignView } from '../src/client/LessonDesignView.tsx'
import { LESSON_DESIGN_STORAGE_KEY } from '../src/client/lesson-design-form.ts'
import { CodexSidebar } from '../src/client/CodexSidebar.tsx'
import { WorkspacePanel } from '../src/client/WorkspacePanel.tsx'
import { WORKSPACE_PANEL_ID } from '../src/client/workspace-panels.ts'
import { workspaceStore } from '../src/client/workspace-store.ts'
import { zh } from '../src/client/locales.ts'

const t = (k: string) => (zh as Record<string, string>)[k] ?? k

function mount(startPromptSession?: (prompt: string) => Promise<void>) {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  return { host, root, render: () => act(async () => { root.render(createElement(LessonDesignView, { t, startPromptSession })) }) }
}

function type(host: HTMLElement, id: string, value: string): void {
  const input = host.querySelector<HTMLInputElement>(`#${id}`)!
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set
  const areaSetter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set
  if (input instanceof window.HTMLTextAreaElement) areaSetter?.call(input, value)
  else setter?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

test('十五个问题按编号全部出现，且分四组', async () => {
  window.localStorage.clear()
  const { host, root, render } = mount()
  try {
    await render()
    const indices = [...host.querySelectorAll('.dcu-ld-index')].map(node => node.textContent)
    expect(indices).toEqual(['01', '02', '03', '04', '05', '14', '15', '06', '07', '08', '09', '10', '11', '12', '13'])
    const legends = [...host.querySelectorAll('.dcu-ld-legend')].map(node => node.textContent)
    expect(legends).toEqual(['基本信息', '课时安排', '学情', '课程内容'])
    // 授课地点按要求可以留空，不得标必填
    const location = host.querySelector('[data-dcu-ld-field="location"]')!
    expect(location.querySelector('.dcu-ld-required')).toBeNull()
  } finally {
    await act(async () => root.unmount())
    host.remove()
  }
})

test('必填项缺失时不带提示词进新会话，并定位到第一个问题', async () => {
  window.localStorage.clear()
  const sent: string[] = []
  const { host, root, render } = mount(async prompt => { sent.push(prompt) })
  try {
    await render()
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-dcu-ld-submit]')!.click() })
    expect(sent).toHaveLength(0)
    expect(host.querySelector('[data-dcu-ld-field="courseName"] .dcu-ld-field')?.getAttribute('data-invalid')).toBe('true')
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('必填')
  } finally {
    await act(async () => root.unmount())
    host.remove()
  }
})

test('填全后生成的提示词包含各项信息，并写入新会话', async () => {
  window.localStorage.clear()
  const sent: string[] = []
  const { host, root, render } = mount(async prompt => { sent.push(prompt) })
  try {
    await render()
    for (const [id, value] of [
      ['dcu-ld-courseName', '光伏发电系统安装与调试'],
      ['dcu-ld-teacherName', '张梦翔'],
      ['dcu-ld-classes', '光伏高25-1班、光伏高25-2班'],
      ['dcu-ld-majors', '光伏工程技术'],
      ['dcu-ld-academicYear', '2026-2027'],
    ] as const) {
      await act(async () => { type(host, id, value) })
    }
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-dcu-ld-submit]')!.click() })
    expect(sent).toHaveLength(1)
    expect(sent[0]).toContain('光伏发电系统安装与调试')
    expect(sent[0]).toContain('光伏高25-1班、光伏高25-2班')
    expect(sent[0]).toContain('2026-2027')
    // 默认 18 周 × 每周 2 次 × 4 学时 = 144 学时
    expect(sent[0]).toContain('18 周')
    expect(host.querySelector('[data-dcu-ld-total-hours]')?.textContent).toContain('144')
    expect(host.querySelector('[role="status"]')?.textContent).toContain('已带入新会话')
  } finally {
    await act(async () => root.unmount())
    host.remove()
  }
})

test('学年格式不连续时拦下，自定义档位非法数字也拦下', async () => {
  window.localStorage.clear()
  const sent: string[] = []
  const { host, root, render } = mount(async prompt => { sent.push(prompt) })
  try {
    await render()
    for (const [id, value] of [
      ['dcu-ld-courseName', '课程'],
      ['dcu-ld-teacherName', '教师'],
      ['dcu-ld-classes', '一班'],
      ['dcu-ld-majors', '专业'],
      ['dcu-ld-academicYear', '2026-2029'],
    ] as const) {
      await act(async () => { type(host, id, value) })
    }
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-dcu-ld-submit]')!.click() })
    expect(sent).toHaveLength(0)
    expect(host.querySelector('[data-dcu-ld-field="academicYear"] .dcu-ld-field')?.getAttribute('data-invalid')).toBe('true')

    await act(async () => { type(host, 'dcu-ld-academicYear', '2026-2027') })
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-dcu-ld-choice="totalWeeks:custom"]')!.click() })
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-dcu-ld-submit]')!.click() })
    expect(sent).toHaveLength(0)
    expect(host.querySelector('[data-dcu-ld-field="totalWeeks"] .dcu-ld-field')?.getAttribute('data-invalid')).toBe('true')
  } finally {
    await act(async () => root.unmount())
    host.remove()
  }
})

test('填写内容自动存本机，重新挂载后仍在', async () => {
  window.localStorage.clear()
  const first = mount()
  try {
    await first.render()
    await act(async () => { type(first.host, 'dcu-ld-courseName', '光伏发电系统安装与调试') })
    expect(window.localStorage.getItem(LESSON_DESIGN_STORAGE_KEY)).toContain('光伏发电系统安装与调试')
  } finally {
    await act(async () => first.root.unmount())
    first.host.remove()
  }
  const second = mount()
  try {
    await second.render()
    expect(second.host.querySelector<HTMLInputElement>('#dcu-ld-courseName')?.value).toBe('光伏发电系统安装与调试')
  } finally {
    await act(async () => second.root.unmount())
    second.host.remove()
    window.localStorage.clear()
  }
})

test('从侧栏「教学设计」进入工作台，页面渲染十五项表单', async () => {
  window.localStorage.clear()
  window.localStorage.setItem('dsh-codex-ui.sidebar-expansion.v1', JSON.stringify({ teacher: true }))
  workspaceStore.closeAll()
  let panel: string | null = null
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const ws = document.createElement('div')
  document.body.append(ws)
  const wsRoot = createRoot(ws)
  const sessions = { ids: [], byId: {} }
  const workspaces = { archivedSessionIds: [], items: [] }
  const sent: string[] = []
  try {
    await act(async () => {
      root.render(createElement(CodexSidebar, {
        width: 240, collapsed: false, renderSlot: () => null, t,
        useSessions: (f: (s: typeof sessions) => unknown) => f(sessions),
        useWorkspaces: (f: (s: typeof workspaces) => unknown) => f(workspaces),
        openSession: () => {}, startSession: () => {}, toggleSidebar: () => {},
        archiveSession: async () => {}, deleteSession: async () => {}, forkSession: async () => {},
        renameSession: async () => {}, openPath: () => {},
        selectPanel: (id: string | null) => { panel = id },
      } as never))
      await Promise.resolve()
    })

    // 教师工作分组里应有「教学设计」，与「学校课表」并列
    const teacher = container.querySelector('.dcu-extensions-group[data-group="teacher"]')!
    const labels = [...teacher.querySelectorAll('button')].map(button => button.textContent)
    expect(labels).toContain('学校课表')
    const entry = [...teacher.querySelectorAll('button')].find(button => button.textContent === '教学设计')
    expect(entry).toBeDefined()

    await act(async () => { entry!.click() })
    expect(panel).toBe(WORKSPACE_PANEL_ID)
    expect(workspaceStore.getSnapshot().tabs.map(tab => tab.id)).toContain('lesson-design')

    await act(async () => {
      wsRoot.render(createElement(WorkspacePanel, { t, settingsHost: { slots: {} as never, startPromptSession: async prompt => { sent.push(prompt) } } }))
    })
    const form = ws.querySelector('[data-dcu-lesson-design]')
    expect(form).not.toBeNull()
    expect(form!.querySelectorAll('[data-dcu-ld-field]')).toHaveLength(15)
    // 教学设计不依赖教务登录：点开后不应弹出账号密码框
    expect(container.querySelector('[data-dcu-jw-dialog]')).toBeNull()
    expect(sent).toHaveLength(0)
  } finally {
    await act(async () => wsRoot.unmount())
    ws.remove()
    await act(async () => root.unmount())
    container.remove()
    window.localStorage.clear()
    workspaceStore.closeAll()
  }
})
