/**
 * 首页导航的抓取与缓存（只在 Host 侧和构建脚本里跑）。
 *
 * ## 站点长什么样
 *
 * `https://nav.nobody.icu/` 是 PHP 单页导航，UTF-8，6 个分类 60 条链接。
 * 卡片 HTML 里直接带 `data-url` / `data-title` / `data-description`，
 * 所以**一次请求就能拿到全部链接**，不用逐个点它的跳转中间页。
 *
 * 但有两个坑必须补：
 *
 * 1. `data-url` 不一定是公网地址。头歌那条给的是 `http://172.51.254.54/`
 *    （校内网），老师在家点开必然打不开。所以每条还要抓一次
 *    `/index.php?c=click&id=N` 的中间页，那里同时列了内网和外网两个地址。
 * 2. 图标全是外链（gstatic / 百度 / bing 缩略图），直连会拖慢首屏、还有 403。
 *    抓取时顺手下载并按需缩小成 data URL，客户端就只认本地数据。
 *
 * ## 为什么缓存到磁盘
 *
 * 「手动刷新」要跨会话生效：老师点一次刷新，下次打开首页应该还是新数据，
 * 而不是回到随插件发布的快照。缓存文件放在 `~/.dsh/` 下，和凭据文件同级。
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import jpeg from 'jpeg-js'
import {
  domainOf,
  isPrivateHost,
  shortLabel,
  type NavAlt,
  type NavCatalog,
  type NavCategory,
  type NavLink,
} from './nav-links-types.ts'

const SOURCE = 'https://nav.nobody.icu/'
const USER_AGENT = 'shzgczyjsxy-tool/1.7 nav home (+https://nav.nobody.icu/)'
/** 单张图标的体积上限；超了就退回首字色块，别把快照文件撑爆。 */
const ICON_LIMIT = 12_000
/** 缩小后的图标边长。32px 在 2x 屏的 16px 图标上刚好清晰。 */
const ICON_EDGE = 32
/** 索引页和中间页的超时；学校的破网经常半死不活，不给太久。 */
const REQUEST_TIMEOUT = 15_000
/** 并发数。对站点客气一点，抓完 60 条大约十几秒。 */
const CONCURRENCY = 6

/** 原始卡片，解析结果，还没做地址挑选。 */
type RawCard = {
  id: number
  title: string
  url: string
  desc: string
  /** 站点里的图标地址（可能相对 `/` 或相对 `data/`）。 */
  iconSrc: string
}

type RawCategory = { id: string; title: string; cards: RawCard[] }

/**
 * 解析索引页。
 *
 * 结构上是「一批 `div.category-section`，每个里面一堆 `div.bookmark-card`」。
 * 只用正则，不引 DOM 解析库：页面是模板渲染的固定结构，
 * 引入 jsdom 只为读 6 个分区不值得。
 */
export function parseNavIndex(html: string): RawCategory[] {
  const starts = [...html.matchAll(/<div class="category-section" id="category-(\d+)"/gu)]
    .map(match => ({ id: match[1], at: match.index ?? 0 }))
  const bounds = [...starts.map(item => item.at), html.length]
  const categories: RawCategory[] = []

  for (let index = 0; index < starts.length; index++) {
    const chunk = html.slice(starts[index].at, bounds[index + 1])
    const heading = /<h3 class="category-title">([\s\S]*?)<\/h3>/u.exec(chunk)
    /*
     * 标题里还套着 `<i class="fa …"></i>` 和 `<span class="badge">4</span>`，
     * 去掉标签并把尾部那个数字计数剥掉，剩下的才是「教务管理」。
     */
    const title = heading === null
      ? `分类${starts[index].id}`
      : heading[1].replace(/<[^>]*>/gu, ' ').replace(/\s+/gu, ' ').trim().replace(/\s+\d+$/u, '').trim()

    const cards: RawCard[] = []
    for (const match of chunk.matchAll(/<div class="bookmark-card"/gu)) {
      const from = match.index ?? 0
      const openTagEnd = chunk.indexOf('>', from)
      if (openTagEnd < 0) continue
      const openTag = chunk.slice(from, openTagEnd + 1)
      const body = chunk.slice(openTagEnd, openTagEnd + 2000)
      const idMatch = /c=click&(?:amp;)?id=(\d+)/u.exec(body)
      if (idMatch === null) continue
      const iconMatch = /<img[^>]+src="([^"]+)"/u.exec(body)
      const url = attribute(openTag, 'data-url')
      if (url === '') continue
      cards.push({
        id: Number(idMatch[1]),
        title: attribute(openTag, 'data-title'),
        url,
        desc: attribute(openTag, 'data-description'),
        iconSrc: iconMatch?.[1] ?? '',
      })
    }
    categories.push({ id: starts[index].id, title, cards })
  }

  return categories
}

