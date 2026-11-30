/**
 * 首页导航：把「今日已打卡上班」下面的建议卡片换成学院导航站的 60 个入口。
 *
 * ## 为什么还走 portal
 *
 * 宿主的 hero 是它自己渲染的（`data-phase=hero` 里的 `_composerHero`），
 * 插件没有对应的插槽可以「填进去」。现有做法是往它的 stack 容器里 portal 一块
 * 自己的 DOM —— 标题、工具条、输入框全部保持宿主原生，卸载插件即恢复。
 *
 * ## 数据从哪来
 *
 * 首屏用随包发布的内置快照（`nav-links-data.ts`，构建期抓取，图标是 data URL，
 * 所以首屏不发任何外部请求）。挂载后再问 Host 要一次缓存数据：老师点过「刷新」
 * 之后，这里就能拿到比快照更新的版本。刷新失败不影响展示，最多是数据旧一点。
 */

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { RotateCw, Search } from 'lucide-react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import { CODEX_UI_API_ENDPOINTS } from '../business-api.ts'
import { NAV_CATALOG } from './nav-links-data.ts'
import { allLinks, type NavAlt, type NavCatalog, type NavLink } from '../nav-links-types.ts'
import { NS } from './locales.ts'
import type { DraftPresenceSource } from './new-conversation-draft.ts'

/** 「全部」用这个虚拟分类表示（不是站点里的真实分类）。 */
const ALL_VIEW = 'all'

const emptyDraft: DraftPresenceSource = { getSnapshot: () => false, subscribe: () => () => {} }

/** 只贡献自己的 portal，不搬动标题、工具条或编辑器。 */
export function NavHome({ t, draftSource = emptyDraft }: PropsLocale<typeof NS> & { draftSource?: DraftPresenceSource }) {
  const hasDraft = useSyncExternalStore(draftSource.subscribe, draftSource.getSnapshot, emptyDraft.getSnapshot)
  const [target, setTarget] = useState<HTMLElement | null>(null)

  useEffect(() => {
    /* 宿主会在会话间重建 hero 节点，所以跟着 DOM 变化重新找落点。 */
    const sync = () => setTarget(document.querySelector('[data-phase=hero] [class*="_composerHero"]>:first-child>[class$="_stack"]'))
    sync()
    const observer = new MutationObserver(sync)
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-phase'] })
    return () => observer.disconnect()
  }, [])

  return target === null ? null : createPortal(<NavBoard t={t} hasDraft={hasDraft} />, target)
}

type NavBoardProps = PropsLocale<typeof NS> & { hasDraft: boolean }

/** 首页内容本体。导出是为了让布局校验脚本能直接渲染静态标记（走 renderToStaticMarkup）。 */
export function NavBoard({ t, hasDraft }: NavBoardProps) {
  const [catalog, setCatalog] = useState<NavCatalog>(NAV_CATALOG)
  const [view, setView] = useState<string>(ALL_VIEW)
  const [query, setQuery] = useState('')
  const [refreshing, setRefreshing] = useState(false)
  const [failed, setFailed] = useState(false)

  const total = useMemo(() => allLinks(catalog).length, [catalog])

  const adopt = useCallback((next: unknown) => {
    const parsed = parseCatalogResponse(next)
    if (parsed === null) return
    /* 缓存比内置快照旧就不用替换，避免装新版本后反而显示旧数据。 */
    setCatalog(current => (parsed.updatedAt >= current.updatedAt ? parsed : current))
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    void (async () => {
      try {
        const response = await fetch(CODEX_UI_API_ENDPOINTS.navLinks, { signal: controller.signal, headers: { accept: 'application/json' } })
        if (!response.ok) return
        adopt(await response.json() as unknown)
      } catch { /* 读不到缓存就用内置快照，界面不需要提示 */ }
    })()
    return () => controller.abort()
  }, [adopt])

  const refresh = useCallback(() => {
    if (refreshing) return
    setRefreshing(true)
    setFailed(false)
    void (async () => {
      try {
        const response = await fetch(CODEX_UI_API_ENDPOINTS.navLinks, { method: 'POST' })
        const payload = await response.json().catch(() => null) as unknown
        if (!response.ok) throw new Error('refresh failed')
        adopt(payload)
      } catch {
        setFailed(true)
      } finally {
        setRefreshing(false)
      }
    })()
  }, [adopt, refreshing])

  const matched = useMemo(() => {
    const keyword = query.trim().toLowerCase()
    if (keyword === '') return null
    return allLinks(catalog).filter(link => [link.short, link.title, link.desc, link.domain]
      .some(field => field.toLowerCase().includes(keyword)))
  }, [catalog, query])

  const categories = catalog.categories
  const active = matched === null && view !== ALL_VIEW
    ? categories.find(category => category.id === view)
    : undefined

  /*
   * 内容区被高度上限截断时加一层底部渐隐，否则会刚好切在卡片中间，
   * 看起来像渲染坏了。窗口变宽变窄也会改变换行行数，所以跟着 resize 重算。
   */
  const bodyRef = useRef<HTMLDivElement>(null)
  const [overflowing, setOverflowing] = useState(false)
  useEffect(() => {
    const node = bodyRef.current
    if (node === null) return
    const update = (): void => setOverflowing(node.scrollHeight > node.clientHeight + 1)
    update()
    window.addEventListener('resize', update)
    return () => window.removeEventListener('resize', update)
  }, [view, query, catalog, hasDraft])

  return <div className="dcu-nav-collapse" data-has-draft={hasDraft}>
    <div className="dcu-nav-clip">
      <section className="dcu-nav" aria-hidden={hasDraft} aria-label={t('nav.label')}>
        <div className="dcu-nav-bar">
          <div className="dcu-nav-tabs" role="tablist" aria-label={t('nav.categories')}>
            <Tab active={matched === null && view === ALL_VIEW} onClick={() => { setView(ALL_VIEW); setQuery('') }}>{t('nav.all')}</Tab>
            {categories.map(category => <Tab key={category.id} active={matched === null && view === category.id}
              onClick={() => { setView(category.id); setQuery('') }}>{category.title}</Tab>)}
          </div>
          <label className="dcu-nav-search">
            <Search aria-hidden="true" size={13} />
            <input type="search" value={query} placeholder={t('nav.search', { count: total })}
              aria-label={t('nav.search', { count: total })}
              onChange={event => { setQuery(event.target.value) }} />
          </label>
        </div>

        {/* 60 条全铺会很高，这里让导航自己滚，输入框就不会被顶到屏幕外。 */}
        <div className="dcu-nav-body" ref={bodyRef} data-overflow={overflowing}>
          {matched !== null
            ? <Grid t={t} links={matched} empty={t('nav.empty', { keyword: query.trim() })} />
            : view === ALL_VIEW || active === undefined
              ? <>{categories.map(category => <section className="dcu-nav-group" key={category.id}>
                <h3 className="dcu-nav-group-title">{category.title}<span>{category.links.length}</span></h3>
                <Grid t={t} links={category.links} empty="" />
              </section>)}</>
              : <Grid t={t} links={active.links} empty="" />}
        </div>

        <div className="dcu-nav-foot">
          <span className="dcu-nav-count">{t('nav.count', { categories: categories.length, links: total })}</span>
          <span className="dcu-nav-stamp" data-failed={failed}>
            {failed ? t('nav.failed') : t('nav.updated', { time: stamp(catalog.updatedAt) })}
            <button type="button" className="dcu-nav-refresh" onClick={refresh} disabled={refreshing}
              aria-label={t('nav.refresh')} title={t('nav.refresh')}>
              <RotateCw className={refreshing ? 'dcu-nav-spin' : undefined} aria-hidden="true" size={12} />
              {refreshing ? t('nav.refreshing') : null}
            </button>
          </span>
        </div>
      </section>
    </div>
  </div>
}

