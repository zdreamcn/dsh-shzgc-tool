/**
 * 在校证明：填 Word 模板。
 *
 * ## 这段代码的来历
 *
 * 原本是后端 `app/certificate.py`（461 行）。搬到插件这一侧是因为
 * 「开证明」是纯本地文件操作 —— 老师选好学生、当场生成、直接打印或
 * 另存 PDF，不需要服务器。
 *
 * ## ⚠️ 和原来的一个重要区别
 *
 * 原版会顺便用 LibreOffice 转 PDF。**这一版只出 .docx** ——
 * 老师电脑上多半没装 LibreOffice，转了也是失败（用户确认：出 docx 就行）。
 *
 * ## 模板
 *
 *     附件1-新生在学证明.docx            （新生版）
 *     附件1· 在学证明 - 老生新版.docx    （老生版）
 *
 * 新生版有「录取年/录取月」，老生版有「入学年级」。
 *
 * ## 核心约束：**不动模板格式、只替换文字**
 *
 * 学校那份是正式公文，排版不能变。所以只改 `<w:t>` 的文字，
 * `w:rPr`（字体/字号/下划线）一个字都不碰。
 */

import JSZip from 'jszip'
import { XMLParser, XMLBuilder } from 'fast-xml-parser'

import {
  collectNodes, childrenOf, nodeName, textOfT, setTextOfT,
} from './ooxml.ts'

/* ---------------- 占位符 → 字段 ---------------- */

/**
 * 占位符 → 取哪个字段。键是**去掉花括号和 @** 后的原文。
 *
 * 注意：新生版写的是 `{学生身份证}`（没包 @），老生版是 `{@学生身份证@}`。
 * 两种写法都要能匹配 —— 见 {@link placeholderPattern}。
 */
export const PLACEHOLDER_FIELDS: Readonly<Record<string, string>> = Object.freeze({
  学生姓名: 'name',
  学生性别: 'gender',
  学生民族: 'nation',
  学生身份证: 'id_card',
  学号: 'student_no',
  二级学院: 'college',
  二级学院名称: 'college',
  专业: 'major',
  学制: 'school_length',
  入学年级: 'enroll_year',
  录取年: 'enroll_year',
  录取月: 'enroll_month_num',
  证明日期: 'cert_date',
})

/** 只有「在校」能开在校证明（用户明确要求）。 */
export const ALLOWED_ENROLL_STATUS: ReadonlySet<string> = new Set(['在校'])

/**
 * 视为「没填」的值。
 *
 * ## 为什么不是一个简单的 `=== ''`
 *
 * 实际数据里有各种「看起来填了、其实等于没填」的值：
 *   · Excel 导入时把字符串 "None"/"null" 写进库（程序 bug 的产物）
 *   · 老师拿「无」「暂无」「-」当占位
 *   · 民族一栏点「未识别」（用户明确要求按空处理）
 *   · 数字 0 —— 用户要求算空（姓名/学号是 0 本来就是脏数据）
 *
 * 统一在**去掉首尾空白、转小写**之后比对。
 */
export const NULL_LIKE_VALUES: ReadonlySet<string> = new Set([
  '', '未识别', '无', '暂无', '无数据', '待定',
  'null', 'none', 'nil', 'undefined',
  '-', '--', '—', '——', '/', '\\',
  '0',
])

/** 每个字段对外的中文名（报错时用）。 */
export const FIELD_LABELS: Readonly<Record<string, string>> = Object.freeze({
  name: '姓名',
  gender: '性别',
  nation: '民族',
  id_card: '身份证号',
  student_no: '学号',
  college: '二级学院',
  major: '专业',
  school_length: '学制',
  enroll_year: '入学年级',
  enroll_month_num: '录取年月',
})

/**
 * 每种模板**用到**哪些占位符 —— 只查用到的，不查多余的。
 *
 * 新生版没有「录取年月」，老生版没有「入学年级」。
 * 把两者混在一起查会误报「缺少录取年月」。
 */