/** 取开标签里的某个属性值；没有就空串。 */
function attribute(openTag: string, name: string): string {
  const match = new RegExp(`${name}="([^"]*)"`, 'u').exec(openTag)
  return match === null ? '' : decodeEntities(match[1]).trim()
}

/** 站点会把标题里的 &amp; 之类写进属性，客户端要显示原始字符。 */
function decodeEntities(text: string): string {
  return text
    .replace(/&amp;/gu, '&')
    .replace(/&lt;/gu, '<')
    .replace(/&gt;/gu, '>')
    .replace(/&quot;/gu, '"')
    .replace(/&#39;/gu, "'")
    .replace(/&nbsp;/gu, ' ')
}

/**
 * 从跳转中间页里取所有目标地址。
 *
 * 中间页是 GBK 编码，`response.text()` 会把中文读成乱码 —— 但 href 是纯 ASCII，
 * 乱码不影响取值，所以这里不做转码，**绝不能**拿它去解析标题。
 */
export function parseClickTargets(html: string): string[] {
  const targets: string[] = []
  for (const match of html.matchAll(/<a[^>]+href="(https?:\/\/[^"]+)"/gu)) {
    const target = match[1]
    if (!targets.includes(target)) targets.push(target)
  }
  return targets
}

/**
 * 在多个候选地址里挑主地址，并把备用地址分好类。
 *
 * 排序偏好：https 优先（学校的 http 二级域名常有证书升级计划），
 * 其次是公网优先 —— 老师在家办公的时间比在办公室多。
 */
export function pickAddresses(candidates: readonly string[], fallback: string): Pick<NavLink, 'url' | 'alt'> {
  const unique = [...new Set([...candidates, fallback])].filter(item => item !== '')
  if (unique.length === 0) return { url: fallback }
  const ranked = [...unique].sort((a, b) => score(a) - score(b))
  const url = ranked[0]
  const alt = ranked.slice(1).find(item => item !== url)
  if (alt === undefined) return { url }
  return { url, alt: { url: alt, kind: altKind(alt) } }
}

/** 分数越小越优先：https 优于 http，公网优于校内地址。 */
function score(url: string): number {
  try {
    const scheme = new URL(url).protocol === 'https:' ? 0 : 2
    return scheme + (looksLikeCampusAddress(url) ? 1 : 0)
  } catch {
    return 9
  }
}

/**
 * 像校内地址吗（比 RFC1918 宽一点）。
 *
 * 学校把 `172.51.254.x` 当内网用（不在 RFC1918 的 172.16–172.31 里），
 * 而 `172.x` 开头的裸 IP 在公网上几乎见不到，所以一律按校内地址看待：
 * 头和路的「头歌」就是 `172.51.254.54`，不这么判的话老师在家点开永远是打不开的那个。
 */
function looksLikeCampusAddress(url: string): boolean {
  try {
    const { hostname } = new URL(url)
    if (isPrivateHost(hostname)) return true
    return /^(?:10|172|192)\./u.test(hostname)
  } catch {
    return false
  }
}

function altKind(url: string): NavAlt['kind'] {
  return looksLikeCampusAddress(url) ? 'lan' : 'mirror'
}

