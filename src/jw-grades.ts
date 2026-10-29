/**
 * 学生成绩查询（正方教务 N309003「查询学生成绩」）。
 *
 * **接口返回的只是「自己带的班」的数据。** 即使学院/专业选「全部」，
 * 也只能看到本人带的班级；辅导员可能跨多个学院/年级/专业。
 *
 * 数据源：
 *   POST /jwglxt/cxxscj/cxxscj_cxXscjIndex.html?doType=query&gnmkdm=N309003
 * 返回 jqGrid 风格 JSON：{ items: [...], totalCount, totalPage, ... }
 *
 * 几个实测结论（都踩过坑）：
 *   - **性别/身份证号是有的**：`xb`（男/女）、`xbm`（1/2）、`zjhm`。
 *     之前以为没有，是因为那批查询刚好不含这几个字段。
 *   - **字段数随筛选条件变化**（45 ~ 63）。补考字段（`bkcj` 等）
 *     只在加了分数区间条件时才出现，所以取数时必须**按字段是否存在**判断，
 *     不能假设一定有。
 *   - **重修不是独立字段**：同一个人同一门课，正考、重修是**两条独立记录**，
 *     靠 `cjxzm`（考试性质）区分。取值实测三种：
 *     `正常考试` / `重修` / `毕业清考`。所以「重修成绩」这个说法在数据层
 *     不存在，界面用「考试性质」列表达（需求确认选 B 方案）。
 *   - `cxcj` **不是**重修成绩，它是「补考前的原始成绩」
 *     （实测孙卫泽《大学英语Ⅰ》：`cxcj=29`、`bkcj=60`、`zgcj=60`）。
 */
import type { JwClient } from './jw-client.ts'

/** 成绩记录（只保留界面要用的字段）。 */
export type GradeRow = {
  /** 学号。 */
  studentNo: string
  /** 姓名。 */
  name: string
  /** 性别：男 / 女 / ''（接口直接给 `xb`，不再靠身份证推断）。 */
  gender: string
  /** 身份证号。 */
  idCard: string
  /** 班级名称，如「电商高23班」。 */
  className: string
  /** 专业名称。 */
  major: string
  /** 学院名称。 */
  college: string
  /** 年级，如「2023」。 */
  grade: string
  /** 课程名称。 */
  course: string
  /** 学分。 */
  credit: string
  /** 最终成绩（对应数据源的「最高成绩」`zgcj`）。 */
  finalScore: string
  /** 绩点。 */
  gpa: string
  /** 补考成绩（`bkcj`；没有补考时为空）。 */
  makeupScore: string
  /**
   * 重修成绩（直接取 `cxcj`）。
   *
   * 曾经以为这个字段不能用（某次实测它恒等于 `cj`），后来用上游的
   * 原始 JSON + 渲染后的 HTML 核对确认：**`cxcj` 就是重修成绩**。
   * 孙卫泽《大学英语Ⅰ》那条：`cj=29`、`bkcj=60`、`cxcj=90.4`，
   * 上游页面的「重修成绩」列渲染的正是 90.4。
   *
   * 所以这里照上游一样直接展示，不做任何关联推算。
   */
  retakeScore: string
  /**
   * 考试性质：正常考试 / 重修 / 毕业清考。
   *
   * 保留这一列是因为它能标出「毕业清考」这类信息，
   * 那是「重修成绩」列表达不了的。
   */
  examType: string
  /** 任课教师。 */
  teacher: string
  /** 是否作废：是 / 否。 */
  voided: string
  /** 学年，如「2021-2022」。 */
  year: string
  /** 学期，如「2」。 */
  term: string
  /** 课程性质，如「专业选修」。 */
  courseType: string
  /** 是否学位课。 */
  degreeCourse: string
}

/**
 * 分数区间条件。
 *
 * 对应上游那两个「下拉 + 输入框」的组合：
 *   左界 `lbj`：01 = `>=`、02 = `>`
 *   右界 `rbj`：01 = `<=`、02 = `<`
 * 「是否挂科」就是 `{ leftOperator: '>=', left: '0', rightOperator: '<', right: '60' }`。
 */
export type ScoreRange = {
  left: string
  leftOperator: '>=' | '>'
  right: string
  rightOperator: '<=' | '<'
}