export const TEMPLATE_REQUIRED_FIELDS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  freshman: [
    'name', 'gender', 'nation', 'id_card', 'student_no',
    'college', 'major', 'school_length', 'enroll_year',
  ],
  senior: [
    'name', 'gender', 'nation', 'id_card', 'student_no',
    'college', 'major', 'school_length', 'enroll_month_num',
  ],
})

/* ---------------- 工具 ---------------- */

/** 括号里只写「五」/「五年」/「5」的，是五年制的内部简写。 */
const FIVE_YEAR_PATTERN = /[(（]\s*(?:五|五年|5)\s*[)）]/

/** 匹配中英文括号及其内容。 */
const BRACKET_PATTERN = /[(（][^)）]*[)）]/g

/**
 * 这个值算不算「没填」。
 *
 * 覆盖：`null`、`undefined`、空串、纯空格（含全角）、
 * 「未识别」/「无」/「暂无」/「-」/「0」等占位值。
 */
export function isBlank(value: unknown): boolean {
  if (value === null || value === undefined) return true
  const text = String(value).trim()
  if (text === '') return true
  // 全角空格、制表符、换行之类 trim 处理不干净的也当作空
  if (text.replace(/\u3000/g, '').trim() === '') return true
  return NULL_LIKE_VALUES.has(text.toLowerCase())
}

/**
 * 去掉专业名里**内部备注**的括号内容，得到对外用的标准专业名。
 *
 * ## 为什么要去
 *
 * 学校内部为了区分办学形式，专业名后面会带备注：
 *
 *     大数据技术(黄冈教育)        ← 校企合作
 *     汽车制造与试验技术(五)       ← 五年制
 *
 * 这些是**内部管理用的**，不该印在正式公文上。对外（办贷款、征兵、
 * 签证）认的是教育部的标准专业名。
 *
 * ## 「五」（五年制）的信息会不会丢
 *
 * 不会 —— 学制是**单独的字段**（`schoolLength`），模板里写的是
 * 「｛@学制@｝ 年」，会印成「5 年」。专业名里不用再重复。
 */
export function cleanMajorName(major: string): string {
  return major.replace(BRACKET_PATTERN, '').trim()
}

/* ---------------- 学生 ---------------- */

/** 生成证明用到的字段。 */
export type CertificateStudent = {
  name: string
  gender: string
  nation: string
  idCard: string
  studentNo: string
  college: string
  major: string
  schoolLength: string
  enrollYear: string
  enrollMonth: string
  /** 学籍状态原文。**不印在证明上**，只用来判断能不能开。 */
  enrollStatus: string
  /**
   * 辅导员姓名。
   *
   * 证明正文不用它，但「学籍专用章使用申请表」要填辅导员，
   * 所以从学生记录里一并取出来（宿舍门牌也用同一个字段）。
   */
  counselor: string
}

/** 从任意对象取字段（支持 camelCase 和 snake_case）。 */
export function studentFromRow(row: Record<string, unknown>): CertificateStudent {
  const get = (...keys: string[]): string => {
    for (const key of keys) {
      const value = row[key]
      if (value !== null && value !== undefined && String(value).trim() !== '') {
        return String(value).trim()
      }
    }
    return ''
  }
  return {
    name: get('name'),
    gender: get('gender'),
    nation: get('nation'),
    idCard: get('id_card', 'idCard'),
    studentNo: get('student_no', 'studentNo'),
    college: get('college'),
    major: get('major'),
    schoolLength: get('school_length', 'schoolLength'),
    enrollYear: get('enroll_year', 'enrollYear'),
    enrollMonth: get('enroll_month', 'enrollMonth'),
    enrollStatus: get('enroll_status', 'enrollStatus'),
    counselor: get('counselor', 'counselorName', 'counselor_name'),
  }
}

