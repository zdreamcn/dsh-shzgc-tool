/**
 * 学生成绩页面（改版）。
 *
 * 数据来自正方教务 N309003「查询学生成绩」，只读。
 *
 * 需求要点：
 *   1. 17 个筛选条件（起始/终止学年学期、校区、学院、年级、专业、班级、
 *      学籍状态、是否在校、学生类别、学号、姓名、是否已毕业、毕业年份、
 *      课程名称、任课老师、是否挂科）。
 *   2. 14 个显示列，姓名前用性别符号。
 *   3. 「是否已毕业」勾选后才出现「毕业年份」。
 *   4. 「是否挂科」默认开启。
 *   5. 统计保留（按学生：不及格门数/总分；按班级：及格率/不及格人数）。
 *
 * 关于「重修成绩」：**直接取 `cxcj`，与上游一致。**
 * 曾经误判这个字段不可用，后来用上游原始 JSON + 渲染后的 HTML 核对确认：
 * 孙卫泽《大学英语Ⅰ》那条 `cj=29 / bkcj=60 / cxcj=90.4`，
 * 上游页面「重修成绩」列渲染的正是 90.4。
 * 同时保留「考试性质」列，用来标出「毕业清考」这类重修列表达不了的信息。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { NS } from './locales.ts'
import { TIMETABLE_SHARED_STYLE } from './timetable-shared-style.ts'
import { EXPORT_STYLE } from './BatchExportDialog.tsx'
import {
  fetchGradeCascade, fetchGradeMeta, fetchGradesAll, fetchGradesPage,
  EMPTY_GRADE_FILTER,
  type GradeFilter, type GradeMeta, type GradeOption, type GradeRow,
} from './grades-source.ts'
import {
  collectTerms, collectYears, formatRate, inScope, summarizeByClass, summarizeByStudent,
  type GradeScope,
} from './grades-stats.ts'

/** 每页条数可选值。上游 showCount 实测 2000 可用。 */
const PAGE_SIZE_OPTIONS = [200, 500, 1000, 2000] as const

type LoadState = 'idle' | 'loading' | 'ready' | 'error'

/** 空字典兜底，避免首次渲染时到处判空。 */
const EMPTY_META: GradeMeta = {
  terms: [], campuses: [], colleges: [], grades: [],
  statusKinds: [], atSchool: [], studentKinds: [], graduationYears: [],
}

/** 性别符号。未知不给符号，避免误导。 */
function GenderMark({ gender }: { gender: string }) {
  if (gender === '男') return <span className="dcu-grade-mark" data-gender="male" title="男">🚹</span>
  if (gender === '女') return <span className="dcu-grade-mark" data-gender="female" title="女">🚺</span>
  return <span className="dcu-grade-mark" data-gender="unknown" title="性别未知">·</span>
}

/** 成绩着色：不及格红、60~69 橙、其余绿；非数字灰色。 */
function ScoreCell({ score }: { score: string }) {
  const value = Number(score)
  const tone = score.trim() === '' || !Number.isFinite(value)
    ? 'plain'
    : value < 60 ? 'fail' : value < 70 ? 'warn' : 'ok'
  return <span className="dcu-grade-score" data-tone={tone}>{score === '' ? '—' : score}</span>
}

/** 考试性质徽章：重修/毕业清考要显眼，正常考试弱化。 */
function ExamTypeBadge({ value }: { value: string }) {
  if (value === '') return <span className="dcu-grade-muted">—</span>
  const tone = value === '重修' ? 'retake' : value === '毕业清考' ? 'makeup' : 'normal'
  return <span className="dcu-grade-exam" data-tone={tone}>{value}</span>
}

/** 作废徽章。 */
function VoidBadge({ voided }: { voided: string }) {
  if (voided === '') return <span className="dcu-grade-muted">—</span>
  const isVoid = voided !== '否'
  return <span className="dcu-grade-void" data-void={isVoid ? 'yes' : 'no'}>{voided}</span>
}

type PickerProps = {
  label: string
  value: string
  options: readonly GradeOption[]
  onChange: (value: string) => void
  /** 是否给「全部」选项。 */
  allowAll?: boolean
  disabled?: boolean
  testId?: string
}

