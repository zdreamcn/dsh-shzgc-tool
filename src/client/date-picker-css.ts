/**
 * 日期选择控件的样式（需求：弹层和输入框都要好看）。
 *
 * ## 为什么单独一个文件
 *
 * 样式有 100 多行，塞进 DatePicker.tsx 会让组件逻辑淹没在 CSS 里。
 * 而且这些样式要覆盖 flatpickr 的默认外观（它自带一套浅色蓝调），
 * 放一起太长。
 *
 * ## 覆盖策略
 *
 * flatpickr 的 DOM 结构是固定的：
 *
 * ```
 * .flatpickr-calendar
 *   .flatpickr-months
 *     .flatpickr-month / .flatpickr-prev-month / .flatpickr-next-month
 *   .flatpickr-weekdays > span.flatpickr-weekday
 *   .flatpickr-days > .dayContainer > span.flatpickr-day
 * ```
 *
 * 我们的做法是**全部重画**：不用它的主题文件，只接管它生成的结构。
 * 所以颜色、圆角、间距都按本插件的绿白风格来。
 *
 * ## 深浅色
 *
 * 跟随 body[data-ds-dark-theme]，和表单其它控件一致。
 */
export const DATE_PICKER_CSS = `
/* ---------- 输入框 ---------- */
.dcu-date-input{
  font:inherit;font-size:13.5px;line-height:1.5;
  padding:8px 12px;border-radius:8px;
  border:1px solid rgba(0,0,0,.14);
  background:var(--dsw-alias-bg-base,#fff);color:inherit;
  outline:none;min-width:0;flex:1;
  transition:border-color .15s ease,box-shadow .15s ease;
  cursor:pointer;
}
.dcu-date-input:hover{border-color:rgba(0,0,0,.24)}
.dcu-date-input:focus{border-color:#15a93c;box-shadow:0 0 0 3px rgba(21,169,60,.14)}
.dcu-date-input[data-invalid="true"]{border-color:#d13438}
.dcu-date-input[data-invalid="true"]:focus{box-shadow:0 0 0 3px rgba(209,52,56,.16)}
.dcu-date-input::placeholder{color:var(--dcu-ttv-slot,#9aa8a1);opacity:.75}
body[data-ds-dark-theme] .dcu-date-input{
  background:#242827;border-color:rgba(255,255,255,.16);color:#e6ebe8;
}
body[data-ds-dark-theme] .dcu-date-input:hover{border-color:rgba(255,255,255,.28)}
body[data-ds-dark-theme] .dcu-date-input:focus{
  border-color:#7fd79a;box-shadow:0 0 0 3px rgba(127,215,154,.18);
}

/* ---------- 日历面板外框 ---------- */
/*
 * 关键：flatpickr 的面板靠两个属性工作，重写样式时绝不能漏 ——
 *   ① position:absolute  —— 面板脱离文档流，浮在输入框下方
 *   ② display:none → .open 时 display:block —— 默认隐藏，点击才显示
 *
 * 漏掉任何一个都会表现为「点击没反应」：
 *   - 漏 position → 面板撑开布局、出现在错误位置
 *   - 漏 display 切换 → 面板要么一直显示、要么永远不显示
 */
.flatpickr-calendar{
  position:absolute;
  display:none;
  /* 层级：要压过模态框内容，但低于提示层 */
  z-index:1300 !important;
  width:294px;
  padding:0;
  border-radius:14px;
  border:1px solid rgba(0,0,0,.08);
  background:var(--dsw-alias-bg-base,#fff);
  box-shadow:0 16px 44px rgba(16,24,20,.18),0 2px 8px rgba(16,24,20,.08);
  font-family:inherit;
  /* 关掉 flatpickr 自带的箭头和动画残留 */
  margin-top:6px;
}
.flatpickr-calendar.open{display:block;opacity:1}
.flatpickr-calendar::before,.flatpickr-calendar::after{display:none !important}
body[data-ds-dark-theme] .flatpickr-calendar{
  background:#242827;border-color:rgba(255,255,255,.12);
  box-shadow:0 16px 44px rgba(0,0,0,.5),0 2px 8px rgba(0,0,0,.3);
}

/* ---------- 顶部：年月切换 ---------- */
.flatpickr-months{
  display:flex;align-items:center;gap:4px;
  padding:12px 12px 6px;
}
.flatpickr-months .flatpickr-month{
  flex:1;height:auto;background:transparent;color:inherit;
  display:flex;align-items:center;justify-content:center;
}
.flatpickr-current-month{
  position:static;width:auto;padding:0;
  display:flex;align-items:center;justify-content:center;gap:4px;
  font-size:14px;font-weight:600;color:inherit;
}
/*
  年月下拉：flatpickr 用 select 做月份、用 number 输入框做年份。
  这里把它们做成「无边框、悬停才有底色」的样子，避免像三个生硬的方框。
*/
.flatpickr-current-month .flatpickr-monthDropdown-months{
  appearance:none;-webkit-appearance:none;
  font:inherit;font-size:14px;font-weight:600;
  padding:4px 6px;border-radius:6px;border:0;
  background:transparent;color:inherit;cursor:pointer;
  transition:background .15s ease;
}
.flatpickr-current-month .flatpickr-monthDropdown-months:hover{background:rgba(21,169,60,.08)}
.flatpickr-current-month input.cur-year{
  font:inherit;font-size:14px;font-weight:600;
  padding:4px 6px;border-radius:6px;border:0;
  background:transparent;color:inherit;width:60px;
  transition:background .15s ease;
}
.flatpickr-current-month input.cur-year:hover{background:rgba(21,169,60,.08)}
.flatpickr-current-month input.cur-year:focus{outline:2px solid #15a93c;outline-offset:0}

/*
  年份数字输入框的上下箭头（flatpickr 的 numInputWrapper）。
  默认隐藏，hover 时才显示 —— 必须写，否则原生的 number spin 按钮
  和 flatpickr 自带的箭头会叠在一起，看起来乱。
*/
.flatpickr-current-month .numInputWrapper{
  position:relative;height:auto;display:inline-block;
}
.flatpickr-current-month .numInputWrapper input{
  width:100%;appearance:textfield;-moz-appearance:textfield;
}
/* 隐藏浏览器原生的 number 上下按钮，用 flatpickr 自己的箭头替代 */
.flatpickr-current-month .numInputWrapper input::-webkit-outer-spin-button,
.flatpickr-current-month .numInputWrapper input::-webkit-inner-spin-button{
  -webkit-appearance:none;margin:0;
}
.flatpickr-current-month .numInputWrapper span{
  position:absolute;right:0;width:14px;padding:0;
  height:50%;line-height:50%;opacity:0;cursor:pointer;
  border:1px solid rgba(0,0,0,.12);box-sizing:border-box;
  transition:opacity .15s ease;
}
.flatpickr-current-month .numInputWrapper span:hover{background:rgba(21,169,60,.12)}
.flatpickr-current-month .numInputWrapper span:after{
  display:block;content:"";position:absolute;
}
.flatpickr-current-month .numInputWrapper span.arrowUp{
  top:0;border-bottom:0;border-radius:4px 4px 0 0;
}
.flatpickr-current-month .numInputWrapper span.arrowUp:after{
  border-left:4px solid transparent;border-right:4px solid transparent;
  border-bottom:4px solid var(--dcu-ttv-slot,#64706a);top:22%;
}
.flatpickr-current-month .numInputWrapper span.arrowDown{
  top:50%;border-radius:0 0 4px 4px;
}
.flatpickr-current-month .numInputWrapper span.arrowDown:after{
  border-left:4px solid transparent;border-right:4px solid transparent;
  border-top:4px solid var(--dcu-ttv-slot,#64706a);top:36%;
}
.flatpickr-current-month .numInputWrapper:hover span{opacity:1}

/* 上/下月按钮 */
.flatpickr-months .flatpickr-prev-month,
.flatpickr-months .flatpickr-next-month{
  position:static;height:auto;padding:6px;border-radius:8px;
  display:grid;place-items:center;fill:currentColor;color:var(--dcu-ttv-slot,#64706a);
  transition:background .15s ease,color .15s ease;
}
.flatpickr-months .flatpickr-prev-month:hover,
.flatpickr-months .flatpickr-next-month:hover{
  background:rgba(21,169,60,.1);color:#127a2e;
}
.flatpickr-months .flatpickr-prev-month svg,
.flatpickr-months .flatpickr-next-month svg{width:14px;height:14px;fill:currentColor}
body[data-ds-dark-theme] .flatpickr-months .flatpickr-prev-month,
body[data-ds-dark-theme] .flatpickr-months .flatpickr-next-month{color:#9aa8a1}
body[data-ds-dark-theme] .flatpickr-months .flatpickr-prev-month:hover,
body[data-ds-dark-theme] .flatpickr-months .flatpickr-next-month:hover{
  background:rgba(127,215,154,.12);color:#7fd79a;
}

/* ---------- 星期行 ---------- */
/*
 * 关键：flatpickr 的星期行和日期网格都靠 flex 排成 7 列。
 * 漏掉 flex 会导致星期/日期竖着排或挤成一团。
 */
.flatpickr-weekdays{
  display:flex;align-items:center;
  width:100%;height:28px;overflow:hidden;
  padding:0 8px;box-sizing:border-box;
  background:transparent;
}
.flatpickr-weekdaycontainer{
  display:flex;flex-wrap:wrap;width:100%;
}
span.flatpickr-weekday{
  flex:1;display:block;text-align:center;
  background:transparent;color:var(--dcu-ttv-slot,#8b9490);
  font-size:11.5px;font-weight:500;line-height:2;
}
body[data-ds-dark-theme] span.flatpickr-weekday{color:#7d8c84}

/* ---------- 日期网格 ---------- */
.flatpickr-days{
  position:relative;overflow:hidden;
  display:flex;align-items:flex-start;
  width:100%;
}
.dayContainer{
  display:flex;flex-wrap:wrap;
  justify-content:space-around;
  box-sizing:border-box;
  width:100%;min-width:0;max-width:100%;
  padding:0 4px 8px;
}
.flatpickr-day{
  /* 14.2857% = 1/7，让一周 7 天正好排成一行 */
  width:14.2857143%;flex-basis:14.2857143%;
  max-width:38px;height:34px;line-height:34px;
  display:inline-block;position:relative;
  box-sizing:border-box;
  margin:0;border-radius:8px;border:1px solid transparent;
  text-align:center;
  font-size:13px;color:inherit;cursor:pointer;
  transition:background .12s ease,color .12s ease;
}
.flatpickr-day:hover{
  background:rgba(21,169,60,.12);border-color:transparent;color:#127a2e;
}
.flatpickr-day.today{
  border-color:rgba(21,169,60,.55);color:#127a2e;font-weight:600;
}
.flatpickr-day.today:hover{background:rgba(21,169,60,.16)}
.flatpickr-day.selected,
.flatpickr-day.selected:hover,
.flatpickr-day.selected:focus{
  background:#15a93c;border-color:#15a93c;color:#fff;font-weight:600;
}
.flatpickr-day.flatpickr-disabled,
.flatpickr-day.flatpickr-disabled:hover{
  color:var(--dcu-ttv-slot,#c8d0cb);background:transparent;
}
.flatpickr-day.prevMonthDay,
.flatpickr-day.nextMonthDay{color:var(--dcu-ttv-slot,#b6c0ba)}
body[data-ds-dark-theme] .flatpickr-day:hover{background:rgba(127,215,154,.14);color:#7fd79a}
body[data-ds-dark-theme] .flatpickr-day.today{border-color:rgba(127,215,154,.5);color:#7fd79a}
body[data-ds-dark-theme] .flatpickr-day.selected,
body[data-ds-dark-theme] .flatpickr-day.selected:hover{
  background:#15a93c;border-color:#15a93c;color:#fff;
}
body[data-ds-dark-theme] .flatpickr-day.prevMonthDay,
body[data-ds-dark-theme] .flatpickr-day.nextMonthDay{color:#5a6660}

/* 月份模式：不显示「日」网格，只留年月 */
.flatpickr-calendar.noCalendar .flatpickr-days{display:none}

/* 窄屏：稍微收一点，别顶出屏幕 */
@media (max-width:420px){
  .flatpickr-calendar{width:min(294px,calc(100vw - 24px))}
  .flatpickr-day{max-width:32px;height:32px;line-height:32px;font-size:12.5px}
}
`
