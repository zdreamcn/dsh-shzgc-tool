/**
 * 带班课表：按「星期 × 班级」展示自己带的班当天的课。
 *
 * 与教师工作的班级课表不同，这里不是「选一个班看它整周」，而是
 * 「看某一天，我带的几个班各上什么课」——排课、巡课时按天看更顺手。
 *
 * 首次进入先勾选自己带的班（存本机），之后直接显示当天；
 * 顶部左右箭头切换星期，默认停在今天。
 *
 * 配色与样式刻意对齐教师工作下的课表网格（TimetableGrid）：
 * 同一套 --kt-bg / --kt-bg-dark / --kt-bar 变量、同一个 COURSE_PALETTE、
 * 同样的表头高度与字号层级，避免两处课表观感割裂。
 */
import { useMemo, useRef, useState } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { NS } from './locales.ts'
import {
  TIMETABLE_SLOTS, assignCourseColors, collectCourseNames, periodOf, type Timetable,
} from './timetable-data.ts'
import {
  conflictingRoomKeys, courseColorKey, isRoomConflict, roomsOf,
} from './my-classes-colors.ts'
import { useDragScroll } from './use-drag-scroll.ts'
import { useClassTimetable, type ClassRow } from './class-timetable-source.ts'
import { filterMyClasses, missingClassCount, readMyClassIds, writeMyClassIds } from './my-classes.ts'
import { useMyClassesWeek } from './my-classes-week.ts'
import { MyClassesDialog } from './MyClassesDialog.tsx'
// 勾选弹窗复用批量导出那套模态框样式（dcu-exp-*），必须一并引入，
// 否则弹窗会没有遮罩与面板样式，看起来像浮在页面上的散乱文字。
import { EXPORT_STYLE } from './BatchExportDialog.tsx'
// 按钮、提示条、加载态等通用件；不引入按钮就没有样式
import { TIMETABLE_SHARED_STYLE } from './timetable-shared-style.ts'

/** 今天是周几（1=周一 … 7=周日）。 */
export function todayWeekday(now: Date = new Date()): number {
  const day = now.getDay()
  // JS 里周日是 0，这里换算成 7
  return day === 0 ? 7 : day
}

/** 相对今天偏移 days 天后的星期序号（1~7），用于左右切换。 */
export function shiftWeekday(weekday: number, days: number): number {
  return ((weekday - 1 + days) % 7 + 7) % 7 + 1
}

const WEEKDAY_LABELS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日']

/** 星期的中文名。 */
export function weekdayName(weekday: number): string {
  return WEEKDAY_LABELS[weekday - 1] ?? `周${weekday}`
}

