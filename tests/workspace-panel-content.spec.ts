// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test } from 'vitest'
import { WorkspacePanel, createPanelResolver } from '../src/client/WorkspacePanel.tsx'
import { workspaceStore } from '../src/client/workspace-store.ts'
import { zh } from '../src/client/locales.ts'

const t = (k: string) => (zh as Record<string, string>)[k] ?? k

test('插件面板内容取自 main 条目的 component，而不是 renderSlot 借用', async () => {
  workspaceStore.closeAll()
  workspaceStore.open({ id: 'panel:automation', labelKey: 'sidebar.automationTask', kind: 'panel', panelId: 'automation-schedule' })

  // 模拟宿主 main 插槽里的面板条目：内容挂在 component 上
  const PanelContent = ({ title }: { title?: string }) => createElement('div', { 'data-automation-root': '' }, title ?? '自动化任务内容')
  const entries = [{ component: PanelContent, options: { key: 'automation-schedule' } }]
  const resolver = createPanelResolver({ entriesOfSlot: (name: string) => (name === 'main' ? entries : []) })

  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  try {
    await act(async () => {
      root.render(createElement(WorkspacePanel, { t, settingsHost: { slots: {} as never, resolvePanel: resolver } }))
    })
    const content = host.querySelector('[data-automation-root]')
    console.log('面板内容是否渲染:', content !== null)
    expect(content).not.toBeNull()
    expect(content!.textContent).toBe('自动化任务内容')
  } finally {
    await act(async () => root.unmount())
    host.remove()
    workspaceStore.closeAll()
  }
})

test('取不到面板条目时给出明确提示，而不是空白', async () => {
  workspaceStore.closeAll()
  workspaceStore.open({ id: 'panel:ghost', labelKey: 'sidebar.automationTask', kind: 'panel', panelId: 'ghost' })
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  try {
    await act(async () => {
      root.render(createElement(WorkspacePanel, { t, settingsHost: { slots: {} as never, resolvePanel: () => undefined } }))
    })
    const notice = host.querySelector('[data-dcu-embed-fallback]')
    console.log('兜底提示:', notice !== null)
    expect(notice).not.toBeNull()
    expect(notice!.textContent).toContain('暂不支持内嵌')
  } finally {
    await act(async () => root.unmount())
    host.remove()
    workspaceStore.closeAll()
  }
})

test('resolver 会绑定条目自己的 inject 能力与 hooks', () => {
  const source = { getSnapshot: () => 1, subscribe: () => () => {} }
  const entries = [{
    component: () => null,
    options: { key: 'auto' },
    inject: () => ({ actions: { run: () => {} }, hooks: { panelInfo: source } }),
  }]
  const resolver = createPanelResolver({ entriesOfSlot: () => entries })
  const entry = resolver('auto')
  console.log('绑定到的 props:', JSON.stringify(Object.keys(entry?.props ?? {})))
  expect(entry).toBeDefined()
  // 直接能力面原样透传
  expect(entry!.props.actions).toBeDefined()
  // hooks 转成 use<Name>
  expect(typeof entry!.props.usePanelInfo).toBe('function')
})
