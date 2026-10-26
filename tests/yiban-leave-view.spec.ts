// @vitest-environment jsdom
/**
 * 请假审批界面：列表、筛选、详情。
 *
 * 重点锁住「只读」这条需求：
 *   - 界面上不能出现审核通过 / 退回 / 教师撤销 / 批量审核任何按钮
 *   - 详情只调 mode=detail（Host 侧走的是不带 approveFlag 的只读页）
 *   - 也不能向 saveapproveGxqtQingJia.do 发任何请求
 */
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test, beforeEach } from 'vitest'
import { LeaveApprovalView } from '../src/client/LeaveApprovalView.tsx'
import { zh } from '../src/client/locales.ts'

const t = ((key: string) => (zh as Record<string, string>)[key] ?? key) as never

type FetchCall = { url: string; method: string; body: string }

let calls: FetchCall[] = []

const ROWS = [
  {
    id: 'a1', studentNo: '202510856', name: '张航宇', college: '人工智能学院',
    major: '大数据技术(黄冈教育班)', className: '大数据高25(黄冈教育)班',
    type: '病假', reason: '腰伤到了', destination: '在校内',
    startTime: '2026-10-26 15:30', endTime: '2026-10-26 23:59', days: '1',
    travelType: '市内', phone: '13214106070',
    familyName: '张铁峰', familyRelation: '父亲', familyPhone: '18241069366',
    createdAt: '2026-10-26 15:27:09', status: '首次提交',
    statusStyle: 'color:#fd8008;font-weight:bold', statusKey: '0', hasUploads: false,
  },
  {
    id: 'a2', studentNo: '202510494', name: '穆塔力普', college: '人工智能学院',
    major: '大数据技术(黄冈教育班)', className: '大数据高25(黄冈教育)班',
    type: '其他', reason: '出去', destination: '石河子',
    startTime: '2026-10-24 10:50', endTime: '2026-10-24 20:59', days: '1',
    travelType: '市内', phone: '13579133758',
    familyName: '苏力坦', familyRelation: '父亲', familyPhone: '13579133758',
    createdAt: '2026-10-24 10:53:43', status: '终审通过',
    statusStyle: 'color:#1f9d55;font-weight:bold', statusKey: '5', hasUploads: false,
  },
]

