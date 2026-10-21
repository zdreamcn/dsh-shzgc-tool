import { useSyncExternalStore } from 'react'
import type { NavigationHistory } from './navigation-history.ts'

/**
 * Windows 标题栏左侧的导航控件。
 *
 * 当前产品决定：标题栏左侧不再展示「后退 / 前进」，以保证顶部干净。
 * 历史能力本身保留在 NavigationHistory 中，将来需要时把下面这个开关改成 true
 * 即可恢复渲染，其余代码无需改动。
 *
 * 开关做成函数而非常量，测试可以传入 visible 覆盖两条分支，生产路径行为不变。
 */
export function titlebarNavigationEnabled(): boolean {
  return false
}

export const DESKTOP_NAVIGATION_CONTROLS_STYLE = `
.dcu-desktop-navigation{display:none}
html[data-windows-titlebar] .dcu-desktop-navigation[data-dcu-show=true]{display:flex;position:fixed;left:12px;top:calc((var(--dsh-windows-titlebar-height,40px) - 28px)/2);gap:8px;z-index:30;-webkit-app-region:no-drag}
html[data-windows-titlebar] .dcu-desktop-navigation[data-dcu-show=true] button{appearance:none;display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;padding:0;border:0;border-radius:50%;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer;-webkit-app-region:no-drag}
html[data-windows-titlebar] .dcu-desktop-navigation[data-dcu-show=true] button:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
html[data-windows-titlebar] .dcu-desktop-navigation[data-dcu-show=true] button:disabled{opacity:.35;cursor:default}
html[data-windows-titlebar] .dcu-desktop-navigation[data-dcu-show=true] button:focus-visible{outline:2px solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}
html[data-windows-titlebar][data-fullscreen] .dcu-desktop-navigation{display:none}
`

/** 真正的按钮渲染；只有开关打开时才会被挂载。 */
function NavigationButtons({ history, t }: {
  history: NavigationHistory
  t: (key: 'navigation.back' | 'navigation.forward') => string
}) {
  const state = useSyncExternalStore(history.subscribe, history.getSnapshot, history.getSnapshot)
  return <div className="dcu-desktop-navigation" data-dcu-show="true">
    <style>{DESKTOP_NAVIGATION_CONTROLS_STYLE}</style>
    {(['back', 'forward'] as const).map(direction => <button key={direction} type="button"
      aria-label={t(`navigation.${direction}`)} title={t(`navigation.${direction}`)}
      disabled={direction === 'back' ? !state.canBack : !state.canForward} onClick={history[direction]}>
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path d={direction === 'back' ? 'M13 8H3m0 0 4-4M3 8l4 4' : 'M3 8h10m0 0-4-4m4 4-4 4'} stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </button>)}
  </div>
}

/**
 * 标题栏导航入口。
 * @param visible - 仅供测试覆盖；生产调用方不传，走 titlebarNavigationEnabled()。
 * @returns 关闭时返回 null，DOM 中不产生任何节点。
 */
export function DesktopNavigationControls({ history, t, visible = titlebarNavigationEnabled() }: {
  history: NavigationHistory
  t: (key: 'navigation.back' | 'navigation.forward') => string
  visible?: boolean
}) {
  if (!visible) return null
  return <NavigationButtons history={history} t={t} />
}
