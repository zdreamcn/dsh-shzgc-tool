/**
 * 「我带的班级」勾选弹窗。
 *
 * 首次进入学生工作→班级课表时弹出，让老师从全校班级里勾出自己带的那些；
 * 之后页头「管理我的班级」可随时重选。
 *
 * 候选是教务返回的班级列表，支持按学院/年级筛选与关键字搜索——
 * 一所学校几百个班，不让筛等于让人硬翻。
 */
import { useMemo, useState } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { NS } from './locales.ts'
import type { ClassRow } from './class-timetable-source.ts'
import { matchClassName } from './class-search.ts'

export type MyClassesDialogProps = {
  t: TranslateNS<typeof NS>
  /** 可选的全部班级。 */
  classes: readonly ClassRow[]
  /** 已勾选的班级 id；首次进入为空。 */
  initialIds: readonly string[]
  /** 首次进入（无法取消，必须至少勾一个）。 */
  required?: boolean
  onCancel: () => void
  onConfirm: (ids: string[]) => void
}

export function MyClassesDialog({
  t, classes, initialIds, required = false, onCancel, onConfirm,
}: MyClassesDialogProps) {
  const [selected, setSelected] = useState<Set<string>>(() => new Set(initialIds))
  const [college, setCollege] = useState('')
  const [grade, setGrade] = useState('')
  const [query, setQuery] = useState('')

  const colleges = useMemo(() => {
    const set = new Set<string>()
    for (const row of classes) if (row.college !== '') set.add(row.college)
    return [...set].sort()
  }, [classes])
  const grades = useMemo(() => {
    const set = new Set<string>()
    for (const row of classes) {
      if (row.grade === '') continue
      if (college !== '' && row.college !== college) continue
      set.add(row.grade)
    }
    return [...set].sort()
  }, [classes, college])

  const visible = useMemo(() => {
    const keyword = query.trim()
    return classes.filter(row => {
      if (college !== '' && row.college !== college) return false
      if (grade !== '' && row.grade !== grade) return false
      if (keyword === '') return true
      return matchClassName(`${row.name} ${row.major}`, keyword)
    })
  }, [classes, college, grade, query])

  const visibleSelected = visible.filter(row => selected.has(row.bhId))
  const allVisibleSelected = visible.length > 0 && visibleSelected.length === visible.length

  const toggleAll = (): void => {
    setSelected(previous => {
      const next = new Set(previous)
      if (allVisibleSelected) for (const row of visible) next.delete(row.bhId)
      else for (const row of visible) next.add(row.bhId)
      return next
    })
  }
  const toggleOne = (id: string): void => {
    setSelected(previous => {
      const next = new Set(previous)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  /** 确认按钮：必须至少勾一个，否则列表会空得让人以为坏了。 */
  const canConfirm = selected.size > 0

  return <div className="dcu-exp-mask" role="dialog" aria-modal="true" aria-label={t('myClasses.title')} data-dcu-my-classes="">
    <div className="dcu-exp-panel">
      <div className="dcu-exp-head">
        <strong>{t('myClasses.title')}</strong>
        {/* 首次进入必须选完才能继续，不提供关闭；之后重选可以取消 */}
        {!required && <button type="button" className="dcu-exp-close" onClick={onCancel} aria-label={t('timetable.export.close')}>×</button>}
      </div>

      <p className="dcu-my-hint" data-dcu-my-classes-hint="">{t('myClasses.hint')}</p>

      <div className="dcu-exp-filters">
        <label>
          <span>{t('school.timetable.college')}</span>
          <select value={college} data-dcu-my-college="" onChange={event => { setCollege(event.target.value); setGrade('') }}>
            <option value="">{t('timetable.export.all')}</option>
            {colleges.map(value => <option key={value} value={value}>{value}</option>)}
          </select>
        </label>
        <label>
          <span>{t('school.timetable.grade')}</span>
          <select value={grade} data-dcu-my-grade="" onChange={event => setGrade(event.target.value)}>
            <option value="">{t('timetable.export.all')}</option>
            {grades.map(value => <option key={value} value={value}>{value}</option>)}
          </select>
        </label>
        <label className="dcu-exp-search">
          <span>{t('timetable.export.search')}</span>
          <input value={query} data-dcu-my-search="" onChange={event => setQuery(event.target.value)} placeholder={t('myClasses.searchHint')} />
        </label>
      </div>

      <label className="dcu-exp-all">
        <input type="checkbox" checked={allVisibleSelected} onChange={toggleAll} data-dcu-my-all="" />
        <span>{t('timetable.export.selectAll')}（{visibleSelected.length} / {visible.length}）</span>
      </label>

      <div className="dcu-exp-list" data-dcu-my-list="">
        {visible.length === 0 && <p className="dcu-exp-empty">{t('timetable.export.empty')}</p>}
        {visible.map(row => <label key={row.bhId} className="dcu-exp-item" data-dcu-my-item={row.bhId}>
          <input type="checkbox" checked={selected.has(row.bhId)} onChange={() => toggleOne(row.bhId)} />
          <span className="dcu-exp-name">{row.name}</span>
          <span className="dcu-exp-scope">{[row.grade, row.major, row.college].filter(text => text !== '').join(' · ')}</span>
        </label>)}
      </div>

      <div className="dcu-exp-foot">
        <span className="dcu-exp-count" data-dcu-my-count="">{t('myClasses.selected').replace('{count}', String(selected.size))}</span>
        <span className="dcu-exp-gap" />
        {!required && <button type="button" className="dcu-exp-cancel" onClick={onCancel}>{t('timetable.export.cancel')}</button>}
        <button
          type="button"
          className="dcu-exp-go"
          data-dcu-my-confirm=""
          disabled={!canConfirm}
          onClick={() => onConfirm([...selected])}
        >{required ? t('myClasses.start') : t('myClasses.save')}</button>
      </div>
    </div>
  </div>
}
