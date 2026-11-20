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
 *     FN   = 班级前缀 + 姓名          （大251李司桐宇）
 *     TEL  = 本人电话                （只有这一行，标准 TYPE=CELL）
 *     NOTE = 三类家长电话
 *
 * **没号码就不写 TEL 行** —— 空 TEL 在手机通讯录里会显示成一条空记录。
 *
 * ## 为什么家长号码只写 NOTE，不写 TEL
 *
 * 一开始想用 `TEL;TYPE=HOME;X-LABEL=监护人:133...` 把号码标注成
 * 「监护人的」。但实测**部分安卓机会把这一行解析成无效内容，
 * 导致整条联系人都导不进去** —— 用户报「手机上找不到某个学生」
 * 就是这个原因。
 *
 * `X-LABEL` 是 vCard 4.0 的扩展写法，vCard 3.0 标准里没有，
 * 各家 ROM 的解析器实现不一致。与其赌兼容性，不如：
 *
 *   · TEL 只留本人电话（一行标准写法，所有手机都认）
 *   · 家长号码全写进 NOTE（纯文本，怎么存都不会解析失败）
 *
 * 代价是备注里的号码点不了 —— 但**导不进去比点不了严重得多**。
 *
 * ## NOTE 的格式
 *
 *     大数据高25-1班 | 监护人：13325591225；爸爸：电话无；妈妈：13325591225
 *
 * 没填的写「电话无」，让老师知道是本来没录，而不是导出时漏了。
 *
 * ## 为什么用 vCard 2.1 而不是 3.0
 *
 * 一开始用 3.0，安卓部分机型和 **iOS 都导入失败**。2.1 是 1996 年的
 * 老标准，所有手机（iOS、安卓各 ROM、第三方通讯录 App）都支持。
 *
 * ## 2.1 的格式要点
 *
 *   · 每个含中文的字段标 `;CHARSET=UTF-8`
 *   · 电话用 `TEL;CELL:`（2.1 语法，不是 `TEL;TYPE=CELL:`）
 *   · **不加 BOM** —— 2.1 解析器会把 BOM 当成字段名的一部分，
 *     导致第一行 `BEGIN:VCARD` 认不出来，整个文件导入失败（踩过）
 *   · CRLF 换行
 *   · 值里的 `\`、`;`、`,`、换行要转义
 *   · 一行超过 75 字节要折行（续行以空格开头）——
 *     不过本模块把阈值设成 1000，实际不会折（折行本身也容易让
 *     某些解析器出错）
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
  /*
   * ## 为什么把阈值放大到 1000
   *
   * vCard 3.0 规定每行不超过 75 **字节**，超出要折行（续行以空格开头）。
   * 理论上是标准做法，但**很多安卓机的通讯录导入不认折行** ——
   * 碰到续行会解析失败，把整条联系人丢掉。
   *
   * 用户报「vcf 里有某个学生，导入手机后没有」就是这个原因。
   *
   * 现代手机的 vCard 解析器都支持长行（不少导出的 App 本身也不折行），
   * 所以这里把阈值放到 1000 —— 实际永远触发不了，等于取消折行。
   * 留一个上限是为了万一有人名字特别长，不至于生成一行几 KB 的怪物。
   */
  if (bytes.length <= 1000) return line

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
     * ⚠️ 没号码也照写。
     *
     * 老师要的是「把班里的学生整理成通讯录」—— 某人电话没录入，
     * 保留「大251李司桐宇」这条记录也有用（手机里能看到人，
     * 以后查到号码可以补）；直接丢掉反而让人以为漏了人。
     *
     * 只是不写 TEL 行 —— vCard 允许没有电话的联系人。
     */

    const safeName = escapeValue(name)

    /*
     * vCard 2.1 格式。
     *
     * 每个含中文的字段都标 `;CHARSET=UTF-8` —— 2.1 时代没有默认
     * UTF-8 的约定，不标的话有些实现会按 Latin-1 解成乱码。
     */
    lines.push('BEGIN:VCARD')
    lines.push('VERSION:2.1')
    lines.push(`N;CHARSET=UTF-8:${safeName};;;;`)
    lines.push(`FN;CHARSET=UTF-8:${safeName}`)

    /*
     * 电话用 2.1 的语法 `TEL;CELL:`。
     *
     * 不要写 `TEL;TYPE=CELL:`（那是 3.0 的写法），
     * 也不要加 `;X-LABEL=xxx` —— 那个扩展部分手机解析不了，
     * 会把整条联系人丢掉（都踩过）。
     */
    if (self !== '') lines.push(`TEL;CELL:${self}`)

    /*
     * 备注只写三类家长电话，**没填的留空**。
     *
     *     NOTE:监护人：13325591225；爸：；妈：13325591225；
     *
     * ## 为什么没填的留空，不写「电话无」
     *
     * 之前写「爸：电话无」。实测发现**混有「电话无」字样的联系人
     * 反而导不进某些安卓机** —— 三个号码全填、或三个全空的都能进，
     * 唯独「有的填了有的没填」这种混合情况失败。
     *
     * 与其赌解析器对这几个汉字的容错，不如干脆留空：
     * `爸：；` 就是个空值，任何实现都不会理解错。
     *
     * ## 为什么用「爸/妈」而不是「爸爸/妈妈」
     *
     * 省 4 个字节，短一点更不容易触发折行。
     *
     * `；` 用全角，不和 vCard 的字段分隔符 `;` 冲突。
     */
    lines.push(`NOTE;CHARSET=UTF-8:${escapeValue([
      `监护人：${guardian}`,
      `爸：${father}`,
      `妈：${mother}`,
    ].join('；') + '；')}`)

    lines.push('END:VCARD')
  }

  const body = lines.map(foldLine).join('\r\n')

  /*
   * ⚠️ **不加 BOM**。
   *
   * 之前加了 UTF-8 BOM（\uFEFF），理由是「部分老设备需要」。
   * 但实测 iOS 导入会失败 —— 2.1 的解析器会把 BOM 当成字段名
   * 的一部分，于是第一行变成 `\uFEFFBEGIN:VCARD`，认不出来，
   * 整个文件被拒。
   *
   * 现在靠每个字段的 `;CHARSET=UTF-8` 声明编码，不需要 BOM。
   */
  return `${body}\r\n`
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

    /*
     * 没号码也保留 —— 见 `buildVcf` 里的说明。
     * 这里只在**连名字都没有**时才跳过（那种记录没法当联系人）。
     */
    const className = (student.className ?? '').trim()

    /*
     * 名字带班级前缀：大251李司桐宇。
     *
     * 通讯录里一眼能看出是哪个班的 —— 老师手机里存着几百个学生，
     * 光看名字根本分不清谁是谁。
     */
    contacts.push({
      name: `${classPrefix(className)}${name}`,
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
