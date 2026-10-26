// @vitest-environment jsdom
/**
 * 带班课表：配色键。
 *
 * 需求：必须「课程名 + 授课教师」都相同才同色。
 *
 * 注：教室不统一的红色角标（「教室不一」）已按需求整体移除，
 * 相应的冲突检测函数与视图断言一并删除；这里保留一条反向断言，
 * 确保那套标记不会又冒出来。
 */
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test, beforeEach } from 'vitest'
import { MyClassesTimetableView, todayWeekday } from '../src/client/MyClassesTimetableView.tsx'
import { courseColorKey } from '../src/client/my-classes-colors.ts'
import { MY_CLASSES_STORAGE_KEY } from '../src/client/my-classes.ts'
import { zh } from '../src/client/locales.ts'

const t = ((key: string) => (zh as Record<string, string>)[key] ?? key) as never

// ---- 配色键：课程 + 教师 ----
test('配色键：课程相同但教师不同，必须是不同的键', () => {
  expect(courseColorKey('高等数学', '丁源')).toBe(courseColorKey('高等数学', '丁源'))
  expect(courseColorKey('高等数学', '丁源')).not.toBe(courseColorKey('高等数学', '王五'))
  expect(courseColorKey('高等数学', '丁源')).not.toBe(courseColorKey('线性代数', '丁源'))
  // 教师缺省与空串等价，不能因此分裂成两种颜色
  expect(courseColorKey('高等数学', undefined)).toBe(courseColorKey('高等数学', ''))
})

// ---- 视图层 ----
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

/**
 * 班级一：丁源在 301 上高数（第1节）、王五在 301 上高数（第2节）
 * 班级二：丁源在 302 上高数（第1节）
 *
 * 注意：数据必须落在「今天」那一列，否则视图默认显示当天会是空的。
 * 这里用 todayWeekday() 取今天，避免测试依赖运行日是周几。
 */
function timetableFor(bhId: string) {
  const today = todayWeekday()
  const cells = bhId === 'B1'
    ? [
      { weekday: today, section: 1, course: '高等数学', room: '301', weeks: '1-18周', classes: '班级一', teacher: '丁源' },
      { weekday: today, section: 2, course: '高等数学', room: '301', weeks: '1-18周', classes: '班级一', teacher: '王五' },
    ]
    : [
      { weekday: today, section: 1, course: '高等数学', room: '302', weeks: '1-18周', classes: '班级二', teacher: '丁源' },
    ]
  return { ok: true, mode: 'timetable', termLabel: '2026-2027 第1学期', courseCount: cells.length, cells }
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

test('视图：同课不同师必须显示不同底色', async () => {
  const restore = installFetch()
  window.localStorage.setItem(MY_CLASSES_STORAGE_KEY, JSON.stringify(['B1']))
  const view = render()
  try {
    await settle()
    const cells = [...view.container.querySelectorAll('.dcu-my-cell[data-empty="false"]')]
    // 两格都是「高等数学」，但老师不同 → 底色必须不同
    const bgs = cells.map(cell => /--kt-bg:\s*([^;]+)/.exec(cell.getAttribute('style') ?? '')?.[1]?.trim() ?? '')
    expect(bgs).toHaveLength(2)
    expect(bgs[0]).not.toBe(bgs[1])
  } finally {
    view.unmount()
    restore()
  }
})

test('视图：不再出现「教室不一」标记', async () => {
  const restore = installFetch()
  window.localStorage.setItem(MY_CLASSES_STORAGE_KEY, JSON.stringify(['B1', 'B2']))
  const view = render()
  try {
    await settle()
    // 丁源的高数跨 301/302，旧版本会在两格上标红；现在必须完全干净
    expect(view.container.querySelectorAll('[data-dcu-room-flag]')).toHaveLength(0)
    expect(view.container.querySelectorAll('[data-room-conflict]')).toHaveLength(0)
    expect(view.container.textContent ?? '').not.toContain('教室不一')
    expect(view.container.textContent ?? '').not.toContain('教室不统一')
  } finally {
    view.unmount()
    restore()
  }
})
