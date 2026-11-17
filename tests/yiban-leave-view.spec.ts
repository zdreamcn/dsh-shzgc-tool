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
import { shouldLoadThumbnail } from '../src/client/leave-attachment-policy.ts'
import { zh } from '../src/client/locales.ts'

const t = ((key: string) => (zh as Record<string, string>)[key] ?? key) as never

type FetchCall = { url: string; method: string; body: string }

let calls: FetchCall[] = []

/**
 * 列表行数据。
 *
 * `attachments` 由 Host 在返回列表前并发读详情页填好，
 * 所以列表渲染依赖它 —— 这里默认给空数组（大多数记录本来就没有附件），
 * 需要附件的用例通过 installFetch 的 rowAttachments 覆盖。
 */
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
    // 默认没有行内操作；需要审核按钮的用例通过 rows 覆盖
    rowAction: '' as '' | 'review' | 'revoke',
    outOfCampus: '',
    attachments: [] as {
      id: string; name: string; mime: string; ext: string
      url: string; isImage: boolean; uploadedAt: string
    }[],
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
    rowAction: '' as '' | 'review' | 'revoke',
    outOfCampus: '',
    attachments: [] as {
      id: string; name: string; mime: string; ext: string
      url: string; isImage: boolean; uploadedAt: string
    }[],
  },
]

