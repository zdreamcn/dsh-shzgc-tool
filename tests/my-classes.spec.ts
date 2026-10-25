// @vitest-environment jsdom
/**
 * 带班课表流程测试。
 *
 * 需求：
 *   1. 首次进入弹模态框，让老师勾选自己带了哪些班；
 *   2. 勾选后直接显示「当天」的课表（今天周一就显示周一）；
 *   3. 排版为「节次 × 班级」网格，可左右切换星期。
 */
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test, beforeEach } from 'vitest'
import {
  MyClassesTimetableView, shiftWeekday, todayWeekday, weekdayName,
} from '../src/client/MyClassesTimetableView.tsx'
import { MY_CLASSES_STORAGE_KEY, readMyClassIds } from '../src/client/my-classes.ts'
import { zh } from '../src/client/locales.ts'

const t = ((key: string) => (zh as Record<string, string>)[key] ?? key) as never

const CLASSES = [
  { bhId: 'B1', name: '班级一', grade: '2023', major: '光伏', college: '新能源学院', campus: '北校区', students: '40', term: '2026-2027 第1学期' },
  { bhId: 'B2', name: '班级二', grade: '2023', major: '光伏', college: '新能源学院', campus: '北校区', students: '41', term: '2026-2027 第1学期' },
  { bhId: 'B3', name: '班级三', grade: '2023', major: '机电', college: '机电学院', campus: '北校区', students: '38', term: '2026-2027 第1学期' },
]

const LIST_BODY = {
  ok: true,
  mode: 'list',
  filterOptions: {
    years: [{ value: '2026', label: '2026-2027' }],
    terms: [{ value: '3', label: '1' }],
    grades: [], colleges: [], majors: [], campuses: [],
    current: { xnm: '2026', xqm: '3' },
  },
  classes: CLASSES,
}

/** 每个班在不同星期放不同课程，便于验证「显示的是当天」。 */
function timetableBody(bhId: string) {
  const courseOf: Record<string, string> = { B1: '体育与健康III', B2: '太阳能光伏理化基础', B3: '高等数学' }
  const cells = []
  // 周一到周日各放一节，课程名带星期后缀，方便断言取到的是哪一天
  for (let day = 1; day <= 7; day += 1) {
    cells.push({
      weekday: day, section: 1,
      course: `${courseOf[bhId] ?? '课程'}${day}`,
      room: '光伏实训室', weeks: '1-18周', classes: '班级', teacher: '丁源',
    })
  }
  return { ok: true, mode: 'timetable', termLabel: '2026-2027 第1学期', courseCount: 7, cells }
}

