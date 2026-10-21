// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test } from 'vitest'
import { createWorkspaceModeSwitch, type LayoutHandle } from '../src/client/WorkspaceModeSwitch.tsx'
import { registerWorkspaceModeSwitch, WORKSPACE_MODE_SLOT } from '../src/client/workspace-mode-slot.ts'
import { WORKSPACE_PANEL_ID } from '../src/client/workspace-panels.ts'
import { workspaceStore } from '../src/client/workspace-store.ts'
import { zh } from '../src/client/locales.ts'

const t = (k: string) => (zh as Record<string, string>)[k] ?? k

/** 模拟宿主 layout：可变的面板 id + selectPanel。 */
function createLayout(initial: string | null = null) {
  let activePanelId = initial
  const listeners = new Set<() => void>()
  const layout = {
    panelInfo: {
      getSnapshot: () => ({ activePanelId }),
      subscribe: (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn) } },
    },
    selectPanel: (id: string | null) => { activePanelId = id; for (const l of listeners) l() },
  } as unknown as LayoutHandle
  return { layout, read: () => activePanelId }
}

test('切换器固定显示「会话」「工作台」，点击在两个区域间切换', async () => {
  workspaceStore.closeAll()
  const { layout, read } = createLayout(null)
  workspaceStore.open({ id: 'timetable', labelKey: 'sidebar.timetable', kind: 'builtin' })

  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  try {
    await act(async () => { root.render(createWorkspaceModeSwitch(t, layout) as never) })
    const labels = [...host.querySelectorAll('.dcu-mode-btn')].map(b => b.textContent)
    console.log('按钮:', JSON.stringify(labels))
    // 文案固定，不再随分组变化
    expect(labels[0]).toBe('会话')
    expect(labels[1]).toBe('工作台1')

    await act(async () => { host.querySelector<HTMLButtonElement>('[data-mode="workspace"]')!.click() })
    expect(read()).toBe(WORKSPACE_PANEL_ID)

    await act(async () => { host.querySelector<HTMLButtonElement>('[data-mode="conversation"]')!.click() })
    expect(read()).toBeNull()
  } finally {
    await act(async () => root.unmount())
    host.remove()
    workspaceStore.closeAll()
  }
})

test('无选项卡时工作台按钮禁用', async () => {
  workspaceStore.closeAll()
  const { layout } = createLayout(null)
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  try {
    await act(async () => { root.render(createWorkspaceModeSwitch(t, layout) as never) })
    const btn = host.querySelector<HTMLButtonElement>('[data-mode="workspace"]')!
    expect(btn.textContent).toBe('工作台')
    expect(btn.disabled).toBe(true)
  } finally {
    await act(async () => root.unmount())
    host.remove()
  }
})

test('注册到 conversation.header.leading 插槽', () => {
  const registered: string[] = []
  const ctx = {
    slots: {
      spec: (name: string) => (name === WORKSPACE_MODE_SLOT ? { kind: 'single' } : undefined),
      inject: (_name: string, factory: () => () => void) => { factory(); return () => {} },
      register: (options: { name: string }) => { registered.push(options.name); return () => {} },
    },
  }
  const off = registerWorkspaceModeSwitch(ctx as never, () => null)
  expect(WORKSPACE_MODE_SLOT).toBe('conversation.header.leading')
  expect(registered).toContain('conversation.header.leading')
  off()
})
