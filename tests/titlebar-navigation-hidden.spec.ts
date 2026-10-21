// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test } from 'vitest'
import { CodexSidebar } from '../src/client/CodexSidebar.tsx'
import { zh } from '../src/client/locales.ts'

test('侧栏在 Windows 标题栏下不渲染后退/前进', async () => {
  document.documentElement.setAttribute('data-windows-titlebar', '')
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const sessions = { ids: [], byId: {} }
  const workspaces = { archivedSessionIds: [], items: [] }
  const listeners = new Set<() => void>()
  const history = {
    subscribe: (fn: () => void) => { listeners.add(fn); return () => listeners.delete(fn) },
    getSnapshot: () => ({ canBack: true, canForward: true }),
    back: () => {}, forward: () => {}, dispose: () => {},
  }
  try {
    await act(async () => {
      root.render(createElement(CodexSidebar, {
        width: 240, collapsed: false, renderSlot: () => null,
        t: (key: string) => (zh as Record<string, string>)[key] ?? key,
        useSessions: (f: (s: typeof sessions) => unknown) => f(sessions),
        useWorkspaces: (f: (s: typeof workspaces) => unknown) => f(workspaces),
        openSession: () => {}, startSession: () => {}, toggleSidebar: () => {},
        archiveSession: async () => {}, deleteSession: async () => {}, forkSession: async () => {},
        renameSession: async () => {}, openPath: () => {},
        navigationHistory: history,
      } as never))
    })
    expect(container.querySelector('.dcu-desktop-navigation')).toBeNull()
    expect(container.querySelector('[aria-label="navigation.back"]')).toBeNull()
    expect(container.querySelector('[aria-label="navigation.forward"]')).toBeNull()
    expect(container.innerHTML).not.toContain('M13 8H3')
    console.log('✓ DOM 中不存在后退/前进节点')
  } finally {
    await act(async () => root.unmount())
    container.remove()
    document.documentElement.removeAttribute('data-windows-titlebar')
  }
})
