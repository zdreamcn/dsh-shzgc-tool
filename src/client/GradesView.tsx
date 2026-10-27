/**
 * 学生成绩页面。
 *
 * 数据来自正方教务 N309003「查询学生成绩」，只读。
 *
 * 三条产品决策（需求明确）：
 *   1. **只做按需查询** —— 打开页面不自动查，用户填了条件再查；
 *      不填条件时只取第一页并提示「加筛选条件缩小范围」。
 *   2. 统计基于已有字段自己算：按学生「不及格门数 / 总分」，
 *      按班级「及格率 / 不及格人数」，范围支持按学期/学年/全部。
 *   3. 性别由身份证号推断（接口不返回），界面上注明是推断值。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { NS } from './locales.ts'
import { TIMETABLE_SHARED_STYLE } from './timetable-shared-style.ts'
import { EXPORT_STYLE } from './BatchExportDialog.tsx'
import { fetchGradesAll, fetchGradesPage, EMPTY_GRADE_FILTER, type GradeFilter, type GradeRow } from './grades-source.ts'
import {
  collectTerms, collectYears, formatRate, inScope, summarizeByClass, summarizeByStudent,
  type GradeScope,
} from './grades-stats.ts'

const PAGE_SIZE_OPTIONS = [100] as const

type LoadState = 'idle' | 'loading' | 'ready' | 'error'

/** 性别徽章：男/女/未知。推断值加虚线和提示，避免被当成官方数据。 */
function GenderBadge({ gender, t }: { gender: string; t: TranslateNS<typeof NS> }) {
  if (gender === '') {
    return <span className="dcu-grade-muted" title={t('grades.genderUnknownHint')}>—</span>
  }
  return <span
    className="dcu-grade-gender"
    data-gender={gender === '男' ? 'male' : 'female'}
    data-dcu-grade-gender={gender}
    title={t('grades.genderInferredHint')}
  >{gender}</span>
}

/** 成绩着色：不及格红、60~69 橙、其余正常。 */
function ScoreCell({ score }: { score: string }) {
  const value = Number(score)
  const tone = score.trim() === '' || !Number.isFinite(value)
    ? 'plain'
    : value < 60 ? 'fail' : value < 70 ? 'warn' : 'ok'
  return <span className="dcu-grade-score" data-tone={tone}>{score === '' ? '—' : score}</span>
}

