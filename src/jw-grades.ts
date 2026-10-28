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
 * 实测：一次请求 100 条上限，全量 2893 条要 29 次。
 * 所以界面**只做按需查询**：用户不填条件时只取第一页并提示加条件。
 */
import type { JwClient } from './jw-client.ts'

/** 成绩记录（只保留界面要用的字段）。 */
export type GradeRow = {
  /** 学号。 */
  studentNo: string
  /** 姓名。 */
  name: string
  /**
   * 性别：男 / 女 / ''（推断不出来时为空）。
   *
   * 接口**不返回性别**（42 个字段里没有 xb）。这里按身份证号第 17 位推断：
   * 奇数为男、偶数为女。这是唯一可靠的来源，界面会注明是推断值。
   */
  gender: string
  /** 班级名称，如「电商高23班」。 */
  className: string
  /** 专业名称。 */
  major: string
  /** 年级，如「2023」。 */
  grade: string
  /** 课程名称。 */
  course: string
  /** 学分。 */
  credit: string
  /** 最高成绩。 */
  bestScore: string
  /** 绩点。 */
  gpa: string
  /** 是否作废：是 / 否。 */
  voided: string
  /** 学年，如「2021-2022」。 */
  year: string
  /** 学期，如「2」。 */
  term: string
  /** 课程性质，如「专业选修」。 */
  courseType: string
  /** 考试性质，如「正常考试」。 */
  examType: string
  /** 是否学位课。 */
  degreeCourse: string
}

/** 查询条件。空串表示不限。 */
export type GradeFilter = {
  /** 学号（精确）。 */
  studentNo: string
  /** 姓名。 */
  name: string
  /** 课程名称。 */
  course: string
  /**
   * 学年学期区间：6 位「年+学期」，如 202612 表示 2021-2022 第 2 学期。
   * 起止都填才生效；只填一个按单边处理。
   */
  termFrom: string
  termTo: string
  /** 学院 id，如 2007。 */
  college: string
  /** 年级，如 2023。 */
  grade: string
  /** 考试性质：zk=正考 / zbkzd=正补考 / zdz=最大值。 */
  examType: string
}

export const EMPTY_GRADE_FILTER: GradeFilter = {
  studentNo: '', name: '', course: '', termFrom: '', termTo: '',
  college: '', grade: '', examType: 'zk',
}

/** 分页结果。 */
export type GradePage = {
  rows: GradeRow[]
  /** 命中总条数（服务端给的 totalCount）。 */
  total: number
  /** 总页数。 */
  totalPage: number
  /** 当前页。 */
  pageNum: number
  /** 每页条数。 */
  pageSize: number
}

/** 服务端返回的一条原始记录（只列出用到的字段）。 */
type RawGrade = {
  xh?: string
  xm?: string
  bj?: string
  zymc?: string
  njmc?: string
  kcmc?: string
  xf?: string
  zgcj?: string | number
  zgbfzcj?: string | number
  jd?: string
  zfztmc?: string
  xnmmc?: string
  xqmmc?: string
  kcxzmc?: string
  cjxzm?: string
  sfxwkc?: string
  zjhm?: string
}

type RawPayload = {
  items?: RawGrade[]
  totalCount?: number
  totalPage?: number
  currentPage?: number
}

/**
 * 从身份证号推断性别。
 *
 * 18 位身份证第 17 位：奇数为男、偶数为女。
 * 15 位老身份证第 15 位同理（这里只处理 18 位，其余返回空串）。
 * 推断不出来就返回空串，**不猜** —— 性别显示错比不显示更尴尬。
 */
export function genderFromIdCard(id: string): string {
  const text = id.trim()
  if (text.length !== 18) return ''
  const digit = text[17]
  // 末位可能是 X（校验位），第 17 位必须是数字
  const flag = Number(text[16])
  if (!Number.isInteger(flag)) return ''
  // 顺手校验末位是不是合法的（数字或 X/x），不合法说明这不是身份证号
  if (!/[0-9Xx]/.test(digit ?? '')) return ''
  return flag % 2 === 1 ? '男' : '女'
}

