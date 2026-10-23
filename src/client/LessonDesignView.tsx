import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { NS, type CodexUiKey } from './locales.ts'
import { browserStorage } from './tree-expansion.ts'
import { userErrorText } from './user-error.ts'
import {
  LESSON_DESIGN_STORAGE_KEY,
  buildLessonDesignPrompt,
  emptyLessonDesign,
  formatChineseDate,
  parseLessonDesign,
  resolveHoursPerSession,
  resolveSessionsPerWeek,
  resolveTotalWeeks,
  resolveWriteDate,
  serializeLessonDesign,
  validateLessonDesign,
  type HoursPerSessionChoice,
  type LessonDesignDraft,
  type LessonDesignFieldId,
  type LessonDesignIssue,
  type SessionsPerWeekChoice,
  type StudentLevel,
  type TermChoice,
  type TotalWeeksChoice,
  type WriteDateMode,
} from './lesson-design-form.ts'

type Translator = TranslateNS<typeof NS>
/** 本插件词典键：字段标签、提示与校验文案全部从这里取。 */
type Key = CodexUiKey

const STYLE = `
.dcu-ld{--ld-card:var(--dsw-alias-bg-base,#fff);--ld-line:var(--dsw-alias-border-l2,rgba(0,0,0,.1));--ld-soft:rgba(20,60,35,.04);--ld-text:var(--dsw-alias-label-primary,#23292b);--ld-muted:var(--dsw-alias-label-secondary,#5b6263);--ld-faint:var(--dsw-alias-label-tertiary,#8b9490);--ld-brand:#15a93c;--ld-brand-strong:#0e6d28;--ld-brand-soft:rgba(21,169,60,.1);--ld-danger:#c0392b;display:flex;flex-direction:column;gap:14px;width:100%;max-width:920px;margin:0 auto;color:var(--ld-text);font:14px/20px var(--dsw-font-family,system-ui);box-sizing:border-box}
body[data-ds-dark-theme] .dcu-ld{--ld-card:#1e2222;--ld-line:rgba(255,255,255,.12);--ld-soft:rgba(255,255,255,.04);--ld-text:#e6ebe8;--ld-muted:#9aa9a0;--ld-faint:#8b9490;--ld-brand:#3fbb5e;--ld-brand-strong:#a8e0b8;--ld-brand-soft:rgba(63,187,94,.14);--ld-danger:#f0a8a8}
.dcu-ld *{box-sizing:border-box}
.dcu-ld-head{display:flex;flex-direction:column;gap:4px;padding:2px 2px 0}
.dcu-ld-title{margin:0;font-size:17px;line-height:24px;font-weight:600;letter-spacing:.01em}
.dcu-ld-sub{margin:0;color:var(--ld-muted);font-size:12.5px;line-height:18px}
.dcu-ld-section{border:1px solid var(--ld-line);border-radius:12px;background:var(--ld-card);overflow:hidden}
.dcu-ld-legend{display:flex;align-items:center;gap:8px;margin:0;padding:11px 14px;border-bottom:1px solid var(--ld-line);background:var(--ld-soft);font-size:13px;font-weight:600;line-height:18px;color:var(--ld-text)}
.dcu-ld-legend::before{content:"";width:3px;height:14px;border-radius:2px;background:var(--ld-brand);flex:none}
.dcu-ld-fields{display:grid;gap:14px;padding:14px}
.dcu-ld-field{display:grid;gap:5px;min-width:0}
.dcu-ld-field[data-invalid=true] .dcu-ld-label{color:var(--ld-danger)}
.dcu-ld-label{display:flex;align-items:baseline;gap:6px;font-size:13px;line-height:18px;font-weight:500;color:var(--ld-text)}
.dcu-ld-index{flex:none;min-width:20px;color:var(--ld-faint);font-size:11px;font-weight:600;font-variant-numeric:tabular-nums;letter-spacing:.02em}
.dcu-ld-required{color:var(--ld-danger);font-weight:600}
.dcu-ld-hint{margin:0;color:var(--ld-faint);font-size:11.5px;line-height:16px}
.dcu-ld-input,.dcu-ld-area{width:100%;min-width:0;padding:7px 10px;border:1px solid var(--ld-line);border-radius:8px;background:var(--ld-card);color:var(--ld-text);font:inherit;font-size:13px;line-height:20px;outline:none;transition:border-color .14s ease,box-shadow .14s ease}
.dcu-ld-input:focus,.dcu-ld-area:focus{border-color:var(--ld-brand);box-shadow:0 0 0 3px rgba(21,169,60,.16)}
.dcu-ld-input[data-invalid=true],.dcu-ld-area[data-invalid=true]{border-color:var(--ld-danger)}
.dcu-ld-input::placeholder,.dcu-ld-area::placeholder{color:var(--ld-faint);opacity:1}
.dcu-ld-area{min-height:78px;resize:vertical;line-height:21px}
.dcu-ld-area[data-tall=true]{min-height:118px}
.dcu-ld-row{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.dcu-ld-choices{display:flex;flex-wrap:wrap;gap:6px;min-width:0}
.dcu-ld-choice{appearance:none;display:inline-flex;align-items:center;gap:6px;min-height:30px;padding:4px 11px;border:1px solid var(--ld-line);border-radius:999px;background:transparent;color:var(--ld-muted);font:inherit;font-size:12.5px;line-height:18px;cursor:pointer;transition:background .14s ease,border-color .14s ease,color .14s ease}
.dcu-ld-choice:hover{border-color:var(--ld-brand);color:var(--ld-text)}
.dcu-ld-choice[aria-checked=true]{border-color:var(--ld-brand);background:var(--ld-brand-soft);color:var(--ld-brand-strong);font-weight:600}
.dcu-ld-choice:focus-visible{outline:2px solid var(--ld-brand);outline-offset:2px}
.dcu-ld-num{width:110px;flex:none}
.dcu-ld-inline{display:inline-flex;align-items:center;gap:6px;color:var(--ld-muted);font-size:12px;line-height:18px}
.dcu-ld-unit{color:var(--ld-faint);font-size:12px;white-space:nowrap}
.dcu-ld-error{margin:0;color:var(--ld-danger);font-size:11.5px;line-height:16px}
/* 吸底操作条：底色必须不透明，否则滚动时下面的字段会透上来、和按钮文字叠在一起。 */
.dcu-ld-foot{position:sticky;bottom:0;z-index:2;display:flex;flex-wrap:wrap;align-items:center;gap:10px;margin-top:2px;padding:12px 2px calc(12px + env(safe-area-inset-bottom,0px));border-top:1px solid var(--ld-line);background:var(--dsw-alias-bg-base,#fff)}
body[data-ds-dark-theme] .dcu-ld-foot{background:#181818}
.dcu-ld-primary{appearance:none;display:inline-flex;align-items:center;justify-content:center;gap:7px;min-height:34px;padding:6px 18px;border:1px solid transparent;border-radius:8px;background:var(--ld-brand);color:#fff;font:inherit;font-size:13px;font-weight:600;cursor:pointer;transition:background .14s ease,opacity .14s ease}
.dcu-ld-primary:hover:not(:disabled){background:#12902f}
.dcu-ld-primary:disabled{opacity:.55;cursor:default}
.dcu-ld-ghost{appearance:none;min-height:34px;padding:6px 14px;border:1px solid var(--ld-line);border-radius:8px;background:transparent;color:var(--ld-muted);font:inherit;font-size:13px;cursor:pointer}
.dcu-ld-ghost:hover:not(:disabled){background:var(--ld-soft);color:var(--ld-text)}
.dcu-ld-ghost:disabled{opacity:.5;cursor:default}
.dcu-ld-primary:focus-visible,.dcu-ld-ghost:focus-visible{outline:2px solid var(--ld-brand-strong);outline-offset:2px}
.dcu-ld-status{display:inline-flex;align-items:center;gap:6px;font-size:12px;line-height:18px;color:var(--ld-muted)}
.dcu-ld-status[data-tone=error]{color:var(--ld-danger)}
.dcu-ld-status[data-tone=ok]{color:var(--ld-brand-strong)}
.dcu-ld-dot{width:6px;height:6px;flex:none;border-radius:50%;background:currentColor;opacity:.75}
.dcu-ld-saved{margin-left:auto;color:var(--ld-faint);font-size:11.5px}
@media (prefers-reduced-motion:reduce){.dcu-ld-input,.dcu-ld-area,.dcu-ld-choice,.dcu-ld-primary{transition:none}}
`