/**
 * 取占位符对应的值。
 *
 * ## 三个「去掉后缀」的坑
 *
 * · 学制：库里存「2年」「3年」，模板写「｛@学制@｝ 年」——
 *   不去掉末尾的「年」会印成「2年 年」
 * · 入学年级：库里存「2022级」，模板写「｛@入学年级@｝ 级」——
 *   不去掉会印成「2022级 级」
 * · 录取月：库里存「2024-09」，模板写「｛@录取月@｝ 月」——
 *   要取 9 不是 09
 */
export function valueFor(
  student: CertificateStudent,
  field: string,
  certDate: Date,
): string {
  if (field === 'cert_date') {
    return `${certDate.getFullYear()}年${certDate.getMonth() + 1}月${certDate.getDate()}日`
  }

  if (field === 'school_length') {
    const length = student.schoolLength.replace(/年$/, '').trim()
    // 「(五)」是五年制的内部简写，只在学制为空时兜底
    if (length === '' && FIVE_YEAR_PATTERN.test(student.major)) return '5'
    return length
  }

  if (field === 'enroll_year') {
    return student.enrollYear.replace(/级$/, '').trim()
  }

  if (field === 'enroll_month_num') {
    if (student.enrollMonth.includes('-')) {
      const month = student.enrollMonth.split('-').slice(1).join('-')
      return month.replace(/^0+/, '') || month
    }
    return student.enrollMonth
  }

  if (field === 'major') {
    return cleanMajorName(student.major)
  }

  /*
   * 剩下的字段直接用。
   *
   * ⚠️ `PLACEHOLDER_FIELDS` 里用的是 **snake_case**（`id_card`、
   * `student_no`），而 `CertificateStudent` 的属性是 camelCase
   *（`idCard`、`studentNo`）。这里要做一次映射 —— 直接
   * `student[field]` 取不到值（踩过：身份证号印成空白）。
   */
  const FIELD_TO_PROPERTY: Record<string, keyof CertificateStudent> = {
    name: 'name',
    gender: 'gender',
    nation: 'nation',
    id_card: 'idCard',
    student_no: 'studentNo',
    college: 'college',
  }
  const property = FIELD_TO_PROPERTY[field]
  if (property === undefined) return ''
  return student[property] ?? ''
}

/* ---------------- 校验 ---------------- */

/** 某个学生为什么不能开证明。 */
export type StudentProblem = {
  studentNo: string
  name: string
  /** 学籍状态不对时的原文（空 = 状态没问题）。 */
  status: string
  /** 缺哪些字段（中文名）。 */
  missing: string[]
}

/** 转成给老师看的几句人话。 */
export function problemMessages(problem: StudentProblem): string[] {
  const lines: string[] = []
  if (problem.status !== '') {
    if (isBlank(problem.status)) {
      lines.push('学籍状态是空的')
    } else {
      lines.push(`学籍状态是「${problem.status}」，只有「在校」才能开在校证明`)
    }
  }
  if (problem.missing.length > 0) {
    lines.push(`缺少：${problem.missing.join('、')}`)
  }
  return lines
}

/**
 * 单个学生能不能开这份证明。能开返回 `undefined`。
 *
 * @param template `freshman` 或 `senior`
 */
export function checkStudent(
  student: CertificateStudent,
  template: 'freshman' | 'senior',
  certDate: Date,
): StudentProblem | undefined {
  const problem: StudentProblem = {
    studentNo: student.studentNo,
    name: student.name,
    status: '',
    missing: [],
  }
  let ok = true

  // ① 学籍状态：只有「在校」
  const status = student.enrollStatus.trim()
  if (isBlank(status) || !ALLOWED_ENROLL_STATUS.has(status)) {
    problem.status = isBlank(status) ? '' : status
    ok = false
  }

  // ② 必填字段：只查这个模板用到的
  for (const field of TEMPLATE_REQUIRED_FIELDS[template] ?? []) {
    if (isBlank(valueFor(student, field, certDate))) {
      problem.missing.push(FIELD_LABELS[field] ?? field)
      ok = false
    }
  }

  return ok ? undefined : problem
}

