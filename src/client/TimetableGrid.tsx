import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { NS } from './locales.ts'
import {
  SLOT_TIMES, TIMETABLE_DAYS, TIMETABLE_SLOTS, assignCourseColors, cellKey, collectCourseNames,
  dayLabel, periodOf, type CourseCell, type CourseColor, type Timetable,
} from './timetable-data.ts'

/**
 * 课表网格自带的样式。
 *
 * 放在组件内部而不是外层窗口：这个网格既用于工作台内嵌，也可用于浮动窗口，
 * 样式必须跟着组件走，否则换容器就会丢样式（曾出现过退化成纯文本流的问题）。
 */
const GRID_STYLE = `
/*
 * 自带颜色 token。课表渲染在工作台 main 插槽，不在 .dcu-root 子树内，
 * 引用 --dcu-sidebar-* 只会命中 fallback。因此这里定义自己的 --dcu-ttw-*。
 */
/*
 * 横向滚动容器：7 天列各留最小可用宽度，容器再窄就整体横向滚动，
 * 而不是把列压扁到 0（原来 minmax(0,1fr) 会让文字全变成省略号）。
 */
.dcu-ttw-scroll{overflow-x:auto;overflow-y:hidden;max-width:100%}
.dcu-ttw-grid{--dcu-ttw-line:#dfe8e2;--dcu-ttw-head:#41524a;--dcu-ttw-slot:#5b6961;--dcu-ttw-empty:#fbfdfb;display:grid;grid-template-columns:64px repeat(7,minmax(104px,1fr));gap:1px;background:var(--dcu-ttw-line);border-radius:10px;overflow:hidden;min-width:min-content}
body[data-ds-dark-theme] .dcu-ttw-grid{--dcu-ttw-line:#2f3833;--dcu-ttw-head:#c3cec7;--dcu-ttw-slot:#94a29a;--dcu-ttw-empty:#1b211d}
.dcu-ttw-corner,.dcu-ttw-head,.dcu-ttw-slot,.dcu-ttw-cell{background:var(--dsw-alias-bg-base,#fff)}
body[data-ds-dark-theme] .dcu-ttw-corner,body[data-ds-dark-theme] .dcu-ttw-head,body[data-ds-dark-theme] .dcu-ttw-slot{background:#1e2222}
.dcu-ttw-corner,.dcu-ttw-head{display:grid;place-items:center;height:40px;font-size:12px;font-weight:600;color:var(--dcu-ttw-head)}
.dcu-ttw-head[data-weekend=true]{color:#b0546e}
/* 节次列只放「第N节」一行，时间已移到 title 提示里。 */
.dcu-ttw-slot{display:flex;align-items:center;justify-content:center;padding:2px;min-height:62px;font-size:11px;color:var(--dcu-ttw-slot)}
.dcu-ttw-slot b{font-size:11.5px;font-weight:600;color:var(--dcu-ttw-head)}
/* 时段分隔：上午/下午、下午/晚上各一条品牌绿细条。 */
.dcu-ttw-slot[data-period-start=true]{box-shadow:inset 0 3px 0 var(--dcu-sidebar-brand-soft,#eef9f0)}
/*
 * 有课的格子用课程专属底色 + 左侧色条；同一门课在所有位置颜色一致。
 * 行高由该行内容最高的格子决定，文字换行后整行一起变高，不会裁掉任何一行。
 */
.dcu-ttw-cell{display:flex;flex-direction:column;justify-content:center;gap:1px;min-height:62px;padding:5px 6px 5px 8px;box-sizing:border-box;position:relative}
.dcu-ttw-cell[data-empty=false]{background:var(--kt-bg,#eef2f5);box-shadow:inset 3px 0 0 var(--kt-bar,#4084de)}
body[data-ds-dark-theme] .dcu-ttw-cell[data-empty=false]{background:var(--kt-bg-dark,rgba(64,132,222,.26))}
.dcu-ttw-cell[data-empty=true]{background:var(--dcu-ttw-empty)}
/* 课程名与三行元信息都允许折行显示，完整信息优先，不靠省略号省空间。 */
/* text-wrap:pretty 让断行更均衡，避免最后一个字被单独挤到下一行。 */
.dcu-ttw-course{font-size:12px;font-weight:600;line-height:15px;overflow-wrap:anywhere;word-break:break-word;text-wrap:pretty;color:var(--dsw-alias-label-primary,#23292b)}
.dcu-ttw-cell[data-empty=false] .dcu-ttw-course{color:var(--kt-bar,#4084de);filter:brightness(.62)}
body[data-ds-dark-theme] .dcu-ttw-cell[data-empty=false] .dcu-ttw-course{color:#fff;filter:none}
.dcu-ttw-meta{font-size:10.5px;line-height:14px;overflow-wrap:anywhere;word-break:break-word;text-wrap:pretty;color:var(--dcu-ttw-head)}
/* 老师一行比其它元信息略重，方便一眼找到「谁上这门课」。 */
.dcu-ttw-teacher{font-weight:600;color:var(--dcu-ttw-head)}
body[data-ds-dark-theme] .dcu-ttw-teacher{color:rgba(255,255,255,.86)}
body[data-ds-dark-theme] .dcu-ttw-meta{color:rgba(255,255,255,.66)}
`

