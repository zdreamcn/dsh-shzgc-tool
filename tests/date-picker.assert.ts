/**
 * 统一直流日历控件（需求：4 处都要换，弹层和输入框都要好看）。
 *
 * ## 为什么要换
 *
 * 原生 `<input type="date">` 的**弹层由浏览器绘制，CSS 完全管不到** ——
 * 各浏览器长相不同，也匹配不上本插件的绿白风格。
 * 需求明确「弹层和输入框都丑」，所以只能自己接管。
 *
 * ## 换成什么
 *
 * flatpickr：只做日期选择（不是整套 UI 库），体积可控，带中文语言包。
 * 样式全部重画（见 date-picker-css.ts），跟随深浅色主题。
 *
 * ## 4 处
 *
 *   ① 入团时间 leagueAt      —— date
 *   ② 入党时间 partyAt       —— date
 *   ③ 入学年月 enrollMonth   —— month（只年月，不显示日网格）
 *   ④ 撰写时间 writeDate     —— date（教学设计）
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const t = (m: string): void => { console.log(`✓ ${m}`) }
const read = (p: string): string =>
  readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8')

const form = read('client/StudentFormPanel.tsx')
const lesson = read('client/LessonDesignView.tsx')
const picker = read('client/DatePicker.tsx')
const css = read('client/date-picker-css.ts')
const tsdown = read('..\\tsdown.config.ts')

// ① 4 处全部换掉，没有原生控件残留
assert.doesNotMatch(form, /<input type="date"/, '学生表单不能再有原生 date')
assert.doesNotMatch(form, /<input type="month"/, '学生表单不能再有原生 month')
assert.doesNotMatch(lesson, /type="date"/, '教学设计不能再有原生 date')
assert.match(form, /field\.kind === 'date'[\s\S]{0,200}<DatePicker/, '入团/入党时间用 DatePicker')
assert.match(form, /field\.kind === 'yearMonth'[\s\S]{0,200}<DatePicker/, '入学年月用 DatePicker')
assert.match(lesson, /<DatePicker[\s\S]{0,300}mode="date"/, '撰写时间用 DatePicker')
t('4 处全部替换：入团时间、入党时间、入学年月、撰写时间')

// ② 两种模式
assert.match(picker, /mode: 'date' \| 'month'/, '要支持 date 和 month 两种')
assert.match(picker, /dateFormat: mode === 'month' \? 'Y-m' : 'Y-m-d'/, 'month 模式只输出年月')
assert.match(picker, /mode === 'month' \? `\$\{y\}-\$\{m\}` : `\$\{y\}-\$\{m\}-\$\{pad\(date\.getDate\(\)\)\}`/,
  '格式化：month 给 YYYY-MM，date 给 YYYY-MM-DD')
t('两种模式：date（完整日期）和 month（只要年月）')

// ③ 存储格式没变（重要：不能因为换控件就改了数据格式）
assert.match(picker, /placeholder=\{mode === 'month' \? 'YYYY-MM' : 'YYYY-MM-DD'\}/, '占位提示格式')
/* 值仍是 YYYY-MM-DD / YYYY-MM 字符串，和原来 <input type> 的输出一致 */
assert.match(picker, /const normalized = mode === 'month' \? `\$\{trimmed\}-01` : trimmed/, '解析时 month 补 1 号')
t('格式兼容：值仍是 YYYY-MM-DD / YYYY-MM，老数据不用迁移')