/* ---------------- 占位符匹配 ---------------- */

/**
 * 找模板里的占位符。
 *
 * 两种写法都要认：
 *   · `{@学生姓名@}`（老生版）
 *   · `{学生姓名}`（新生版）
 */
export function placeholderPattern(): RegExp {
  return /\{@?([^{}@]{1,20})@?\}/g
}

/* ---------------- 填充 ---------------- */

/**
 * 替换一个段落里的所有占位符。
 *
 * ## 为什么要按「整段文字」定位
 *
 * 占位符可能被拆成多个 run（老生版里 `{@学生身份证@}` 就是 5 个）。
 * 按单个 run 匹配会漏掉。
 *
 * 做法：
 *   1. 把整段所有 run 的文字拼起来，得到 `full`
 *   2. 在 `full` 里找占位符，算出它在**字符层面**的 [start, end)
 *   3. 把 [start, end) 映射回 run 区间
 *   4. 把替换值写进区间第一个 run（格式跟着它），其余 run 的文字删掉对应部分
 *
 * @returns 替换了几处
 */
export function replaceInParagraph(
  paragraph: Record<string, unknown>,
  replacements: ReadonlyMap<string, string>,
): number {
  /*
   * ⚠️ **必须把整段文字拼起来找**，不能按 run 分组。
   *
   * 在校证明模板里 `{@学生身份证@}` 被 Word 拆成了 5 个 `w:t`：
   *
   *     [14] "{"
   *     [15] "@"
   *     [16] "学生身份证"
   *     [17] "@"
   *     [18] "}"
   *
   * 按 run 分组永远拼不出完整占位符，这一格就填不上（踩过：
   * 身份证号印成空白，其他字段都正常）。
   *
   * 做法：
   *   1. 把整段所有 `w:t`（跳过文本框里的）拼成一条长串
   *   2. 每轮找**最靠后**的一个占位符，改完重新拼再找下一个
   *   3. 替换值写进**第一个被覆盖的 `w:t`**（字体字号跟着它走），
   *      其余被覆盖的节点只删掉属于自己那部分文字
   */
  const textNodes = collectNodes(childrenOf(paragraph), node => nodeName(node) === 'w:t')
    .filter(item => item.ancestors.every(ancestor => {
      const name = nodeName(ancestor)
      return name !== 'w:drawing' && name !== 'w:pict'
    }))
    .map(item => item.node)
  if (textNodes.length === 0) return 0

  let hits = 0
  for (let guard = 0; guard < 300; guard += 1) {
    const texts = textNodes.map(node => textOfT(node))
    const full = texts.join('')
    if (!full.includes('{')) break

    // 每轮只处理最靠后的一处
    let best: { start: number; end: number; value: string } | undefined
    for (const [placeholder, value] of replacements) {
      const at = full.lastIndexOf(placeholder)
      if (at < 0) continue
      if (best === undefined || at > best.start) {
        best = { start: at, end: at + placeholder.length, value }
      }
    }
    if (best === undefined) break

    // 每个 w:t 在整段里的区间
    const spans: [number, number][] = []
    let cursor = 0
    for (const text of texts) {
      spans.push([cursor, cursor + text.length])
      cursor += text.length
    }

    let written = false
    for (let i = 0; i < textNodes.length; i += 1) {
      const [spanStart, spanEnd] = spans[i]!
      if (spanEnd <= best.start || spanStart >= best.end) continue
      const localStart = Math.max(0, best.start - spanStart)
      const localEnd = Math.min(texts[i]!.length, best.end - spanStart)
      const before = texts[i]!.slice(0, localStart)
      const after = texts[i]!.slice(localEnd)
      setTextOfT(textNodes[i]!, written ? before + after : before + best.value + after)
      written = true
    }
    hits += 1
  }

  return hits
}

/**
 * 把占位符填进文档。
 *
 * @param body           `w:body` 节点
 * @param student        学生
 * @param certDate       证明日期
 * @returns 替换了几处
 */
