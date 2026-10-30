/**
 * 学生资料 —— 易班采集数据（Host 端）。
 *
 * 数据来源是学校的易班学工系统（`yiban.shzvce.cn`），老师查学生信息那一套：
 *
 *   列表（四级级联，都是 GET + JSONP 包裹）
 *     /xj/teacherfindstu/listTeacherFindStudentForYX.do            学院
 *     /xj/teacherfindstu/listTeacherFindStudentForZY.do?deptfid=   专业
 *     /xj/teacherfindstu/listTeacherFindStudentForBJ.do?deptfid=   班级
 *     /xj/teacherfindstu/listTeacherFindStudent.do?xy=&zy=&bj=     学生
 *
 *   详情（POST，`clienttype=srapp&id=<学生 id>`）
 *     findStudentByIdDetails.do     主档 + 上级 + 社区
 *     findStudentFamilyDetails.do   家庭情况 + 家庭成员
 *     findStudentBorrowBookList.do  借阅（要额外 jyType=zjxx）
 *     findStudentKaoshiList.do      考试（要额外 ksType=rcks）
 *     findStudentZizhiList.do       资助
 *     findStudentChengFaList.do     惩处
 *     findStudentXiaoFeiList.do     消费
 *
 * 鉴权：只要带登录后的 Cookie。`srappverify.do` 只是前端用来确认会话是否
 * 还活着（回一个 srvt），列表和详情接口本身都不接收这个参数，所以这里
 * 直接复用请假模块那份会话（同一个易班账号，同一个 Cookie）。
 *
 * 返回体一律是 `jQuery1234_5678({...})` 这种 JSONP 包裹，要剥壳再解析。
 */
import { readYibanSession, writeYibanSession } from './yiban-credentials.ts'

/** 学工系统基址（`/xj/` 这一套挂在根路径下，不在 gxqtxiaoyingyong 里）。 */
const BASE = 'https://yiban.shzvce.cn'

/**
 * 「学生信息管理」这个应用在门户上的 appid。
 *
 * 从主门户 `/gaut/Mainportalpage.do` 点进去时会跳到
 * `/gaut/loginssotoken?appid=<这个>&oxgapptype=pc`，完成一次 SSO 换票
 * 之后才有权访问 `/xj/` 那一套接口。**跳过换票直接调 `/xj/` 会被弹到
 * 统一身份认证登录页** —— 这就是「明明登录了却读不到学生数据」的原因。
 */
const STUDENT_APP_ID = 'edeb23f988c644f99c1eaf55ab2832f0'

/** 浏览器 UA：服务端会看这个，UA 不像浏览器时直接 403。 */
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36'

/** 列表页与详情页的 Referer，服务端会看。 */
const LIST_REFERER = `${BASE}/sraswap/teacher/findstudent.html`
const DETAIL_REFERER = `${BASE}/sraswap/teacher/findstudentdetail.html`

/**
 * 与学校前端一致的请求头。
 *
 * **不要加 `X-Requested-With: XMLHttpRequest`**：实测带上它学生接口
 * 一律返回 403（空 body），去掉就 200。HAR 里浏览器确实发了这个头，
 * 但浏览器同时带着一整套完整的 fetch 上下文，我们的 Node 端复现不了，
 * 服务端就把它当成非法 AJAX 请求拒掉了。既然不带能通，就不带。
 */
const LIST_HEADERS: Readonly<Record<string, string>> = {
  Accept: 'text/javascript, application/javascript, */*; q=0.01',
  'Accept-Language': 'zh-CN,zh;q=0.9',
  Referer: LIST_REFERER,
  'User-Agent': UA,
}

/** 把 Set-Cookie 合并进现有 Cookie 串（同名覆盖）。 */
function mergeSetCookie(cookie: string, headers: Headers): string {
  const list = typeof headers.getSetCookie === 'function'
    ? headers.getSetCookie()
    : [headers.get('set-cookie') ?? ''].filter(text => text !== '')
  const map = new Map<string, string>()
  for (const part of cookie.split(';')) {
    const index = part.indexOf('=')
    if (index <= 0) continue
    map.set(part.slice(0, index).trim(), part.slice(index + 1).trim())
  }
  for (const raw of list) {
    const first = raw.split(';')[0] ?? ''
    const index = first.indexOf('=')
    if (index <= 0) continue
    map.set(first.slice(0, index).trim(), first.slice(index + 1).trim())
  }
  return [...map].map(([key, value]) => `${key}=${value}`).join('; ')
}

