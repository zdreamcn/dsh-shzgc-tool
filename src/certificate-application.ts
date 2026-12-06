/**
 * 学籍证明申请表（学校「学籍专用章使用申请表」）。
 *
 * ## 它和在校证明的关系
 *
 * 老师开一批在校证明/在学证明，学校要求同时交一张**盖章申请表**：
 * 哪个二级单位、哪天申请、开几份、都有谁、辅导员是谁。
 *
 * 所以导出时是**一次操作出两个文件**：
 *
 *     在校证明-6人.docx        每名学生一页（原有功能）
 *     学籍证明申请表-6人.docx   这一批汇总成一张（本文件）
 *
 * ## 模板
 *
 * `assets/templates/certificate/学籍证明申请表.docx`
 *
 * 原件是 `.doc`（Word 97 格式，jszip 改不了），已用 Word「另存为 .docx」
 * 转成模板；之后再没改过格式。
 *
 * ## 占位符
 *
 *     {@申请盖章二级单位名称@}  学生所属学院（跨学院时取第一个，上层提醒）
 *     {@申请日期@}             生成当天，2026年12月6日
 *     {@在学证明数量@}         本批人数（模板里出现两次）
 *     {@预毕业证明数量@}        **留空** —— 模板那行是未勾选的空框
 *     {@学生姓名@}             名单
 *     {@辅导员姓名@}           辅导员
 *     「经办人签字：」           留白，老师手签
 *
 * ## 名单为什么是「复制段落」而不是「换行拼接」
 *
 * 学校要的格式是**每个学生一行**，每行都带自己的辅导员：
 *
 *     学生姓名：李丹娜，辅导员：古丽尼尕尔·阿迪力江
 *     学生姓名：李 xx，辅导员：古丽尼尕尔·阿迪力江
 *     学生姓名：张 xxx，辅导员：古丽尼尕尔·阿迪力江
 *
 * 所以模板里那一段（`学生姓名：{@学生姓名@}，辅导员：{@辅导员姓名@}`）
 * 要**按学生数复制 N 份**，每份填该学生的姓名和他自己的辅导员 ——
 * 同班同辅导员时看起来是重复，跨班时自然就分开写了。
 *
 * 早先试过「一段里塞所有名字 + \n 换行」，那只适合「学生姓名：张三/李四/王五」
 * 这种没有辅导员的写法，和学校模板对不上（用户明确纠正）。
 */

import JSZip from 'jszip'
import { XMLBuilder, XMLParser } from 'fast-xml-parser'
import {
  childrenOf, collectNodes, nodeName, type RawNode, textOfT,
} from './ooxml.ts'
import { replaceInParagraph, type CertificateStudent } from './certificate.ts'

/** 申请表模板文件名（放在 `assets/templates/certificate/` 下）。 */
export const APPLICATION_TEMPLATE_FILE = '学籍证明申请表.docx'

/** 生成结果。 */
export type ApplicationForm = {
  /** 文件名（不含目录）。 */
  name: string
  data: Buffer
  /**
   * 本批涉及的二级单位。
   *
   * 模板只有一个「二级单位」格，所以只能填第一个。多于一个时
   * 上层要把这件事告诉老师（不然盖章时才发现跨学院）。
   */
  colleges: string[]
  /** 学生里一个辅导员都没填时为 true —— 申请表那格会空着。 */
  missingCounselor: boolean
}