export function fillDocument(
  body: Record<string, unknown>,
  student: CertificateStudent,
  certDate: Date,
): number {
  // 拼出「占位符原文 → 值」的映射，两种写法都放进去
  const replacements = new Map<string, string>()
  for (const [label, field] of Object.entries(PLACEHOLDER_FIELDS)) {
    const value = valueFor(student, field, certDate)
    replacements.set(`{@${label}@}`, value)
    replacements.set(`{${label}}`, value)
  }

  let total = 0
  for (const item of collectNodes([body], node => nodeName(node) === 'w:p')) {
    total += replaceInParagraph(item.node, replacements)
  }
  return total
}


/* ---------------- 主函数 ---------------- */

/** 模板文件名。 */
export const TEMPLATE_FILES: Readonly<Record<'freshman' | 'senior', string>> = Object.freeze({
  freshman: '附件1-新生在学证明.docx',
  senior: '附件1· 在学证明 - 老生新版.docx',
})

/** 要生成的学生 + 模板类型。 */
export type CertificateJob = {
  student: CertificateStudent
  template: 'freshman' | 'senior'
}

/**
 * 生成在校证明 docx。
 *
 * ## 只出 .docx，不转 PDF
 *
 * 原版用 LibreOffice 转 PDF，但老师电脑上多半没装 —— 转了也是失败。
 * 用户确认「出 docx 就行」，老师自己打印或另存 PDF。
 *
 * ## 一次生成多个学生
 *
 * 每个学生生成一份独立的 .docx（不是合并成一个）。
 * 这样老师可以逐个打印，也不会因为某个学生出错影响其他人。
 *
 * @param jobs         要生成的任务
 * @param readTemplate 读模板文件的函数（文件名 → 字节）
 * @returns 每个学生的 docx 字节
 */
export async function buildCertificates(
  jobs: readonly CertificateJob[],
  readTemplate: (fileName: string) => Promise<Uint8Array> | Uint8Array,
  certDate: Date = new Date(),
): Promise<{ name: string; data: Buffer }[]> {
  /*
   * ## 所有学生合成**一个** Word
   *
   * 用户要求：「批量生成，应该是一个 word」。
   *
   * 每名学生占一页 —— 靠 `<w:br w:type="page"/>` 分页，
   * 不是「每人一份文件」。老师打印时一次就能出全部，
   * 不用一个个打开。
   */
  if (jobs.length === 0) throw new Error('没有要生成的学生。')

  // 按模板类型分组（新生版 / 老生版不能混在一份文档里）
  const groups = new Map<'freshman' | 'senior', CertificateStudent[]>()
  for (const job of jobs) {
    const list = groups.get(job.template) ?? []
    list.push(job.student)
    groups.set(job.template, list)
  }

  const results: { name: string; data: Buffer }[] = []

  for (const [template, students] of groups) {
    const fileName = TEMPLATE_FILES[template]
    const templateData = await readTemplate(fileName)
    const data = await fillMany(templateData, students, certDate)

    const label = template === 'freshman' ? '新生在学证明' : '在校证明'
    const suffix = students.length === 1
      ? `-${students[0]!.name}`
      : `-${students.length}人`
    results.push({ name: `${label}${suffix}.docx`, data })
  }

  return results
}

/**
 * 把多个学生填进**一份**模板，每人一页。
 *
 * ## 做法
 *
 * ① 解压模板、解析成对象树
 * ② 把 `w:body` 的内容深拷贝 N 份（`w:sectPr` 只留最后一份）
 * ③ 每份填一个学生
 * ④ 在相邻两份之间插一个分页符
 * ⑤ 拼回一个 body，序列化、打包
 *
 * ## 分页符长什么样
 *
 *     <w:p><w:r><w:br w:type="page"/></w:r></w:p>
 *
 * 一个**空段落**里放一个 `<w:br w:type="page"/>`。
 * 不能用 `<w:lastRenderedPageBreak/>`（那是渲染产物，Word 会忽略）。
 */
