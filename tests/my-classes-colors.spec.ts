// @vitest-environment jsdom
/**
 * 带班课表：配色键与教室冲突。
 *
 * 需求：
 *   1. 必须「课程名 + 授课教师」都相同才同色；
 *   2. 同课同师但教室不同时，格子要有醒目标记（D 方案），
 *      因为辅导员容易跑错教室。
 */
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test, beforeEach } from 'vitest'
import { MyClassesTimetableView, todayWeekday } from '../src/client/MyClassesTimetableView.tsx'
import {
  conflictingRoomKeys, courseColorKey, isRoomConflict, roomsOf,
} from '../src/client/my-classes-colors.ts'
import { buildTimetable } from '../src/client/timetable-data.ts'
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

// ---- 教室冲突检测 ----
test('教室冲突：同课同师不同教室才算冲突', () => {
  // 同一门课同一个老师，在 301 和 302 都上过 → 冲突
  const conflict = buildTimetable([
    { weekday: 1, section: 1, course: '高等数学', room: '301', weeks: '1-8周', classes: 'A', teacher: '丁源' },
    { weekday: 2, section: 1, course: '高等数学', room: '302', weeks: '9-18周', classes: 'A', teacher: '丁源' },
  ])
  expect(conflictingRoomKeys([conflict]).size).toBe(1)
  expect(isRoomConflict(conflictingRoomKeys([conflict]), '高等数学', '丁源')).toBe(true)

  // 同课不同师：不是冲突（换老师本来就换颜色）
  const differentTeacher = buildTimetable([
    { weekday: 1, section: 1, course: '高等数学', room: '301', weeks: '1-8周', classes: 'A', teacher: '丁源' },
    { weekday: 2, section: 1, course: '高等数学', room: '302', weeks: '9-18周', classes: 'A', teacher: '王五' },
  ])
  expect(conflictingRoomKeys([differentTeacher]).size).toBe(0)

  // 同课同师同教室：不是冲突
  const same = buildTimetable([
    { weekday: 1, section: 1, course: '高等数学', room: '301', weeks: '1-8周', classes: 'A', teacher: '丁源' },
    { weekday: 2, section: 1, course: '高等数学', room: '301', weeks: '9-18周', classes: 'A', teacher: '丁源' },
  ])
  expect(conflictingRoomKeys([same]).size).toBe(0)
})

test('教室冲突：跨班级也要判出来', () => {
  // 同一个老师在 A 班在 301、B 班在 302 → 对辅导员就是两个地方
  const classA = buildTimetable([
    { weekday: 1, section: 1, course: '高等数学', room: '301', weeks: '1-18周', classes: 'A', teacher: '丁源' },
  ])
  const classB = buildTimetable([
    { weekday: 1, section: 1, course: '高等数学', room: '302', weeks: '1-18周', classes: 'B', teacher: '丁源' },
  ])
  const conflicts = conflictingRoomKeys([classA, classB])
  expect(conflicts.size).toBe(1)
  expect(roomsOf([classA, classB], '高等数学', '丁源')).toEqual(['301', '302'])
})

test('教室冲突：「未排地点」不算换教室', () => {
  const tt = buildTimetable([
    { weekday: 1, section: 1, course: '体育与健康III', room: '未排地点', weeks: '1-18周', classes: 'A', teacher: '刘晓宁' },
    { weekday: 2, section: 1, course: '体育与健康III', room: '', weeks: '1-18周', classes: 'A', teacher: '刘晓宁' },
  ])
  // 没有实际地点，谈不上跑错，不该告警
  expect(conflictingRoomKeys([tt]).size).toBe(0)
})

// ---- 视图层：颜色与角标 ----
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
 * → 丁源的高数教室不统一（301 vs 302），应标冲突；
 *   王五的高数只在一个教室，不该标。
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

test('视图：教室不统一的格子必须有醒目标记，统一的不标', async () => {
  const restore = installFetch()
  window.localStorage.setItem(MY_CLASSES_STORAGE_KEY, JSON.stringify(['B1', 'B2']))
  const view = render()
  try {
    await settle()
    const flags = [...view.container.querySelectorAll('[data-dcu-room-flag]')]
    // 丁源的高数跨 301/302 → 班级一第1节 与 班级二第1节 两格都要标
    expect(flags.length).toBe(2)

    const conflictCells = [...view.container.querySelectorAll('.dcu-my-cell[data-room-conflict="true"]')]
    expect(conflictCells).toHaveLength(2)
    for (const cell of conflictCells) {
      expect(cell.getAttribute('data-course')).toBe('高等数学')
    }

    // 王五那格教室只有 301，不该标
    const wang = [...view.container.querySelectorAll('.dcu-my-cell[data-empty="false"]')]
      .filter(cell => cell.textContent?.includes('王五'))
    expect(wang).toHaveLength(1)
    expect(wang[0]!.getAttribute('data-room-conflict')).toBe('false')
    expect(wang[0]!.querySelector('[data-dcu-room-flag]')).toBeNull()
  } finally {
    view.unmount()
    restore()
  }
})

test('视图：冲突提示里列出全部教室，便于直接找对地方', async () => {
  const restore = installFetch()
  window.localStorage.setItem(MY_CLASSES_STORAGE_KEY, JSON.stringify(['B1', 'B2']))
  const view = render()
  try {
    await settle()
    const cell = view.container.querySelector('.dcu-my-cell[data-room-conflict="true"]')!
    const title = cell.getAttribute('title') ?? ''
    expect(title).toContain('教室不统一')
    expect(title).toContain('301')
    expect(title).toContain('302')
  } finally {
    view.unmount()
    restore()
  }
})
