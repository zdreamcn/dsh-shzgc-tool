/**
 * 电信通讯：把学生电话导出成 vCard（.vcf）通讯录。
 *
 * ## 完整规则
 *
 * ### 班级前缀
 *
 *     取「数字之前的部分」最多 4 个字 + 所有数字（去掉 - 之类的分隔符）
 *
 *     大数据高25-1班        → 大251
 *     网络五22班            → 网22
 *     智能高26-2班          → 智26
 *     计算机应用技术23-1班   → 计231
 *     实验班（没数字）       → 实
 *     （空）                → 无班级
 *
 * ### 联系人
 *
 *     一个学生 = **一条**联系人
 *
 *     FN   = 前缀 + 姓名           （大251张三）
 *     TEL  = 本人电话                （TYPE=CELL）
 *     TEL  = 监护人 / 爸爸 / 妈妈    （TYPE=HOME + X-LABEL 标注是谁）
 *     NOTE = 班级全名
 *
 * **没号码就不写那一行** —— 空 TEL 在手机通讯录里会显示成一条空记录。
 *
 * ## 为什么家长号码也写进 TEL
 *
 * 只写 NOTE 的话无法直拨（NOTE 是纯文本）。写进 TEL 字段后，
 * 老师在手机上点联系人就能选「打给爸爸 / 打给妈妈 / 打给监护人」。
 *
 * `X-LABEL` 是 vCard 3.0 里给号码加自定义标签的写法，
 * 主流手机（iOS / 安卓）都能识别。
 *
 * ## 格式细节（容易踩坑的地方）
 *
 *   · 必须 CRLF 换行（RFC 6350），用 `\n` 有些手机导入会失败
 *   · 中文必须 UTF-8，开头带 BOM 更保险（部分老设备需要）
 *   · 值里的 `\`、`;`、`,`、换行要转义
 *   · 一行超过 75 字节要「折行」（下一行以空格开头）——
 *     中文一个字 3 字节，名字长一点就会超，必须折
 */

