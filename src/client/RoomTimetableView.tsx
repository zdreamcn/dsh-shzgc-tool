import { useMemo, useState } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { NS } from './locales.ts'
import { TimetableGrid } from './TimetableGrid.tsx'
import { countCourses, outOfRangeCells, TIMETABLE_SLOTS } from './timetable-data.ts'
import { matchRoomName, useRoomTimetable, type RoomFilter, type RoomOption } from './room-timetable-source.ts'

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
export function RoomTimetableView({ t }: { t: TranslateNS<typeof NS> }) {
  const {
    status, filterOptions, rooms, selected, termLabel, weekLabel, timetable, courseCount,
    error, needsCredentials, filter, dirty, weekError, setFilter, applyFilter, selectRoom, back, reload,
  } = useRoomTimetable()
  const [search, setSearch] = useState('')

  const visible = useMemo(
    () => (search.trim() === '' ? rooms : rooms.filter(row => matchRoomName(row, search))),
    [rooms, search],
  )

  if (needsCredentials) {
    return <div className="dcu-ttv-notice" role="alert" data-dcu-room-need-login="">
      <strong>{t('school.timetable.needLoginTitle')}</strong>
      <span>{t('school.timetable.needLoginHint')}</span>
    </div>
  }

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
      </div>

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
    </div>
  }

  // 默认：筛选 + 场地列表
  // 顺序与班级课表一致：校区 → 楼栋 → 学年 → 学期
  const picks: { key: keyof RoomFilter; label: string; options: RoomOption[] }[] = [
    { key: 'campuses', label: t('school.timetable.campus'), options: filterOptions?.campuses ?? [] },
    { key: 'buildings', label: t('school.timetable.building'), options: filterOptions?.buildings ?? [] },
    { key: 'xnm', label: t('timetable.yearLabel'), options: filterOptions?.years ?? [] },
    { key: 'xqm', label: t('timetable.termLabel'), options: filterOptions?.terms ?? [] },
  ]

  return <div className="dcu-ttv-panel" data-dcu-room-panel="list">
    <div className="dcu-cls-filters">
      {picks.map(pick => {
        const valid = pick.options.some(option => option.value === filter[pick.key])
        const value = valid ? filter[pick.key] : ''
        return <label key={pick.key} className="dcu-ttv-picker">
          <span>{pick.label}</span>
          <select
            value={value}
            data-dcu-room-filter={pick.key}
            onChange={event => { setFilter({ [pick.key]: event.target.value } as Partial<RoomFilter>) }}
          >
            <option value="">{t('school.timetable.all')}</option>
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
      {/* 条件改动提示紧跟按钮，避免用户看不到而以为筛选没反应 */}
      {dirty && <span className="dcu-ttv-dirty" role="status" data-dcu-room-dirty="">
        <span className="dcu-ttv-dirty-dot" aria-hidden="true" />
        {t('school.timetable.dirty')}
      </span>}
    </div>

    {status === 'loading' && <p className="dcu-ttv-loading" role="status" data-dcu-room-loading="">{t('school.timetable.roomLoading')}</p>}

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
  </div>
}