// ④ 样式：输入框
assert.match(css, /\.dcu-date-input\{/, '要有输入框样式')
assert.match(css, /padding:8px 12px;border-radius:8px/, '圆角和内边距要和表单其它控件一致')
assert.match(css, /\.dcu-date-input:focus\{border-color:#15a93c/, '聚焦是主题绿')
assert.match(css, /\.dcu-date-input\[data-invalid="true"\]\{border-color:#d13438\}/, '校验失败标红')
assert.match(css, /body\[data-ds-dark-theme\] \.dcu-date-input\{/, '深色主题要适配')
t('输入框样式：统一圆角/内边距/绿色聚焦/标红/深色')

// ⑤ 样式：弹层（这是「丑」的核心）
assert.match(css, /\.flatpickr-calendar\{[\s\S]{0,300}border-radius:14px/, '弹层要有自己的圆角')
assert.match(css, /\.flatpickr-calendar::before,\.flatpickr-calendar::after\{display:none !important\}/,
  '要去掉 flatpickr 自带的小三角')
assert.match(css, /\.flatpickr-day\.selected,[\s\S]{0,120}background:#15a93c/, '选中日是主题绿')
assert.match(css, /\.flatpickr-day\.today\{[\s\S]{0,80}border-color:rgba\(21,169,60/, '今天是绿色描边')
assert.match(css, /span\.flatpickr-weekday\{[\s\S]{0,120}font-size:11\.5px/, '星期行字号要小')
assert.match(css, /\.flatpickr-current-month input\.cur-year:focus\{outline:2px solid #15a93c/, '年份输入聚焦要可见')
t('弹层样式：完全重画（圆角/绿色选中/去小三角/年月控件统一）')

// ⑤b 关键：position + display 切换（漏掉任何一个都表现为「点击没反应」）
//
// 这是踩过的真实 bug：重写 flatpickr 样式时漏掉了 position:absolute 和
// display:none → .open{display:block}，导致面板不在正确位置/不显示。
assert.match(css, /\.flatpickr-calendar\{[\s\S]{0,120}position:absolute/, '面板必须 absolute 定位（否则撑开布局）')
assert.match(css, /\.flatpickr-calendar\{[\s\S]{0,120}display:none/, '面板默认隐藏')
assert.match(css, /\.flatpickr-calendar\.open\{display:block/, '加 .open 才显示')
t('关键：position:absolute + display:none → .open{display:block}（点击弹出的前提）')

// ⑤c 结构：flex 排 7 列（漏掉会导致日期/星期竖排或挤成一团）
//
// 踩过的第二个真实 bug：重写时漏了 flex 布局，日期格子没排成一周 7 天。
assert.match(css, /\.flatpickr-weekdays\{[\s\S]{0,80}display:flex/, '星期行要 flex')
assert.match(css, /\.flatpickr-weekdaycontainer\{[\s\S]{0,60}display:flex;flex-wrap:wrap/, '星期容器要 flex-wrap')
assert.match(css, /\.dayContainer\{[\s\S]{0,80}display:flex;flex-wrap:wrap/, '日期容器要 flex-wrap')
assert.match(css, /\.flatpickr-day\{[\s\S]{0,120}width:14\.2857143%/, '日期格宽 1/7，排成一行 7 天')
assert.match(css, /\.flatpickr-days\{[\s\S]{0,80}display:flex/, '日期区要 flex')
t('结构：星期/日期都用 flex + 14.2857% 宽度，一周 7 天正确成行')

// ⑤d 年份输入框的上下箭头（numInputWrapper），漏掉会叠原生 spin 按钮
assert.match(css, /\.numInputWrapper span\{/, '年份上下箭头要有样式')
assert.match(css, /::-webkit-outer-spin-button,[\s\S]{0,120}-webkit-appearance:none/, '隐藏原生 number 按钮')
assert.match(css, /\.numInputWrapper:hover span\{opacity:1/, '箭头 hover 才显示')
t('年份箭头：numInputWrapper 样式完整，不叠原生 spin 按钮')

// ⑥ 暗色 + 窄屏
assert.match(css, /body\[data-ds-dark-theme\] \.flatpickr-calendar\{/, '弹层要有暗色')
assert.match(css, /@media \(max-width:420px\)/, '窄屏要收窄，别顶出屏幕')
assert.match(css, /\.flatpickr-calendar\.noCalendar \.flatpickr-days\{display:none\}/, 'month 模式隐藏日网格')
t('适配：暗色主题、窄屏、month 模式隐藏日网格')

// ⑦ 中文
assert.match(picker, /import \{ Mandarin \} from 'flatpickr\/dist\/l10n\/zh\.js'/, '要用中文语言包')
assert.match(picker, /locale: Mandarin/, '设置成中文')
t('中文化：月份名「十一月」而不是「November」')

// ⑧ 依赖已加入打包白名单（否则会被当成外部依赖，运行时找不到）
//
// 踩过的第三个真实 bug：只写 'flatpickr' 只匹配主包名，
// 子路径 flatpickr/dist/l10n/zh.js 被当成外部 require，
// 浏览器加载时找不到模块 → 整个插件 import failed。
// 必须用正则 /^flatpickr/ 匹配所有子路径。
assert.match(tsdown, /alwaysBundle: \[[^\]]*\/\^flatpickr\//, 'alwaysBundle 要用正则匹配子路径')
assert.match(tsdown, /onlyBundle: \[[^\]]*\/\^flatpickr\//, 'onlyBundle 也要用正则匹配子路径')
t('打包：flatpickr 用 /^flatpickr/ 匹配子路径（zh.js 必须内联，否则 import failed）')

console.log('\n✓ 日历控件：4 处统一替换，输入框和弹层都按主题重画，中文、深浅色、窄屏齐备')
