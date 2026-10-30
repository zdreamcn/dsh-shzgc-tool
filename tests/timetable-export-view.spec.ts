// @vitest-environment jsdom
/**
 * 视图级导出测试：验证「导出成功后弹窗出现」。
 *
 * 这一层是必须的：单张导出的按钮和结果弹窗在同一个 return 分支里，
 * 之前只给结果弹窗组件写了单元测试，没覆盖「它到底有没有被渲染到
 * 用户看到的那个分支上」，于是班级/场地课表导出后毫无提示。
 */
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, expect, test } from 'vitest'
import { ClassTimetableView } from '../src/client/ClassTimetableView.tsx'
import { RoomTimetableView } from '../src/client/RoomTimetableView.tsx'
import { zh } from '../src/client/locales.ts'

/*
 * 每个用例前清空持久化缓存。
 *
 * 页面现在会把筛选条件和结果写进 localStorage（跨宿主卸载保留），
 * 而 jsdom 的 localStorage 在同一个测试文件里是**共享**的 ——
 * 不清的话，上一个用例留下的「已加载」状态会带进下一个，
 * 让它跳过首屏加载、拿不到 mock 里的班级列表。
 */
beforeEach(() => {
  window.localStorage.clear()
})

const t = ((key: string) => (zh as Record<string, string>)[key] ?? key) as never

type Rendered = { container: HTMLDivElement; unmount: () => void }

function render(element: React.ReactElement): Rendered {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  act(() => { root.render(element) })
  return { container, unmount: () => { act(() => root.unmount()); container.remove() } }
}

/** 班级课表的接口响应：列表 + 指定班级的课表。 */
const CLASS_LIST = {
  ok: true,
  mode: 'list',
  filterOptions: {
    years: [{ value: '2026', label: '2026-2027' }],
    terms: [{ value: '3', label: '1' }],
    grades: [], colleges: [], majors: [], campuses: [],
    current: { xnm: '2026', xqm: '3' },
  },
  classes: [{
    bhId: 'B1', name: '计科2301', grade: '2023', major: '计算机',
    college: '信息工程学院', campus: '北校区', students: '40', term: '2026-2027 第1学期',
  }],
}

const CLASS_TIMETABLE = {
  ok: true,
  mode: 'timetable',
  termLabel: '2026-2027 第1学期',
  courseCount: 2,
  cells: [
    { weekday: 1, section: 1, course: 'Linux操作系统', room: '机房301', weeks: '1-18周', classes: '计科2301', teacher: '张梦翔' },
    { weekday: 2, section: 2, course: '计算机网络基础', room: '教学楼201', weeks: '1-18周', classes: '计科2301', teacher: '张梦翔' },
  ],
}

/** 场地课表的接口响应。 */
const ROOM_LIST = {
  ok: true,
  mode: 'list',
  filterOptions: {
    years: [{ value: '2026', label: '2026-2027' }],
    terms: [{ value: '3', label: '1' }],
    campuses: [{ value: '北校区', label: '北校区' }],
    buildings: [{ value: '1号楼', label: '1号楼' }],
    current: { xnm: '2026', xqm: '3', campus: '北校区' },
  },
  rooms: [{
    cdId: 'R1', name: '101', code: 'B101', building: '1号楼',
    category: '普通教室', seats: '60', campus: '北校区', term: '2026-2027 第1学期',
  }],
}

const ROOM_TIMETABLE = {
  ok: true,
  mode: 'timetable',
  termLabel: '2026-2027 第1学期',
  roomLabel: '101（1号楼）',
  weekLabel: '',
  courseCount: 1,
  cells: [
    { weekday: 1, section: 1, course: 'Linux操作系统', room: '101', weeks: '1-18周', classes: '计科2301', teacher: '张梦翔' },
  ],
}

/**
 * 装一个假的 fetch 与导出服务。
 *
 * 导出路由直接返回成功，这样能聚焦「成功后是否弹窗」，
 * 不被目录选择与真实浏览器干扰。
 */
function installFetch(listBody: unknown, timetableBody: unknown): () => void {
  const original = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.includes('timetable-pdf')) {
      return new Response(JSON.stringify({ ok: true, files: ['C:\\out\\课表.pdf'], failures: [] }), {
        status: 200, headers: { 'content-type': 'application/json' },
      })
    }
    const body = /bhId=|cdId=/.test(url) ? timetableBody : listBody
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  return () => { globalThis.fetch = original }
}

/** 等 hook 的首屏与列表请求跑完。 */
async function settle(): Promise<void> {
  await act(async () => { await Promise.resolve() })
  await act(async () => { await Promise.resolve() })
  await act(async () => { await Promise.resolve() })
}

