import { useMemo, useState } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { NS } from './locales.ts'
import { TimetableGrid } from './TimetableGrid.tsx'
import { countCourses, outOfRangeCells, TIMETABLE_SLOTS } from './timetable-data.ts'
import { matchClassName } from './class-search.ts'
import { useClassTimetable, type ClassFilter, type ClassOption } from './class-timetable-source.ts'

/**
 * 班级课表（N214505）。
 *
 * 两级视图：
 *   列表：按学年/学期/年级/学院/专业/校区筛选，列出班级，点一个进入课表
 *   课表：显示该班课表，可返回列表
 *
 * 筛选选项与班级清单都来自教务接口；选中班级后的课表参数由列表行原样透传
 * （少传或错配 njdm_id/zyh_id 会静默返回 0 条，这个坑在 Host 侧已处理）。
 */
export function ClassTimetableView({ t }: { t: TranslateNS<typeof NS> }) {
  const {
    status, filterOptions, classes, selected, termLabel, timetable, courseCount,
    error, needsCredentials, filter, cascade, dirty, setFilter, applyFilter, selectClass, back, reload,
  } = useClassTimetable()
  /*
   * 搜索是纯本地过滤：班级已经在内存里（一次最多几百条），
   * 边输边筛即时生效，不用再打接口，也不会因为请求竞态闪烁。
   * 它「不影响」筛选结果集，只是把当前结果集里不匹配的藏起来。
   */
  const [query, setQuery] = useState('')
  const visible = useMemo(
    () => (query.trim() === '' ? classes : classes.filter(row => matchClassName(row.name, query))),
    [classes, query],
  )

  if (needsCredentials) {
    return <div className="dcu-ttv-notice" role="alert" data-dcu-class-need-login="">
      <strong>{t('school.timetable.needLoginTitle')}</strong>
      <span>{t('school.timetable.needLoginHint')}</span>
    </div>
  }

  if (status === 'error') {
    return <div className="dcu-ttv-notice" role="alert" data-dcu-class-error="">
      <strong>{t('school.timetable.classError')}</strong>
      <span>{error ?? t('timetable.errorFallback')}</span>
      <button type="button" className="dcu-ttv-reload" onClick={reload}>{t('timetable.reload')}</button>
    </div>
  }

  // 选中班级 → 课表视图
  if (selected !== undefined) {
    return <div className="dcu-ttv-panel" data-dcu-class-panel="timetable">
      <div className="dcu-ws-timetable-head">
        <span className="dcu-ws-timetable-title">{selected.name}</span>
        <span className="dcu-ws-timetable-sub" data-dcu-timetable-subtitle="" data-status={status}>
          {status === 'loading'
            ? t('timetable.loading')
            : t('timetable.subtitle').replace('{term}', termLabel === '' ? '—' : termLabel).replace('{count}', String(courseCount))}
        </span>
        <span className="dcu-ttv-spacer" />
        <button type="button" className="dcu-ttv-reload" onClick={back} data-dcu-class-back="">{t('school.timetable.back')}</button>
        <button type="button" className="dcu-ttv-reload" onClick={reload} title={t('timetable.reload')}>{t('timetable.reload')}</button>
      </div>

      {status === 'ready' && courseCount === 0 && <div className="dcu-ttv-notice" data-dcu-class-empty="">
        <strong>{t('timetable.emptyTitle')}</strong>
        <span>{t('school.timetable.classEmpty').replace('{term}', termLabel === '' ? '—' : termLabel)}</span>
      </div>}

      <TimetableGrid timetable={timetable} t={t} />

      {/* 超出 10 节 × 7 天的课不会显示，必须明确告知 */}
      {status === 'ready' && (outOfRangeCells(timetable).slots.length > 0 || outOfRangeCells(timetable).days.length > 0) && (() => {
        const overflow = outOfRangeCells(timetable)
        return <div className="dcu-ttv-notice" data-dcu-timetable-overflow="">
          <strong>{t('timetable.overflowTitle')}</strong>
          <span>
            {t('timetable.overflowHint')
              .replace('{slots}', overflow.slots.length > 0 ? t('timetable.overflowSlots').replace('{list}', overflow.slots.join('、')) : '')
              .replace('{days}', overflow.days.length > 0 ? t('timetable.overflowDays').replace('{list}', overflow.days.join('、')) : '')
              .replace('{max}', String(TIMETABLE_SLOTS.length))}
          </span>
        </div>
      })()}

      {status === 'ready' && courseCount > 0 && <p className="dcu-ttv-foot">
        {t('timetable.footer').replace('{count}', String(countCourses(timetable)))}
      </p>}
    </div>
  }

  // 默认：筛选 + 班级列表
  // 顺序按产品要求：校区 → 学院 → 专业 → 年级 → 学年 → 学期。
  // 前四项级联：选项由接口按上级过滤返回，不在前端自己筛旧列表。
  const picks: { key: keyof ClassFilter; label: string; options: ClassOption[] }[] = [
    { key: 'campuses', label: t('school.timetable.campus'), options: cascade.campuses },
    { key: 'colleges', label: t('school.timetable.college'), options: cascade.colleges },
    { key: 'majors', label: t('school.timetable.major'), options: cascade.majors },
    { key: 'grades', label: t('school.timetable.grade'), options: cascade.grades },
    { key: 'xnm', label: t('timetable.yearLabel'), options: filterOptions?.years ?? [] },
    { key: 'xqm', label: t('timetable.termLabel'), options: filterOptions?.terms ?? [] },
  ]

  return <div className="dcu-ttv-panel" data-dcu-class-panel="list">
    <div className="dcu-cls-filters">
      {picks.map(pick => {
        // 年级依赖上级筛选结果，没有可选项时禁用，避免出现无意义组合
        const disabled = pick.key === 'grades' && cascade.grades.length === 0
        /*
         * 值不在选项里时，浏览器会把 select 回落到第一个 option（「全部」），
         * 看起来就像「默认没选中」。这里先确认值确实存在，否则显式用空串，
         * 让「下拉框显示的」和「实际查询用的」保持一致。
         */
        const valid = pick.options.some(option => option.value === filter[pick.key])
        const value = valid ? filter[pick.key] : ''
        return <label key={pick.key} className="dcu-ttv-picker">
          <span>{pick.label}</span>
          <select
            value={value}
            disabled={disabled}
            data-dcu-class-filter={pick.key}
            onChange={event => { setFilter({ [pick.key]: event.target.value } as Partial<ClassFilter>) }}
          >
            <option value="">{t('school.timetable.all')}</option>
            {pick.options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </label>
      })}
      <button
        type="button"
        className="dcu-ttv-apply"
        onClick={applyFilter}
        data-dcu-class-apply=""
        data-dirty={dirty}
        title={dirty ? t('school.timetable.dirty') : undefined}
      >{t('school.timetable.apply')}</button>
      <button type="button" className="dcu-ttv-reload" onClick={reload} title={t('timetable.reload')}>{t('timetable.reload')}</button>
      {/* 条件改动提示直接跟在按钮后面，与操作入口同一视线，不用去下面找小字 */}
      {dirty && <span className="dcu-ttv-dirty" role="status" data-dcu-class-dirty="">
        <span className="dcu-ttv-dirty-dot" aria-hidden="true" />
        {t('school.timetable.dirty')}
      </span>}
    </div>

    {status === 'loading' && <p className="dcu-ttv-loading" role="status" data-dcu-class-loading="">{t('school.timetable.classLoading')}</p>}

    {status === 'ready' && classes.length === 0 && <div className="dcu-ttv-notice" data-dcu-class-nodata="">
      <strong>{t('school.timetable.classNone')}</strong>
      <span>{t('school.timetable.classNoneHint')}</span>
    </div>}

    {status === 'ready' && classes.length > 0 && <>
      <div className="dcu-cls-toolbar">
        {/* 计数在左、搜索框在右，与列表同一行，视线不用来回跳。 */}
        <p className="dcu-ttv-foot" data-dcu-class-count="">
          {query === ''
            ? t('school.timetable.classCount').replace('{count}', String(classes.length))
            : t('school.timetable.classMatched')
              .replace('{shown}', String(visible.length))
              .replace('{count}', String(classes.length))}
        </p>
        <span className="dcu-cls-search" data-dcu-class-search="">
          <SearchGlyph />
          <input
            type="search"
            value={query}
            placeholder={t('school.timetable.searchPlaceholder')}
            aria-label={t('school.timetable.searchPlaceholder')}
            data-dcu-class-search-input=""
            onChange={event => { setQuery(event.target.value) }}
          />
          {query !== '' && <button
            type="button"
            className="dcu-cls-search-clear"
            aria-label={t('school.timetable.searchClear')}
            title={t('school.timetable.searchClear')}
            onClick={() => { setQuery('') }}
          >×</button>}
        </span>
      </div>

      {visible.length === 0 && <div className="dcu-ttv-notice" data-dcu-class-search-empty="">
        <strong>{t('school.timetable.searchNone')}</strong>
        <span>{t('school.timetable.searchNoneHint').replace('{query}', query)}</span>
      </div>}

      {visible.length > 0 && <div className="dcu-cls-list" data-dcu-class-list="">
        {visible.map(row => <button
          key={row.bhId}
          type="button"
          className="dcu-cls-item"
          onClick={() => { selectClass(row) }}
          data-dcu-class-row={row.bhId}
        >
          <span className="dcu-cls-name">{row.name}</span>
          <span className="dcu-cls-meta">{row.grade} · {row.major}</span>
          <span className="dcu-cls-meta">{row.college}{row.students !== '' ? ` · ${t('school.timetable.students').replace('{count}', row.students)}` : ''}</span>
        </button>)}
      </div>}
    </>}
  </div>
}

/** 搜索图标：内联 SVG，不引入额外依赖。 */
function SearchGlyph() {
  return <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false">
    <circle cx="7" cy="7" r="4.4" fill="none" stroke="currentColor" strokeWidth="1.6" />
    <path d="M10.4 10.4 14 14" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
  </svg>
}
