/**
 * 教务数据会话管理 —— Host 端。
 *
 * 一个进程内维护一份教务登录态，供浏览器端通过 REST 取数据。
 *
 * 凭据只来自用户在「设置 → 本校账号密码」里保存的那一份：
 * 代码里**不含任何预置账号或密码**，首次使用时由用户自己填写。
 * 密码始终留在 Host 进程内，绝不下发到浏览器。
 */
import { JwClient, JwSessionExpiredError, fetchTermOptions, fetchTimetableRaw, type JwCourseRaw, type TermOption } from './jw-client.ts'
import { fetchClassOptions, fetchClassRows, fetchClassTimetableRaw, fetchGrades, fetchMajors, type ClassFilterOptions, type ClassOption } from './jw-class-timetable.ts'
import { fetchRoomOptions, fetchRoomRows, fetchRoomTimetableRaw, type RoomFilterOptions } from './jw-room-timetable.ts'
import { fetchTeacherRoster, fetchTeacherTimetableRaw } from './jw-teacher-timetable.ts'
import { readJwCredentials } from './jw-credentials.ts'
import { fetchGradeCascade, fetchGradeMeta, fetchGradePage, fetchJwRoles, type GradeCascade, type GradeFilter, type GradeMeta, type GradePage, type GradeRow, type JwRole } from './jw-grades.ts'
import { clearJwSession, readJwSession, writeJwSession } from './jw-session-store.ts'

/** 插件配置：账号密码与是否启用。 */
export type JwConfig = {
  enabled: boolean
  username: string
  password: string
}

/** 未配置教务凭据时抛出，前端据此弹出账号密码输入框。 */
export class JwCredentialsMissingError extends Error {
  constructor() {
    super('尚未配置本校教务账号密码')
    this.name = 'JwCredentialsMissingError'
  }
}

export type { TermOption, ClassOption, ClassFilterOptions }

/** 场地课表返回体：列表模式与课表模式共用。 */
export type RoomTimetablePayload = {
  ok: true
  mode: 'list' | 'timetable'
  filterOptions: RoomFilterOptions
  /** 列表模式：可选场地。 */
  rooms: {
    cdId: string
    name: string
    code: string
    building: string
    category: string
    seats: string
    campus: string
    term: string
  }[]
  /** 课表模式：学期名。 */
  termLabel: string
  /** 课表模式：格子。 */
  cells: TimetableCell[]
  courseCount: number
  /** 课表模式：场地名。 */
  roomLabel: string
  /** 课表模式：周次标签（如「第3周」「第1-3周」），未筛周次时为空。 */
  weekLabel: string
}

export type { RoomFilterOptions }

/** 教师课表筛选选项。 */
export type TeacherFilterOptions = {
  years: TermOption[]
  terms: TermOption[]
  /** 教务标记的当前学年学期。 */
  current: { xnm: string; xqm: string }
}

/**
 * 教师课表返回体：名册模式与课表模式共用。
 *
 * 默认查当前登录账号本人；传 jgh 可查任意老师。
 */
export type TeacherTimetablePayload = {
  ok: true
  mode: 'list' | 'timetable'
  filterOptions: TeacherFilterOptions
  /** 可选老师；按 college 分组显示。列表模式才返回，课表模式为空。 */
  teachers: { jgh: string; jghId: string; name: string; college: string }[]
  /** 当前登录账号对应的老师；名册里查不到时为 undefined（如管理员账号）。 */
  self: { jgh: string; name: string } | undefined
  /** 课表模式：学期名。 */
  termLabel: string
  /** 课表模式：格子。 */
  cells: TimetableCell[]
  courseCount: number
  /** 课表模式：正在查看的老师姓名。 */
  teacherLabel: string
  /** 课表模式：实际选中的工号（切学期回退后可能与请求的 jgh 不同）。 */
  selectedJgh: string
  /** 课表模式：是否就是当前登录本人。 */
  isSelf: boolean
}

/** 班级课表返回体：列表模式与课表模式共用。 */
export type ClassTimetablePayload = {
  ok: true
  mode: 'list' | 'timetable'
  filterOptions: ClassFilterOptions
  /** 列表模式：可选班级。 */
  classes: {
    bhId: string
    name: string
    grade: string
    major: string
    college: string
    campus: string
    students: string
    term: string
  }[]
  /** 课表模式：学期名。 */
  termLabel: string
  /** 课表模式：格子。 */
  cells: TimetableCell[]
  courseCount: number
  /** 课表模式：班级名。 */
  classLabel: string
}

