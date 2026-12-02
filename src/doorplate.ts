/**
 * 宿舍门牌生成：填 Word 模板。
 *
 * ## 这段代码的来历
 *
 * 原本是后端 `app/doorplate.py`（549 行）。搬到插件这一侧是因为
 * 「打印门牌」是纯本地文件操作 —— 老师选好宿舍、当场生成、直接打印，
 * 不需要服务器。
 *
 * ## 模板
 *
 *     学生宿舍门牌（6人）.docx   2 行 × 3 列 = 6 个人
 *     学生宿舍门牌（8人）.docx   2 行 × 4 列 = 8 个人
 *
 * 超过 6 人用 8 人版（用户确认）。
 *
 * ## 占位符
 *
 *     {@几号楼@}        → 4号公寓
 *     {@宿舍号@}        → 329室
 *     {@班级名称1@}     → 大数据高25-1班（6） 电商高23班（1）…
 *     {@辅导员姓名1@}   → 古丽尼尕尔·阿迪力江
 *     {@学生姓名@}      → 每个格子一个（重复出现 N 次）
 *
 * ## 文本框里的两份文字（mc:AlternateContent）
 *
 * 标题是文本框，WPS 存成 mc:AlternateContent：
 *
 *     <mc:Choice>    DrawingML 版（w:drawing）
 *     <mc:Fallback>  VML 版（w:pict）
 *
 * **两份存着内容相同的文字**，Word 只渲染其中一个。填充时必须按分支
 * 分别处理 —— 用 ranchGroups 分组，不能把所有 w:t 拼一起，
 * 否则两份文字被当成一段，渲染出来是两行标题（踩过多次）。
 *
 * ## 字号
 *
 * 一律用模板原样（28 磅），**不按班级数缩字**。
 *
 * 曾经实现过「房号 28 磅 + 班级按班数缩到 23/18/13 磅」——
 * 那要把标题段落拆成两个 run 再钻进文本框重建结构，一旦位置算错
 * 就把标题文字画到文本框外面（渲染成表格上方一坨重复文字，用户实测）。
 * 班级多的代价只是那一行字宽一点，不值得为它冒版式风险。
 */

import JSZip from 'jszip'
import { XMLParser, XMLBuilder } from 'fast-xml-parser'

import {
  branchGroups, childrenOf, collapseEmptyBrackets, collectNodes,
  nodeName, paragraphText, replaceInParagraph, substitute,
  textOfT, setTextOfT,
  type RawNode,
} from './ooxml.ts'

/* ---------------- 数据 ---------------- */

/** 门牌上的一个学生。 */
export type DoorplateStudent = {
  name: string
  /** 班级职务（班长/团支书…），可以为空。 */
  duty: string
  phone: string
}

/** 门牌上的一个班级。 */
export type DoorplateClass = {
  className: string
  /** 这个班在本宿舍住了几个人。 */
  count: number
  counselor: string
  counselorPhone: string
}

/** 一间宿舍。 */
export type DoorplateRoom = {
  building: string
  room: string
  classes: DoorplateClass[]
  students: DoorplateStudent[]
}

/* ---------------- 常量 ---------------- */

/** 按人数选模板：≤6 用 6 人版，>6 用 8 人版。 */
export function pickTemplate(count: number): 6 | 8 {
  return count <= 6 ? 6 : 8
}


/* ---------------- 占位符 → 值 ---------------- */

/**
 * 拼出这一页所有占位符的值。
 *
 * ## 学生格是「重复的占位符」
 *
 * `{@学生姓名@}` 在一页里出现 6 次或 8 次（每个格子一次）。
 * 不能简单替换「所有出现」—— 每个格子的值不一样。
 * 由 {@link fillPage} 按出现顺序逐个消费。
 */