function Tab({ active, onClick, children }: { active: boolean; onClick: () => void; children: string }) {
  return <button type="button" role="tab" aria-selected={active} className="dcu-nav-tab" data-active={active} onClick={onClick}>{children}</button>
}

function Grid({ t, links, empty }: { t: NavBoardProps['t']; links: NavLink[]; empty: string }) {
  if (links.length === 0) return empty === '' ? null : <p className="dcu-nav-empty">{empty}</p>
  return <div className="dcu-nav-grid">{links.map(link => <Card key={link.id} t={t} link={link} />)}</div>
}

function Card({ t, link }: { t: NavBoardProps['t']; link: NavLink }) {
  const tip = [link.title, link.desc, link.url].filter(part => part !== '').join('\n')
  return <div className="dcu-nav-card">
    <a className="dcu-nav-main" href={link.url} target="_blank" rel="noreferrer" title={tip}>
      <span className="dcu-nav-icon" aria-hidden="true">
        {link.icon === undefined
          ? <span className="dcu-nav-initial" style={{ background: `hsl(${hue(link.domain)} 52% 46%)` }}>{link.short.slice(0, 1)}</span>
          : <img src={link.icon} alt="" width={20} height={20} loading="lazy" decoding="async" />}
      </span>
      <span className="dcu-nav-name">{link.short}</span>
      <span className="dcu-nav-meta">{link.domain}</span>
    </a>
    {link.alt === undefined ? null : <AltBadge t={t} alt={link.alt} />}
  </div>
}

/** 备用地址：少数条目有校内网入口，单独给小按钮，别和主链接抢点击。 */
function AltBadge({ t, alt }: { t: NavBoardProps['t']; alt: NavAlt }) {
  const label = t(alt.kind === 'lan' ? 'nav.alt.lan' : 'nav.alt.mirror')
  return <a className="dcu-nav-alt" href={alt.url} target="_blank" rel="noreferrer" data-kind={alt.kind}
    title={alt.url} aria-label={`${label}：${alt.url}`}>{label.slice(0, 1)}</a>
}

/** 由域名推一个稳定的色相，给没有图标的条目不重样地配色。 */
function hue(seed: string): number {
  let hash = 0
  for (let index = 0; index < seed.length; index++) hash = (hash * 31 + seed.charCodeAt(index)) % 360
  return hash
}

/** `2026-11-30T18:40:12.000Z` → `11-30 18:40`（本地时区）。 */
function stamp(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** 校验 Host 返回的目录；结构不对就当没拿到，保留当前数据。 */
function parseCatalogResponse(payload: unknown): NavCatalog | null {
  const candidate = (payload as { catalog?: unknown } | null)?.catalog
  if (typeof candidate !== 'object' || candidate === null) return null
  const catalog = candidate as NavCatalog
  if (catalog.version !== 1 || typeof catalog.updatedAt !== 'string' || !Array.isArray(catalog.categories)) return null
  return catalog
}