/** 浏览器端要的课表格子。 */
export type TimetableCell = {
  course: string
  room: string
  weeks: string
  classes: string
  weekday: number
  section: number
  teacher: string
}

export type TimetablePayload = {
  ok: true
  xnm: string
  xqm: string
  /** 学期显示名，由教务下拉框的学年与学期文字拼成，如「2026-2027 第1学期」。 */
  termLabel: string
  cells: TimetableCell[]
  courseCount: number
  /** 学年下拉选项（来自教务）。 */
  years: TermOption[]
  /** 学期下拉选项（来自教务）。 */
  terms: TermOption[]
  fetchedAt: string
}

/**
 * 把一条教务课程展开成「每一节一个格子」。
 *
 * 教务给的是跨节区间（如 jcs="3-6" 表示第 3 到第 6 节连上），
 * 按产品要求不做合并单元格，而是每一节都放同样的内容。
 * 「单/双周」不影响展开方式，仍按区间铺满，周次信息保留在文字上。
 */
export function expandCourses(list: readonly JwCourseRaw[]): TimetableCell[] {
  const cells: TimetableCell[] = []
  for (const item of list) {
    const course = (item.kcmc ?? '').trim()
    if (course === '') continue
    const weekday = Number.parseInt(item.xqj ?? '', 10)
    if (!Number.isFinite(weekday) || weekday < 1 || weekday > 7) continue

    const range = /^(\d+)\s*-\s*(\d+)$/.exec((item.jcs ?? '').trim())
    const first = range === null ? Number.parseInt(item.jcs ?? '', 10) : Number.parseInt(range[1], 10)
    const last = range === null ? first : Number.parseInt(range[2], 10)
    if (!Number.isFinite(first)) continue
    const room = (item.cdmc ?? '').trim()
    const weeks = (item.zcd ?? '').trim()
    const classes = (item.jxbzc ?? '').trim()
    const teacher = (item.xm ?? item.jsxm ?? '').trim()
    for (let section = first; section <= (Number.isFinite(last) ? last : first); section += 1) {
      cells.push({ course, room, weeks, classes, weekday, section, teacher })
    }
  }
  return cells
}

/** 进程内的单例会话。 */
class JwSessionStore {
  private client: JwClient | undefined
  private signature = ''
  private termCache: { years: TermOption[]; terms: TermOption[]; current: { xnm: string; xqm: string }; at: number } | undefined
  /** 上一次登录失败的原因，用于给前端更准确的提示。 */
  private lastError = ''
  /**
   * 当前会话处在哪个角色。
   *
   * 教务是「一次登录、按角色切换」：同一个会话里，教师课表要 `js`，
   * 成绩查询要 `bzr`。切错了接口会一直卡到超时（服务端不报错）。
   * 记住当前角色，避免每次请求都白切一次。
   */
  private activeRole = 'js'
  /**
   * 角色列表缓存。
   *
   * 角色是账号属性，一次运行内不会变；而探测要按角色逐个读首页，
   * 没必要每次进页面都跑一遍。登录成功时清空。
   */
  private roleCache: JwRole[] | undefined

  /**
   * 解析当前生效的凭据。
   *
   * 只认设置页保存过的那一份。代码里没有预置账号，
   * 没配置就抛 JwCredentialsMissingError，让前端弹窗请用户填写。
   */
  private async resolveConfig(config?: JwConfig): Promise<JwConfig> {
    if (config !== undefined) return config
    const stored = await readJwCredentials()
    if (stored !== undefined) {
      return { enabled: true, username: stored.username, password: stored.password }
    }
    throw new JwCredentialsMissingError()
  }

  /**
   * 内存里的客户端「多久没用过」就值得先探测一次。
   *
   * 为什么需要这个：教务会话会超时（也可能被别处登录踢掉），
   * 但内存里的 JwClient 不会自己知道。如果一直无脑复用，
   * 就会出现「明明保存了密码，却一直提示会话已失效」——
   * 而且点多少次刷新都没用，因为每次都在复用一个死会话。
   *
   * 5 分钟是个折中：太短会频繁探测（每次都多一个 HTTP 往返），
   * 太长则用户隔一会儿回来就会撞上过期。
   */
  private static readonly PROBE_AFTER_MS = 5 * 60 * 1000