/** 字段公共外壳：编号、标签、必填标记、提示与错误。controlId 存在时标签可点聚焦控件。 */
function Field({ index, label, hint, error, required, controlId, children }: {
  index: number
  label: string
  hint?: string
  error?: string
  required?: boolean
  controlId?: string
  children: React.ReactNode
}) {
  const body = <>
    <span className="dcu-ld-index" aria-hidden="true">{String(index).padStart(2, '0')}</span>
    <span>{label}</span>
    {required === true && <span className="dcu-ld-required" aria-hidden="true">*</span>}
  </>
  return <div className="dcu-ld-field" data-invalid={error !== undefined}>
    {controlId === undefined
      ? <span className="dcu-ld-label">{body}</span>
      : <label className="dcu-ld-label" htmlFor={controlId}>{body}</label>}
    {hint !== undefined && <p className="dcu-ld-hint">{hint}</p>}
    {children}
    {error !== undefined && <p className="dcu-ld-error" role="alert">{error}</p>}
  </div>
}

/** 一组单选胶囊：role=radio + aria-checked，键盘走原生按钮 Tab/Enter。 */
function Choices<T extends string>({ name, label, value, options, onChange }: {
  name: string
  label: string
  value: T
  options: readonly { value: T; label: string }[]
  onChange: (next: T) => void
}) {
  return <div className="dcu-ld-choices" role="radiogroup" aria-label={label} data-dcu-ld-group={name}>
    {options.map(option => <button
      key={option.value}
      type="button"
      role="radio"
      className="dcu-ld-choice"
      aria-checked={value === option.value}
      data-dcu-ld-choice={`${name}:${option.value}`}
      onClick={() => { onChange(option.value) }}
    >{option.label}</button>)}
  </div>
}