function installFetch(): () => void {
  const original = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.includes('class-cascade')) {
      return new Response(JSON.stringify({ campuses: [], colleges: [], majors: [], grades: [] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    const match = /bhId=([^&]+)/.exec(url)
    const body = match === null ? LIST_BODY : timetableBody(decodeURIComponent(match[1]!))
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  return () => { globalThis.fetch = original }
}

async function settle(): Promise<void> {
  for (let i = 0; i < 8; i += 1) await act(async () => { await Promise.resolve() })
}

function render(): { container: HTMLDivElement; unmount: () => void } {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  act(() => { root.render(createElement(MyClassesTimetableView, { t })) })
  return { container, unmount: () => { act(() => root.unmount()); container.remove() } }
}

beforeEach(() => { window.localStorage.clear() })

// ---- 纯函数：星期计算 ----
test('星期计算：今天换算正确，左右切换循环', () => {
  // 2026-10-26 是周一
  expect(todayWeekday(new Date(2026, 9, 26))).toBe(1)
  // 2026-10-25 是周日 → 应换算成 7，不是 0
  expect(todayWeekday(new Date(2026, 9, 25))).toBe(7)
  expect(shiftWeekday(1, -1)).toBe(7)
  expect(shiftWeekday(7, 1)).toBe(1)
  expect(shiftWeekday(3, 2)).toBe(5)
  expect(weekdayName(1)).toBe('周一')
  expect(weekdayName(7)).toBe('周日')
})

test('首次进入：弹勾选引导，未勾选前不显示网格', async () => {
  const restore = installFetch()
  const view = render()
  try {
    await settle()
    expect(view.container.querySelector('[data-dcu-my-first]'), '首次进入必须提示先勾选班级').not.toBeNull()
    expect(view.container.querySelector('[data-dcu-my-grid]'), '未勾选前不应显示课表网格').toBeNull()
    expect(readMyClassIds()).toBeUndefined()
  } finally {
    view.unmount()
    restore()
  }
})

test('勾选后直接显示当天课表，每个勾选的班占一列', async () => {
  const restore = installFetch()
  const view = render()
  try {
    await settle()
    const open = view.container.querySelector('[data-dcu-my-open]') as HTMLButtonElement
    await act(async () => { open.click() })

    // 勾班级一、班级三
    for (const id of ['B1', 'B3']) {
      const input = view.container.querySelector(`[data-dcu-my-item="${id}"] input`) as HTMLInputElement
      await act(async () => { input.click() })
    }
    const confirm = view.container.querySelector('[data-dcu-my-confirm]') as HTMLButtonElement
    await act(async () => { confirm.click() })
    await settle()

    // 直接出网格，两列
    const cols = [...view.container.querySelectorAll('[data-dcu-my-col] .dcu-my-col-name')].map(n => n.textContent)
    expect(cols).toEqual(['班级一', '班级三'])
    expect(readMyClassIds()?.sort()).toEqual(['B1', 'B3'])

    // 显示的是「今天」那一列的数据，不是固定周一
    const today = todayWeekday()
    const dayLabel = view.container.querySelector('[data-dcu-my-day]')
    expect(dayLabel?.textContent).toContain(weekdayName(today))

    // 第一节课的课程名应带今天的后缀
    const firstRowCourses = [...view.container.querySelectorAll('[data-dcu-my-grid] .dcu-my-course')]
      .map(n => n.textContent)
    expect(firstRowCourses).toContain(`体育与健康III${today}`)
    expect(firstRowCourses).toContain(`高等数学${today}`)
  } finally {
    view.unmount()
    restore()
  }
})

test('左右箭头可切换星期，内容跟着变', async () => {
  const restore = installFetch()
  window.localStorage.setItem(MY_CLASSES_STORAGE_KEY, JSON.stringify(['B1']))
  const view = render()
  try {
    await settle()
    const today = todayWeekday()
    const nextDay = shiftWeekday(today, 1)

    const next = view.container.querySelector('[data-dcu-my-next]') as HTMLButtonElement
    await act(async () => { next.click() })
    await settle()

    expect(view.container.querySelector('[data-dcu-my-day]')?.textContent).toContain(weekdayName(nextDay))
    // 课程名带的是「下一天」的后缀，证明切换真的换了数据
    const courses = [...view.container.querySelectorAll('.dcu-my-course')].map(n => n.textContent)
    expect(courses).toContain(`体育与健康III${nextDay}`)

    // 再往回切一次回到今天
    const prev = view.container.querySelector('[data-dcu-my-prev]') as HTMLButtonElement
    await act(async () => { prev.click() })
    await settle()
    expect(view.container.querySelector('[data-dcu-my-day]')?.textContent).toContain(weekdayName(today))
  } finally {
    view.unmount()
    restore()
  }
})

test('刷新后仍按已保存清单显示，不再弹首次引导', async () => {
  const restore = installFetch()
  window.localStorage.setItem(MY_CLASSES_STORAGE_KEY, JSON.stringify(['B2']))
  const view = render()
  try {
    await settle()
    expect(view.container.querySelector('[data-dcu-my-first]')).toBeNull()
    const cols = [...view.container.querySelectorAll('[data-dcu-my-col] .dcu-my-col-name')].map(n => n.textContent)
    expect(cols).toEqual(['班级二'])
  } finally {
    view.unmount()
    restore()
  }
})

test('勾选的班都不在本学期时给出说明', async () => {
  const restore = installFetch()
  window.localStorage.setItem(MY_CLASSES_STORAGE_KEY, JSON.stringify(['GONE-1', 'GONE-2']))
  const view = render()
  try {
    await settle()
    const notice = view.container.querySelector('[data-dcu-my-empty]')
    expect(notice, '勾选的班不在本学期时必须提示').not.toBeNull()
    expect(notice!.textContent).toContain('2')
  } finally {
    view.unmount()
    restore()
  }
})

test('页头「管理我的班级」可随时重选', async () => {
  const restore = installFetch()
  window.localStorage.setItem(MY_CLASSES_STORAGE_KEY, JSON.stringify(['B1']))
  const view = render()
  try {
    await settle()
    expect([...view.container.querySelectorAll('[data-dcu-my-col] .dcu-my-col-name')].map(n => n.textContent)).toEqual(['班级一'])

    const manage = view.container.querySelector('[data-dcu-my-manage]') as HTMLButtonElement
    await act(async () => { manage.click() })
    // 已勾选回显
    const checked = [...view.container.querySelectorAll('[data-dcu-my-item] input')]
      .filter(node => (node as HTMLInputElement).checked)
    expect(checked).toHaveLength(1)

    const b1 = view.container.querySelector('[data-dcu-my-item="B1"] input') as HTMLInputElement
    const b3 = view.container.querySelector('[data-dcu-my-item="B3"] input') as HTMLInputElement
    await act(async () => { b1.click() })
    await act(async () => { b3.click() })
    const confirm = view.container.querySelector('[data-dcu-my-confirm]') as HTMLButtonElement
    await act(async () => { confirm.click() })
    await settle()

    expect([...view.container.querySelectorAll('[data-dcu-my-col] .dcu-my-col-name')].map(n => n.textContent)).toEqual(['班级三'])
    expect(readMyClassIds()).toEqual(['B3'])
  } finally {
    view.unmount()
    restore()
  }
})