  /**
   * 确保有可用会话。
   *
   * 顺序刻意这样排，为的是「重启后保持登录」：
   *   1. 内存里已有同账号的客户端 → 先看它多久没用了
   *        刚用过（< 5 分钟）→ 直接复用，不探测（省一次往返）
   *        久未使用          → 先 isSessionValid() 探一下
   *          有效 → 复用；无效 → 丢掉，落到第 2 步
   *   2. 磁盘上有同账号的 Cookie → 恢复后探测是否仍有效
   *        有效   → 直接复用，全程不碰账号密码
   *        无效   → 清掉，落到第 3 步
   *   3. 用账号密码登录，成功后把 Cookie 写盘，供下次启动复用
   *
   * 所以只有「会话真的过期/被清」时才会重新登录，符合浏览器式的体验。
   */
  private async ensure(config: JwConfig): Promise<JwClient> {
    const signature = `${config.username}\u0000${config.password}`
    if (this.client !== undefined && this.signature === signature) {
      /*
       * 刚用过的直接复用；久未使用的先探测。
       *
       * 这一步是「保存了密码却一直报会话失效」的根治点：
       * 之前的实现无条件 `return this.client`，于是一个已经死掉的
       * 客户端会被永远复用下去 —— 刷新、重开页面都没用，
       * 因为失效的客户端一直躺在内存里。
       */
      const idle = Date.now() - this.client.lastSuccessAt
      if (idle < JwSessionStore.PROBE_AFTER_MS) return this.client
      if (await this.client.isSessionValid()) return this.client
      // 探测失败 = 会话真死了，丢掉它，下面会重新登录
      this.invalidate()
    }

    // 先试磁盘上的历史会话：能复用就不登录。
    if (this.client === undefined) {
      const stored = await readJwSession()
      if (stored !== undefined && stored.username === config.username) {
        const reuse = new JwClient()
        reuse.restoreCookies(stored.cookies)
        if (await reuse.isSessionValid()) {
          this.client = reuse
          this.signature = signature
          this.termCache = undefined
          this.lastError = ''
          this.watchCookies(config.username, reuse)
          return reuse
        }
        // 失效的会话留着没用，清掉避免下次又白试一遍。
        await clearJwSession()
      }
    }

    const client = new JwClient()
    try {
      await client.login(config.username, config.password)
      /*
       * 登录后默认切到教师角色（js）。
       *
       * 但成绩查询（N309003）要求的是**辅导员角色 bzr** ——
       * 用 js 角色去查会一直卡到超时（服务端不报错，就是不给数据）。
       * 所以成绩接口在调用前会自己再切一次角色，见 switchRole()。
       */
      await client.useRole('js')
      this.activeRole = 'js'
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : String(error)
      throw error
    }
    this.client = client
    this.signature = signature
    this.termCache = undefined
    // 换了会话就要重新探测角色
    this.roleCache = undefined
    this.lastError = ''
    this.watchCookies(config.username, client)
    // 登录成功立刻落盘，重启后就能直接复用。
    await this.persistSession(config.username, client)
    return client
  }

  /**
   * 确保会话处在指定角色。
   *
   * 教务是「一次登录、按角色切换」：教师课表要 `js`，成绩查询要 `bzr`。
   * 切错了接口会一直卡到超时（服务端既不报错也不给数据），
   * 所以每次取数前都要确认角色对。
   *
   * 已经是目标角色就跳过 —— 切角色本身是一次 HTTP 往返。
   */
  private async switchRole(client: JwClient, role: string): Promise<void> {
    if (this.activeRole === role) return
    await client.useRole(role)
    this.activeRole = role
  }