/** 查询条件。空串表示不限。 */
export type GradeFilter = {
  /** 起始学年学期：6 位「年+学期」，如 202612 表示 2021-2022 第 2 学期。 */
  termFrom: string
  /** 终止学年学期。 */
  termTo: string
  /** 校区。 */
  campus: string
  /** 学院。 */
  college: string
  /** 年级。 */
  grade: string
  /** 专业。 */
  major: string
  /**
   * 班级（可多选）。
   *
   * 上游 `bh_id` **只认单个值**：实测传 `A,B` / `A;B` / `A B`
   * 都会把整串当成一个不存在的班号，直接返回 0 条。
   * 所以多选由我们在 Host 侧按班级分别查询再合并，见 grades()。
   */
  classNames: string[]
  /** 学籍状态。 */
  statusKind: string
  /** 是否在校：1 是 / 0 否。 */
  atSchool: string
  /** 学生类别。 */
  studentKind: string
  /** 学号（精确）。 */
  studentNo: string
  /** 姓名。 */
  name: string
  /** 是否已毕业（勾选后传 `bys`）。 */
  graduated: boolean
  /** 毕业年份，仅 `graduated` 为 true 时生效。 */
  graduationYear: string
  /** 课程名称。 */
  course: string
  /** 任课老师。 */
  teacher: string
  /**
   * 是否只看挂科（0 ≤ 成绩 < 60）。
   *
   * 需求：默认开启。开启时上游必须带分数区间，这也顺带让补考字段出现。
   */
  failingOnly: boolean
}

export const EMPTY_GRADE_FILTER: GradeFilter = {
  termFrom: '', termTo: '', campus: '', college: '', grade: '', major: '', classNames: [],
  statusKind: '', atSchool: '', studentKind: '', studentNo: '', name: '',
  graduated: false, graduationYear: '', course: '', teacher: '',
  // 需求：默认开着
  failingOnly: true,
}

/** 分页结果。 */
export type GradePage = {
  rows: GradeRow[]
  /** 命中总条数。 */
  total: number
  /** 总页数。 */
  totalPage: number
  /** 当前页。 */
  pageNum: number
  /** 每页条数。 */
  pageSize: number
}

/** 服务端返回的一条原始记录（字段都可能缺席，实测随条件变化）。 */
type RawGrade = {
  xh?: string
  xm?: string
  xb?: string
  xbm?: string
  zjhm?: string
  bj?: string
  zymc?: string
  jgmc?: string
  njmc?: string
  kcmc?: string
  xf?: string
  zgcj?: string | number
  zgbfzcj?: string | number
  jd?: string
  bkcj?: string
  /** 重修成绩。实测就是「重修成绩」列的数据源。 */
  cxcj?: string | number
  cjxm?: string
  cjxzm?: string
  jsxm?: string
  zfztmc?: string
  xnmmc?: string
  xqmmc?: string
  kcxzmc?: string
  sfxwkc?: string
}

type RawPayload = {
  items?: RawGrade[]
  totalCount?: number
  totalPage?: number
  currentPage?: number
}

/** 把任意值转成展示用字符串；null/undefined → 空串。 */
function text(value: unknown): string {
  if (value === undefined || value === null) return ''
  return String(value)
}

/** 把服务端一条记录转成界面用的结构。 */
export function toGradeRow(raw: RawGrade): GradeRow {
  /*
   * 性别优先用 `xb`（"男"/"女"）。个别情况只给 `xbm`（1/2），兜底映射一次。
   * 两个都没有就是空串 —— 界面显示「—」，不猜。
   */
  let gender = text(raw.xb).trim()
  if (gender === '') {
    const code = text(raw.xbm).trim()
    if (code === '1') gender = '男'
    else if (code === '2') gender = '女'
  }
  // 最终成绩：优先 zgcj（最高成绩），没有则回落到百分制 zgbfzcj
  const finalScore = text(raw.zgcj) !== '' ? text(raw.zgcj) : text(raw.zgbfzcj)
  return {
    studentNo: text(raw.xh),
    name: text(raw.xm),
    gender,
    idCard: text(raw.zjhm),
    className: text(raw.bj),
    major: text(raw.zymc),
    college: text(raw.jgmc),
    grade: text(raw.njmc),
    course: text(raw.kcmc),
    credit: text(raw.xf),
    finalScore,
    gpa: text(raw.jd),
    makeupScore: text(raw.bkcj),
    // 重修成绩直接取 cxcj，与上游「重修成绩」列一致
    retakeScore: text(raw.cxcj),
    examType: text(raw.cjxzm) !== '' ? text(raw.cjxzm) : text(raw.cjxm),
    teacher: text(raw.jsxm),
    voided: text(raw.zfztmc),
    year: text(raw.xnmmc),
    term: text(raw.xqmmc),
    courseType: text(raw.kcxzmc),
    degreeCourse: text(raw.sfxwkc),
  }
}

