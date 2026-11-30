/**
 * 首页导航的样式。
 *
 * 几点形状上的约束（都是宿主 hero 的既有结构）：
 *   - 落点是 `_composerHero > :first-child > _stack`，父容器默认只有 768px 宽，
 *     60 个入口挤在里面只能排两列，所以这里单独把它放宽到 1080px；
 *     输入框的宽度由宿主的 `--dsh-composer-card-max-width` 控制，**不受影响**。
 *   - `_stack` 是 `align-items:center` 的纵向 flex，子元素默认会被居中，
 *     卡片网格需要显式 `width:100%` + `text-align:left`。
 *   - 一有草稿就整块消失太跳（原建议卡是 `visibility:hidden`）。
 *     这里改成用 `grid-template-rows: 1fr → 0fr` 做高度过渡，
 *     不必猜一个 `max-height`，列表再长也不会被截断。
 */

export const NAV_HOME_STYLE = `
[data-phase=hero] [class*="_composerHero"]>:first-child{max-width:1080px}
.dcu-nav-collapse{display:grid;grid-template-rows:1fr;width:100%;transition:grid-template-rows 200ms ease}
.dcu-nav-collapse[data-has-draft=true]{grid-template-rows:0fr}
.dcu-nav-clip{overflow:hidden;min-height:0;width:100%}
.dcu-nav{display:flex;flex-direction:column;gap:12px;width:100%;text-align:left;color:var(--dsw-alias-label-primary);font:13px/20px var(--dsw-font-family);transition:opacity 160ms ease}
.dcu-nav-collapse[data-has-draft=true] .dcu-nav{opacity:0;visibility:hidden;pointer-events:none}
.dcu-nav-bar{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;width:100%}
.dcu-nav-tabs{display:flex;align-items:center;flex-wrap:wrap;gap:4px;min-width:0}
.dcu-nav-tab{appearance:none;border:0;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;padding:5px 10px;border-radius:999px;cursor:pointer;white-space:nowrap;transition:background-color 120ms,color 120ms}
.dcu-nav-tab:hover{background:color-mix(in srgb,var(--dsw-alias-label-primary) 5%,transparent)}
.dcu-nav-tab[data-active=true]{background:color-mix(in srgb,var(--dsw-alias-label-primary) 9%,transparent);color:var(--dsw-alias-label-primary);font-weight:500}
.dcu-nav-search{display:flex;align-items:center;gap:6px;min-width:180px;flex:1 1 180px;max-width:260px;padding:5px 11px;border-radius:999px;background:color-mix(in srgb,var(--dsw-alias-label-primary) 4%,transparent);color:var(--dsw-alias-label-secondary)}
.dcu-nav-search:focus-within{background:color-mix(in srgb,var(--dsw-alias-label-primary) 7%,transparent)}
.dcu-nav-search input{appearance:none;-webkit-appearance:none;border:0;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;width:100%;min-width:0;outline:none}
.dcu-nav-search input::-webkit-search-cancel-button{display:none}
/*
 * 导航内容区自己滚动。
 *
 * 默认平铺全部分类（60 条），整页铺开会把宿主输入框顶到屏幕外面；
 * 这个上限大约等于「标题 + 4 行卡片」，再长就在区域内滚。
 */
.dcu-nav-body{width:100%;max-height:min(56vh,520px);overflow-y:auto;overscroll-behavior:contain;scrollbar-width:thin;padding-right:2px}
.dcu-nav-body[data-overflow=true]{-webkit-mask-image:linear-gradient(to bottom,#000 calc(100% - 18px),transparent);mask-image:linear-gradient(to bottom,#000 calc(100% - 18px),transparent)}
.dcu-nav-body::-webkit-scrollbar{width:6px}
.dcu-nav-body::-webkit-scrollbar-thumb{border-radius:3px;background:color-mix(in srgb,var(--dsw-alias-label-primary) 16%,transparent)}
.dcu-nav-body::-webkit-scrollbar-track{background:transparent}
.dcu-nav-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(168px,1fr));gap:8px;width:100%}
.dcu-nav-card{position:relative;display:flex;min-width:0;border:1px solid color-mix(in srgb,var(--dsw-alias-label-primary) 9%,transparent);border-radius:12px;background:transparent;transition:background-color 140ms,border-color 140ms}
.dcu-nav-card:hover{background:color-mix(in srgb,var(--dsw-alias-label-primary) 5%,transparent);border-color:color-mix(in srgb,var(--dsw-alias-label-primary) 20%,transparent)}
.dcu-nav-main{display:grid;grid-template-columns:20px minmax(0,1fr);grid-template-areas:"icon name" "icon meta";column-gap:9px;row-gap:1px;align-items:center;width:100%;min-width:0;padding:9px 12px;color:inherit;text-decoration:none;font:inherit}
.dcu-nav-main:focus-visible{outline:2px solid var(--dsw-alias-label-primary);outline-offset:2px;border-radius:12px}
.dcu-nav-icon{grid-area:icon;display:flex;align-items:center;justify-content:center;width:20px;height:20px;border-radius:5px;overflow:hidden;flex:none}
.dcu-nav-icon img{display:block;width:20px;height:20px;object-fit:contain}
.dcu-nav-initial{display:flex;align-items:center;justify-content:center;width:20px;height:20px;border-radius:5px;font-size:11px;font-weight:600;line-height:1;color:#fff}
.dcu-nav-name{grid-area:name;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dcu-nav-meta{grid-area:meta;font-size:11px;line-height:14px;color:var(--dsw-alias-label-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dcu-nav-alt{position:absolute;top:6px;right:6px;z-index:1;display:flex;align-items:center;justify-content:center;width:16px;height:16px;border-radius:50%;font-size:10px;line-height:1;text-decoration:none;color:var(--dsw-alias-label-secondary);background:color-mix(in srgb,var(--dsw-alias-label-primary) 10%,transparent);opacity:.6;transition:opacity 120ms}
.dcu-nav-card:hover .dcu-nav-alt,.dcu-nav-alt:hover,.dcu-nav-alt:focus-visible{opacity:1}
.dcu-nav-group{display:flex;flex-direction:column;gap:8px;width:100%}
.dcu-nav-group-title{display:flex;align-items:baseline;gap:6px;margin:8px 0 0;font-size:12px;font-weight:600;color:var(--dsw-alias-label-secondary);text-align:left}
.dcu-nav-group-title span{font-weight:400;opacity:.65}
.dcu-nav-empty{margin:4px 0;font-size:12px;color:var(--dsw-alias-label-secondary)}
.dcu-nav-foot{display:flex;align-items:center;justify-content:space-between;gap:10px;width:100%;font-size:12px;color:var(--dsw-alias-label-secondary)}
.dcu-nav-count{white-space:nowrap}
.dcu-nav-stamp{display:inline-flex;align-items:center;gap:8px;min-width:0}
.dcu-nav-stamp[data-failed=true]{color:var(--dsw-alias-label-warning,#d97706)}
.dcu-nav-refresh{display:inline-flex;align-items:center;gap:4px;appearance:none;border:0;background:transparent;color:inherit;font:inherit;padding:3px 6px;border-radius:6px;cursor:pointer}
.dcu-nav-refresh:hover{background:color-mix(in srgb,var(--dsw-alias-label-primary) 6%,transparent)}
.dcu-nav-refresh:disabled{opacity:.6;cursor:default}
.dcu-nav-spin{animation:dcu-nav-spin 900ms linear infinite}
@keyframes dcu-nav-spin{to{transform:rotate(360deg)}}
@container dcu-new-conversation (width < 900px){
  .dcu-nav-grid{grid-template-columns:repeat(auto-fill,minmax(148px,1fr))}
}
@container dcu-new-conversation (width < 620px){
  .dcu-nav-grid{grid-template-columns:repeat(2,minmax(0,1fr))}
  .dcu-nav-search{flex-basis:100%;max-width:none}
}
@media(prefers-reduced-motion:reduce){
  .dcu-nav-collapse,.dcu-nav-card{transition:none}
  .dcu-nav-spin{animation-duration:2.4s}
}
`