  /**
   * 取当前账号的角色列表。
   *
   * 结果缓存到下次登录为止 —— 角色是账号属性，一次运行内不会变，
   * 而探测要按角色逐个读首页，没必要每次进页面都跑一遍。
   */
  async roles(input?: JwConfig): Promise<JwRole[]> {
    const config = await this.resolveConfig(input)
    return await this.withRelogin(config, async client => {
      if (this.roleCache !== undefined) return this.roleCache
      const list = await fetchJwRoles(client, this.activeRole)
      // 探测过程会把角色来回切，记住探测结束后的状态
      this.activeRole = 'js'
      this.roleCache = list
      return list
    })
  }

  /** 让客户端在 Cookie 变化时自动回写磁盘。 */
  private watchCookies(username: string, client: JwClient): void {
    client.onCookiesChanged = () => { void this.persistSession(username, client) }
  }

  /** 把当前 Cookie 写盘。失败不影响本次使用，只是下次要重新登录。 */
  private async persistSession(username: string, client: JwClient): Promise<void> {
    try {
      await writeJwSession(username, client.exportCookies())
    } catch {
      // 磁盘不可写时静默降级：功能照常，只是重启后需要重新登录。
    }
  }

  /** 登录失败时清掉坏会话，下次重新尝试。 */
  private invalidate(): void {
    this.client = undefined
    this.signature = ''
    this.termCache = undefined
  }

  /**
   * 带自动重登的取数。
   *
   * 所有课表/选项类接口都走这里，而不是直接 `ensure()` + 请求：
   *
   *   try  取数
   *   catch 如果错误是「会话已失效」→ 丢掉死会话、重新登录、再取一次
   *
   * 为什么值得这么做：用户已经把密码存下来了，重新登录是秒级的、
   * 完全在后台完成。让他看到「会话已失效，请重新登录」然后发现自己
   * 根本没有「重新登录」的按钮（因为密码早就存好了），是纯粹的挫败。
   *
   * 只对 JwSessionExpiredError 重试**一次**：
   *   - 密码错 → 不是这个错误类型，直接抛（重试也没用，还会被锁号）
   *   - 网络故障 → 不是这个错误类型，直接抛
   *   - 重登后仍然过期 → 抛出去，说明不是单纯的超时，该让用户看见
   * 不做无限重试，避免教务那边异常时把登录接口打爆。
   */
  private async withRelogin<T>(config: JwConfig, run: (client: JwClient) => Promise<T>): Promise<T> {
    const client = await this.ensure(config)
    try {
      return await run(client)
    } catch (error) {
      if (!(error instanceof JwSessionExpiredError)) throw error
      /*
       * 会话在「取数途中」过期了。丢掉它，重新走一遍 ensure ——
       * 此时内存里没有客户端，ensure 会用保存的密码重新登录。
       */
      this.invalidate()
      const retried = await this.ensure(config)
      return await run(retried)
    }
  }

  /** 用户改了凭据（或清空）后调用，强制下次重新登录。 */
  reset(): void {
    this.invalidate()
    this.lastError = ''
    // 凭据变了，旧会话可能属于别的账号，必须一并清掉。
    void clearJwSession().catch(() => { /* 清不掉也不影响下次登录 */ })
  }

  get error(): string {
    return this.lastError
  }

  /**
   * 学生成绩：查一页。
   *
   * 走 withRelogin，和课表一致 —— 会话中途过期会自动重登。
   * 数据只覆盖「自己带的班」，接口本身就是这样，不是我们过滤的。
   *
   * `role` 是用户在界面上选的角色（默认 bzr）。教师角色看不到成绩菜单，
   * 所以由前端根据角色列表决定传哪个。
   *
   * **班级只能单选**：上游 `bh_id` 只认单个值（实测传 `A,B` 直接 0 条），
   * 而每个班一次查询实测要 29 秒，串行查多个班不可接受
   * （两个班 53 秒）。所以界面上只让选一个班，
   * 这里也就只按单个班查，不再做合并分页。
   */
  async grades(
    input: JwConfig | undefined,
    filter: GradeFilter,
    pageNum: number,
    pageSize = 200,
    role = 'bzr',
  ): Promise<GradePage> {
    const config = await this.resolveConfig(input)
    return await this.withRelogin(config, async client => {
      await this.switchRole(client, role)
      return await fetchGradePage(client, filter, pageNum, pageSize)
    })
  }

