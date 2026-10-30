import { useEffect, useMemo, useState } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { NS } from './locales.ts'
import { TimetableGrid } from './TimetableGrid.tsx'
import { countCourses, outOfRangeCells, TIMETABLE_SLOTS } from './timetable-data.ts'
import { matchRoomName, useRoomTimetable, fetchRoomSheet, type RoomFilter, type RoomOption } from './room-timetable-source.ts'
import { BatchExportDialog, EXPORT_STYLE, type ExportCandidate } from './BatchExportDialog.tsx'
import { ExportResultDialog } from './ExportResultDialog.tsx'
import { LoadingBar, LOADING_STYLE } from './LoadingBar.tsx'
import { openJwDialog } from './jw-guard.ts'
import { useTimetableExport } from './use-timetable-export.ts'
import type { PrintSheet } from './timetable-print.ts'

/**
 * 场地课表（N214515）。
 *
 * 两级视图：
 *   列表：按校区 → 楼栋 → 学年 → 学期筛选，列出场地，点一个进入课表
 *   课表：显示该场地课表，可返回列表
 *
 * 与班级课表一致的行为：下拉改动不立即查询，点「筛选」才生效；
 * 场地名支持本地模糊搜索（名称/楼栋/类别都可命中）。
 */
export function RoomTimetableView({ t, pickDirectory }: { t: TranslateNS<typeof NS>; pickDirectory?: () => Promise<string | null> }) {
  const {
    status, filterOptions, rooms, selected, termLabel, weekLabel, timetable, courseCount,
    error, needsCredentials, filter, dirty, weekError, setFilter, applyFilter, selectRoom, back, reload,
  } = useRoomTimetable()
  const [search, setSearch] = useState('')
  const exporter = useTimetableExport({ pickDirectory }, t)
  const [batchOpen, setBatchOpen] = useState(false)

  const visible = useMemo(
    () => (search.trim() === '' ? rooms : rooms.filter(row => matchRoomName(row, search))),
    [rooms, search],
  )

  /*
   * 批量导出的候选：按校区分组、楼栋作二级筛选。
   * 需求里场地只到「校区 → 楼宇」，不分学院。
   */
  const roomCandidates: ExportCandidate[] = rooms.map(row => ({
    id: row.cdId,
    label: row.name,
    scope: [row.building, row.category].filter(text => text !== '').join(' · '),
    group: row.campus,
    subgroup: row.building,
  }))

  /** 批量导出时按场地逐个取课表。 */
  const loadRoomSheet = async (candidate: ExportCandidate): Promise<PrintSheet | undefined> => {
    const row = rooms.find(item => item.cdId === candidate.id)
    if (row === undefined) return undefined
    const sheet = await fetchRoomSheet(row, {
      xnm: filter.xnm,
      xqm: filter.xqm,
      campuses: filter.campuses,
      zcd: filter.zcd,
    })
    if (sheet === undefined) return undefined
    return {
      kind: t('school.timetable.room'),
      subject: row.name,
      scope: row.building,
      term: `${sheet.termLabel === '' ? termLabel : sheet.termLabel}${sheet.weekLabel === '' ? '' : ` ${sheet.weekLabel}`}`,
      timetable: sheet.timetable,
    }
  }

  /*
   * 未登录教务时**直接弹登录框**（需求），不再只写一行文字。
   * 已经保存过账号密码的情况由 Host 端自动登录，走不到这里。
   */
  useEffect(() => {
    if (!needsCredentials) return
    openJwDialog(t('school.timetable.needLoginHint'))
  }, [needsCredentials, t])

  if (status === 'error') {
    return <div className="dcu-ttv-notice" role="alert" data-dcu-room-error="">
      <strong>{t('school.timetable.roomError')}</strong>
      <span>{error ?? t('timetable.errorFallback')}</span>
      <button type="button" className="dcu-ttv-reload" onClick={reload}>{t('timetable.reload')}</button>
    </div>
  }

  // 选中场地 → 课表视图
  if (selected !== undefined) {
    const overflow = outOfRangeCells(timetable)
    return <div className="dcu-ttv-panel" data-dcu-room-panel="timetable">
      <style>{EXPORT_STYLE}</style>
      <div className="dcu-ws-timetable-head">
        <span className="dcu-ws-timetable-title">{selected.name}</span>
        <span className="dcu-ws-timetable-sub" data-dcu-timetable-subtitle="" data-status={status}>
          {status === 'loading'
            ? t('timetable.loading')
            : t('timetable.subtitle')
              .replace('{term}', `${termLabel === '' ? '—' : termLabel}${weekLabel === '' ? '' : ` ${weekLabel}`}`)
              .replace('{count}', String(courseCount))}
        </span>
        <span className="dcu-ttv-spacer" />
        <button type="button" className="dcu-ttv-reload" onClick={back} data-dcu-room-back="">{t('school.timetable.back')}</button>
        <button type="button" className="dcu-ttv-reload" onClick={reload} title={t('timetable.reload')}>{t('timetable.reload')}</button>
        <button
          type="button"
          className="dcu-exp-btn"
          data-dcu-export-one=""
          disabled={exporter.busy || status !== 'ready'}
          onClick={() => {
            void exporter.exportOne({
              kind: t('school.timetable.room'),
              subject: selected.name,
              scope: selected.building,
              term: `${termLabel}${weekLabel === '' ? '' : ` ${weekLabel}`}`,
              timetable,
            })
          }}
        >{t('timetable.export.pdf')}</button>
      </div>

      {exporter.message !== '' && <p className="dcu-ttv-foot" role="status" data-dcu-export-msg="" data-ok={exporter.ok}>
        {exporter.message}
      </p>}

      {status === 'ready' && courseCount === 0 && <div className="dcu-ttv-notice" data-dcu-room-empty="">
        <strong>{t('timetable.emptyTitle')}</strong>
        <span>{t('school.timetable.roomEmpty').replace('{term}', termLabel === '' ? '—' : termLabel)}</span>
      </div>}

      <TimetableGrid timetable={timetable} t={t} />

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
      </p>}

      {/* 结果弹窗必须与导出按钮同分支，否则导出后不会渲染（见班级课表同处注释） */}
      {exporter.report !== undefined && <ExportResultDialog
        t={t}
        files={exporter.report.files}
        failures={exporter.report.failures}
        batch={exporter.report.batch}
        onClose={exporter.dismissReport}
      />}
    </div>
  }

  // 默认：筛选 + 场地列表
  // 顺序与班级课表一致：校区 → 楼栋 → 学年 → 学期
  const picks: {
    key: keyof RoomFilter
    label: string
    options: RoomOption[]
    /**
     * 是否给「全部」选项。
     *
     * 学年/学期**不给**：这两个字段是必需的，选「全部」（= 不传）
     * 教务会返回 0 条，等于把用户带进一个空列表。
     * 校区/楼栋是可选过滤，留空才有意义。
     */
    allowAll: boolean
  }[] = [
    { key: 'campuses', label: t('school.timetable.campus'), options: filterOptions?.campuses ?? [], allowAll: true },
    { key: 'buildings', label: t('school.timetable.building'), options: filterOptions?.buildings ?? [], allowAll: true },
    { key: 'xnm', label: t('timetable.yearLabel'), options: filterOptions?.years ?? [], allowAll: false },
    { key: 'xqm', label: t('timetable.termLabel'), options: filterOptions?.terms ?? [], allowAll: false },
  ]

  return <div className="dcu-ttv-panel" data-dcu-room-panel="list">
    <style>{EXPORT_STYLE}{LOADING_STYLE}</style>
    <div className="dcu-cls-filters">
      {picks.map(pick => {
        /*
         * 值不在选项里时浏览器会回落到第一个 option。
         * 学年/学期没有「全部」，回落时取第一个真实选项（当前学年/学期），
         * 而不是空串 —— 空串会让查询直接 0 条。
         */
        const valid = pick.options.some(option => option.value === filter[pick.key])
        const fallback = pick.allowAll ? '' : (pick.options[0]?.value ?? '')
        const value = valid ? filter[pick.key] : fallback
        return <label key={pick.key} className="dcu-ttv-picker">
          <span>{pick.label}</span>
          <select
            value={value}
            data-dcu-room-filter={pick.key}
            onChange={event => { setFilter({ [pick.key]: event.target.value } as Partial<RoomFilter>) }}
          >
            {/* 学年/学期不给「全部」：它们必需，留空教务直接返回 0 条 */}
            {pick.allowAll ? <option value="">{t('school.timetable.all')}</option> : null}
            {pick.options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </label>
      })}
      {/*
        周次是自由文本：教务只认 "3"（单周）和 "1-3"（区间），
        逗号/负号/字母会让服务端抛异常，所以这里带了格式提示与就地校验。
      */}
      <label className="dcu-ttv-picker">
        <span>{t('school.timetable.week')}</span>
        <input
          type="text"
          className="dcu-ttv-week"
          value={filter.zcd}
          placeholder={t('school.timetable.weekPlaceholder')}
          aria-label={t('school.timetable.week')}
          data-dcu-room-week=""
          data-invalid={weekError !== undefined}
          title={t('school.timetable.weekPlaceholder')}
          onChange={event => { setFilter({ zcd: event.target.value }) }}
          onKeyDown={event => { if (event.key === 'Enter') applyFilter() }}
        />
      </label>
      {weekError !== undefined && <span className="dcu-ttv-week-error" role="alert" data-dcu-room-week-error="">
        {t(`school.timetable.weekError.${weekError}`)}
      </span>}
      <button
        type="button"
        className="dcu-ttv-apply"
        onClick={applyFilter}
        data-dcu-room-apply=""
        data-dirty={dirty}
        title={dirty ? t('school.timetable.dirty') : undefined}
      >
        {t('school.timetable.apply')}
      </button>
      <button type="button" className="dcu-ttv-reload" onClick={reload} title={t('timetable.reload')}>{t('timetable.reload')}</button>
      {/* 批量导出：可先筛校区/楼宇，再勾具体场地 */}
      <button
        type="button"
        className="dcu-exp-btn"
        data-dcu-export-batch=""
        disabled={exporter.busy || rooms.length === 0}
        onClick={() => setBatchOpen(true)}
      >{t('timetable.export.batch')}</button>
      {dirty && <span className="dcu-ttv-dirty" role="status" data-dcu-room-dirty="">
        <span className="dcu-ttv-dirty-dot" aria-hidden="true" />
        {t('school.timetable.dirty')}
      </span>}
    </div>

    {status === 'loading' && <LoadingBar testId="room-timetable" label={t('school.timetable.roomLoading')} />}

    {status === 'ready' && rooms.length === 0 && <div className="dcu-ttv-notice" data-dcu-room-nodata="">
      <strong>{t('school.timetable.roomNone')}</strong>
      <span>{t('school.timetable.roomNoneHint')}</span>
    </div>}

    {status === 'ready' && rooms.length > 0 && <>
      <div className="dcu-cls-toolbar">
        <p className="dcu-ttv-foot" data-dcu-room-count="">
          {search === ''
            ? t('school.timetable.roomCount').replace('{count}', String(rooms.length))
            : t('school.timetable.classMatched').replace('{shown}', String(visible.length)).replace('{count}', String(rooms.length))}
        </p>
        <span className="dcu-cls-search" data-dcu-room-search="">
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false">
            <circle cx="7" cy="7" r="4.4" fill="none" stroke="currentColor" strokeWidth="1.6" />
            <path d="M10.4 10.4 14 14" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
          <input
            type="search"
            value={search}
            placeholder={t('school.timetable.searchRoomPlaceholder')}
            aria-label={t('school.timetable.searchRoomPlaceholder')}
            data-dcu-room-search-input=""
            onChange={event => { setSearch(event.target.value) }}
          />
          {search !== '' && <button
            type="button"
            className="dcu-cls-search-clear"
            aria-label={t('school.timetable.searchClear')}
            onClick={() => { setSearch('') }}
          >×</button>}
        </span>
      </div>

      {visible.length === 0 && <div className="dcu-ttv-notice" data-dcu-room-search-empty="">
        <strong>{t('school.timetable.searchNone')}</strong>
        <span>{t('school.timetable.searchNoneHint').replace('{query}', search)}</span>
      </div>}

      {visible.length > 0 && <div className="dcu-cls-list" data-dcu-room-list="">
        {visible.map(row => <button
          key={row.cdId}
          type="button"
          className="dcu-cls-item"
          onClick={() => { selectRoom(row) }}
          data-dcu-room-row={row.cdId}
        >
          <span className="dcu-cls-name">{row.name}</span>
          <span className="dcu-cls-meta">{row.building !== '' ? row.building : '—'} · {row.category}</span>
          <span className="dcu-cls-meta">
            {row.seats !== '' ? t('school.timetable.seats').replace('{count}', row.seats) : ''}
            {row.campus !== '' ? ` · ${row.campus}` : ''}
          </span>
        </button>)}
      </div>}
    </>}

    {batchOpen && <BatchExportDialog
      t={t}
      kind={t('school.timetable.room')}
      term={`${termLabel}${weekLabel === '' ? '' : ` ${weekLabel}`}`}
      groupLabel={t('timetable.export.groupCampus')}
      subgroupLabel={t('timetable.export.groupBuilding')}
      picker={{ pickDirectory }}
      candidates={roomCandidates}
      onClose={() => setBatchOpen(false)}
      loadSheet={loadRoomSheet}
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
