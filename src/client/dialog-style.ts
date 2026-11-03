/**
 * 弹框的**统一样式**。
 *
 * ## 为什么要有这个文件
 *
 * 之前 `.dcu-exp-*` 和 `.dcu-yiban-*` 被各个页面**各自定义了一份**：
 *
 * | class | 定义在哪 | 差异 |
 * |---|---|---|
 * | `.dcu-exp-mask` / `.dcu-exp-panel` / `.dcu-exp-head` / `.dcu-exp-close` | `BatchExportDialog.tsx` 和 `StudentProfileView.tsx` 各一份 | 圆角 12px vs 14px、z-index、遮罩颜色都不同 |
 * | `.dcu-yiban-*`（登录框专用） | **只在** `LeaveApprovalView.tsx` | 学生资料页根本没定义 |
 *
 * CSS 是**全局**的：哪个页面的 `<style>` 后挂载、选择器谁更靠后，就用谁的。
 * 于是同一个 `YibanLoginDialog`：
 *
 *   - 在请假审批里打开 → 宽 460px，因为 `.dcu-yiban-panel` 覆盖了宽度
 *   - 在学生资料里打开 → 宽 720px、圆角 14px，还缺 `.dcu-yiban-*` 的一半样式
 *
 * 用户看到的就是「两个登录框长得不一样」。
 *
 * ## 约定
 *
 * **弹框组件自己引这份样式**（见 `YibanLoginDialog.tsx` 里的 `<style>`），
 * 不再依赖「碰巧挂载了某个页面」。页面里不要再重复定义这些 class。
 */

/**
 * 弹层层级（z-index）约定 —— **所有浮层都必须从这里取值**。
 *
 * ## 为什么要有这张表
 *
 * 之前各处自己写数字，结果乱成一团：
 *
 * | 浮层 | 旧值 |
 * |---|---|
 * | `.dcu-combo-panel`（下拉建议面板） | 60 |
 * | `.dcu-jwdlg-mask`（正方登录） | 1200 |
 * | `.dcu-exp-mask`（通用弹框 / 错误提示） | 1200 |
 * | `.dcu-sp-modal-mask`（学生新增弹框） | 1240 |
 * | `.dcu-dict-mask`（字典管理） | 1250 |
 * | `.dcu-lightbox`（图片灯箱） | 1300 |
 *
 * 结果：**在新增弹框里点保存失败，提示框（1200）被新增弹框（1240）压在下面** ——
 * 用户以为「点了没反应」。同类问题还会反复出现，因为数字是散的。
 *
 * ## 分层原则
 *
 * 数字越大越靠上；**后打开的一定要盖住先打开的**：
 *   - 下拉面板要盖住所在弹框的内容（`z-index` 用 +1 相对值即可，见 ComboSelect）
 *   - 弹框 < 更"上层"的弹框（登录、字典管理）
 *   - 灯箱最高（看图时应该盖住一切）
 *   - Toast/提示类最高（要保证用户一定看得到）
 */
export const Z = {
  /** 页内表单的下拉建议面板：远低于任何遮罩。 */
  combo: 60,
  /** 普通弹框（登录框、导出框、错误提示）。 */
  dialog: 1200,
  /** 建立在普通弹框之上、从它内部打开的弹框（字典管理、学生新增）。 */
  dialogNested: 1260,
  /** 图片灯箱：盖住一切面板。 */
  lightbox: 1400,
  /** 最顶层的瞬时提示（保存失败这类必须看到的）。 */
  alert: 1500,
} as const