  /**
   * 学生成绩：把某个范围的全部数据拉下来（供统计用）。
   *
   * 分页大小用 2000（实测上游 `showCount=2000` 可用，一次约 1.4MB / 2 秒），
   * 所以 2667 条两页就拉完。页数上限仍留着兜底，防止条件过宽时拖太久；
   * 没拉全就标 `truncated`，由界面如实说明「统计基于已拉取的部分」。
   */
  async gradesAll(
    input: JwConfig | undefined,
    filter: GradeFilter,
    maxPages = 3,
    role = 'bzr',
  ): Promise<{ rows: GradeRow[]; total: number; truncated: boolean }> {
    const config = await this.resolveConfig(input)
    return await this.withRelogin(config, async client => {
      await this.switchRole(client, role)
      // 统计场景主动放大页长，减少往返次数
      const pageSize = 2000
      // 班级是单选，直接按当前条件拉
      const first = await fetchGradePage(client, filter, 1, pageSize)
      const rows = [...first.rows]
      const pages = Math.min(first.totalPage, maxPages)
      for (let page = 2; page <= pages; page += 1) {
        const next = await fetchGradePage(client, filter, page, pageSize)
        if (next.rows.length === 0) break
        rows.push(...next.rows)
      }
      return {
        rows,
        total: first.total,
        // 没拉全就说清楚，不能拿一部分冒充全部
        truncated: rows.length < first.total,
      }
    })
  }

  /** 学生成绩：筛选项字典（学年学期/学院/年级/学籍状态/学生类别/毕业年份…）。 */
  async gradesMeta(input?: JwConfig, role = 'bzr'): Promise<GradeMeta> {
    const config = await this.resolveConfig(input)
    return await this.withRelogin(config, async client => {
      await this.switchRole(client, role)
      return await fetchGradeMeta(client)
    })
  }

  /** 学生成绩：专业/班级级联。专业会影响班级列表，所以三个参数都要透传。 */
  async gradesCascade(
    input: JwConfig | undefined,
    scope: { campus: string; college: string; grade: string; major: string; includeGraduated?: boolean },
    role = 'bzr',
  ): Promise<GradeCascade> {
    const config = await this.resolveConfig(input)
    return await this.withRelogin(config, async client => {
      await this.switchRole(client, role)
      return await fetchGradeCascade(client, scope)
    })
  }

  /**
   * 登录态检查：已登录返回 true；未登录则尝试用现有凭据自动登录。
   *
   * 这就是「点教师工作任意子项前先验证登录」的 Host 端实现：
   * 有凭据就静默登录，没凭据返回需要用户填写。
   */
  async status(config?: JwConfig): Promise<{
    loggedIn: boolean
    username: string
    /** 是否需要用户输入账号密码。 */
    needsCredentials: boolean
    /** 登录失败原因（如密码错误），需要用户改密码。 */
    error: string
  }> {
    let effective: JwConfig
    try {
      effective = await this.resolveConfig(config)
    } catch (error) {
      if (error instanceof JwCredentialsMissingError) {
        return { loggedIn: false, username: '', needsCredentials: true, error: '' }
      }
      throw error
    }
    try {
      await this.ensure(effective)
      // 会话可能有服务端超时，用一次轻请求确认仍然有效。
      return { loggedIn: true, username: effective.username, needsCredentials: false, error: '' }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      // 密码错误的典型文案；其余（网络）也归为失败，由前端提示。
      return {
        loggedIn: false,
        username: effective.username,
        needsCredentials: /密码|账号/.test(message),
        error: message,
      }
    }
  }

  /** 手工登录一次并立即返回结果，用于弹窗里「登录」按钮。 */
  async loginWith(credentials: { username: string; password: string }): Promise<{
    loggedIn: boolean
    username: string
    error: string
  }> {
    try {
      await this.ensure({ enabled: true, username: credentials.username, password: credentials.password })
      return { loggedIn: true, username: credentials.username, error: '' }
    } catch (error) {
      this.invalidate()
      return {
        loggedIn: false,
        username: credentials.username,
        error: error instanceof Error ? error.message : String(error),
      }
    }
  }

