/**
 * 请假审批系统（易班 yiban.shzvce.cn）业务。
 *
 * 查询接口（只读）：
 *   - POST /rcsw/listjsonGxqtQingJia.do   请假列表（分页 + 筛选）
 *   - GET  /rcsw/viewGxqtQingJia.do       请假详情（HTML，含审核历史）
 *
 * **唯一允许的写操作**（需求明确：只做单条审核）：
 *   - POST /rcsw/saveapproveGxqtQingJia.do?approvestatus=Y|N
 *       审核通过 / 退回，body 是 dataids=<id>&approvememo=<备注>。
 *       「教师撤销」走的也是它，同样传 approvestatus=Y
 *       （依据：撤销后审核历史里多出的那条记录，状态列写的是「通过」）。
 *
 * 仍然**不碰**的写操作：
 *   - POST /rcsw/batchApproveGxqtQingJia.do   批量审核（一次影响多条，暂不做）
 *   - DELETE /rcsw/delGxqtQingJia.do          删除整条记录（硬删除，不可逆）
 *   - POST /rcsw/chexiaoGxqtQingJia.do        撤销（端点存在，但列表页并不使用它）
 *   - /rcsw/editGxqtQingJia.do                修改记录内容（教师无权限）
 *   - 附件上传 / 删除、销假等
 *
 * 详情页有两条 URL，差别很关键：
 *   - 不带 approveFlag → 纯只读页，页脚只有「关闭」        ← 「查看」用这条
 *   - 带 approveFlag=Y → 多出「审核备注」与「审核通过/退回」  ← 「审核」用这条
 *     实测「审核」和「教师撤销」两个按钮指向的是**同一个** approveFlag=Y 页面，
 *     页面内容逐字节相同，只有列表按钮的文案不同。
 *
 * 「是否出校」这个字段要单独说：**列表接口里没有它**（38 个字段全看过），
 * 但它存在于学校的 GBI 报表「请假列表」里。所以走报表接口补一列，
 * 用「学号 + 开始时间 + 结束时间」和主列表对齐（实测 529/529 全命中）。
 */
import { readYibanSession } from './yiban-credentials.ts'

/** 学工系统基址。 */
const BASE = 'https://yiban.shzvce.cn/gxqtxiaoyingyong'

/** GBI 报表系统基址（另一套应用，「是否出校」只有这里才有）。 */
const GBI_BASE = 'https://yiban.shzvce.cn'

/** 「请假列表」报表的 publicid。 */
const LEAVE_REPORT_PUBLIC_ID = '669f6b27dd3641589f62bfb053de8a8d'

/** 与学校前端一致的请求头。服务端会看 X-Requested-With 与 Referer。 */
const BASE_HEADERS: Readonly<Record<string, string>> = {
  Accept: 'application/json, text/javascript, */*; q=0.01',
  'X-Requested-With': 'XMLHttpRequest',
  Referer: `${BASE}/rcsw/listGxqtQingJia.do`,
  Origin: 'https://yiban.shzvce.cn',
}

/** 会话失效时抛这个，让上层提示「重新登录」而不是当成空列表。 */
export class YibanSessionExpiredError extends Error {
  constructor(message = '易班会话已过期，请重新登录请假审批系统。') {
    super(message)
    this.name = 'YibanSessionExpiredError'
  }
}

/** 服务端明确说「没有数据」（code 9999），不是错误。 */
export class YibanEmptyResultError extends Error {
  constructor(message = '没有查找到任何数据！') {
    super(message)
    this.name = 'YibanEmptyResultError'
  }
}

async function sessionCookie(): Promise<string> {
  const session = await readYibanSession()
  if (session === undefined) throw new YibanSessionExpiredError()
  return session.cookie
}

/**
 * 判断响应是不是「登录已超时」。
 *
 * 实测：列表接口在会话过期时仍返回 HTTP 200，body 是
 * `{"code":"301","data":"<SSO 登录页 URL>","msg":"登陆已超时..."}`；
 * 详情接口则直接吐 SSO 登录页 HTML。两种都要识别出来。
 */
function looksExpiredJson(payload: unknown): boolean {
  if (payload === null || typeof payload !== 'object') return false
  const record = payload as Record<string, unknown>
  return String(record.code) === '301'
}

function looksExpiredHtml(html: string): boolean {
  return /统一身份认证登录/.test(html) || /loginssopage/.test(html)
}

/** 去掉 HTML 标签与多余空白，把详情页的 value 单元格变成纯文本。 */
function textOf(html: string): string {
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ')
    .trim()
}

// ---------------------------------------------------------------------------
// 列表
// ---------------------------------------------------------------------------

/** 一个下拉选项（key + 显示文案）。 */
export type LeaveOption = { value: string; label: string }

/** 一条请假记录的附件。 */
export type LeaveAttachment = {
  id: string
  /** 文件名，如 Screenshot_20261026_134506.jpg。 */
  name: string
  /** MIME 类型，如 image/jpeg。 */
  mime: string
  /** 扩展名，如 .jpg。 */
  ext: string
  /** 可直接访问的地址（实测无需 Cookie，是公开静态路径）。 */
  url: string
  /** 是否图片：界面据此决定直接预览还是给下载链接。 */
  isImage: boolean
  /** 上传时间。 */
  uploadedAt: string
}