/**
 * SSO 换票：用门户会话换出 `/xj/` 子系统的会话。
 *
 * 完整链路（实测）：
 *   GET /gaut/loginssotoken?appid=…  → 302 /sras/logingxqtsso?ssoinfo=…
 *   GET /sras/logingxqtsso?ssoinfo=… → 302 /xj           （发 gaut_sras_login）
 *   GET /xj                          → 302 /xj/
 *   GET /xj/                         → 302 /xj/MianApplication.do （发 xj）
 *
 * 走完之后 Cookie 里多了 `gaut_sras_login` 和 `xj` 两个关键项，
 * 此后 `/xj/teacherfindstu/*` 才会正常返回 JSONP。
 *
 * 手动跟着 302 走（`redirect: 'manual'`），因为每跳一次都会 Set-Cookie，
 * 交给 fetch 自动跳会把中间那些 cookie 丢掉。
 *
 * 已经有 `xj` 就直接跳过，不重复换票。
 */
async function ensureStudentXjSession(cookie: string): Promise<string> {
  if (/(^|;\s*)xj=/.test(cookie)) return cookie
  let current = cookie
  let url = `${BASE}/gaut/loginssotoken?appid=${STUDENT_APP_ID}&oxgapptype=pc`
  for (let hop = 0; hop < 8; hop += 1) {
    const response = await fetch(url, {
      redirect: 'manual',
      headers: { 'User-Agent': UA, Referer: `${BASE}/gaut/Mainportalpage.do`, Cookie: current },
    })
    current = mergeSetCookie(current, response.headers)
    // 一定要把 body 读掉，否则连接不会被回收
    await response.text().catch(() => '')
    const location = response.headers.get('location')
    if (location === null || location === '') break
    url = location.startsWith('http') ? location : new URL(location, BASE).toString()
  }
  return current
}

/** 缓存最近一次换票结果，避免每次请求都走一遍 4 次 302。 */
let xjSessionCache: { at: number; cookie: string } | undefined
/** 换票结果缓存 10 分钟；期间同一个 cookie 直接复用。 */
const XJ_SESSION_TTL_MS = 10 * 60 * 1000

/** 会话失效时抛这个，让界面提示「重新登录」而不是当成空列表。 */
export class YibanFindStudentSessionExpiredError extends Error {
  constructor(message = '易班会话已过期，请先到「请假审批」里登录易班。') {
    super(message)
    this.name = 'YibanFindStudentSessionExpiredError'
  }
}

/** 级联选项：学院 / 专业 / 班级。上游字段就叫 id + title。 */
export type StudentDeptOption = { value: string; label: string }

/** 列表里的一名学生。 */
export type StudentBrief = {
  /** 上游的学生 id，查详情要用它。 */
  id: string
  name: string
}

/**
 * 拿到「能访问 `/xj/`」的 Cookie。
 *
 * 分两步：
 *   1. 读请假系统那份会话（同一个易班账号）
 *   2. 如果里面还没有 `xj`，走一次 SSO 换票补上，并把结果**写回会话文件**
 *      —— 这样下次进来不用再换，也保证重启后仍然有效
 *
 * 换票结果在进程内再缓存 10 分钟，避免每次点下拉都跳 4 次 302。
 */
async function sessionCookie(): Promise<string> {
  const session = await readYibanSession()
  if (session === undefined) throw new YibanFindStudentSessionExpiredError()
  const base = session.cookie
  const now = Date.now()
  if (xjSessionCache !== undefined
    && xjSessionCache.cookie.startsWith(base.split(';')[0] ?? '')
    && now - xjSessionCache.at < XJ_SESSION_TTL_MS) {
    return xjSessionCache.cookie
  }
  const upgraded = await ensureStudentXjSession(base)
  xjSessionCache = { at: now, cookie: upgraded }
  // 换票拿到了新的 cookie，回写会话文件：下次启动直接可用
  if (upgraded !== base) {
    try {
      await writeYibanSession({
        cookie: upgraded,
        username: session.username,
        loggedInAt: session.loggedInAt,
      })
    } catch {
      // 落盘失败不影响本次使用，只是下次要重新换票
    }
  }
  return upgraded
}