/** 作废徽章。 */
function VoidBadge({ voided }: { voided: string }) {
  if (voided === '' ) return <span className="dcu-grade-muted">—</span>
  const isVoid = voided !== '否'
  return <span className="dcu-grade-void" data-void={isVoid ? 'yes' : 'no'}>{voided}</span>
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
  const [error, setError] = useState('')
  /** 是否已查过一次：没查过时显示引导语，而不是空表。 */
  const [searched, setSearched] = useState(false)

  // ---- 统计 ----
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

  /** 查一页。 */
  const load = useCallback(async (nextFilter: GradeFilter, nextPage: number) => {
    setState('loading')
    setError('')
    try {
      const result = await fetchGradesPage({ filter: nextFilter, pageNum: nextPage })
      if (!alive.current) return
      setRows(result.rows)
      setTotal(result.total)
      setTotalPage(result.totalPage)
      setPageNum(result.pageNum)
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
    void load(filter, 1)
  }, [filter, load])

  const reset = useCallback(() => {
    setFilter({ ...EMPTY_GRADE_FILTER })
    setApplied({ ...EMPTY_GRADE_FILTER })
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

  /**
   * 拉全量做统计。
   *
   * 统计必须基于完整数据，只算当前页是错的。所以单独走 mode=all，
   * 并且如实告知「是否被截断」—— 超过页数上限时只统计了前面一部分。
   */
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

  // 可选范围：从全量数据里收集（没拉全量时用当前页兜底）
  const scopeSource = statRows.length > 0 ? statRows : rows
  const years = collectYears(scopeSource)
  const terms = collectTerms(scopeSource)

  const scopedRows = statRows.filter(row => inScope(row, scope, scopeYear, scopeTerm))
  const studentStats = summarizeByStudent(scopedRows)
  const classStats = summarizeByClass(scopedRows)

  const hasCondition = applied.studentNo !== '' || applied.name !== '' || applied.course !== ''
    || applied.termFrom !== '' || applied.termTo !== '' || applied.college !== '' || applied.grade !== ''

  return <div className="dcu-grade-page" data-dcu-grade-page="">
    <style>{TIMETABLE_SHARED_STYLE}{EXPORT_STYLE}{GRADE_STYLE}</style>

    <div className="dcu-grade-card">
      <div className="dcu-grade-head">
        <strong>{t('grades.title')}</strong>
        <span className="dcu-grade-note" data-dcu-grade-scope-note="">{t('grades.scopeNote')}</span>
      </div>

      {/* ---- 筛选 ---- */}
      <div className="dcu-grade-filters" data-dcu-grade-filters="">
        <label className="dcu-grade-field">
          <span>{t('grades.filterStudentNo')}</span>
          <input
            value={filter.studentNo}
            data-dcu-grade-studentno=""
            placeholder={t('grades.filterExactHint')}
            onChange={event => setFilter(prev => ({ ...prev, studentNo: event.target.value }))}
            onKeyDown={event => { if (event.key === 'Enter') submit() }}
          />
        </label>
        <label className="dcu-grade-field">
          <span>{t('grades.filterName')}</span>
          <input
            value={filter.name}
            data-dcu-grade-name=""
            placeholder={t('grades.filterExactHint')}
            onChange={event => setFilter(prev => ({ ...prev, name: event.target.value }))}
            onKeyDown={event => { if (event.key === 'Enter') submit() }}
          />
        </label>
        <label className="dcu-grade-field">
          <span>{t('grades.filterCourse')}</span>
          <input
            value={filter.course}
            data-dcu-grade-course=""
            placeholder={t('grades.filterCourseHint')}
            onChange={event => setFilter(prev => ({ ...prev, course: event.target.value }))}
            onKeyDown={event => { if (event.key === 'Enter') submit() }}
          />
        </label>
        <label className="dcu-grade-field">
          <span>{t('grades.filterTermFrom')}</span>
          <select
            value={filter.termFrom}
            data-dcu-grade-termfrom=""
            onChange={event => setFilter(prev => ({ ...prev, termFrom: event.target.value }))}
          >
            <option value="">{t('grades.all')}</option>
            {terms.map(option => <option key={option.label} value={`${option.year}${option.term}`}>{option.label}</option>)}
          </select>
        </label>
        <label className="dcu-grade-field">
          <span>{t('grades.filterTermTo')}</span>
          <select
            value={filter.termTo}
            data-dcu-grade-termto=""
            onChange={event => setFilter(prev => ({ ...prev, termTo: event.target.value }))}
          >
            <option value="">{t('grades.all')}</option>
            {terms.map(option => <option key={option.label} value={`${option.year}${option.term}`}>{option.label}</option>)}
          </select>
        </label>
        <label className="dcu-grade-field">
          <span>{t('grades.filterExamType')}</span>
          <select
            value={filter.examType}
            data-dcu-grade-examtype=""
            onChange={event => setFilter(prev => ({ ...prev, examType: event.target.value }))}
          >
            <option value="zk">{t('grades.examZk')}</option>
            <option value="zbkzd">{t('grades.examZbkzd')}</option>
            <option value="zdz">{t('grades.examZdz')}</option>
          </select>
        </label>

        <div className="dcu-grade-buttons">
          <button type="button" className="dcu-ttv-apply" data-dcu-grade-search="" onClick={submit}>
            {t('grades.search')}
          </button>
          <button type="button" className="dcu-ttv-reload" data-dcu-grade-reset="" onClick={reset}>
            {t('grades.reset')}
          </button>
        </div>
      </div>

      {/*
        空条件提示：不填任何条件就查，只会拿到第一页。
        与其让用户以为「就这么点数据」，不如直说共多少条、让他加条件。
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

      {/* ---- 成绩表 ---- */}
      {state === 'ready' && rows.length > 0 && <div className="dcu-grade-table-wrap" data-dcu-grade-table="">
        <table className="dcu-grade-table">
          <thead>
            <tr>
              <th>{t('grades.colStudentNo')}</th>
              <th>{t('grades.colName')}</th>
              <th>{t('grades.colGender')}</th>
              <th>{t('grades.colClass')}</th>
              <th>{t('grades.colMajor')}</th>
              <th>{t('grades.colGrade')}</th>
              <th>{t('grades.colCourse')}</th>
              <th>{t('grades.colCredit')}</th>
              <th>{t('grades.colBestScore')}</th>
              <th>{t('grades.colGpa')}</th>
              <th>{t('grades.colVoided')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row, index) => <tr key={`${row.studentNo}-${row.course}-${index}`} data-dcu-grade-row={row.studentNo}>
              <td>{row.studentNo}</td>
              <td>{row.name}</td>
              <td><GenderBadge gender={row.gender} t={t} /></td>
              <td>{row.className}</td>
              <td className="dcu-grade-ellipsis" title={row.major}>{row.major}</td>
              <td>{row.grade}</td>
              <td className="dcu-grade-course" title={row.course}>{row.course}</td>
              <td>{row.credit === '' ? '—' : row.credit}</td>
              <td><ScoreCell score={row.bestScore} /></td>
              <td>{row.gpa === '' ? '—' : row.gpa}</td>
              <td><VoidBadge voided={row.voided} /></td>
            </tr>)}
          </tbody>
        </table>
      </div>}

      {/* ---- 分页 ---- */}
      {state === 'ready' && total > 0 && <div className="dcu-grade-pager" data-dcu-grade-pager="">
        <span className="dcu-grade-total">{t('grades.pageInfo').replace('{page}', String(pageNum)).replace('{total}', String(totalPage)).replace('{count}', String(total))}</span>
        <button type="button" className="dcu-leave-pagebtn" data-dcu-grade-prev="" disabled={pageNum <= 1} onClick={() => { void load(applied, pageNum - 1) }}>‹</button>
        <button type="button" className="dcu-leave-pagebtn" data-dcu-grade-next="" disabled={pageNum >= totalPage} onClick={() => { void load(applied, pageNum + 1) }}>›</button>
        <span className="dcu-grade-pagesize">{t('grades.pageSizeNote').replace('{size}', String(PAGE_SIZE_OPTIONS[0]))}</span>
      </div>}

      {/* ---- 统计 ---- */}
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
                <option value="">{t('grades.all')}</option>
                {years.map(year => <option key={year} value={year}>{year}</option>)}
              </select>
            </label>}
            {scope === 'term' && <label>
              <span>{t('grades.colTerm')}</span>
              <select value={scopeTerm} data-dcu-grade-scopeterm="" onChange={event => setScopeTerm(event.target.value)}>
                <option value="">{t('grades.all')}</option>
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
            <button type="button" data-dcu-grade-statab="student" data-active={statTab === 'student'} onClick={() => setStatTab('student')}>
              {t('grades.statsByStudent')}
            </button>
            <button type="button" data-dcu-grade-statab="class" data-active={statTab === 'class'} onClick={() => setStatTab('class')}>
              {t('grades.statsByClass')}
            </button>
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
                  <td>{stat.name}</td>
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
.dcu-grade-filters{display:flex;align-items:flex-end;gap:10px;flex-wrap:wrap}
.dcu-grade-field{display:flex;flex-direction:column;gap:4px;font-size:12px;color:var(--dcu-ttw-head,#41524a)}
body[data-ds-dark-theme] .dcu-grade-field{color:#c3cec7}
.dcu-grade-field input,.dcu-grade-field select{font:inherit;font-size:12px;height:28px;padding:0 8px;border-radius:6px;border:1px solid rgba(0,0,0,.16);background:var(--dsw-alias-bg-base,#fff);color:inherit;min-width:130px}
.dcu-grade-field input:focus,.dcu-grade-field select:focus{outline:none;border-color:#15a93c;box-shadow:0 0 0 2px rgba(21,169,60,.15)}
body[data-ds-dark-theme] .dcu-grade-field input,body[data-ds-dark-theme] .dcu-grade-field select{border-color:rgba(255,255,255,.18);background:rgba(255,255,255,.04)}
.dcu-grade-buttons{display:flex;gap:8px;margin-left:auto}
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
.dcu-grade-course{max-width:220px;overflow:hidden;text-overflow:ellipsis}
.dcu-grade-ellipsis{max-width:150px;overflow:hidden;text-overflow:ellipsis}
.dcu-grade-muted{color:var(--dcu-ttv-slot,#a8b3ad)}
.dcu-grade-gender{display:inline-block;font-size:11px;padding:0 7px;border-radius:999px;border:1px dashed rgba(0,0,0,.2);color:var(--dcu-ttw-slot,#5b6961);cursor:help}
.dcu-grade-gender[data-gender=male]{color:#1f6fb2;border-color:rgba(31,111,178,.5);background:rgba(31,111,178,.08)}
.dcu-grade-gender[data-gender=female]{color:#b0546e;border-color:rgba(176,84,110,.5);background:rgba(176,84,110,.08)}
body[data-ds-dark-theme] .dcu-grade-gender{border-color:rgba(255,255,255,.2);color:#94a29a}
.dcu-grade-score{font-weight:600}
.dcu-grade-score[data-tone=fail]{color:#c9302c}
.dcu-grade-score[data-tone=warn]{color:#c47a00}
.dcu-grade-score[data-tone=ok]{color:#127a2e}
.dcu-grade-score[data-tone=plain]{color:var(--dcu-ttv-slot,#5b6961);font-weight:400}
body[data-ds-dark-theme] .dcu-grade-score[data-tone=fail]{color:#f08a86}
body[data-ds-dark-theme] .dcu-grade-score[data-tone=warn]{color:#f0b455}
body[data-ds-dark-theme] .dcu-grade-score[data-tone=ok]{color:#7fd79a}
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