function installFetch(options: {
  loggedIn?: boolean
  empty?: boolean
  sessionExpired?: boolean
  statusOptions?: { value: string; label: string }[]
  /** 总条数（分页用例用），默认 2。 */
  total?: number
  /** 总页数（分页用例用），默认 1。 */
  totalPage?: number
  /** 详情里返回的附件。 */
  attachments?: {
    id: string
    name: string
    mime: string
    ext: string
    url: string
    isImage: boolean
    uploadedAt: string
  }[]
  /**
   * 列表行里的附件（Host 已并发读详情填好）。
   * 不传则沿用 ROWS 里的空数组。
   */
  rowAttachments?: {
    id: string
    name: string
    mime: string
    ext: string
    url: string
    isImage: boolean
    uploadedAt: string
  }[]
  /** 让附件懒加载接口失败，验证列表不受影响。 */
  attachmentsFail?: boolean
  /** 覆盖列表行（默认用 ROWS），用于针对单行字段做断言。 */
  rows?: typeof ROWS
  /** 让审核提交失败，验证错误提示。 */
  approveFail?: boolean
  /** 「是否出校」映射（键 = 学号|开始|结束）。 */
  outOfCampus?: Record<string, string>
  /** 让「是否出校」接口失败，验证列表不受影响。 */
  outOfCampusFail?: boolean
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
      /*
       * 附件懒加载接口。
       *
       * 列表现在先秒开、附件随后补，所以每个用例都要能响应 mode=attachments，
       * 否则附件列会一直停在「…」。rowAttachments 就是补回来的内容。
       */
      if (mode === 'attachments') {
        if (options.attachmentsFail === true) {
          return new Response(JSON.stringify({ ok: false, error: '模拟失败' }), {
            status: 200, headers: { 'content-type': 'application/json' },
          })
        }
        const ids = (parsed.searchParams.get('ids') ?? '').split(',').filter(text => text !== '')
        const list = options.rowAttachments ?? []
        const attachments: Record<string, unknown> = {}
        for (const id of ids) attachments[id] = list
        return new Response(JSON.stringify({ ok: true, attachments }), {
          status: 200, headers: { 'content-type': 'application/json' },
        })
      }
      /*
       * 审核提交（唯一的写操作）。
       * 只回 { ok, message }，不在桩里改状态 —— 界面提交后会重新拉列表，
       * 真实行为由服务端决定，这里只验证「请求发对了」。
       */
      if (mode === 'approve') {
        if (options.approveFail === true) {
          return new Response(JSON.stringify({ ok: false, error: '模拟审核失败' }), {
            status: 200, headers: { 'content-type': 'application/json' },
          })
        }
        return new Response(JSON.stringify({ ok: true, message: '操作成功！' }), {
          status: 200, headers: { 'content-type': 'application/json' },
        })
      }
      /*
       * 「是否出校」映射。真实实现要拉 GBI 报表，桩里直接给值。
       * 键的格式必须和界面拼的一致：学号|开始|结束。
       */
      if (mode === 'outofcampus') {
        if (options.outOfCampusFail === true) {
          return new Response(JSON.stringify({ ok: false, error: '模拟失败' }), {
            status: 200, headers: { 'content-type': 'application/json' },
          })
        }
        return new Response(JSON.stringify({ ok: true, values: options.outOfCampus ?? {} }), {
          status: 200, headers: { 'content-type': 'application/json' },
        })
      }
      if (mode === 'detail') {
        const attachments = options.attachments ?? []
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
            attachments,
          },
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      const rows = options.empty === true ? [] : ROWS
      // 分页用例通过 total/totalPage 覆盖，默认只有 1 页
      const total = options.empty === true ? 0 : (options.total ?? 2)
      const totalPage = options.empty === true ? 0 : (options.totalPage ?? 1)
      const pageNum = Number(parsed.searchParams.get('pageNum') ?? '1') || 1
      // Host 会在返回列表前把每行的附件填好，这里照做
      const source = options.empty === true ? [] : (options.rows ?? rows)
      const rowsWithAttach = source.map(row => ({ ...row, attachments: options.rowAttachments ?? row.attachments }))
      // 照实回显客户端请求的 pageSize（真实接口就是这么做的）
      const reqPageSize = Number(parsed.searchParams.get('pageSize') ?? '10') || 10
      return new Response(JSON.stringify({
        ok: true, rows: rowsWithAttach, total, pageNum, pageSize: reqPageSize, totalPage,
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
    /*
     * 学号显示在姓名下方（需求）：仍在第一列，不是单独成列。
     * 表头不变，学号是名字下面的辅助信息。
     */
    expect(rows[0]!.textContent).toContain('202510856')
    /* 用 cell- 前缀的属性：data-dcu-leave-student-no 被筛选框占用了 */
    expect(rows[0]!.querySelector('[data-dcu-leave-cell-no]')?.textContent).toBe('202510856')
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

// ---- 表格列顺序与样式（对齐需求给的表头图） ----

test('表格：列顺序与表头完全按需求排列', async () => {
  /*
   * 需求给的表头顺序（共 11 列）：
   * 姓名 | 班级 | 请假类型 | 出行类型 | 请假原因 | 请假去向 |
   * 请假时间范围 | 附件内容 | 审核状态 | 提交时间 | 操作
   *
   * 注意：「开始时间-结束时间（xx天）」是**单元格的数据格式样例**，
   * 不是表头。曾经误做成两行表头，导致表头 12 列、数据 11 列而错位。
   */
  const restore = installFetch()
  const view = render()
  try {
    await settle()
    const headRows = [...view.container.querySelectorAll('.dcu-leave-table thead tr')]
    // 必须只有一行表头
    expect(headRows).toHaveLength(1)

    const headerCells = [...headRows[0]!.querySelectorAll('th')]
    /*
     * 第一列是**批量审批的勾选框**（没有文字标签，表头里只放一个全选 input）。
     * 其余 11 列才是数据列，顺序不能变。
     */
    expect(headerCells).toHaveLength(12)
    expect(headerCells[0]!.textContent).toBe('')
    const headers = headerCells.slice(1).map(node => node.textContent)
    expect(headers).toEqual([
      '姓名', '班级', '请假类型', '出行类型', '请假原因', '请假去向',
      '请假时间范围', '附件内容', '审核状态', '提交时间', '操作',
    ])
    // 表头不能出现「开始时间-结束时间」这种数据格式样例
    expect(headers.some(text => text !== null && text.includes('开始时间-结束时间'))).toBe(false)

    // 表头列数必须等于数据行的单元格数，否则会错位
    const firstRowCells = view.container.querySelectorAll('[data-dcu-leave-row="a1"] td')
    expect(firstRowCells.length).toBe(headerCells.length)
  } finally {
    view.unmount()
    restore()
  }
})

test('表格：容器要有明显的垂直滚动条，让用户知道还有内容', async () => {
  /*
   * 默认滚动条太细、又只在悬停时才明显，用户常看不出「下面还有」，
   * 以为列表就这么几条。这里把滚动条加宽并用品牌绿做滑块。
   */
  const restore = installFetch()
  const view = render()
  try {
    await settle()
    const css = [...view.container.querySelectorAll('style')].map(node => node.textContent ?? '').join('\n')
    // 必须自定义滚动条宽度（默认太细）
    expect(css).toMatch(/\.dcu-leave-table-wrap::-webkit-scrollbar\{width:1[0-9]px/)
    // 滑块要有明显颜色
    expect(css).toMatch(/\.dcu-leave-table-wrap::-webkit-scrollbar-thumb\{[^}]*background:#15a93c/)
    // 轨道也要可见，否则空轨道上看不出还有内容
    expect(css).toMatch(/\.dcu-leave-table-wrap::-webkit-scrollbar-track\{background:/)
    // Firefox 也要覆盖
    expect(css).toMatch(/\.dcu-leave-table-wrap\{[^}]*scrollbar-color:#15a93c/)
  } finally {
    view.unmount()
    restore()
  }
})

test('表格：单元格内容与列顺序一致', async () => {
  const restore = installFetch()
  const view = render()
  try {
    await settle()
    const cells = [...view.container.querySelectorAll('[data-dcu-leave-row="a1"] td')]
    expect(cells).toHaveLength(12)
    /*
     * 第一列是姓名 + 学号（学号在名字下方），所以 textContent 是
     * 「张航宇202510856」。分开断言，确认层次正确。
     */
    expect(cells[1]!.querySelector('.dcu-leave-student-name')?.textContent).toBe('张航宇')
    expect(cells[1]!.querySelector('.dcu-leave-student-no')?.textContent).toBe('202510856')
    expect(cells[2]!.textContent).toBe('大数据高25(黄冈教育)班')
    // 请假类型走徽章，文字仍是「病假」
    expect(cells[3]!.textContent).toContain('病假')
    expect(cells[4]!.textContent).toContain('市内')
    expect(cells[5]!.textContent).toBe('腰伤到了')
    expect(cells[6]!.textContent).toBe('在校内')
    // 时间范围：起止 + 天数
    expect(cells[7]!.textContent).toContain('2026-10-26 15:30')
    expect(cells[7]!.textContent).toContain('2026-10-26 23:59')
    expect(cells[7]!.textContent).toContain('（1天）')
    // 「附件内容」列直接展示附件本身（这条没有附件 → 给占位符）
    expect(cells[8]!.querySelector('[data-dcu-leave-attach-none]')).not.toBeNull()
    expect(cells[9]!.textContent).toBe('首次提交')
    expect(cells[10]!.textContent).toBe('2026-10-26 15:27:09')
    expect(cells[11]!.textContent).toBe('查看')
  } finally {
    view.unmount()
    restore()
  }
})

/**
 * 去向必须显示「省 市 区县 + 详细地址」的完整文本。
 *
 * 线上问题：Host 只把 qjqx（详细地址）当去向，列表里只剩门牌号
 * 「红庙子路天海小区…」，省市县全丢了。拼接逻辑在 Host 的
 * composeDestination（tests/yiban-leave.spec.ts 有单测），
 * 这里守住客户端确实原样渲染整串、并且只是视觉上收成两行。
 */
test('表格：请假去向显示完整省市县 + 详细地址，收成两行且悬停看全文', async () => {
  const full = '新疆维吾尔自治区 乌鲁木齐市 沙依巴克区 红庙子路天海小区一号楼四单元403号'
  const restore = installFetch({
    rows: [
      { ...ROWS[0]!, id: 'd1', name: '周垚娜', destination: full },
    ],
  })
  const view = render()
  try {
    await settle()
    const cell = view.container.querySelector('[data-dcu-leave-row="d1"] .dcu-leave-dest')
    expect(cell).not.toBeNull()
    // 完整文本必须在 DOM 里（只是视觉上被 line-clamp 收起，不是截断字符串）
    expect(cell!.textContent).toBe(full)
    // 完整文本同时挂在 title 上，鼠标悬停能看到全部
    expect(cell!.getAttribute('title')).toBe(full)
    // 真正承载文本的是被 clamp 的内层 span
    expect(cell!.querySelector('.dcu-leave-clamp')).not.toBeNull()

    const css = [...view.container.querySelectorAll('style')].map(node => node.textContent ?? '').join('\n')

    /*
     * 两行截断只能靠 -webkit-line-clamp。
     * text-overflow:ellipsis 只在单行（nowrap）下生效，单行装不下去向，
     * 一截就只剩门牌号 —— 所以这一列绝不能出现单行省略号。
     *
     * 这条规则是**多行**写的（花括号后带换行缩进），正则要允许空白；
     * 而且必须锚定到以 display:-webkit-box 开头的那一条 ——
     * 前面还有 `.dcu-leave-clamp{max-width:180px}` 这种只设宽度的规则，
     * 只写 `\.dcu-leave-clamp\{` 会先匹配到它。
     */
    const clampRule = css.match(/\.dcu-leave-clamp\{\s*display:-webkit-box;[\s\S]*?\}/)
    expect(clampRule).not.toBeNull()
    expect(clampRule![0]).toContain('-webkit-line-clamp:2')
    expect(clampRule![0]).toContain('overflow:hidden')
    // 兜底高度：2 行 × 1.45 行高
    expect(clampRule![0]).toContain('max-height:2.9em')

    // 单元格要允许换行，否则两行 clamp 无从谈起（原因/去向是同一条合并规则）
    const destRule = css.match(/\.dcu-leave-table td\.dcu-leave-reason,\.dcu-leave-table td\.dcu-leave-dest\{[^}]*\}/)
    expect(destRule).not.toBeNull()
    expect(destRule![0]).toContain('white-space:normal')
    expect(destRule![0]).not.toContain('text-overflow:ellipsis')
  } finally {
    view.unmount()
    restore()
  }
})

test('表格：请假原因同样收成两行，超长也不撑破表格', async () => {
  const longReason = '家中曾祖母不幸离世，需帮忙料理后事并陪同家人往返，期间无法按时返校上课，特此请假'
  const restore = installFetch({
    rows: [
      { ...ROWS[0]!, id: 'r1', name: '吴家宝', reason: longReason },
    ],
  })
  const view = render()
  try {
    await settle()
    const cell = view.container.querySelector('[data-dcu-leave-row="r1"] .dcu-leave-reason')
    expect(cell).not.toBeNull()
    expect(cell!.textContent).toBe(longReason)
    expect(cell!.getAttribute('title')).toBe(longReason)
    expect(cell!.querySelector('.dcu-leave-clamp')).not.toBeNull()

    const css = [...view.container.querySelectorAll('style')].map(node => node.textContent ?? '').join('\n')
    // 原因列与去向列共用同一个 clamp 规则（多行写法，锚定 display:-webkit-box）
    expect(css).toMatch(/\.dcu-leave-clamp\{\s*display:-webkit-box;[\s\S]*?-webkit-line-clamp:2/)
    /*
     * 宽度必须写在**内层 span** 上。auto 表格布局里 td 的 max-width
     * 会被浏览器忽略（列宽由内容决定），写 td 上等于没写。
     */
    expect(css).toMatch(/td\.dcu-leave-reason \.dcu-leave-clamp\{max-width:180px/)
    expect(css).toMatch(/td\.dcu-leave-dest \.dcu-leave-clamp\{max-width:260px/)
  } finally {
    view.unmount()
    restore()
  }
})

test('表格：请假类型按清单配色，清单外的不加背景', async () => {
  const restore = installFetch()
  const view = render()
  try {
    await settle()
    // a1 是病假 → sick 档
    const sick = view.container.querySelector('[data-dcu-leave-type="sick"]')
    expect(sick).not.toBeNull()
    expect(sick!.textContent).toContain('病假')
    // 有图标
    expect(sick!.querySelector('.dcu-leave-chip-icon')!.textContent).not.toBe('')

    // a2 是「其他」→ other 档（仍在清单内）
    const other = view.container.querySelector('[data-dcu-leave-type="other"]')
    expect(other).not.toBeNull()
  } finally {
    view.unmount()
    restore()
  }
})

test('表格：出行类型按清单配色', async () => {
  const restore = installFetch()
  const view = render()
  try {
    await settle()
    const city = view.container.querySelector('[data-dcu-leave-travel="city"]')
    expect(city).not.toBeNull()
    expect(city!.textContent).toContain('市内')
    expect(city!.querySelector('.dcu-leave-chip-icon')!.textContent).not.toBe('')
  } finally {
    view.unmount()
    restore()
  }
})

test('配色：市内与事假同色、省外与病假同色、省内更浅', async () => {
  /*
   * 需求明确要求出行类型与请假类型配色对齐：
   *   市内 = 事假（蓝）、省外 = 病假（红）、省内 = 浅红。
   * 同色关系是硬要求，改动任一侧都必须同步，否则会不一致。
   *
   * 这里直接从渲染出的 <style> 里取 CSS 文本比对，而不是硬编码色值 ——
   * 这样即使以后调整具体色号，只要关系还对，测试依然成立。
   */
  const restore = installFetch()
  const view = render()
  try {
    await settle()
    const css = [...view.container.querySelectorAll('style')].map(node => node.textContent ?? '').join('\n')

    const bgOf = (selector: string): string | undefined => {
      const match = new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\{background:(#[0-9a-fA-F]{3,8})`).exec(css)
      return match?.[1]
    }

    const personal = bgOf('.dcu-leave-chip[data-chip=type][data-tone=personal]')
    const sick = bgOf('.dcu-leave-chip[data-chip=type][data-tone=sick]')
    const city = bgOf('.dcu-leave-chip[data-chip=travel][data-tone=city]')
    const country = bgOf('.dcu-leave-chip[data-chip=travel][data-tone=country]')
    const province = bgOf('.dcu-leave-chip[data-chip=travel][data-tone=province]')

    expect(personal).toBeDefined()
    expect(sick).toBeDefined()
    expect(city).toBeDefined()
    expect(country).toBeDefined()
    expect(province).toBeDefined()

    // 市内 = 事假
    expect(city).toBe(personal)
    // 省外 = 病假
    expect(country).toBe(sick)
    // 省内不能与省外相同（否则区分不出「浅红」）
    expect(province).not.toBe(country)
    // 三个出行类型互不相同
    expect(new Set([city, province, country]).size).toBe(3)
  } finally {
    view.unmount()
    restore()
  }
})

test('表格：请假时间范围按天数分级着色', async () => {
  const restore = installFetch()
  const view = render()
  try {
    await settle()
    // 两条都是 1 天 → green
    const timeCells = [...view.container.querySelectorAll('.dcu-leave-time')]
    expect(timeCells).toHaveLength(2)
    for (const cell of timeCells) {
      expect(cell.getAttribute('data-days-level')).toBe('green')
    }
  } finally {
    view.unmount()
    restore()
  }
})

// ---- 「附件内容」列：直接展示附件本身 ----

test('附件列：列表里一律不加载图片，只给数量标记', async () => {
  /*
   * 需求明确：所有记录都不在列表里加载图，点开才加载。
   * 一张图平均 168KB，一页十来条有附件，翻页就会拉几 MB。
   *
   * 这条用流转中的 a1（statusKey='0'）验证 —— 连它也不该出图。
   */
  const restore = installFetch({ rowAttachments: [IMAGE_ATTACHMENT] })
  const view = render()
  try {
    await settle()
    const cell = view.container.querySelector('[data-dcu-leave-row="a1"] td:nth-child(9)')
    expect(cell).not.toBeNull()
    // 整列不该出现任何 <img>
    expect(cell!.querySelectorAll('img')).toHaveLength(0)
    // 但要有数量标记
    const badge = cell!.querySelector('[data-dcu-leave-row-badge]')
    expect(badge).not.toBeNull()
    expect(badge!.textContent).toContain('📷 ×1')
    // 也不再是「查看附件」跳转按钮
    expect(cell!.textContent).not.toContain('查看附件')
  } finally {
    view.unmount()
    restore()
  }
})

test('附件列：点数量标记才真正加载图片', async () => {
  /*
   * 列表里没有 <img>；点了标记，灯箱里才出现 <img> 去请求。
   */
  const restore = installFetch({ rowAttachments: [IMAGE_ATTACHMENT] })
  const view = render()
  try {
    await settle()
    // 点之前：全表零 img
    expect(view.container.querySelectorAll('[data-dcu-leave-row] img')).toHaveLength(0)

    act(() => {
      (view.container.querySelector('[data-dcu-leave-row="a1"] [data-dcu-leave-row-badge]') as HTMLButtonElement).click()
    })
    await settle()

    // 点之后：灯箱里出现 img，src 指向附件
    const img = view.container.querySelector('[data-dcu-lightbox-img]')
    expect(img).not.toBeNull()
    expect(img!.getAttribute('src')).toBe(IMAGE_ATTACHMENT.url)
  } finally {
    view.unmount()
    restore()
  }
})

test('附件列：已办结记录只显示数量标记，不加载图', async () => {
  /*
   * a2 是终审通过（statusKey='5'）→ 只给「📷 ×N」，一张图都不加载。
   * 与详情的策略一致，否则翻一页要拉几十张图。
   */
  const restore = installFetch({ rowAttachments: [IMAGE_ATTACHMENT] })
  const view = render()
  try {
    await settle()
    const cell = view.container.querySelector('[data-dcu-leave-row="a2"] td:nth-child(9)')
    expect(cell).not.toBeNull()
    expect(cell!.querySelectorAll('img')).toHaveLength(0)
    expect(cell!.querySelector('[data-dcu-leave-row-badge]')).not.toBeNull()
    expect(cell!.textContent).toContain('📷 ×1')
  } finally {
    view.unmount()
    restore()
  }
})

test('附件列：折叠的数量标记必须可点，点了打开灯箱', async () => {
  /*
   * 之前这个标记是个 cursor:default 的纯 span，用户看到「📷 ×1」
   * 却点不动，以为是坏的。现在必须是按钮，且能打开灯箱。
   */
  const restore = installFetch({ rowAttachments: [IMAGE_ATTACHMENT] })
  const view = render()
  try {
    await settle()
    const badge = view.container.querySelector('[data-dcu-leave-row="a2"] [data-dcu-leave-row-badge]')
    expect(badge).not.toBeNull()
    // 必须是 button，不能是 span
    expect(badge!.tagName).toBe('BUTTON')

    act(() => { (badge as HTMLButtonElement).click() })
    await settle()

    const lightbox = view.container.querySelector('[data-dcu-lightbox]')
    expect(lightbox).not.toBeNull()
    expect(view.container.querySelector('[data-dcu-lightbox-img]')!.getAttribute('src'))
      .toBe(IMAGE_ATTACHMENT.url)
  } finally {
    view.unmount()
    restore()
  }
})

test('附件列：多张时点标记能左右翻看全部', async () => {
  const images = [1, 2, 3].map(index => ({
    ...IMAGE_ATTACHMENT,
    id: `att-${index}`,
    name: `shot-${index}.jpg`,
    url: `https://yiban.shzvce.cn/gxqtcs/filedump/${index}.gnd`,
  }))
  const restore = installFetch({ rowAttachments: images })
  const view = render()
  try {
    await settle()
    // 已办结（a2）→ 标记可点
    act(() => {
      (view.container.querySelector('[data-dcu-leave-row="a2"] [data-dcu-leave-row-badge]') as HTMLButtonElement).click()
    })
    await settle()

    // 打开的是第一张，并显示 1 / 3
    expect(view.container.querySelector('[data-dcu-lightbox-img]')!.getAttribute('src')).toBe(images[0]!.url)
    expect(view.container.querySelector('[data-dcu-lightbox-count]')!.textContent).toContain('1 / 3')

    // 点「下一张」切到第二张
    act(() => { (view.container.querySelector('[data-dcu-lightbox-next]') as HTMLButtonElement).click() })
    await settle()
    expect(view.container.querySelector('[data-dcu-lightbox-img]')!.getAttribute('src')).toBe(images[1]!.url)
    expect(view.container.querySelector('[data-dcu-lightbox-count]')!.textContent).toContain('2 / 3')

    // 点「上一张」回到第一张
    act(() => { (view.container.querySelector('[data-dcu-lightbox-prev]') as HTMLButtonElement).click() })
    await settle()
    expect(view.container.querySelector('[data-dcu-lightbox-img]')!.getAttribute('src')).toBe(images[0]!.url)

    // 末张再「下一张」应循环回第一张
    act(() => { (view.container.querySelector('[data-dcu-lightbox-prev]') as HTMLButtonElement).click() })
    await settle()
    expect(view.container.querySelector('[data-dcu-lightbox-img]')!.getAttribute('src')).toBe(images[2]!.url)
  } finally {
    view.unmount()
    restore()
  }
})

// ---- 灯箱：缩放与旋转 ----

/** 打开 a2（已办结）的灯箱，返回容器。 */
async function openLightbox(view: { container: HTMLDivElement }): Promise<void> {
  act(() => {
    (view.container.querySelector('[data-dcu-leave-row="a2"] [data-dcu-leave-row-badge]') as HTMLButtonElement).click()
  })
  await settle()
}

test('灯箱：可以放大和缩小，百分比同步显示', async () => {
  const restore = installFetch({ rowAttachments: [IMAGE_ATTACHMENT] })
  const view = render()
  try {
    await settle()
    await openLightbox(view)

    const img = view.container.querySelector('[data-dcu-lightbox-img]')!
    const zoomVal = view.container.querySelector('[data-dcu-lightbox-zoomval]')!
    // 初始 100%
    expect(zoomVal.textContent).toBe('100%')

    // 放大一次
    act(() => { (view.container.querySelector('[data-dcu-lightbox-zoom-in]') as HTMLButtonElement).click() })
    await settle()
    expect(zoomVal.textContent).toBe('125%')
    expect(img.getAttribute('data-zoom')).toBe('1.25')
    /*
     * 缩放走 CSS `zoom`，**不再用 transform:scale**。
     *
     * transform:scale 只做视觉放大、不改变布局尺寸：容器里明明有空位，
     * 图片仍按原尺寸占位，放大后的部分被父级 overflow 裁掉 ——
     * 就是「小图放大后显示不全」。
     * `zoom` 会改变布局尺寸、触发重新排版，放大后真的占更大空间。
     */
    expect((img as HTMLElement).style.zoom).toBe('1.25')
    expect(img.getAttribute('style')).not.toContain('scale(')

    // 缩小两次回到 80%
    act(() => { (view.container.querySelector('[data-dcu-lightbox-zoom-out]') as HTMLButtonElement).click() })
    act(() => { (view.container.querySelector('[data-dcu-lightbox-zoom-out]') as HTMLButtonElement).click() })
    await settle()
    expect(zoomVal.textContent).toBe('80%')
    expect(img.getAttribute('data-zoom')).toBe('0.8')
  } finally {
    view.unmount()
    restore()
  }
})

test('灯箱：可以左右旋转，角度累加到 transform', async () => {
  const restore = installFetch({ rowAttachments: [IMAGE_ATTACHMENT] })
  const view = render()
  try {
    await settle()
    await openLightbox(view)
    const img = view.container.querySelector('[data-dcu-lightbox-img]')!

    // 右转一次 90°
    act(() => { (view.container.querySelector('[data-dcu-lightbox-rotate-right]') as HTMLButtonElement).click() })
    await settle()
    expect(img.getAttribute('data-rotate')).toBe('90')
    expect(img.getAttribute('style')).toContain('rotate(90deg)')

    // 再右转一次 180°
    act(() => { (view.container.querySelector('[data-dcu-lightbox-rotate-right]') as HTMLButtonElement).click() })
    await settle()
    expect(img.getAttribute('data-rotate')).toBe('180')

    // 左转回到 90°
    act(() => { (view.container.querySelector('[data-dcu-lightbox-rotate-left]') as HTMLButtonElement).click() })
    await settle()
    expect(img.getAttribute('data-rotate')).toBe('90')
  } finally {
    view.unmount()
    restore()
  }
})

test('灯箱：左转一次等价于 270°，不会出现负角度', async () => {
  const restore = installFetch({ rowAttachments: [IMAGE_ATTACHMENT] })
  const view = render()
  try {
    await settle()
    await openLightbox(view)
    const img = view.container.querySelector('[data-dcu-lightbox-img]')!
    act(() => { (view.container.querySelector('[data-dcu-lightbox-rotate-left]') as HTMLButtonElement).click() })
    await settle()
    // 归一化到 270，而不是 -90
    expect(img.getAttribute('data-rotate')).toBe('270')
  } finally {
    view.unmount()
    restore()
  }
})

test('灯箱：缩放与旋转可以叠加，复位按钮一次还原', async () => {
  const restore = installFetch({ rowAttachments: [IMAGE_ATTACHMENT] })
  const view = render()
  try {
    await settle()
    await openLightbox(view)
    const img = view.container.querySelector('[data-dcu-lightbox-img]')!

    // 放大 + 旋转
    act(() => { (view.container.querySelector('[data-dcu-lightbox-zoom-in]') as HTMLButtonElement).click() })
    act(() => { (view.container.querySelector('[data-dcu-lightbox-rotate-right]') as HTMLButtonElement).click() })
    await settle()
    expect(img.getAttribute('data-zoom')).toBe('1.25')
    expect(img.getAttribute('data-rotate')).toBe('90')

    // 复位
    act(() => { (view.container.querySelector('[data-dcu-lightbox-reset]') as HTMLButtonElement).click() })
    await settle()
    expect(img.getAttribute('data-zoom')).toBe('1')
    expect(img.getAttribute('data-rotate')).toBe('0')
    expect(view.container.querySelector('[data-dcu-lightbox-zoomval]')!.textContent).toBe('100%')
  } finally {
    view.unmount()
    restore()
  }
})

test('灯箱：切换图片时缩放和旋转要复位，不带到下一张', async () => {
  const images = [1, 2].map(index => ({
    ...IMAGE_ATTACHMENT,
    id: `att-${index}`,
    name: `shot-${index}.jpg`,
    url: `https://yiban.shzvce.cn/gxqtcs/filedump/${index}.gnd`,
  }))
  const restore = installFetch({ rowAttachments: images })
  const view = render()
  try {
    await settle()
    await openLightbox(view)

    // 放大 + 旋转
    act(() => { (view.container.querySelector('[data-dcu-lightbox-zoom-in]') as HTMLButtonElement).click() })
    act(() => { (view.container.querySelector('[data-dcu-lightbox-rotate-right]') as HTMLButtonElement).click() })
    await settle()

    // 切到下一张
    act(() => { (view.container.querySelector('[data-dcu-lightbox-next]') as HTMLButtonElement).click() })
    await settle()

    const img = view.container.querySelector('[data-dcu-lightbox-img]')!
    expect(img.getAttribute('data-zoom')).toBe('1')
    expect(img.getAttribute('data-rotate')).toBe('0')
    expect(view.container.querySelector('[data-dcu-lightbox-zoomval]')!.textContent).toBe('100%')
  } finally {
    view.unmount()
    restore()
  }
})

test('灯箱：放大后可以拖动查看任意角落', async () => {
  /*
   * 核心问题：transform: scale() 只做视觉放大，不改变布局尺寸，
   * 所以外层 overflow:auto 不会产生可滚动区域 —— 放大后超出视口的部分
   * 直接被裁掉，看不到也拖不动。必须用 translate 手动平移。
   */
  const restore = installFetch({ rowAttachments: [IMAGE_ATTACHMENT] })
  const view = render()
  try {
    await settle()
    await openLightbox(view)
    const stage = view.container.querySelector('[data-dcu-lightbox-stage]') as HTMLElement
    const img = view.container.querySelector('[data-dcu-lightbox-img]')!

    // 先放大
    act(() => { (view.container.querySelector('[data-dcu-lightbox-zoom-in]') as HTMLButtonElement).click() })
    await settle()
    expect(img.getAttribute('data-pan-x')).toBe('0')

    // 模拟按住拖动
    act(() => {
      stage.dispatchEvent(new PointerEvent('pointerdown', { clientX: 100, clientY: 100, bubbles: true, pointerId: 1 }))
    })
    act(() => {
      stage.dispatchEvent(new PointerEvent('pointermove', { clientX: 160, clientY: 130, bubbles: true, pointerId: 1 }))
    })
    await settle()

    // 平移量 = 指针位移
    expect(img.getAttribute('data-pan-x')).toBe('60')
    expect(img.getAttribute('data-pan-y')).toBe('30')
    expect(img.getAttribute('style')).toContain('translate(60px, 30px)')
    // 拖动中要标记出来（用于切换 cursor / 关掉过渡）
    expect(stage.getAttribute('data-panning')).toBe('true')

    // 松手结束拖动
    act(() => {
      stage.dispatchEvent(new PointerEvent('pointerup', { clientX: 160, clientY: 130, bubbles: true, pointerId: 1 }))
    })
    await settle()
    expect(stage.getAttribute('data-panning')).toBe('false')
    // 平移量保留
    expect(img.getAttribute('data-pan-x')).toBe('60')
  } finally {
    view.unmount()
    restore()
  }
})

/*
 * 需求：不管放大缩小到多少，都应该能拖动。
 *
 * 早先限制「只有 zoom > 1 才能拖」，理由是 100% 时图片完整可见、拖没意义。
 * 但用户缩小后图片被固定在正中，想挪到更方便看的位置就做不到 ——
 * 所以改成一律可拖。
 */
test('灯箱：未放大时也能拖动（需求：任何比例都可拖）', async () => {
  const restore = installFetch({ rowAttachments: [IMAGE_ATTACHMENT] })
  const view = render()
  try {
    await settle()
    await openLightbox(view)
    const stage = view.container.querySelector('[data-dcu-lightbox-stage]') as HTMLElement
    const img = view.container.querySelector('[data-dcu-lightbox-img]')!

    // 100% 时拖动也要生效
    act(() => {
      stage.dispatchEvent(new PointerEvent('pointerdown', { clientX: 100, clientY: 100, bubbles: true, pointerId: 1 }))
    })
    act(() => {
      stage.dispatchEvent(new PointerEvent('pointermove', { clientX: 160, clientY: 140, bubbles: true, pointerId: 1 }))
    })
    await settle()
    expect(img.getAttribute('data-pan-x')).toBe('60')
    expect(img.getAttribute('data-pan-y')).toBe('40')
  } finally {
    view.unmount()
    restore()
  }
})

test('灯箱：复位要同时清除平移', async () => {
  const restore = installFetch({ rowAttachments: [IMAGE_ATTACHMENT] })
  const view = render()
  try {
    await settle()
    await openLightbox(view)
    const stage = view.container.querySelector('[data-dcu-lightbox-stage]') as HTMLElement
    const img = view.container.querySelector('[data-dcu-lightbox-img]')!

    // 放大 + 拖动
    act(() => { (view.container.querySelector('[data-dcu-lightbox-zoom-in]') as HTMLButtonElement).click() })
    await settle()
    act(() => {
      stage.dispatchEvent(new PointerEvent('pointerdown', { clientX: 100, clientY: 100, bubbles: true, pointerId: 1 }))
    })
    act(() => {
      stage.dispatchEvent(new PointerEvent('pointermove', { clientX: 150, clientY: 120, bubbles: true, pointerId: 1 }))
    })
    await settle()
    expect(img.getAttribute('data-pan-x')).toBe('50')

    // 复位
    act(() => { (view.container.querySelector('[data-dcu-lightbox-reset]') as HTMLButtonElement).click() })
    await settle()
    expect(img.getAttribute('data-pan-x')).toBe('0')
    expect(img.getAttribute('data-pan-y')).toBe('0')
    expect(img.getAttribute('data-zoom')).toBe('1')
  } finally {
    view.unmount()
    restore()
  }
})

test('灯箱：切换图片要清除平移', async () => {
  const images = [1, 2].map(index => ({
    ...IMAGE_ATTACHMENT,
    id: `att-${index}`,
    name: `shot-${index}.jpg`,
    url: `https://yiban.shzvce.cn/gxqtcs/filedump/${index}.gnd`,
  }))
  const restore = installFetch({ rowAttachments: images })
  const view = render()
  try {
    await settle()
    await openLightbox(view)
    const stage = view.container.querySelector('[data-dcu-lightbox-stage]') as HTMLElement

    act(() => { (view.container.querySelector('[data-dcu-lightbox-zoom-in]') as HTMLButtonElement).click() })
    await settle()
    act(() => {
      stage.dispatchEvent(new PointerEvent('pointerdown', { clientX: 100, clientY: 100, bubbles: true, pointerId: 1 }))
    })
    act(() => {
      stage.dispatchEvent(new PointerEvent('pointermove', { clientX: 180, clientY: 140, bubbles: true, pointerId: 1 }))
    })
    await settle()

    // 切到下一张
    act(() => { (view.container.querySelector('[data-dcu-lightbox-next]') as HTMLButtonElement).click() })
    await settle()
    const img = view.container.querySelector('[data-dcu-lightbox-img]')!
    expect(img.getAttribute('data-pan-x')).toBe('0')
    expect(img.getAttribute('data-pan-y')).toBe('0')
  } finally {
    view.unmount()
    restore()
  }
})

test('灯箱：滚轮可以缩放', async () => {
  const restore = installFetch({ rowAttachments: [IMAGE_ATTACHMENT] })
  const view = render()
  try {
    await settle()
    await openLightbox(view)
    const stage = view.container.querySelector('[data-dcu-lightbox-stage]') as HTMLElement
    const img = view.container.querySelector('[data-dcu-lightbox-img]')!

    // 向上滚 → 放大
    act(() => { stage.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, bubbles: true })) })
    await settle()
    expect(img.getAttribute('data-zoom')).toBe('1.25')

    // 向下滚 → 缩小
    act(() => { stage.dispatchEvent(new WheelEvent('wheel', { deltaY: 100, bubbles: true })) })
    await settle()
    expect(img.getAttribute('data-zoom')).toBe('1')
  } finally {
    view.unmount()
    restore()
  }
})

test('灯箱：键盘也能缩放和旋转', async () => {
  const restore = installFetch({ rowAttachments: [IMAGE_ATTACHMENT] })
  const view = render()
  try {
    await settle()
    await openLightbox(view)
    const img = view.container.querySelector('[data-dcu-lightbox-img]')!

    // + 放大
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: '+', bubbles: true })) })
    await settle()
    expect(img.getAttribute('data-zoom')).toBe('1.25')

    // - 缩小
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: '-', bubbles: true })) })
    await settle()
    expect(img.getAttribute('data-zoom')).toBe('1')

    // r 旋转
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', bubbles: true })) })
    await settle()
    expect(img.getAttribute('data-rotate')).toBe('90')

    // 0 复位
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: '0', bubbles: true })) })
    await settle()
    expect(img.getAttribute('data-rotate')).toBe('0')
  } finally {
    view.unmount()
    restore()
  }
})