export function MyClassesTimetableView({ t }: { t: TranslateNS<typeof NS> }) {
  const {
    status, classes, needsCredentials, error, filter, reload,
  } = useClassTimetable()
  /*
   * 我带的班：undefined 表示还没设置过（要弹勾选框），
   * 空数组表示设置过但一个都没勾 —— 两者语义不同。
   */
  const [myIds, setMyIds] = useState<string[] | undefined>(() => readMyClassIds())
  const [pickerOpen, setPickerOpen] = useState(false)
  const [weekday, setWeekday] = useState<number>(() => todayWeekday())
  const [today] = useState<number>(() => todayWeekday())
  /** 滚动容器：既承载滚动，也是拖拽平移的区域。 */
  const scrollRef = useRef<HTMLDivElement | null>(null)

  const myClasses: ClassRow[] = myIds === undefined ? [] : filterMyClasses(classes, myIds)
  const missing = myIds === undefined ? 0 : missingClassCount(classes, myIds)
  const week = useMyClassesWeek(myClasses, { xnm: filter.xnm, xqm: filter.xqm })

  /*
   * 配色跨班级统一，键是「课程名 + 授课教师」。
   *
   * 需求明确：必须课程名与教师都相同才同色。只看课程名不够 ——
   * 同一门课换个老师上，是两回事，颜色必须分开，否则辅导员会混淆。
   * 底层仍复用 assignCourseColors，保证与教师课表同一套调色规则。
   */
  const colors = useMemo(() => {
    /*
     * 收集「课程+教师」键。不用 collectCourseNames：它只给课程名，
     * 而这里要的是带教师的键，直接遍历格子更直接。
     */
    const colorKeys: string[] = []
    for (const item of week.weeks) {
      for (const row of Object.values(item.timetable)) {
        for (const cell of Object.values(row ?? {})) {
          if (cell !== undefined) colorKeys.push(courseColorKey(cell.course, cell.teacher))
        }
      }
    }
    return assignCourseColors(colorKeys)
  }, [week.weeks])

  /*
   * 同课同师但教室不同的键：这些格子要加醒目标记。
   * 跨所有班级一起判：同一门课在 A 班在 301、B 班在 302，对辅导员
   * 来说就是「要跑两个地方」，必须提示。
   */
  const roomConflicts = useMemo(
    () => conflictingRoomKeys(week.weeks.map(item => item.timetable)),
    [week.weeks],
  )

  /*
   * 左键按住可拖动课表（抓手效果）。
   * 只有内容真的溢出、可能滚动时才启用，否则拖拽没有意义。
   */
  useDragScroll(scrollRef, week.weeks.length > 0)

  /** 保存勾选结果并关窗。 */
  const confirmClasses = (ids: string[]): void => {
    writeMyClassIds(ids)
    setMyIds(ids)
    setPickerOpen(false)
  }

  if (needsCredentials) {
    return <div className="dcu-ttv-notice" role="alert" data-dcu-my-need-login="">
      <strong>{t('school.timetable.needLoginTitle')}</strong>
      <span>{t('school.timetable.needLoginHint')}</span>
    </div>
  }

  // 首次进入：先让老师勾选自己带的班
  if (myIds === undefined && status === 'ready' && classes.length > 0) {
    return <div className="dcu-my-panel" data-dcu-my-panel="setup">
      <style>{TIMETABLE_SHARED_STYLE}{MY_CLASSES_STYLE}{EXPORT_STYLE}</style>
      <div className="dcu-ttv-notice" data-dcu-my-first="">
        <strong>{t('myClasses.firstTitle')}</strong>
        <span>{t('myClasses.firstHint')}</span>
        <button type="button" className="dcu-ttv-apply" data-dcu-my-open="" onClick={() => setPickerOpen(true)}>
          {t('myClasses.choose')}
        </button>
      </div>
      {pickerOpen && <MyClassesDialog
        t={t}
        classes={classes}
        initialIds={[]}
        required
        onCancel={() => setPickerOpen(false)}
        onConfirm={confirmClasses}
      />}
    </div>
  }

  if (status === 'error') {
    return <div className="dcu-ttv-notice" role="alert" data-dcu-my-error="">
      <strong>{t('school.timetable.classError')}</strong>
      <span>{error ?? t('timetable.errorFallback')}</span>
      <button type="button" className="dcu-ttv-reload" onClick={reload}>{t('timetable.reload')}</button>
    </div>
  }

  // 勾选的班都不在本学期
  if (myIds !== undefined && classes.length > 0 && myClasses.length === 0) {
    return <div className="dcu-my-panel" data-dcu-my-panel="empty">
      <style>{TIMETABLE_SHARED_STYLE}{MY_CLASSES_STYLE}{EXPORT_STYLE}</style>
      <div className="dcu-ttv-notice" data-dcu-my-empty="">
        <strong>{t('myClasses.emptyTitle')}</strong>
        <span>{missing > 0
          ? t('myClasses.emptyMissing').replace('{count}', String(missing))
          : t('myClasses.emptyHint')}</span>
        <button type="button" className="dcu-ttv-apply" data-dcu-my-open="" onClick={() => setPickerOpen(true)}>
          {t('myClasses.choose')}
        </button>
      </div>
      {pickerOpen && <MyClassesDialog
        t={t}
        classes={classes}
        initialIds={myIds}
        onCancel={() => setPickerOpen(false)}
        onConfirm={confirmClasses}
      />}
    </div>
  }

  const isToday = weekday === today
  const columns = week.weeks.length
  return <div className="dcu-my-panel" data-dcu-my-panel="grid">
    <style>{TIMETABLE_SHARED_STYLE}{MY_CLASSES_STYLE}{EXPORT_STYLE}</style>

    {/* 顶部：左右切换星期 + 今天标记 + 学期 + 操作 */}
    <div className="dcu-my-head" data-dcu-my-head="">
      <button
        type="button"
        className="dcu-my-arrow"
        data-dcu-my-prev=""
        aria-label={t('myClasses.prevDay')}
        onClick={() => setWeekday(current => shiftWeekday(current, -1))}
      >‹</button>
      <span className="dcu-my-day" data-dcu-my-day={weekday}>
        {weekdayName(weekday)}
        {isToday && <em className="dcu-my-today">{t('myClasses.today')}</em>}
      </span>
      <button
        type="button"
        className="dcu-my-arrow"
        data-dcu-my-next=""
        aria-label={t('myClasses.nextDay')}
        onClick={() => setWeekday(current => shiftWeekday(current, 1))}
      >›</button>
      <button
        type="button"
        className="dcu-my-today-btn"
        data-dcu-my-today=""
        onClick={() => setWeekday(today)}
      >{t('myClasses.backToday')}</button>
      <span className="dcu-ttv-spacer" />
      <span className="dcu-my-term" data-dcu-my-term="">{week.termLabel}</span>
      <button type="button" className="dcu-ttv-reload" data-dcu-my-manage="" onClick={() => setPickerOpen(true)}>
        {t('myClasses.manage')}
      </button>
      <button type="button" className="dcu-ttv-reload" onClick={week.reload} title={t('timetable.reload')}>
        {t('timetable.reload')}
      </button>
    </div>

    {week.status === 'loading' && <p className="dcu-ttv-loading" role="status" data-dcu-my-loading="">
      {t('myClasses.loading')}
    </p>}

    {week.status === 'error' && <div className="dcu-ttv-notice" role="alert" data-dcu-my-week-error="">
      <strong>{t('school.timetable.classError')}</strong>
      <span>{week.error ?? t('timetable.errorFallback')}</span>
    </div>}

    {/* 部分班级取数失败时明确列出，不让它悄悄缺一列 */}
    {week.failed.length > 0 && <div className="dcu-ttv-notice" data-dcu-my-failed="">
      <strong>{t('myClasses.partialFailed').replace('{count}', String(week.failed.length))}</strong>
      <span>{week.failed.join('、')}</span>
    </div>}

    {columns > 0 && <div className="dcu-my-scroll" data-dcu-my-scroll="" ref={scrollRef}>
      <div
        className="dcu-my-grid"
        role="table"
        aria-label={t('myClasses.gridLabel')}
        data-dcu-my-grid=""
        /* 列数随勾选的班级数变化，交给 CSS 变量，避免为每种数量写死模板 */
        style={{ '--my-cols': columns } as React.CSSProperties}
      >
        {/* 表头：与教师课表同样的 40px 高度、12px 字号 */}
        <div className="dcu-my-corner" role="columnheader">{t('myClasses.slotHeader')}</div>
        {week.weeks.map(item => <div key={item.row.bhId} className="dcu-my-col" role="columnheader" data-dcu-my-col={item.row.bhId}>
          <span className="dcu-my-col-name">{item.row.name}</span>
          {item.row.major !== '' && <span className="dcu-my-col-meta">{item.row.major}</span>}
        </div>)}

        {/* 每节一行 */}
        {TIMETABLE_SLOTS.map(slot => [
          <div
            key={`slot-${slot}`}
            className="dcu-my-slot"
            role="rowheader"
            data-period={periodOf(slot)}
            data-period-start={slot === 1 || slot === 5 || slot === 9}
          >
            {t('timetable.slotLabel').replace('{slot}', String(slot))}
          </div>,
          ...week.weeks.map(item => {
            const cell = item.timetable[weekday]?.[slot]
            if (cell === undefined) {
              return <div key={`${item.row.bhId}-${slot}`} className="dcu-my-cell" role="cell" data-empty="true" />
            }
            // 配色键是「课程+教师」，同课不同师会得到不同颜色
            const color = colors.get(courseColorKey(cell.course, cell.teacher))
            // 同课同师但教室不同 → 加醒目标记，防止跑错教室
            const conflict = isRoomConflict(roomConflicts, cell.course, cell.teacher)
            const rooms = conflict ? roomsOf(week.weeks.map(entry => entry.timetable), cell.course, cell.teacher) : []
            return <div
              key={`${item.row.bhId}-${slot}`}
              className="dcu-my-cell"
              role="cell"
              data-empty="false"
              data-course={cell.course}
              data-room-conflict={conflict ? 'true' : 'false'}
              title={[
                cell.course,
                cell.teacher ?? '',
                cell.room,
                cell.weeks,
                cell.classes,
                // 冲突时把该课用到的全部教室列进提示，直接告诉他要去哪
                conflict ? `该课教室不统一：${rooms.join(' / ')}` : '',
              ].filter(text => text !== '').join(' · ')}
              style={color === undefined
                ? undefined
                : { '--kt-bg': color.bg, '--kt-bg-dark': color.bgDark, '--kt-bar': color.bar } as React.CSSProperties}
            >
              <span className="dcu-my-course">{cell.course}</span>
              {(cell.teacher ?? '') !== '' && <span className="dcu-my-meta dcu-my-teacher">{cell.teacher}</span>}
              <span className="dcu-my-meta dcu-my-room">
                {cell.room}
                {conflict && <em className="dcu-my-room-flag" data-dcu-room-flag="">教室不一</em>}
              </span>
              <span className="dcu-my-meta">{cell.weeks}</span>
            </div>
          }),
        ])}
      </div>
    </div>}

    {pickerOpen && <MyClassesDialog
      t={t}
      classes={classes}
      initialIds={myIds ?? []}
      onCancel={() => setPickerOpen(false)}
      onConfirm={confirmClasses}
    />}
  </div>
}