/** 遮罩 + 面板 + 头部 + 底部按钮：所有弹框共用。 */
export const DIALOG_SHARED_STYLE = `
/* 通用弹框层：登录框、导出框、错误提示等都用它 */
.dcu-exp-mask{position:fixed;inset:0;z-index:${Z.dialog};display:grid;place-items:center;padding:24px;background:rgba(12,20,16,.42);-webkit-backdrop-filter:blur(2px);backdrop-filter:blur(2px)}
/* 需要盖在其他弹框之上时挂 data-layer="alert"（比如「保存失败」提示） */
.dcu-exp-mask[data-layer=alert]{z-index:${Z.alert}}
.dcu-exp-panel{width:min(720px,100%);max-height:86vh;display:flex;flex-direction:column;border-radius:14px;background:var(--dsw-alias-bg-base,#fff);box-shadow:0 24px 64px rgba(16,24,20,.28);overflow:hidden}
body[data-ds-dark-theme] .dcu-exp-panel{background:#1e2222}
.dcu-exp-head{display:flex;align-items:center;gap:10px;padding:14px 16px;border-bottom:1px solid rgba(0,0,0,.08)}
body[data-ds-dark-theme] .dcu-exp-head{border-bottom-color:rgba(255,255,255,.1)}
.dcu-exp-head strong{font-size:13.5px}
.dcu-exp-close{margin-left:auto;appearance:none;border:0;background:transparent;font-size:18px;line-height:1;cursor:pointer;color:var(--dcu-ttw-slot,#78857e);padding:2px 6px;border-radius:6px}
.dcu-exp-close:hover{background:rgba(0,0,0,.06);color:var(--dcu-ttw-head,#41524a)}
body[data-ds-dark-theme] .dcu-exp-close:hover{background:rgba(255,255,255,.1);color:#e6ebe8}
.dcu-exp-foot{display:flex;align-items:center;gap:8px;padding:12px 16px;border-top:1px solid rgba(0,0,0,.08)}
body[data-ds-dark-theme] .dcu-exp-foot{border-top-color:rgba(255,255,255,.1)}
.dcu-exp-gap{flex:1}
.dcu-exp-cancel{appearance:none;font:inherit;font-size:12px;line-height:18px;padding:4px 12px;border-radius:6px;border:1px solid rgba(0,0,0,.12);background:transparent;color:inherit;cursor:pointer}
.dcu-exp-go{appearance:none;font:inherit;font-size:12px;font-weight:600;line-height:18px;padding:4px 14px;border-radius:6px;border:1px solid #15a93c;background:#15a93c;color:#fff;cursor:pointer}
.dcu-exp-go:hover{background:#127a2e;border-color:#127a2e}
.dcu-exp-go:disabled{opacity:.55;cursor:not-allowed}
`

/**
 * 易班登录框专用样式。
 *
 * 之前在 `LeaveApprovalView.tsx` 里，学生资料页用不到 ——
 * 现在由 `YibanLoginDialog` 自己带上，任何页面打开都一致。
 */
export const YIBAN_LOGIN_STYLE = `
.dcu-yiban-panel{width:min(460px,100%)}
.dcu-yiban-body{display:flex;flex-direction:column;gap:12px;padding:14px}
.dcu-yiban-field{display:flex;flex-direction:column;gap:5px;font-size:12px;color:var(--dcu-ttw-slot,#5b6961)}
.dcu-yiban-field input[type=text],.dcu-yiban-field input[type=password]{font:inherit;font-size:13px;padding:6px 9px;border-radius:6px;border:1px solid rgba(0,0,0,.14);background:var(--dsw-alias-bg-base,#fff);color:inherit;outline:none}
.dcu-yiban-field input:focus{border-color:#15a93c;box-shadow:0 0 0 3px rgba(21,169,60,.16)}
body[data-ds-dark-theme] .dcu-yiban-field input[type=text],body[data-ds-dark-theme] .dcu-yiban-field input[type=password]{background:#242827;border-color:rgba(255,255,255,.18);color:#e6ebe8}
.dcu-yiban-captcha-row{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
/*
  验证码放大显示：原图 75×30 直接看几乎认不出。
  pixelated 让放大后边缘保持硬朗，而不是插值糊成一团。 */
.dcu-yiban-captcha{width:260px;height:104px;object-fit:fill;image-rendering:pixelated;border-radius:6px;border:1px solid rgba(0,0,0,.12);background:#fff;cursor:pointer}
body[data-ds-dark-theme] .dcu-yiban-captcha{border-color:rgba(255,255,255,.18)}
.dcu-yiban-captcha-empty{display:inline-flex;align-items:center;justify-content:center;width:260px;height:104px;border-radius:6px;border:1px dashed rgba(0,0,0,.14);font-size:12px;color:var(--dcu-ttw-slot,#5b6961)}
.dcu-yiban-remember{display:flex;align-items:center;gap:6px;font-size:12px;color:var(--dcu-ttw-head,#41524a)}
body[data-ds-dark-theme] .dcu-yiban-remember{color:#c3cec7}
.dcu-yiban-hint{margin:0;font-size:11px;line-height:1.6;color:var(--dcu-ttw-slot,#78857e)}
.dcu-yiban-msg{margin:0;padding:0 14px 10px;font-size:12px;color:#b0546e}
.dcu-yiban-msg[data-ok=true]{color:#127a2e}
`
