/**
 * 会话首页 hero 品牌 mark：占用宿主的 `conversation.hero.brand.mark` 单槽位。
 *
 * 宿主把该槽位渲染在 `<span class="_fishHitbox">` 里，并传入 `{ size: 34, className: css.fish }`。
 * 这个 slot 在 host 侧没有默认占用者（只有一条兜底的动画小鱼），所以注册本组件即可替换。
 *
 * 尺寸策略：宿主默认只给 34px，而本插件的 new-conversation-style 会把新建页 hitbox 强制成 46px。
 * 因此 img 按像素分两档：默认取 `--dcu-hero-brand-size`（来自 owner props 的 size=34），
 * 新建页档用与宿主同形的选择器提到 46px。不能指望 `_fishHitbox>svg` 那类宿主规则，本 mark 是 img。
 */
import { useLayoutEffect, useSyncExternalStore } from 'react'
import type { CSSProperties } from 'react'
import { BRAND_LOGO_URL } from './brand-asset.ts'
import { getCurrentSessionIsExpert, subscribeCurrentSessionIsExpert } from '../expert-sessions.ts'

/** 宿主传给 hero 品牌 mark 的 owner props（见 ui-conversation 的 HeroBrandMarkOwnerProps）。 */
export interface HeroBrandMarkProps {
  /** 宿主请求的方形边长（像素）；默认为 34，新建页样式会覆盖为 46。 */
  size: number
  /** 宿主保留的 mark 几何类名（CSS Modules 哈希），必须继续挂到 img 上以保留悬停命中区。 */
  className?: string | undefined
}

/** 品牌 mark 样式表的 DOM id；同一页面只注入一份。 */
export const HERO_BRAND_STYLE_ID = 'dcu-hero-brand-style'

/** 品牌 mark 的类名，供样式与自检脚本使用。 */
export const HERO_BRAND_MARK_CLASS = 'dcu-hero-brand-mark'

/**
 * 品牌 mark 样式。
 *
 * 关键点：不能靠 `width:100%` 去填满宿主的 fishHitbox——hitbox 是 `display:inline-flex` 且没有
 * 显式宽高（shrink-to-fit），百分比尺寸在它里面是循环依赖，浏览器会退化成 auto。
 * 所以直接按像素给尺寸，并复刻宿主/本插件对 hitbox 的两档规则：
 * - 默认档：`--dcu-hero-brand-size`（来自 owner props，宿主传 34）。
 * - 新建页档：`[data-phase=hero]` 下 hitbox 被 new-conversation-style 强制成 46px，这里用同形选择器
 *   把 img 也提到 46px（该选择器在宿主 `>svg` 规则管不到 img，所以必须由本文件补上）。
 *   特异性 (0,4,0) 高于基础类规则，无需 !important。内嵌会话（`data-content-phase=hero`）没有这条
 *   46px 规则，因此不跟着放大——与另一份宿主样式保持同一档位。
 * 徽标是位图，宿主的 fish 游动动画会带来旋转模糊，这里显式关掉、保持锐利。
 */
export const HERO_BRAND_STYLE = `
.dcu-hero-brand-mark{display:block;flex:none;width:var(--dcu-hero-brand-size,34px);height:var(--dcu-hero-brand-size,34px);object-fit:contain;user-select:none;-webkit-user-drag:none;animation:none!important}
[data-phase=hero] [class*="_composerHero"] [class$="_fishHitbox"]>.dcu-hero-brand-mark{width:46px;height:46px}
`

let mountedMarks = 0

/** 注入品牌 mark 样式表；id 已存在时直接返回，避免重复 style 节点。 */
function ensureHeroBrandStyle(): void {
  if (typeof document === 'undefined' || document.head === null) return
  if (document.getElementById(HERO_BRAND_STYLE_ID) !== null) return
  const style = document.createElement('style')
  style.id = HERO_BRAND_STYLE_ID
  style.textContent = HERO_BRAND_STYLE
  document.head.append(style)
}

/** 卸载时按引用计数回收样式表：最后一个 mark 离开后页面不残留 style 节点。 */
function releaseHeroBrandStyle(): void {
  mountedMarks = Math.max(0, mountedMarks - 1)
  if (mountedMarks > 0 || typeof document === 'undefined') return
  document.getElementById(HERO_BRAND_STYLE_ID)?.remove()
}

/**
 * 渲染学院徽标，作为新建页标题前的品牌 mark。
 * @param props - 宿主 owner props：`size` 决定默认边长，`className` 继续挂到 img 上。
 * @returns 品牌 mark 的 img 元素。
 */
export function HeroBrandMark({ size, className }: HeroBrandMarkProps) {
  /*
   * 专家会话的首页不显示学校标识 —— 那一屏是「人培修订专家」的用法说明，
   * 学校 logo 会让人以为是普通会话。
   */
  const expert = useSyncExternalStore(
    subscribeCurrentSessionIsExpert,
    getCurrentSessionIsExpert,
    getCurrentSessionIsExpert,
  )
  if (expert) return null

  // useLayoutEffect 在首帧绘制前注入样式，避免 128px 原图闪成巨型图标。
  useLayoutEffect(() => {
    ensureHeroBrandStyle()
    mountedMarks += 1
    return releaseHeroBrandStyle
  }, [])
  const style = { '--dcu-hero-brand-size': `${size}px` } as CSSProperties
  return (
    <img
      className={className === undefined || className === '' ? HERO_BRAND_MARK_CLASS : `${HERO_BRAND_MARK_CLASS} ${className}`}
      style={style}
      src={BRAND_LOGO_URL}
      alt=""
      aria-hidden="true"
      draggable={false}
      decoding="async"
    />
  )
}
