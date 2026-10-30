import { useEffect, useState } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { NS } from './locales.ts'
import { openJwDialog } from './jw-guard.ts'
import { TimetableGrid } from './TimetableGrid.tsx'
import { ClassTimetableView } from './ClassTimetableView.tsx'
import { RoomTimetableView } from './RoomTimetableView.tsx'
import { countCourses, outOfRangeCells, TIMETABLE_SLOTS } from './timetable-data.ts'
import { useTeacherTimetable, fetchTeacherSheet } from './teacher-timetable-source.ts'
import { TeacherPicker } from './TeacherPicker.tsx'
import { BatchExportDialog, EXPORT_STYLE, type ExportCandidate } from './BatchExportDialog.tsx'
import { ExportResultDialog } from './ExportResultDialog.tsx'
import { useTimetableExport } from './use-timetable-export.ts'
import type { DirectoryPicker } from './timetable-export.ts'
import type { PrintSheet } from './timetable-print.ts'

/**
 * 教师课表：默认本人 + 当前学年学期，可切换查看其他老师。
 *
 * 数据与选项全部来自教务系统（Host 端保持登录态）：
 * 学年/学期下拉的选项、当前学期、学期显示名都由接口给，前端不拼装、不猜。
 * 默认看谁也是接口算的——登录账号即工号，服务端拿它去教师名册匹配。
 *
 * 三种状态必须区分清楚，否则会把「教务登不上」误读成「这学期没课」：
 *   loading  拉取中
 *   error    教务不可达 / 登录失败 / 无权限（显示原因 + 重试）
 *   ready 且 0 条 → 本学期确实没排课（显示空课表 + 提示）
 *
 * 本组件是「学校课表」左侧菜单里「教师课表」一项的内容，不再自带整页标题。
 */