async function fillMany(
  template: Uint8Array,
  students: readonly CertificateStudent[],
  certDate: Date,
): Promise<Buffer> {
  const zip = await JSZip.loadAsync(template)
  const docFile = zip.file('word/document.xml')
  if (docFile === null) throw new Error('模板里没有 word/document.xml')
  const xml = await docFile.async('string')

  const parser = new XMLParser({
    preserveOrder: true,
    ignoreAttributes: false,
    attributeNamePrefix: '@_',
    textNodeName: '#text',
    trimValues: false,
    processEntities: false,
    allowBooleanAttributes: true,
  })
  const builder = new XMLBuilder({
    preserveOrder: true,
    ignoreAttributes: false,
    attributeNamePrefix: '@_',
    textNodeName: '#text',
    suppressEmptyNode: true,
    format: false,
  })

  const tree = parser.parse(xml) as Record<string, unknown>[]
  const bodyFound = collectNodes(tree, node => nodeName(node) === 'w:body')
  const body = bodyFound[0]?.node
  if (body === undefined) throw new Error('模板里没有 w:body')

  const bodyChildren = childrenOf(body)
  // `w:sectPr` 是页面设置，只应该有一份（放最后）
  const sections = bodyChildren.filter(child => nodeName(child) === 'w:sectPr')
  const content = bodyChildren.filter(child => nodeName(child) !== 'w:sectPr')

  if (content.length === 0) throw new Error('模板内容为空。')

  const merged: Record<string, unknown>[] = []
  students.forEach((student, index) => {
    /*
     * ⚠️ **每一页都要独立深拷贝**，包括第一页。
     *
     * 之前第一页直接用 `content`（原引用），第二页才深拷贝 ——
     * 结果第二页拷的是「已经填过第一个学生」的内容，
     * 占位符早被替换掉了，第二个学生的信息填不进去
     *（踩过：3 个学生只生成了 1 个人的内容）。
     */
    const copy = content.map(child => cloneRaw(child))

    /*
     * 每页包一个临时 body 再填 —— `fillDocument` 需要从 body 往下遍历。
     * 填完把里面的内容取出来。
     */
    const pageBody: Record<string, unknown> = { 'w:body': copy }
    fillDocument(pageBody, student, certDate)

    merged.push(...copy)

    // 页与页之间插分页符（最后一页不用）
    if (index < students.length - 1) {
      merged.push({ 'w:p': [{ 'w:r': [{ 'w:br': [], ':@': { '@_w:type': 'page' } }] }] })
    }
  })

  // 页面设置放最后
  body['w:body'] = [...merged, ...sections.map(section => cloneRaw(section))]

  zip.file('word/document.xml', builder.build(tree))
  const buffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
  return Buffer.from(buffer)
}

/** 深拷贝一个原始节点。 */
function cloneRaw(node: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(node)) {
    if (Array.isArray(value)) {
      out[key] = value.map(child => (child !== null && typeof child === 'object'
        ? cloneRaw(child as Record<string, unknown>)
        : child))
    } else if (value !== null && typeof value === 'object') {
      out[key] = { ...(value as Record<string, unknown>) }
    } else {
      out[key] = value
    }
  }
  return out
}

/**
 * 批量校验：哪些学生不能开证明。
 *
 * 返回每个有问题的学生 + 原因。空数组表示全部可以开。
 */
export function checkStudents(
  students: readonly { student: CertificateStudent; template: 'freshman' | 'senior' }[],
  certDate: Date = new Date(),
): { student: CertificateStudent; problem: StudentProblem; messages: string[] }[] {
  const out: { student: CertificateStudent; problem: StudentProblem; messages: string[] }[] = []
  for (const item of students) {
    const problem = checkStudent(item.student, item.template, certDate)
    if (problem === undefined) continue
    out.push({
      student: item.student,
      problem,
      messages: problemMessages(problem),
    })
  }
  return out
}