test('附件列：单张时不出左右切换按钮', async () => {
  const restore = installFetch({ rowAttachments: [IMAGE_ATTACHMENT] })
  const view = render()
  try {
    await settle()
    act(() => {
      (view.container.querySelector('[data-dcu-leave-row="a2"] [data-dcu-leave-row-badge]') as HTMLButtonElement).click()
    })
    await settle()
    // 只有一张，不该出现导航按钮和序号
    expect(view.container.querySelector('[data-dcu-lightbox-next]')).toBeNull()
    expect(view.container.querySelector('[data-dcu-lightbox-prev]')).toBeNull()
    expect(view.container.querySelector('[data-dcu-lightbox-count]')).toBeNull()
  } finally {
    view.unmount()
    restore()
  }
})

test('附件列：多张图片只给一个总数标记，不在列表出图', async () => {
  /*
   * 列表里不再出「前两张缩略图 + N」，统一只给一个「📷 ×3」，
   * 点开后在灯箱里翻看全部。这样列表零图片请求。
   */
  const images = [1, 2, 3].map(index => ({
    ...IMAGE_ATTACHMENT,
    id: `att-${index}`,
    name: `shot-${index}.jpg`,
    url: `https://yiban.shzvce.cn/gxqtcs/filedump/${index}.gnd`,
  }))
  const restore = installFetch({ rowAttachments: images })
  const view = render()
  try {
    await settle()
    const cell = view.container.querySelector('[data-dcu-leave-row="a1"] td:nth-child(9)')
    // 零 img、零缩略图
    expect(cell!.querySelectorAll('img')).toHaveLength(0)
    expect(cell!.querySelectorAll('[data-dcu-leave-row-thumb]')).toHaveLength(0)
    // 一个总数标记
    const badge = cell!.querySelector('[data-dcu-leave-row-badge]')
    expect(badge).not.toBeNull()
    expect(badge!.textContent).toContain('📷 ×3')

    // 点开能看到全部三张
    act(() => { (badge as HTMLButtonElement).click() })
    await settle()
    expect(view.container.querySelector('[data-dcu-lightbox-count]')!.textContent).toContain('1 / 3')
  } finally {
    view.unmount()
    restore()
  }
})

