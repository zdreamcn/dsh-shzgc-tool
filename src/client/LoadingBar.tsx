/**
 * 统一的加载进度提示。
 *
 * 之前各处加载态长得不一样：
 *   - 课表用 `.dcu-ttv-loading`（转圈 + 灰底行内块）
 *   - 学生成绩的筛选区刚加了一条独立的绿色提示条
 * 两种都只是「有个东西在转」，看不出进度，也不知道还要等多久。
 *
 * 这里统一成：**一条不确定态进度条 + 当前阶段的文字**。
 * 调用方按实际阶段给出 label（比如「正在探测账号角色」「正在加载筛选条件」），
 * 让用户知道卡在哪一步，而不是只看到一个转圈。
 */

export type LoadingBarProps = {
  /** 当前在做什么，显示在进度条下方。 */
  label: string
  /**
   * 已完成的比例（0~1）。不传就是不确定态（来回跑的动画），
   * 因为上游接口没法给真实进度，硬编一个百分比反而是骗人。
   */
  progress?: number
  /** 数据属性，供测试和外部定位用。 */
  testId?: string
}

/** 进度条 + 阶段文字。 */
export function LoadingBar({ label, progress, testId }: LoadingBarProps) {
  const determinate = progress !== undefined && progress > 0
  const percent = determinate ? Math.min(100, Math.max(0, Math.round(progress * 100))) : 0
  return <div className="dcu-loading" role="status" aria-live="polite" data-dcu-loading-bar={testId ?? ''}>
    <div
      className="dcu-loading-track"
      data-mode={determinate ? 'determinate' : 'indeterminate'}
      role={determinate ? 'progressbar' : undefined}
      aria-valuenow={determinate ? percent : undefined}
      aria-valuemin={determinate ? 0 : undefined}
      aria-valuemax={determinate ? 100 : undefined}
    >
      <span className="dcu-loading-fill" style={determinate ? { width: `${percent}%` } : undefined} />
    </div>
    <span className="dcu-loading-label">{label}</span>
  </div>
}

/**
 * 进度条样式。放进各页面的样式表里一起渲染。
 *
 * 用学院绿做进度色（与侧栏主色一致），轨道半透明，
 * 深浅色主题各一套；尊重「减少动态效果」偏好。
 */
export const LOADING_STYLE = `
.dcu-loading{display:flex;flex-direction:column;gap:6px;min-width:220px}
.dcu-loading-track{position:relative;height:3px;border-radius:2px;overflow:hidden;background:rgba(21,169,60,.16)}
body[data-ds-dark-theme] .dcu-loading-track{background:rgba(21,169,60,.24)}
.dcu-loading-fill{position:absolute;inset:0 auto 0 0;border-radius:2px;background:#15a93c}
/* 不确定态：一段高亮在轨道上来回跑，表示「正在进行但进度未知」 */
.dcu-loading-track[data-mode=indeterminate] .dcu-loading-fill{width:35%;animation:dcu-loading-slide 1.1s ease-in-out infinite}
.dcu-loading-track[data-mode=determinate] .dcu-loading-fill{transition:width .3s ease}
.dcu-loading-label{font-size:11.5px;line-height:16px;color:var(--dcu-ttw-slot,#78857e)}
body[data-ds-dark-theme] .dcu-loading-label{color:#94a29a}
@keyframes dcu-loading-slide{
  0%{left:-35%}
  100%{left:100%}
}
@media (prefers-reduced-motion:reduce){
  .dcu-loading-track[data-mode=indeterminate] .dcu-loading-fill{animation:none;width:100%;opacity:.5}
  .dcu-loading-track[data-mode=determinate] .dcu-loading-fill{transition:none}
}
`