export function buildReplacements(room: DoorplateRoom): Record<string, string> {
  const values: Record<string, string> = {
    '{@几号楼@}': room.building,
    '{@宿舍号@}': room.room,
    // 学生格的占位符先占位，由 fillPage 逐个填
    '{@学生姓名@}': '',
    '{@班级职务@}': '',
    '{@学生电话@}': '',
  }

  // 班级按人数从多到少排 —— 人多的班靠前更醒目
  const classes = [...room.classes].sort((a, b) =>
    b.count - a.count || a.className.localeCompare(b.className, 'zh'))

  /*
   * 班级那一串：
   *   · 班级之间**一个空格**
   *   · 字号按班数缩小（方案 2：房号不变，只缩班级）
   *   · 班级多于 3 个时全部拼进同一个串（模板只有 3 个班级位）
   */
  const classText = classes.map(item => `${item.className}（${item.count}）`).join(' ')

  /*
   * 模板只有 3 个班级位：第 1 位放**整串**，其余两位清空（连带括号）。
   *
   * 为什么整串放第 1 位而不是逐位填：字号要对整段班级文字统一
   *（用户要的是班级部分整体缩小），拆成三份就没法一次设一个字号。
   */
  values['{@班级名称1@}（@对应班级1的宿舍人数@）'] = classText
  values['{@班级名称1@}'] = classText
  values['@对应班级1的宿舍人数@'] = ''
  for (const index of [2, 3]) {
    // 清空后要把括号一起带走 —— 填成空会留下光秃秃的空括号
    values[`{@班级名称${index}@}（@对应班级${index}的宿舍人数@）`] = ''
    values[`{@班级名称${index}@}`] = ''
    values[`@对应班级${index}的宿舍人数@`] = ''
    values[`{@辅导员姓名${index}@}`] = ''
    values[`{@辅导员${index}电话@}`] = ''
  }

  // 辅导员：按班级顺序对应（一个班一个辅导员）
  for (const index of [1, 2, 3]) {
    const item = classes[index - 1]
    if (item === undefined) continue
    values[`{@辅导员姓名${index}@}`] = item.counselor
    values[`{@辅导员${index}电话@}`] = item.counselorPhone
  }

  // 第 4 个班及以后的辅导员：跟在辅导员 3 后面（空两格）
  const extra = classes.slice(3)
  if (extra.length > 0) {
    const tail = '    ' + extra
      .filter(item => item.counselor !== '')
      .map(item => `${item.counselor} (${item.counselorPhone})`)
      .join('    ')
    if (tail.trim() !== '') {
      values['{@辅导员3电话@}'] = (values['{@辅导员3电话@}'] ?? '') + tail
    }
  }

  return values
}

/* ---------------- 填一页 ---------------- */

/**
 * 把占位符填进一份文档（一页门牌）。
 *
 * ## 学生格的消费顺序
 *
 * 遍历 `body` 下所有 `<w:p>`（包括表格里的）。遇到 `{@学生姓名@}` 就
 * 推进学生游标 —— 姓名 / 班级职务 / 电话 是**三个独立段落**
 *（模板里同一格里换行写的），所以要跨段落共享同一个学生。
 * 学生用完了就填空白（用户确认「保留空表格」）。
 */
export function fillPage(
  body: RawNode,
  replacements: Record<string, string>,
  students: readonly DoorplateStudent[],
): void {

  // 非重复的占位符（标题行、辅导员行）
  const plain: Record<string, string> = {}
  for (const [key, value] of Object.entries(replacements)) {
    if (key === '{@学生姓名@}' || key === '{@班级职务@}'
      || key === '{@学生电话@}') continue
    plain[key] = value
  }

  const paragraphs = collectNodes([body], node => nodeName(node) === 'w:p')
  let studentIndex = 0
  let current: DoorplateStudent | undefined

  for (const { node: paragraph } of paragraphs) {
    const text = paragraphText(paragraph)
    if (text.trim() === '') continue

    if (text.includes('{@学生姓名@}')) {
      current = studentIndex < students.length
        ? students[studentIndex]
        : { name: '', duty: '', phone: '' }
      studentIndex += 1
    }

    if (current !== undefined && (
      text.includes('{@学生姓名@}')
      || text.includes('{@班级职务@}')
      || text.includes('{@学生电话@}')
    )) {
      replaceInParagraph(paragraph, {
        '{@学生姓名@}': current.name,
        '{@班级职务@}': current.duty,
        '{@学生电话@}': current.phone,
      })
      continue
    }

    const hasPlain = Object.keys(plain).some(key => text.includes(key))
    if (hasPlain) {
      /*
       * 只替换文字，**不拆 run、不改字号**。
       *
       * 曾经这里会在班级部分单独缩字号（把标题段落拆成「房号 run + 班级 run」）。
       * 那段代码要钻进文本框内部重建 run，一旦位置算错就把标题文字画到
       * 文本框外面 —— 渲染出来是表格上方多一坨重复的标题（用户实测）。
       *
       * 字号统一用模板的 28 磅：班级再多也只是字宽一点，不会错位。
       */
      replaceInParagraph(paragraph, plain)
    }
  }
}

/* ---------------- 缩字号 ---------------- */




/** 深拷贝原始节点。 */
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