/** 一条要导出的联系人。 */
export type VcfContact = {
  /** 显示名（已含班级前缀）。 */
  name: string
  /** 本人电话。 */
  selfPhone?: string
  /** 监护人电话。 */
  guardianPhone?: string
  /** 父亲电话。 */
  fatherPhone?: string
  /** 母亲电话。 */
  motherPhone?: string
  /** 备注（班级全名）。 */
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
 * 从班级名生成短前缀。
 *
 * ## 规则
 *
 * **班级名的第一个字 + 所有数字**。
 *
 *     大数据高25-1班        → 大251
 *     网络五22班            → 网22
 *     智能高26-2班          → 智26
 *     计算机应用技术23-1班   → 计231
 *     实验班                → 实（没数字，就第一个字）
 *     （空）                → 无班级
 *
 * ## 为什么只用第一个字
 *
 * 通讯录里名字太长会被截断。「大数据251张三」已经 9 个字了，
 * 「计算机应用技术231张三」更是没法看。第一个字通常就能区分
 * 大部分专业（大=大数据、网=网络、智=智能、计=计算机）。
 *
 * 如果学校有两个专业首字相同（比如「机电」和「计算机」都是 J 开头
 * 但中文不同，问题不大；真撞了再调规则）。
 */
export function classPrefix(className: string): string {
  const trimmed = className.trim()
  if (trimmed === '') return '无班级'

  /* 第一个字（用 Array.from 处理可能的代理对） */
  const first = Array.from(trimmed)[0] ?? trimmed

  const firstDigit = trimmed.search(/\d/)
  if (firstDigit < 0) {
    /* 没有数字：就第一个字 */
    return first
  }

  /* 所有数字（去掉 - 等分隔符） */
  const digits = trimmed.replace(/\D/g, '')

  return `${first}${digits}`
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

  const parts: string[] = []
  let current = ''
  let currentBytes = 0

  for (const char of line) {
    const charBytes = encoder.encode(char).length
    /* 续行前面要加一个空格，所以第一行 75、后续 74 */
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
  const lines: string[] = []

  for (const contact of contacts) {
    const name = contact.name.trim()
    if (name === '') continue

    const self = cleanPhone(contact.selfPhone ?? '')
    const guardian = cleanPhone(contact.guardianPhone ?? '')
    const father = cleanPhone(contact.fatherPhone ?? '')
    const mother = cleanPhone(contact.motherPhone ?? '')

    /*
     * 一个号码都没有的联系人不写 —— 手机上只会显示成一条空记录。
     * 界面上已经被过滤掉了（只列有电话的），这里是兜底。
     */
    if (self === '' && guardian === '' && father === '' && mother === '') continue

    const safeName = escapeValue(name)

    lines.push('BEGIN:VCARD')
    lines.push('VERSION:3.0')
    lines.push(`N:${safeName};;;;`)
    lines.push(`FN:${safeName}`)

    /*
     * 多个 TEL 行。
     *
     * `TYPE=CELL` / `TYPE=HOME` 是标准类型；
     * `X-LABEL` 标注这个号码是谁的（监护人/爸爸/妈妈）——
     * 主流手机读取时会显示在号码旁边。
     */
    if (self !== '') lines.push(`TEL;TYPE=CELL:${self}`)
    if (guardian !== '') lines.push(`TEL;TYPE=HOME;X-LABEL=监护人:${guardian}`)
    if (father !== '') lines.push(`TEL;TYPE=HOME;X-LABEL=爸爸:${father}`)
    if (mother !== '') lines.push(`TEL;TYPE=HOME;X-LABEL=妈妈:${mother}`)

    if (contact.note !== undefined && contact.note.trim() !== '') {
      lines.push(`NOTE:${escapeValue(contact.note.trim())}`)
    }

    lines.push('END:VCARD')
  }

  const body = lines.map(foldLine).join('\r\n')

  /*
   * ⚠️ BOM 放在最前面 —— 部分国产安卓机的通讯录导入
   * 不带 BOM 会把中文认成乱码。加了对其它设备无害。
   */
  return `\uFEFF${body}\r\n`
}

/** 一名学生的电话信息（导出用）。 */
export type PhoneStudent = {
  name: string
  /** 班级全名（用来生成前缀和备注）。 */
  className?: string
  /** 本人电话。 */
  phone?: string
  /** 监护人电话。 */
  guardianPhone?: string
  /** 父亲电话。 */
  fatherPhone?: string
  /** 母亲电话。 */
  motherPhone?: string
}

/**
 * 把学生列表转成联系人列表。
 *
 * 一个学生 = 一条联系人，名字带班级前缀。
 *
 * @returns 联系人列表 + 统计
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

    const hasAny =
      cleanPhone(student.phone ?? '') !== ''
      || cleanPhone(student.guardianPhone ?? '') !== ''
      || cleanPhone(student.fatherPhone ?? '') !== ''
      || cleanPhone(student.motherPhone ?? '') !== ''

    if (!hasAny) {
      skipped += 1
      continue
    }

    const className = (student.className ?? '').trim()
    const prefix = classPrefix(className)

    contacts.push({
      name: `${prefix}${name}`,
      selfPhone: student.phone ?? '',
      guardianPhone: student.guardianPhone ?? '',
      fatherPhone: student.fatherPhone ?? '',
      motherPhone: student.motherPhone ?? '',
      note: className === '' ? '无班级' : className,
    })
  }

  return { contacts, studentCount: students.length, skipped }
}

/** 三名家长电话（空串表示没填）。 */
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

/** 这个学生有没有任何一个能打的号码。 */
export function hasAnyPhone(student: Record<string, string>): boolean {
  const self = typeof student['phone'] === 'string' ? student['phone'].trim() : ''
  if (self !== '') return true
  const phones = parentPhones(student)
  return phones.father !== '' || phones.mother !== '' || phones.guardian !== ''
}