/** 分页大小。上游 `showCount` 实测 2000 可用。 */
export const GRADE_PAGE_SIZE = 200

/** 挂科区间：0 ≤ 成绩 < 60。 */
export const FAILING_RANGE: ScoreRange = { left: '0', leftOperator: '>=', right: '60', rightOperator: '<' }

/**
 * 组装请求参数。
 *
 * 参数名必须与学校前端 `paramMap()` 一致 —— 少一个都可能返回
 * 「系统运行异常」，所以这里把整套字段都带上，空值也发。
 */
export function gradeQueryParams(
  filter: GradeFilter,
  pageNum: number,
  pageSize = GRADE_PAGE_SIZE,
): Record<string, string> {
  const range = filter.failingOnly ? FAILING_RANGE : undefined
  return {
    xnxq_s: filter.termFrom, xnxq_e: filter.termTo,
    xqh_id: filter.campus, jg_id: filter.college,
    xb_id: '', kkxb_id: '',
    zyh_id: filter.major,
    njdm_id: filter.grade,
    /*
     * 上游 bh_id 只认单个值（传多个直接 0 条），所以多选由
     * grades() / gradesAll() 拆成多次单班查询再合并。
     * 这里只取第一个，保证单个查询仍能正常工作。
     */
    bh_id: filter.classNames[0] ?? '',
    sydm: '',
    xh: filter.studentNo, xm: filter.name,
    tjgx: '0', zfzt: '0',
    xjzt: '', zczt: '',
    sfzx: filter.atSchool,
    cjbj: '',
    kcmc: filter.course, kch: '', cjbz: '',
    kcxzarr: '', kclbarr: '',
    xslbdm: filter.studentKind,
    jsxm: filter.teacher,
    xjztdm: filter.statusKind,
    xz: '',
    /*
     * `cxfkxskz`（重修分开显示）**必须传 0**。
     *
     * 传 1 时上游会把重修记录**额外展开成独立行**，导致同一学生在
     * 同一门课上出现 2~3 行重复记录（实测：挂科筛选 15 条 → 22 条，
     * 其中 5 组重复；全量 2893 条 → 2995 条）。
     * 传 0 时重修成绩照样通过 `cxcj` 字段返回（上游页面也是这么显示的），
     * 所以完全不损失信息。这与上游网页端 HAR 里的取值一致。
     */
    cxfkxskz: '0',
    /* 是否显示重修：上游 HAR 里是 1，保持与上游一致。 */
    sfxscx: '1',
    cjxzm: 'zdz',
    /*
     * 分数区间的四个参数。
     *
     * 注意右界叫 `tjcjjs`（**js**，不是 ls）——上游页面里的输入框 id 就是
     * `tjcjjs`，之前误写成 `tjcjls` 时服务端直接忽略，挂科过滤完全无效
     * （实测：传 tjcjls=60 仍返回 52~100 分）。
     */
    tjcjks: range?.left ?? '',
    tjcjjs: range?.right ?? '',
    lbj: range === undefined ? '01' : (range.leftOperator === '>=' ? '01' : '02'),
    rbj: range === undefined ? '01' : (range.rightOperator === '<=' ? '01' : '02'),
    xsbj: '', kkbm_id: '', khfsdm: '', zyfx_id: '',
    sfbys: filter.graduated ? 'bys' : '',
    bynf: filter.graduated ? filter.graduationYear : '',
    kch1: '', kcgsarr: '', sfztjxwk: '', pyccdm: '',
    _search: 'false', nd: String(Date.now()),
    'queryModel.showCount': String(pageSize),
    'queryModel.currentPage': String(pageNum),
    /*
     * 排序：先按人，再按学年学期。
     *
     * 上游那个页面看起来像「按人名汇总」，其实它不做任何分组
     *（查过它的 HTML：没有 grouping / rowspan / 合并单元格，
     * 每行都是独立单元格），只是**把同一个人的课程连续排在一起**。
     * 所以这里靠排序复现同样的观感。
     *
     * 三个字段是实测挑出来的：
     *   `xh` 单字段          → 人聚齐了，但学年顺序乱（3/7 个人升序）
     *   `xh,xnm,xqm`        → 学年码错乱（5/7），因为 xnm 是 "2021" 而生源跨届
     *   **`xh,xnmmc,xqmmc`** → 7/7 全部升序，零分散 ✓
     * 用 `xnmmc`（"2021-2022"）而不是 `xnm`（"2021"）才是对的。
     *
     * 注意不能传 `+`：encodeForm 遵守标准会把它编成 %2B，上游认不了
     * 直接返回错误页。逗号分隔的多字段排序上游支持，实测有效。
     */
    'queryModel.sortName': 'xh,xnmmc,xqmmc',
    'queryModel.sortOrder': 'asc',
    time: '0',
  }
}