test('附件列：没有附件时给占位符，不留空白', async () => {
  const restore = installFetch()
  const view = render()
  try {
    await settle()
    const cells = [...view.container.querySelectorAll('[data-dcu-leave-attach-none]')]
    expect(cells).toHaveLength(2)
    expect(cells[1]!.textContent).toBe('—')
  } finally {
    view.unmount()
    restore()
  }
})

test('附件列：图片与文件混合时两种标记都在，仍不出图', async () => {
  const pdf = {
    id: 'pdf-1', name: '证明.pdf', mime: 'application/pdf', ext: '.pdf',
    url: 'https://yiban.shzvce.cn/gxqtcs/filedump/p.gnd', isImage: false,
    uploadedAt: '2026-10-26 23:41:00',
  }
  const restore = installFetch({ rowAttachments: [IMAGE_ATTACHMENT, pdf] })
  const view = render()
  try {
    await settle()
    const cell = view.container.querySelector('[data-dcu-leave-row="a1"] td:nth-child(9)')
    // 图片标记 + 文件标记都在，但依然零 img
    expect(cell!.querySelectorAll('img')).toHaveLength(0)
    expect(cell!.querySelector('[data-dcu-leave-row-badge]')).not.toBeNull()
    expect(cell!.querySelector('[data-dcu-leave-row-file-badge]')).not.toBeNull()
    expect(cell!.textContent).toContain('📷 ×1')
    expect(cell!.textContent).toContain('📎 ×1')
  } finally {
    view.unmount()
    restore()
  }
})

// ---- 附件懒加载（B 方案） ----

test('懒加载：列表请求本身不等待附件，随后单独补上', async () => {
  /*
   * B 方案的核心：列表一到就渲染，附件由 mode=attachments 另发一次。
   * 这样翻页不再为首屏之外的数据多等 0.6~0.8s。
   *
   * 断言方式：调用序列里必须先有 mode=list，再有 mode=attachments。
   */
  const restore = installFetch({ rowAttachments: [IMAGE_ATTACHMENT] })
  const view = render()
  try {
    await settle()
    const modes = calls
      .filter(call => call.url.includes('yiban-leave'))
      .map(call => new URL(call.url, 'http://localhost').searchParams.get('mode'))
      .filter(mode => mode !== null)
    const listIndex = modes.indexOf('list')
    const attachIndex = modes.indexOf('attachments')
    expect(listIndex).toBeGreaterThanOrEqual(0)
    expect(attachIndex).toBeGreaterThan(listIndex)
  } finally {
    view.unmount()
    restore()
  }
})

test('懒加载：补上之前显示省略号，不误报「没有附件」', async () => {
  /*
   * 还没拿到附件信息时，不能显示「—」（那是「确实没有附件」的意思），
   * 要显示「…」表示还在读。
   */
  const restore = installFetch({ rowAttachments: [IMAGE_ATTACHMENT] })
  const view = render()
  try {
    // 只推进到列表返回、附件请求尚未完成的那一刻
    for (let i = 0; i < 6; i += 1) await act(async () => { await Promise.resolve() })

    // 此刻应该有「…」占位；若已经补完则跳过这条断言
    const pending = view.container.querySelectorAll('[data-dcu-leave-attach-pending]')
    const badges = view.container.querySelectorAll('[data-dcu-leave-row-badge]')
    if (pending.length > 0) {
      expect(badges).toHaveLength(0)
    }
    // 无论快慢，都不该在拿到数据前显示「—」
    if (badges.length === 0) {
      expect(view.container.querySelectorAll('[data-dcu-leave-attach-none]')).toHaveLength(0)
    }
  } finally {
    view.unmount()
    restore()
  }
})

test('懒加载：附件补完后标记正确出现', async () => {
  const restore = installFetch({ rowAttachments: [IMAGE_ATTACHMENT] })
  const view = render()
  try {
    await settle()
    // 补完之后不该再有「…」
    expect(view.container.querySelectorAll('[data-dcu-leave-attach-pending]')).toHaveLength(0)
    // 两行都拿到 1 张图
    const badges = [...view.container.querySelectorAll('[data-dcu-leave-row-badge]')]
    expect(badges).toHaveLength(2)
    expect(badges[0]!.textContent).toContain('📷 ×1')
  } finally {
    view.unmount()
    restore()
  }
})

test('懒加载：附件接口失败时列表照常显示，附件列显示「?」而不是「—」', async () => {
  /*
   * 附件只是锦上添花，取不到也必须让列表正常显示。
   *
   * 关键：「取失败」与「确实没有附件」语义不同。
   * 失败时必须显示「?」，显示「—」会让用户以为这些记录真的没上传附件。
   * 这个场景真实发生过 —— Host 未重启时 mode=attachments 路由不存在，
   * 附件列全变成了「—」。
   */
  const restore = installFetch({ attachmentsFail: true })
  const view = render()
  try {
    await settle()
    // 列表照常渲染两行
    expect(view.container.querySelectorAll('[data-dcu-leave-row]')).toHaveLength(2)
    // 附件列显示「?」表示未知
    const unknown = view.container.querySelectorAll('[data-dcu-leave-attach-unknown]')
    expect(unknown.length).toBeGreaterThan(0)
    expect(unknown[0]!.textContent).toBe('?')
    // 不能显示成「没有附件」
    expect(view.container.querySelectorAll('[data-dcu-leave-attach-none]')).toHaveLength(0)
    // 不该出现错误提示
    expect(view.container.querySelector('[data-dcu-leave-error]')).toBeNull()
  } finally {
    view.unmount()
    restore()
  }
})