  /** 学年学期选项与当前项，都来自教务。 */
  async terms(input?: JwConfig): Promise<{ years: TermOption[]; terms: TermOption[]; current: { xnm: string; xqm: string } }> {
    const fresh = this.termCache !== undefined && Date.now() - this.termCache.at < 10 * 60 * 1000
    if (fresh) {
      const { years, terms, current } = this.termCache!
      return { years, terms, current }
    }
    const config = await this.resolveConfig(input)
    // 走 withRelogin：会话中途过期时自动重登，不让用户看到「请重新登录」
    const options = await this.withRelogin(config, client => fetchTermOptions(client))
    this.termCache = { ...options, at: Date.now() }
    return options
  }

  /**
   * 级联选项：校区 → 学院 → 专业 → 年级。
   *
   * 校区/学院来自页面；专业按学院从接口过滤；年级由班级记录反推。
   * 前端改上级时必须重新调这里，不能拿旧列表自己过滤。
   */
  async classCascade(
    input: JwConfig | undefined,
    filter: { colleges?: string; majors?: string } = {},
  ): Promise<{ colleges: ClassOption[]; campuses: ClassOption[]; majors: ClassOption[]; grades: ClassOption[] }> {
    const config = await this.resolveConfig(input)
    return await this.withRelogin(config, async client => {
      const options = await fetchClassOptions(client)
      const majors = await fetchMajors(client, filter.colleges ?? '')
      const grades = await fetchGrades(client, filter)
      return { colleges: options.colleges, campuses: options.campuses, majors, grades }
    })
  }

  /**
   * 班级课表：班级列表 + 指定班级的课表。
   *
   * 不传 bhId 时返回班级清单与筛选选项；
   * 传 bhId 时返回该班课表（参数由列表行原样透传，见 jw-class-timetable.ts）。
   */
  async classTimetable(
    input: JwConfig | undefined,
    options: {
      xnm?: string; xqm?: string; grades?: string; colleges?: string
      majors?: string; campuses?: string; bhId?: string
    } = {},
  ): Promise<ClassTimetablePayload> {
    const config = await this.resolveConfig(input)
    return await this.withRelogin(config, async client => {
    const filters = await fetchClassOptions(client)
    /*
     * 学年学期必须显式传：该接口在 xnm/xqm 为空时返回 0 条
     *（与教师课表相反，那边留空=全部）。默认用页面标记的当前学年学期。
     */
    const effective = {
      ...options,
      xnm: options.xnm !== undefined && options.xnm !== '' ? options.xnm : filters.current.xnm,
      xqm: options.xqm !== undefined && options.xqm !== '' ? options.xqm : filters.current.xqm,
    }
    const rows = await fetchClassRows(client, effective)

    if (options.bhId === undefined || options.bhId === '') {
      return {
        ok: true,
        mode: 'list',
        filterOptions: filters,
        classes: rows.map(row => ({
          bhId: row.bh_id,
          name: row.name,
          grade: row.njmc,
          major: row.zymc,
          college: row.jgmc,
          campus: row.xqmc,
          students: row.xkrs,
          term: `${row.xnmc} 第${row.xqmmc}学期`,
        })),
        termLabel: '',
        cells: [],
        courseCount: 0,
        classLabel: '',
      }
    }

    const target = rows.find(row => row.bh_id === options.bhId)
    if (target === undefined) throw new Error('未找到该班级，可能已被调整，请刷新班级列表')
    const raw = await fetchClassTimetableRaw(client, target)
    const cells = expandCourses((raw.kbList ?? []) as JwCourseRaw[])
    return {
      ok: true,
      mode: 'timetable',
      filterOptions: filters,
      classes: [],
      termLabel: `${target.xnmc} 第${target.xqmmc}学期`,
      cells,
      courseCount: new Set(cells.map(cell => cell.course)).size,
      classLabel: target.name,
    }
    })
  }