/** 查一页成绩。 */
export async function fetchGradePage(
  client: JwClient,
  filter: GradeFilter,
  pageNum: number,
  pageSize = GRADE_PAGE_SIZE,
): Promise<GradePage> {
  const payload = await client.requestJson<RawPayload>(
    '/jwglxt/cxxscj/cxxscj_cxXscjIndex.html?doType=query&gnmkdm=N309003',
    {
      method: 'POST',
      data: gradeQueryParams(filter, pageNum, pageSize),
      referer: 'https://jw.shzvce.cn:6081/jwglxt/cxxscj/cxxscj_cxXscjIndex.html?gnmkdm=N309003&layout=default',
    },
  )
  const items = payload.items ?? []
  return {
    rows: items.map(toGradeRow),
    total: payload.totalCount ?? items.length,
    totalPage: payload.totalPage ?? 1,
    pageNum: payload.currentPage ?? pageNum,
    pageSize,
  }
}

/** 一个下拉选项。 */
export type GradeOption = { value: string; label: string }

/**
 * 级联选项，逐级往下：校区 → 学院 → 年级 → 专业 → 班级。
 *
 * 每一级只有在**上一级选好之后**才会有内容，否则是空数组。
 * 界面据此决定下拉框是否可用（空数组 = 还没轮到它）。
 */
export type GradeCascade = {
  /** 学院（需要先选校区）。 */
  colleges: GradeOption[]
  /** 年级（需要先选学院）。从班级数据里的 njdm_id 反推。 */
  grades: GradeOption[]
  /** 专业（需要先选年级）。上游只认学院，所以这里是全院专业。 */
  majors: GradeOption[]
  /** 班级（需要先选专业）。 */
  classes: GradeOption[]
}

/** 筛选项字典。字段顺序即界面顺序。 */
export type GradeMeta = {
  terms: GradeOption[]
  campuses: GradeOption[]
  colleges: GradeOption[]
  grades: GradeOption[]
  statusKinds: GradeOption[]
  atSchool: GradeOption[]
  studentKinds: GradeOption[]
  graduationYears: GradeOption[]
}

/**
 * 从成绩页 HTML 里解析某个 `<select>` 的选项。
 *
 * 为什么不硬编码：学年学期有 52 项、学生类别 25 项，学校随时会加。
 * 直接读页面上的 `<select>` 才能自动跟上。
 * `id` 与参数名的对应见 GRADE_META_SELECTS。
 */
export function parseSelectOptions(html: string, id: string): GradeOption[] {
  const block = new RegExp(`<select[^>]*id="${id}"[^>]*>([\\s\\S]*?)</select>`, 'i').exec(html)
  if (block === null) return []
  const options: GradeOption[] = []
  for (const match of block[1]!.matchAll(/<option[^>]*value="([^"]*)"[^>]*>([^<]*)<\/option>/g)) {
    const value = match[1] ?? ''
    const label = (match[2] ?? '').trim()
    // 空值就是「全部」，界面自己加，这里跳过
    if (value === '') continue
    options.push({ value, label: label === '' ? value : label })
  }
  return options
}