/**
 * 带班课表样式。
 *
 * 刻意与 TimetableGrid 保持一致：
 *   - 同一套 --kt-bg / --kt-bg-dark / --kt-bar 课程配色变量（含深色态）
 *   - 表头 40px、节次 62px 起、字号 12/10.5 的层级
 *   - 同样的时段分隔绿条、同样的空态底色
 * 差别只在表头：教师课表列是星期，这里列是班级。
 */
export const MY_CLASSES_STYLE = `
/*
 * 面板占满工作台可用高度。
 *
 * 工作台内容区（.dcu-ws-body）本身就是 flex:1 + min-height:0 的可伸缩容器，
 * 带 16/20/24 的内边距。面板 height:100% 撑满后，课表网格用 flex:1
 * 吃掉剩余空间，滚动容器底部就自然贴近窗口底部 —— 而不是像之前那样
 * 卡在 min(72vh,760px) 的硬上限上，下面空出一大块。
 */
.dcu-my-panel{display:flex;flex-direction:column;gap:10px;height:100%;min-height:0}
/* ---- 顶部日期条 ---- */
.dcu-my-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.dcu-my-arrow{width:30px;height:30px;display:grid;place-items:center;font-size:17px;line-height:1;border-radius:8px;border:1px solid rgba(0,0,0,.14);background:var(--dsw-alias-bg-base,#fff);color:var(--dcu-ttw-head,#41524a);cursor:pointer;transition:border-color .14s ease,background .14s ease}
.dcu-my-arrow:hover{border-color:#15a93c;color:#127a2e;background:rgba(21,169,60,.06)}
body[data-ds-dark-theme] .dcu-my-arrow{background:#242827;border-color:rgba(255,255,255,.18);color:#c3cec7}
.dcu-my-day{display:inline-flex;align-items:baseline;gap:5px;font-size:17px;font-weight:700;min-width:104px;justify-content:center;color:var(--dsw-alias-label-primary,#23292b)}
body[data-ds-dark-theme] .dcu-my-day{color:#e6ebe8}
.dcu-my-today{font-style:normal;font-size:11.5px;font-weight:600;color:#15a93c}
.dcu-my-today-btn{font:inherit;font-size:11.5px;padding:3px 9px;border-radius:999px;border:1px solid rgba(21,169,60,.4);background:transparent;color:#127a2e;cursor:pointer}
.dcu-my-today-btn:hover{background:rgba(21,169,60,.1)}
body[data-ds-dark-theme] .dcu-my-today-btn{color:#7fd79a;border-color:rgba(21,169,60,.5)}
.dcu-my-term{font-size:12px;color:var(--dcu-ttw-slot,#5b6961)}
body[data-ds-dark-theme] .dcu-my-term{color:#94a29a}

/* ---- 滚动容器：双向滚动，撑满面板剩余高度 ---- */
/*
 * 高度交给 flex 算，不写死 vh：
 * 面板已撑满工作台内容区，flex:1 + min-height:0 能让容器精确占满
 * 「顶部日期条以下、窗口底部以上」的空间，最大化可用高度；
 * 同时 min-height:0 保证内容再多也不会把面板顶出屏幕（而是内部滚动）。
 */
.dcu-my-scroll{flex:1;min-height:0;overflow:auto;max-width:100%;border-radius:10px;overscroll-behavior:contain;cursor:grab;margin-bottom:-4px}
/*
 * 上面 -4px 的来源：工作台内容区底部有 24px 内边距（.dcu-ws-body，
 * 被所有工作台页面共用，不能为这一页改）。需求是「距窗口底部 20px」，
 * 所以把滚动容器向下多伸 4px 抵消差值，视觉上正好贴到 20px。
 * 负 margin 只作用在本页，不污染共用样式。
 */
/* 拖拽中：抓手光标 + 禁止选中文字，避免拖出一片蓝色选区 */
.dcu-my-scroll[data-dragging=true],.dcu-my-scroll[data-dragging=true] *{cursor:grabbing;user-select:none}

/* ---- 网格：与教师课表同款线条、圆角与最小列宽 ---- */
.dcu-my-grid{--dcu-ttw-line:#dfe8e2;--dcu-ttw-head:#41524a;--dcu-ttw-slot:#5b6961;--dcu-ttw-empty:#fbfdfb;display:grid;grid-template-columns:64px repeat(var(--my-cols,3),minmax(116px,1fr));gap:1px;background:var(--dcu-ttw-line);border-radius:10px;min-width:min-content}
body[data-ds-dark-theme] .dcu-my-grid{--dcu-ttw-line:#2f3833;--dcu-ttw-head:#c3cec7;--dcu-ttw-slot:#94a29a;--dcu-ttw-empty:#1b211d}
.dcu-my-corner,.dcu-my-col,.dcu-my-slot,.dcu-my-cell{background:var(--dsw-alias-bg-base,#fff)}
body[data-ds-dark-theme] .dcu-my-corner,body[data-ds-dark-theme] .dcu-my-col,body[data-ds-dark-theme] .dcu-my-slot{background:#1e2222}
.dcu-my-corner,.dcu-my-col{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:1px;height:40px;font-size:12px;font-weight:600;color:var(--dcu-ttw-head)}
/*
 * 冻结表头行：班级名那一行始终贴在容器顶部。
 * z-index 要高于普通格子，且底色必须不透明 —— 否则滚动时格子会从
 * 表头下方透出来。左上角（节次表头）层级最高，它要同时盖住行与列。
 */
.dcu-my-corner,.dcu-my-col{position:sticky;top:0;z-index:3}
.dcu-my-corner{left:0;z-index:5}
.dcu-my-col-name{line-height:14px;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dcu-my-col-meta{font-size:10px;font-weight:400;line-height:12px;color:var(--dcu-ttw-slot);max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
/*
 * 冻结节次列：第1节、第2节… 始终贴在容器左侧。
 * 底色同样必须不透明，且层级高于课程格、低于表头。
 */
.dcu-my-slot{display:flex;align-items:center;justify-content:center;padding:2px;min-height:62px;font-size:11px;font-weight:600;color:var(--dcu-ttw-head);position:sticky;left:0;z-index:2}
/* 时段分隔：上午/下午、下午/晚上各一条品牌绿细条，与教师课表一致 */
.dcu-my-slot[data-period-start=true]{box-shadow:inset 0 3px 0 var(--dcu-sidebar-brand-soft,#eef9f0)}

/* ---- 课程格：同一套配色变量 + 深色态 ---- */
.dcu-my-cell{display:flex;flex-direction:column;justify-content:center;gap:1px;min-height:62px;padding:5px 6px 5px 8px;box-sizing:border-box;position:relative}
.dcu-my-cell[data-empty=false]{background:var(--kt-bg,#eef2f5);box-shadow:inset 3px 0 0 var(--kt-bar,#4084de)}
body[data-ds-dark-theme] .dcu-my-cell[data-empty=false]{background:var(--kt-bg-dark,rgba(64,132,222,.26))}
.dcu-my-cell[data-empty=true]{background:var(--dcu-ttw-empty)}
.dcu-my-course{font-size:12px;font-weight:600;line-height:15px;overflow-wrap:anywhere;word-break:break-word;text-wrap:pretty;color:var(--dsw-alias-label-primary,#23292b)}
.dcu-my-cell[data-empty=false] .dcu-my-course{color:var(--kt-bar,#4084de);filter:brightness(.62)}
body[data-ds-dark-theme] .dcu-my-cell[data-empty=false] .dcu-my-course{color:#fff;filter:none}
.dcu-my-meta{font-size:10.5px;line-height:14px;overflow-wrap:anywhere;word-break:break-word;text-wrap:pretty;color:var(--dcu-ttw-head)}
.dcu-my-teacher{font-weight:600}
/*
 * 教室冲突标记：同课同师但教室不同。
 *
 * 只在这种情况出现，平时不打扰；用橙红底白字的小标签，
 * 在浅色课程底上依然醒目，且不依赖课程配色（课程色是随机的）。
 */
.dcu-my-room{display:inline-flex;align-items:center;gap:4px;flex-wrap:wrap}
.dcu-my-room-flag{font-style:normal;font-size:9.5px;line-height:13px;padding:0 4px;border-radius:3px;background:#d9534f;color:#fff;font-weight:600;white-space:nowrap}
body[data-ds-dark-theme] .dcu-my-room-flag{background:#e06c68;color:#1b201d}
/* 冲突格子左侧色条换成橙红，即使不看文字也能注意到 */
.dcu-my-cell[data-room-conflict=true]{box-shadow:inset 3px 0 0 #d9534f}
body[data-ds-dark-theme] .dcu-my-meta{color:rgba(255,255,255,.66)}
body[data-ds-dark-theme] .dcu-my-teacher{color:rgba(255,255,255,.86)}
`