/** 一条请假记录（只保留界面要用的字段）。 */
export type LeaveRow = {
  id: string
  studentNo: string
  name: string
  college: string
  major: string
  className: string
  type: string
  reason: string
  /** 省（`gxqt_qingjia_sheng`）。市内请假为空串。 */
  province: string
  /** 市（`gxqt_qingjia_shi`）。 */
  city: string
  /** 区/县（`gxqt_qingjia_quxian`）。 */
  county: string
  /** 详细地址（`gxqt_qingjia_qjqx`），不含省市县。 */
  address: string
  /**
   * 请假去向的完整展示文本 = 省 + 市 + 区县 + 详细地址。
   *
   * 由 {@link composeDestination} 拼好，界面直接显示这个字段即可。
   * 不要再单独拿 `gxqt_qingjia_qjqx` 当去向 —— 那只是详细地址，
   * 省市县在另外三个字段里，只取 qjqx 会丢掉「省 市 县」。
   */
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
  /** 服务端给的状态文案，例如「首次提交」「终审通过」。 */
  status: string
  /** 服务端给的状态配色样式串（如 `color:#fd8008;font-weight:bold`），原样透传。 */
  statusStyle: string
  /** 审核状态 key（0/1/2/3/4/5/6/8/9/99），筛选用。 */
  statusKey: string
  /**
   * 该条是否有附件。
   *
   * **列表接口拿不到这个信息**：实测 525 条的 `frameGxqtUploads` 全是 null，
   * 附件只存在于详情页。真正可靠的来源是下面的 `attachments`。
   * 保留字段只是为了兼容既有类型，界面不要依赖它。
   */
  hasUploads: boolean
  /**
   * 附件列表。
   *
   * 由 Host 在返回列表前并发读详情页解析填充；取不到就是空数组。
   * 列表里要直接显示附件缩略图/计数，靠的就是这个字段。
   */
  attachments: LeaveAttachment[]
  /**
   * 这一行当前账号能执行的操作。
   *
   * 来源是列表接口的 `samplewfcode` 字段 —— 它不是编码，而是一段
   * **按钮 HTML**，由服务端按「当前登录人 + 记录状态」渲染：
   *
   *   `>审核<`      → 首次提交，可以审
   *   `>教师撤销<`  → 终审通过，可以撤销
   *   `''`          → 已办结，没有操作
   *
   * 为什么必须用它而不是按状态自己判断：这是服务端给的**权威答案**，
   * 换账号、换角色、学校改流程都会自动跟上，我方不必猜。
   * 实测 `showbtn` 字段恒为 null，只有这个字段有内容。
   */
  rowAction: LeaveRowAction
  /**
   * 是否出校（`校内` / `校外` / 空串）。
   *
   * **列表接口里没有这个字段**，它只存在于学校的 GBI 报表「请假列表」中。
   * 由 {@link fetchOutOfCampus} 按「学号 + 开始时间 + 结束时间」与主列表对齐后填充。
   *
   * 取值实测是「校内」「校外」两个词（不是「不出校园」「出校园」），
   * 且有约 0.6% 的记录为空 —— 界面要按「可能为空」处理。
   */
  outOfCampus: string
}

/**
 * 行内操作类型。
 *
 * - `review`：审核（首次提交）—— 弹窗里叫「同意请假 / 退回」
 * - `revoke`：教师撤销（终审通过）—— 弹窗里叫「教师撤销 / 退回」
 * - `''`：无操作
 *
 * 两者提交的是**同一个接口、同一组参数**，只有按钮文案不同
 * （见需求：教师撤销对应审核通过，审核对应同意请假）。
 */
export type LeaveRowAction = 'review' | 'revoke' | ''

/**
 * 从 `samplewfcode` 里解析出可执行的操作。
 *
 * 该字段是服务端渲染的按钮 HTML，形如：
 *   `<a class="layui-btn ..." lay-event="edit" gxqt-url="...approveFlag=Y" ...>审核</a>`
 * 所以直接按按钮文案判定，不解析 URL —— URL 里的 approveFlag 两者都一样，
 * 区分不出是「审核」还是「教师撤销」。
 */
export function parseRowAction(samplewfcode: unknown): LeaveRowAction {
  if (typeof samplewfcode !== 'string' || samplewfcode === '') return ''
  // 取最后一个 >文案< 里的内容，忽略标签属性里可能出现的同名文字
  const label = /<a\b[^>]*>([\s\S]*?)<\/a>/i.exec(samplewfcode)
  const text = (label?.[1] ?? '').replace(/<[^>]+>/g, '').trim()
  if (text === '审核') return 'review'
  if (text === '教师撤销') return 'revoke'
  return ''
}

export type LeaveListResult = {
  rows: LeaveRow[]
  total: number
  pageNum: number
  pageSize: number
  totalPage: number
}

/** 列表请求可用的筛选项（全部对应学校前端的查询条件）。 */
export type LeaveFilter = {
  /** 学号，精确匹配。 */
  studentNo: string
  /** 姓名，精确匹配（学校接口本身不支持模糊）。 */
  name: string
  /** 学院 key（UUID），不是名称。 */
  college: string
  /** 专业 key（UUID）。 */
  major: string
  /** 班级 key（UUID）。 */
  className: string
  /** 天数，精确匹配。 */
  days: string
  /** 出行类型 key：1=市内、2=省内(出市)、3=省外(出省)。 */
  travelType: string
  /** 个人联系方式。 */
  phone: string
  /** 审核状态 key；多个用逗号分隔，「全部」= 字典里所有 key。 */
  status: string
  /**
   * 时间范围：Y = 只看 15 天内，N = 不限时间。
   *
   * **必须显式传值。** 实测不传这个参数时上游默认按「近 15 天」过滤
   * （不传 20 条，传 N 37 条），所以不能让空串漏下去 —— 空串等于
   * 把时间口径交给上游默认，行为不可控。
   *
   * 默认给 Y（15 天内）：这是日常巡课/审批最常用的窗口，
   * 也能避免 318 条「已销假」把首屏灌满。
   */
  fifteenDays: string
}

