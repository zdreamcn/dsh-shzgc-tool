// @vitest-environment jsdom
/**
 * 带班课表：冻结表头/节次列 + 左键拖拽平移。
 *
 * 需求：
 *   1. 出现横/纵向滚动条时，班级名那一行、第1/2节那一列冻结；
 *   2. 鼠标左键按住可拖动课表，像抓手挪动纸面（双向）。
 */
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test, beforeEach } from 'vitest'
import { MyClassesTimetableView } from '../src/client/MyClassesTimetableView.tsx'
import {
  DRAG_THRESHOLD_PX, beginDrag, clampScroll, dragScroll, passedThreshold,
} from '../src/client/timetable-drag.ts'
import { MY_CLASSES_STORAGE_KEY } from '../src/client/my-classes.ts'
import { zh } from '../src/client/locales.ts'

const t = ((key: string) => (zh as Record<string, string>)[key] ?? key) as never

// ---- 拖拽纯逻辑 ----
test('拖拽：未超过阈值不算拖拽，超过才算', () => {
  const state = beginDrag(100, 100, 0, 0)
  // 位移 2px：低于阈值，应按点击处理
  expect(passedThreshold(state, 102, 100)).toBe(false)
  expect(passedThreshold(state, 100, 102)).toBe(false)
  // 达到阈值
  expect(passedThreshold(state, 100 + DRAG_THRESHOLD_PX, 100)).toBe(true)
  expect(passedThreshold(state, 100, 100 + DRAG_THRESHOLD_PX)).toBe(true)
})

test('拖拽：方向是反的（抓手挪动纸面）', () => {
  const state = beginDrag(100, 100, 200, 300)
  // 指针往右下拖 50px → 内容跟着走，scroll 反而减小
  const moved = dragScroll(state, 150, 150)
  expect(moved.scrollLeft).toBe(150)
  expect(moved.scrollTop).toBe(250)
  expect(moved.active).toBe(true)

  // 指针往左上拖 → scroll 增大
  const back = dragScroll(state, 60, 70)
  expect(back.scrollLeft).toBe(240)
  expect(back.scrollTop).toBe(330)
})

test('拖拽：滚动位置夹在合法范围内，不越界不回弹', () => {
  expect(clampScroll(-50, 100)).toBe(0)
  expect(clampScroll(150, 100)).toBe(100)
  expect(clampScroll(50, 100)).toBe(50)
  expect(clampScroll(Number.NaN, 100)).toBe(0)
  // 容器不可滚时 max=0，任何值都归 0
  expect(clampScroll(30, 0)).toBe(0)
})

// ---- 视图 ----
const CLASSES = [
  { bhId: 'B1', name: '班级一', grade: '2023', major: '光伏', college: '新能源学院', campus: '北校区', students: '40', term: '2026-2027 第1学期' },
  { bhId: 'B2', name: '班级二', grade: '2023', major: '光伏', college: '新能源学院', campus: '北校区', students: '41', term: '2026-2027 第1学期' },
]

const LIST_BODY = {
  ok: true, mode: 'list',
  filterOptions: {
    years: [{ value: '2026', label: '2026-2027' }], terms: [{ value: '3', label: '1' }],
    grades: [], colleges: [], majors: [], campuses: [],
    current: { xnm: '2026', xqm: '3' },
  },
  classes: CLASSES,
}

function timetableFor(bhId: string) {
  const today = new Date().getDay()
  const weekday = today === 0 ? 7 : today
  const cells = [{ weekday, section: 1, course: '高等数学', room: '301', weeks: '1-18周', classes: bhId, teacher: '丁源' }]
  return { ok: true, mode: 'timetable', termLabel: '2026-2027 第1学期', courseCount: 1, cells }
}