/** 统一的下拉筛选控件。 */
function Picker({ label, value, options, onChange, allowAll = true, disabled = false, testId }: PickerProps) {
  /*
   * 值不在选项里时浏览器会回落到第一个 option。
   * 「全部」是空串，正好对应「不限」；所以这里用空串兜底是安全的。
   */
  const valid = value === '' ? allowAll : options.some(option => option.value === value)
  const safe = valid ? value : ''
  return <label className="dcu-grade-field">
    <span>{label}</span>
    <select
      value={safe}
      disabled={disabled}
      data-dcu-grade-filter={testId ?? label}
      onChange={event => onChange(event.target.value)}
    >
      {allowAll ? <option value="">全部</option> : null}
      {options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
    </select>
  </label>
}

export function GradesView({ t }: { t: TranslateNS<typeof NS> }) {
  const [filter, setFilter] = useState<GradeFilter>({ ...EMPTY_GRADE_FILTER })
  /** 已应用的筛选：点「查询」才从 filter 复制过来。 */
  const [applied, setApplied] = useState<GradeFilter>({ ...EMPTY_GRADE_FILTER })
  const [state, setState] = useState<LoadState>('idle')
  const [rows, setRows] = useState<GradeRow[]>([])
  const [total, setTotal] = useState(0)
  const [totalPage, setTotalPage] = useState(0)
  const [pageNum, setPageNum] = useState(1)
  const [pageSize, setPageSize] = useState<number>(PAGE_SIZE_OPTIONS[0])
  const [error, setError] = useState('')
  const [searched, setSearched] = useState(false)

  // 字典与级联
  const [meta, setMeta] = useState<GradeMeta>(EMPTY_META)
  const [metaError, setMetaError] = useState('')
  const [cascade, setCascade] = useState<{ majors: GradeOption[]; classes: GradeOption[] }>({ majors: [], classes: [] })

  // 统计
  const [scope, setScope] = useState<GradeScope>('all')
  const [scopeYear, setScopeYear] = useState('')
  const [scopeTerm, setScopeTerm] = useState('')
  const [statRows, setStatRows] = useState<GradeRow[]>([])
  const [statState, setStatState] = useState<LoadState>('idle')
  const [statTruncated, setStatTruncated] = useState(false)
  const [statTab, setStatTab] = useState<'student' | 'class'>('student')

  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  /** 首次加载字典。失败也不阻断——界面仍可用文本筛选。 */
  useEffect(() => {
    void (async () => {
      try {
        const next = await fetchGradeMeta()
        if (!alive.current) return
        setMeta(next)
      } catch (cause) {
        if (!alive.current) return
        setMetaError(cause instanceof Error ? cause.message : '筛选项加载失败')
      }
    })()
  }, [])

  /** 学院/年级变了就刷新专业与班级级联。 */
  useEffect(() => {
    void (async () => {
      /*
       * 整个包在 try 里：级联失败（网络、未登录、测试环境的相对 URL）
       * 都不该冒泡成未捕获异常，下拉留空即可 —— 它是可选辅助。
       */
      try {
        const next = await fetchGradeCascade({ college: filter.college, grade: filter.grade })
        if (!alive.current) return
        setCascade(next)
      } catch {
        if (!alive.current) return
        setCascade({ majors: [], classes: [] })
      }
    })()
  }, [filter.college, filter.grade])

  const load = useCallback(async (nextFilter: GradeFilter, nextPage: number, nextSize: number) => {
    setState('loading')
    setError('')
    try {
      const result = await fetchGradesPage({ filter: nextFilter, pageNum: nextPage, pageSize: nextSize })
      if (!alive.current) return
      setRows(result.rows)
      setTotal(result.total)
      setTotalPage(result.totalPage)
      setPageNum(result.pageNum)
      setPageSize(result.pageSize)
      setState('ready')
      setSearched(true)
    } catch (cause) {
      if (!alive.current) return
      setState('error')
      setError(cause instanceof Error ? cause.message : t('grades.loadFailed'))
    }
  }, [t])

  const submit = useCallback(() => {
    setApplied({ ...filter })
    void load(filter, 1, pageSize)
  }, [filter, load, pageSize])

  const reset = useCallback(() => {
    const next = { ...EMPTY_GRADE_FILTER }
    setFilter(next)
    setApplied(next)
    setRows([])
    setTotal(0)
    setTotalPage(0)
    setPageNum(1)
    setState('idle')
    setSearched(false)
    setError('')
    setStatRows([])
    setStatState('idle')
  }, [])

  /** 拉全量做统计。 */
  const loadStats = useCallback(async () => {
    setStatState('loading')
    try {
      const result = await fetchGradesAll({ filter: applied })
      if (!alive.current) return
      setStatRows(result.rows)
      setStatTruncated(result.truncated)
      setStatState('ready')
    } catch {
      if (!alive.current) return
      setStatState('error')
    }
  }, [applied])

  const scopeSource = statRows.length > 0 ? statRows : rows
  const years = collectYears(scopeSource)
  const terms = collectTerms(scopeSource)
  const scopedRows = statRows.filter(row => inScope(row, scope, scopeYear, scopeTerm))
  const studentStats = summarizeByStudent(scopedRows)
  const classStats = summarizeByClass(scopedRows)

  /** 有没有填任何条件：用于「只取第一页」的提示。 */
  const hasCondition = (Object.entries(applied) as [keyof GradeFilter, GradeFilter[keyof GradeFilter]][])
    .some(([key, value]) => {
      // 是否挂科默认开，不算「条件」
      if (key === 'failingOnly') return false
      if (key === 'graduated') return value === true
      return typeof value === 'string' && value !== ''
    })

  const set = <K extends keyof GradeFilter>(key: K, value: GradeFilter[K]): void => {
    setFilter(prev => ({ ...prev, [key]: value }))
  }

  return <div className="dcu-grade-page" data-dcu-grade-page="">
    <style>{TIMETABLE_SHARED_STYLE}{EXPORT_STYLE}{GRADE_STYLE}</style>

    <div className="dcu-grade-card">
      <div className="dcu-grade-head">
        <strong>{t('grades.title')}</strong>
        <span className="dcu-grade-note" data-dcu-grade-scope-note="">{t('grades.scopeNote')}</span>
        {metaError !== '' && <span className="dcu-grade-metaerr" data-dcu-grade-metaerr="">{metaError}</span>}
      </div>

      {/* ================= 筛选区 ================= */}
      <div className="dcu-grade-filters" data-dcu-grade-filters="">
        <Picker testId="termFrom" label={t('grades.filterTermFrom')} value={filter.termFrom}
          options={meta.terms} onChange={value => set('termFrom', value)} />
        <Picker testId="termTo" label={t('grades.filterTermTo')} value={filter.termTo}
          options={meta.terms} onChange={value => set('termTo', value)} />
        <Picker testId="campus" label={t('grades.filterCampus')} value={filter.campus}
          options={meta.campuses} onChange={value => set('campus', value)} />
        <Picker testId="college" label={t('grades.filterCollege')} value={filter.college}
          options={meta.colleges}
          onChange={value => { setFilter(prev => ({ ...prev, college: value, major: '', className: '' })) }} />
        <Picker testId="grade" label={t('grades.filterGrade')} value={filter.grade}
          options={meta.grades}
          onChange={value => { setFilter(prev => ({ ...prev, grade: value, className: '' })) }} />
        <Picker testId="major" label={t('grades.filterMajor')} value={filter.major}
          options={cascade.majors} onChange={value => set('major', value)} />
        <Picker testId="className" label={t('grades.filterClass')} value={filter.className}
          options={cascade.classes} onChange={value => set('className', value)} />
        <Picker testId="statusKind" label={t('grades.filterStatusKind')} value={filter.statusKind}
          options={meta.statusKinds} onChange={value => set('statusKind', value)} />
        <Picker testId="atSchool" label={t('grades.filterAtSchool')} value={filter.atSchool}
          options={meta.atSchool} onChange={value => set('atSchool', value)} />
        <Picker testId="studentKind" label={t('grades.filterStudentKind')} value={filter.studentKind}
          options={meta.studentKinds} onChange={value => set('studentKind', value)} />

        <label className="dcu-grade-field">
          <span>{t('grades.filterStudentNo')}</span>
          <input value={filter.studentNo} data-dcu-grade-filter="studentNo"
            placeholder={t('grades.filterExactHint')}
            onChange={event => set('studentNo', event.target.value)}
            onKeyDown={event => { if (event.key === 'Enter') submit() }} />
        </label>
        <label className="dcu-grade-field">
          <span>{t('grades.filterName')}</span>
          <input value={filter.name} data-dcu-grade-filter="name"
            placeholder={t('grades.filterExactHint')}
            onChange={event => set('name', event.target.value)}
            onKeyDown={event => { if (event.key === 'Enter') submit() }} />
        </label>

        {/*
          文案是「只看已毕业」而不是「是否已毕业」：上游 sfbys 只有
          「传 = 只看毕业生 / 不传 = 全部」两态，**没有**「只看未毕业」。
          用 title 说明不勾选时的含义，避免被误解成三态开关。
        */}
        <label className="dcu-grade-check" title={t('grades.filterGraduatedHint')}>
          <input type="checkbox" checked={filter.graduated} data-dcu-grade-graduated=""
            onChange={event => {
              const checked = event.target.checked
              setFilter(prev => ({ ...prev, graduated: checked, graduationYear: checked ? prev.graduationYear : '' }))
            }} />
          <span>{t('grades.filterGraduated')}</span>
        </label>
        {filter.graduated && <Picker testId="graduationYear" label={t('grades.filterGraduationYear')}
          value={filter.graduationYear} options={meta.graduationYears}
          onChange={value => set('graduationYear', value)} />}

        <label className="dcu-grade-field">
          <span>{t('grades.filterCourse')}</span>
          <input value={filter.course} data-dcu-grade-filter="course"
            placeholder={t('grades.filterCourseHint')}
            onChange={event => set('course', event.target.value)}
            onKeyDown={event => { if (event.key === 'Enter') submit() }} />
        </label>
        <label className="dcu-grade-field">
          <span>{t('grades.filterTeacher')}</span>
          <input value={filter.teacher} data-dcu-grade-filter="teacher"
            placeholder={t('grades.filterTeacherHint')}
            onChange={event => set('teacher', event.target.value)}
            onKeyDown={event => { if (event.key === 'Enter') submit() }} />
        </label>

        {/* 是否挂科：默认开；开启时上游按 0 ≤ 成绩 < 60 过滤 */}
        <label className="dcu-grade-check" data-dcu-grade-failingwrap="">
          <input type="checkbox" checked={filter.failingOnly} data-dcu-grade-failing=""
            onChange={event => set('failingOnly', event.target.checked)} />
          <span>{t('grades.filterFailing')}</span>
        </label>

        <div className="dcu-grade-buttons">
          <label className="dcu-grade-field dcu-grade-size">
            <span>{t('grades.pageSize')}</span>
            <select value={String(pageSize)} data-dcu-grade-pagesize=""
              onChange={event => {
                const next = Number(event.target.value)
                setPageSize(next)
                void load(applied, 1, next)
              }}>
              {PAGE_SIZE_OPTIONS.map(size => <option key={size} value={String(size)}>{size}</option>)}
            </select>
          </label>
          <button type="button" className="dcu-ttv-apply" data-dcu-grade-search="" onClick={submit}>
            {t('grades.search')}
          </button>
          <button type="button" className="dcu-ttv-reload" data-dcu-grade-reset="" onClick={reset}>
            {t('grades.reset')}
          </button>
        </div>
      </div>

      {/*
        空条件提示：不填条件只取第一页。
        与其让人以为「就这么点数据」，不如直说共多少条。
      */}
      {state === 'ready' && !hasCondition && total > rows.length && <div className="dcu-grade-hint" data-dcu-grade-narrowhint="">
        {t('grades.narrowHint').replace('{total}', String(total)).replace('{shown}', String(rows.length))}
      </div>}

      {state === 'error' && <p className="dcu-yiban-msg" role="alert" data-dcu-grade-error="">{error}</p>}
      {state === 'idle' && <p className="dcu-grade-idle" data-dcu-grade-idle="">{t('grades.idleHint')}</p>}
      {state === 'loading' && <p className="dcu-ttv-loading" data-dcu-grade-loading="">{t('grades.loading')}</p>}
      {state === 'ready' && searched && rows.length === 0 && <div className="dcu-ttv-notice" data-dcu-grade-empty="">
        <strong>{t('grades.emptyTitle')}</strong>
        <span>{t('grades.emptyHint')}</span>
      </div>}

      {/* ================= 成绩表 ================= */}
      {state === 'ready' && rows.length > 0 && <div className="dcu-grade-table-wrap" data-dcu-grade-table="">
        <table className="dcu-grade-table">
          <thead>
            <tr>
              <th>{t('grades.colYear')}</th>
              <th>{t('grades.colTerm')}</th>
              <th>{t('grades.colName')}</th>
              <th>{t('grades.colClass')}</th>
              <th>{t('grades.colCourse')}</th>
              <th>{t('grades.colFinalScore')}</th>
              <th>{t('grades.colStudentNo')}</th>
              <th>{t('grades.colIdCard')}</th>
              <th>{t('grades.colGrade')}</th>
              <th>{t('grades.colCollege')}</th>
              <th>{t('grades.colMakeupScore')}</th>
              <th>{t('grades.colRetakeScore')}</th>
              <th>{t('grades.colExamType')}</th>
              <th>{t('grades.colTeacher')}</th>
              <th>{t('grades.colVoided')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row, index) => <tr key={`${row.studentNo}-${row.course}-${row.examType}-${index}`}
              data-dcu-grade-row={row.studentNo}>
              <td>{row.year}</td>
              <td>{row.term}</td>
              <td className="dcu-grade-name">
                <GenderMark gender={row.gender} />
                <span>{row.name}</span>
              </td>
              <td>{row.className}</td>
              <td className="dcu-grade-course" title={row.course}>{row.course}</td>
              <td><ScoreCell score={row.finalScore} /></td>
              <td>{row.studentNo}</td>
              <td className="dcu-grade-idcard" title={row.idCard}>{row.idCard === '' ? '—' : row.idCard}</td>
              <td>{row.grade}</td>
              <td className="dcu-grade-ellipsis" title={row.college}>{row.college}</td>
              <td><ScoreCell score={row.makeupScore} /></td>
              <td><ScoreCell score={row.retakeScore} /></td>
              <td><ExamTypeBadge value={row.examType} /></td>
              <td>{row.teacher === '' ? '—' : row.teacher}</td>
              <td><VoidBadge voided={row.voided} /></td>
            </tr>)}
          </tbody>
        </table>
      </div>}

      {/* ================= 分页 ================= */}
      {state === 'ready' && total > 0 && <div className="dcu-grade-pager" data-dcu-grade-pager="">
        <span className="dcu-grade-total">
          {t('grades.pageInfo').replace('{page}', String(pageNum)).replace('{total}', String(Math.max(1, totalPage))).replace('{count}', String(total))}
        </span>
        <button type="button" className="dcu-leave-pagebtn" data-dcu-grade-prev="" disabled={pageNum <= 1}
          onClick={() => { void load(applied, pageNum - 1, pageSize) }}>‹</button>
        <button type="button" className="dcu-leave-pagebtn" data-dcu-grade-next="" disabled={pageNum >= totalPage}
          onClick={() => { void load(applied, pageNum + 1, pageSize) }}>›</button>
      </div>}

      {/* ================= 统计 ================= */}
      {state === 'ready' && rows.length > 0 && <div className="dcu-grade-stats" data-dcu-grade-stats="">
        <div className="dcu-grade-stats-head">
          <strong>{t('grades.statsTitle')}</strong>
          <div className="dcu-grade-scope">
            <label>
              <span>{t('grades.scope')}</span>
              <select value={scope} data-dcu-grade-scope="" onChange={event => setScope(event.target.value as GradeScope)}>
                <option value="all">{t('grades.scopeAll')}</option>
                <option value="year">{t('grades.scopeYear')}</option>
                <option value="term">{t('grades.scopeTerm')}</option>
              </select>
            </label>
            {scope !== 'all' && <label>
              <span>{t('grades.colYear')}</span>
              <select value={scopeYear} data-dcu-grade-scopeyear="" onChange={event => setScopeYear(event.target.value)}>
                <option value="">全部</option>
                {years.map(year => <option key={year} value={year}>{year}</option>)}
              </select>
            </label>}
            {scope === 'term' && <label>
              <span>{t('grades.colTerm')}</span>
              <select value={scopeTerm} data-dcu-grade-scopeterm="" onChange={event => setScopeTerm(event.target.value)}>
                <option value="">全部</option>
                {terms.filter(option => scopeYear === '' || option.year === scopeYear).map(option =>
                  <option key={option.label} value={option.term}>{option.label}</option>)}
              </select>
            </label>}
            <button type="button" className="dcu-ttv-reload" data-dcu-grade-statload="" onClick={() => { void loadStats() }}>
              {statState === 'loading' ? t('grades.statsLoading') : t('grades.statsLoad')}
            </button>
          </div>
        </div>

        <p className="dcu-grade-statnote">{t('grades.statsNote')}</p>
        {statTruncated && <p className="dcu-grade-hint" data-dcu-grade-stattruncated="">{t('grades.statsTruncated')}</p>}

        {statState === 'idle' && <p className="dcu-grade-idle" data-dcu-grade-statidle="">{t('grades.statsIdle')}</p>}
        {statState === 'error' && <p className="dcu-yiban-msg" role="alert">{t('grades.statsFailed')}</p>}

        {statState === 'ready' && <>
          <div className="dcu-grade-statabs">
            <button type="button" data-dcu-grade-statab="student" data-active={statTab === 'student'}
              onClick={() => setStatTab('student')}>{t('grades.statsByStudent')}</button>
            <button type="button" data-dcu-grade-statab="class" data-active={statTab === 'class'}
              onClick={() => setStatTab('class')}>{t('grades.statsByClass')}</button>
          </div>

          {statTab === 'student' && <div className="dcu-grade-table-wrap">
            <table className="dcu-grade-table">
              <thead>
                <tr>
                  <th>{t('grades.colStudentNo')}</th>
                  <th>{t('grades.colName')}</th>
                  <th>{t('grades.colClass')}</th>
                  <th>{t('grades.statCourseCount')}</th>
                  <th>{t('grades.statFailedCount')}</th>
                  <th>{t('grades.statTotalScore')}</th>
                </tr>
              </thead>
              <tbody>
                {studentStats.map(stat => <tr key={stat.studentNo} data-dcu-grade-statstudent={stat.studentNo}>
                  <td>{stat.studentNo}</td>
                  <td className="dcu-grade-name"><GenderMark gender={stat.gender} /><span>{stat.name}</span></td>
                  <td>{stat.className}</td>
                  <td>{stat.courseCount}</td>
                  <td><span className="dcu-grade-score" data-tone={stat.failedCount > 0 ? 'fail' : 'ok'}>{stat.failedCount}</span></td>
                  <td>{stat.totalScore}</td>
                </tr>)}
              </tbody>
            </table>
          </div>}

          {statTab === 'class' && <div className="dcu-grade-table-wrap">
            <table className="dcu-grade-table">
              <thead>
                <tr>
                  <th>{t('grades.colClass')}</th>
                  <th>{t('grades.statStudentCount')}</th>
                  <th>{t('grades.statRecordCount')}</th>
                  <th>{t('grades.statPassRate')}</th>
                  <th>{t('grades.statFailedStudents')}</th>
                </tr>
              </thead>
              <tbody>
                {classStats.map(stat => <tr key={stat.className} data-dcu-grade-statclass={stat.className}>
                  <td>{stat.className}</td>
                  <td>{stat.studentCount}</td>
                  <td>{stat.recordCount}</td>
                  <td><span className="dcu-grade-score" data-tone={
                    stat.passRate === undefined ? 'plain' : stat.passRate < 0.6 ? 'fail' : stat.passRate < 0.8 ? 'warn' : 'ok'
                  }>{formatRate(stat.passRate)}</span></td>
                  <td><span className="dcu-grade-score" data-tone={stat.failedStudents > 0 ? 'fail' : 'ok'}>{stat.failedStudents}</span></td>
                </tr>)}
              </tbody>
            </table>
          </div>}
        </>}
      </div>}
    </div>
  </div>
}