/** 默认筛选：只看 15 天内（fifteenDays=Y）。 */
export const EMPTY_LEAVE_FILTER: LeaveFilter = {
  studentNo: '', name: '', college: '', major: '', className: '',
  days: '', travelType: '', phone: '', status: '', fifteenDays: 'Y',
}

/** 筛选项 → 表单参数。服务端要求 `gxqtQingJia.` 前缀，空值会被忽略。 */
export function leaveFilterParams(filter: LeaveFilter): URLSearchParams {
  const params = new URLSearchParams()
  const mapping: [keyof LeaveFilter, string][] = [
    ['studentNo', 'gxqt_qingjia_xh'],
    ['name', 'gxqt_qingjia_xm'],
    ['college', 'gxqt_qingjia_xy'],
    ['major', 'gxqt_qingjia_zy'],
    ['className', 'deptid'],
    ['days', 'gxqt_qingjia_days'],
    ['travelType', 'gxqt_qingjia_chuxingtype'],
    ['phone', 'gxqt_qingjia_lxdh'],
    ['status', 'status'],
    ['fifteenDays', 'fifteenDays'],
  ]
  for (const [key, field] of mapping) {
    const value = filter[key]
    // 空值不发：服务端对空串是忽略的，但少发能少一次解析
    if (value !== '') params.set(`gxqtQingJia.${field}`, value)
  }
  return params
}

function pickText(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/**
 * 拼出「请假去向」的完整文本。
 *
 * 学校把去向拆成四个字段存：
 *   `gxqt_qingjia_sheng` / `gxqt_qingjia_shi` / `gxqt_qingjia_quxian` / `gxqt_qingjia_qjqx`
 * 详情页就是把它们用空格连起来显示的（实测：
 * 「新疆维吾尔自治区 乌鲁木齐市 沙依巴克区 红庙子路天海小区一号楼四单元403号」）。
 *
 * 之前只取 `qjqx` 当去向，于是省市县全丢了 —— 列表里只剩门牌号，
 * 一眼看不出人在哪个省市。这里按详情页的顺序拼回去。
 *
 * 空段要跳过：市内请假的省市县三个字段都是空串，只剩详细地址。
 * 不去重：有的学生把「新疆维吾尔自治区乌鲁木齐市…」整个写进详细地址，
 * 拼出来会和详情页一样有重复，但**与学校页面保持一致**比自作聪明去重更可预期。
 */
export function composeDestination(
  province: string,
  city: string,
  county: string,
  address: string,
): string {
  return [province, city, county, address]
    .map(part => part.trim())
    .filter(part => part !== '')
    .join(' ')
}

/** 把接口返回的一行转成界面用的结构。 */
export function toLeaveRow(raw: unknown): LeaveRow | undefined {
  if (raw === null || typeof raw !== 'object') return undefined
  const record = raw as Record<string, unknown>
  const id = pickText(record.gxqt_qingjia_id)
  if (id === '') return undefined
  const uploads = record.frameGxqtUploads
  const province = pickText(record.gxqt_qingjia_sheng)
  const city = pickText(record.gxqt_qingjia_shi)
  const county = pickText(record.gxqt_qingjia_quxian)
  const address = pickText(record.gxqt_qingjia_qjqx)
  return {
    id,
    studentNo: pickText(record.gxqt_qingjia_xh),
    name: pickText(record.gxqt_qingjia_xm),
    college: pickText(record.gxqt_qingjia_xy),
    major: pickText(record.gxqt_qingjia_zy),
    className: pickText(record.deptid),
    type: pickText(record.gxqt_qingjia_leixing),
    reason: pickText(record.gxqt_qingjia_yuanyin),
    province,
    city,
    county,
    address,
    destination: composeDestination(province, city, county, address),
    startTime: pickText(record.gxqt_qingjia_starttime),
    endTime: pickText(record.gxqt_qingjia_endtime),
    days: pickText(record.gxqt_qingjia_days),
    travelType: pickText(record.gxqt_qingjia_chuxingtype),
    phone: pickText(record.gxqt_qingjia_lxdh),
    familyName: pickText(record.gxqt_qingjia_jtcy_xm),
    familyRelation: pickText(record.gxqt_qingjia_jtcy_cw),
    familyPhone: pickText(record.gxqt_qingjia_jtcy_lxdh),
    createdAt: pickText(record.addtime),
    status: pickText(record.status),
    statusStyle: pickText(record.samplewfstyle),
    statusKey: '',
    hasUploads: Array.isArray(uploads) && uploads.length > 0,
    // 附件要另外读详情页才能拿到，先给空数组，由 fetchAttachmentsForRows 填
    attachments: [],
    // 行内操作：服务端按「当前账号 + 记录状态」渲染好的按钮，直接解析
    rowAction: parseRowAction(record.samplewfcode),
    // 「是否出校」不在列表接口里，由 fetchOutOfCampus 另外补
    outOfCampus: '',
  }
}

/**
 * 并发上限。
 *
 * 学校接口对并发敏感，实测并发 3 时 20 条详情约 0.8s，并发 5 约 0.5s，
 * 但再往上容易触发限流。取 3 是稳妥的折中：翻页等待可以接受，
 * 又不会给对方造成瞬时压力。
 */
const ATTACHMENT_CONCURRENCY = 3

/**
 * 批量取附件：为每个 id 读详情页并解析附件。
 *
 * 为什么必须这样：列表接口的 `frameGxqtUploads` 恒为 null（实测 525 条全 null），
 * 附件只存在于详情页 HTML 里。要让列表显示附件数量，只能逐条读。
 *
 * 单条失败不影响其它条目 —— 结果里没有那个 id 即可，界面当作「未知」。
 */
export async function fetchAttachmentsByIds(
  ids: readonly string[],
): Promise<Map<string, LeaveAttachment[]>> {
  const result = new Map<string, LeaveAttachment[]>()
  if (ids.length === 0) return result
  const cookie = await sessionCookie()

  let cursor = 0
  const worker = async (): Promise<void> => {
    while (cursor < ids.length) {
      const id = ids[cursor]!
      cursor += 1
      try {
        const url = `${BASE}/rcsw/viewGxqtQingJia.do?gxqt_qingjia_id=${encodeURIComponent(id)}`
        const response = await fetch(url, {
          headers: {
            Accept: 'text/html,application/xhtml+xml',
            Referer: `${BASE}/rcsw/listGxqtQingJia.do`,
            Cookie: cookie,
          },
        })
        if (!response.ok) continue
        const html = await response.text()
        // 会话过期交给外层处理：这里静默跳过，避免整页报错
        if (looksExpiredHtml(html)) continue
        result.set(id, parseAttachments(html))
      } catch {
        // 单条取不到就当未知，不影响其它条目
      }
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(ATTACHMENT_CONCURRENCY, ids.length) }, () => worker()),
  )
  return result
}