/**
 * 给段落设「段前分页」。
 *
 * ## 为什么必须显式分页
 *
 * 门牌模板里所有元素（标题文本框、照片框、徽标）都是**浮动锚定**
 *（`wp:anchor`）。原来把 N 份副本直接首尾拼接，靠内容自然流分页 ——
 * 分页点一偏，前面几份的浮动元素就被拽到第 1 页叠成一团，
 * 最后一页反而只剩两三个（用户实测：第 1 页 8 个、第 8 页 2 个）。
 *
 * 给每份副本的第一个段落设 `w:pageBreakBefore`，让分页点钉死在
 * 副本边界上，浮动元素才跟着各自的段落走。
 *
 * ## 为什么不用插一个分页空段落
 *
 * 那会多出一行高度，把本来就贴满一页的门牌挤出第二页。
 * `pageBreakBefore` 是段落属性，不占额外空间。
 */
function setPageBreakBefore(paragraph: RawNode): void {
  const name = nodeName(paragraph)
  if (name !== 'w:p') return
  const children = paragraph[name]
  if (!Array.isArray(children)) return
  const list = children as RawNode[]

  let pPr = list.find(child => nodeName(child) === 'w:pPr')
  if (pPr === undefined) {
    /* w:pPr 必须是 w:p 的第一个子元素 */
    pPr = { 'w:pPr': [] }
    list.unshift(pPr)
  }
  const pPrName = nodeName(pPr)
  if (pPrName === undefined) return
  const props = pPr[pPrName]
  if (!Array.isArray(props)) {
    pPr[pPrName] = []
  }
  const props2 = pPr[pPrName] as RawNode[]
  if (props2.some(child => nodeName(child) === 'w:pageBreakBefore')) return

  /*
   * 按 OOXML schema，pPr 子元素有固定顺序：
   *   pStyle, keepNext, keepLines, pageBreakBefore, framePr, …
   * 插在 pStyle 之后（没有就放最前），否则 Word 可能忽略。
   */
  const styleIndex = props2.findIndex(child => nodeName(child) === 'w:pStyle')
  const insertAt = styleIndex >= 0 ? styleIndex + 1 : 0
  props2.splice(insertAt, 0, { 'w:pageBreakBefore': [] })
}



/* ---------------- 主函数 ---------------- */

/** 模板文件名。 */
export const TEMPLATE_FILES: Readonly<Record<6 | 8, string>> = Object.freeze({
  6: '学生宿舍门牌（6人）.docx',
  8: '学生宿舍门牌（8人）.docx',
})

/**
 * 生成门牌 docx。
 *
 * @param rooms        要生成的宿舍
 * @param readTemplate 读模板文件的函数（返回 docx 字节）
 * @returns 合并后的 docx 字节
 */
export async function buildDoorplates(
  rooms: readonly DoorplateRoom[],
  readTemplate: (fileName: string) => Promise<Uint8Array> | Uint8Array,
): Promise<Buffer> {
  const buckets = new Map<6 | 8, DoorplateRoom[]>([[6, []], [8, []]])
  for (const room of rooms) {
    buckets.get(pickTemplate(room.students.length))!.push(room)
  }

  const outputs: Buffer[] = []
  for (const [kind, group] of buckets) {
    if (group.length === 0) continue
    const template = await readTemplate(TEMPLATE_FILES[kind])
    outputs.push(await fillTemplate(template, group))
  }
  return combine(outputs)
}

/**
 * 把一份模板填成 N 页（每间宿舍一页）。
 *
 * ## 做法
 *
 * 解压 → 解析 `word/document.xml` → 把 `w:body` 的子节点**深拷贝 N 份**
 * → 每份填一遍 → 拼回一个 body → 序列化 → 打包。
 *
 * `w:sectPr`（页面设置）只保留最后一份。
 */