/** 把服务端一条记录转成界面用的结构。 */
export function toGradeRow(raw: RawGrade): GradeRow {
  // 成绩优先取「最高成绩」zgcj，没有则回落到百分制 zgbfzcj
  const best = raw.zgcj !== undefined && raw.zgcj !== '' ? String(raw.zgcj) : (raw.zgbfzcj !== undefined ? String(raw.zgbfzcj) : '')
  return {
    studentNo: raw.xh ?? '',
    name: raw.xm ?? '',
    gender: genderFromIdCard(raw.zjhm ?? ''),
    className: raw.bj ?? '',
    major: raw.zymc ?? '',
    grade: raw.njmc ?? '',
    course: raw.kcmc ?? '',
    credit: raw.xf ?? '',
    bestScore: best,
    gpa: raw.jd ?? '',
    voided: raw.zfztmc ?? '',
    year: raw.xnmmc ?? '',
    term: raw.xqmmc ?? '',
    courseType: raw.kcxzmc ?? '',
    examType: raw.cjxzm ?? '',
    degreeCourse: raw.sfxwkc ?? '',
  }
}

/** 单页上限：实测 showCount=100 可用。 */
export const GRADE_PAGE_SIZE = 100

/**
 * 查一页成绩。
 *
 * 参数名必须与学校前端 `paramMap()` 完全一致 —— 少一个都可能返回
 * 「系统运行异常」，实测确实如此，所以这里把整套字段都带上。
 */
export async function fetchGradePage(
  client: JwClient,
  filter: GradeFilter,
  pageNum: number,
): Promise<GradePage> {
  const data: Record<string, string> = {
    xnxq_s: filter.termFrom, xnxq_e: filter.termTo,
    xqh_id: '', jg_id: filter.college, xb_id: '', kkxb_id: '', zyh_id: '',
    njdm_id: filter.grade, bh_id: '', sydm: '',
    xh: filter.studentNo, xm: filter.name,
    tjgx: '0', zfzt: '0', xjzt: '', zczt: '', sfzx: '', cjbj: '',
    kcmc: filter.course, kch: '', cjbz: '', kcxzarr: '', kclbarr: '',
    xslbdm: '', jsxm: '', xjztdm: '', xz: '', cxfkxskz: '0', sfxscx: '1',
    cjxzm: filter.examType, tjcjks: '', tjcjjs: '', xsbj: '', kkbm_id: '',
    khfsdm: '', zyfx_id: '', sfbys: '', bynf: '', kch1: '', kcgsarr: '',
    lbj: '01', rbj: '01', sfztjxwk: '', pyccdm: '',
    _search: 'false', nd: String(Date.now()),
    'queryModel.showCount': String(GRADE_PAGE_SIZE),
    'queryModel.currentPage': String(pageNum),
    /*
     * sortName 用**单个空格**表示「不排序」。
     *
     * 这里刻意不用 jqGrid 原样的 `+`：我们的 encodeForm 遵守标准，
     * 会把 `+` 编成 `%2B`，而服务端认 `+` 不认 `%2B`（实测 `%2B`
     * 直接返回「系统运行异常」错误页）。
     *
     * 空格经标准编码变成 `%20`，服务端同样当成「不排序」，实测正常。
     * 之所以不再改 encodeForm 去迁就 `+` —— 那个改动会把 RSA 密文里的
     * `+` 变成空格，直接导致登录失败（已踩过）。
     */
    'queryModel.sortName': ' ',
    'queryModel.sortOrder': 'asc',
    time: '0',
  }
  const payload = await client.requestJson<RawPayload>(
    '/jwglxt/cxxscj/cxxscj_cxXscjIndex.html?doType=query&gnmkdm=N309003',
    {
      method: 'POST',
      data,
      referer: 'https://jw.shzvce.cn:6081/jwglxt/cxxscj/cxxscj_cxXscjIndex.html?gnmkdm=N309003&layout=default',
    },
  )
  const items = payload.items ?? []
  return {
    rows: items.map(toGradeRow),
    total: payload.totalCount ?? items.length,
    totalPage: payload.totalPage ?? 1,
    pageNum: payload.currentPage ?? pageNum,
    pageSize: GRADE_PAGE_SIZE,
  }
}