export function TimetableGrid({ timetable, t }: { timetable: Timetable; t: TranslateNS<typeof NS> }) {
  /*
   * 整表一次性分配颜色，而不是每格各自散列取模：
   * 后者在课程数超过调色板档数时必然撞色，正是「不同课程名同色」的根因。
   */
  const colors = assignCourseColors(collectCourseNames(timetable))
  return <>
    <style>{GRID_STYLE}</style>
    {/* 容器比 7 列最小宽度还窄时整体横向滚动，避免把每一列压到放不下文字。 */}
    <div className="dcu-ttw-scroll" data-dcu-timetable-scroll="">
      <div className="dcu-ttw-grid" role="table" aria-label={t('timetable.gridLabel')}>
        <div className="dcu-ttw-corner" role="columnheader" aria-label={t('timetable.slotHeader')} />
        {TIMETABLE_DAYS.map(day => (
          <div key={day} className="dcu-ttw-head" role="columnheader" data-weekend={day >= 6}>
            {dayLabel(day)}
          </div>
        ))}
        {TIMETABLE_SLOTS.map(slot => [
          <div
            key={`slot-${slot}`}
            className="dcu-ttw-slot"
            role="rowheader"
            data-period={periodOf(slot)}
            data-period-start={slot === 1 || slot === 5 || slot === 9}
            /* 时间只留在 title 里：网格上只显示「第N节」，避免多一行小字打断视觉节奏。 */
            title={SLOT_TIMES[slot]}
          >
            <b>{t('timetable.slotLabel').replace('{slot}', String(slot))}</b>
          </div>,
          ...TIMETABLE_DAYS.map(day => {
            const cell = timetable[day]?.[slot]
            return <CourseGridCell key={cellKey(day, slot)} day={day} slot={slot} cell={cell} color={cell === undefined ? undefined : colors.get(cell.course)} />
          }),
        ])}
      </div>
    </div>
  </>
}

function CourseGridCell({ day, slot, cell, color }: { day: number; slot: number; cell: CourseCell | undefined; color: CourseColor | undefined }) {
  const key = cellKey(day, slot)
  if (cell === undefined) {
    return <div className="dcu-ttw-cell" role="cell" data-empty="true" data-dcu-cell={key} />
  }
  // 用 CSS 变量把该课程的颜色下发给样式，避免为每门课生成一条规则。
  return <div
    className="dcu-ttw-cell"
    role="cell"
    data-empty="false"
    data-dcu-cell={key}
    data-course={cell.course}
    style={{ '--kt-bg': color?.bg ?? '#eef2f5', '--kt-bg-dark': color?.bgDark ?? 'rgba(64,132,222,.26)', '--kt-bar': color?.bar ?? '#4084de' } as React.CSSProperties}
    title={[cell.course, cell.room, cell.weeks, cell.classes, cell.teacher ?? ''].filter(text => text !== '').join(' · ')}
  >
    <span className="dcu-ttw-course">{cell.course}</span>
    {/* 老师紧跟在课程名后面：「上什么 / 谁上 / 在哪 / 什么时候 / 给谁上」。 */}
    {(cell.teacher ?? '') !== '' && <span className="dcu-ttw-meta dcu-ttw-teacher" data-dcu-teacher="">{cell.teacher}</span>}
    <span className="dcu-ttw-meta">{cell.room}</span>
    <span className="dcu-ttw-meta">{cell.weeks}</span>
    <span className="dcu-ttw-meta">{cell.classes}</span>
  </div>
}