/** 各字典对应的 select id（实测取自成绩页）。 */
const GRADE_META_SELECTS = {
  terms: 'xnxq_s',
  campuses: 'xqh_id',
  colleges: 'jg_id',
  grades: 'njdm_id',
  statusKinds: 'xjztdm',
  atSchool: 'sfzx',
  studentKinds: 'xslbdm',
  graduationYears: 'bynf_cx',
} as const

/** 教务系统里的一个角色。 */
export type JwRole = {
  /** 角色码，即上游的 `jsdm`。 */
  code: string
  /** 角色中文名，如「教师」「班主任」。 */
  name: string
  /** 当前会话正处在的角色。 */
  current: boolean
  /**
   * 这个角色能不能查学生成绩。
   *
   * 实测：**所有角色都能查**，区别只在数据范围。之前以为教师角色
   * 不行，是因为当时没指定班级（空条件要扫全校，直接超时）。
   */
  canQueryGrades: boolean
  /**
   * 这个角色的班级接口能看到多少班级。
   *
   * 实测（2022029 账号）：
   *   教师 `js`      → 227 个，跨全部 7 个学院
   *   辅导员 `fdy`   → 54 个，本院
   *   班主任 `bzr`   → 1 个，自己带的班
   *
   * 所以要「查任意班级」就必须用教师角色。
   */
  classCount: number
  /**
   * 是不是「教师」角色。
   *
   * 学生成绩一律优先用它：教师角色的班级接口能看到全校 227 个班
   *（跨 7 个学院、含毕业班），是唯一能「查任意班级」的角色。
   */
  isTeacher: boolean
}

/**
 * 从首页 HTML 里解析该账号的角色列表。
 *
 * 角色的来源是右上角那个「角色切换」下拉（`#jsqhUl`），
 * 服务端已经把**这个账号拥有的全部角色**渲染好了：
 *
 * ```html
 * <ul id="jsqhUl">
 *   <li><a class="zh" href="#"> 教师 <span class="glyphicon-ok"></span></a></li>
 *   <li><a class="zh" data-jsdm="bzr" href="...jsdm=bzr..."> 班主任 </a></li>
 * </ul>
 * ```
 *
 * - 中文名取 `<a class="zh">` 的文字
 * - 角色码取 `data-jsdm`；没有这个属性的那个是当前角色，回落到 `fallbackCode`
 * - 带 `glyphicon-ok` 的是当前角色
 */
export function parseRoles(html: string, fallbackCode = 'js'): JwRole[] {
  const block = /id="jsqhUl"([\s\S]*?)<\/ul>/.exec(html)
  if (block === null) return []
  const roles: JwRole[] = []
  const seen = new Set<string>()
  for (const li of block[1]!.matchAll(/<li>([\s\S]*?)<\/li>/g)) {
    const body = li[1]!
    const zh = /class="zh"[^>]*>([\s\S]*?)<\/a>/.exec(body)
    const name = zh === null ? '' : zh[1]!.replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').trim()
    if (name === '') continue
    const codeMatch = /data-jsdm="([^"]+)"/.exec(body)
    // 没有 data-jsdm 的那一条就是当前角色（它的 href 是 "#"）
    const code = codeMatch === null ? fallbackCode : codeMatch[1]!
    if (seen.has(code)) continue
    seen.add(code)
    roles.push({
      code,
      name,
      current: /glyphicon-ok/.test(body),
      canQueryGrades: true,
      /*
       * 是不是「教师」角色。
       *
       * 需求：学生成绩一律用教师角色登录，因为它的班级接口能看到全校
       * 227 个班（跨 7 个学院，含毕业班）；班主任只能看自己带的 1 个，
       * 辅导员看本院 54 个。没有教师角色时才让用户挑。
       *
       * 判断依据是角色码 `js`（上游固定值），中文名只作为兜底 ——
       * 万一哪天上游改了本地化文案，码不会变。
       */
      isTeacher: code === 'js' || name === '教师',
      // 班级数量要额外探测，解析阶段先置 0
      classCount: 0,
    })
  }
  return roles
}

