/**
 * 电信通讯：把学生电话导出成 vCard（.vcf）通讯录。
 *
 * ## vCard 是什么
 *
 * 手机和电脑的「通讯录」都认这个格式（`.vcf`）。导出的文件
 * 发给老师，双击或用手机打开就能批量导入联系人。
 *
 * ## 为什么每个学生拆成两个联系人
 *
 * 按用户要求：学生本人一个、家长一个。好处是通讯录里能一眼看出
 * 打电话给谁（「张三」还是「张三家长」），
 * 而不是一个联系人下面挂一堆号码分不清。
 *
 * 家长的号码可能是父亲、母亲或监护人中的一个或多个 ——
 * 有哪个就放哪个，优先顺序：家长电话 → 父亲 → 母亲 → 监护人。
 *
 * ## 格式细节（容易踩坑的地方）
 *
 *   · 必须 CRLF 换行（RFC 6350），用 `\n` 有些手机导入会失败
 *   · 中文必须 UTF-8，开头带 BOM 更保险（部分老设备需要）
 *   · 值里的 `\`、`;`、`,`、换行要转义
 *   · 一行超过 75 字节要「折行」（下一行以空格开头）——
 *     中文一个字 3 字节，名字长一点就会超，必须折
 */

/** 一个要导出的联系人。 */
export type VcfContact = {
  /** 显示名（「张三」或「张三家长」）。 */
  name: string
  /** 号码（只保留数字和加号）。 */
  phone: string
  /** 备注（班级、学号之类）。 */
  note?: string
}

/**
 * 把号码洗干净：只留数字和开头可能的 `+`。
 *
 * 学生表里的电话经常带空格、横杠、括号 —— 直接写进 vCard 有些手机认不出。
 */
export function cleanPhone(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed === '') return ''
  const hasPlus = trimmed.startsWith('+')
  const digits = trimmed.replace(/\D/g, '')
  if (digits === '') return ''
  return hasPlus ? `+${digits}` : digits
}

/**
 * 转义 vCard 值里的特殊字符。
 *
 * RFC 6350 规定 `\` `;` `,` 和换行必须转义，
 * 否则解析器会把它们当成结构化分隔符。
 */
function escapeValue(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r\n|\r|\n/g, '\\n')
}

/**
 * 按 RFC 6350 折行：每行不超过 75 **字节**，续行以单个空格开头。
 *
 * 中文一个字 3 字节，一个 30 字的名字就 90 字节 —— 必须折。
 * 不折行的话有些解析器会把超长行截断，联系人就丢了。
 */
function foldLine(line: string): string {
  const encoder = new TextEncoder()
  const bytes = encoder.encode(line)
  if (bytes.length <= 75) return line

  /* 按字节切，但不能把一个多字节字符切两半 */
  const parts: string[] = []
  let current = ''
  let currentBytes = 0

  for (const char of line) {
    const charBytes = encoder.encode(char).length
    /* 续行前面要加一个空格，所以从 75 里扣掉 */
    const limit = parts.length === 0 ? 75 : 74
    if (currentBytes + charBytes > limit && current !== '') {
      parts.push(current)
      current = char
      currentBytes = charBytes
    } else {
      current += char
      currentBytes += charBytes
    }
  }
  if (current !== '') parts.push(current)

  return parts[0] + parts.slice(1).map(part => `\r\n ${part}`).join('')
}

/**
 * 生成 vCard 文本。
 *
 * @param contacts 联系人列表
 * @returns 完整的 `.vcf` 内容（UTF-8 + BOM，CRLF 换行）
 */
export function buildVcf(contacts: readonly VcfContact[]): string {
  const lines: string[] = ['BEGIN:VCARD', 'VERSION:3.0']

  /*
   * ⚠️ BOM 放在最前面 —— 部分国产安卓机的通讯录导入
   * 不带 BOM 会把中文认成乱码。加了对其它设备无害。
   */
  for (const contact of contacts) {
    const phone = cleanPhone(contact.phone)
    if (phone === '') continue

    const name = escapeValue(contact.name.trim())

    lines.push('BEGIN:VCARD')
    lines.push('VERSION:3.0')
    lines.push(`N:${name};;;;`)
    lines.push(`FN:${name}`)
    lines.push(`TEL;TYPE=CELL:${phone}`)
    if (contact.note !== undefined && contact.note.trim() !== '') {
      lines.push(`NOTE:${escapeValue(contact.note.trim())}`)
    }
    lines.push('END:VCARD')
  }

  /* 第一个 BEGIN 和 VERSION 是外层多余的，去掉 */
  lines.splice(0, 2)

  const body = lines.map(foldLine).join('\r\n')
  return `\uFEFF${body}\r\n`
}