/** 内部用：给列表行补附件（列表接口本身不带附件）。 */
async function fetchAttachmentsForRows(
  rows: readonly LeaveRow[],
  _cookie: string,
): Promise<Map<string, LeaveAttachment[]>> {
  return fetchAttachmentsByIds(rows.map(row => row.id))
}

/**
 * 审核状态字典的**兜底值**。
 *
 * 正常情况下用 `fetchStatusOptions()` 从上游实时取（见该函数说明），
 * 这份常量只在接口临时不可用时顶上，避免下拉框整个空掉。
 *
 * 实测这 10 项与上游一致，但**不要把它当成唯一事实来源** ——
 * 学校以后加状态（比如「已延期」）时，实时取的那条路会自动跟上。
 */
export const LEAVE_STATUS_OPTIONS: readonly LeaveOption[] = Object.freeze([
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
])

/** 出行类型：学校前端 selectopt 给的是 1/2/3，数据里存的是 市内/省内/省外。 */
export const LEAVE_TRAVEL_OPTIONS: readonly LeaveOption[] = Object.freeze([
  { value: '1', label: '市内' },
  { value: '2', label: '省内（出市）' },
  { value: '3', label: '省外（出省）' },
])

/**
 * 「全部状态」的筛选值 = 把字典里所有 key 用逗号连起来。
 *
 * 为什么不能「不传 status」：实测上游**不传 status 等价于只查 status=5**
 * （终审通过）——不传时返回 37 条全是终审通过，传 `status=5` 也是 37 条，
 * 而显式列出全部 10 个 key 能拿到 524 条。所以「全部」必须显式列全，
 * 否则界面上写「全部」、实际只有终审通过一类。
 */
export function allStatusValue(options: readonly LeaveOption[] = LEAVE_STATUS_OPTIONS): string {
  return options.map(option => option.value).join(',')
}

/** 状态字典缓存：10 分钟。状态是低频变动数据，不值得每次列表都取一遍。 */
const STATUS_CACHE_TTL_MS = 10 * 60 * 1000
let statusCache: { options: LeaveOption[]; at: number } | undefined

/**
 * 实时取审核状态字典。
 *
 * 走上游 `getGxqtSampleWfStatus.do?menuobject=GxqtQingJia`（**必须 POST**，
 * 用 GET 会 405）。这样学校以后新增状态，筛选下拉和「全部」都会自动跟上，
 * 不需要改代码。
 *
 * 取不到时回落到 `LEAVE_STATUS_OPTIONS`：宁可选项旧一点，也不能让
 * 「全部」变成空串 —— 空串会被上游当成「只查终审通过」，正是要修的那个 bug。
 */
export async function fetchStatusOptions(): Promise<LeaveOption[]> {
  const now = Date.now()
  if (statusCache !== undefined && now - statusCache.at < STATUS_CACHE_TTL_MS) {
    return statusCache.options
  }
  try {
    const cookie = await sessionCookie()
    const response = await fetch(`${BASE}/gxqtsmplwf/getGxqtSampleWfStatus.do?menuobject=GxqtQingJia`, {
      method: 'POST',
      headers: {
        ...BASE_HEADERS,
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        Cookie: cookie,
      },
      body: '',
    })
    if (!response.ok) throw new Error(`状态字典接口返回 ${response.status}。`)
    const text = await response.text()
    const payload = JSON.parse(text) as { code?: unknown; data?: unknown }
    if (String(payload.code) !== '0') throw new Error('状态字典返回非成功状态。')
    const list = Array.isArray(payload.data) ? payload.data : []
    const options: LeaveOption[] = []
    for (const item of list) {
      if (item === null || typeof item !== 'object') continue
      const entry = item as Record<string, unknown>
      const value = pickText(entry.key)
      const label = pickText(entry.value)
      if (value === '' || label === '') continue
      options.push({ value, label })
    }
    if (options.length === 0) throw new Error('状态字典为空。')
    statusCache = { options, at: now }
    return options
  } catch {
    // 保留兜底值；不把缓存写成 fallback，下次还会重试真实接口
    return [...LEAVE_STATUS_OPTIONS]
  }
}

/** 测试用：清掉状态字典缓存。 */
export function clearStatusCache(): void {
  statusCache = undefined
}