test('班级课表：单张导出成功后必须弹窗告知', async () => {
  const restore = installFetch(CLASS_LIST, CLASS_TIMETABLE)
  // 目录选择直接返回一个目录，模拟用户在原生对话框里选好
  const pickDirectory = async (): Promise<string | null> => 'C:\\out'
  const view = render(createElement(ClassTimetableView, { t, pickDirectory }))
  try {
    await settle()
    // 进入某个班级的课表视图
    const row = view.container.querySelector('[data-dcu-class-row="B1"]') as HTMLButtonElement
    expect(row, '必须先渲染出班级列表').not.toBeNull()
    await act(async () => { row.click() })
    await settle()

    const exportBtn = view.container.querySelector('[data-dcu-export-one]') as HTMLButtonElement
    expect(exportBtn, '课表视图必须有「导出 PDF」按钮').not.toBeNull()
    expect(exportBtn.disabled).toBe(false)

    await act(async () => { exportBtn.click() })
    await settle()

    // 核心断言：导出后必须有结果弹窗，且写明保存位置
    const dialog = view.container.querySelector('[data-dcu-export-result]')
    expect(dialog, '单张导出成功后必须弹出结果提示').not.toBeNull()
    expect(dialog!.textContent).toContain('导出完成')
    expect(view.container.querySelector('[data-dcu-export-result-dir]')?.textContent).toBe('C:\\out')
  } finally {
    view.unmount()
    restore()
  }
})

test('场地课表：单张导出成功后必须弹窗告知', async () => {
  const restore = installFetch(ROOM_LIST, ROOM_TIMETABLE)
  const pickDirectory = async (): Promise<string | null> => 'C:\\out'
  const view = render(createElement(RoomTimetableView, { t, pickDirectory }))
  try {
    await settle()
    const row = view.container.querySelector('[data-dcu-room-row="R1"]') as HTMLButtonElement
    expect(row, '必须先渲染出场地列表').not.toBeNull()
    await act(async () => { row.click() })
    await settle()

    const exportBtn = view.container.querySelector('[data-dcu-export-one]') as HTMLButtonElement
    expect(exportBtn, '课表视图必须有「导出 PDF」按钮').not.toBeNull()

    await act(async () => { exportBtn.click() })
    await settle()

    const dialog = view.container.querySelector('[data-dcu-export-result]')
    expect(dialog, '单张导出成功后必须弹出结果提示').not.toBeNull()
    expect(dialog!.textContent).toContain('导出完成')
    expect(view.container.querySelector('[data-dcu-export-result-dir]')?.textContent).toBe('C:\\out')
  } finally {
    view.unmount()
    restore()
  }
})

test('班级课表：导出失败也必须弹窗，并说明原因', async () => {
  const original = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.includes('timetable-pdf')) {
      return new Response(JSON.stringify({ ok: false, error: '未找到 Chrome 或 Edge，无法生成 PDF。' }), {
        status: 200, headers: { 'content-type': 'application/json' },
      })
    }
    const body = /bhId=|cdId=/.test(url) ? CLASS_TIMETABLE : CLASS_LIST
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  const pickDirectory = async (): Promise<string | null> => 'C:\\out'
  const view = render(createElement(ClassTimetableView, { t, pickDirectory }))
  try {
    await settle()
    const row = view.container.querySelector('[data-dcu-class-row="B1"]') as HTMLButtonElement
    await act(async () => { row.click() })
    await settle()
    const exportBtn = view.container.querySelector('[data-dcu-export-one]') as HTMLButtonElement
    await act(async () => { exportBtn.click() })
    await settle()

    const dialog = view.container.querySelector('[data-dcu-export-result]')
    expect(dialog, '导出失败也必须弹窗').not.toBeNull()
    expect(dialog!.textContent).toContain('导出失败')
    expect(dialog!.textContent).toContain('未找到 Chrome 或 Edge')
  } finally {
    view.unmount()
    globalThis.fetch = original
  }
})

test('班级课表：用户取消目录选择时不弹窗、不报错', async () => {
  const restore = installFetch(CLASS_LIST, CLASS_TIMETABLE)
  // 返回 null 表示用户点了「取消」
  const pickDirectory = async (): Promise<string | null> => null
  const view = render(createElement(ClassTimetableView, { t, pickDirectory }))
  try {
    await settle()
    const row = view.container.querySelector('[data-dcu-class-row="B1"]') as HTMLButtonElement
    await act(async () => { row.click() })
    await settle()
    const exportBtn = view.container.querySelector('[data-dcu-export-one]') as HTMLButtonElement
    await act(async () => { exportBtn.click() })
    await settle()

    expect(view.container.querySelector('[data-dcu-export-result]'), '取消不应弹结果窗').toBeNull()
  } finally {
    view.unmount()
    restore()
  }
})