const GRADE_STYLE = `
.dcu-grade-page{display:flex;flex-direction:column;gap:12px;min-height:0;height:100%}
.dcu-grade-card{display:flex;flex-direction:column;gap:12px;min-height:0;flex:1;padding:14px 16px;border-radius:12px;border:1px solid rgba(0,0,0,.08);background:var(--dsw-alias-bg-base,#fff)}
body[data-ds-dark-theme] .dcu-grade-card{border-color:rgba(255,255,255,.1);background:#1b211d}
.dcu-grade-head{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.dcu-grade-head strong{font-size:14px;font-weight:600}
.dcu-grade-note{font-size:11.5px;padding:2px 8px;border-radius:999px;border:1px solid rgba(0,0,0,.12);color:var(--dcu-ttw-slot,#78857e)}
body[data-ds-dark-theme] .dcu-grade-note{color:#94a29a;border-color:rgba(255,255,255,.16)}
.dcu-grade-metaerr{font-size:11.5px;color:#c9302c}
.dcu-grade-filters{display:flex;align-items:flex-end;gap:8px 10px;flex-wrap:wrap}
.dcu-grade-field{display:flex;flex-direction:column;gap:4px;font-size:12px;color:var(--dcu-ttw-head,#41524a)}
body[data-ds-dark-theme] .dcu-grade-field{color:#c3cec7}
.dcu-grade-field input,.dcu-grade-field select{font:inherit;font-size:12px;height:28px;padding:0 8px;border-radius:6px;border:1px solid rgba(0,0,0,.16);background:var(--dsw-alias-bg-base,#fff);color:inherit;min-width:120px;max-width:190px}
.dcu-grade-field select{max-width:210px}
.dcu-grade-field input:focus,.dcu-grade-field select:focus{outline:none;border-color:#15a93c;box-shadow:0 0 0 2px rgba(21,169,60,.15)}
body[data-ds-dark-theme] .dcu-grade-field input,body[data-ds-dark-theme] .dcu-grade-field select{border-color:rgba(255,255,255,.18);background:rgba(255,255,255,.04)}
.dcu-grade-size select{min-width:80px;max-width:90px}
.dcu-grade-check{display:flex;align-items:center;gap:6px;font-size:12px;height:28px;padding:0 10px;border-radius:6px;border:1px solid rgba(0,0,0,.16);cursor:pointer;user-select:none;color:var(--dcu-ttw-head,#41524a)}
body[data-ds-dark-theme] .dcu-grade-check{border-color:rgba(255,255,255,.18);color:#c3cec7}
.dcu-grade-check input{width:14px;height:14px;accent-color:#15a93c;cursor:pointer}
.dcu-grade-buttons{display:flex;gap:8px;margin-left:auto;align-items:flex-end}
.dcu-grade-hint{margin:0;padding:8px 12px;border-radius:8px;background:rgba(253,128,8,.1);border:1px solid rgba(253,128,8,.35);color:#a56a00;font-size:12px}
body[data-ds-dark-theme] .dcu-grade-hint{color:#f0b455}
.dcu-grade-idle{margin:0;padding:20px;text-align:center;font-size:12.5px;color:var(--dcu-ttv-slot,#5b6961)}
.dcu-grade-table-wrap{min-height:0;flex:1;overflow:auto;border-radius:10px;border:1px solid rgba(0,0,0,.08)}
body[data-ds-dark-theme] .dcu-grade-table-wrap{border-color:rgba(255,255,255,.1)}
.dcu-grade-table-wrap{scrollbar-width:auto;scrollbar-color:#15a93c rgba(0,0,0,.06)}
.dcu-grade-table-wrap::-webkit-scrollbar{width:14px;height:14px}
.dcu-grade-table-wrap::-webkit-scrollbar-track{background:rgba(0,0,0,.05);border-radius:7px}
.dcu-grade-table-wrap::-webkit-scrollbar-thumb{background:#15a93c;border-radius:7px;border:3px solid transparent;background-clip:content-box;min-height:40px}
.dcu-grade-table{width:100%;border-collapse:separate;border-spacing:0;font-size:12px}
.dcu-grade-table th,.dcu-grade-table td{padding:7px 10px;text-align:left;white-space:nowrap;border-bottom:1px solid rgba(0,0,0,.06)}
body[data-ds-dark-theme] .dcu-grade-table th,body[data-ds-dark-theme] .dcu-grade-table td{border-color:rgba(255,255,255,.08)}
.dcu-grade-table th{position:sticky;top:0;z-index:2;font-weight:600;font-size:11.5px;color:var(--dcu-ttw-head,#41524a);background:var(--dcu-ttw-empty,#fbfdfb);text-align:center}
body[data-ds-dark-theme] .dcu-grade-table th{background:#1b211d;color:#c3cec7}
.dcu-grade-table tbody tr:hover{background:rgba(21,169,60,.05)}
.dcu-grade-course{max-width:230px;overflow:hidden;text-overflow:ellipsis}
.dcu-grade-ellipsis{max-width:150px;overflow:hidden;text-overflow:ellipsis}
.dcu-grade-idcard{font-variant-numeric:tabular-nums;color:var(--dcu-ttw-slot,#5b6961);font-size:11.5px}
.dcu-grade-muted{color:var(--dcu-ttv-slot,#a8b3ad)}
.dcu-grade-name{display:flex;align-items:center;gap:4px}
.dcu-grade-mark{font-size:12px;line-height:1}
.dcu-grade-mark[data-gender=unknown]{color:var(--dcu-ttv-slot,#b8c2bc)}
.dcu-grade-score{font-weight:600}
.dcu-grade-score[data-tone=fail]{color:#c9302c}
.dcu-grade-score[data-tone=warn]{color:#c47a00}
.dcu-grade-score[data-tone=ok]{color:#127a2e}
.dcu-grade-score[data-tone=plain]{color:var(--dcu-ttv-slot,#5b6961);font-weight:400}
body[data-ds-dark-theme] .dcu-grade-score[data-tone=fail]{color:#f08a86}
body[data-ds-dark-theme] .dcu-grade-score[data-tone=warn]{color:#f0b455}
body[data-ds-dark-theme] .dcu-grade-score[data-tone=ok]{color:#7fd79a}
.dcu-grade-exam{display:inline-block;font-size:11px;padding:0 7px;border-radius:999px}
.dcu-grade-exam[data-tone=normal]{color:#127a2e;background:rgba(21,169,60,.1)}
.dcu-grade-exam[data-tone=retake]{color:#8a5cd6;background:rgba(138,92,214,.14)}
.dcu-grade-exam[data-tone=makeup]{color:#c47a00;background:rgba(196,122,0,.14)}
.dcu-grade-void{display:inline-block;font-size:11px;padding:0 7px;border-radius:999px}
.dcu-grade-void[data-void=no]{color:#127a2e;background:rgba(21,169,60,.1)}
.dcu-grade-void[data-void=yes]{color:#b0322e;background:rgba(217,83,79,.12)}
.dcu-grade-pager{display:flex;align-items:center;gap:8px;font-size:12px;color:var(--dcu-ttw-slot,#5b6961)}
.dcu-grade-total{margin-right:auto}
.dcu-grade-pager button[disabled]{opacity:.45;cursor:not-allowed}
.dcu-grade-stats{display:flex;flex-direction:column;gap:8px;padding-top:10px;border-top:1px dashed rgba(0,0,0,.1)}
body[data-ds-dark-theme] .dcu-grade-stats{border-color:rgba(255,255,255,.12)}
.dcu-grade-stats-head{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
.dcu-grade-stats-head strong{font-size:13px}
.dcu-grade-scope{display:flex;align-items:flex-end;gap:10px;flex-wrap:wrap;margin-left:auto}
.dcu-grade-scope label{display:flex;flex-direction:column;gap:3px;font-size:11.5px;color:var(--dcu-ttw-head,#41524a)}
body[data-ds-dark-theme] .dcu-grade-scope label{color:#c3cec7}
.dcu-grade-scope select{font:inherit;font-size:12px;height:26px;padding:0 6px;border-radius:6px;border:1px solid rgba(0,0,0,.16);background:var(--dsw-alias-bg-base,#fff);color:inherit}
body[data-ds-dark-theme] .dcu-grade-scope select{border-color:rgba(255,255,255,.18);background:rgba(255,255,255,.04)}
.dcu-grade-statnote{margin:0;font-size:11.5px;color:var(--dcu-ttv-slot,#8b9490)}
.dcu-grade-statabs{display:flex;gap:6px}
.dcu-grade-statabs button{font:inherit;font-size:12px;padding:4px 14px;border-radius:8px;border:1px solid rgba(0,0,0,.14);background:transparent;color:inherit;cursor:pointer}
.dcu-grade-statabs button[data-active=true]{background:#15a93c;border-color:#15a93c;color:#fff}
body[data-ds-dark-theme] .dcu-grade-statabs button{border-color:rgba(255,255,255,.18)}
`