/** 日期格式和证明正文保持一致：2026年12月6日。 */
function formatDate(date: Date): string {
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`
}

/** 去重 + 去空 + 保序。 */
function unique(values: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of values) {
    const value = raw.trim()
    if (value === '' || seen.has(value)) continue
    seen.add(value)
    out.push(value)
  }
  return out
}

/** 深拷贝节点树（fast-xml-parser 的 preserveOrder 结构）。 */
function cloneRaw(node: RawNode): RawNode {
  const out: RawNode = {}
  for (const [key, value] of Object.entries(node)) {
    if (Array.isArray(value)) {
      out[key] = value.map(child => (child !== null && typeof child === 'object'
        ? cloneRaw(child as RawNode)
        : child))
    } else if (value !== null && typeof value === 'object') {
      out[key] = { ...(value as Record<string, unknown>) }
    } else {
      out[key] = value
    }
  }
  return out
}

/** 段落里本层的文字（不进文本框）。 */
function paragraphText(paragraph: RawNode): string {
  return collectNodes(childrenOf(paragraph), node => nodeName(node) === 'w:t')
    .map(item => textOfT(item.node))
    .join('')
}

/**
 * 把「学生姓名：… 辅导员：…」那一段按学生数复制成 N 行。
 *
 * 每份填**该学生自己的**姓名和辅导员 —— 同班同辅导员时看着是重复，
 * 跨班时自然就分开写了（这正是学校要的格式）。
 *
 * @returns 找到并展开了返回 true；模板里没有这一段返回 false
 */
function expandStudentRows(
  body: RawNode,
  students: readonly CertificateStudent[],
): boolean {
  const found = collectNodes([body], node => nodeName(node) === 'w:p')
    .find(item => paragraphText(item.node).includes('{@学生姓名@}'))
  if (found === undefined) return false

  const parent = found.ancestors[found.ancestors.length - 1]
  if (parent === undefined) return false
  const parentName = nodeName(parent)
  if (parentName === undefined) return false
  const container = parent[parentName]
  if (!Array.isArray(container)) return false

  const siblings = container as RawNode[]
  const index = siblings.indexOf(found.node)
  if (index < 0) return false

  const rows = students.map(student => {
    const copy = cloneRaw(found.node)
    replaceInParagraph(copy, new Map<string, string>([
      ['{@学生姓名@}', student.name.trim()],
      ['{@辅导员姓名@}', student.counselor.trim()],
    ]))
    return copy
  })

  /* 用 N 份副本替换原段落 —— 格式全部继承原段落（pPr / rPr） */
  siblings.splice(index, 1, ...rows)
  return true
}

/**
 * 生成一张「学籍专用章使用申请表」。
 *
 * @param students     这一批要开证明的学生（顺序决定名单顺序）
 * @param date         申请日期
 * @param readTemplate 读模板文件的函数（文件名 → 字节）
 */
export async function buildApplicationForm(
  students: readonly CertificateStudent[],
  date: Date,
  readTemplate: (fileName: string) => Promise<Uint8Array> | Uint8Array,
): Promise<ApplicationForm> {
  if (students.length === 0) throw new Error('没有要申请的学生。')

  const template = await readTemplate(APPLICATION_TEMPLATE_FILE)
  const zip = await JSZip.loadAsync(template)
  const docFile = zip.file('word/document.xml')
  if (docFile === null) throw new Error('申请表模板里没有 word/document.xml')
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

  const tree = parser.parse(xml) as RawNode[]
  const body = collectNodes(tree, node => nodeName(node) === 'w:body')[0]?.node
  if (body === undefined) throw new Error('申请表模板里没有 w:body')

  const colleges = unique(students.map(item => item.college))
  const counselors = unique(students.map(item => item.counselor))

  /*
   * 先展开名单（每名学生一行、带自己的辅导员），再填其余字段。
   *
   * 顺序不能反：展开时要用 `{@学生姓名@}` / `{@辅导员姓名@}` 两个占位符
   * 定位和填充；先把它们填掉的话，副本里就没有可填的位置了。
   */
  expandStudentRows(body, students)

  const replacements = new Map<string, string>([
    ['{@申请盖章二级单位名称@}', colleges[0] ?? ''],
    ['{@申请日期@}', formatDate(date)],
    ['{@在学证明数量@}', String(students.length)],
    /* 模板里那行是未勾选的空框，留空让老师需要时手写 */
    ['{@预毕业证明数量@}', ''],
  ])

  for (const item of collectNodes([body], node => nodeName(node) === 'w:p')) {
    replaceInParagraph(item.node, replacements)
  }

  zip.file('word/document.xml', builder.build(tree))
  const buffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })

  return {
    name: `学籍证明申请表-${String(students.length)}人.docx`,
    data: Buffer.from(buffer),
    colleges,
    missingCounselor: counselors.length === 0,
  }
}

export { formatDate as formatDateForTest }