export function TeacherTimetableView({ t, pickDirectory }: { t: TranslateNS<typeof NS>; pickDirectory?: () => Promise<string | null> }) {
  const {
    status, filterOptions, teachers, self, teacherLabel, isSelf, termLabel,
    timetable, courseCount, error, needsCredentials, filter, dirty,
    setFilter, view, backToSelf, reload,
  } = useTeacherTimetable()
  const exporter = useTimetableExport({ pickDirectory } as DirectoryPicker, t)
  const [batchOpen, setBatchOpen] = useState(false)

  /*
   * 未登录教务时**直接弹登录框**（需求）。
   * 已经保存过账号密码的情况由 Host 端自动登录，走不到这里。
   */
  useEffect(() => {
    if (!needsCredentials) return
    openJwDialog(t('school.timetable.needLoginHint'))
  }, [needsCredentials, t])

  // 选项原样来自接口。「全部」这类空值不参与选择，但保留给服务端语义。
  const yearOptions = (filterOptions?.years ?? []).filter(option => option.value !== '')
  const termOptions = (filterOptions?.terms ?? []).filter(option => option.value !== '')
  const optionsReady = yearOptions.length > 0 && termOptions.length > 0
  // 超出网格范围的课：算出来提示用户，不静默丢弃。
  const overflow = outOfRangeCells(timetable)

  const subtitle = status === 'loading'
    ? t('timetable.loading')
    : status === 'error'
      ? t('timetable.failed')
      : t('timetable.subtitle')
        .replace('{term}', termLabel === '' ? '—' : termLabel)
        .replace('{count}', String(courseCount))

  /** 当前正在看的那份课表，供「导出 PDF」用。 */
  const currentSheet = (): PrintSheet => ({
    kind: t('school.timetable.teacher'),
    subject: teacherLabel !== '' ? teacherLabel : t('timetable.export.self'),
    scope: '',
    term: termLabel,
    timetable,
  })

  /*
   * 批量导出的候选：老师名册按学院分组。
   * 名册本身已按当前学年学期取过，这里不再额外请求。
   */
  const teacherCandidates: ExportCandidate[] = teachers.map(teacher => ({
    id: teacher.jgh,
    label: teacher.name,
    scope: teacher.college,
    group: teacher.college,
    subgroup: '',
  }))

  /** 批量导出时按老师逐个取课表；取不到返回 undefined 由弹窗跳过。 */
  const loadTeacherSheet = async (candidate: ExportCandidate): Promise<PrintSheet | undefined> => {
    const teacher = teachers.find(item => item.jgh === candidate.id)
    if (teacher === undefined) return undefined
    const sheet = await fetchTeacherSheet(teacher, { xnm: filter.xnm, xqm: filter.xqm })
    if (sheet === undefined) return undefined
    return {
      kind: t('school.timetable.teacher'),
      subject: teacher.name,
      scope: teacher.college,
      term: sheet.termLabel === '' ? termLabel : sheet.termLabel,
      timetable: sheet.timetable,
    }
  }

  return <div className="dcu-ttv-panel" data-dcu-timetable-panel="teacher">
    <style>{EXPORT_STYLE}</style>
    <div className="dcu-ws-timetable-head">
      <span className="dcu-ws-timetable-title">{t('school.timetable.teacher')}</span>
      <span className="dcu-ws-timetable-sub" data-dcu-timetable-subtitle="" data-status={status}>{subtitle}</span>
      <span className="dcu-ttv-spacer" />
      <label className="dcu-ttv-picker">
        <span>{t('timetable.yearLabel')}</span>
        <select
          value={filter.xnm}
          disabled={!optionsReady}
          data-dcu-timetable-year=""
          onChange={event => { setFilter({ xnm: event.target.value }) }}
        >
          {/* 选项文字直接用服务端给的 label（如「2026-2027」） */}
          {yearOptions.map(option => (
            <option key={option.value} value={option.value}>{option.label}</option>
          ))}
          {!optionsReady && <option value={filter.xnm}>{filter.xnm}</option>}
        </select>
      </label>
      <label className="dcu-ttv-picker">
        <span>{t('timetable.termLabel')}</span>
        <select
          value={filter.xqm}
          disabled={!optionsReady}
          data-dcu-timetable-term=""
          onChange={event => { setFilter({ xqm: event.target.value }) }}
        >
          {termOptions.map(option => (
            <option key={option.value} value={option.value}>{option.label}</option>
          ))}
          {!optionsReady && <option value={filter.xqm}>{filter.xqm}</option>}
        </select>
      </label>
      <label className="dcu-ttv-picker">
        <span>{t('school.timetable.teacherLabel')}</span>
        <TeacherPicker
          t={t}
          teachers={teachers}
          self={self}
          value={filter.jgh}
          onChange={jgh => { setFilter({ jgh }) }}
          scopeHint={t('school.timetable.teacherScope').replace('{term}', termLabel === '' ? '—' : termLabel)}
        />
      </label>
      <button type="button" className="dcu-ttv-apply" onClick={view} data-dcu-teacher-apply="" data-dirty={dirty}>
        {t('school.timetable.view')}
      </button>
      {dirty && <span className="dcu-ttv-dirty" role="status" data-dcu-teacher-dirty="">
        <span className="dcu-ttv-dirty-dot" aria-hidden="true" />
        {t('school.timetable.teacherDirty')}
      </span>}
      {!isSelf && status === 'ready' && self !== undefined && <button type="button" className="dcu-ttv-reload" onClick={backToSelf} data-dcu-teacher-self="">
        {t('school.timetable.backToSelf')}
      </button>}
      <button type="button" className="dcu-ttv-reload" onClick={reload} title={t('timetable.reload')}>
        {t('timetable.reload')}
      </button>
      {/* 导出：只导当前这份；批量走弹窗，可先筛学院再勾老师 */}
      <button
        type="button"
        className="dcu-exp-btn"
        data-dcu-export-one=""
        disabled={exporter.busy || status !== 'ready'}
        onClick={() => { void exporter.exportOne(currentSheet()) }}
      >{t('timetable.export.pdf')}</button>
      <button
        type="button"
        className="dcu-exp-btn"
        data-dcu-export-batch=""
        disabled={exporter.busy || teachers.length === 0}
        onClick={() => setBatchOpen(true)}
      >{t('timetable.export.batch')}</button>
    </div>

    {exporter.message !== '' && <p className="dcu-ttv-foot" role="status" data-dcu-export-msg="" data-ok={exporter.ok}>
      {exporter.message}
    </p>}

    {status === 'error' && <div className="dcu-ttv-notice" role="alert" data-dcu-timetable-error="">
      <strong>{t('timetable.errorTitle')}</strong>
      <span>{error ?? t('timetable.errorFallback')}</span>
      {/* 未登录时不再写一行提示，而是直接弹登录框（见下方 effect） */}
      {needsCredentials && <button type="button" className="dcu-ttv-reload"
        onClick={() => openJwDialog(t('school.timetable.needLoginHint'))}>{t('school.timetable.needLogin')}</button>}
    </div>}

    {/* 名册拿不到时不能停在空白：说明是账号对不上还是教务没数据 */}
    {status === 'ready' && teachers.length === 0 && <div className="dcu-ttv-notice" data-dcu-teacher-empty="">
      <strong>{t('school.timetable.teacherNoneTitle')}</strong>
      <span>{t('school.timetable.teacherNoneHint')}</span>
    </div>}

    {status === 'ready' && courseCount === 0 && teachers.length > 0 && <div className="dcu-ttv-notice" data-dcu-timetable-empty="">
      <strong>{t('timetable.emptyTitle')}</strong>
      <span>{t('timetable.emptyHint').replace('{term}', termLabel === '' ? '—' : termLabel)}</span>
    </div>}

    <TimetableGrid timetable={timetable} t={t} />

    {/* 超出 10 节 × 7 天的课不会显示，必须明确告知，避免看起来「就这些课」 */}
    {status === 'ready' && (overflow.slots.length > 0 || overflow.days.length > 0) && <div className="dcu-ttv-notice" data-dcu-timetable-overflow="">
      <strong>{t('timetable.overflowTitle')}</strong>
      <span>
        {t('timetable.overflowHint')
          .replace('{slots}', overflow.slots.length > 0 ? t('timetable.overflowSlots').replace('{list}', overflow.slots.join('、')) : '')
          .replace('{days}', overflow.days.length > 0 ? t('timetable.overflowDays').replace('{list}', overflow.days.join('、')) : '')
          .replace('{max}', String(TIMETABLE_SLOTS.length))}
      </span>
    </div>}

    {status === 'ready' && courseCount > 0 && <p className="dcu-ttv-foot">
      {t('timetable.footer').replace('{count}', String(countCourses(timetable)))}
      {teacherLabel !== '' && <span data-dcu-teacher-label=""> · {teacherLabel}</span>}
    </p>}

    {batchOpen && <BatchExportDialog
      t={t}
      kind={t('school.timetable.teacher')}
      term={termLabel}
      groupLabel={t('timetable.export.groupCollege')}
      subgroupLabel=""
      picker={{ pickDirectory }}
      candidates={teacherCandidates}
      onClose={() => setBatchOpen(false)}
      loadSheet={loadTeacherSheet}
    />}

    {exporter.report !== undefined && <ExportResultDialog
      t={t}
      files={exporter.report.files}
      failures={exporter.report.failures}
      batch={exporter.report.batch}
      onClose={exporter.dismissReport}
    />}
  </div>
}