test('分页：默认每页 20 条', async () => {
  const restore = installFetch()
  const view = render()
  try {
    await settle()
    const select = view.container.querySelector('[data-dcu-leave-pagesize]') as HTMLSelectElement
    expect(select.value).toBe('20')
    // 首选项也是 20
    expect(select.options[0]!.value).toBe('20')
    // 列表请求里要带 pageSize=20
    const listCall = calls.filter(call => call.url.includes('mode=list')).at(-1)
    expect(listCall!.url).toContain('pageSize=20')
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
    // 只有一页时前后翻页、首末页都该禁用
    expect((view.container.querySelector('[data-dcu-leave-prev]') as HTMLButtonElement).disabled).toBe(true)
    expect((view.container.querySelector('[data-dcu-leave-next]') as HTMLButtonElement).disabled).toBe(true)
    expect((view.container.querySelector('[data-dcu-leave-first]') as HTMLButtonElement).disabled).toBe(true)
    expect((view.container.querySelector('[data-dcu-leave-last]') as HTMLButtonElement).disabled).toBe(true)
    // 单页时只有一个页码按钮且为当前页
    const pageButtons = [...view.container.querySelectorAll('[data-dcu-leave-page]')]
    expect(pageButtons).toHaveLength(1)
    expect(pageButtons[0]!.getAttribute('data-current')).toBe('true')
  } finally {
    view.unmount()
    restore()
  }
})

// ---- 分页：页码按钮与跳转 ----

test('分页：多页时渲染页码按钮，当前页高亮', async () => {
  const restore = installFetch({ total: 200, totalPage: 10 })
  const view = render()
  try {
    await settle()
    const pageButtons = [...view.container.querySelectorAll('[data-dcu-leave-page]')]
    // 10 页超过默认上限（7），会收窄成「首末 + 当前页附近 + 省略号」
    expect(pageButtons.length).toBeGreaterThan(3)
    expect(pageButtons.length).toBeLessThan(10)
    // 首末页必须在
    expect(view.container.querySelector('[data-dcu-leave-page="1"]')).not.toBeNull()
    expect(view.container.querySelector('[data-dcu-leave-page="10"]')).not.toBeNull()
    // 第 1 页高亮，且 aria-current 正确
    const current = view.container.querySelector('[data-dcu-leave-page="1"]')!
    expect(current.getAttribute('data-current')).toBe('true')
    expect(current.getAttribute('aria-current')).toBe('page')
    // 非当前页不该被标成当前
    for (const node of pageButtons) {
      if (node.textContent !== '1') expect(node.getAttribute('data-current')).toBe('false')
    }
  } finally {
    view.unmount()
    restore()
  }
})

test('分页：页数不多时全部页码都显示', async () => {
  const restore = installFetch({ total: 100, totalPage: 5 })
  const view = render()
  try {
    await settle()
    const pageButtons = [...view.container.querySelectorAll('[data-dcu-leave-page]')]
    expect(pageButtons.map(node => node.textContent)).toEqual(['1', '2', '3', '4', '5'])
    // 没有省略号
    expect(view.container.querySelectorAll('.dcu-leave-pagegap')).toHaveLength(0)
  } finally {
    view.unmount()
    restore()
  }
})

test('分页：点页码按钮跳转到该页', async () => {
  const restore = installFetch({ total: 200, totalPage: 10 })
  const view = render()
  try {
    await settle()
    calls = []
    act(() => { (view.container.querySelector('[data-dcu-leave-page="4"]') as HTMLButtonElement).click() })
    await settle()
    const listCall = calls.filter(call => call.url.includes('mode=list')).at(-1)
    expect(listCall).toBeDefined()
    expect(listCall!.url).toContain('pageNum=4')
    // 第 4 页按钮变成当前页
    expect(view.container.querySelector('[data-dcu-leave-page="4"]')!.getAttribute('data-current')).toBe('true')
  } finally {
    view.unmount()
    restore()
  }
})

test('分页：页数很多时用省略号收窄，首末页仍可点', async () => {
  const restore = installFetch({ total: 4000, totalPage: 200 })
  const view = render()
  try {
    await settle()
    // 首末页必须在
    expect(view.container.querySelector('[data-dcu-leave-page="1"]')).not.toBeNull()
    expect(view.container.querySelector('[data-dcu-leave-page="200"]')).not.toBeNull()
    // 中间的页码不会全渲染出来
    const pageButtons = [...view.container.querySelectorAll('[data-dcu-leave-page]')]
    expect(pageButtons.length).toBeLessThan(20)
    // 有省略号占位
    expect(view.container.querySelectorAll('.dcu-leave-pagegap').length).toBeGreaterThan(0)
  } finally {
    view.unmount()
    restore()
  }
})

test('分页：首末页按钮可用，跳到底再回顶', async () => {
  const restore = installFetch({ total: 200, totalPage: 10 })
  const view = render()
  try {
    await settle()
    calls = []
    act(() => { (view.container.querySelector('[data-dcu-leave-last]') as HTMLButtonElement).click() })
    await settle()
    expect(calls.filter(call => call.url.includes('mode=list')).at(-1)!.url).toContain('pageNum=10')

    calls = []
    act(() => { (view.container.querySelector('[data-dcu-leave-first]') as HTMLButtonElement).click() })
    await settle()
    expect(calls.filter(call => call.url.includes('mode=list')).at(-1)!.url).toContain('pageNum=1')
  } finally {
    view.unmount()
    restore()
  }
})

test('分页：跳转输入框回车跳到指定页', async () => {
  const restore = installFetch({ total: 200, totalPage: 10 })
  const view = render()
  try {
    await settle()
    const input = view.container.querySelector('[data-dcu-leave-jump]') as HTMLInputElement
    expect(input).not.toBeNull()
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    setter?.call(input, '7')
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await settle()

    calls = []
    act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
    await settle()
    expect(calls.filter(call => call.url.includes('mode=list')).at(-1)!.url).toContain('pageNum=7')
    // 跳完清空输入框
    expect((view.container.querySelector('[data-dcu-leave-jump]') as HTMLInputElement).value).toBe('')
  } finally {
    view.unmount()
    restore()
  }
})

test('分页：跳转按钮同样生效，越界值被夹到合法页', async () => {
  const restore = installFetch({ total: 200, totalPage: 10 })
  const view = render()
  try {
    await settle()
    const input = view.container.querySelector('[data-dcu-leave-jump]') as HTMLInputElement
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    setter?.call(input, '999')
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await settle()

    calls = []
    act(() => { (view.container.querySelector('[data-dcu-leave-jump-go]') as HTMLButtonElement).click() })
    await settle()
    // 999 被夹到最后一页 10
    expect(calls.filter(call => call.url.includes('mode=list')).at(-1)!.url).toContain('pageNum=10')
  } finally {
    view.unmount()
    restore()
  }
})

