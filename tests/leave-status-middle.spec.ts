// @vitest-environment jsdom
/**
 * 有权限账号可见的中间流转状态（1/2/3/4）能否正常渲染。
 *
 * 背景：当前账号可见范围内这四种状态都是 0 条（上游没开放），
 * 所以只能构造数据验证渲染路径，不能靠真实数据。
 *
 * 要验证的点：
 *   1. 徽章文案原样显示（服务端给什么显示什么）
 *   2. 徽章有区分色，不是灰色兜底
 *   3. 状态下拉能选中并作为筛选值传出去
 */
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test, beforeEach } from 'vitest'
import { LeaveApprovalView } from '../src/client/LeaveApprovalView.tsx'
import { zh } from '../src/client/locales.ts'

const t = ((key: string) => (zh as Record<string, string>)[key] ?? key) as never

/** 上游字典的真实文案（含 2/3/4 的长文案）。 */
const DICT = [
  { value: '0', label: '首次提交' },
  { value: '1', label: '重新提交' },
  { value: '2', label: '班主任/辅导员通过，系部分管领导待审核' },
  { value: '3', label: '系部分管领导已审核，学生处待审核' },
  { value: '4', label: '学生处已审核，校领导待审核' },
  { value: '5', label: '终审通过' },
  { value: '6', label: '已销假' },
  { value: '8', label: '学生撤销' },
  { value: '9', label: '已拒绝' },
  { value: '99', label: '老师通过后撤销' },
]

/** 一条请假记录（字段与客户端 LeaveRow 对齐）。 */
type FakeRow = {
  id: string
  studentNo: string
  name: string
  college: string
  major: string
  className: string
  type: string
  reason: string
  destination: string
  startTime: string
  endTime: string
  days: string
  travelType: string
  phone: string
  familyName: string
  familyRelation: string
  familyPhone: string
  createdAt: string
  status: string
  statusStyle: string
  statusKey: string
  hasUploads: boolean
}

function row(id: string, name: string, status: string): FakeRow {
  return {
    id, studentNo: `2025${id}`, name, college: '人工智能学院',
    major: '大数据技术', className: '大数据高25班',
    type: '病假', reason: '测试', destination: '在校内',
    startTime: '2026-10-26 15:30', endTime: '2026-10-26 23:59', days: '1',
    travelType: '市内', phone: '13200000000',
    familyName: '家长', familyRelation: '父亲', familyPhone: '18200000000',
    createdAt: '2026-10-26 15:27:09', status,
    statusStyle: '', statusKey: '', hasUploads: false,
  }
}

const ROWS = [
  row('01', '重新提交同学', '重新提交'),
  row('02', '待系部审核同学', '班主任/辅导员通过，系部分管领导待审核'),
  row('03', '待学生处审核同学', '系部分管领导已审核，学生处待审核'),
  row('04', '待校领导审核同学', '学生处已审核，校领导待审核'),
]

type Call = { url: string; method: string }
let calls: Call[] = []