const VIEW_STYLE = `
.dcu-ws-timetable{display:flex;flex-direction:column;gap:10px}
.dcu-ws-timetable-head{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.dcu-ttv-spacer{flex:1}
.dcu-ttv-picker{display:inline-flex;align-items:center;gap:5px;font-size:12px;color:var(--dcu-sidebar-tertiary,#5b6961)}
.dcu-ttv-picker select{font:inherit;font-size:12px;padding:3px 6px;border-radius:6px;border:1px solid rgba(0,0,0,.14);background:var(--dsw-alias-bg-base,#fff);color:inherit;cursor:pointer}
.dcu-ttv-picker select:disabled{opacity:.55;cursor:default}
body[data-ds-dark-theme] .dcu-ttv-picker select{border-color:rgba(255,255,255,.18);background:#242827;color:#e6ebe8}
/* 周次输入框：与下拉同高同宽风格，非法时才描红 */
.dcu-ttv-week{font:inherit;font-size:12px;width:96px;padding:3px 8px;border-radius:6px;border:1px solid rgba(0,0,0,.14);background:var(--dsw-alias-bg-base,#fff);color:inherit;outline:none}
.dcu-ttv-week:focus{border-color:#15a93c;box-shadow:0 0 0 3px rgba(21,169,60,.16)}
.dcu-ttv-week[data-invalid=true]{border-color:#c0392b;box-shadow:0 0 0 3px rgba(192,57,43,.14)}
body[data-ds-dark-theme] .dcu-ttv-week{border-color:rgba(255,255,255,.18);background:#242827;color:#e6ebe8}
.dcu-ttv-week-error{font-size:11.5px;line-height:16px;color:#c0392b}
body[data-ds-dark-theme] .dcu-ttv-week-error{color:#f0a8a8}

/* 教师搜索选择器：输入框 + 浮层结果列表 */
.dcu-tpk{position:relative;min-width:180px}
.dcu-tpk-field{display:inline-flex;align-items:center;position:relative}
.dcu-tpk-input{font:inherit;font-size:12px;width:190px;padding:3px 22px 3px 8px;border-radius:6px;border:1px solid rgba(0,0,0,.14);background:var(--dsw-alias-bg-base,#fff);color:inherit;outline:none}
.dcu-tpk-input:focus{border-color:#15a93c;box-shadow:0 0 0 3px rgba(21,169,60,.16)}
body[data-ds-dark-theme] .dcu-tpk-input{border-color:rgba(255,255,255,.18);background:#242827;color:#e6ebe8}
.dcu-tpk-clear{appearance:none;position:absolute;right:4px;top:50%;transform:translateY(-50%);width:16px;height:16px;padding:0;border:none;border-radius:50%;background:rgba(0,0,0,.12);color:inherit;font-size:11px;line-height:16px;cursor:pointer;display:grid;place-items:center}
.dcu-tpk-clear:hover{background:rgba(0,0,0,.24)}
body[data-ds-dark-theme] .dcu-tpk-clear{background:rgba(255,255,255,.18)}
.dcu-tpk-list{position:absolute;top:calc(100% + 4px);left:0;z-index:50;min-width:260px;max-width:320px;max-height:280px;overflow-y:auto;padding:4px;border-radius:8px;border:1px solid rgba(0,0,0,.12);background:var(--dsw-alias-bg-base,#fff);box-shadow:0 8px 24px rgba(0,0,0,.16)}
body[data-ds-dark-theme] .dcu-tpk-list{background:#242827;border-color:rgba(255,255,255,.16);box-shadow:0 8px 24px rgba(0,0,0,.5)}
.dcu-tpk-item{display:flex;flex-direction:column;gap:1px;width:100%;padding:6px 8px;border:none;border-radius:6px;background:transparent;font:inherit;font-size:12px;text-align:left;cursor:pointer;color:inherit}
.dcu-tpk-item:hover{background:rgba(21,169,60,.08)}
.dcu-tpk-item[data-active=true]{background:rgba(21,169,60,.14);outline:1px solid rgba(21,169,60,.35)}
.dcu-tpk-name{font-weight:600;line-height:16px}
.dcu-tpk-meta{font-size:10.5px;line-height:14px;color:var(--dcu-sidebar-tertiary,#5b6961)}
body[data-ds-dark-theme] .dcu-tpk-meta{color:rgba(255,255,255,.6)}
.dcu-tpk-empty,.dcu-tpk-more{padding:8px 10px;font-size:11.5px;line-height:16px;color:var(--dcu-sidebar-tertiary,#5b6961)}
/* 名单范围提示：贴在结果列表顶部，说明「只列该学期有课的老师」 */
.dcu-tpk-scope{margin:2px 4px 4px;padding:6px 8px;border-radius:6px;font-size:11.5px;line-height:16px;background:rgba(21,169,60,.08);color:#14713a}
body[data-ds-dark-theme] .dcu-tpk-scope{background:rgba(21,169,60,.16);color:#a8e0b8}
.dcu-ttv-reload{appearance:none;font:inherit;font-size:12px;padding:4px 10px;border-radius:6px;border:1px solid rgba(0,0,0,.14);background:transparent;color:inherit;cursor:pointer}
.dcu-ttv-reload:hover{background:rgba(0,0,0,.05)}
body[data-ds-dark-theme] .dcu-ttv-reload{border-color:rgba(255,255,255,.18)}
body[data-ds-dark-theme] .dcu-ttv-reload:hover{background:rgba(255,255,255,.08)}
/*
 * 「筛选」按钮：条件改动未生效时变成实心品牌色 + 呼吸圆点，
 * 让「需要我点一下」这件事在视觉上无法忽略；提交后又变回普通按钮。
 */
.dcu-ttv-apply{appearance:none;position:relative;display:inline-flex;align-items:center;gap:6px;font:inherit;font-size:12px;font-weight:600;padding:4px 12px;border-radius:6px;border:1px solid rgba(0,0,0,.14);background:transparent;color:inherit;cursor:pointer;transition:background .16s ease,border-color .16s ease,color .16s ease,box-shadow .16s ease}
.dcu-ttv-apply:hover{background:rgba(0,0,0,.05)}
body[data-ds-dark-theme] .dcu-ttv-apply{border-color:rgba(255,255,255,.18)}
body[data-ds-dark-theme] .dcu-ttv-apply:hover{background:rgba(255,255,255,.08)}
.dcu-ttv-apply[data-dirty=true]{border-color:transparent;background:#15a93c;color:#fff;box-shadow:0 0 0 3px rgba(21,169,60,.18)}
.dcu-ttv-apply[data-dirty=true]:hover{background:#12902f}
.dcu-ttv-apply[data-dirty=true]::after{content:"";width:6px;height:6px;border-radius:50%;background:#fff;animation:dcu-ttv-pulse 1.4s ease-out infinite}
@keyframes dcu-ttv-pulse{0%{box-shadow:0 0 0 0 rgba(255,255,255,.85)}70%{box-shadow:0 0 0 5px rgba(255,255,255,0)}100%{box-shadow:0 0 0 0 rgba(255,255,255,0)}}
@media (prefers-reduced-motion:reduce){.dcu-ttv-apply[data-dirty=true]::after{animation:none}}
/* 提示胶囊：与按钮同行，绿色系呼应「需要动作」，不是灰色小字 */
.dcu-ttv-dirty{display:inline-flex;align-items:center;gap:6px;padding:3px 10px;border-radius:999px;font-size:12px;font-weight:500;line-height:18px;background:rgba(21,169,60,.12);color:#14713a;border:1px solid rgba(21,169,60,.28)}
.dcu-ttv-dirty-dot{width:6px;height:6px;flex:none;border-radius:50%;background:#15a93c}
body[data-ds-dark-theme] .dcu-ttv-dirty{background:rgba(21,169,60,.2);color:#a8e0b8;border-color:rgba(21,169,60,.4)}
body[data-ds-dark-theme] .dcu-ttv-dirty-dot{background:#a8e0b8}
.dcu-ttv-notice{display:flex;flex-direction:column;gap:3px;padding:10px 12px;border-radius:8px;font-size:12.5px;line-height:18px;border:1px solid rgba(0,0,0,.08);background:#fdf3e2;color:#7a5312}
body[data-ds-dark-theme] .dcu-ttv-notice{background:rgba(186,124,26,.16);border-color:rgba(186,124,26,.3);color:#f0d3a4}
.dcu-ttv-notice strong{font-weight:600}
.dcu-ttv-foot{margin:0;font-size:11.5px;color:var(--dcu-sidebar-tertiary,#5b6961)}
/*
 * 加载提示：不能是灰色小字，否则页面一片空白时用户以为卡死了。
 * 用带旋转指示的行内块，位置与内容区对齐。
 */
.dcu-ttv-loading{display:inline-flex;align-items:center;gap:8px;padding:8px 12px;border-radius:8px;font-size:12.5px;line-height:18px;background:color-mix(in srgb,var(--dcu-sidebar-primary,#20372a) 5%,transparent);color:var(--dcu-sidebar-secondary,#42504a)}
.dcu-ttv-loading::before{content:"";width:12px;height:12px;flex:none;border-radius:50%;border:2px solid rgba(21,169,60,.28);border-top-color:#15a93c;animation:dcu-ttv-spin .8s linear infinite}
body[data-ds-dark-theme] .dcu-ttv-loading{background:rgba(255,255,255,.06);color:rgba(255,255,255,.78)}
@media (prefers-reduced-motion:reduce){.dcu-ttv-loading::before{animation:none}}
@keyframes dcu-ttv-spin{to{transform:rotate(360deg)}}

/* 左侧二级菜单：与内容区并排，窄屏时折到上方 */
.dcu-ttv-shell{display:grid;grid-template-columns:168px minmax(0,1fr);gap:18px;align-items:start}
@media (max-width:900px){.dcu-ttv-shell{grid-template-columns:minmax(0,1fr)}}
.dcu-ttv-nav{display:flex;flex-direction:column;gap:2px;padding:6px;border-radius:10px;background:color-mix(in srgb,var(--dcu-sidebar-primary,#20372a) 4%,transparent);border:1px solid rgba(0,0,0,.06)}
body[data-ds-dark-theme] .dcu-ttv-nav{background:rgba(255,255,255,.04);border-color:rgba(255,255,255,.09)}
.dcu-ttv-nav-item{appearance:none;display:flex;align-items:center;gap:8px;width:100%;padding:9px 10px;border:0;border-radius:8px;background:transparent;color:var(--dsw-alias-label-primary,#23292b);font:inherit;font-size:13px;text-align:left;cursor:pointer;transition:background .12s ease,color .12s ease}
.dcu-ttv-nav-item:hover{background:rgba(0,0,0,.05)}
body[data-ds-dark-theme] .dcu-ttv-nav-item:hover{background:rgba(255,255,255,.07)}
.dcu-ttv-nav-item[aria-current=page]{background:#e2f5e6;color:#14713a;font-weight:600}
body[data-ds-dark-theme] .dcu-ttv-nav-item[aria-current=page]{background:rgba(21,169,60,.2);color:#a8e0b8}
.dcu-ttv-nav-item:focus-visible{outline:2px solid #0f6fe0;outline-offset:1px}
.dcu-ttv-nav-dot{width:3px;height:16px;border-radius:2px;background:currentColor;opacity:0;flex:none}
.dcu-ttv-nav-item[aria-current=page] .dcu-ttv-nav-dot{opacity:1}
.dcu-ttv-body{min-width:0}
.dcu-ttv-panel{display:flex;flex-direction:column;gap:10px}
.dcu-ttv-placeholder{display:flex;flex-direction:column;gap:6px;padding:28px 20px;border-radius:10px;border:1px dashed rgba(0,0,0,.16);background:color-mix(in srgb,var(--dcu-sidebar-primary,#20372a) 3%,transparent);color:var(--dcu-sidebar-tertiary,#5b6961);font-size:13px;line-height:20px}
body[data-ds-dark-theme] .dcu-ttv-placeholder{border-color:rgba(255,255,255,.16);background:rgba(255,255,255,.03)}
.dcu-ttv-placeholder strong{color:var(--dsw-alias-label-primary,#23292b);font-size:14px}
body[data-ds-dark-theme] .dcu-ttv-placeholder strong{color:#e6ebe8}

/* 班级课表：筛选条与班级列表 */
.dcu-cls-filters{display:flex;flex-wrap:wrap;gap:10px;align-items:center;padding:10px 12px;border-radius:10px;background:color-mix(in srgb,var(--dcu-sidebar-primary,#20372a) 3%,transparent);border:1px solid rgba(0,0,0,.06)}
body[data-ds-dark-theme] .dcu-cls-filters{background:rgba(255,255,255,.04);border-color:rgba(255,255,255,.09)}
.dcu-cls-list{display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:8px}
.dcu-cls-item{appearance:none;display:flex;flex-direction:column;gap:2px;padding:9px 11px;border-radius:9px;border:1px solid rgba(0,0,0,.08);background:var(--dsw-alias-bg-base,#fff);color:inherit;font:inherit;text-align:left;cursor:pointer;transition:border-color .12s ease,background .12s ease}
.dcu-cls-item:hover{border-color:#15a93c;background:#f2fbf4}
body[data-ds-dark-theme] .dcu-cls-item{background:#1e2222;border-color:rgba(255,255,255,.12)}
body[data-ds-dark-theme] .dcu-cls-item:hover{background:rgba(21,169,60,.14);border-color:rgba(21,169,60,.5)}
.dcu-cls-item:focus-visible{outline:2px solid #0f6fe0;outline-offset:1px}
.dcu-cls-name{font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary,#23292b)}
body[data-ds-dark-theme] .dcu-cls-name{color:#e6ebe8}
.dcu-cls-meta{font-size:11px;line-height:15px;color:var(--dcu-sidebar-tertiary,#5b6961);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
body[data-ds-dark-theme] .dcu-cls-meta{color:rgba(255,255,255,.6)}

/* 计数 + 搜索框同一行：左侧计数，右侧模糊搜索 */
.dcu-cls-toolbar{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
.dcu-cls-toolbar .dcu-ttv-foot{flex:1;min-width:0;margin:0}
.dcu-cls-search{position:relative;display:inline-flex;align-items:center;gap:6px;flex:none;width:220px;max-width:100%;padding:5px 9px 5px 10px;border-radius:999px;border:1px solid rgba(0,0,0,.14);background:var(--dsw-alias-bg-base,#fff);color:var(--dcu-sidebar-tertiary,#5b6961);transition:border-color .14s ease,box-shadow .14s ease}
.dcu-cls-search:focus-within{border-color:#15a93c;box-shadow:0 0 0 3px rgba(21,169,60,.16)}
body[data-ds-dark-theme] .dcu-cls-search{border-color:rgba(255,255,255,.18);background:#1e2222}
.dcu-cls-search svg{flex:none;opacity:.7}
.dcu-cls-search input{flex:1;min-width:0;border:0;outline:none;background:transparent;font:inherit;font-size:12.5px;color:var(--dsw-alias-label-primary,#23292b);padding:0}
body[data-ds-dark-theme] .dcu-cls-search input{color:#e6ebe8}
.dcu-cls-search input::placeholder{color:var(--dcu-sidebar-tertiary,#8b9490);opacity:1}
/* 去掉 type=search 自带的清除按钮，避免和自定义 × 重叠 */
.dcu-cls-search input::-webkit-search-cancel-button{-webkit-appearance:none;appearance:none}
.dcu-cls-search-clear{appearance:none;flex:none;display:grid;place-items:center;width:16px;height:16px;padding:0;border:0;border-radius:50%;background:rgba(0,0,0,.12);color:#fff;font-size:11px;line-height:1;cursor:pointer}
.dcu-cls-search-clear:hover{background:rgba(0,0,0,.28)}
body[data-ds-dark-theme] .dcu-cls-search-clear{background:rgba(255,255,255,.24);color:#1b201d}
body[data-ds-dark-theme] .dcu-cls-search-clear:hover{background:rgba(255,255,255,.4)}
`