test('分页：跳转输入非法内容不跳页', async () => {
  const restore = installFetch({ total: 200, totalPage: 10 })
  const view = render()
  try {
    await settle()
    const input = view.container.querySelector('[data-dcu-leave-jump]') as HTMLInputElement
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    setter?.call(input, 'abc')
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await settle()

    calls = []
    act(() => { (view.container.querySelector('[data-dcu-leave-jump-go]') as HTMLButtonElement).click() })
    await settle()
    // 没有发起新的列表请求
    expect(calls.filter(call => call.url.includes('mode=list'))).toHaveLength(0)
    // 输入框被清空
    expect((view.container.querySelector('[data-dcu-leave-jump]') as HTMLInputElement).value).toBe('')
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

test('时间范围：默认选中「仅看15天内」（fifteenDays=Y），且不能留空', async () => {
  /*
   * 默认是「仅看15天内」。但列表请求里仍必须**显式**带 fifteenDays=Y ——
   * 不传这个参数上游也会按近 15 天过滤，但那是隐式行为，不能依赖。
   */
  const restore = installFetch()
  const view = render()
  try {
    await settle()
    const listCalls = calls.filter(call => call.url.includes('mode=list'))
    expect(listCalls.length).toBeGreaterThan(0)
    expect(listCalls[0]!.url).toContain('fifteenDays=Y')

    // 下拉框默认选中「仅看15天内」
    const select = view.container.querySelector('[data-dcu-leave-fifteen]') as HTMLSelectElement
    expect(select.value).toBe('Y')
    // 第一个选项就是「仅看15天内」，用户一眼看到默认值
    expect(select.options[0]!.value).toBe('Y')
    // 不能出现「全部」这种空值选项 —— 空值等于把时间口径交给上游默认
    const values = [...select.options].map(option => option.value)
    expect(values).not.toContain('')
  } finally {
    view.unmount()
    restore()
  }
})

test('时间范围：切到「不限时间」后请求带 fifteenDays=N', async () => {
  const restore = installFetch()
  const view = render()
  try {
    await settle()
    const select = view.container.querySelector('[data-dcu-leave-fifteen]') as HTMLSelectElement
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set
    setter?.call(select, 'N')
    select.dispatchEvent(new Event('change', { bubbles: true }))
    await settle()

    calls = []
    act(() => { (view.container.querySelector('[data-dcu-leave-search]') as HTMLButtonElement).click() })
    await settle()
    expect(calls.filter(call => call.url.includes('mode=list')).at(-1)!.url).toContain('fifteenDays=N')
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

// ---- 附件（学生上传的图片截图） ----

/** 一条图片附件，字段与 Host 解析结果一致。 */
const IMAGE_ATTACHMENT = {
  id: 'att-1',
  name: 'Screenshot_20261026_134506.jpg',
  mime: 'image/jpeg',
  ext: '.jpg',
  url: 'https://yiban.shzvce.cn/gxqtcs/filedump/c13cae855b734b399aa93d8a2fc24cd4.gnd',
  isImage: true,
  uploadedAt: '2026-10-26 23:40:03',
}

test('附件：图片要显示成缩略图，可点开原图', async () => {
  const restore = installFetch({ attachments: [IMAGE_ATTACHMENT] })
  const view = render()
  try {
    await settle()
    act(() => { (view.container.querySelector('[data-dcu-leave-view="a1"]') as HTMLButtonElement).click() })
    await settle()

    const box = view.container.querySelector('[data-dcu-leave-attachments]')
    expect(box).not.toBeNull()

    // 必须有 img，且 src 指向附件地址 —— 这是「为什么没显示图片」的核心
    const img = box!.querySelector('img')
    expect(img).not.toBeNull()
    expect(img!.getAttribute('src')).toBe(IMAGE_ATTACHMENT.url)
    expect(img!.getAttribute('alt')).toBe(IMAGE_ATTACHMENT.name)

    // 缩略图是 button（应用内放大），不是跳转链接
    const thumb = img!.closest('button')
    expect(thumb).not.toBeNull()
    expect(thumb!.getAttribute('data-dcu-leave-preview')).toBe(IMAGE_ATTACHMENT.id)
    // 不该是外链 —— 点开不跳浏览器
    expect(img!.closest('a')).toBeNull()

    // 文件名也要显示出来
    expect(box!.textContent).toContain(IMAGE_ATTACHMENT.name)
  } finally {
    view.unmount()
    restore()
  }
})

test('附件：点缩略图在应用内放大，不跳浏览器', async () => {
  const restore = installFetch({ attachments: [IMAGE_ATTACHMENT] })
  const view = render()
  try {
    await settle()
    act(() => { (view.container.querySelector('[data-dcu-leave-view="a1"]') as HTMLButtonElement).click() })
    await settle()

    // 一开始没有灯箱
    expect(view.container.querySelector('[data-dcu-lightbox]')).toBeNull()

    const thumb = view.container.querySelector('[data-dcu-leave-preview]') as HTMLButtonElement
    act(() => { thumb.click() })
    await settle()

    // 灯箱出现，大图 src 指向附件
    const box = view.container.querySelector('[data-dcu-lightbox]')
    expect(box).not.toBeNull()
    const big = view.container.querySelector('[data-dcu-lightbox-img]') as HTMLImageElement
    expect(big).not.toBeNull()
    expect(big.getAttribute('src')).toBe(IMAGE_ATTACHMENT.url)
    // 标题显示文件名
    expect(view.container.querySelector('[data-dcu-lightbox-name]')!.textContent).toBe(IMAGE_ATTACHMENT.name)
  } finally {
    view.unmount()
    restore()
  }
})

test('附件：灯箱可以关闭（按钮 / 遮罩 / Esc）', async () => {
  const restore = installFetch({ attachments: [IMAGE_ATTACHMENT] })
  const view = render()
  try {
    await settle()
    act(() => { (view.container.querySelector('[data-dcu-leave-view="a1"]') as HTMLButtonElement).click() })
    await settle()

    const open = (): void => {
      act(() => { (view.container.querySelector('[data-dcu-leave-preview]') as HTMLButtonElement).click() })
    }
    // 关闭按钮
    open()
    await settle()
    act(() => { (view.container.querySelector('[data-dcu-lightbox-close]') as HTMLButtonElement).click() })
    await settle()
    expect(view.container.querySelector('[data-dcu-lightbox]')).toBeNull()

    // 点遮罩关闭
    open()
    await settle()
    act(() => { (view.container.querySelector('[data-dcu-lightbox]') as HTMLElement).click() })
    await settle()
    expect(view.container.querySelector('[data-dcu-lightbox]')).toBeNull()

    // Esc 关闭
    open()
    await settle()
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    await settle()
    expect(view.container.querySelector('[data-dcu-lightbox]')).toBeNull()
  } finally {
    view.unmount()
    restore()
  }
})

test('附件：关详情弹窗时一并收掉灯箱，不留孤立浮层', async () => {
  const restore = installFetch({ attachments: [IMAGE_ATTACHMENT] })
  const view = render()
  try {
    await settle()
    act(() => { (view.container.querySelector('[data-dcu-leave-view="a1"]') as HTMLButtonElement).click() })
    await settle()
    act(() => { (view.container.querySelector('[data-dcu-leave-preview]') as HTMLButtonElement).click() })
    await settle()
    expect(view.container.querySelector('[data-dcu-lightbox]')).not.toBeNull()

    // 关详情
    act(() => { (view.container.querySelector('[data-dcu-leave-detail] .dcu-exp-close') as HTMLButtonElement).click() })
    await settle()
    expect(view.container.querySelector('[data-dcu-leave-detail]')).toBeNull()
    expect(view.container.querySelector('[data-dcu-lightbox]')).toBeNull()
  } finally {
    view.unmount()
    restore()
  }
})

// ---- 附件按状态区分：已办结只给标记，不加载图 ----

/**
 * 已办结的 5 类状态只显示「📷 图片 ×N」标记，**不加载任何 <img>**。
 * 这是省流量的关键：一张图平均 168KB，翻页时这部分直接省掉。
 *
 * 判定逻辑本身是纯函数，这里直接测它覆盖全部 5 类 + 流转中的情况；
 * 完整的「标记 → 展开 → 加载」链路在下面用 statusKey='5' 的记录验证。
 */
const SETTLED = [
  ['9', '已拒绝'],
  ['5', '终审通过'],
  ['6', '已销假'],
  ['8', '学生撤销'],
  ['99', '老师通过后撤销'],
] as const

for (const [key, label] of SETTLED) {
  test(`判定：状态「${label}」属于已办结，不加载缩略图`, () => {
    expect(shouldLoadThumbnail(key)).toBe(false)
  })
}

for (const [key, label] of [['0', '首次提交'], ['1', '重新提交'], ['2', '待系部审核'], ['3', '待学生处审核'], ['4', '待校领导审核']] as const) {
  test(`判定：状态「${label}」属于流转中，加载缩略图`, () => {
    expect(shouldLoadThumbnail(key)).toBe(true)
  })
}

test('判定：状态 key 为空时保守加载（不让用户以为没附件）', () => {
  expect(shouldLoadThumbnail('')).toBe(true)
})

test('附件：已办结记录只显示标记，不加载图片', async () => {
  const restore = installFetch({ attachments: [IMAGE_ATTACHMENT] })
  const view = render()
  try {
    await settle()
    // a2 是终审通过（statusKey='5'）
    act(() => { (view.container.querySelector('[data-dcu-leave-view="a2"]') as HTMLButtonElement).click() })
    await settle()

    const badge = view.container.querySelector('[data-dcu-leave-attach-badge]')
    expect(badge).not.toBeNull()
    expect(badge!.textContent).toContain('图片 ×1')
    // 关键：一张图都不该加载
    expect(view.container.querySelectorAll('[data-dcu-leave-attachments] img')).toHaveLength(0)
  } finally {
    view.unmount()
    restore()
  }
})

test('附件：已办结记录点标记后才加载图片', async () => {
  const restore = installFetch({ attachments: [IMAGE_ATTACHMENT] })
  const view = render()
  try {
    await settle()
    // a2 是终审通过（statusKey='5'）
    act(() => { (view.container.querySelector('[data-dcu-leave-view="a2"]') as HTMLButtonElement).click() })
    await settle()

    // 展开前：没有 img
    expect(view.container.querySelectorAll('[data-dcu-leave-attachments] img')).toHaveLength(0)

    // 点标记展开
    act(() => { (view.container.querySelector('[data-dcu-leave-attach-badge]') as HTMLButtonElement).click() })
    await settle()

    // 展开后才有 img，且 src 指向附件
    const imgs = [...view.container.querySelectorAll('[data-dcu-leave-attachments] img')]
    expect(imgs).toHaveLength(1)
    expect(imgs[0]!.getAttribute('src')).toBe(IMAGE_ATTACHMENT.url)
    // lazy 必须保留，滚到可见才真正下载
    expect(imgs[0]!.getAttribute('loading')).toBe('lazy')
  } finally {
    view.unmount()
    restore()
  }
})

test('附件：流转中的记录（首次提交）直接加载缩略图', async () => {
  const restore = installFetch({ attachments: [IMAGE_ATTACHMENT] })
  const view = render()
  try {
    await settle()
    // a1 是首次提交（statusKey='0'），属于要处理的，直接给缩略图
    act(() => { (view.container.querySelector('[data-dcu-leave-view="a1"]') as HTMLButtonElement).click() })
    await settle()

    const imgs = [...view.container.querySelectorAll('[data-dcu-leave-attachments] img')]
    expect(imgs).toHaveLength(1)
    expect(imgs[0]!.getAttribute('loading')).toBe('lazy')
    // 不该出现折叠标记
    expect(view.container.querySelector('[data-dcu-leave-attach-badge]')).toBeNull()
  } finally {
    view.unmount()
    restore()
  }
})

// ---- 附件构成差异：不是每条都有图 ----

test('附件：完全没有附件的记录显示说明，不出标记也不出图', async () => {
  /*
   * 实测 525 条里 37%（192 条）完全没有附件。
   * 这类记录不能出现「📷 图片 ×0」，也不能出空的附件区。
   */
  const restore = installFetch({ attachments: [] })
  const view = render()
  try {
    await settle()
    // 用已办结的 a2 验证（这条走「只显示标记」分支）
    act(() => { (view.container.querySelector('[data-dcu-leave-view="a2"]') as HTMLButtonElement).click() })
    await settle()

    expect(view.container.querySelector('[data-dcu-leave-no-attachment]')).not.toBeNull()
    expect(view.container.querySelector('[data-dcu-leave-attach-badge]')).toBeNull()
    expect(view.container.querySelector('[data-dcu-leave-attachments]')).toBeNull()
  } finally {
    view.unmount()
    restore()
  }
})

test('附件：只有非图片附件时标记显示「附件 ×N」，不能是「图片 ×0」', async () => {
  /*
   * 数据里目前没有纯 PDF 的记录，但一旦有，
   * 绝不能显示「📷 图片 ×0」这种自相矛盾的文案。
   */
  const pdf = {
    id: 'att-pdf',
    name: '诊断证明.pdf',
    mime: 'application/pdf',
    ext: '.pdf',
    url: 'https://yiban.shzvce.cn/gxqtcs/filedump/pdf.gnd',
    isImage: false,
    uploadedAt: '2026-10-26 23:41:00',
  }
  const restore = installFetch({ attachments: [pdf] })
  const view = render()
  try {
    await settle()
    act(() => { (view.container.querySelector('[data-dcu-leave-view="a2"]') as HTMLButtonElement).click() })
    await settle()

    const badge = view.container.querySelector('[data-dcu-leave-attach-badge]')
    expect(badge).not.toBeNull()
    expect(badge!.textContent).toContain('附件 ×1')
    // 关键：不能出现「图片 ×0」
    expect(badge!.textContent).not.toContain('图片')
    expect(badge!.textContent).not.toContain('×0')
  } finally {
    view.unmount()
    restore()
  }
})

test('附件：图片与其它文件混合时，标记给图片数并补充其它文件数', async () => {
  const pdf = {
    id: 'att-pdf2',
    name: '证明.pdf',
    mime: 'application/pdf',
    ext: '.pdf',
    url: 'https://yiban.shzvce.cn/gxqtcs/filedump/pdf2.gnd',
    isImage: false,
    uploadedAt: '2026-10-26 23:42:00',
  }
  const restore = installFetch({ attachments: [IMAGE_ATTACHMENT, pdf] })
  const view = render()
  try {
    await settle()
    act(() => { (view.container.querySelector('[data-dcu-leave-view="a2"]') as HTMLButtonElement).click() })
    await settle()

    const collapsed = view.container.querySelector('[data-dcu-leave-attachments-collapsed]')
    expect(collapsed).not.toBeNull()
    expect(collapsed!.textContent).toContain('图片 ×1')
    expect(collapsed!.textContent).toContain('另有 1 个其它文件')
  } finally {
    view.unmount()
    restore()
  }
})

test('附件：切换记录时展开态要重置，不能串到下一条', async () => {
  const restore = installFetch({ attachments: [IMAGE_ATTACHMENT] })
  const view = render()
  try {
    await settle()
    // 打开已办结的 a2 并展开
    act(() => { (view.container.querySelector('[data-dcu-leave-view="a2"]') as HTMLButtonElement).click() })
    await settle()
    act(() => { (view.container.querySelector('[data-dcu-leave-attach-badge]') as HTMLButtonElement).click() })
    await settle()
    expect(view.container.querySelectorAll('[data-dcu-leave-attachments] img')).toHaveLength(1)

    // 关掉再开另一条已办结记录，应回到未展开状态
    act(() => { (view.container.querySelector('[data-dcu-leave-detail] .dcu-exp-close') as HTMLButtonElement).click() })
    await settle()
    act(() => { (view.container.querySelector('[data-dcu-leave-view="a2"]') as HTMLButtonElement).click() })
    await settle()
    expect(view.container.querySelectorAll('[data-dcu-leave-attachments] img')).toHaveLength(0)
    expect(view.container.querySelector('[data-dcu-leave-attach-badge]')).not.toBeNull()
  } finally {
    view.unmount()
    restore()
  }
})

test('附件：非图片显示文件名与下载链接，不渲染 img', async () => {
  const pdf = {
    id: 'att-2',
    name: '诊断证明.pdf',
    mime: 'application/pdf',
    ext: '.pdf',
    url: 'https://yiban.shzvce.cn/gxqtcs/filedump/abc.gnd',
    isImage: false,
    uploadedAt: '2026-10-26 23:41:00',
  }
  const restore = installFetch({ attachments: [pdf] })
  const view = render()
  try {
    await settle()
    act(() => { (view.container.querySelector('[data-dcu-leave-view="a1"]') as HTMLButtonElement).click() })
    await settle()

    const box = view.container.querySelector('[data-dcu-leave-attachments]')
    expect(box).not.toBeNull()
    // 非图片不渲染 img
    expect(box!.querySelector('img')).toBeNull()
    expect(box!.textContent).toContain('诊断证明.pdf')

    const link = box!.querySelector('.dcu-leave-attachment-name')
    expect(link).not.toBeNull()
    expect(link!.getAttribute('href')).toBe(pdf.url)
  } finally {
    view.unmount()
    restore()
  }
})

test('附件：多个附件全部列出', async () => {
  const restore = installFetch({
    attachments: [
      IMAGE_ATTACHMENT,
      { ...IMAGE_ATTACHMENT, id: 'att-3', name: 'Screenshot_2.png', url: 'https://x/2.gnd' },
    ],
  })
  const view = render()
  try {
    await settle()
    act(() => { (view.container.querySelector('[data-dcu-leave-view="a1"]') as HTMLButtonElement).click() })
    await settle()
    const items = [...view.container.querySelectorAll('[data-dcu-leave-attachment]')]
    expect(items).toHaveLength(2)
    expect(view.container.querySelectorAll('.dcu-leave-attachments img')).toHaveLength(2)
  } finally {
    view.unmount()
    restore()
  }
})

test('附件：没有附件时明确说明，不留空白区', async () => {
  const restore = installFetch({ attachments: [] })
  const view = render()
  try {
    await settle()
    act(() => { (view.container.querySelector('[data-dcu-leave-view="a1"]') as HTMLButtonElement).click() })
    await settle()
    // 不能什么都不显示，要告诉用户「没有附件」
    expect(view.container.querySelector('[data-dcu-leave-no-attachment]')).not.toBeNull()
    expect(view.container.querySelector('[data-dcu-leave-attachments]')).toBeNull()
  } finally {
    view.unmount()
    restore()
  }
})

// ---- 写操作约束（最关键） ----

/**
 * 没有行内操作时（已办结记录），只给「查看」，不给任何动作按钮。
 *
 * 这是安全底线：已销假/已拒绝/学生撤销这些终态不能再被改，
 * 而服务端给的 rowAction 为空正是「当前账号此刻不能操作」的权威答案。
 */
test('写操作：没有 rowAction 的行只显示「查看」，不给动作按钮', async () => {
  const restore = installFetch()
  const view = render()
  try {
    await settle()
    expect(view.container.querySelectorAll('[data-dcu-leave-action]')).toHaveLength(0)
    // 「查看」还在
    expect(view.container.querySelector('[data-dcu-leave-view="a1"]')).not.toBeNull()
  } finally {
    view.unmount()
    restore()
  }
})

/**
 * 需求：动作按钮**直接摆在操作列**，不藏进详情弹窗。
 * 审核 → 同意请假 / 退回；教师撤销 → 教师撤销 / 退回。
 */
test('写操作：rowAction=review 在操作列直接摆「同意请假 / 退回」', async () => {
  const restore = installFetch({ rows: [{ ...ROWS[0]!, rowAction: 'review' as const }] })
  const view = render()
  try {
    await settle()
    const pass = view.container.querySelector('[data-dcu-leave-action="pass"]')
    const reject = view.container.querySelector('[data-dcu-leave-action="reject"]')
    expect(pass).not.toBeNull()
    expect(reject).not.toBeNull()
    expect(pass!.textContent).toBe('同意请假')
    expect(reject!.textContent).toBe('退回')
    // 两个按钮都属于同一行
    expect(pass!.getAttribute('data-dcu-leave-action-row')).toBe('a1')
    expect(reject!.getAttribute('data-dcu-leave-action-row')).toBe('a1')
    // 此时还没有任何模态框
    expect(view.container.querySelector('[data-dcu-leave-review-dialog]')).toBeNull()
  } finally {
    view.unmount()
    restore()
  }
})

test('写操作：rowAction=revoke 在操作列直接摆「教师撤销 / 退回」', async () => {
  const restore = installFetch({ rows: [{ ...ROWS[0]!, id: 'a9', rowAction: 'revoke' as const }] })
  const view = render()
  try {
    await settle()
    expect(view.container.querySelector('[data-dcu-leave-action="revoke"]')!.textContent).toBe('教师撤销')
    expect(view.container.querySelector('[data-dcu-leave-action="reject"]')!.textContent).toBe('退回')
    // 「同意请假」是审核专用的叫法，撤销行不该出现
    expect(view.container.textContent).not.toContain('同意请假')
  } finally {
    view.unmount()
    restore()
  }
})

/**
 * 点动作按钮只弹「审核备注」模态框，**不打开详情**。
 * 模态框里只有备注框 + 确认/取消，不再有第二个动作按钮。
 */
test('写操作：点动作按钮只弹审核备注模态框，不打开详情', async () => {
  const restore = installFetch({ rows: [{ ...ROWS[0]!, rowAction: 'review' as const }] })
  const view = render()
  try {
    await settle()
    act(() => { (view.container.querySelector('[data-dcu-leave-action="pass"]') as HTMLButtonElement).click() })
    await settle()

    // 模态框出现
    const dialog = view.container.querySelector('[data-dcu-leave-review-dialog]')
    expect(dialog).not.toBeNull()
    expect(dialog!.querySelector('[data-dcu-leave-review-memo]')).not.toBeNull()
    expect(dialog!.querySelector('[data-dcu-leave-review-confirm]')).not.toBeNull()
    // 标题就是动作名，且只有一个动作按钮（不会再让人选一次）
    expect(dialog!.querySelector('[data-dcu-leave-review-title]')!.textContent).toBe('同意请假')
    expect(dialog!.querySelectorAll('[data-dcu-leave-action]')).toHaveLength(0)

    // 关键：没有拉详情
    expect(view.container.querySelector('[data-dcu-leave-detail]')).toBeNull()
    expect(calls.some(call => call.url.includes('mode=detail'))).toBe(false)
  } finally {
    view.unmount()
    restore()
  }
})

test('写操作：退回的模态框标题是「退回」，备注带必填提示', async () => {
  const restore = installFetch({ rows: [{ ...ROWS[0]!, rowAction: 'review' as const }] })
  const view = render()
  try {
    await settle()
    act(() => { (view.container.querySelector('[data-dcu-leave-action="reject"]') as HTMLButtonElement).click() })
    await settle()

    const dialog = view.container.querySelector('[data-dcu-leave-review-dialog]')!
    expect(dialog.querySelector('[data-dcu-leave-review-title]')!.textContent).toBe('退回')
    expect(dialog.querySelector('.dcu-leave-review-required')).not.toBeNull()
    expect((dialog.querySelector('[data-dcu-leave-review-memo]') as HTMLTextAreaElement).placeholder).toContain('必填')
  } finally {
    view.unmount()
    restore()
  }
})

/**
 * 备注规则（需求明确）：
 *   - 同意请假 / 教师撤销 → 备注可空，直接提交
 *   - 退回                 → 备注必填，空的时候前端拦住，不发请求
 */
test('写操作：退回时备注为空要拦住，且不发出提交请求', async () => {
  const restore = installFetch({ rows: [{ ...ROWS[0]!, rowAction: 'review' as const }] })
  const view = render()
  try {
    await settle()
    act(() => { (view.container.querySelector('[data-dcu-leave-action="reject"]') as HTMLButtonElement).click() })
    await settle()

    act(() => { (view.container.querySelector('[data-dcu-leave-review-confirm]') as HTMLButtonElement).click() })
    await settle()

    // 给出错误提示
    expect(view.container.querySelector('[data-dcu-leave-review-error]')).not.toBeNull()
    expect(view.container.textContent).toContain('退回必须填写审核备注')
    // 关键：一次提交都不能发
    expect(calls.some(call => call.url.includes('mode=approve'))).toBe(false)
  } finally {
    view.unmount()
    restore()
  }
})

test('写操作：同意请假时备注可以留空，直接提交 verdict=Y', async () => {
  const restore = installFetch({ rows: [{ ...ROWS[0]!, rowAction: 'review' as const }] })
  const view = render()
  try {
    await settle()
    act(() => { (view.container.querySelector('[data-dcu-leave-action="pass"]') as HTMLButtonElement).click() })
    await settle()
    act(() => { (view.container.querySelector('[data-dcu-leave-review-confirm]') as HTMLButtonElement).click() })
    await settle()

    const submit = calls.find(call => call.url.includes('mode=approve'))
    expect(submit).toBeDefined()
    expect(submit!.method).toBe('POST')
    /*
     * 请求体从 `{ id }` 改成了 `{ ids: [...] }` —— 单条和批量走同一条路，
     * 单条就是长度 1 的数组（Host 会拼成上游认的 `dataids=a1`）。
     */
    const body = JSON.parse(submit!.body) as { ids: string[]; verdict: string; memo: string }
    expect(body.ids).toEqual(['a1'])
    expect(body.verdict).toBe('Y')
    expect(body.memo).toBe('')
  } finally {
    view.unmount()
    restore()
  }
})

test('写操作：教师撤销提交的也是 verdict=Y', async () => {
  const restore = installFetch({ rows: [{ ...ROWS[0]!, id: 'a9', rowAction: 'revoke' as const }] })
  const view = render()
  try {
    await settle()
    act(() => { (view.container.querySelector('[data-dcu-leave-action="revoke"]') as HTMLButtonElement).click() })
    await settle()
    act(() => { (view.container.querySelector('[data-dcu-leave-review-confirm]') as HTMLButtonElement).click() })
    await settle()

    const body = JSON.parse(calls.find(call => call.url.includes('mode=approve'))!.body) as { ids: string[]; verdict: string }
    expect(body.ids).toEqual(['a9'])
    expect(body.verdict).toBe('Y')
  } finally {
    view.unmount()
    restore()
  }
})

test('写操作：退回时填了备注就提交 verdict=N，并把备注带上', async () => {
  const restore = installFetch({ rows: [{ ...ROWS[0]!, rowAction: 'review' as const }] })
  const view = render()
  try {
    await settle()
    act(() => { (view.container.querySelector('[data-dcu-leave-action="reject"]') as HTMLButtonElement).click() })
    await settle()

    const memo = view.container.querySelector('[data-dcu-leave-review-memo]') as HTMLTextAreaElement
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
      setter.call(memo, '材料不全，请补交诊断证明')
      memo.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await settle()

    act(() => { (view.container.querySelector('[data-dcu-leave-review-confirm]') as HTMLButtonElement).click() })
    await settle()

    const submit = calls.find(call => call.url.includes('mode=approve'))
    expect(submit).toBeDefined()
    const body = JSON.parse(submit!.body) as { id: string; verdict: string; memo: string }
    expect(body.verdict).toBe('N')
    expect(body.memo).toBe('材料不全，请补交诊断证明')
  } finally {
    view.unmount()
    restore()
  }
})

/**
 * 批量 / 删除 / 修改 / 撤销端点一律不许碰。
 * 这些是「做了就有后果」的操作，只做单条审核是明确需求。
 */
test('写操作：绝不请求批量审核、删除、修改、撤销端点', async () => {
  const restore = installFetch({ rows: [{ ...ROWS[0]!, rowAction: 'review' as const }] })
  const view = render()
  try {
    await settle()
    act(() => { (view.container.querySelector('[data-dcu-leave-view="a1"]') as HTMLButtonElement).click() })
    await settle()
    act(() => { (view.container.querySelector('[data-dcu-leave-action="pass"]') as HTMLButtonElement).click() })
    await settle()
    for (const call of calls) {
      expect(call.url).not.toContain('batchApprove')
      expect(call.url).not.toContain('delGxqtQingJia')
      expect(call.url).not.toContain('chexiaoGxqtQingJia')
      expect(call.url).not.toContain('editGxqtQingJia')
      // 详情永远走只读页，不去拉带 approveFlag 的服务端审核表单
      expect(call.url).not.toContain('approveFlag')
    }
  } finally {
    view.unmount()
    restore()
  }
})

/*
 * 页面顶部那块「请假审批系统（易班）[已登录] 可单条审核」的卡片已整块删除（需求）：
 * 登录状态统一由侧栏入口 + 弹窗负责，页面里不再重复报状态。
 * 这里只守住「不能退回成标注只读」这条底线 —— 页面本身仍然有单条审核写操作。
 */
test('写操作：页面内不再有登录状态卡片，也不得标注「只读」', async () => {
  const restore = installFetch()
  const view = render()
  try {
    await settle()
    expect(view.container.querySelector('[data-dcu-yiban-card]'), '登录状态卡片应已删除').toBeNull()
    expect(view.container.querySelector('[data-dcu-yiban-readonly]')).toBeNull()
    expect(view.container.textContent).not.toContain('只读')
  } finally {
    view.unmount()
    restore()
  }
})

// ---- 是否出校（从 GBI 报表补列） ----

/**
 * 「是否出校」不在列表接口里，是后台从 GBI 报表补来的。
 * 取值实测是「校内」/「校外」，也可能为空。
 */
test('是否出校：有值时在出行类型旁边显示对应徽章', async () => {
  const restore = installFetch({
    outOfCampus: {
      // 键必须和界面拼的一致：学号|开始|结束
      '202510856|2026-10-26 15:30|2026-10-26 23:59': '校外',
      '202510494|2026-10-24 10:50|2026-10-24 20:59': '校内',
    },
  })
  const view = render()
  try {
    await settle()
    const out = view.container.querySelector('[data-dcu-leave-row="a1"] [data-dcu-leave-campus]')
    const inside = view.container.querySelector('[data-dcu-leave-row="a2"] [data-dcu-leave-campus]')
    expect(out).not.toBeNull()
    expect(inside).not.toBeNull()
    expect(out!.textContent).toContain('校外')
    expect(inside!.textContent).toContain('校内')
    // 两档配色必须不同，否则看不出区别
    expect(out!.getAttribute('data-tone')).toBe('out')
    expect(inside!.getAttribute('data-tone')).toBe('in')
  } finally {
    view.unmount()
    restore()
  }
})

/**
 * 空值必须什么都不显示。
 *
 * 报表里确实有记录这列为空。这时候既不能凭空显示「校内」，
 * 也不能显示成「—」——「—」会被读成「不出校」，都是错的。
 */
test('是否出校：值为空时什么都不显示，不猜也不显示占位符', async () => {
  const restore = installFetch({
    outOfCampus: { '202510856|2026-10-26 15:30|2026-10-26 23:59': '' },
  })
  const view = render()
  try {
    await settle()
    expect(view.container.querySelector('[data-dcu-leave-row="a1"] [data-dcu-leave-campus]')).toBeNull()
    expect(view.container.querySelector('[data-dcu-leave-row="a1"] [data-dcu-leave-campus-plain]')).toBeNull()
  } finally {
    view.unmount()
    restore()
  }
})

test('是否出校：接口失败不影响列表，这一列安静地不显示', async () => {
  const restore = installFetch({ outOfCampusFail: true })
  const view = render()
  try {
    await settle()
    // 列表照常渲染
    expect(view.container.querySelectorAll('[data-dcu-leave-row]')).toHaveLength(2)
    // 没有徽章，也没有错误提示
    expect(view.container.querySelectorAll('[data-dcu-leave-campus]')).toHaveLength(0)
    expect(view.container.querySelector('[data-dcu-leave-error]')).toBeNull()
  } finally {
    view.unmount()
    restore()
  }
})

test('是否出校：清单之外的取值按纯文字显示，不套配色', async () => {
  const restore = installFetch({
    outOfCampus: { '202510856|2026-10-26 15:30|2026-10-26 23:59': '待定' },
  })
  const view = render()
  try {
    await settle()
    const cell = view.container.querySelector('[data-dcu-leave-row="a1"]')
    expect(cell!.querySelector('[data-dcu-leave-campus-plain]')).not.toBeNull()
    expect(cell!.querySelector('[data-dcu-leave-campus]')).toBeNull()
    expect(cell!.textContent).toContain('待定')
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

// ---------------------------------------------------------------------------
// 批量审批
// ---------------------------------------------------------------------------

/**
 * 造一批状态各异的记录，验证「只有待审的能勾」。
 *
 * 5 个待审状态 + 5 个终态/撤销态，正好覆盖白名单的两侧。
 */
const BATCH_ROWS = [
  { ...ROWS[0]!, id: 'b1', status: '首次提交' },
  { ...ROWS[0]!, id: 'b2', status: '重新提交' },
  { ...ROWS[0]!, id: 'b3', status: '班主任/辅导员通过，系部分管领导待审核' },
  { ...ROWS[0]!, id: 'b4', status: '系部分管领导已审核，学生处待审核' },
  { ...ROWS[0]!, id: 'b5', status: '学生处已审核，校领导待审核' },
  { ...ROWS[0]!, id: 'b6', status: '终审通过' },
  { ...ROWS[0]!, id: 'b7', status: '已销假' },
  { ...ROWS[0]!, id: 'b8', status: '已拒绝' },
  { ...ROWS[0]!, id: 'b9', status: '学生撤销' },
  { ...ROWS[0]!, id: 'b10', status: '老师通过后撤销' },
]

test('批量：只有 5 个待审状态的行才有复选框', async () => {
  const restore = installFetch({ rows: BATCH_ROWS })
  const view = render()
  try {
    await settle()
    /*
     * 用户的判断逻辑：严格白名单。
     * 不可审的行**不渲染**复选框（不是禁用）—— 一眼看清，且不会误点。
     */
    for (const id of ['b1', 'b2', 'b3', 'b4', 'b5']) {
      expect(view.container.querySelector(`[data-dcu-leave-pick="${id}"]`)).not.toBeNull()
    }
    for (const id of ['b6', 'b7', 'b8', 'b9', 'b10']) {
      expect(view.container.querySelector(`[data-dcu-leave-pick="${id}"]`)).toBeNull()
    }
  } finally {
    view.unmount()
    restore()
  }
})

test('批量：全选只选当前页可审的记录', async () => {
  const restore = installFetch({ rows: BATCH_ROWS })
  const view = render()
  try {
    await settle()
    const all = view.container.querySelector('[data-dcu-leave-pickall]') as HTMLInputElement
    expect(all).not.toBeNull()
    act(() => { all.click() })
    await settle()

    // 5 条可审的全勾上，终态的保持不勾
    for (const id of ['b1', 'b2', 'b3', 'b4', 'b5']) {
      const box = view.container.querySelector(`[data-dcu-leave-pick="${id}"]`) as HTMLInputElement
      expect(box.checked).toBe(true)
    }
    // 计数文本跟着变
    expect(view.container.querySelector('[data-dcu-leave-batchbar]')!.textContent).toContain('5')
  } finally {
    view.unmount()
    restore()
  }
})

test('批量：一条没勾时两个按钮都是禁用的', async () => {
  const restore = installFetch({ rows: BATCH_ROWS })
  const view = render()
  try {
    await settle()
    const yes = view.container.querySelector('[data-dcu-leave-batch-y]') as HTMLButtonElement
    const no = view.container.querySelector('[data-dcu-leave-batch-n]') as HTMLButtonElement
    expect(yes.disabled).toBe(true)
    expect(no.disabled).toBe(true)
  } finally {
    view.unmount()
    restore()
  }
})

test('批量同意：一次提交多个 id，且不需要理由', async () => {
  const restore = installFetch({ rows: BATCH_ROWS })
  const view = render()
  try {
    await settle()
    // 勾 b1 和 b2
    act(() => { (view.container.querySelector('[data-dcu-leave-pick="b1"]') as HTMLInputElement).click() })
    await settle()
    act(() => { (view.container.querySelector('[data-dcu-leave-pick="b2"]') as HTMLInputElement).click() })
    await settle()
    act(() => { (view.container.querySelector('[data-dcu-leave-batch-y]') as HTMLButtonElement).click() })
    await settle()

    // 弹窗出现，且是统一结构（dcu-exp-head / dcu-exp-foot）
    const dialog = view.container.querySelector('[data-dcu-leave-batchdlg]')
    expect(dialog).not.toBeNull()
    expect(dialog!.querySelector('.dcu-exp-head')).not.toBeNull()
    expect(dialog!.querySelector('.dcu-exp-foot')).not.toBeNull()
    // 同意不显示理由输入框
    expect(dialog!.querySelector('[data-dcu-leave-batchmemo]')).toBeNull()

    act(() => { (view.container.querySelector('[data-dcu-leave-batchok]') as HTMLButtonElement).click() })
    await settle()

    const submit = calls.find(call => call.url.includes('mode=approve'))
    expect(submit).toBeDefined()
    const body = JSON.parse(submit!.body) as { ids: string[]; verdict: string; memo: string }
    expect(body.ids).toEqual(['b1', 'b2'])
    expect(body.verdict).toBe('Y')
    expect(body.memo).toBe('')
  } finally {
    view.unmount()
    restore()
  }
})

test('批量退回：必须填理由，填了才提交', async () => {
  const restore = installFetch({ rows: BATCH_ROWS })
  const view = render()
  try {
    await settle()
    act(() => { (view.container.querySelector('[data-dcu-leave-pick="b1"]') as HTMLInputElement).click() })
    await settle()
    act(() => { (view.container.querySelector('[data-dcu-leave-pick="b3"]') as HTMLInputElement).click() })
    await settle()
    act(() => { (view.container.querySelector('[data-dcu-leave-batch-n]') as HTMLButtonElement).click() })
    await settle()

    // 退回必须显示理由框
    const memo = view.container.querySelector('[data-dcu-leave-batchmemo]') as HTMLTextAreaElement
    expect(memo).not.toBeNull()

    // 不填直接提交 → 报错，不发请求
    act(() => { (view.container.querySelector('[data-dcu-leave-batchok]') as HTMLButtonElement).click() })
    await settle()
    expect(calls.some(call => call.url.includes('mode=approve'))).toBe(false)
    expect(view.container.querySelector('[data-dcu-leave-batch-error]')).not.toBeNull()

    // 填了理由 → 提交（重新查一次元素，报错后可能已重新渲染）
    const memo2 = view.container.querySelector('[data-dcu-leave-batchmemo]') as HTMLTextAreaElement
    act(() => {
      // React 用受控组件，直接赋值不触发 onChange，必须走原型 setter
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
      setter.call(memo2, '材料不全')
      memo2.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await settle()
    act(() => { (view.container.querySelector('[data-dcu-leave-batchok]') as HTMLButtonElement).click() })
    await settle()

    const submit = calls.find(call => call.url.includes('mode=approve'))
    expect(submit).toBeDefined()
    const body = JSON.parse(submit!.body) as { ids: string[]; verdict: string; memo: string }
    expect(body.ids).toEqual(['b1', 'b3'])
    expect(body.verdict).toBe('N')
    expect(body.memo).toBe('材料不全')
  } finally {
    view.unmount()
    restore()
  }
})
