/**
 * 教师选择器：输入名字或工号模糊搜，点结果选中。
 *
 * 277 位老师放在原生下拉里找不到，所以换成搜索框：
 * 只显示匹配项，默认列出前若干条，输入后实时过滤。
 * 搜索框不直接改课表查询条件，选中老师才进 filter，配合「筛选」统一提交。
 */
import { useMemo, useRef, useState } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { NS } from './locales.ts'
import { matchTeacher } from './teacher-search.ts'
import type { TeacherOption } from './teacher-timetable-source.ts'

/** 空搜索时展示多少条，避免一次性渲染 277 项。 */
const DEFAULT_LIST_LIMIT = 30
/** 搜索时最多展示多少条，再多就提示继续输。 */
const SEARCH_LIST_LIMIT = 50

export function TeacherPicker({ t, teachers, self, value, onChange, scopeHint }: {
  t: TranslateNS<typeof NS>
  teachers: TeacherOption[]
  self: { jgh: string; name: string } | undefined
  value: string
  onChange: (jgh: string) => void
  /** 名单范围说明，如「只显示 2026-2027 第1学期有课的老师」。 */
  scopeHint: string
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const rootRef = useRef<HTMLDivElement>(null)

  const selected = teachers.find(teacher => teacher.jgh === value)
  const isSelf = self !== undefined && self.jgh === value
  const display = selected === undefined ? '' : isSelf ? `${selected.name}（我）` : selected.name

  // 本人固定在结果最前面，不用搜也能一眼点回自己。
  const visible = useMemo(() => {
    const rest = teachers.filter(teacher => teacher.jgh !== self?.jgh)
    const matched = rest.filter(teacher => matchTeacher(teacher, query))
    const head = self === undefined ? [] : rest.filter(teacher => teacher.jgh === self.jgh)
    return [...head, ...matched]
  }, [teachers, self, query])

  const searching = query.trim() !== ''
  const limit = searching ? SEARCH_LIST_LIMIT : DEFAULT_LIST_LIMIT
  const shown = visible.slice(0, limit)
  const overflow = visible.length - shown.length

  const close = (): void => { setOpen(false); setQuery('') }

  const pick = (teacher: TeacherOption): void => {
    onChange(teacher.jgh)
    close()
  }

  return <div
    ref={rootRef}
    className="dcu-tpk"
    data-dcu-teacher-combobox=""
    onBlur={event => {
      // 点进下拉项不算离开（焦点会进到按钮里）。
      if (!rootRef.current?.contains(event.relatedTarget as Node | null)) close()
    }}
  >
    <div className="dcu-tpk-field">
      <input
        type="text"
        role="combobox"
        aria-expanded={open}
        aria-label={t('school.timetable.teacherLabel')}
        className="dcu-tpk-input"
        value={open ? query : display}
        placeholder={t('school.timetable.teacherSearchPlaceholder')}
        data-dcu-teacher-search=""
        onFocus={() => {
          // 聚焦进入搜索态：清空输入框，展示完整列表。
          setQuery('')
          setOpen(true)
        }}
        onChange={event => {
          setQuery(event.target.value)
          setOpen(true)
        }}
        onKeyDown={event => {
          if (event.key === 'Escape') { close(); event.currentTarget.blur() }
          // 回车直接选中第一个结果，省一次点击。
          if (event.key === 'Enter' && open && shown.length > 0) pick(shown[0]!)
        }}
      />
      {value !== '' && !open && <button
        type="button"
        className="dcu-tpk-clear"
        aria-label={t('school.timetable.teacherClear')}
        title={t('school.timetable.teacherClear')}
        data-dcu-teacher-clear=""
        onMouseDown={event => { event.preventDefault() }}
        onClick={() => { onChange(''); setOpen(true); setQuery('') }}
      >×</button>}
    </div>

    {open && <div className="dcu-tpk-list" role="listbox" data-dcu-teacher-list="">
      {/* 名单范围提示：让用户知道这里只列「该学期有课」的老师，不是全校教师。 */}
      {scopeHint !== '' && <div className="dcu-tpk-scope" data-dcu-teacher-scope="">{scopeHint}</div>}
      {shown.length === 0 && <div className="dcu-tpk-empty" data-dcu-teacher-noresult="">
        {teachers.length === 0 ? t('school.timetable.teacherNone') : t('school.timetable.teacherNoResult')}
      </div>}
      {shown.map(teacher => {
        const active = teacher.jgh === value
        const mine = self !== undefined && teacher.jgh === self.jgh
        return <button
          key={teacher.jgh}
          type="button"
          role="option"
          aria-selected={active}
          className="dcu-tpk-item"
          data-active={active}
          data-self={mine}
          data-dcu-teacher-option=""
          onClick={() => { pick(teacher) }}
        >
          <span className="dcu-tpk-name">{teacher.name}{mine ? `（${t('school.timetable.teacherSelfShort')}）` : ''}</span>
          <span className="dcu-tpk-meta">{teacher.jgh} · {teacher.college}</span>
        </button>
      })}
      {overflow > 0 && <div className="dcu-tpk-more" data-dcu-teacher-more="">
        {t('school.timetable.teacherMore').replace('{count}', String(overflow))}
      </div>}
    </div>}
  </div>
}