/** 拉一页请假列表。 */
export async function fetchLeaveList(input: {
  pageNum: number
  pageSize: number
  filter?: LeaveFilter
  /**
   * 是否在返回列表前就把附件信息填好。
   *
   * 默认 **false**：附件要逐条读详情页，一页 20 条会让首屏多等 0.6~0.8s。
   * 界面现在改成「先出列表、附件标记随后补」，所以默认不等。
   * 只有确实需要一次拿全（例如测试或导出）时才传 true。
   */
  withAttachments?: boolean
}): Promise<LeaveListResult> {
  const cookie = await sessionCookie()
  const params = new URLSearchParams()
  params.set('pageNum', String(Math.max(1, Math.trunc(input.pageNum))))
  params.set('pageSize', String(Math.max(1, Math.trunc(input.pageSize))))
  if (input.filter !== undefined) {
    for (const [key, value] of leaveFilterParams(input.filter)) params.set(key, value)
  }
  const response = await fetch(`${BASE}/rcsw/listjsonGxqtQingJia.do`, {
    method: 'POST',
    headers: {
      ...BASE_HEADERS,
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      Cookie: cookie,
    },
    body: params.toString(),
  })
  if (!response.ok) throw new Error(`请假列表接口返回 ${response.status}。`)
  const text = await response.text()
  let payload: unknown
  try {
    payload = JSON.parse(text)
  } catch {
    // 会话过期时详情会吐登录页；列表这里保险起见也判一次
    if (looksExpiredHtml(text)) throw new YibanSessionExpiredError()
    throw new Error('请假列表返回格式异常。')
  }
  if (looksExpiredJson(payload)) throw new YibanSessionExpiredError()
  const record = payload as { code?: unknown; msg?: unknown; data?: unknown }
  if (String(record.code) === '9999') throw new YibanEmptyResultError()
  if (String(record.code) !== '0') {
    throw new Error(typeof record.msg === 'string' && record.msg !== '' ? record.msg : '请假列表查询失败。')
  }
  const data = (record.data ?? {}) as Record<string, unknown>
  const list = Array.isArray(data.datalist) ? data.datalist : []
  /*
   * 列表接口只回状态文案，不回 key，所以这里用**实时字典**反查 key。
   * 用实时字典而不是固化表，是为了学校新增状态时徽章配色/筛选仍能对上。
   */
  const statusOptions = await fetchStatusOptions()
  const keyByLabel = new Map(statusOptions.map(item => [item.label, item.value]))
  const rows = list
    .map(toLeaveRow)
    .filter((row): row is LeaveRow => row !== undefined)
    .map(row => ({ ...row, statusKey: keyByLabel.get(row.status) ?? '' }))
  /*
   * 附件信息默认**不在这里取**。
   *
   * 列表接口的 frameGxqtUploads 恒为 null，附件只能逐条读详情页 ——
   * 一页 20 条会让首屏多等 0.6~0.8s。所以界面改成「先出列表，
   * 附件标记随后由 mode=attachments 补上」，翻页恢复秒开。
   */
  if (input.withAttachments === true) {
    const attachmentsByRow = await fetchAttachmentsForRows(rows, cookie)
    for (const row of rows) row.attachments = attachmentsByRow.get(row.id) ?? []
  }
  return {
    rows,
    total: Number(data.totalCount) || 0,
    pageNum: Number(data.pageNum) || input.pageNum,
    pageSize: Number(data.pageSize) || input.pageSize,
    totalPage: Number(data.totalPage) || 0,
  }
}

// ---------------------------------------------------------------------------
// 学院 / 专业 / 班级 级联
// ---------------------------------------------------------------------------

export type DeptOption = { value: string; label: string }

/**
 * 取院系字典。
 *
 * 不传 parent 得到学院列表；传 `fuid=<上级 key>` 得到其下的专业，
 * 再往下得到班级。学校前端就是这么级联的。
 */
export async function fetchDeptOptions(parent?: string): Promise<DeptOption[]> {
  const cookie = await sessionCookie()
  const body = parent === undefined || parent === ''
    ? new URLSearchParams()
    : new URLSearchParams({ fuid: parent })
  const response = await fetch(`${BASE}/framegxqt/getGxqtDeptAllForStu.do`, {
    method: 'POST',
    headers: {
      ...BASE_HEADERS,
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      Cookie: cookie,
    },
    body: body.toString(),
  })
  if (!response.ok) throw new Error(`院系字典接口返回 ${response.status}。`)
  const text = await response.text()
  let payload: unknown
  try {
    payload = JSON.parse(text)
  } catch {
    if (looksExpiredHtml(text)) throw new YibanSessionExpiredError()
    throw new Error('院系字典返回格式异常。')
  }
  if (looksExpiredJson(payload)) throw new YibanSessionExpiredError()
  const record = payload as { code?: unknown; data?: unknown }
  if (String(record.code) !== '0') return []
  const list = Array.isArray(record.data) ? record.data : []
  const options: DeptOption[] = []
  for (const item of list) {
    if (item === null || typeof item !== 'object') continue
    const entry = item as Record<string, unknown>
    const value = pickText(entry.key)
    const label = pickText(entry.value)
    if (value === '' || label === '') continue
    options.push({ value, label })
  }
  return options
}

// ---------------------------------------------------------------------------
// 详情
// ---------------------------------------------------------------------------

export type LeaveHistoryEntry = {
  /** 环节名称，如「班主任,辅导员」。 */
  step: string
  /** 办理人。 */
  handler: string
  /** 审核内容（备注）。 */
  memo: string
  /** 该环节的状态，如「通过」「首次提交」。 */
  status: string
  /** 操作时间。 */
  time: string
}

export type LeaveDetail = {
  id: string
  /** 详情页的「标签: 值」字段，按页面顺序保留。 */
  fields: { label: string; value: string }[]
  /** 审核历史。 */
  history: LeaveHistoryEntry[]
  /** 学生上传的附件（图片截图、PDF 等）。 */
  attachments: LeaveAttachment[]
}

/**
 * 解码 HTML 实体。
 *
 * 详情页把附件 JSON 塞在 `gxqt-value` 属性里，里面的引号被编码成
 * `&#034;`（十进制实体），不能只处理 `&quot;`。实测学校用的是
 * `&#034;`，所以这里以数字实体为主，同时兼容命名实体。
 */