/**
 * 剥掉 JSONP 外壳。
 *
 * 上游回的是 `jQuery21406683755577349887_1793349302445([...])`，
 * 有时也会直接回裸 JSON（服务端判断失误时），两种都要能解析。
 */
function unwrapJsonp(body: string): unknown {
  const text = body.trim()
  if (text === '') return undefined
  const match = /^[A-Za-z_$][\w$]*\d*_?\d*\s*\(([\s\S]*)\)\s*;?\s*$/.exec(text)
  const payload = match === null ? text : match[1]!
  return JSON.parse(payload) as unknown
}

/** 上游说「登录已超时」时回的是 301 + SSO 地址。 */
function looksExpired(payload: unknown): boolean {
  if (payload === null || typeof payload !== 'object') return false
  return String((payload as Record<string, unknown>).code) === '301'
}

/** 发一个 GET，返回剥壳后的 JSON。 */
async function getJsonp(path: string, params: Record<string, string>): Promise<unknown> {
  const cookie = await sessionCookie()
  const query = new URLSearchParams({
    clienttype: 'srapp',
    ...params,
    // 缓存穿透参数：学校前端也会带，照抄一份
    _: String(Date.now()),
  })
  const response = await fetch(`${BASE}/xj/${path}?${query.toString()}`, {
    headers: { ...LIST_HEADERS, Cookie: cookie },
  })
  if (!response.ok) throw new Error(`易班学生列表接口返回 ${response.status}。`)
  const body = await response.text()
  // 会话过期时某些接口会直接吐 SSO 登录页 HTML
  if (/统一身份认证|loginssopage/i.test(body)) throw new YibanFindStudentSessionExpiredError()
  const payload = unwrapJsonp(body)
  if (looksExpired(payload)) throw new YibanFindStudentSessionExpiredError()
  return payload
}

/** 发一个 POST（参数走 query，和学校前端一致），返回剥壳后的 JSON。 */
async function postJsonp(path: string, params: Record<string, string>, referer: string): Promise<unknown> {
  const cookie = await sessionCookie()
  const query = new URLSearchParams({ clienttype: 'srapp', ...params })
  const response = await fetch(`${BASE}/xj/${path}?${query.toString()}`, {
    method: 'POST',
    headers: {
      ...LIST_HEADERS,
      Referer: referer,
      'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
      Cookie: cookie,
    },
    body: '',
  })
  if (!response.ok) throw new Error(`易班学生详情接口返回 ${response.status}。`)
  const body = await response.text()
  if (/统一身份认证|loginssopage/i.test(body)) throw new YibanFindStudentSessionExpiredError()
  const payload = unwrapJsonp(body)
  if (looksExpired(payload)) throw new YibanFindStudentSessionExpiredError()
  return payload
}

