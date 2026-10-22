import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { NS } from './locales.ts'
import {
  COURSE_PALETTE, SLOT_TIMES, TIMETABLE_DAYS, TIMETABLE_SLOTS, cellKey,
  courseColorIndex, dayLabel, periodOf, type CourseCell, type Timetable,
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
.dcu-ttw-grid{--dcu-ttw-line:#dfe8e2;--dcu-ttw-head:#41524a;--dcu-ttw-slot:#5b6961;--dcu-ttw-empty:#fbfdfb;display:grid;grid-template-columns:64px repeat(7,minmax(0,1fr));gap:1px;background:var(--dcu-ttw-line);border-radius:10px;overflow:hidden}
body[data-ds-dark-theme] .dcu-ttw-grid{--dcu-ttw-line:#2f3833;--dcu-ttw-head:#c3cec7;--dcu-ttw-slot:#94a29a;--dcu-ttw-empty:#1b211d}
.dcu-ttw-corner,.dcu-ttw-head,.dcu-ttw-slot,.dcu-ttw-cell{background:var(--dsw-alias-bg-base,#fff)}
body[data-ds-dark-theme] .dcu-ttw-corner,body[data-ds-dark-theme] .dcu-ttw-head,body[data-ds-dark-theme] .dcu-ttw-slot{background:#1e2222}
.dcu-ttw-corner,.dcu-ttw-head{display:grid;place-items:center;height:40px;font-size:12px;font-weight:600;color:var(--dcu-ttw-head)}
.dcu-ttw-head[data-weekend=true]{color:#b0546e}
.dcu-ttw-slot{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:1px;padding:2px;min-height:62px;font-size:11px;color:var(--dcu-ttw-slot)}
.dcu-ttw-slot b{font-size:11.5px;font-weight:600;color:var(--dcu-ttw-head)}
.dcu-ttw-slot span{font-size:10px;opacity:.75;font-variant-numeric:tabular-nums}
/* 时段分隔：上午/下午、下午/晚上各一条品牌绿细条。 */
.dcu-ttw-slot[data-period-start=true]{box-shadow:inset 0 3px 0 var(--dcu-sidebar-brand-soft,#eef9f0)}
/* 有课的格子用课程专属底色 + 左侧色条；同一门课在所有位置颜色一致。 */
.dcu-ttw-cell{display:flex;flex-direction:column;justify-content:center;gap:0;min-height:62px;padding:4px 6px 4px 8px;box-sizing:border-box;position:relative;overflow:hidden}
.dcu-ttw-cell[data-empty=false]{background:var(--kt-bg,#eef2f5);box-shadow:inset 3px 0 0 var(--kt-bar,#4084de)}
body[data-ds-dark-theme] .dcu-ttw-cell[data-empty=false]{background:var(--kt-bg-dark,rgba(64,132,222,.26))}
.dcu-ttw-cell[data-empty=true]{background:var(--dcu-ttw-empty)}
.dcu-ttw-course{font-size:12px;font-weight:600;line-height:15px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-primary,#23292b)}
.dcu-ttw-cell[data-empty=false] .dcu-ttw-course{color:var(--kt-bar,#4084de);filter:brightness(.62)}
body[data-ds-dark-theme] .dcu-ttw-cell[data-empty=false] .dcu-ttw-course{color:#fff;filter:none}
.dcu-ttw-meta{font-size:10.5px;line-height:13px;color:var(--dcu-ttw-head);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
body[data-ds-dark-theme] .dcu-ttw-meta{color:rgba(255,255,255,.66)}
`

export function TimetableGrid({ timetable, t }: { timetable: Timetable; t: TranslateNS<typeof NS> }) {
  return <>
    <style>{GRID_STYLE}</style>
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
          title={SLOT_TIMES[slot]}
        >
          <b>{t('timetable.slotLabel').replace('{slot}', String(slot))}</b>
          <span>{SLOT_TIMES[slot] ?? ''}</span>
        </div>,
        ...TIMETABLE_DAYS.map(day => {
          const cell = timetable[day]?.[slot]
          return <CourseGridCell key={cellKey(day, slot)} day={day} slot={slot} cell={cell} />
        }),
      ])}
    </div>
  </>
}

function CourseGridCell({ day, slot, cell }: { day: number; slot: number; cell: CourseCell | undefined }) {
  const key = cellKey(day, slot)
  if (cell === undefined) {
    return <div className="dcu-ttw-cell" role="cell" data-empty="true" data-dcu-cell={key} />
  }
  const color = COURSE_PALETTE[courseColorIndex(cell.course)]!
  // 用 CSS 变量把该课程的颜色下发给样式，避免为每门课生成一条规则。
  return <div
    className="dcu-ttw-cell"
    role="cell"
    data-empty="false"
    data-dcu-cell={key}
    data-course={cell.course}
    style={{ '--kt-bg': color.bg, '--kt-bg-dark': color.bgDark, '--kt-bar': color.bar } as React.CSSProperties}
    title={[cell.course, cell.room, cell.weeks, cell.classes, cell.teacher ?? ''].filter(text => text !== '').join(' · ')}
  >
    <span className="dcu-ttw-course">{cell.course}</span>
    <span className="dcu-ttw-meta">{cell.room}</span>
    <span className="dcu-ttw-meta">{cell.weeks}</span>
    <span className="dcu-ttw-meta">{cell.classes}</span>
  </div>
}