/** 一名学生 → 最多两个联系人（本人 + 家长）。 */
export type PhoneStudent = {
  name: string
  /** 本人电话。 */
  phone?: string
  /** 家长/监护人电话（已经挑好的那一个）。 */
  parentPhone?: string
  /** 备注里带的信息（班级、学号）。 */
  note?: string
}

/**
 * 把学生列表展开成联系人列表。
 *
 * 本人和家长各一条；哪个号码为空就跳过哪条。
 *
 * @returns 联系人列表 + 统计（方便界面上告诉老师导出了多少）
 */
export function studentsToContacts(
  students: readonly PhoneStudent[],
): { contacts: VcfContact[]; studentCount: number; skipped: number } {
  const contacts: VcfContact[] = []
  let skipped = 0

  for (const student of students) {
    const name = student.name.trim()
    if (name === '') {
      skipped += 1
      continue
    }

    const self = cleanPhone(student.phone ?? '')
    const parent = cleanPhone(student.parentPhone ?? '')

    if (self === '' && parent === '') {
      skipped += 1
      continue
    }

    const note = student.note ?? ''

    if (self !== '') {
      contacts.push({
        name,
        phone: self,
        ...(note === '' ? {} : { note }),
      })
    }
    if (parent !== '') {
      contacts.push({
        name: `${name}家长`,
        phone: parent,
        ...(note === '' ? {} : { note }),
      })
    }
  }

  return { contacts, studentCount: students.length, skipped }
}

/**
 * 学生的三类家长电话。
 *
 * ## 为什么分开存而不是合并成一个
 *
 * 界面要分三列显示（父亲 / 母亲 / 监护人），老师找人时
 * 「给爸爸打还是给妈妈打」是有区别的。
 *
 * ## 为什么 vCard 里又只做一个家长联系人
 *
 * 一个学生拆成 4 个联系人（本人 + 父 + 母 + 监护人）会让
 * 通讯录翻倍膨胀，勾 50 个学生就冒出 200 条。
 *
 * 折中：vCard 里做一个「张三家长」，号码取第一个非空的（父亲优先），
 * 其余的写进 NOTE，需要时能看到。
 */
export type ParentPhones = {
  father: string
  mother: string
  guardian: string
}

/** 从学生对象里取三类家长电话（空的保留空串）。 */
export function parentPhones(student: Record<string, string>): ParentPhones {
  const read = (key: string): string => {
    const value = student[key]
    return typeof value === 'string' ? value.trim() : ''
  }
  return {
    father: read('fatherPhone'),
    mother: read('motherPhone'),
    guardian: read('guardianPhone'),
  }
}

/**
 * 挑一个「主要家长电话」给 vCard 用。
 *
 * 优先级：**监护人 → 父亲 → 母亲**。
 *
 * 监护人排第一是因为：监护人通常才是实际负责学生事务的那个人
 * （尤其父母在外打工、由祖辈照看的家庭），老师要联系时找监护人
 * 才找得着人。父母号码仍然写进备注，需要时能看到。
 *
 * 都没有就返回空串。
 *
 * ⚠️ 兼容旧数据里的 `parentPhone` —— 那是以前单列存的。
 */
export function pickParentPhone(student: Record<string, string>): string {
  const phones = parentPhones(student)
  for (const value of [phones.guardian, phones.father, phones.mother]) {
    if (value !== '') return value
  }
  /* 旧字段兜底 */
  const legacy = student['parentPhone']
  return typeof legacy === 'string' ? legacy.trim() : ''
}

/** 这个学生有没有任何一个能打的号码。 */
export function hasAnyPhone(student: Record<string, string>): boolean {
  const self = typeof student['phone'] === 'string' ? student['phone'].trim() : ''
  if (self !== '') return true
  const phones = parentPhones(student)
  return phones.father !== '' || phones.mother !== '' || phones.guardian !== ''
}
