// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test } from 'vitest'
import { CodexSettingsPage } from '../src/client/CodexSettingsPage.tsx'
import { zh } from '../src/client/locales.ts'

const store = (value: unknown) => ({ subscribe: () => () => {}, getSnapshot: () => value })
const rows = [
  { id: 'account', label: '账号', order: 0 },
  { id: 'general', label: '常规', order: 1 },
  { id: 'models', label: '模型', order: 2 },
  { id: 'agent-presets', label: 'Agent预设', order: 3 },
  { id: 'plugins', label: '内置插件', order: 4 },
  { id: 'plugin-config', label: '插件管理', order: 5 },
  { id: 'connectors', label: '连接器', order: 6 },
  { id: 'archived-sessions', label: '归档会话', order: 7 },
  { id: 'about', label: '关于', order: 8 },
]

test('集成分类里不再出现 Agent预设 与 内置插件', async () => {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  try {
    await act(async () => {
      root.render(createElement(CodexSettingsPage, {
        wide: true,
        sections: store(rows),
        onboarding: store([]),
        connectionState: store('connected'),
        reconnect: () => {},
        shortcuts: store([]),
        useSessions: (f: (s: { ids: []; byId: {} }) => unknown) => f({ ids: [], byId: {} }),
        renderSlot: () => null,
        t: (key: string) => (zh as Record<string, string>)[key] ?? key,
      } as never))
    })
    await act(async () => { container.querySelector<HTMLButtonElement>('[data-dcu-settings-trigger]')?.click() })
    const labels = [...document.querySelectorAll('.dcu-settings-link span')].map(n => n.textContent)
    console.log('导航项:', JSON.stringify(labels))
    expect(labels).not.toContain('Agent预设')
    expect(labels).not.toContain('内置插件')
    expect(labels).toContain('插件管理')
    expect(labels).toContain('模型')
  } finally {
    await act(async () => root.unmount())
    container.remove()
  }
})