/**
 * 「教学设计」基础信息表单。
 *
 * 十五个问题按产品给定的顺序编号，分四组呈现：基本信息、课时安排、学情、课程内容。
 * 填写即存本机草稿（localStorage），刷新或重载插件不丢；
 * 点【生成教学设计】把内容拼成提示词，交给新会话里的教案技能产出文件。
 */
export function LessonDesignView({ t, startPromptSession }: {
  t: Translator
  startPromptSession?: (prompt: string) => Promise<void>
}) {
  const [draft, setDraft] = useState<LessonDesignDraft>(() => {
    const storage = browserStorage()
    if (storage === undefined) return emptyLessonDesign()
    try {
      return parseLessonDesign(storage.getItem(LESSON_DESIGN_STORAGE_KEY))
    } catch {
      return emptyLessonDesign()
    }
  })
  const [issues, setIssues] = useState<readonly LessonDesignIssue[]>([])
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<{ tone: 'ok' | 'error'; text: string } | undefined>(undefined)
  const rootRef = useRef<HTMLDivElement>(null)

  // 每次改动都写回本机：表单很长，不能指望用户记得点保存。
  useEffect(() => {
    const storage = browserStorage()
    if (storage === undefined) return
    try { storage.setItem(LESSON_DESIGN_STORAGE_KEY, serializeLessonDesign(draft)) } catch { /* 配额满时忽略：仍可继续填写与生成 */ }
  }, [draft])

  const patch = useCallback(<K extends keyof LessonDesignDraft>(key: K, value: LessonDesignDraft[K]): void => {
    setDraft(current => ({ ...current, [key]: value }))
    setStatus(undefined)
  }, [])

  const issueFor = useCallback((field: LessonDesignFieldId): string | undefined => {
    const found = issues.find(issue => issue.field === field)
    return found === undefined ? undefined : t(found.messageKey)
  }, [issues, t])

  const weeks = useMemo(() => resolveTotalWeeks(draft), [draft])
  const sessions = useMemo(() => resolveSessionsPerWeek(draft), [draft])
  const hours = useMemo(() => resolveHoursPerSession(draft), [draft])
  const writeDate = useMemo(() => resolveWriteDate(draft), [draft])
  const totalHours = weeks !== undefined && sessions !== undefined && hours !== undefined
    ? weeks * sessions * hours
    : undefined

  const submit = useCallback((): void => {
    const found = validateLessonDesign(draft)
    setIssues(found)
    if (found.length > 0) {
      setStatus({ tone: 'error', text: t('lessonDesign.errorFix') })
      // 定位到第一个出错的控件：十五个问题一屏放不下，只报错不滚动等于没提示。
      const cell = rootRef.current?.querySelector<HTMLElement>(`[data-dcu-ld-field="${found[0].field}"]`)
      const target = cell?.querySelector<HTMLElement>('input, textarea, button')
      target?.focus()
      cell?.scrollIntoView?.({ block: 'center', behavior: 'smooth' })
      return
    }
    if (startPromptSession === undefined) {
      setStatus({ tone: 'error', text: t('lessonDesign.errorUnavailable') })
      return
    }
    setBusy(true)
    setStatus(undefined)
    void startPromptSession(buildLessonDesignPrompt(draft, key => t(key)))
      .then(() => { setStatus({ tone: 'ok', text: t('lessonDesign.submitted') }) })
      // 失败原因可能很具体（例如还没选工作区），直接用本地化文案，不要一律吞成「重试」。
      .catch(error => { setStatus({ tone: 'error', text: userErrorText(error, t) }) })
      .finally(() => { setBusy(false) })
  }, [draft, startPromptSession, t])

  const reset = useCallback((): void => {
    setDraft(emptyLessonDesign())
    setIssues([])
    setStatus({ tone: 'ok', text: t('lessonDesign.resetDone') })
  }, [t])

  /** 单行输入字段。 */
  const textField = (field: LessonDesignFieldId, index: number, labelKey: Key, hintKey: Key, key: 'courseName' | 'teacherName' | 'classes' | 'majors' | 'location' | 'academicYear', required: boolean, placeholderKey?: Key) => {
    const id = `dcu-ld-${field}`
    const error = issueFor(field)
    return <div data-dcu-ld-field={field}>
      <Field index={index} label={t(labelKey)} hint={t(hintKey)} error={error} required={required} controlId={id}>
        <input
          id={id}
          className="dcu-ld-input"
          value={draft[key]}
          data-invalid={error !== undefined}
          placeholder={placeholderKey === undefined ? undefined : t(placeholderKey)}
          onChange={event => { patch(key, event.target.value) }}
        />
      </Field>
    </div>
  }

  /** 多行描述字段。 */
  const areaField = (field: LessonDesignFieldId, index: number, labelKey: Key, hintKey: Key, key: 'prerequisite' | 'studentProfile' | 'chapters', tall = false) => {
    const id = `dcu-ld-${field}`
    const error = issueFor(field)
    return <div data-dcu-ld-field={field}>
      <Field index={index} label={t(labelKey)} hint={t(hintKey)} error={error} controlId={id}>
        <textarea
          id={id}
          className="dcu-ld-area"
          data-tall={tall}
          value={draft[key]}
          data-invalid={error !== undefined}
          onChange={event => { patch(key, event.target.value) }}
        />
      </Field>
    </div>
  }

  const writeDateOptions: readonly { value: WriteDateMode; label: string }[] = [
    { value: 'today', label: t('lessonDesign.choice.today') },
    { value: 'custom', label: t('lessonDesign.choice.custom') },
  ]
  const weeksOptions: readonly { value: TotalWeeksChoice; label: string }[] = [
    { value: '18', label: t('lessonDesign.choice.weeks18') },
    { value: '16', label: t('lessonDesign.choice.weeks16') },
    { value: '12', label: t('lessonDesign.choice.weeks12') },
    { value: 'custom', label: t('lessonDesign.choice.weeksCustom') },
  ]
  const sessionsOptions: readonly { value: SessionsPerWeekChoice; label: string }[] = [
    { value: '2', label: t('lessonDesign.choice.times2') },
    { value: '1', label: t('lessonDesign.choice.times1') },
    { value: 'custom', label: t('lessonDesign.choice.timesCustom') },
  ]
  const hoursOptions: readonly { value: HoursPerSessionChoice; label: string }[] = [
    { value: '4', label: t('lessonDesign.choice.hours4') },
    { value: '2', label: t('lessonDesign.choice.hours2') },
    { value: '6', label: t('lessonDesign.choice.hours6') },
    { value: 'custom', label: t('lessonDesign.choice.hoursCustom') },
  ]
  const levelOptions: readonly { value: StudentLevel; label: string }[] = [
    { value: 'college', label: t('lessonDesign.choice.college') },
    { value: 'joint', label: t('lessonDesign.choice.joint') },
    { value: 'vocational', label: t('lessonDesign.choice.vocational') },
  ]
  const termOptions: readonly { value: TermChoice; label: string }[] = [
    { value: '1', label: t('lessonDesign.choice.term1') },
    { value: '2', label: t('lessonDesign.choice.term2') },
  ]

  return <div className="dcu-ld" ref={rootRef} data-dcu-lesson-design="">
    <style>{STYLE}</style>
    <div className="dcu-ld-head">
      <h2 className="dcu-ld-title">{t('lessonDesign.title')}</h2>
      <p className="dcu-ld-sub">{t('lessonDesign.subtitle')}</p>
    </div>

    <section className="dcu-ld-section">
      <h3 className="dcu-ld-legend">{t('lessonDesign.group.basic')}</h3>
      <div className="dcu-ld-fields">
        {textField('courseName', 1, 'lessonDesign.f.courseName', 'lessonDesign.h.courseName', 'courseName', true)}
        {textField('teacherName', 2, 'lessonDesign.f.teacherName', 'lessonDesign.h.teacherName', 'teacherName', true)}
        {textField('classes', 3, 'lessonDesign.f.classes', 'lessonDesign.h.classes', 'classes', true)}
        {textField('majors', 4, 'lessonDesign.f.majors', 'lessonDesign.h.majors', 'majors', true)}
        <div data-dcu-ld-field="writeDate">
          <Field index={5} label={t('lessonDesign.f.writeDate')} hint={t('lessonDesign.h.writeDate')} error={issueFor('writeDate')} required>
            <div className="dcu-ld-row">
              <Choices name="writeDateMode" label={t('lessonDesign.f.writeDate')} value={draft.writeDateMode} options={writeDateOptions}
                onChange={next => { patch('writeDateMode', next) }} />
              {draft.writeDateMode === 'custom' && <input
                id="dcu-ld-writeDate"
                className="dcu-ld-input dcu-ld-num"
                type="date"
                value={draft.writeDate}
                data-invalid={issueFor('writeDate') !== undefined}
                aria-label={t('lessonDesign.f.writeDate')}
                onChange={event => { patch('writeDate', event.target.value) }}
              />}
              {writeDate !== undefined && <span className="dcu-ld-inline">{formatChineseDate(writeDate)}</span>}
            </div>
          </Field>
        </div>
        {textField('academicYear', 14, 'lessonDesign.f.academicYear', 'lessonDesign.h.academicYear', 'academicYear', true, 'lessonDesign.p.academicYear')}
        <div data-dcu-ld-field="semester">
          <Field index={15} label={t('lessonDesign.f.semester')} hint={t('lessonDesign.h.semester')}>
            <Choices name="semester" label={t('lessonDesign.f.semester')} value={draft.term} options={termOptions}
              onChange={next => { patch('term', next) }} />
          </Field>
        </div>
      </div>
    </section>

    <section className="dcu-ld-section">
      <h3 className="dcu-ld-legend">{t('lessonDesign.group.plan')}</h3>
      <div className="dcu-ld-fields">
        <div data-dcu-ld-field="totalWeeks">
          <Field index={6} label={t('lessonDesign.f.totalWeeks')} hint={t('lessonDesign.h.totalWeeks')} error={issueFor('totalWeeks')} required>
            <div className="dcu-ld-row">
              <Choices name="totalWeeks" label={t('lessonDesign.f.totalWeeks')} value={draft.totalWeeksChoice} options={weeksOptions}
                onChange={next => { patch('totalWeeksChoice', next) }} />
              {draft.totalWeeksChoice === 'custom' && <>
                <input
                  className="dcu-ld-input dcu-ld-num"
                  inputMode="numeric"
                  value={draft.totalWeeksCustom}
                  data-invalid={issueFor('totalWeeks') !== undefined}
                  aria-label={t('lessonDesign.f.totalWeeks')}
                  onChange={event => { patch('totalWeeksCustom', event.target.value) }}
                />
                <span className="dcu-ld-unit">{t('lessonDesign.unit.weeks')}</span>
              </>}
            </div>
          </Field>
        </div>
        <div data-dcu-ld-field="sessionsPerWeek">
          <Field index={7} label={t('lessonDesign.f.sessionsPerWeek')} hint={t('lessonDesign.h.sessionsPerWeek')} error={issueFor('sessionsPerWeek')} required>
            <div className="dcu-ld-row">
              <Choices name="sessionsPerWeek" label={t('lessonDesign.f.sessionsPerWeek')} value={draft.sessionsPerWeekChoice} options={sessionsOptions}
                onChange={next => { patch('sessionsPerWeekChoice', next) }} />
              {draft.sessionsPerWeekChoice === 'custom' && <>
                <input
                  className="dcu-ld-input dcu-ld-num"
                  inputMode="numeric"
                  value={draft.sessionsPerWeekCustom}
                  data-invalid={issueFor('sessionsPerWeek') !== undefined}
                  aria-label={t('lessonDesign.f.sessionsPerWeek')}
                  onChange={event => { patch('sessionsPerWeekCustom', event.target.value) }}
                />
                <span className="dcu-ld-unit">{t('lessonDesign.unit.times')}</span>
              </>}
            </div>
          </Field>
        </div>
        <div data-dcu-ld-field="hoursPerSession">
          <Field index={8} label={t('lessonDesign.f.hoursPerSession')} hint={t('lessonDesign.h.hoursPerSession')} error={issueFor('hoursPerSession')} required>
            <div className="dcu-ld-row">
              <Choices name="hoursPerSession" label={t('lessonDesign.f.hoursPerSession')} value={draft.hoursPerSessionChoice} options={hoursOptions}
                onChange={next => { patch('hoursPerSessionChoice', next) }} />
              {draft.hoursPerSessionChoice === 'custom' && <>
                <input
                  className="dcu-ld-input dcu-ld-num"
                  inputMode="numeric"
                  value={draft.hoursPerSessionCustom}
                  data-invalid={issueFor('hoursPerSession') !== undefined}
                  aria-label={t('lessonDesign.f.hoursPerSession')}
                  onChange={event => { patch('hoursPerSessionCustom', event.target.value) }}
                />
                <span className="dcu-ld-unit">{t('lessonDesign.unit.hours')}</span>
              </>}
              {totalHours !== undefined && <span className="dcu-ld-inline" data-dcu-ld-total-hours="">{t('lessonDesign.totalHours').replace('{count}', String(totalHours))}</span>}
            </div>
          </Field>
        </div>
        {textField('location', 9, 'lessonDesign.f.location', 'lessonDesign.h.location', 'location', false, 'lessonDesign.p.location')}
      </div>
    </section>

    <section className="dcu-ld-section">
      <h3 className="dcu-ld-legend">{t('lessonDesign.group.students')}</h3>
      <div className="dcu-ld-fields">
        {areaField('prerequisite', 10, 'lessonDesign.f.prerequisite', 'lessonDesign.h.prerequisite', 'prerequisite')}
        <div data-dcu-ld-field="studentLevel">
          <Field index={11} label={t('lessonDesign.f.studentLevel')} hint={t('lessonDesign.h.studentLevel')}>
            <Choices name="studentLevel" label={t('lessonDesign.f.studentLevel')} value={draft.studentLevel} options={levelOptions}
              onChange={next => { patch('studentLevel', next) }} />
          </Field>
        </div>
        {areaField('studentProfile', 12, 'lessonDesign.f.studentProfile', 'lessonDesign.h.studentProfile', 'studentProfile', true)}
      </div>
    </section>

    <section className="dcu-ld-section">
      <h3 className="dcu-ld-legend">{t('lessonDesign.group.content')}</h3>
      <div className="dcu-ld-fields">
        {areaField('chapters', 13, 'lessonDesign.f.chapters', 'lessonDesign.h.chapters', 'chapters', true)}
      </div>
    </section>

    <div className="dcu-ld-foot">
      <button type="button" className="dcu-ld-primary" disabled={busy} onClick={submit} data-dcu-ld-submit="">
        {busy ? t('lessonDesign.submitting') : t('lessonDesign.submit')}
      </button>
      <button type="button" className="dcu-ld-ghost" disabled={busy} onClick={reset} data-dcu-ld-reset="">
        {t('lessonDesign.reset')}
      </button>
      {status !== undefined && <span className="dcu-ld-status" data-tone={status.tone} role={status.tone === 'error' ? 'alert' : 'status'}>
        <span className="dcu-ld-dot" aria-hidden="true" />{status.text}
      </span>}
      {status === undefined && <span className="dcu-ld-saved">{t('lessonDesign.autosave')}</span>}
    </div>
  </div>
}