function installFetch(): () => void {
  const original = globalThis.fetch
  calls = []
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const method = (init?.method ?? 'GET').toUpperCase()
    calls.push({ url, method })

    if (url.includes('yiban-login')) {
      if (method === 'GET') {
        return new Response(JSON.stringify({
          ok: true, loggedIn: true, username: '管理员', hasSavedPassword: false, loggedInAt: '',
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } })
    }

    if (url.includes('yiban-leave')) {
      const parsed = new URL(url, 'http://localhost')
      const mode = parsed.searchParams.get('mode')
      if (mode === 'dept') {
        return new Response(JSON.stringify({ ok: true, options: [] }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (mode === 'status') {
        return new Response(JSON.stringify({
          ok: true, options: DICT, allValue: DICT.map(o => o.value).join(','),
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (mode === 'detail') {
        return new Response(JSON.stringify({ ok: true, detail: { id: 'x', fields: [], history: [] } }), {
          status: 200, headers: { 'content-type': 'application/json' },
        })
      }
      /*
       * 模拟真实 Host 的行为：列表接口只回状态**文案**，Host 用字典反查 key
       * 再填进 statusKey。测试桩必须照做，否则徽章配色会全落到灰色兜底 ——
       * 那是桩的问题，不是实现的问题。
       */
      const keyByLabel = new Map(DICT.map(item => [item.label, item.value]))
      const rows = ROWS.map(item => ({ ...item, statusKey: keyByLabel.get(item.status) ?? '' }))
      return new Response(JSON.stringify({
        ok: true, rows, total: rows.length, pageNum: 1, pageSize: 20, totalPage: 1,
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }

    return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  return () => { globalThis.fetch = original }
}

async function settle(): Promise<void> {
  for (let i = 0; i < 14; i += 1) await act(async () => { await Promise.resolve() })
}

function render(): { container: HTMLDivElement; unmount: () => void } {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  act(() => { root.render(createElement(LeaveApprovalView, { t })) })
  return { container, unmount: () => { act(() => root.unmount()); container.remove() } }
}

beforeEach(() => { window.localStorage.clear() })

test('中间流转状态：四种状态的记录都能渲染出来', async () => {
  const restore = installFetch()
  const view = render()
  try {
    await settle()
    const rows = [...view.container.querySelectorAll('[data-dcu-leave-row]')]
    expect(rows).toHaveLength(4)
    expect(rows.map(node => node.textContent)).toEqual([
      expect.stringContaining('重新提交同学'),
      expect.stringContaining('待系部审核同学'),
      expect.stringContaining('待学生处审核同学'),
      expect.stringContaining('待校领导审核同学'),
    ])
  } finally {
    view.unmount()
    restore()
  }
})

test('中间流转状态：徽章文案原样显示，长文案不被截断', async () => {
  const restore = installFetch()
  const view = render()
  try {
    await settle()
    const badges = [...view.container.querySelectorAll('.dcu-leave-badge')]
    expect(badges).toHaveLength(4)
    expect(badges.map(node => node.textContent)).toEqual([
      '重新提交',
      '班主任/辅导员通过，系部分管领导待审核',
      '系部分管领导已审核，学生处待审核',
      '学生处已审核，校领导待审核',
    ])
  } finally {
    view.unmount()
    restore()
  }
})

test('中间流转状态：徽章有区分色，不能全部落到灰色兜底', async () => {
  const restore = installFetch()
  const view = render()
  try {
    await settle()
    const tones = [...view.container.querySelectorAll('.dcu-leave-badge')]
      .map(node => node.getAttribute('data-tone'))
    // 1 → pending，2/3/4 → progress
    expect(tones).toEqual(['pending', 'progress', 'progress', 'progress'])
    // 一个都不该是 plain（plain 表示没匹配上配色）
    expect(tones).not.toContain('plain')
  } finally {
    view.unmount()
    restore()
  }
})

test('中间流转状态：下拉框里四个选项都在，选中后作为筛选值传出', async () => {
  const restore = installFetch()
  const view = render()
  try {
    await settle()
    const select = view.container.querySelector('[data-dcu-leave-status]') as HTMLSelectElement
    expect(select).not.toBeNull()
    const labels = [...select.options].map(option => option.textContent)
    for (const label of [
      '重新提交',
      '班主任/辅导员通过，系部分管领导待审核',
      '系部分管领导已审核，学生处待审核',
      '学生处已审核，校领导待审核',
    ]) {
      expect(labels).toContain(label)
    }

    // 选 key=3，点查询，请求里应带 status=3
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set
    setter?.call(select, '3')
    select.dispatchEvent(new Event('change', { bubbles: true }))
    await settle()

    calls = []
    act(() => { (view.container.querySelector('[data-dcu-leave-search]') as HTMLButtonElement).click() })
    await settle()
    const listCall = calls.filter(call => call.url.includes('mode=list')).at(-1)
    expect(listCall).toBeDefined()
    expect(listCall!.url).toContain('status=3')
  } finally {
    view.unmount()
    restore()
  }
})
