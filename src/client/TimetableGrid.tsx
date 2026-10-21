import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { NS } from './locales.ts'
import {
  AFTERNOON_FIRST_SLOT, COURSE_PALETTE, SLOT_TIMES, TIMETABLE_DAYS, TIMETABLE_SLOTS, cellKey, cellMeta,
  courseColorIndex, dayLabel, isMorning, type CourseCell, type Timetable,
} from './timetable-data.ts'

/**
 * 课表网格自带的样式。
 *
 * 放在组件内部而不是外层窗口：这个网格既用于工作台内嵌，也可用于浮动窗口，
 * 样式必须跟着组件走，否则换容器就会丢样式（曾出现过退化成纯文本流的问题）。
 */
const GRID_STYLE = `
.dcu-ttw-grid{display:grid;grid-template-columns:56px repeat(5,minmax(0,1fr));gap:1px;background:color-mix(in srgb,var(--dcu-sidebar-primary,#393d3e) 12%,transparent);border-radius:10px;overflow:hidden}
.dcu-ttw-corner,.dcu-ttw-head,.dcu-ttw-slot,.dcu-ttw-cell{background:var(--dsw-alias-bg-base,#fff)}
body[data-ds-dark-theme] .dcu-ttw-corner,body[data-ds-dark-theme] .dcu-ttw-head,body[data-ds-dark-theme] .dcu-ttw-slot{background:#1e2222}
.dcu-ttw-corner,.dcu-ttw-head{display:grid;place-items:center;height:44px;font-size:12px;font-weight:600;color:var(--dcu-sidebar-secondary,#676b6c)}
.dcu-ttw-slot{display:flex;align-items:center;justify-content:center;padding:2px;min-height:70px;font-size:12px;color:var(--dcu-sidebar-tertiary,#9a9f9f)}
.dcu-ttw-slot[data-morning=false]{color:color-mix(in srgb,var(--dcu-sidebar-tertiary,#9a9f9f) 88%,#c08a00)}
/* 有课的格子用课程专属底色 + 左侧色条；同一门课在所有位置颜色一致。 */
.dcu-ttw-cell{display:flex;flex-direction:column;justify-content:center;gap:0;min-height:70px;padding:5px 7px 5px 9px;box-sizing:border-box;position:relative;overflow:hidden}
.dcu-ttw-cell[data-empty=false]{background:var(--kt-bg,#eef2f5);box-shadow:inset 3px 0 0 var(--kt-bar,#4084de)}
body[data-ds-dark-theme] .dcu-ttw-cell[data-empty=false]{background:var(--kt-bg-dark,rgba(64,132,222,.26))}
.dcu-ttw-cell[data-empty=true]{background:color-mix(in srgb,#fff 40%,transparent)}
body[data-ds-dark-theme] .dcu-ttw-cell[data-empty=true]{background:rgba(255,255,255,.02)}
.dcu-ttw-course{font-size:12.5px;font-weight:600;line-height:17px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-primary,#23292b)}
.dcu-ttw-cell[data-empty=false] .dcu-ttw-course{color:var(--kt-bar,#4084de);filter:brightness(.62)}
body[data-ds-dark-theme] .dcu-ttw-cell[data-empty=false] .dcu-ttw-course{color:#fff;filter:none}
.dcu-ttw-meta{font-size:11px;line-height:14px;color:var(--dcu-sidebar-secondary,#676b6c);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
body[data-ds-dark-theme] .dcu-ttw-meta{color:rgba(255,255,255,.66)}
`
export function TimetableGrid({ timetable, t }: { timetable: Timetable; t: TranslateNS<typeof NS> }) {
  return <>
    <style>{GRID_STYLE}</style>
    <div className="dcu-ttw-grid" role="table" aria-label={t('timetable.gridLabel')}>
    <div className="dcu-ttw-corner" role="columnheader" aria-label={t('timetable.slotHeader')} />
    {TIMETABLE_DAYS.map(day => <div key={day} className="dcu-ttw-head" role="columnheader">{dayLabel(day)}</div>)}
    {TIMETABLE_SLOTS.map(slot => [
      <div key={`slot-${slot}`} className="dcu-ttw-slot" role="rowheader" data-morning={isMorning(slot)} title={SLOT_TIMES[slot]}>
        {t('timetable.slotLabel').replace('{slot}', String(slot))}
      </div>,
      ...TIMETABLE_DAYS.map(day => {
        const cell = timetable[day][slot]
        return <CourseGridCell key={cellKey(day, slot)} day={day} slot={slot} cell={cell} />
      }),
    ])}
    </div>
  </>
}

function CourseGridCell({ day, slot, cell }: { day: number; slot: number; cell: CourseCell | undefined }) {
  const key = cellKey(day as 1, slot as 1)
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
    title={[cell.course, ...(cellMeta(cell) === '' ? [] : [cellMeta(cell)])].join(' · ')}
  >
    <span className="dcu-ttw-course">{cell.course}</span>
    <span className="dcu-ttw-meta">{cell.teacher ?? ''}</span>
    <span className="dcu-ttw-meta">{cell.room ?? ''}</span>
    {cell.classes !== undefined && cell.classes.length > 0 && <span className="dcu-ttw-meta">{cell.classes.join('、')}</span>}
  </div>
}

/** 上午最后一节，供后续做午休分隔使用。 */
export const MORNING_END_SLOT = AFTERNOON_FIRST_SLOT - 1
