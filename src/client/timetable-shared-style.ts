/**
 * 课表类页面共用的基础样式。
 *
 * 这里放的是「多个课表视图都要用」的通用件：按钮、提示条、加载态、间距。
 * 抽出来的原因：带班课表曾直接用了教师课表的 class 名（dcu-ttv-reload 等），
 * 却没有引入定义这些 class 的样式，按钮就退化成浏览器默认样式 —— 又粗又丑。
 * 样式跟着 class 走，谁用谁引入，不再依赖「另一个组件恰好渲染了这段 CSS」。
 */
export const TIMETABLE_SHARED_STYLE = `
/* ---- 布局 ---- */
.dcu-ttv-spacer{flex:1}

/* ---- 次要按钮：刷新、管理、返回等 ---- */
.dcu-ttv-reload{appearance:none;font:inherit;font-size:12px;line-height:18px;padding:4px 10px;border-radius:6px;border:1px solid rgba(0,0,0,.12);background:var(--dsw-alias-bg-base,#fff);color:var(--dcu-ttw-head,#41524a);cursor:pointer;transition:background .14s ease,border-color .14s ease,color .14s ease}
.dcu-ttv-reload:hover{border-color:rgba(21,169,60,.55);color:#127a2e;background:rgba(21,169,60,.06)}
body[data-ds-dark-theme] .dcu-ttv-reload{border-color:rgba(255,255,255,.16);background:#242827;color:#c3cec7}
body[data-ds-dark-theme] .dcu-ttv-reload:hover{color:#7fd79a;border-color:rgba(21,169,60,.5)}

/* ---- 主按钮：筛选、开始使用等 ---- */
.dcu-ttv-apply{appearance:none;position:relative;display:inline-flex;align-items:center;gap:6px;font:inherit;font-size:12px;font-weight:600;line-height:18px;padding:4px 12px;border-radius:6px;border:1px solid rgba(0,0,0,.12);background:var(--dsw-alias-bg-base,#fff);color:var(--dcu-ttw-head,#41524a);cursor:pointer;transition:background .16s ease,border-color .16s ease,color .16s ease,box-shadow .16s ease}
.dcu-ttv-apply:hover{border-color:#15a93c;color:#127a2e;background:rgba(21,169,60,.08)}
body[data-ds-dark-theme] .dcu-ttv-apply{border-color:rgba(255,255,255,.16);background:#242827;color:#c3cec7}
body[data-ds-dark-theme] .dcu-ttv-apply:hover{color:#7fd79a;border-color:rgba(21,169,60,.5)}

/* ---- 提示条：错误、空态、部分失败 ---- */
.dcu-ttv-notice{display:flex;flex-direction:column;gap:3px;padding:10px 12px;border-radius:8px;font-size:12.5px;line-height:18px;border:1px solid rgba(0,0,0,.08);background:#fdf3e2;color:#7a5312}
body[data-ds-dark-theme] .dcu-ttv-notice{background:rgba(186,124,26,.16);border-color:rgba(186,124,26,.3);color:#f0d3a4}
/* 提示条里的按钮不要被上面两行的 color 影响，保持按钮自己的配色 */
.dcu-ttv-notice .dcu-ttv-apply{align-self:flex-start;margin-top:2px;color:inherit;border-color:currentColor}

/* ---- 加载态 ---- */
.dcu-ttv-loading{display:inline-flex;align-items:center;gap:8px;padding:8px 12px;border-radius:8px;font-size:12.5px;line-height:18px;background:color-mix(in srgb,var(--dcu-sidebar-primary,#20372a) 5%,transparent);color:var(--dcu-sidebar-secondary,#42504a)}
body[data-ds-dark-theme] .dcu-ttv-loading{background:rgba(255,255,255,.06);color:rgba(255,255,255,.78)}

/* ---- 横向滚动容器（与课表网格配套） ---- */
.dcu-ttw-scroll{overflow-x:auto;overflow-y:hidden;max-width:100%}
`
