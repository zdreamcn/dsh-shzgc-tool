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
 * 转成模板；之后再没手动改过格式。转换时把「学生姓名：{@学生姓名@}，
 * 辅导员：{@辅导员姓名@}」拆成了三段 —— 名单要「每行一个」，
 * 挤在同一段里会变成「学生姓名：张三\n李四，辅导员：古丽」。
 *
 * ## 占位符
 *
 *     {@申请盖章二级单位名称@}  学生所属学院（跨学院时取第一个，上层提醒）
 *     {@申请日期@}             生成当天，2026年12月6日
 *     {@在学证明数量@}         本批人数（模板里出现两次）
 *     {@预毕业证明数量@}        **留空** —— 模板那行是未勾选的空框
 *     {@学生姓名@}             名单，每人一行
 *     {@辅导员姓名@}           去重后用顿号连接
 *     「经办人签字：」           留白，老师手签
 */

import JSZip from 'jszip'
import { XMLBuilder, XMLParser } from 'fast-xml-parser'
import {
  childrenOf, collectNodes, nodeName, type RawNode, setTextOfT, textOfT,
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

/**
 * 把 `w:t` 里的换行符变成 Word 的软换行 `<w:br/>`。
 *
 * ## 为什么需要
 *
 * 学生名单每行一个，值是 `"张三\n李四\n王五"`。`w:t` 里存 `\n`
 * Word 不认（它当普通字符，显示成一个方框或直接丢），必须换成
 * `<w:br/>` 节点插在 run 里：
 *
 *     <w:r><w:t>张三</w:t><w:br/><w:t>李四</w:t></w:r>
 *
 * 拆出来的 `w:t` 不带 `w:rPr` —— 它们在同一个 run 里，格式继承 run 的。
 */
function applyLineBreaks(body: RawNode): void {
  for (const { node, ancestors } of collectNodes([body], item => nodeName(item) === 'w:t')) {
    const text = textOfT(node)
    if (!text.includes('\n')) continue

    const parent = ancestors[ancestors.length - 1]
    if (parent === undefined) continue
    const parentName = nodeName(parent)
    if (parentName === undefined) continue
    const list = parent[parentName]
    if (!Array.isArray(list)) continue

    const siblings = list as RawNode[]
    const index = siblings.indexOf(node)
    if (index < 0) continue

    const replacement: RawNode[] = []
    for (const [offset, part] of text.split('\n').entries()) {
      /* 第一段前面不加 br —— 否则名单顶部多一个空行 */
      if (offset > 0) replacement.push({ 'w:br': [] })
      replacement.push({
        'w:t': part === '' ? [] : [{ '#text': part }],
        ':@': { '@_xml:space': 'preserve' },
      })
    }
    siblings.splice(index, 1, ...replacement)
  }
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
  const names = students.map(item => item.name.trim()).filter(name => name !== '')

  const replacements = new Map<string, string>([
    ['{@申请盖章二级单位名称@}', colleges[0] ?? ''],
    ['{@申请日期@}', formatDate(date)],
    ['{@在学证明数量@}', String(students.length)],
    /* 模板里那行是未勾选的空框，留空让老师需要时手写 */
    ['{@预毕业证明数量@}', ''],
    ['{@学生姓名@}', names.join('\n')],
    ['{@辅导员姓名@}', counselors.join('、')],
  ])

  for (const item of collectNodes([body], node => nodeName(node) === 'w:p')) {
    replaceInParagraph(item.node, replacements)
  }
  applyLineBreaks(body)

  zip.file('word/document.xml', builder.build(tree))
  const buffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })

  return {
    name: `学籍证明申请表-${String(students.length)}人.docx`,
    data: Buffer.from(buffer),
    colleges,
    missingCounselor: counselors.length === 0,
  }
}

/* 导出这两个给测试用：它们的行为是排版正确性的关键。 */
export { applyLineBreaks as applyLineBreaksForTest, formatDate as formatDateForTest }