function installFetch(options: {
  loggedIn?: boolean
  empty?: boolean
  sessionExpired?: boolean
  statusOptions?: { value: string; label: string }[]
} = {}): () => void {
  const original = globalThis.fetch
  calls = []
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const method = (init?.method ?? 'GET').toUpperCase()
    calls.push({ url, method, body: String(init?.body ?? '') })

    if (url.includes('yiban-login')) {
      if (method === 'GET') {
        return new Response(JSON.stringify({
          ok: true,
          loggedIn: options.loggedIn !== false,
          username: '李涛',
          hasSavedPassword: false,
          loggedInAt: '',
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } })
    }

    if (url.includes('yiban-leave')) {
      const parsed = new URL(url, 'http://localhost')
      const mode = parsed.searchParams.get('mode')
      if (options.sessionExpired === true) {
        return new Response(JSON.stringify({ ok: false, code: 'session-expired', error: '易班会话已过期，请重新登录。' }), {
          status: 200, headers: { 'content-type': 'application/json' },
        })
      }
      if (mode === 'dept') {
        return new Response(JSON.stringify({ ok: true, options: [{ value: 'k1', label: '人工智能学院' }] }), {
          status: 200, headers: { 'content-type': 'application/json' },
        })
      }
      if (mode === 'status') {
        /*
         * 状态字典模拟上游接口的返回。故意**多给一个未来状态**（已延期 / 7），
         * 用来验证「学校加状态后界面自动跟上」这条设计。
         */
        const statusList = options.statusOptions ?? [
          { value: '0', label: '首次提交' },
          { value: '5', label: '终审通过' },
          { value: '7', label: '已延期' },
        ]
        return new Response(JSON.stringify({
          ok: true,
          options: statusList,
          allValue: statusList.map(item => item.value).join(','),
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (mode === 'detail') {
        return new Response(JSON.stringify({
          ok: true,
          detail: {
            id: parsed.searchParams.get('id'),
            fields: [
              { label: '学号、姓名', value: '202510856 张航宇' },
              { label: '请假原因', value: '腰伤到了' },
              { label: '审核状态', value: '首次提交' },
            ],
            history: [
              { step: '普通学生岗位', handler: '张航宇', memo: '', status: '首次提交', time: '2026-10-26 15:27:09' },
            ],
          },
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      const rows = options.empty === true ? [] : ROWS
      return new Response(JSON.stringify({
        ok: true, rows, total: options.empty === true ? 0 : 2, pageNum: 1, pageSize: 20, totalPage: 1,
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

// ---- 列表 ----

test('列表：登录后显示请假记录，状态徽章按 key 上色', async () => {
  const restore = installFetch()
  const view = render()
  try {
    await settle()
    const rows = [...view.container.querySelectorAll('[data-dcu-leave-row]')]
    expect(rows).toHaveLength(2)
    expect(rows[0]!.textContent).toContain('张航宇')
    expect(rows[0]!.textContent).toContain('202510856')
    expect(rows[1]!.textContent).toContain('穆塔力普')

    // 首次提交 → pending；终审通过 → approved
    const badges = [...view.container.querySelectorAll('.dcu-leave-badge')]
    expect(badges).toHaveLength(2)
    expect(badges[0]!.getAttribute('data-tone')).toBe('pending')
    expect(badges[1]!.getAttribute('data-tone')).toBe('approved')
    // 文案用服务端给的，不改写
    expect(badges[0]!.textContent).toBe('首次提交')
    expect(badges[1]!.textContent).toBe('终审通过')
  } finally {
    view.unmount()
    restore()
  }
})

test('列表：空结果要显示空态而不是错误', async () => {
  const restore = installFetch({ empty: true })
  const view = render()
  try {
    await settle()
    expect(view.container.querySelector('[data-dcu-leave-empty]')).not.toBeNull()
    expect(view.container.querySelector('[data-dcu-leave-error]')).toBeNull()
  } finally {
    view.unmount()
    restore()
  }
})

test('列表：分页信息与总数', async () => {
  const restore = installFetch()
  const view = render()
  try {
    await settle()
    const pager = view.container.querySelector('[data-dcu-leave-pager]')
    expect(pager).not.toBeNull()
    expect(pager!.textContent).toContain('共 2 条')
    expect(pager!.textContent).toContain('第 1 / 1 页')
    // 只有一页时前后翻页都该禁用
    expect((view.container.querySelector('[data-dcu-leave-prev]') as HTMLButtonElement).disabled).toBe(true)
    expect((view.container.querySelector('[data-dcu-leave-next]') as HTMLButtonElement).disabled).toBe(true)
  } finally {
    view.unmount()
    restore()
  }
})

// ---- 筛选 ----

test('筛选：查询条件要带进请求参数', async () => {
  const restore = installFetch()
  const view = render()
  try {
    await settle()
    calls = []
    const statusSelect = view.container.querySelector('[data-dcu-leave-status]') as HTMLSelectElement
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set
    setter?.call(statusSelect, '5')
    statusSelect.dispatchEvent(new Event('change', { bubbles: true }))
    await settle()

    // 改下拉框不该立刻发请求（要点「查询」）
    expect(calls.filter(call => call.url.includes('mode=list'))).toHaveLength(0)
    // 应提示条件已改
    expect(view.container.textContent).toContain('条件已改')

    const search = view.container.querySelector('[data-dcu-leave-search]') as HTMLButtonElement
    act(() => { search.click() })
    await settle()

    const listCalls = calls.filter(call => call.url.includes('mode=list'))
    expect(listCalls.length).toBeGreaterThan(0)
    expect(listCalls.at(-1)!.url).toContain('status=5')
  } finally {
    view.unmount()
    restore()
  }
})

// ---- 时间范围默认值（踩过的坑） ----

test('时间范围：默认必须是不限时间（fifteenDays=N），不能留空', async () => {
  /*
   * 上游不传 fifteenDays 时默认只给近 15 天，所以列表请求里
   * 必须**始终**带 fifteenDays=N，否则「全部」会被悄悄砍掉一半。
   */
  const restore = installFetch()
  const view = render()
  try {
    await settle()
    const listCalls = calls.filter(call => call.url.includes('mode=list'))
    expect(listCalls.length).toBeGreaterThan(0)
    expect(listCalls[0]!.url).toContain('fifteenDays=N')

    // 下拉框默认选中「不限时间」
    const select = view.container.querySelector('[data-dcu-leave-fifteen]') as HTMLSelectElement
    expect(select.value).toBe('N')
    // 不能出现「全部」这种空值选项 —— 空值等于把时间口径交给上游默认
    const values = [...select.options].map(option => option.value)
    expect(values).not.toContain('')
  } finally {
    view.unmount()
    restore()
  }
})

test('时间范围：选「仅看15天内」后请求带 fifteenDays=Y', async () => {
  const restore = installFetch()
  const view = render()
  try {
    await settle()
    const select = view.container.querySelector('[data-dcu-leave-fifteen]') as HTMLSelectElement
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set
    setter?.call(select, 'Y')
    select.dispatchEvent(new Event('change', { bubbles: true }))
    await settle()

    calls = []
    act(() => { (view.container.querySelector('[data-dcu-leave-search]') as HTMLButtonElement).click() })
    await settle()
    expect(calls.filter(call => call.url.includes('mode=list')).at(-1)!.url).toContain('fifteenDays=Y')
  } finally {
    view.unmount()
    restore()
  }
})

// ---- 状态字典来自上游（不写死） ----

test('状态下拉：选项来自上游字典，学校新增的状态要自动出现', async () => {
  /*
   * 关键设计：状态字典运行时取，不写死在代码里。
   * 模拟数据里多了「已延期」(7)，界面上就必须有它 ——
   * 不需要改代码重发版。
   */
  const restore = installFetch()
  const view = render()
  try {
    await settle()
    const select = view.container.querySelector('[data-dcu-leave-status]') as HTMLSelectElement
    const labels = [...select.options].map(option => option.textContent ?? '')
    expect(labels).toContain('首次提交')
    expect(labels).toContain('终审通过')
    expect(labels).toContain('已延期')

    const values = [...select.options].map(option => option.value)
    expect(values).toContain('7')
    // 第一项是「全部」，值为空串（Host 会补成字典全部 key）
    expect(values[0]).toBe('')
  } finally {
    view.unmount()
    restore()
  }
})

test('状态下拉：「全部」选中时请求不带具体状态，由 Host 补全', async () => {
  /*
   * 「全部」传空串，Host 侧会替换成字典里所有 key。
   * 前端不该自己拼 —— 拼了就又把状态列表写死了。
   */
  const restore = installFetch()
  const view = render()
  try {
    await settle()
    const listCalls = calls.filter(call => call.url.includes('mode=list'))
    expect(listCalls.length).toBeGreaterThan(0)
    // 初始就是「全部」，所以不该带 status= 具体值
    expect(listCalls[0]!.url).not.toMatch(/[?&]status=\d/)
  } finally {
    view.unmount()
    restore()
  }
})

test('筛选：重置要清空条件并重新查询', async () => {
  const restore = installFetch()
  const view = render()
  try {
    await settle()
    const nameInput = view.container.querySelector('[data-dcu-leave-name]') as HTMLInputElement
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    setter?.call(nameInput, '张航宇')
    nameInput.dispatchEvent(new Event('input', { bubbles: true }))
    await settle()

    calls = []
    const reset = view.container.querySelector('[data-dcu-leave-reset]') as HTMLButtonElement
    act(() => { reset.click() })
    await settle()

    expect((view.container.querySelector('[data-dcu-leave-name]') as HTMLInputElement).value).toBe('')
    const listCalls = calls.filter(call => call.url.includes('mode=list'))
    expect(listCalls.at(-1)!.url).not.toContain('name=')
  } finally {
    view.unmount()
    restore()
  }
})

test('筛选：改学院要清空下级专业与班级，避免无效组合', async () => {
  const restore = installFetch()
  const view = render()
  try {
    await settle()
    const college = view.container.querySelector('[data-dcu-leave-college]') as HTMLSelectElement
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set
    setter?.call(college, 'k1')
    college.dispatchEvent(new Event('change', { bubbles: true }))
    await settle()

    expect(college.value).toBe('k1')
    expect((view.container.querySelector('[data-dcu-leave-major]') as HTMLSelectElement).value).toBe('')
    expect((view.container.querySelector('[data-dcu-leave-class]') as HTMLSelectElement).value).toBe('')
  } finally {
    view.unmount()
    restore()
  }
})

// ---- 详情 ----

test('详情：点查看要打开弹窗并显示字段与审核历史', async () => {
  const restore = installFetch()
  const view = render()
  try {
    await settle()
    const button = view.container.querySelector('[data-dcu-leave-view="a1"]') as HTMLButtonElement
    act(() => { button.click() })
    await settle()

    const dialog = view.container.querySelector('[data-dcu-leave-detail]')
    expect(dialog).not.toBeNull()
    expect(dialog!.textContent).toContain('学号、姓名')
    expect(dialog!.textContent).toContain('202510856 张航宇')
    expect(dialog!.textContent).toContain('审核历史')
    expect(dialog!.textContent).toContain('普通学生岗位')

    // 详情请求必须走 mode=detail&id=a1
    const detailCall = calls.find(call => call.url.includes('mode=detail'))
    expect(detailCall).toBeDefined()
    expect(detailCall!.url).toContain('id=a1')
  } finally {
    view.unmount()
    restore()
  }
})

test('详情：关闭后弹窗消失', async () => {
  const restore = installFetch()
  const view = render()
  try {
    await settle()
    act(() => { (view.container.querySelector('[data-dcu-leave-view="a1"]') as HTMLButtonElement).click() })
    await settle()
    expect(view.container.querySelector('[data-dcu-leave-detail]')).not.toBeNull()

    const close = view.container.querySelector('.dcu-exp-close') as HTMLButtonElement
    act(() => { close.click() })
    await settle()
    expect(view.container.querySelector('[data-dcu-leave-detail]')).toBeNull()
  } finally {
    view.unmount()
    restore()
  }
})

// ---- 只读约束（最关键） ----

test('只读：界面上不得出现任何审核/退回/撤销按钮', async () => {
  const restore = installFetch()
  const view = render()
  try {
    await settle()
    /*
     * 只检查**可点击元素**（button / a）的文案。
     * 不能直接断言整页 textContent —— 状态下拉框里本来就有
     * 「学生撤销」「老师通过后撤销」这两个筛选选项，它们是查询条件，
     * 不是操作入口，拿整页文本判断会误报。
     */
    const clickable = [...view.container.querySelectorAll('button, a')]
      .map(node => (node.textContent ?? '').trim())
    for (const forbidden of ['审核通过', '退回', '教师撤销', '批量审核']) {
      expect(clickable).not.toContain(forbidden)
    }
    // 「撤销」二字不能出现在任何按钮里
    expect(clickable.some(text => text.includes('撤销'))).toBe(false)

    // 也不该有任何 data 属性暴露这类动作
    expect(view.container.querySelector('[data-dcu-leave-approve]')).toBeNull()
    expect(view.container.querySelector('[data-dcu-leave-revoke]')).toBeNull()
  } finally {
    view.unmount()
    restore()
  }
})

test('只读：绝不请求审核提交接口', async () => {
  const restore = installFetch()
  const view = render()
  try {
    await settle()
    act(() => { (view.container.querySelector('[data-dcu-leave-view="a1"]') as HTMLButtonElement).click() })
    await settle()
    for (const call of calls) {
      expect(call.url).not.toContain('saveapprove')
      expect(call.url).not.toContain('batchApprove')
      expect(call.url).not.toContain('approveFlag')
    }
  } finally {
    view.unmount()
    restore()
  }
})

test('只读：页面明确标注「只读」', async () => {
  const restore = installFetch()
  const view = render()
  try {
    await settle()
    expect(view.container.querySelector('[data-dcu-yiban-readonly]')).not.toBeNull()
    expect(view.container.textContent).toContain('只读')
  } finally {
    view.unmount()
    restore()
  }
})

// ---- 登录态 ----

test('登录态：会话过期要提示重新登录，不能显示成空列表', async () => {
  const restore = installFetch({ sessionExpired: true })
  const view = render()
  try {
    await settle()
    expect(view.container.querySelector('[data-dcu-leave-error]')).not.toBeNull()
    expect(view.container.textContent).toContain('会话已过期')
    expect(view.container.querySelector('[data-dcu-leave-empty]')).toBeNull()
  } finally {
    view.unmount()
    restore()
  }
})

test('登录态：未登录时不发列表请求，只显示登录入口', async () => {
  const restore = installFetch({ loggedIn: false })
  const view = render()
  try {
    await settle()
    expect(view.container.querySelector('[data-dcu-leave-table]')).toBeNull()
    expect(calls.some(call => call.url.includes('mode=list'))).toBe(false)
  } finally {
    view.unmount()
    restore()
  }
})
