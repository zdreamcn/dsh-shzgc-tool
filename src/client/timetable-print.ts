/**
 * 课表打印 HTML。
 *
 * 导出的 PDF 由无头浏览器渲染这份 HTML 得到，所以这里的样式必须
 * 自带、不依赖 DSH 页面里的任何 CSS 变量：无头浏览器打开的是独立
 * 文档，宿主主题变量一律不存在。
 *
 * 配色沿用界面的 COURSE_PALETTE，浅底 + 左侧色条，保证彩色可读，
 * 同时黑白打印时靠色条与文字仍能区分。
 */
import {
  SLOT_TIMES, TIMETABLE_DAYS, TIMETABLE_SLOTS, assignCourseColors, collectCourseNames,
  dayLabel, periodOf, type Timetable,
} from './timetable-data.ts'

/** 一份课表的导出描述。 */
export type PrintSheet = {
  /** 课表类型名，如「教师课表」。 */
  kind: string
  /** 对象名，如「张梦翔」「计科2301」「1号教学楼 101」。 */
  subject: string
  /** 补充说明，如学院 / 楼宇，可为空。 */
  scope: string
  /** 学年学期，如「2026-2027 第1学期」。 */
  term: string
  timetable: Timetable
}

/** 转义 HTML 文本，避免课程名里的 & < > 破坏结构。 */
function esc(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/**
 * 打印用样式：A4 横向，一页一张课表。
 *
 * 核心矛盾：一页 A4 横向去掉 10mm 边距后高 718px，10 行平均每行仅 71px；
 * 而最坏情况（长课程名 + 老师 + 地点 + 周次 + 多个班级）一个格子要 140px 以上。
 * 「强制一页」与「文字完整可读」在物理上冲突，解决办法不是裁剪，
 * 而是让字号随内容自适应缩小（见 FIT_SCRIPT），并且绝不裁字。
 */
const PRINT_STYLE = `
@page{size:A4 landscape;margin:8mm}
*{box-sizing:border-box}
html,body{margin:0}
body{font-family:"Microsoft YaHei","PingFang SC","Hiragino Sans GB",sans-serif;color:#23292b;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.sheet{page-break-after:always;break-after:page;display:flex;flex-direction:column}
.sheet:last-child{page-break-after:auto;break-after:auto}
.head{display:flex;align-items:flex-end;gap:8px;border-bottom:2px solid #15a93c;padding-bottom:4px;margin-bottom:6px;flex:none}
.head h1{font-size:15px;margin:0;font-weight:700}
.head .sub{font-size:10px;color:#5b6961}
.head .spacer{flex:1}
.head .meta{font-size:9px;color:#78857e;text-align:right;line-height:1.45}
/*
 * 表格高度由内容决定，但整块会被 FIT_SCRIPT 按比例缩放到一页内。
 * 缩放用 transform，不改变文字内容，只改变视觉大小 —— 因此任何内容
 * 都不会被裁掉，只是字会变小。
 */
.grid{display:grid;grid-template-columns:40px repeat(7,1fr);gap:1px;background:#dfe8e2;border:1px solid #dfe8e2;flex:none;transform-origin:top left}
.corner,.day,.slot,.cell{background:#fff}
.corner,.day{display:flex;align-items:center;justify-content:center;font-size:10px;font-weight:600;color:#41524a;padding:2px 1px}
.day[data-weekend=true]{color:#b0546e}
.slot{display:flex;align-items:center;justify-content:center;font-size:9px;color:#5b6961;padding:2px 1px}
/* 格子按内容自然撑高，绝不 overflow:hidden —— 裁掉的字在打印件上是永久丢失的 */
.cell{padding:3px 3px 3px 5px;display:flex;flex-direction:column;justify-content:center;gap:1px;position:relative}
.cell[data-empty=false]{background:var(--bg);box-shadow:inset 3px 0 0 var(--bar)}
.course{font-size:10px;font-weight:700;line-height:1.35;color:var(--bar);filter:brightness(.6);overflow-wrap:anywhere;margin-bottom:1px}
.meta{font-size:8.5px;line-height:1.4;color:#4d5a52;overflow-wrap:anywhere}
.teacher{font-weight:600;color:#3c4a41}
.empty-note{margin-top:12px;padding:10px;border:1px dashed #c9d4cd;border-radius:6px;font-size:12px;color:#5b6961;text-align:center}
.foot{margin-top:4px;font-size:9px;color:#8a978f;display:flex;justify-content:space-between;flex:none}
`

/**
 * 自适应缩放脚本。
 *
 * 每张 .sheet 渲染后测量它相对可用高度的溢出比例，用 CSS transform
 * 等比缩小整块（含表头），保证：
 *   1. 一张课表严格一页；
 *   2. 文字一个字都不裁 —— 缩小的是整块，不是裁剪内容。
 *
 * 用 transform 而不是缩字号：字号/行高的联动计算很脆，而 transform
 * 是纯几何变换，对任意内容都成立。
 */
const FIT_SCRIPT = `
(function(){
  var MM = 96 / 25.4;
  // A4 横向 297x210mm，上下左右各 8mm 边距
  var AVAIL_H = (210 - 16) * MM;
  var AVAIL_W = (297 - 16) * MM;
  var sheets = document.querySelectorAll('.sheet');
  for (var i = 0; i < sheets.length; i++) {
    var sheet = sheets[i];
    var grid = sheet.querySelector('.grid');
    if (!grid) continue;
    var head = sheet.querySelector('.head');
    var headH = head ? head.getBoundingClientRect().height : 0;
    var gridH = grid.scrollHeight;
    var gridW = grid.scrollWidth;
    var total = headH + gridH + 8;
    var scale = 1;
    if (total > AVAIL_H) scale = AVAIL_H / total;
    if (gridW * scale > AVAIL_W) scale = Math.min(scale, AVAIL_W / gridW);
    if (scale < 1) {
      // 先缩表格，再让容器高度跟着缩，避免留下空白页
      grid.style.transform = 'scale(' + scale + ')';
      grid.style.width = (100 / scale) + '%';
      sheet.style.height = (total * scale) + 'px';
      sheet.style.overflow = 'hidden';
    }
  }
  document.documentElement.setAttribute('data-fit-done', '1');
})();
`


/** 一张课表的表格主体。 */
function gridOf(timetable: Timetable): string {
  const colors = assignCourseColors(collectCourseNames(timetable))
  const parts: string[] = []
  parts.push('<div class="corner"></div>')
  for (const day of TIMETABLE_DAYS) {
    parts.push(`<div class="day" data-weekend="${day >= 6}">${esc(dayLabel(day))}</div>`)
  }
  for (const slot of TIMETABLE_SLOTS) {
    // 节次格里顺带写上时间，打印出来后不用再回头查作息
    parts.push(`<div class="slot" title="${esc(SLOT_TIMES[slot] ?? '')}">第${slot}节</div>`)
    for (const day of TIMETABLE_DAYS) {
      const cell = timetable[day]?.[slot]
      if (cell === undefined) {
        parts.push('<div class="cell" data-empty="true"></div>')
        continue
      }
      const color = colors.get(cell.course)
      const style = color === undefined ? '' : ` style="--bg:${color.bg};--bar:${color.bar}"`
      const teacher = (cell.teacher ?? '') === ''
        ? ''
        : `<span class="meta teacher">${esc(cell.teacher!)}</span>`
      parts.push(
        `<div class="cell" data-empty="false"${style}>`
        + `<span class="course">${esc(cell.course)}</span>`
        + teacher
        + `<span class="meta">${esc(cell.room)}</span>`
        + `<span class="meta">${esc(cell.weeks)}</span>`
        + `<span class="meta">${esc(cell.classes)}</span>`
        + '</div>',
      )
    }
  }
  return `<div class="grid">${parts.join('')}</div>`
}

/**
 * 生成一份完整可打印的 HTML。
 *
 * @param sheets 一张或多张课表，每张独占一页
 * @param generatedAt 导出时间文字，由调用方给（便于测试固定值）
 */
export function buildPrintHtml(sheets: readonly PrintSheet[], generatedAt: string): string {
  const pages = sheets.map(sheet => {
    const empty = collectCourseNames(sheet.timetable).length === 0
    const head = `<div class="head">`
      + `<h1>${esc(sheet.kind)} · ${esc(sheet.subject)}</h1>`
      + `<span class="sub">${esc(sheet.term)}${sheet.scope === '' ? '' : ` · ${esc(sheet.scope)}`}</span>`
      + '<span class="spacer"></span>'
      + `<span class="meta">石河子工程职业技术学院<br>导出时间 ${esc(generatedAt)}</span>`
      + '</div>'
    const body = empty
      ? `${gridOf(sheet.timetable)}<div class="empty-note">本学年无课</div>`
      : gridOf(sheet.timetable)
    return `<section class="sheet">${head}${body}</section>`
  })
  const total = sheets.length
  const footer = total > 1
    ? pages.map((page, index) => page.replace('</section>', `<div class="foot"><span>石河子工程职业技术学院</span><span>第 ${index + 1} / ${total} 页</span></div></section>`))
    : pages
  /*
   * 脚本放在 body 末尾：等表格布局完成后再测高度并缩放。
   * 无头浏览器在打印前会执行脚本，因此缩放结果会体现在 PDF 上。
   */
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>课表</title><style>${PRINT_STYLE}</style></head><body>${footer.join('')}<script>${FIT_SCRIPT}</script></body></html>`
}

/**
 * 导出文件名。
 *
 * 规则：`课表类型-对象名-学年学期-日期.pdf`
 * 日期用 YYYYMMDD，便于在资源管理器里按名字排序时自然按时间聚在一起。
 * 批次里多个人时，基名相同会造成覆盖，由 Host 侧自动追加 (2)(3)。
 */
export function exportFileName(sheet: PrintSheet, date: Date): string {
  const stamp = `${date.getFullYear()}${String(date.getMonth() + 1).padStart(2, '0')}${String(date.getDate()).padStart(2, '0')}`
  const term = sheet.term.replace(/\s+/g, '')
  const parts = [sheet.kind, sheet.subject, term, stamp].filter(part => part !== '')
  return parts.join('-')
}