/**
 * 取当前账号的角色列表，并标出哪些能查成绩。
 *
 * 做法：先按当前角色读一次首页拿到角色表，再逐个角色读一次首页，
 * 看哪个角色的菜单里有成绩查询（`N309003`）。
 * 角色数量一般就两三个，多几次请求可以接受；结果由前端缓存。
 */
export async function fetchJwRoles(client: JwClient, currentRole: string): Promise<JwRole[]> {
  const base = 'https://jw.shzvce.cn:6081'
  const referer = `${base}/jwglxt/xtgl/login_slogin.html`
  const readHome = async (role: string): Promise<string> => client.request(
    `/jwglxt/xtgl/index_initMenu.html?jsdm=${encodeURIComponent(role)}`,
    { referer },
  )
  const home = await readHome(currentRole)
  const roles = parseRoles(home, currentRole)
  if (roles.length === 0) return []
  const gradeReferer = `${base}/jwglxt/cxxscj/cxxscj_cxXScjIndex.html?gnmkdm=N309003&layout=default`
  const ajaxHeaders = { 'X-Requested-With': 'XMLHttpRequest' }
  for (const role of roles) {
    try {
      /*
       * 能不能查成绩，**不靠菜单判断**。
       *
       * 实测：教师角色的菜单里没有 N309003（看不到「查询学生成绩」入口），
       * 但接口照样能查、且班级可见范围最大（227 个班跨 7 学院）。
       * 反过来菜单里有入口的角色也可能查不到东西。
       *
       * 真正可靠的判据是「班级接口返回的数量」：返回 > 0 说明这个角色
       * 至少能看到一些班，就能查成绩；返回 0 说明无数据可查。
       */
      await client.useRole(role.code)
      let raw: unknown[] = []
      try {
        raw = await client.requestJson<unknown[]>(
          `/jwglxt/xtgl/comm_cxBjdmList.html?_=${Date.now()}&gnmkdm=N309003`,
          { headers: ajaxHeaders, referer: gradeReferer },
        )
      } catch {
        raw = []
      }
      role.classCount = raw.length
      role.canQueryGrades = raw.length > 0
    } catch {
      role.canQueryGrades = false
      role.classCount = 0
    }
  }
  // 切回原来的角色，避免探测把会话留在别的角色上
  await client.useRole(currentRole)
  return roles
}

/** 取筛选项字典：读一次成绩页，把各下拉的选项抠出来。 */
export async function fetchGradeMeta(client: JwClient): Promise<GradeMeta> {
  const html = await client.request(
    '/jwglxt/cxxscj/cxxscj_cxXscjIndex.html?gnmkdm=N309003&layout=default',
    { referer: 'https://jw.shzvce.cn:6081/jwglxt/xtgl/index_initMenu.html?jsdm=bzr' },
  )
  const meta = {} as GradeMeta
  for (const [key, id] of Object.entries(GRADE_META_SELECTS) as [keyof GradeMeta, string][]) {
    meta[key] = parseSelectOptions(html, id)
  }
  return meta
}

/**
 * 取级联选项，**逐级往下放**。
 *
 * 需求：先选学院 → 才出年级 → 选年级 → 才出专业 → 选专业 → 才出班级。
 * 前面没选完，后面的下拉就是空的（不给「全部」）。
 *
 * **不做校区这一级**：学校目前只有一个校区（本校区），上游学院接口
 * 虽然认 `xqh_id`，但选了没有任何收窄效果，放在最前只是白多一次点击。
 *
 * 上游能提供的过滤能力（实测，教师角色）：
 *   `comm_cxJgdmList`（学院） 返回全部学院。
 *   `comm_cxZydmList`（专业） 只认 `jg_id`，**不认 njdm_id** —— 没法按年级收窄。
 *   `comm_cxBjdmList`（班级） 认 `jg_id` + `njdm_id` + `zyh_id`。
 *
 * 年级和专业都不走通用接口，而是**从该学院的班级数据反推**：
 * 班级记录同时带 `njdm_id` 和 `zyh_id`，正好能还原
 *「这个学院有哪些年级」「这个年级开了哪些专业」。
 *
 * 拿不到就返回空数组 —— 级联是辅助，不该拖垮主流程。
 */