/**
 * 带超时和 UA 的 GET。
 *
 * `redirect: 'manual'` 是必须的：站点的跳转中间页有两条路径 ——
 * 一种是 200 的「即将跳转」HTML（里面列出主/备地址），
 * 另一种直接 302 到目标站。要是跟随了 302，我们就会去解析**目标站自己的首页**，
 * 把它的推广链接当成导航地址（实测中国知网会被抓成 `study.cnki.net`）。
 */
async function request(url: string, redirect: RequestRedirect = 'follow'): Promise<Response> {
  const response = await fetch(url, {
    headers: { 'user-agent': USER_AGENT, accept: 'text/html,image/*' },
    redirect,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT),
  })
  if (!response.ok && (response.status < 300 || response.status >= 400)) throw new Error(`HTTP ${response.status} ${url}`)
  return response
}

/**
 * 取一条链接的真实地址（可能带内网备用）。
 *
 * 两条路径都要认：302 直接跳转时用 `location`，200 的跳转中间页里解析出主/备地址。
 */
async function resolveAddresses(card: RawCard): Promise<Pick<NavLink, 'url' | 'alt'>> {
  const response = await request(`${SOURCE}index.php?c=click&id=${card.id}`, 'manual')
  if (response.status >= 300 && response.status < 400) {
    const location = response.headers.get('location')
    if (location === null) return pickAddresses([], card.url)
    return pickAddresses([new URL(location, SOURCE).href], card.url)
  }
  return pickAddresses(parseClickTargets(await response.text()), card.url)
}

/** 抓索引页 + 逐条补备用地址 +（可选）下载图标，产出一份目录。 */
export async function scrapeNavCatalog(options: { withIcons?: boolean; onProgress?: (done: number, total: number) => void } = {}): Promise<NavCatalog> {
  const indexHtml = await (await request(SOURCE)).text()
  const raw = parseNavIndex(indexHtml)
  const cards = raw.flatMap(category => category.cards)
  if (cards.length === 0) throw new Error('导航站点结构可能改版：没有解析到任何链接')

  let done = 0
  const progress = (): void => {
    done++
    options.onProgress?.(done, cards.length)
  }

  /*
   * 每条都去中间页拿候选地址。失败就只用卡片自带的 data-url —— 
   * 少一个备用地址不致命，整条丢掉才是问题。
   */
  const resolved = await mapLimit(cards, CONCURRENCY, async (card) => {
    try {
      return await resolveAddresses(card)
    } catch {
      return pickAddresses([], card.url)
    } finally {
      progress()
    }
  })

  const icons = options.withIcons === true
    ? await mapLimit(cards, CONCURRENCY, async (card) => fetchIcon(card.iconSrc))
    : cards.map(() => undefined)

  const links: NavLink[] = cards.map((card, index) => ({
    id: card.id,
    title: card.title,
    short: shortLabel(card.title),
    url: resolved[index].url,
    ...(resolved[index].alt === undefined ? {} : { alt: resolved[index].alt }),
    desc: card.desc,
    domain: domainOf(resolved[index].url),
    ...(icons[index] === undefined ? {} : { icon: icons[index] }),
  }))

  const byId = new Map(links.map(link => [link.id, link]))

  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    source: SOURCE,
    categories: raw
      .map((category): NavCategory => ({
        id: category.id,
        title: category.title,
        links: category.cards.map(card => byId.get(card.id)).filter((link): link is NavLink => link !== undefined),
      }))
      .filter(category => category.links.length > 0),
  }
}

/**
 * 下载一张图标并转成 data URL。
 *
 * 大图先试着缩小再内联；PNG 没有可用的编码器（依赖里只有 jpeg-js），
 * 超限就直接放弃，客户端用首字色块兜底 —— 60 个外链图标里总有几个是糊的，
 * 不值得为它们引一整套图像库。
 */
async function fetchIcon(src: string): Promise<string | undefined> {
  const url = src === '' ? '' : new URL(src, SOURCE).href
  if (url === '') return undefined
  try {
    const response = await request(url)
    const type = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
    if (!type.startsWith('image/')) return undefined
    const buffer = Buffer.from(await response.arrayBuffer())
    if (buffer.byteLength <= ICON_LIMIT) return `data:${type};base64,${buffer.toString('base64')}`
    if (type !== 'image/jpeg') return undefined
    return shrinkJpeg(buffer)
  } catch {
    return undefined
  }
}