/** 「学校课表」下的三个子视图。 */
export type SchoolTimetableTab = 'teacher' | 'class' | 'room'

const SCHOOL_TAB_KEYS = [
  { id: 'teacher' as const, label: 'school.timetable.teacher' },
  { id: 'class' as const, label: 'school.timetable.class' },
  { id: 'room' as const, label: 'school.timetable.room' },
] as const

/**
 * 学校课表：左侧垂直菜单（教师课表 / 班级课表 / 场地课表）+ 右侧对应内容。
 *
 * 「教师课表」复用原来那套完整课表视图；
 * 「班级课表」走 N214505 的两级视图；「场地课表」待接入。
 * 切换只切右侧内容，不做整页跳转，保留各自的状态（如已选学年学期）。
 */
export function TimetableView({ t, pickDirectory }: { t: TranslateNS<typeof NS>; pickDirectory?: () => Promise<string | null> }) {
  const [tab, setTab] = useState<SchoolTimetableTab>('teacher')
  return <div className="dcu-ws-timetable" data-dcu-workspace-content="timetable">
    <style>{VIEW_STYLE}</style>
    <div className="dcu-ttv-shell">
      <nav className="dcu-ttv-nav" role="tablist" aria-orientation="vertical" aria-label={t('school.timetable.tabs')} data-dcu-timetable-nav="">
        {SCHOOL_TAB_KEYS.map(item => <button
          key={item.id}
          type="button"
          role="tab"
          className="dcu-ttv-nav-item"
          aria-selected={tab === item.id}
          aria-current={tab === item.id ? 'page' : undefined}
          data-dcu-timetable-tab={item.id}
          onClick={() => { setTab(item.id) }}
        >
          <span className="dcu-ttv-nav-dot" aria-hidden="true" />
          {t(item.label)}
        </button>)}
      </nav>
      <div className="dcu-ttv-body" role="tabpanel">
        {tab === 'teacher' && <TeacherTimetableView t={t} pickDirectory={pickDirectory} />}
        {tab === 'class' && <ClassTimetableView t={t} pickDirectory={pickDirectory} />}
        {tab === 'room' && <RoomTimetableView t={t} pickDirectory={pickDirectory} />}
      </div>
    </div>
  </div>
}
