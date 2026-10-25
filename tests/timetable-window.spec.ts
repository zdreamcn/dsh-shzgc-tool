// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test } from 'vitest'
import { CodexSidebar } from '../src/client/CodexSidebar.tsx'
import { WorkspacePanel } from '../src/client/WorkspacePanel.tsx'
import { WORKSPACE_PANEL_ID } from '../src/client/workspace-panels.ts'
import { workspaceStore } from '../src/client/workspace-store.ts'
import { zh } from '../src/client/locales.ts'

const t = (k: string) => (zh as Record<string, string>)[k] ?? k

/**
 * 课表数据来自教务接口，不再是写死的示例数据。
 * 这里给出可控的接口响应，让渲染断言不依赖网络与登录态。
 */
const ROSTER = {
  ok: true,
  mode: 'list',
  filterOptions: {
    years: [{ value: '2026', label: '2026-2027', selected: true }],
    terms: [{ value: '3', label: '1', selected: true }],
    current: { xnm: '2026', xqm: '3' },
  },
  teachers: [{ jgh: 'T001', jghId: 'T001', name: '张梦翔', college: '信息工程学院' }],
  self: { jgh: 'T001', name: '张梦翔' },
  termLabel: '2026-2027 第1学期',
}

/** 12 门不同课程，用来验证「不同课程名不同底色」。 */
const COURSE_NAMES = [
  'Linux操作系统', '计算机网络基础', '劳动教育（班会）Ⅰ', '高等数学', '大学英语', '体育',
  '思想道德与法治', '职业生涯规划', '信息技术基础', '程序设计基础', '数据库原理', 'Web前端开发',
]

const TIMETABLE = {
  ok: true,
  mode: 'timetable',
  termLabel: '2026-2027 第1学期',
  teacherLabel: '张梦翔',
  isSelf: true,
  selectedJgh: 'T001',
  courseCount: COURSE_NAMES.length,
  cells: COURSE_NAMES.map((course, index) => ({
    weekday: (index % 5) + 1,
    section: Math.floor(index / 5) + 1,
    course,
    room: `教学楼${100 + index}`,
    weeks: '1-18周',
    classes: '计科2301',
    teacher: '张梦翔',
  })),
}

function installFetch(): () => void {
  const original = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input)
    // 教务登录守卫：点「学校课表」前会先问一次登录态
    if (url.includes('jw-session')) {
      return new Response(JSON.stringify({ ok: true, loggedIn: true, username: 'T001', needsCredentials: false, error: '' }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    const body = url.includes('jgh=') ? TIMETABLE : ROSTER
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  return () => { globalThis.fetch = original }
}

test('点击「学校课表」进入工作台，课表在工作台内渲染', async () => {
  window.localStorage.clear()
  window.localStorage.setItem('dsh-codex-ui.sidebar-expansion.v1', JSON.stringify({ teacher: true }))
  workspaceStore.closeAll()
  const restoreFetch = installFetch()
  let panel: string | null = null
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const ws = document.createElement('div')
  const wsRoot = createRoot(ws)
  const sessions = { ids: [], byId: {} }
  const workspaces = { archivedSessionIds: [], items: [] }
  const accountRemote = {
    getProfile: async () => ({ ok: true, value: { status: 'ready', value: { id: 'u1', name: '张梦翔', contact: null } } }),
  }
  try {
    await act(async () => {
      root.render(createElement(CodexSidebar, {
        width: 240, collapsed: false, renderSlot: () => null, t,
        useSessions: (f: (s: typeof sessions) => unknown) => f(sessions),
        useWorkspaces: (f: (s: typeof workspaces) => unknown) => f(workspaces),
        openSession: () => {}, startSession: () => {}, toggleSidebar: () => {},
        archiveSession: async () => {}, deleteSession: async () => {}, forkSession: async () => {},
        renameSession: async () => {}, openPath: () => {},
        accountRemote,
        selectPanel: (id: string | null) => { panel = id },
      } as never))
      await Promise.resolve()
    })

    // 教师工作分组里应有「学校课表」
    const teacher = container.querySelector('.dcu-extensions-group[data-group="teacher"]')!
    const entry = [...teacher.querySelectorAll('button')].find(b => b.textContent === '学校课表')
    expect(entry).toBeDefined()

    // 点击后切到统一工作台，而不是弹浮动窗口
    await act(async () => { entry!.click() })
    expect(panel).toBe(WORKSPACE_PANEL_ID)
    expect(document.querySelector('.dcu-ttw')).toBeNull()

    // 工作台里渲染课表网格
    document.body.append(ws)
    await act(async () => { wsRoot.render(createElement(WorkspacePanel, { t })) })

    const heads = [...ws.querySelectorAll('.dcu-ttw-head')].map(n => n.textContent)
    const slots = [...ws.querySelectorAll('.dcu-ttw-slot')].map(n => n.textContent)
    // 网格固定渲染 7 天 × 10 节；教务排到周末的课也要能看到
    expect(heads).toEqual(['周一', '周二', '周三', '周四', '周五', '周六', '周日'])
    expect(slots).toHaveLength(10)

    // 每格必须同时有课程名、授课人、地点、班级
    const cells = [...ws.querySelectorAll('.dcu-ttw-cell[data-empty="false"]')]
    expect(cells.length).toBe(COURSE_NAMES.length)
    for (const cell of cells) {
      // 课程名 + 老师 + 地点 + 周次 + 班级：老师有单独一行，元信息共 4 行
      expect(cell.querySelector('.dcu-ttw-course')?.textContent).toBeTruthy()
      expect(cell.querySelector('[data-dcu-teacher]')?.textContent).toBe('张梦翔')
      const metas = [...cell.querySelectorAll('.dcu-ttw-meta')].map(n => n.textContent)
      expect(metas.length).toBe(4)
      expect(metas).toContain('张梦翔')
      expect(metas).toContain('1-18周')
      expect(metas).toContain('计科2301')
    }

    // 核心：不同课程名必须不同底色（12 门课 > 8 档调色板，原实现必然撞色）
    const bgByCourse = new Map<string, string>()
    for (const cell of cells) {
      const course = cell.getAttribute('data-course') ?? ''
      const match = /--kt-bg:\s*([^;]+)/.exec(cell.getAttribute('style') ?? '')
      const bg = match?.[1]?.trim() ?? ''
      expect(bg.length, `「${course}」没有取到底色`).toBeGreaterThan(0)
      const previous = bgByCourse.get(course)
      if (previous !== undefined) expect(bg, `「${course}」同课必须同色`).toBe(previous)
      bgByCourse.set(course, bg)
    }
    expect(bgByCourse.size).toBe(COURSE_NAMES.length)
    const uniqueBgs = new Set(bgByCourse.values())
    expect(uniqueBgs.size, `不同课程名必须不同色，实际 ${bgByCourse.size} 门课只有 ${uniqueBgs.size} 种底色`).toBe(COURSE_NAMES.length)
  } finally {
    await act(async () => wsRoot.unmount())
    ws.remove()
    await act(async () => root.unmount())
    container.remove()
    workspaceStore.closeAll()
    restoreFetch()
  }
})