/** 把大 JPEG 缩到 ICON_EDGE 见方再内联。 */
function shrinkJpeg(buffer: Buffer): string | undefined {
  try {
    const image = jpeg.decode(buffer, { useTArray: true })
    const edge = ICON_EDGE
    const target = new Uint8Array(edge * edge * 4)
    for (let y = 0; y < edge; y++) {
      const sourceY = Math.min(image.height - 1, Math.floor((y * image.height) / edge))
      for (let x = 0; x < edge; x++) {
        const sourceX = Math.min(image.width - 1, Math.floor((x * image.width) / edge))
        const from = (sourceY * image.width + sourceX) * 4
        const to = (y * edge + x) * 4
        target[to] = image.data[from]
        target[to + 1] = image.data[from + 1]
        target[to + 2] = image.data[from + 2]
        target[to + 3] = image.data[from + 3]
      }
    }
    const encoded = jpeg.encode({ data: target, width: edge, height: edge }, 72)
    if (encoded.data.byteLength > ICON_LIMIT) return undefined
    return `data:image/jpeg;base64,${Buffer.from(encoded.data).toString('base64')}`
  } catch {
    return undefined
  }
}

/** 限并发地跑一批任务，保持结果顺序。 */
async function mapLimit<T, R>(items: readonly T[], limit: number, run: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length)
  let cursor = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const index = cursor++
      if (index >= items.length) return
      results[index] = await run(items[index], index)
    }
  })
  await Promise.all(workers)
  return results
}

/**
 * 刷新时保留旧图标。
 *
 * 图标和链接是两件事：链接可能天天加，图标则基本不变。
 * 刷新只抓链接（60 条中间页已经够慢了），图标按 URL 从上一份目录里继承，
 * 新链接第一次刷新时没有图标，等下次发布快照才补 —— 期间显示首字色块。
 */
export function inheritIcons(next: NavCatalog, previous: NavCatalog | null): NavCatalog {
  if (previous === null) return next
  const icons = new Map<string, string>()
  for (const link of previous.categories.flatMap(category => category.links)) {
    if (link.icon !== undefined) icons.set(link.url, link.icon)
  }
  return {
    ...next,
    categories: next.categories.map(category => ({
      ...category,
      links: category.links.map(link => (link.icon === undefined && icons.has(link.url) ? { ...link, icon: icons.get(link.url)! } : link)),
    })),
  }
}

/** 缓存文件位置。 */
export function navCachePath(): string {
  return path.join(homedir(), '.dsh', 'shzgczyjsxy-nav-links.json')
}

/** 读缓存；文件不存在或内容坏了都返回 null，调用方回退到内置快照。 */
export async function readCachedCatalog(): Promise<NavCatalog | null> {
  try {
    const text = await readFile(navCachePath(), 'utf8')
    const parsed: unknown = JSON.parse(text)
    return isCatalog(parsed) ? parsed : null
  } catch {
    return null
  }
}

/** 写缓存。写不进去只记日志，不影响这次请求的结果。 */
export async function writeCachedCatalog(catalog: NavCatalog): Promise<void> {
  const file = navCachePath()
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, JSON.stringify(catalog), 'utf8')
}

/** 粗校验：只认结构对得上的缓存，避免改版后的残留文件把界面搞崩。 */
function isCatalog(value: unknown): value is NavCatalog {
  if (typeof value !== 'object' || value === null) return false
  const candidate = value as { version?: unknown; categories?: unknown; updatedAt?: unknown }
  if (candidate.version !== 1 || typeof candidate.updatedAt !== 'string' || !Array.isArray(candidate.categories)) return false
  return candidate.categories.every(category => typeof category === 'object' && category !== null
    && typeof (category as { title?: unknown }).title === 'string'
    && Array.isArray((category as { links?: unknown }).links))
}