  /**
   * 场地课表：场地列表 + 指定场地的课表。
   *
   * 与班级课表同构：不传 cdId 返回列表，传 cdId 返回该场地课表。
   * zcd 是周次（"3" 或 "1-3"），留空表示整学期；它同时作用于
   * 列表（只列该周有课的场地）和课表（只显示该周的课）。
   */
  async roomTimetable(
    input: JwConfig | undefined,
    options: { xnm?: string; xqm?: string; campuses?: string; buildings?: string; zcd?: string; cdId?: string } = {},
  ): Promise<RoomTimetablePayload> {
    const config = await this.resolveConfig(input)
    return await this.withRelogin(config, async client => {
    const filters = await fetchRoomOptions(client)
    // 该接口同样要求学年学期显式传，留空返回 0 条。
    const effective = {
      ...options,
      xnm: options.xnm !== undefined && options.xnm !== '' ? options.xnm : filters.current.xnm,
      xqm: options.xqm !== undefined && options.xqm !== '' ? options.xqm : filters.current.xqm,
      zcd: options.zcd ?? '',
    }
    const rows = await fetchRoomRows(client, effective)

    if (options.cdId === undefined || options.cdId === '') {
      return {
        ok: true,
        mode: 'list',
        filterOptions: filters,
        rooms: rows.map(row => ({
          cdId: row.cd_id,
          name: row.name,
          code: row.cdbh,
          building: row.building,
          category: row.category,
          seats: row.seats,
          campus: row.campus,
          term: `${row.xnmc} 第${row.xqmmc}学期`,
        })),
        termLabel: '',
        cells: [],
        courseCount: 0,
        roomLabel: '',
        weekLabel: '',
      }
    }

    const target = rows.find(row => row.cd_id === options.cdId)
    if (target === undefined) throw new Error('未找到该场地，可能已被调整，请刷新场地列表')
    const raw = await fetchRoomTimetableRaw(client, target, effective.zcd)
    const cells = expandCourses((raw.kbList ?? []) as JwCourseRaw[])
    return {
      ok: true,
      mode: 'timetable',
      filterOptions: filters,
      rooms: [],
      termLabel: `${target.xnmc} 第${target.xqmmc}学期`,
      cells,
      courseCount: new Set(cells.map(cell => cell.course)).size,
      roomLabel: `${target.name}${target.building !== '' ? `（${target.building}）` : ''}`,
      weekLabel: effective.zcd === '' ? '' : `第${effective.zcd.replace('-', '–')}周`,
    }
    })
  }

  /**
   * 课表。
   *
   * xnm/xqm 留空时用教务标为 selected 的当前学年学期（不是本地时钟推算）。
   * 返回体里带上学年学期下拉选项，前端不再自己造选项或拼学期名。
   */
  async timetable(input: JwConfig | undefined, xnm?: string, xqm?: string): Promise<TimetablePayload> {
    try {
      const config = await this.resolveConfig(input)
      const options = await this.terms(config)
      const year = xnm !== undefined && xnm !== '' ? xnm : options.current.xnm
      const term = xqm !== undefined && xqm !== '' ? xqm : options.current.xqm
      if (year === '' || term === '') throw new Error('教务系统未返回当前学年学期')

      // 走 withRelogin：会话中途过期自动重登，不让用户看到「请重新登录」
      const cells = await this.withRelogin(config, async client => {
        const raw = await fetchTimetableRaw(client, year, term)
        return expandCourses(raw.kbList ?? [])
      })
      return {
        ok: true,
        xnm: year,
        xqm: term,
        termLabel: termLabelFromOptions(options.years, options.terms, year, term),
        cells,
        courseCount: new Set(cells.map(cell => cell.course)).size,
        years: options.years,
        terms: options.terms,
        fetchedAt: new Date().toISOString(),
      }
    } catch (error) {
      this.invalidate()
      throw error
    }
  }