function installFetch(): () => void {
  const original = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.includes('class-cascade')) {
      return new Response(JSON.stringify({ campuses: [], colleges: [], majors: [], grades: [] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    const match = /bhId=([^&]+)/.exec(url)
    const body = match === null ? LIST_BODY : timetableFor(decodeURIComponent(match[1]!))
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  return () => { globalThis.fetch = original }
}

async function settle(): Promise<void> {
  for (let i = 0; i < 12; i += 1) await act(async () => { await Promise.resolve() })
}

function render(): { container: HTMLDivElement; unmount: () => void } {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  act(() => { root.render(createElement(MyClassesTimetableView, { t })) })
  return { container, unmount: () => { act(() => root.unmount()); container.remove() } }
}

beforeEach(() => { window.localStorage.clear() })

test('视图：滚动容器双向滚动，高度由 flex 撑满（不写死上限）', async () => {
  const restore = installFetch()
  window.localStorage.setItem(MY_CLASSES_STORAGE_KEY, JSON.stringify(['B1', 'B2']))
  const view = render()
  try {
    await settle()
    const scroll = view.container.querySelector('[data-dcu-my-scroll]')
    expect(scroll, '必须有滚动容器').not.toBeNull()
    expect(scroll!.className).toContain('dcu-my-scroll')
    /*
     * 关键：纵向必须能滚。早先 overflow-y:hidden，10 节课会被直接裁掉，
     * 表头冻结也就失去意义了。这里直接检查样式规则本身。
     */
    const style = [...view.container.querySelectorAll('style')].map(node => node.textContent).join('\n')
    const rule = /\.dcu-my-scroll\{([^}]*)\}/.exec(style)?.[1] ?? ''
    expect(rule, '.dcu-my-scroll 必须定义滚动规则').not.toBe('')
    expect(rule).toMatch(/overflow:auto/)
    expect(rule).not.toMatch(/overflow-y:hidden/)
    /*
     * 高度必须由 flex 撑满，不能再写死 vh 上限。
     * 需求：容器底部距窗口 20px，课表区应尽量大。
     */
    expect(rule).toMatch(/flex:1/)
    expect(rule).toMatch(/min-height:0/)
    expect(rule).not.toMatch(/max-height:min\(72vh/)
    // 面板要撑满工作台内容区，否则 flex:1 没有参照高度
    const panelRule = /\.dcu-my-panel\{([^}]*)\}/.exec(style)?.[1] ?? ''
    expect(panelRule).toMatch(/height:100%/)
    expect(panelRule).toMatch(/min-height:0/)
  } finally {
    view.unmount()
    restore()
  }
})

test('视图：表头行与节次列必须用 sticky 冻结', async () => {
  const restore = installFetch()
  window.localStorage.setItem(MY_CLASSES_STORAGE_KEY, JSON.stringify(['B1', 'B2']))
  const view = render()
  try {
    await settle()
    const grid = view.container.querySelector('[data-dcu-my-grid]')!
    expect(grid).not.toBeNull()
    // 班级列表头与节次列都必须存在（样式在 <style> 里，检查选择器规则）
    const style = [...view.container.querySelectorAll('style')].map(node => node.textContent).join('\n')
    expect(style).toMatch(/\.dcu-my-corner,\.dcu-my-col\{position:sticky;top:0/)
    expect(style).toMatch(/\.dcu-my-slot\{[^}]*position:sticky;left:0/)
    // 左上角要同时冻结两个方向，层级最高
    expect(style).toMatch(/\.dcu-my-corner\{left:0;z-index:5\}/)
    // 冻结元素底色必须不透明，否则滚动内容会透出来
    expect(style).toMatch(/\.dcu-my-corner,\.dcu-my-col,\.dcu-my-slot,\.dcu-my-cell\{background:/)
    // 拖拽态要有抓手光标；默认也是抓手（暗示可拖）
    expect(style).toMatch(/cursor:grabbing/)
    expect(style).toMatch(/\.dcu-my-scroll\{[^}]*cursor:grab/)
  } finally {
    view.unmount()
    restore()
  }
})

test('视图：左键按下并拖动会改变滚动位置，小位移不算拖拽', async () => {
  const restore = installFetch()
  window.localStorage.setItem(MY_CLASSES_STORAGE_KEY, JSON.stringify(['B1', 'B2']))
  const view = render()
  try {
    await settle()
    const scroll = view.container.querySelector('[data-dcu-my-scroll]') as HTMLDivElement
    expect(scroll).not.toBeNull()

    // jsdom 里没有真实布局，手动给出可滚动的尺寸
    Object.defineProperty(scroll, 'scrollWidth', { value: 1200, configurable: true })
    Object.defineProperty(scroll, 'clientWidth', { value: 400, configurable: true })
    Object.defineProperty(scroll, 'scrollHeight', { value: 1200, configurable: true })
    Object.defineProperty(scroll, 'clientHeight', { value: 400, configurable: true })
    scroll.scrollLeft = 100
    scroll.scrollTop = 100

    // 按下：从容器内开始
    const rect = { left: 0, top: 0, width: 400, height: 400 }
    scroll.getBoundingClientRect = () => ({ ...rect, right: 400, bottom: 400, x: 0, y: 0, toJSON: () => rect }) as DOMRect

    await act(async () => {
      scroll.dispatchEvent(new PointerEvent('pointerdown', { button: 0, clientX: 200, clientY: 200, bubbles: true }))
    })
    // 小位移：低于阈值，不应滚动
    await act(async () => {
      window.dispatchEvent(new PointerEvent('pointermove', { clientX: 201, clientY: 201, bubbles: true }))
    })
    expect(scroll.scrollLeft).toBe(100)

    // 大位移：向左上拖 60px → scroll 增加 60
    await act(async () => {
      window.dispatchEvent(new PointerEvent('pointermove', { clientX: 140, clientY: 140, bubbles: true }))
    })
    expect(scroll.scrollLeft).toBe(160)
    expect(scroll.scrollTop).toBe(160)
    // 拖拽中容器要有标记（样式据此切抓手）
    expect(scroll.getAttribute('data-dragging')).toBe('true')

    // 松手后标记清除
    await act(async () => {
      window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }))
    })
    expect(scroll.getAttribute('data-dragging')).toBeNull()
  } finally {
    view.unmount()
    restore()
  }
})

test('视图：右键不触发拖拽', async () => {
  const restore = installFetch()
  window.localStorage.setItem(MY_CLASSES_STORAGE_KEY, JSON.stringify(['B1']))
  const view = render()
  try {
    await settle()
    const scroll = view.container.querySelector('[data-dcu-my-scroll]') as HTMLDivElement
    Object.defineProperty(scroll, 'scrollWidth', { value: 1200, configurable: true })
    Object.defineProperty(scroll, 'clientWidth', { value: 400, configurable: true })
    scroll.scrollLeft = 100
    const rect = { left: 0, top: 0, width: 400, height: 400 }
    scroll.getBoundingClientRect = () => ({ ...rect, right: 400, bottom: 400, x: 0, y: 0, toJSON: () => rect }) as DOMRect

    await act(async () => {
      scroll.dispatchEvent(new PointerEvent('pointerdown', { button: 2, clientX: 200, clientY: 200, bubbles: true }))
      window.dispatchEvent(new PointerEvent('pointermove', { clientX: 100, clientY: 100, bubbles: true }))
    })
    expect(scroll.scrollLeft).toBe(100)
  } finally {
    view.unmount()
    restore()
  }
})