/** 把上游的 `[{id,title}]` 转成 `{value,label}`。 */
function toOptions(payload: unknown): StudentDeptOption[] {
  if (!Array.isArray(payload)) return []
  const result: StudentDeptOption[] = []
  const seen = new Set<string>()
  for (const item of payload) {
    if (item === null || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    const value = typeof record.id === 'string' ? record.id : ''
    const label = typeof record.title === 'string' ? record.title.trim() : ''
    if (value === '' || label === '' || seen.has(value)) continue
    seen.add(value)
    result.push({ value, label })
  }
  return result
}

/** 取学院列表。老师能看到的范围由账号权限决定。 */
export async function fetchStudentColleges(): Promise<StudentDeptOption[]> {
  return toOptions(await getJsonp('teacherfindstu/listTeacherFindStudentForYX.do', {}))
}

/** 取某学院下的专业。 */
export async function fetchStudentMajors(collegeId: string): Promise<StudentDeptOption[]> {
  if (collegeId === '') return []
  return toOptions(await getJsonp('teacherfindstu/listTeacherFindStudentForZY.do', { deptfid: collegeId }))
}

/** 取某专业下的班级。 */
export async function fetchStudentClasses(majorId: string): Promise<StudentDeptOption[]> {
  if (majorId === '') return []
  return toOptions(await getJsonp('teacherfindstu/listTeacherFindStudentForBJ.do', { deptfid: majorId }))
}

/**
 * 取学生名单。
 *
 * **必须把上游前端那七个参数一次传全**（`xy/zy/bj/xnj/xm/xh/sfzh`）。
 * 实测：只传 `xy/zy/bj` 三项会返回 **200 + 0 字节**（看起来像「这个班没人」），
 * 把四个空参数也带上就正常返回 37 人。学校前端 `yz()` 就是这么发的，
 * 服务端大概是用参数存在与否来判断请求是否合法。
 *
 * 另外三类筛选也是这个接口，直接传对应参数即可（实测都只回 1 条）：
 *   学号 `xh`、姓名 `xm`（**双重 encodeURI**）、身份证 `sfzh`
 *
 * 需求：一次拉完整个班，前端不再分页（一个班几十人，上游一次全给）。
 */
export async function fetchStudentList(input: {
  college: string
  major: string
  className: string
  /** 学号（可选，精确）。 */
  studentNo?: string
  /** 姓名（可选，精确）。上游要求双重 URL 编码。 */
  name?: string
  /** 身份证号（可选，精确）。 */
  idCard?: string
}): Promise<StudentBrief[]> {
  /*
   * 姓名要 encodeURI 两次：学校前端写的是
   * `encodeURI(encodeURI($("#xm").val()))`，再做一次 URLSearchParams
   * 的编码就是三层。少一层就查不到。
   */
  const name = input.name === undefined || input.name === ''
    ? ''
    : encodeURI(encodeURI(input.name))
  const payload = await getJsonp('teacherfindstu/listTeacherFindStudent.do', {
    xy: input.college,
    zy: input.major,
    bj: input.className,
    // 这四个哪怕为空也必须带上，缺了上游就回空
    xnj: '',
    xm: name,
    xh: input.studentNo ?? '',
    sfzh: input.idCard ?? '',
  })
  if (!Array.isArray(payload)) return []
  const result: StudentBrief[] = []
  const seen = new Set<string>()
  for (const item of payload) {
    if (item === null || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    const id = typeof record.id === 'string' ? record.id : ''
    const name = typeof record.title === 'string' ? record.title.trim() : ''
    if (id === '' || name === '' || seen.has(id)) continue
    seen.add(id)
    result.push({ id, name })
  }
  return result
}

/** 详情里的一个字段组：标题 + 若干「标签 = 值」。 */
export type StudentFieldGroup = {
  title: string
  fields: { label: string; value: string }[]
}

/** 一名学生的完整资料。 */
export type StudentDetail = {
  id: string
  name: string
  /** 基本信息等按界面顺序分好组、已剔掉空值。 */
  groups: StudentFieldGroup[]
  /** 家庭成员。 */
  familyMembers: { label: string; value: string }[]
  /**
   * 学生照片的**完整 URL**；没有照片时是空串。
   *
   * 上游 `findStudentByIdDetails` 顶层有个 `xjimg`，值是相对路径
   *（学校页面写的是 `BASE_URL + "/" + data.xjimg`）。
   * 这里直接拼成绝对地址交给界面，省得前端再拼一次。
   *
   * 实测当前账号能看到的 2026 级学生这个字段全是空的 —— 学校还没采集照片。
   * 其它年级有些是有的，所以界面按「有就显示、没有就显示默认头像」处理。
   */
  photoUrl: string
}

/**
 * 学生主档的字段白名单，**顺序与标签以手机端详情页为准**。
 *
 * 上游 `dzxjStudentInfo` 有 57 个字段，一大半是空的或内部 id。
 * 这里挑出老师真会看的那些，并严格对齐学校手机端
 * `/sraswap/teacher/findstudentdetail.html` 的中文标签 ——
 * 之前漏了 `zzmm`（政治面貌）、`xymc`（学院名称）、`zymc`（专业名称）、
 * `yzbm`（邮政编码）、`jg`（籍贯）、`xq/ssl/ssdy/ssh`（宿舍），
 * 都是从那个页面的 HTML 里逐个核对补上的。
 *
 * 顺序即界面顺序：身份 → 学籍归属 → 联系方式 → 籍贯。
 */
const MAIN_FIELDS: readonly (readonly [string, string])[] = [
  ['dzxj_studentinfo_xm', '姓名'],
  ['dzxj_studentinfo_xh', '学号'],
  ['dzxj_studentinfo_xb', '性别'],
  ['dzxj_studentinfo_mz', '民族'],
  // ↑ 以上是身份信息；下面几项之前漏掉了
  ['dzxj_studentinfo_zzmm', '政治面貌'],
  ['dzxj_studentinfo_sfzh', '身份证号'],
  ['dzxj_studentinfo_xymc', '学院名称'],
  ['dzxj_studentinfo_zymc', '专业名称'],
  ['dzxj_studentinfo_bj', '班级'],
  ['dzxj_studentinfo_jg', '籍贯'],
  ['dzxj_studentinfo_jtdz', '家庭地址'],
  ['dzxj_studentinfo_yzbm', '邮政编码'],
  ['dzxj_studentinfo_brlxdh', '本人联系电话'],
  ['dzxj_studentinfo_wx', '微信'],
  // 学籍/身体信息：手机端不显示，但老师排查问题时有用，保留
  ['dzxj_studentinfo_rxnf', '入学年份'],
  ['dzxj_studentinfo_xlcc', '学历层次'],
  ['dzxj_studentinfo_bkybysj', '预计毕业'],
  ['dzxj_studentinfo_hkxz', '户口性质'],
  ['dzxj_studentinfo_sg', '身高(cm)'],
  ['dzxj_studentinfo_tz', '体重(kg)'],
  ['dzxj_studentinfo_xuexing', '血型'],
  ['dzxj_studentinfo_csri', '出生日期'],
  ['dzxj_studentinfo_cym', '曾用名'],
]

/**
 * 宿舍。
 *
 * 手机端把 `xq`（校区）、`ssl`（宿舍楼）、`ssdy`（单元）、`ssh`（宿舍号）
 * 四个字段拼在一起显示，标题就叫「宿舍」。这里照做：任意一个非空就拼成一行。
 */
const DORM_FIELDS: readonly (readonly [string, string])[] = [
  ['dzxj_studentinfo_xq', '校区'],
  ['dzxj_studentinfo_ssl', '宿舍楼'],
  ['dzxj_studentinfo_ssdy', '单元'],
  ['dzxj_studentinfo_ssh', '宿舍号'],
]

/**
 * 社区字段（`dzxjStudentInfoSsqx`）。
 *
 * 标签严格对齐手机端：
 *   `shequganbu` → **干部姓名**（不是「社区干部」）
 *   `ganbuphone` → **干部联系电话**（不是「干部电话」或「民警电话」）
 *
 * 之前把 `minjingphone` 标成「民警电话」而把 `ganbuphone` 标成「干部电话」，
 * 用户实际看到的错位就是这里。按学校口径改过来了。
 */
const EXTRA_FIELDS: readonly (readonly [string, string])[] = [
  ['dzxj_studentinfo_diyu', '地域'],
  ['dzxj_studentinfo_hkszd', '户口所在地'],
  ['dzxj_studentinfo_jgsheng', '籍贯(省)'],
  ['dzxj_studentinfo_jgshi', '籍贯(市)'],
  ['dzxj_studentinfo_jgquxian', '籍贯(县)'],
  ['dzxj_studentinfo_qq', 'QQ'],
  ['dzxj_studentinfo_huochezhan', '就近火车站'],
  ['dzxj_studentinfo_shequ', '所属社区'],
  ['dzxj_studentinfo_shequganbu', '干部姓名'],
  ['dzxj_studentinfo_ganbuphone', '干部联系电话'],
]

/** 家庭情况字段（`dzxjStudentInfoJt`）。 */
const FAMILY_FIELDS: readonly (readonly [string, string])[] = [
  ['dzxj_studentinfo_jt_jtlb', '家庭类别'],
  ['dzxj_studentinfo_jt_srly', '收入来源'],
  ['dzxj_studentinfo_jt_nsr', '家庭年收入'],
  ['dzxj_studentinfo_jt_rjnsr', '人均年收入'],
  ['dzxj_studentinfo_jt_sfpk', '是否贫困'],
  ['dzxj_studentinfo_jt_pkyy', '贫困原因'],
]

/** 家庭成员字段（`dzxjStudentInfoJtcy` 的每一项）。 */
const FAMILY_MEMBER_FIELDS: readonly (readonly [string, string])[] = [
  ['dzxj_studentinfo_jtcy_xm', '姓名'],
  ['dzxj_studentinfo_jtcy_cw', '关系'],
  ['dzxj_studentinfo_jtcy_nl', '年龄'],
  ['dzxj_studentinfo_jtcy_zw', '职务'],
  ['dzxj_studentinfo_jtcy_gzdwjdz', '工作单位'],
  ['dzxj_studentinfo_jtcy_lxdh', '联系电话'],
]

function str(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return ''
}

/** 按白名单把一组原始字段转成「标签 = 值」，空值直接丢掉。 */
function pickFields(
  raw: unknown,
  whitelist: readonly (readonly [string, string])[],
): { label: string; value: string }[] {
  if (raw === null || typeof raw !== 'object') return []
  const record = raw as Record<string, unknown>
  const fields: { label: string; value: string }[] = []
  for (const [key, label] of whitelist) {
    const value = str(record[key])
    // 上游大量字段是空串，空的不占位置
    if (value === '') continue
    fields.push({ label, value })
  }
  return fields
}

/**
 * 列表行需要的那几个字段。
 *
 * 需求：查询结果列表要直接显示照片、班级、学号、姓名、性别、民族、
 * 政治面貌、身份证号、专业、本人联系电话。
 *
 * 上游的名单接口只回 `id` + 姓名，其它字段全在详情接口里，
 * 而且**没有批量接口**（实测传多个 id 只回空对象），所以只能逐人拉。
 * 但列表不需要家庭情况，所以专门走「只拉主档」的轻量路径：
 * 省掉一次 `findStudentFamilyDetails` 请求，快将近一倍。
 */
export type StudentListRow = StudentBrief & {
  /** 照片完整 URL；空串表示没有。 */
  photoUrl: string
  className: string
  studentNo: string
  gender: string
  nation: string
  politicalStatus: string
  idCard: string
  major: string
  phone: string
  /**
   * 已经整理好的详情分组（基本信息 + 籍贯联系方式）。
   *
   * 列表补主档时顺手就生成好了，点「详情」可以直接用。
   */
  groups: StudentFieldGroup[]
  /**
   * 家庭情况分组与家庭成员。
   *
   * 列表阶段就**一并拉好**，这样点「详情」时**一个请求都不用发**，
   * 直接拿这条数据渲染。代价是列表补主档时每人多一次请求
   *（并发跑，不以串联方式串成两倍时间）。
   */
  family: StudentFieldGroup[]
  familyMembers: { label: string; value: string }[]
}

/**
 * 主档 JSON → 详情分组。
 *
 * 列表和详情共用这一份，保证两边字段、标签、顺序完全一致，
 * 也避免「列表里有的字段详情里没有」这种错位。
 */
/**
 * 家庭情况 JSON → 分组 + 成员行。
 *
 * 列表和详情共用同一份，保证「列表里补好的家庭情况和详情里的一模一样」。
 */
function familyToParts(payload: unknown): {
  family: StudentFieldGroup[]
  members: { label: string; value: string }[]
} {
  const raw = (payload !== null && typeof payload === 'object')
    ? payload as Record<string, unknown>
    : {}
  const family: StudentFieldGroup[] = []
  const familyFields = pickFields(raw.dzxjStudentInfoJt, FAMILY_FIELDS)
  if (familyFields.length > 0) family.push({ title: '家庭情况', fields: familyFields })

  const members: { label: string; value: string }[] = []
  const memberRaw = raw.dzxjStudentInfoJtcy
  if (Array.isArray(memberRaw)) {
    for (const item of memberRaw) {
      const fields = pickFields(item, FAMILY_MEMBER_FIELDS)
      if (fields.length === 0) continue
      // 每个成员压成一行：姓名（关系）· 年龄 · 工作单位 · 电话
      const get = (label: string): string => fields.find(f => f.label === label)?.value ?? ''
      const parts = [
        get('姓名') + (get('关系') === '' ? '' : `（${get('关系')}）`),
        get('年龄') === '' ? '' : `${get('年龄')} 岁`,
        get('工作单位'),
        get('联系电话'),
      ].filter(part => part !== '')
      if (parts.length > 0) members.push({ label: '成员', value: parts.join(' · ') })
    }
  }
  return { family, members }
}

function mainToGroups(main: Record<string, unknown>): StudentFieldGroup[] {
  const base = main.dzxjStudentInfo
  const extra = main.dzxjStudentInfoSsqx
  const groups: StudentFieldGroup[] = []
  const basic = pickFields(base, MAIN_FIELDS)
  /*
   * 宿舍：手机端把「校区 / 宿舍楼 / 单元 / 宿舍号」拼成一行显示，这里照做。
   * 四个都不为空才拼，避免出现「宿舍：--」这种噪音。
   */
  const dorm = pickFields(base, DORM_FIELDS)
  if (dorm.length > 0) {
    basic.push({ label: '宿舍', value: dorm.map(field => field.value).join(' ') })
  }
  if (basic.length > 0) groups.push({ title: '基本信息', fields: basic })
  const extraFields = pickFields(extra, EXTRA_FIELDS)
  if (extraFields.length > 0) groups.push({ title: '籍贯与联系方式', fields: extraFields })
  return groups
}

/** 从主档原始 JSON 里抽列表行需要的字段。 */
function toListRow(id: string, main: Record<string, unknown>): StudentListRow {
  const base = (main.dzxjStudentInfo !== null && typeof main.dzxjStudentInfo === 'object')
    ? main.dzxjStudentInfo as Record<string, unknown>
    : {}
  const photoPath = str(main.xjimg)
  const photoUrl = photoPath === ''
    ? ''
    : /^https?:\/\//i.test(photoPath) ? photoPath : `${BASE}/xj/${photoPath.replace(/^\/+/, '')}`
  return {
    id,
    name: str(base.dzxj_studentinfo_xm),
    photoUrl,
    className: str(base.dzxj_studentinfo_bj),
    studentNo: str(base.dzxj_studentinfo_xh),
    gender: str(base.dzxj_studentinfo_xb),
    nation: str(base.dzxj_studentinfo_mz),
    politicalStatus: str(base.dzxj_studentinfo_zzmm),
    idCard: str(base.dzxj_studentinfo_sfzh),
    major: str(base.dzxj_studentinfo_zymc),
    phone: str(base.dzxj_studentinfo_brlxdh),
    // 详情分组顺手生成，点「详情」就不用再请求主档了
    groups: mainToGroups(main),
    // 家庭情况要额外一次请求，由调用方补；这里先给空
    family: [],
    familyMembers: [],
  }
}

/**
 * 批量取列表行：逐人拉主档，**受限并发**。
 *
 * 实测单个主档约 550~1200ms，串行拉 46 人要 28 秒。并发 6 路约 24 秒 ——
 * 上游本身慢，并发收益有限，但也不会因为并发被限流（试过 6 路稳定）。
 *
 * 所以界面那边**先显示名单（姓名即时可见），字段随每人的详情陆续填上**，
 * 而不是让用户干等 20 多秒看着空表格。
 */
export async function fetchStudentListRows(
  students: readonly StudentBrief[],
  options: { concurrency?: number; onRow?: (row: StudentListRow) => void } = {},
): Promise<StudentListRow[]> {
  const rows: StudentListRow[] = []
  const concurrency = Math.max(1, Math.min(options.concurrency ?? 6, 10))
  let cursor = 0
  const worker = async (): Promise<void> => {
    while (cursor < students.length) {
      const index = cursor
      cursor += 1
      const student = students[index]!
      try {
        /*
         * 主档和家庭情况**一起发**（互不依赖）。
         *
         * 家庭情况本来只在详情里用，现在列表阶段就一并拉了 ——
         * 这样点「详情」时一个请求都不用发，直接拿这条数据渲染。
         * 两个请求并发，不会让列表补主档的时间变成两倍。
         */
        const [payload, familyPayload] = await Promise.all([
          postJsonp('teacherfindstu/findStudentByIdDetails.do', { id: student.id }, DETAIL_REFERER),
          postJsonp('teacherfindstu/findStudentFamilyDetails.do', { id: student.id }, DETAIL_REFERER)
            .catch(() => undefined),
        ])
        const main = (payload !== null && typeof payload === 'object')
          ? payload as Record<string, unknown>
          : {}
        const row = toListRow(student.id, main)
        // 上游主档里姓名可能为空，用名单里的兜底
        if (row.name === '') row.name = student.name
        const parts = familyToParts(familyPayload)
        row.family = parts.family
        row.familyMembers = parts.members
        rows.push(row)
        options.onRow?.(row)
      } catch {
        // 单人失败不影响整批：先放一条只有姓名+照片占位的记录
        const fallback: StudentListRow = {
          ...student, photoUrl: '', className: '', studentNo: '', gender: '',
          nation: '', politicalStatus: '', idCard: '', major: '', phone: '',
          groups: [], family: [], familyMembers: [],
        }
        rows.push(fallback)
        options.onRow?.(fallback)
      }
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker))
  return rows
}

/**
 * 取一名学生的完整资料。
 *
 * 主档和家庭情况是两个接口，一起发（互不依赖）；其余四个列表接口
 * （借阅/考试/资助/惩处/消费）在实测数据里经常是空数组，
 * 而且每个都要多一次往返，所以**不默认调用** —— 需要时再单独取。
 *
 * `knownGroups`：列表补主档时已经拿到的分组。传了就不再去请求主档，
 * 只补家庭情况那一个接口 —— 点「详情」因此不用二次拉一遍主档。
 */
export async function fetchStudentDetail(
  id: string,
  knownGroups?: readonly StudentFieldGroup[],
  /** 列表里已经算好的照片地址。复用分支必须带，否则照片会丢。 */
  knownPhotoUrl?: string,
): Promise<StudentDetail> {
  if (id === '') throw new Error('缺少学生 id。')
  const reuse = knownGroups !== undefined && knownGroups.length > 0
  const [mainPayload, familyPayload] = await Promise.all([
    // 已经有的主档就不再请求（等同省掉一次 550~1200ms 的往返）
    reuse ? Promise.resolve(undefined) : postJsonp('teacherfindstu/findStudentByIdDetails.do', { id }, DETAIL_REFERER),
    postJsonp('teacherfindstu/findStudentFamilyDetails.do', { id }, DETAIL_REFERER).catch(() => undefined),
  ])

  const main = (mainPayload !== null && typeof mainPayload === 'object')
    ? mainPayload as Record<string, unknown>
    : {}
  // 有已知分组就直接用，保证和列表里显示的完全一致
  const groups: StudentFieldGroup[] = reuse ? [...knownGroups] : mainToGroups(main)

  // 家庭情况 + 家庭成员：和列表共用同一份解析
  const { family: familyGroups, members } = familyToParts(familyPayload)
  groups.push(...familyGroups)

  /*
   * 姓名：主档在复用分支里可能没请求，所以从已生成的分组里取「姓名」，
   * 拿不到再看原始主档。
   */
  const baseRecord = (main.dzxjStudentInfo !== null && typeof main.dzxjStudentInfo === 'object')
    ? main.dzxjStudentInfo as Record<string, unknown>
    : {}
  const name = groups
    .flatMap(group => group.fields)
    .find(field => field.label === '姓名')?.value ?? str(baseRecord.dzxj_studentinfo_xm)
  /*
   * 照片：顶层 `xjimg` 是相对路径，但**基址是 `/xj`，不是站点根**。
   *
   * 学校页面写的是 `BASE_URL + "/" + data.xjimg`，而 `config.js` 里
   *   var BASE_URL = "https://yiban.shzvce.cn/xj";
   * 所以正确地址是 `https://yiban.shzvce.cn/xj/uploadsrinfodir/.../xxx.jpg`。
   *
   * **复用分支里 `main` 是空的**（没请求主档），所以照片要由调用方
   * 通过 `knownPhotoUrl` 传进来 —— 列表补主档时已经算好过了。
   * 之前漏了这一步，导致「点详情照片不显示」。
   */
  const photoPath = str(main.xjimg)
  const photoUrl = knownPhotoUrl !== undefined && knownPhotoUrl !== ''
    // 列表已经拼好的绝对地址，直接用
    ? knownPhotoUrl
    : photoPath === ''
      ? ''
      : /^https?:\/\//i.test(photoPath)
        ? photoPath
        // 照片挂在 /xj 下，和接口同一个上下文
        : `${BASE}/xj/${photoPath.replace(/^\/+/, '')}`
  return { id, name, groups, familyMembers: members, photoUrl }
}
