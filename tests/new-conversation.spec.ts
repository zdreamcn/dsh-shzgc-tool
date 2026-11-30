import { createRequire } from 'node:module'
import { act, createElement, type ReactNode } from 'react'
import { expect, test, vi } from 'vitest'
import { NavHome } from '../src/client/NavHome.tsx'
import { NAV_CATALOG } from '../src/client/nav-links-data.ts'
import { allLinks } from '../src/nav-links-types.ts'
import { prefillNewConversation, createDraftPresenceSource } from '../src/client/new-conversation-draft.ts'
import { zh } from '../src/client/locales.ts'

const { createRoot } = createRequire(import.meta.url)('react-dom/client') as { createRoot: (el: HTMLElement) => { render: (node: ReactNode) => void; unmount: () => void } }
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const t = (key: string, params?: Record<string, unknown>): string => {
  const template = zh[key as keyof typeof zh] ?? key
  return params === undefined ? template : template.replace(/\{(\w+)\}/g, (_, name: string) => String(params[name] ?? `{${name}}`))
}

test('任务建议只写空白草稿，保留原文、附件、提及和提交状态', () => {
  const setDraft = vi.fn()
  for (const state of [
    { phase: 'plain', draft: '已有内容', imageIds: [], occurrences: [] },
    { phase: 'plain', draft: '', imageIds: ['image'], occurrences: [] },
    { phase: 'plain', draft: '', imageIds: [], occurrences: ['mention'] },
    { phase: 'submitting', draft: '', imageIds: [], occurrences: [] },
  ]) expect(prefillNewConversation({ state: { getSnapshot: () => state }, setDraft }, '建议')).not.toBe('ready')
  expect(setDraft).not.toHaveBeenCalled()
  expect(prefillNewConversation(undefined, '建议')).toBe('workspace')
  expect(prefillNewConversation({ state: { getSnapshot: () => ({ phase: 'plain', draft: '', imageIds: [], occurrences: [] }) }, setDraft }, '建议')).toBe('ready')
  expect(setDraft).toHaveBeenCalledExactlyOnceWith('建议')
})

test('新版附件状态支持空白预填，并保护图片和普通文件', () => {
  const setDraft = vi.fn()
  const state = { phase: 'plain', draft: '', attachmentIds: [] as string[], occurrences: [] }
  const input = { state: { getSnapshot: () => state }, setDraft }
  expect(prefillNewConversation(input, '建议')).toBe('ready')
  for (const id of ['image:1', 'file:1']) {
    state.attachmentIds = [id]
    expect(prefillNewConversation(input, '不能覆盖')).toBe('draft')
  }
  expect(setDraft).toHaveBeenCalledExactlyOnceWith('建议')
})

test('首页导航挂在 hero 上：全部分类、分类切换、搜索、草稿收起与卸载不残留 portal', async () => {
  document.body.innerHTML = '<div id="mount"></div><main data-phase="hero"><div class="host_composerHero"><div><div class="host_stack"><span>原标志和文案</span></div></div></div></main>'
  const main = document.querySelector('main')!
  const stack = document.querySelector('.host_stack')!
  const root = createRoot(document.querySelector('#mount')!)
  /* 单元测试里没有 Host，接口必然拿不到数据 —— 正好验「读不到就用内置快照」。 */
  vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('offline'))))
  let draft = ''
  const listeners = new Set<() => void>()
  const draftSource = { getSnapshot: () => draft.length > 0, subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } } }
  try {
    await act(async () => root.render(createElement(NavHome, { t, draftSource })))

    /* 宿主原有节点不动，导航只是追加在 stack 里。 */
    expect(stack.textContent).toContain('原标志和文案')

    /* 默认「全部」：按分类分组铺开，共 60 条。 */
    expect(document.querySelectorAll('.dcu-nav-group')).toHaveLength(NAV_CATALOG.categories.length)
    expect(document.querySelectorAll('.dcu-nav-card')).toHaveLength(allLinks(NAV_CATALOG).length)

    /* tab = 「全部」+ 6 个真实分类，没有「常用」。 */
    const tabs = [...document.querySelectorAll<HTMLButtonElement>('.dcu-nav-tab')]
    expect(tabs).toHaveLength(NAV_CATALOG.categories.length + 1)
    expect(tabs[0].textContent).toBe('全部')

    /* 切到第一个真实分类：只剩该分类的条目，且不再分组。 */
    const first = NAV_CATALOG.categories[0]
    await act(async () => tabs[1].click())
    expect(document.querySelectorAll('.dcu-nav-card')).toHaveLength(first.links.length)
    expect(document.querySelectorAll('.dcu-nav-group')).toHaveLength(0)

    /* 切回「全部」重新分组。 */
    await act(async () => tabs[0].click())
    expect(document.querySelectorAll('.dcu-nav-group')).toHaveLength(NAV_CATALOG.categories.length)

    /* 搜索直接跨分类过滤。 */
    const input = document.querySelector<HTMLInputElement>('.dcu-nav-search input')!
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    await act(async () => { setValue.call(input, '知网'); input.dispatchEvent(new Event('input', { bubbles: true })) })
    expect(document.querySelectorAll('.dcu-nav-card')).toHaveLength(1)
    await act(async () => { setValue.call(input, ''); input.dispatchEvent(new Event('input', { bubbles: true })) })

    /* 有草稿时整块收进 0 高度的格子，且对外不可见。 */
    await act(async () => { draft = '输入内容'; listeners.forEach(listener => listener()) })
    expect(document.querySelector('.dcu-nav-collapse')?.getAttribute('data-has-draft')).toBe('true')
    expect(document.querySelector('.dcu-nav')?.getAttribute('aria-hidden')).toBe('true')
    await act(async () => { draft = ''; listeners.forEach(listener => listener()) })
    expect(document.querySelector('.dcu-nav')?.getAttribute('aria-hidden')).toBe('false')

    /* 离开新建页（phase 变了）就撤掉 portal。 */
    await act(async () => { main.dataset.phase = 'active' })
    expect(document.querySelector('.dcu-nav')).toBeNull()
    expect(main.textContent).toBe('原标志和文案')
  } finally {
    await act(async () => root.unmount())
    expect(document.querySelector('.dcu-nav')).toBeNull()
    vi.unstubAllGlobals()
    document.body.innerHTML = ''
  }
})

test('切换会话时草稿订阅跟随新输入状态，释放旧订阅', () => {
  function store(draft: string) {
    const listeners = new Set<() => void>()
    return { listeners, getSnapshot: () => ({ draft }), subscribe: (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn) } } }
  }
  const selection = store(''), first = store(''), second = store('已有草稿')
  let current = first
  const source = createDraftPresenceSource(selection, () => current)
  const stop = source.subscribe(() => {})
  expect(source.getSnapshot()).toBe(false)
  expect(first.listeners.size).toBe(1)
  current = second
  selection.listeners.forEach(fn => fn())
  expect(source.getSnapshot()).toBe(true)
  expect(first.listeners.size).toBe(0)
  expect(second.listeners.size).toBe(1)
  stop()
  expect(selection.listeners.size + second.listeners.size).toBe(0)
})