async function fillTemplate(
  template: Uint8Array,
  rooms: readonly DoorplateRoom[],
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

  const tree = parser.parse(xml) as RawNode[]

  // 找 w:body
  const found = collectNodes(tree, node => nodeName(node) === 'w:body')
  const body = found[0]?.node
  if (body === undefined) throw new Error('模板里没有 w:body')

  const bodyChildren = childrenOf(body)
  const sections = bodyChildren.filter(child => nodeName(child) === 'w:sectPr')
  const content = bodyChildren.filter(child => nodeName(child) !== 'w:sectPr')

  /*
   * 复制出来的每一页都要**重新编号 drawing 的 id**。
   *
   * OOXML 要求 wp:docPr/@id 在整份文档里唯一。模板每页有 5 个 drawing
   * （标题文本框、图片等），原样复制 N 份就有 N 组重复 id —— Word 会把
   * 它们认混，表现为文本框错位、图片重叠甚至丢失（用户反馈「排版混乱」）。
   */
  let nextDrawingId = 1
  const renumberDrawings = (nodes: RawNode[]): void => {
    for (const item of collectNodes(
      nodes,
      node => nodeName(node) === 'wp:docPr' || nodeName(node) === 'wp:cNvPr',
    )) {
      const node = item.node
      const attrs = (node[':@'] ?? {}) as Record<string, string>
      if (attrs['@_id'] === undefined) continue
      attrs['@_id'] = String(nextDrawingId)
      /* 名字也跟着带序号，Word 的「选择窗格」里才分得清是哪一页 */
      if (typeof attrs['@_name'] === 'string') {
        attrs['@_name'] = attrs['@_name'].replace(/\s*#\d+$/, '') + ' #' + String(nextDrawingId)
      }
      node[':@'] = attrs
      nextDrawingId += 1
    }
  }

  const merged: RawNode[] = []
  for (const [index, room] of rooms.entries()) {
    const copy = content.map(child => cloneRaw(child))
    renumberDrawings(copy)
    /*
     * 第 2 份起强制分页：副本边界必须有硬分页，浮动元素才不会串页。
     * 第 1 份不加 —— 否则文档开头多一张空白页。
     */
    if (index > 0 && copy.length > 0) setPageBreakBefore(copy[0]!)
    const fakeBody: RawNode = { 'w:body': copy }

    fillPage(fakeBody, buildReplacements(room), room.students)

    // 清掉残留的空括号
    for (const item of collectNodes(copy, node => nodeName(node) === 'w:p')) {
      collapseEmptyBrackets(item.node)
    }
    merged.push(...copy)
  }

  body['w:body'] = [...merged, ...sections.map(section => cloneRaw(section))]

  // 序列化
  const finalXml = builder.build(tree)
  zip.file('word/document.xml', finalXml)

  const buffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
  return Buffer.from(buffer)
}

/** 把多份 docx 合起来（简化：取第一份，见注释）。 */
function combine(buffers: readonly Buffer[]): Buffer {
  if (buffers.length === 0) throw new Error('没有要生成的门牌。')
  /*
   * TODO：6 人版和 8 人版同时存在时，需要把两份 docx 的 body 合并。
   *
   * 现在直接取第一份 —— 大部分宿舍都是一个模板，混用的情况很少。
   * 如果确实要混，调用方可以先分开调 buildDoorplates 再自己合并。
   */
  return buffers[0]!
}

/* ---------------- 从学生列表构造宿舍 ---------------- */

/** 学生记录（只要有这几个字段）。 */
export type StudentLike = {
  dormBuilding?: string
  dormRoom?: string
  className?: string
  name?: string
  classDuty?: string
  phone?: string
  counselor?: string
}

/**
 * 从学生列表构造宿舍列表。
 *
 * 按「楼 + 房间」分组，组内再按班级统计人数。
 * 楼或房间为空的学生跳过（还没分宿舍）。
 */
export function roomsFromStudents(students: readonly StudentLike[]): DoorplateRoom[] {
  const grouped = new Map<string, StudentLike[]>()
  for (const student of students) {
    const building = (student.dormBuilding ?? '').trim()
    const room = (student.dormRoom ?? '').trim()
    if (building === '' || room === '') continue
    const key = `${building}\u0000${room}`
    const list = grouped.get(key) ?? []
    list.push(student)
    grouped.set(key, list)
  }

  const rooms: DoorplateRoom[] = []
  for (const [key, members] of grouped) {
    const [building, room] = key.split('\u0000') as [string, string]

    const byClass = new Map<string, number>()
    for (const student of members) {
      const className = (student.className ?? '').trim()
      if (className === '') continue
      byClass.set(className, (byClass.get(className) ?? 0) + 1)
    }

    const counselorOf = new Map<string, string>()
    for (const student of members) {
      const className = (student.className ?? '').trim()
      if (className === '' || counselorOf.has(className)) continue
      counselorOf.set(className, (student.counselor ?? '').trim())
    }

    rooms.push({
      building,
      room,
      classes: [...byClass.entries()].map(([className, count]) => ({
        className,
        count,
        counselor: counselorOf.get(className) ?? '',
        counselorPhone: '',
      })),
      students: members.map(student => ({
        name: (student.name ?? '').trim(),
        duty: (student.classDuty ?? '').trim(),
        phone: (student.phone ?? '').trim(),
      })),
    })
  }

  // 按楼 → 房间排序
  return rooms.sort((a, b) =>
    a.building.localeCompare(b.building, 'zh')
    || a.room.localeCompare(b.room, 'zh', { numeric: true }))
}
