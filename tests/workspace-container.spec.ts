// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test } from 'vitest'
import { WorkspaceContainer } from '../src/client/WorkspaceContainer.tsx'
import { createWorkspaceStore } from '../src/client/workspace-store.ts'
import { zh } from '../src/client/locales.ts'

const t = (k: string) => (zh as Record<string, string>)[k] ?? k

function setup(renderTab: (tab: { id: string }) => ReactNode = tab => createElement('div', { 'data-content': tab.id }, tab.id)) {
  const store = createWorkspaceStore()
  store.closeAll()
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  return { store, host, root, renderTab }
}

test('容器只有选项卡条和内容区，不再有分组标题行', async () => {
  const { store, host, root, renderTab } = setup()
  try {
    store.open({ id: 'timetable', labelKey: 'sidebar.timetable', kind: 'builtin' })
    await act(async () => { root.render(createElement(WorkspaceContainer, { t, store, renderTab })) })
    // 不应再出现「教师工作」这类分组标题
    expect(host.querySelector('.dcu-ws-head')).toBeNull()
    expect(host.textContent).not.toContain('教师工作')
    // 选项卡与内容都在
    expect(host.querySelectorAll('.dcu-ws-tab')).toHaveLength(1)
    expect(host.querySelector('[data-content="timetable"]')).not.toBeNull()
  } finally {
    await act(async () => root.unmount())
    host.remove()
  }
})

test('多个分组的子项并入同一个选项卡列表，按点击顺序排列', async () => {
  const { store, host, root, renderTab } = setup()
  try {
    store.open({ id: 'timetable', labelKey: 'sidebar.timetable', kind: 'builtin' })
    store.open({ id: 'experts', labelKey: 'sidebar.experts', kind: 'settings', sectionId: 'agency-agents' })
    store.open({ id: 'connectors', labelKey: 'sidebar.connectors', kind: 'settings', sectionId: 'connectors' })
    await act(async () => { root.render(createElement(WorkspaceContainer, { t, store, renderTab })) })
    const labels = [...host.querySelectorAll('.dcu-ws-tab-label')].map(n => n.textContent)
    console.log('选项卡:', JSON.stringify(labels))
    expect(labels).toEqual(['我的课表', '专家', '连接器'])
  } finally {
    await act(async () => root.unmount())
    host.remove()
  }
})

test('点击选项卡切换内容', async () => {
  const { store, host, root, renderTab } = setup()
  try {
    store.open({ id: 'a', labelKey: 'sidebar.timetable', kind: 'builtin' })
    store.open({ id: 'b', labelKey: 'sidebar.experts', kind: 'settings', sectionId: 'agency-agents' })
    await act(async () => { root.render(createElement(WorkspaceContainer, { t, store, renderTab })) })
    expect(host.querySelector('[data-content="b"]')).not.toBeNull()
    await act(async () => { host.querySelector<HTMLElement>('[data-tab="a"]')!.click() })
    expect(host.querySelector('[data-content="a"]')).not.toBeNull()
  } finally {
    await act(async () => root.unmount())
    host.remove()
  }
})

test('拖动选项卡超过阈值后拖出为浮层，原选项卡消失', async () => {
  const { store, host, root, renderTab } = setup()
  try {
    store.open({ id: 'timetable', labelKey: 'sidebar.timetable', kind: 'builtin' })
    await act(async () => { root.render(createElement(WorkspaceContainer, { t, store, renderTab })) })
    const tab = host.querySelector<HTMLElement>('[data-tab="timetable"]')!

    await act(async () => {
      tab.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: 100, clientY: 100 }))
    })
    // 超过阈值才触发拖出
    await act(async () => {
      window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: 200, clientY: 200 }))
    })
    await act(async () => {
      window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }))
    })

    console.log('选项卡剩余:', host.querySelectorAll('.dcu-ws-tab').length, '浮层:', document.querySelectorAll('[data-dcu-floating-tab]').length)
    expect(host.querySelectorAll('.dcu-ws-tab')).toHaveLength(0)
    expect(document.querySelectorAll('[data-dcu-floating-tab]')).toHaveLength(1)
  } finally {
    await act(async () => root.unmount())
    host.remove()
    document.querySelectorAll('[data-dcu-floating-tab]').forEach(node => { node.remove() })
  }
})

test('小幅移动不触发拖出，仍是普通选项卡', async () => {
  const { store, host, root, renderTab } = setup()
  try {
    store.open({ id: 'timetable', labelKey: 'sidebar.timetable', kind: 'builtin' })
    await act(async () => { root.render(createElement(WorkspaceContainer, { t, store, renderTab })) })
    const tab = host.querySelector<HTMLElement>('[data-tab="timetable"]')!
    await act(async () => {
      tab.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: 100, clientY: 100 }))
      window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: 105, clientY: 103 }))
      window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }))
    })
    expect(document.querySelectorAll('[data-dcu-floating-tab]')).toHaveLength(0)
    expect(host.querySelectorAll('.dcu-ws-tab')).toHaveLength(1)
  } finally {
    await act(async () => root.unmount())
    host.remove()
  }
})
