/**
 * 首页导航（nav.nobody.icu）的数据模型。
 *
 * 这个文件**不能**碰 `node:*`：客户端打包时会把 `nav-links-data.ts` 一起带进
 * `lib/client.js`，一旦这里间接引入 `node:fs`，浏览器侧就会报解析错误。
 * 所有网络和文件系统相关的东西都在 `nav-links.ts` 里。
 */

/** 一条导航链接。 */
export type NavLink = {
  /** 站点里的编号，用于去重和定位下一次刷新。 */
  id: number
  /** 原始标题（可能很长，只用于悬浮提示）。 */
  title: string
  /** 显示用短名（去括号、断句、截断后）。 */
  short: string
  /** 主地址：优先公网 + https。 */
  url: string
  /** 备用地址：多数是校内网地址，少数是镜像。 */
  alt?: NavAlt
  /** 站点给的描述，用于悬浮提示和搜索。 */
  desc: string
  /** 域名，显示在卡片副行。 */
  domain: string
  /** 图标（data URL）。抓取失败的条目没有，客户端用首字色块兜底。 */
  icon?: string
}

/** 备用地址的种类：内网地址 or 镜像站。 */
export type NavAlt = { url: string; kind: 'lan' | 'mirror' }

/** 一个分类（对应站点里的「学生管理」「教务管理」等分区）。 */
export type NavCategory = {
  id: string
  title: string
  links: NavLink[]
}

/** 一整份导航目录。 */
export type NavCatalog = {
  version: 1
  /** 抓取时间（ISO）。 */
  updatedAt: string
  /** 数据来源站点，仅供排查。 */
  source: string
  categories: NavCategory[]
}

/** 全部链接（拍平），搜索和「常用」都在这上面做。 */
export function allLinks(catalog: NavCatalog): NavLink[] {
  return catalog.categories.flatMap(category => category.links)
}

/** 取域名，用于卡片副行；解析失败时退回原始串。 */
export function domainOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./u, '')
  } catch {
    return url
  }
}

/**
 * 由站点标题推一个适合卡片的短名。
 *
 * 站点里不少标题是把整段描述塞进了标题（「万方数据知识服务平台-科研学习全流程支持服务平台」），
 * 直接铺在卡片里会撑成三行。规则依次是：
 *   1. 去掉开头/结尾的括号补充语（「（教师端）志愿汇…」→「志愿汇…」、「教师题库录入登录（超星）」→「教师题库录入登录」）；
 *   2. 在 ` | `、`｜`、` - `、`—`、`：` 处断句，取第一段；
 *   3. 中文里常见不带空格的连字符（「智慧职教-为了理想的教育」），
 *      但英文缩写也用它（「X-MOL学术平台」），所以只有当连字符左边至少 2 个字时才切；
 *   4. 仍超过 14 个字就硬截断并加省略号。
 */
export function shortLabel(title: string): string {
  let label = title.trim()
    .replace(/^[（(][^）)]*[）)]\s*/u, '')
    .replace(/\s*[（(][^）)]*[）)]$/u, '')

  for (const separator of [' | ', '｜', ' - ', '—', '：']) {
    if (!label.includes(separator)) continue
    const head = label.split(separator)[0].trim()
    if (head.length >= 2) { label = head; break }
  }
  if (label.includes('-')) {
    const head = label.split('-')[0].trim()
    if (head.length >= 2) label = head
  }
  return label.length > 14 ? `${label.slice(0, 14)}…` : label
}

/**
 * 是否校内网/保留地址。
 *
 * 老师在家打开时，这些地址必然连不上，所以卡片默认要挑公网的走，
 * 校园网内的地址放到副入口。
 */
export function isPrivateHost(hostname: string): boolean {
  if (/^localhost$/iu.test(hostname)) return true
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/u.exec(hostname)
  if (match === null) return false
  const [a, b] = [Number(match[1]), Number(match[2])]
  if (a === 10) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  if (a === 127) return true
  return false
}