export function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number(dec)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

/**
 * 从详情页 HTML 里解析附件列表。
 *
 * 结构：`<div id="gxqtupload" gxqt-value="[{&quot;id&quot;:...}]"></div>`
 * 没有附件时该属性是 `[]`。
 *
 * 注意：列表接口的 `frameGxqtUploads` 恒为 null（实测 525 条全是 null），
 * 附件只存在于详情页，所以只能在详情里取。
 */
export function parseAttachments(html: string): LeaveAttachment[] {
  const match = /id="gxqtupload"[^>]*gxqt-value="([^"]*)"/.exec(html)
  if (match === null) return []
  const decoded = decodeHtmlEntities(match[1]!)
  if (decoded.trim() === '' || decoded.trim() === '[]') return []

  let list: unknown
  try {
    list = JSON.parse(decoded)
  } catch {
    // 格式异常就当没有附件，不让整个详情页失败
    return []
  }
  if (!Array.isArray(list)) return []

  const attachments: LeaveAttachment[] = []
  for (const item of list) {
    if (item === null || typeof item !== 'object') continue
    const entry = item as Record<string, unknown>
    const url = pickText(entry.filehttpurl)
    if (url === '') continue
    const mime = pickText(entry.filetype)
    attachments.push({
      id: pickText(entry.id),
      name: pickText(entry.filename) || '未命名文件',
      mime,
      ext: pickText(entry.fileext),
      url,
      // 图片靠 MIME 判断；拿不到 MIME 时退回看扩展名
      isImage: mime.startsWith('image/') || /\.(jpe?g|png|gif|bmp|webp)$/i.test(pickText(entry.fileext)),
      uploadedAt: pickText(entry.addtime),
    })
  }
  return attachments
}

/**
 * 解析详情页 HTML。
 *
 * 页面结构非常规整：每个字段是
 *   <label class="layui-form-label">标签:</label>
 *   <div class="layui-form-mid">值</div>
 * 「审核历史」那一项的值是整张表格，单独解析成 history。
 */
