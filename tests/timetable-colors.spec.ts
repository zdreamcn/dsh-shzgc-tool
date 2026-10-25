// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test } from 'vitest'
import { TimetableGrid } from '../src/client/TimetableGrid.tsx'
import { buildTimetable, type Timetable } from '../src/client/timetable-data.ts'
import { zh } from '../src/client/locales.ts'

const t = (k: string) => (zh as Record<string, string>)[k] ?? k

/** 造一张课表：每门课占一格，覆盖 7 天 × 10 节。 */
function tableOf(courses: readonly string[]): Timetable {
  const cells = courses.map((course, index) => ({
    weekday: (index % 7) + 1,
    section: Math.floor(index / 7) + 1,
    course,
    room: `教室${index}`,
    weeks: '1-18周',
    classes: '班01',
    teacher: `老师${index}`,
  }))
  return buildTimetable(cells)
}

/** 真实教务课表的典型规模：一门课有 12 门以上不同课程很常见。 */
const COURSES = [
  'Linux操作系统', '计算机网络基础', '劳动教育（班会）Ⅰ', '高等数学', '大学英语', '体育',
  '思想道德与法治', '职业生涯规划', '信息技术基础', '程序设计基础', '数据库原理', 'Web前端开发',
  'Python程序设计', '心理健康教育', '军事理论', '安全教育',
]

function render(timetable: Timetable): { container: HTMLDivElement; unmount: () => void } {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  act(() => { root.render(createElement(TimetableGrid, { timetable, t })) })
  return { container, unmount: () => { act(() => root.unmount()); container.remove() } }
}

/** 取每个有课格子的课程名 → 该格实际生效的底色。 */
function colorsByCourse(container: HTMLElement): Map<string, Set<string>> {
  const map = new Map<string, Set<string>>()
  for (const cell of container.querySelectorAll('.dcu-ttw-cell[data-empty="false"]')) {
    const course = cell.getAttribute('data-course') ?? ''
    const style = cell.getAttribute('style') ?? ''
    const match = /--kt-bg:\s*([^;]+)/.exec(style)
    const bg = match?.[1]?.trim() ?? ''
    const set = map.get(course) ?? new Set<string>()
    set.add(bg)
    map.set(course, set)
  }
  return map
}

test('不同课程名必须得到不同底色（16 门课，远超 8 档调色板）', () => {
  const view = render(tableOf(COURSES))
  try {
    const byCourse = colorsByCourse(view.container)
    expect(byCourse.size).toBe(COURSES.length)

    // 每门课自身只允许一种颜色（同课同色）
    for (const [course, bgs] of byCourse) {
      expect(bgs.size, `「${course}」在表内出现了 ${bgs.size} 种颜色，同课必须同色`).toBe(1)
    }

    // 不同课程之间不得同色 —— 这正是用户反复反馈的问题
    const seen = new Map<string, string>()
    for (const [course, bgs] of byCourse) {
      const bg = [...bgs][0]!
      expect(bg.length, `「${course}」没有取到底色`).toBeGreaterThan(0)
      const clash = seen.get(bg)
      expect(clash, `「${course}」与「${clash}」底色相同（${bg}），不同课程名必须不同色`).toBeUndefined()
      seen.set(bg, course)
    }
    expect(seen.size, '16 门课必须有 16 种不同底色').toBe(COURSES.length)
  } finally {
    view.unmount()
  }
})

test('同一门课跨多个格子颜色一致，且颜色不随格子顺序变化', () => {
  const cells = [
    { weekday: 1, section: 1, course: 'A课', room: 'R1', weeks: '1-8周', classes: 'C1' },
    { weekday: 3, section: 5, course: 'B课', room: 'R2', weeks: '1-8周', classes: 'C2' },
    { weekday: 5, section: 2, course: 'A课', room: 'R1', weeks: '1-8周', classes: 'C1' },
  ]
  const view = render(buildTimetable(cells))
  try {
    const byCourse = colorsByCourse(view.container)
    expect(byCourse.get('A课')!.size).toBe(1)
    const a = [...byCourse.get('A课')!][0]!
    const b = [...byCourse.get('B课')!][0]!
    expect(a).not.toBe(b)

    // 反过来喂同样的数据，颜色分配必须一致（稳定，不随机）
    const reversed = render(buildTimetable([...cells].reverse()))
    try {
      const again = colorsByCourse(reversed.container)
      expect([...again.get('A课')!][0]).toBe(a)
      expect([...again.get('B课')!][0]).toBe(b)
    } finally {
      reversed.unmount()
    }
  } finally {
    view.unmount()
  }
})

test('空课表不崩溃，且不产生任何配色格子', () => {
  const view = render({})
  try {
    expect(view.container.querySelectorAll('.dcu-ttw-cell[data-empty="false"]').length).toBe(0)
    expect(view.container.querySelectorAll('.dcu-ttw-cell[data-empty="true"]').length).toBe(70)
  } finally {
    view.unmount()
  }
})