export async function fetchGradeCascade(
  client: JwClient,
  input: {
    /** 校区。保留入参是为了接口向后兼容，当前不参与筛选。 */
    campus: string
    college: string
    grade: string
    major: string
    /**
     * 是否额外从成绩数据里补出毕业班。
     *
     * 默认 false：补全要 12~16 秒（上游 COUNT 全表扫描，和页长无关）。
     */
    includeGraduated?: boolean
  },
): Promise<GradeCascade> {
  const referer = 'https://jw.shzvce.cn:6081/jwglxt/cxxscj/cxxscj_cxXScjIndex.html?gnmkdm=N309003&layout=default'
  const headers = { 'X-Requested-With': 'XMLHttpRequest' }
  /** 打一次上游接口；任何失败都当空数组，不影响其它级。 */
  const query = async (path: string, params: Record<string, string>): Promise<unknown[]> => {
    const search = new URLSearchParams({ ...params, _: String(Date.now()), gnmkdm: 'N309003' })
    try {
      return await client.requestJson<unknown[]>(`/jwglxt/xtgl/${path}?${search.toString()}`, { headers, referer })
    } catch {
      return []
    }
  }

  const colleges: GradeOption[] = []
  const grades: GradeOption[] = []
  const majors: GradeOption[] = []
  const classes: GradeOption[] = []

  /*
   * 第 1 级：学院。
   *
   * 不设校区这一级 —— 学校只有一个校区，上游学院接口虽认 xqh_id，
   * 但选了没有任何收窄效果，放在最前面只是白多一次点击。
   * `input.campus` 仍然接收（接口向后兼容），但不参与判断。
   *
   * **过滤掉没有班级的单位**：上游 `comm_cxJgdmList` 返回 26 个组织，
   * 其中 19 个是行政部门（党委办公室、财务处、图书馆、团委…），
   * 根本不带班。放进下拉框只会让人白选一遍再发现是空的。
   *
   * 做法：先拿学院列表，再拉一次不带 jg_id 的班级列表（教师角色能拿到
   * 全校班级），用班级数据里出现过的 jg_id 反推「真正带班的学院」。
   * 两趟都是 100~300ms，比让用户逐个试快得多。
   */
  const rawColleges = await query('comm_cxJgdmList.html', {})
  const allClasses = await query('comm_cxBjdmList.html', {})
  const teachingColleges = new Set<string>()
  // 班级记录里带了 jg_id，据此判断哪个学院真的开班
  for (const item of allClasses) {
    const record = item as Record<string, unknown>
    const jg = text(record.jg_id)
    if (jg !== '') teachingColleges.add(jg)
  }
  for (const item of rawColleges) {
    const record = item as Record<string, unknown>
    const value = text(record.jg_id)
    const label = text(record.jgmc)
    if (value === '' || label === '') continue
    /*
     * 有班级数据时只保留带班的学院；万一拿不到班级数据（接口异常），
     * teachingColleges 会是空的，那就全部保留，不让下拉框变空。
     */
    if (teachingColleges.size > 0 && !teachingColleges.has(value)) continue
    colleges.push({ value, label })
  }
  colleges.sort((a, b) => a.label.localeCompare(b.label, 'zh-Hans-CN'))
  if (input.college === '') return { colleges, grades, majors, classes }

  /*
   * 第 2 级：年级 —— 从该学院的班级数据里反推。
   *
   * 顺便把「该学院全部班级」拿到手，第 4 级按年级/专业筛的时候直接用，
   * 不用再打一次接口。
   */
  const collegeClasses = await query('comm_cxBjdmList.html', { jg_id: input.college })
  const seenGrade = new Set<string>()
  for (const item of collegeClasses) {
    const record = item as Record<string, unknown>
    const value = text(record.njdm_id)
    const label = text(record.njmc) !== '' ? text(record.njmc) : value
    if (value === '' || seenGrade.has(value)) continue
    seenGrade.add(value)
    grades.push({ value, label })
  }
  // 年级新的在前
  grades.sort((a, b) => b.value.localeCompare(a.value))
  if (input.grade === '') return { colleges, grades, majors, classes }

  /*
   * 第 3 级：专业 —— **按年级收窄**。
   *
   * 上游专业接口 `comm_cxZydmList` 只认 jg_id、不认 njdm_id（实测传年级
   * 返回数量完全一样），所以不能靠它做「年级影响专业」。
   *
   * 改从**该学院的班级数据**里按 njdm_id 过滤，再取 zyh_id 去重：
   * 班级记录同时带 njdm_id 和 zyh_id，正好能还原「这个年级开了哪些专业」。
   *
   * 实测（学院 2007）：
   *   全部专业        → 12 个
   *   2023 级涉及专业  → 7 个   ← 这才是年级收窄后的正确范围
   *   2022 级涉及专业  → 1 个
   *
   * 同时用专业接口补上「有专业但没班级」的情况（比如新建专业还没招生），
   * 但它只在完全找不到时兜底，不参与年级过滤。
   */
  const seenMajor = new Set<string>()
  for (const item of collegeClasses) {
    const record = item as Record<string, unknown>
    if (text(record.njdm_id) !== input.grade) continue
    const value = text(record.zyh_id)
    const label = text(record.zymc)
    if (value === '' || label === '' || seenMajor.has(value)) continue
    seenMajor.add(value)
    majors.push({ value, label })
  }
  /*
   * 兜底：该年级在班级数据里一个专业都没有时（罕见），
   * 退回专业接口给全院专业，至少不让下拉空着。
   */
  if (majors.length === 0) {
    for (const item of await query('comm_cxZydmList.html', { jg_id: input.college })) {
      const record = item as Record<string, unknown>
      const value = text(record.zyh_id)
      const label = text(record.zymc)
      if (value !== '' && label !== '') majors.push({ value, label })
    }
  }
  majors.sort((a, b) => a.label.localeCompare(b.label, 'zh-Hans-CN'))

  /*
   * 第 4 级：班级 —— 从已拿到的学院班级列表里筛，不再打接口。
   *
   * 需求：**专业和班级都可以是「全部」**，所以：
   *   - 年级**必选**，班级必须属于这个年级
   *   - 专业选了就按专业过滤；专业留空（= 全部）就列出该年级的**所有班**
   *
   * 这样「学院 + 年级」选完就能查到一个年级的全部成绩，
   * 不必非得再选专业和班级。
   */
  if (input.grade === '') return { colleges, grades, majors, classes }

  const known = new Set<string>()
  for (const item of collegeClasses) {
    const record = item as Record<string, unknown>
    const value = text(record.bh_id)
    const label = text(record.bj)
    if (value === '' || label === '' || known.has(value)) continue
    if (text(record.njdm_id) !== input.grade) continue
    // 专业留空 = 全部，不过滤
    if (input.major !== '' && text(record.zyh_id) !== input.major) continue
    known.add(value)
    classes.push({ value, label })
  }

  /*
   * 补上「成绩里出现过、但班级接口不返回」的班级（主要是毕业班）。
   *
   * 上游 `comm_cxBjdmList` 刻意排除了毕业班。这一步极贵
   *（实测 12~16 秒，瓶颈是上游 COUNT 全表扫描），所以默认关闭，
   * 由调用方显式要求时才做。
   */
  const FILL_PAGE_SIZE = 100
  if (input.includeGraduated === true) {
    try {
      const payload = await client.requestJson<{ items?: { bh_id?: string; bj?: string }[] }>(
        '/jwglxt/cxxscj/cxxscj_cxXScjIndex.html?doType=query&gnmkdm=N309003',
        {
          method: 'POST',
          data: gradeQueryParams(
            {
              ...EMPTY_GRADE_FILTER,
              college: input.college,
              grade: input.grade,
              major: input.major,
              // 只为凑班级列表，别把「只看挂科」带进去
              failingOnly: false,
            },
            1,
            FILL_PAGE_SIZE,
          ),
          referer,
        },
      )
      for (const row of payload.items ?? []) {
        const value = text(row.bh_id)
        const label = text(row.bj)
        if (value === '' || label === '' || known.has(value)) continue
        known.add(value)
        classes.push({ value, label })
      }
    } catch {
      // 补全失败就用接口结果，不影响主流程
    }
  }
  // 按班级名排序，避免顺序看起来随机
  classes.sort((a, b) => a.label.localeCompare(b.label, 'zh-Hans-CN'))
  return { colleges, grades, majors, classes }
}