export function parseLeaveDetail(html: string, id: string): LeaveDetail {
  const fields: { label: string; value: string }[] = []
  const history: LeaveHistoryEntry[] = []

  // 逐个 form-item 切开，避免跨字段误配
  const items = html.split('<div class="layui-form-item"')
  for (const item of items) {
    const labelMatch = /<label class="layui-form-label"[^>]*>([\s\S]*?)<\/label>/.exec(item)
    if (labelMatch === null) continue
    const label = textOf(labelMatch[1]!).replace(/[:：]$/, '').trim()
    if (label === '') continue

    if (label === '审核历史') {
      for (const row of item.matchAll(/<tr>([\s\S]*?)<\/tr>/g)) {
        const cells = [...row[1]!.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(match => textOf(match[1]!))
        // 表头行是 <th>，不会命中；正文行固定 5 列
        if (cells.length < 5) continue
        history.push({
          step: cells[0]!,
          handler: cells[1]!,
          memo: cells[2]!,
          status: cells[3]!,
          time: cells[4]!,
        })
      }
      continue
    }

    const valueMatch = /<div class="layui-form-mid"[^>]*>([\s\S]*?)<\/div>/.exec(item)
    if (valueMatch === null) continue
    fields.push({ label, value: textOf(valueMatch[1]!) })
  }

  return { id, fields, history, attachments: parseAttachments(html) }
}

/**
 * 取一条请假详情。
 *
 * 用**不带 approveFlag** 的地址，拿到的是纯只读页：
 * 页脚只有「关闭」，没有「审核通过 / 退回」按钮。
 * 审核弹窗另走 {@link fetchLeaveDetailForReview}，两者刻意分开。
 */
export async function fetchLeaveDetail(id: string): Promise<LeaveDetail> {
  const cookie = await sessionCookie()
  const url = `${BASE}/rcsw/viewGxqtQingJia.do?gxqt_qingjia_id=${encodeURIComponent(id)}`
  const response = await fetch(url, {
    headers: {
      Accept: 'text/html,application/xhtml+xml',
      Referer: `${BASE}/rcsw/listGxqtQingJia.do`,
      Cookie: cookie,
    },
  })
  if (!response.ok) throw new Error(`请假详情接口返回 ${response.status}。`)
  const html = await response.text()
  if (looksExpiredHtml(html)) throw new YibanSessionExpiredError()
  return parseLeaveDetail(html, id)
}

// ---------------------------------------------------------------------------
// 审核提交（本模块唯一的写操作）
// ---------------------------------------------------------------------------

/** 审核结论：Y = 审核通过（含「教师撤销」），N = 退回。 */
export type LeaveApprovalVerdict = 'Y' | 'N'

export type LeaveApprovalResult = {
  ok: boolean
  /** 服务端原样返回的提示文案，界面直接显示。 */
  message: string
}

/**
 * 可以**批量审核**的状态（严格白名单，用户确认）。
 *
 * ## 为什么只有这 5 个
 *
 * 请假审批有 10 个状态，其中只有这 5 个是「还没审完、等我们处理」的：
 *
 *     首次提交                              ← 学生刚提交
 *     重新提交                              ← 被打回后重交
 *     班主任/辅导员通过，系部分管领导待审核    ← 等系部
 *     系部分管领导已审核，学生处待审核        ← 等学生处
 *     学生处已审核，校领导待审核              ← 等校领导
 *
 * 其余 5 个是终态或撤销类，不该再出手：
 *     终审通过 / 已销假 / 已拒绝 / 学生撤销 / 老师通过后撤销
 *
 * ## 为什么按**文字**匹配而不是编码
 *
 * 易班列表接口的 `status` 字段只返回中文文案，没有数字编码
 *（数字在筛选字典里，但列表数据不带）。所以只能按文字。
 *
 * ## 用户选择了"严格模式"
 *
 * 匹配不上就是不能勾，**不做「含待审核就放行」的兜底**。
 * 学校改了文案时会全部勾不了 —— 会立刻发现，改一行字即可，
 * 但绝不会误审。
 */
export const BATCH_APPROVABLE_STATUSES: readonly string[] = Object.freeze([
  '首次提交',
  '重新提交',
  '班主任/辅导员通过，系部分管领导待审核',
  '系部分管领导已审核，学生处待审核',
  '学生处已审核，校领导待审核',
])

/**
 * 判断一条请假记录能不能批量审核。
 *
 * 严格按白名单，匹配不上返回 false。状态列显示的是原文，
 * 所以这里只做 `trim()` 处理（防止上游带了首尾空格）。
 */
export function canBatchApprove(status: string): boolean {
  const text = status.trim()
  if (text === '') return false
  return BATCH_APPROVABLE_STATUSES.includes(text)
}

/**
 * 提交审核结论（**单条或批量**）。
 *
 * 这是本插件唯一的写操作。不碰删除 / 修改 / 附件上传。
 *
 * ## 批量是怎么实现的
 *
 * 易班的 `saveapproveGxqtQingJia.do` **本身就支持多条** —— `dataids`
 * 用英文逗号连接即可。实测（用户抓的 HAR）：
 *
 *     POST /rcsw/saveapproveGxqtQingJia.do?approvestatus=Y
 *     body: dataids=<id1>%2C<id2>&approvememo=
 *     → {"code":0,"msg":"成功操作:2条。","data":null}
 *
 * 所以不需要另调 `batchApproveGxqtQingJia.do`（那个是打开弹窗页的 GET），
 * 单条和批量走同一个接口。
 *
 * 参数与服务端页面完全一致：
 *   - `dataids`    记录 id（服务端表单里是隐藏域，单条就是一个 id）
 *   - `approvememo` 审核备注
 *
 * 备注规则（需求明确，且服务端也是这么做的）：
 *   - 审核通过（Y）→ 备注**可以**为空
 *   - 退回（N）    → 备注**必须**有内容
 * 前端会先拦一道，这里再兜一次 —— 少发一次注定失败的请求，
 * 也避免把「退回」误记成「无理由退回」。
 *
 * 「教师撤销」也走这里、也传 Y：依据是撤销后审核历史里多出的那条记录，
 * 状态列写的是「通过」而不是「退回」。这是实测推断，未做写操作验证。
 */
export async function submitLeaveApproval(input: {
  /** 一条或多条记录的 id。批量时用逗号连接传给上游。 */
  ids: readonly string[]
  verdict: LeaveApprovalVerdict
  memo: string
}): Promise<LeaveApprovalResult> {
  const ids = input.ids.map(item => item.trim()).filter(item => item !== '')
  if (ids.length === 0) throw new Error('缺少请假记录标识。')
  const memo = input.memo.trim()
  if (input.verdict === 'N' && memo === '') {
    throw new Error('退回必须填写审核备注。')
  }
  const cookie = await sessionCookie()
  const params = new URLSearchParams()
  // 多条用英文逗号连接 —— 这是上游认的格式（实测）
  params.set('dataids', ids.join(','))
  params.set('approvememo', memo)
  const response = await fetch(`${BASE}/rcsw/saveapproveGxqtQingJia.do?approvestatus=${input.verdict}`, {
    method: 'POST',
    headers: {
      ...BASE_HEADERS,
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      Cookie: cookie,
    },
    body: params.toString(),
  })
  if (!response.ok) throw new Error(`审核提交接口返回 ${response.status}。`)
  const text = await response.text()
  let payload: unknown
  try {
    payload = JSON.parse(text)
  } catch {
    // 会话过期时服务端会吐登录页 HTML
    if (looksExpiredHtml(text)) throw new YibanSessionExpiredError()
    throw new Error('审核提交返回格式异常。')
  }
  if (looksExpiredJson(payload)) throw new YibanSessionExpiredError()
  const record = payload as { code?: unknown; msg?: unknown }
  const message = typeof record.msg === 'string' ? record.msg : ''
  /*
   * 服务端用 code=0 表示成功（与列表接口一致）。
   * 其它 code 一律当失败：宁可让用户重试，也不能把失败显示成成功 ——
   * 审核是有后果的操作，误报成功比报错更糟。
   */
  if (String(record.code) !== '0') {
    throw new Error(message !== '' ? message : '审核提交失败。')
  }
  return { ok: true, message: message === '' ? '操作成功！' : message }
}

// ---------------------------------------------------------------------------
// 「是否出校」：从 GBI 报表补一列
// ---------------------------------------------------------------------------

/**
 * 报表行的匹配键。
 *
 * 主列表和报表是两套应用、两套接口，没有共同主键（报表里根本没有记录 id）。
 * 实测可用的组合是「学号 + 开始时间 + 结束时间」：529 条全部命中，零遗漏。
 * 用 `|` 分隔并保留原样格式（时间不做归一化，两边格式本来就一致）。
 */
export function outOfCampusKey(studentNo: string, startTime: string, endTime: string): string {
  return `${studentNo.trim()}|${startTime.trim()}|${endTime.trim()}`
}

/** 把报表 HTML 里的表格解析成「表头数组 + 二维数据」。 */
export function parseReportTable(html: string): { headers: string[]; rows: string[][] } {
  const headers: string[] = []
  for (const match of html.matchAll(/<td id="0_(\d+)"[^>]*>([\s\S]*?)<\/td>/g)) {
    headers[Number(match[1])] = match[2]!.replace(/<[^>]+>/g, '').trim()
  }
  const cells = new Map<number, string[]>()
  for (const match of html.matchAll(/<td id="(\d+)_(\d+)"([^>]*)>([\s\S]*?)<\/td>/g)) {
    const row = Number(match[1])
    const col = Number(match[2])
    // 第 0 行是表头，已经在上面取过
    if (row === 0) continue
    if (!cells.has(row)) cells.set(row, [])
    cells.get(row)![col] = match[4]!.replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').trim()
  }
  const rows = [...cells.keys()].sort((a, b) => a - b).map(row => cells.get(row)!)
  return { headers, rows }
}

/**
 * 报表分页大小。
 *
 * 实测 `_pageSize=100` 能正常返回 100 行，529 条总共 6 次请求、约 1 秒。
 * 不取更大值是因为报表页本身默认 20，一次要太多容易被当成异常请求。
 */
const REPORT_PAGE_SIZE = 100
/** 报表最多拉多少页，防止服务端分页异常时死循环。 */
const REPORT_MAX_PAGES = 20

/**
 * 拉全量「请假列表」报表，返回 `匹配键 → 是否出校` 的映射。
 *
 * 为什么要走报表：列表接口 `listjsonGxqtQingJia.do` 的 38 个字段里
 * 完全没有「是否出校」，而学校的「请假列表」报表有这一列。
 * 报表是独立应用（GBI），要三步：
 *   1. GET  gbireportinfo.do?publicid=…      → 拿到一个单次有效的 token 和报表页地址
 *   2. POST <报表页>.ghtml                   → 报表页（里面才是最终的 t 令牌）
 *   3. POST /gbi/report/list.htm             → 真正的表格数据（HTML）
 *
 * 注意 token 是**单次有效**的，所以每次都要重新走一遍前两步，
 * 不能缓存下来复用。
 *
 * 失败一律返回空 Map：这是锦上添花的字段，拿不到不该拖垮整个列表。
 */
export async function fetchOutOfCampus(): Promise<Map<string, string>> {
  const result = new Map<string, string>()
  let cookie: string
  try {
    cookie = await sessionCookie()
  } catch {
    return result
  }

  try {
    // 第 1 步：取报表入口（含 token 与 .ghtml 地址）
    const entryResponse = await fetch(`${BASE}/gbireportinfo.do?publicid=${LEAVE_REPORT_PUBLIC_ID}`, {
      headers: { Accept: 'text/html', Referer: `${BASE}/MainApplication.do`, Cookie: cookie },
    })
    if (!entryResponse.ok) return result
    const entryHtml = await entryResponse.text()
    const action = /action="([^"]+)"/.exec(entryHtml)?.[1]
    if (action === undefined || action === '') return result
    const entryParams = new URLSearchParams()
    for (const match of entryHtml.matchAll(/<INPUT[^>]*name="([^"]+)"[^>]*value="([^"]*)"[^>]*>/gi)) {
      entryParams.set(match[1]!, match[2]!)
    }

    // 第 2 步：打开报表页，从中取最终的 t 令牌与 reportId
    const reportResponse = await fetch(action, {
      method: 'POST',
      headers: {
        Accept: 'text/html',
        'Content-Type': 'application/x-www-form-urlencoded',
        Referer: `${BASE}/MainApplication.do`,
        Cookie: cookie,
      },
      body: entryParams.toString(),
    })
    if (!reportResponse.ok) return result
    const reportHtml = await reportResponse.text()
    const reportParams = new URLSearchParams()
    for (const match of reportHtml.matchAll(/<input[^>]*name="([^"]+)"[^>]*value="([^"]*)"[^>]*>/gi)) {
      reportParams.set(match[1]!, match[2]!)
    }
    if (!reportParams.has('t')) return result

    // 第 3 步：分页拉数据
    for (let page = 1; page <= REPORT_MAX_PAGES; page += 1) {
      const params = new URLSearchParams(reportParams)
      params.set('_curPage', String(page))
      params.set('_pageSize', String(REPORT_PAGE_SIZE))
      const pageResponse = await fetch(`${GBI_BASE}/gbi/report/list.htm`, {
        method: 'POST',
        headers: {
          Accept: 'text/html',
          'X-Requested-With': 'XMLHttpRequest',
          'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
          Referer: action,
          Cookie: cookie,
        },
        body: params.toString(),
      })
      if (!pageResponse.ok) break
      const pageHtml = await pageResponse.text()
      const { headers, rows } = parseReportTable(pageHtml)
      const colNo = headers.indexOf('学号')
      const colStart = headers.indexOf('开始时间')
      const colEnd = headers.indexOf('结束时间')
      const colOut = headers.indexOf('是否出校')
      // 表头缺列说明报表结构变了，直接放弃，别写错数据
      if (colNo < 0 || colStart < 0 || colEnd < 0 || colOut < 0) break
      for (const row of rows) {
        const key = outOfCampusKey(row[colNo] ?? '', row[colStart] ?? '', row[colEnd] ?? '')
        const value = row[colOut] ?? ''
        /*
         * 同一个键可能对应多条（实测确实有：同一个人同一时段两条申请）。
         * 保留第一个非空值即可 —— 这列是「这次请假出不出校」，
         * 同一人同时段的多条申请几乎总是同一结论。
         */
        if (!result.has(key) || (result.get(key) === '' && value !== '')) result.set(key, value)
      }
      const total = Number(/总记录数:(\d+)/.exec(pageHtml)?.[1] ?? '0')
      if (rows.length === 0 || result.size >= total) break
    }
  } catch {
    // 网络异常 / 解析异常都吞掉：这个字段是附加信息，不能拖垮列表
    return result
  }

  return result
}