  /**
   * 教师课表（可按老师查）。
   *
   * 默认查当前登录账号本人：登录账号就是工号，拿它去教师名册里匹配 jgh。
   * 传 jgh 则查指定老师，用于「查看其他老师的课表」。
   *
   * 不传 jgh 时同时返回名册（供前端做老师下拉），传 jgh 时只返回课表。
   */
  async teacherTimetable(
    input: JwConfig | undefined,
    options: { xnm?: string; xqm?: string; jgh?: string } = {},
  ): Promise<TeacherTimetablePayload> {
    const config = await this.resolveConfig(input)
    const termOptions = await this.terms(config)
    const xnm = options.xnm !== undefined && options.xnm !== '' ? options.xnm : termOptions.current.xnm
    const xqm = options.xqm !== undefined && options.xqm !== '' ? options.xqm : termOptions.current.xqm
    if (xnm === '' || xqm === '') throw new Error('教务系统未返回当前学年学期')

    /*
     * 整段走 withRelogin：名册和课表是两次请求，
     * 会话可能在中间过期，两条都要能自动重登。
     */
    return await this.withRelogin(config, async client => {
    /*
     * 名册跟随「所选学年学期」：交互是「先选学期 → 列出该学期老师」。
     * 这样每个学期的名单都是教务给的那批任课教师，和学期严格对应。
     * 某学期没数据的（如 2024 及更早）会返回空名单，前端据实提示。
     */
    const roster = await fetchTeacherRoster(client, { xnm, xqm })
    const selfRow = roster.find(row => row.jgh === config.username)
    const self = selfRow === undefined ? undefined : { jgh: selfRow.jgh, name: selfRow.name }

    const filterOptions: TeacherFilterOptions = {
      years: termOptions.years,
      terms: termOptions.terms,
      current: { xnm, xqm },
    }

    // 没指定老师 → 只回名册，前端据此渲染下拉并默认选本人。
    if (options.jgh === undefined || options.jgh === '') {
      return {
        ok: true,
        mode: 'list',
        filterOptions,
        teachers: roster.map(row => ({
          jgh: row.jgh, jghId: row.jghId, name: row.name, college: row.college,
        })),
        self,
        termLabel: termLabelFromOptions(termOptions.years, termOptions.terms, xnm, xqm),
        cells: [],
        courseCount: 0,
        teacherLabel: '',
        selectedJgh: '',
        isSelf: false,
      }
    }

    /*
     * 切换学期后，之前选中的老师可能不在新学期的名册里（该学期没排课/已离职）。
     * 回退到本人（若本人也在该名册里），否则退回名册第一位；
     * 名册整个为空（该学期无数据）则返回空课表，让前端据实提示。
     */
    const target = roster.find(row => row.jgh === options.jgh) ?? selfRow ?? roster[0]
    if (target === undefined) {
      return {
        ok: true,
        mode: 'timetable',
        filterOptions,
        teachers: [],
        self,
        termLabel: termLabelFromOptions(termOptions.years, termOptions.terms, xnm, xqm),
        cells: [],
        courseCount: 0,
        teacherLabel: '',
        selectedJgh: '',
        isSelf: false,
      }
    }
    // xnmc / xqmmc 必须跟随「所选学期」，不能沿用名册那一行的学期。
    const labelOf = (list: TermOption[], value: string): string =>
      list.find(option => option.value === value)?.label ?? ''
    const term = {
      xnm, xqm,
      xnmc: labelOf(termOptions.years, xnm),
      xqmmc: labelOf(termOptions.terms, xqm),
    }
    const raw = await fetchTeacherTimetableRaw(client, target, term)
    const cells = expandCourses(raw.kbList ?? [])
    return {
      ok: true,
      mode: 'timetable',
      filterOptions,
      // 课表模式也回该学期名册：切学期时前端一次请求就能同时刷新名单和课表。
      teachers: roster.map(row => ({
        jgh: row.jgh, jghId: row.jghId, name: row.name, college: row.college,
      })),
      self,
      termLabel: termLabelFromOptions(termOptions.years, termOptions.terms, xnm, xqm),
      cells,
      courseCount: new Set(cells.map(cell => cell.course)).size,
      teacherLabel: target.name,
      selectedJgh: target.jgh,
      isSelf: selfRow !== undefined && selfRow.jgh === target.jgh,
    }
    })
  }
}

/**
 * 学期显示名：用教务下拉框里的文字拼，例如「2026-2027 第1学期」。
 *
 * 学年文字直接取服务端 label（如「2026-2027」），
 * 学期文字服务端给的是「1/2/3」，补成「第N学期」；拿不到就原样显示。
 */
export function termLabelFromOptions(
  years: readonly TermOption[],
  terms: readonly TermOption[],
  xnm: string,
  xqm: string,
): string {
  const yearLabel = years.find(option => option.value === xnm)?.label ?? xnm
  const rawTerm = terms.find(option => option.value === xqm)?.label ?? xqm
  // 服务端学期是纯数字（1/2/3）时补成「第N学期」；已是「第N学期」则不再重复加。
  const termName = /^\d+$/.test(rawTerm) ? `第${rawTerm}学期` : rawTerm
  return `${yearLabel} ${termName}`
}

export const jwSession = new JwSessionStore()