/**
 * 学生资料。
 *
 * 两个选项卡：
 *   「易班采集数据」—— 读学校易班学工系统。学院 → 专业 → 班级三级必选，
 *                      一次拉完整个班（需求：一次只显示一个班），
 *                      支持按姓名/学号本地搜索，点某个人开详情。
 *   「本地自建数据」—— 自己维护的一份学生资料，存在本机，可增删改、批量导入。
 *
 * 为什么本地那份要单独做：学校的学工系统不好用，老师需要一份
 * 自己说了算、能随时编辑的数据。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { NS } from './locales.ts'
import { LOADING_STYLE, LoadingBar } from './LoadingBar.tsx'
import { YibanLoginDialog, fetchYibanStatus, type YibanLoginStatus } from './YibanLoginDialog.tsx'
import {
  YibanStudentNeedLoginError, addLocalStudent, fetchLocalStudentFields,
  fetchLocalStudents, fetchStudentClasses, fetchStudentColleges, fetchStudentDetail,
  fetchStudentList, fetchStudentMajors, importLocalStudents, removeLocalStudent,
  updateLocalStudent,
  type LocalStudent, type LocalStudentField, type StudentBrief, type StudentDetail, type StudentOption,
} from './student-source.ts'

type Tab = 'yiban' | 'local'

/**
 * 「毕业班」这个伪班级的取值。
 *
 * 用一个不可能和真实班级 id 撞车的字符串当哨兵：上游的班级 id 是 32 位十六进制，
 * 不会长成这样。选中它时，查名单只传专业、不传班级 ——
 * 实测这样能拿到该专业全部学生（含已毕业的班）。
 */
const GRADUATED_CLASS = '__graduated__'

/** 级联下拉：禁用时给出原因，别让人对着空列表猜。 */
function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <label className="dcu-sp-field">
    <span>{label}</span>
    {children}
  </label>
}

function Select({ value, options, onChange, disabled, hint }: {
  value: string
  options: readonly StudentOption[]
  onChange: (value: string) => void
  disabled?: boolean
  hint?: string
}) {
  // 值不在选项里时浏览器会回落到第一项，用空串兜底更符合「还没选」
  const safe = options.some(option => option.value === value) ? value : ''
  const placeholder = hint ?? (options.length === 0 ? '无匹配项' : '请选择')
  return <select
    value={safe}
    disabled={disabled ?? false}
    data-empty={safe === ''}
    onChange={event => onChange(event.target.value)}
  >
    <option value="">{placeholder}</option>
    {options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
  </select>
}

// ------------------------------------------------------------------ 易班采集

function YibanPanel({ t }: { t: TranslateNS<typeof NS> }) {
  const [colleges, setColleges] = useState<StudentOption[]>([])
  const [majors, setMajors] = useState<StudentOption[]>([])
  const [classes, setClasses] = useState<StudentOption[]>([])
  const [college, setCollege] = useState('')
  const [major, setMajor] = useState('')
  const [className, setClassName] = useState('')
  const [students, setStudents] = useState<StudentBrief[]>([])
  const [listState, setListState] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle')
  const [listError, setListError] = useState('')
  const [needLogin, setNeedLogin] = useState(false)
  /**
   * 登录框是否打开。
   *
   * 需求：**未登录时直接弹登录框**，不要在界面上写一段文字让用户自己找路。
   * 用户关掉弹框后，可以用筛选区右上角的「登录易班」再打开。
   */
  const [loginOpen, setLoginOpen] = useState(false)
  /** 已保存的易班账号信息，用于预填与「已保存密码」判断。 */
  const [loginStatus, setLoginStatus] = useState<YibanLoginStatus | undefined>(undefined)
  /** 姓名/学号本地搜索：整个班已在内存里，边输边筛。 */
  const [query, setQuery] = useState('')
  /** 正在看详情的学生 id；空串表示没打开。 */
  const [detailId, setDetailId] = useState('')
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  /** 拉学院（登录成功后也会重跑一次）。 */
  const loadColleges = useCallback(async () => {
    try {
      const next = await fetchStudentColleges()
      if (!alive.current) return
      setColleges(next)
      setNeedLogin(false)
    } catch (cause) {
      if (!alive.current) return
      if (cause instanceof YibanStudentNeedLoginError) {
        setNeedLogin(true)
        setLoginOpen(true)
      }
    }
  }, [])

  /*
   * 首屏：先看易班登录状态。
   *
   *   已登录（或已保存密码、能自动登录）→ 直接拉学院
   *   未登录 → **立刻弹登录框**
   *
   * 拿状态本身失败（比如接口不通）就当未登录处理，同样弹框，
   * 让用户有一次显式登录的机会，比干等着强。
   */
  useEffect(() => {
    void (async () => {
      let status: YibanLoginStatus | undefined
      try {
        status = await fetchYibanStatus()
        if (!alive.current) return
        setLoginStatus(status)
      } catch {
        if (!alive.current) return
        setLoginOpen(true)
        return
      }
      if (!status.loggedIn) {
        setLoginOpen(true)
        return
      }
      await loadColleges()
    })()
  }, [loadColleges])

  // 学院 → 专业
  useEffect(() => {
    if (college === '') { setMajors([]); return }
    void (async () => {
      try {
        const next = await fetchStudentMajors(college)
        if (!alive.current) return
        setMajors(next)
        setNeedLogin(false)
      } catch (cause) {
        if (!alive.current) return
        if (cause instanceof YibanStudentNeedLoginError) { setNeedLogin(true); setLoginOpen(true) }
        setMajors([])
      }
    })()
  }, [college])

  /*
   * 专业 → 班级。
   *
   * **特殊处理「有专业、没班级」**：上游班级接口不返回毕业班，所以有些专业
   * 一个班都列不出来（实测电子商务专业 0 个班，但只按专业查能查到 45 人，
   * 里面是「电商高23班」这种已经毕业的班）。
   *
   * 这时补一个名为「毕业班」的选项，选它就用**只传专业、不传班级**的方式
   * 查出该专业的全部学生。否则这些学生在这里根本看不到。
   */
  useEffect(() => {
    if (major === '') { setClasses([]); return }
    void (async () => {
      try {
        const next = await fetchStudentClasses(major)
        if (!alive.current) return
        setClasses(next.length > 0 ? next : [{ value: GRADUATED_CLASS, label: t('student.graduatedClass') }])
        setNeedLogin(false)
      } catch (cause) {
        if (!alive.current) return
        if (cause instanceof YibanStudentNeedLoginError) { setNeedLogin(true); setLoginOpen(true) }
        setClasses([])
      }
    })()
  }, [major, t])

  /**
   * 拉学生。
   *
   * `exact` 有值时走「精确查人」：上游同一接口接受学号/姓名/身份证，
   * 任一条件即可跨班级命中，此时不必先选完三级。
   */
  const loadStudents = useCallback(async (
    nextCollege: string,
    nextMajor: string,
    nextClass: string,
    exact?: { studentNo?: string; name?: string; idCard?: string },
  ) => {
    setListState('loading')
    setListError('')
    try {
      const next = await fetchStudentList({
        college: nextCollege,
        major: nextMajor,
        /*
         * 选了「毕业班」就把班级置空：上游班级接口不返回毕业班，
         * 只传专业反而能查出该专业全部学生（实测电子商务 → 45 人）。
         */
        className: nextClass === GRADUATED_CLASS ? '' : nextClass,
        ...exact,
      })
      if (!alive.current) return
      setStudents(next)
      setListState('ready')
      setNeedLogin(false)
    } catch (cause) {
      if (!alive.current) return
      if (cause instanceof YibanStudentNeedLoginError) {
        setNeedLogin(true)
        setLoginOpen(true)
      } else {
        setListError(cause instanceof Error ? cause.message : '学生名单加载失败。')
      }
      setStudents([])
      setListState('error')
    }
  }, [])

  // 班级变了就自动拉 —— 只显示一个班，不用再点「查询」
  useEffect(() => {
    if (className === '') { setStudents([]); setListState('idle'); return }
    void loadStudents(college, major, className)
  }, [className, college, major, loadStudents])

  /**
   * 精确查人：三个输入各管一种，填任一个就能跨班查。
   *
   * 上游其实支持把三者同时传，但同时传会互相收窄，反而不如一次填一个直观。
   * 界面上用「最后一次修改的那个生效」，其余两个清空，避免用户困惑。
   */
  const [exact, setExact] = useState<{ studentNo: string; name: string; idCard: string }>(
    { studentNo: '', name: '', idCard: '' })
  const hasExact = exact.studentNo !== '' || exact.name !== '' || exact.idCard !== ''
  /** 当前列表是「精确查询」的结果（而不是某个班的名单）。 */
  const [exactActive, setExactActive] = useState(false)

  /** 改其中一个精确条件：清掉另外两个，避免多条件互相打架。 */
  const setExactField = (key: keyof typeof exact, value: string): void => {
    setExact({ studentNo: '', name: '', idCard: '', [key]: value })
  }

  /** 提交精确查询。 */
  const runExact = useCallback(() => {
    if (!hasExact) return
    setExactActive(true)
    void loadStudents(college, major, className, exact)
  }, [college, major, className, exact, hasExact, loadStudents])

  /** 清掉精确条件，回到「按班级列」的视图。 */
  const clearExact = (): void => {
    setExact({ studentNo: '', name: '', idCard: '' })
    setExactActive(false)
    if (className !== '') void loadStudents(college, major, className)
    else { setStudents([]); setListState('idle') }
  }

  const visible = useMemo(() => {
    const keyword = query.trim()
    if (keyword === '') return students
    /*
     * 上游名单接口只回 id + 姓名（title），不带学号和身份证，
     * 所以这里的本地筛选只能按姓名。学号/身份证是**服务端精确查询**
     * （见上方三个输入框），不是本地过滤。
     */
    return students.filter(item => item.name.includes(keyword))
  }, [students, query])

  const currentClassName = classes.find(item => item.value === className)?.label ?? ''

  return <>
    {/*
      未登录时**不再用文字提示**，而是直接弹易班登录框（需求）。
      弹框由下面的 `needLogin &&` 渲染，这里只保留一个可点的状态条，
      方便用户手动关掉弹框后再打开。
    */}

    <div className="dcu-sp-filters" data-dcu-sp-filters="">
      <Field label={t('student.college')}>
        <Select value={college} options={colleges}
          onChange={value => { setCollege(value); setMajor(''); setClassName(''); setQuery('') }} />
      </Field>
      <Field label={t('student.major')}>
        <Select value={major} options={majors}
          disabled={college === ''}
          hint={college === '' ? t('student.pickUpperFirst') : undefined}
          onChange={value => { setMajor(value); setClassName(''); setQuery('') }} />
      </Field>
      <Field label={t('student.class')}>
        <Select value={className} options={classes}
          disabled={major === ''}
          hint={major === '' ? t('student.pickUpperFirst') : undefined}
          onChange={value => { setClassName(value); setQuery('') }} />
      </Field>
      {/*
        精确查人：学号 / 姓名 / 身份证各一个框，填任一个点「查询」即可跨班查。
        这三个是上游同一接口的精确条件，不必先选完三级。
      */}
      <Field label={t('student.studentNo')}>
        <input value={exact.studentNo} data-dcu-sp-studentno="" placeholder={t('student.exactHint')}
          onChange={event => setExactField('studentNo', event.target.value)}
          onKeyDown={event => { if (event.key === 'Enter') runExact() }} />
      </Field>
      <Field label={t('student.name')}>
        <input value={exact.name} data-dcu-sp-name="" placeholder={t('student.exactHint')}
          onChange={event => setExactField('name', event.target.value)}
          onKeyDown={event => { if (event.key === 'Enter') runExact() }} />
      </Field>
      <Field label={t('student.idCard')}>
        <input value={exact.idCard} data-dcu-sp-idcard="" placeholder={t('student.exactHint')}
          onChange={event => setExactField('idCard', event.target.value)}
          onKeyDown={event => { if (event.key === 'Enter') runExact() }} />
      </Field>
      <div className="dcu-sp-actions-row">
        <button type="button" className="dcu-ttv-apply" data-dcu-sp-exact-search=""
          disabled={!hasExact} onClick={runExact}>{t('student.doSearch')}</button>
        {hasExact && <button type="button" className="dcu-ttv-reload"
          onClick={clearExact}>{t('student.clearSearch')}</button>}
        {/* 未登录时自动弹框；这里再给一个手动入口，关掉弹框后也能回来 */}
        {needLogin && <button type="button" className="dcu-ttv-reload" data-dcu-sp-login=""
          onClick={() => setLoginOpen(true)}>{t('student.loginYiban')}</button>}
      </div>
      {/*
        班级内的快速筛选：列表已在内存里，边输边筛，不打接口。
      */}
      <Field label={t('student.filterInList')}>
        <input value={query} data-dcu-sp-search="" placeholder={t('student.filterHint')}
          onChange={event => setQuery(event.target.value)} />
      </Field>
    </div>

    {listState === 'loading' && <LoadingBar testId="student-list" label={t('student.loadingStudents')} />}

    {/**
       * 三种显示状态：
       *   ① 还没选班级、也没做精确查询 → 提示先选班级
       *   ② 选了班级 → 列该班
       *   ③ 做了精确查询 → 列查询结果（可能跨班），不看是否选了班级
       */}
    {className === '' && !exactActive && listState !== 'loading' && <p className="dcu-sp-idle" data-dcu-sp-idle="">
      {t('student.pickClassFirst')}
    </p>}

    {(className !== '' || exactActive) && listState === 'ready' && <div className="dcu-sp-summary" data-dcu-sp-summary="">
      {exactActive
        ? <span>{t('student.exactResult')}</span>
        : currentClassName !== '' ? <span>{currentClassName}</span> : null}
      <span>{t('student.countOf').replace('{total}', String(students.length)).replace('{shown}', String(visible.length))}</span>
    </div>}

    {listError !== '' && <p className="dcu-sp-error" role="alert" data-dcu-sp-error="">{listError}</p>}

    {(className !== '' || exactActive) && listState === 'ready' && visible.length > 0 && <div className="dcu-sp-table-wrap">
      <table className="dcu-sp-table" data-dcu-sp-table="">
        <thead><tr>
          <th>{t('student.colIndex')}</th>
          <th>{t('student.colName')}</th>
          <th>{t('student.colAction')}</th>
        </tr></thead>
        <tbody>
          {visible.map((item, index) => <tr key={item.id} data-dcu-sp-student={item.id}>
            <td className="dcu-sp-num">{index + 1}</td>
            <td>{item.name}</td>
            <td><button type="button" className="dcu-sp-link"
              onClick={() => setDetailId(item.id)}>{t('student.viewDetail')}</button></td>
          </tr>)}
        </tbody>
      </table>
    </div>}

    {className !== '' && listState === 'ready' && students.length > 0 && visible.length === 0 && <p className="dcu-sp-idle">
      {t('student.noMatch')}
    </p>}

    {detailId !== '' && <StudentDetailDialog t={t} id={detailId} onClose={() => setDetailId('')} />}

    {/*
      易班登录框：未登录时自动弹出（需求），关掉后可用筛选区右侧「登录易班」再打开。
      登录成功后重新拉学院，并把 needLogin 清掉。
    */}
    {loginOpen && <YibanLoginDialog
      t={t}
      initialUsername={loginStatus?.username ?? ''}
      hasSavedPassword={loginStatus?.hasSavedPassword === true}
      onClose={() => setLoginOpen(false)}
      onSuccess={() => {
        setLoginOpen(false)
        setNeedLogin(false)
        void loadColleges()
        void fetchYibanStatus().then(setLoginStatus).catch(() => { /* 状态拿不到不影响使用 */ })
      }}
    />}
  </>
}

/** 学生详情弹窗：按分组展示有值的字段。 */
function StudentDetailDialog({ t, id, onClose }: {
  t: TranslateNS<typeof NS>
  id: string
  onClose: () => void
}) {
  const [detail, setDetail] = useState<StudentDetail | undefined>(undefined)
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading')
  /**
   * 照片加载失败标记。
   *
   * 实测有些学生的照片文件是**空的（200 但 0 字节）**，浏览器会触发 onError。
   * 那时候要回到「暂无照片」的占位，而不是留一个空白破图。
   */
  const [photoBroken, setPhotoBroken] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let mounted = true
    void (async () => {
      try {
        const next = await fetchStudentDetail(id)
        if (!mounted) return
        setDetail(next)
        setState('ready')
      } catch (cause) {
        if (!mounted) return
        setError(cause instanceof Error ? cause.message : '详情加载失败。')
        setState('error')
      }
    })()
    return () => { mounted = false }
  }, [id])

  // Esc 关闭
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => { if (event.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('keydown', onKey) }
  }, [onClose])

  return <div className="dcu-exp-mask" role="dialog" aria-modal="true"
    aria-label={t('student.detailTitle')} data-dcu-sp-detail="">
    <div className="dcu-exp-panel dcu-sp-detail-panel">
      <div className="dcu-exp-head">
        <strong>{detail?.name ?? t('student.detailTitle')}</strong>
        <button type="button" className="dcu-exp-close" onClick={onClose}
          aria-label={t('student.close')}>×</button>
      </div>
      <div className="dcu-sp-detail-body">
        {state === 'loading' && <LoadingBar testId="student-detail" label={t('student.loadingDetail')} />}
        {state === 'error' && <p className="dcu-sp-error" role="alert">{error}</p>}
        {state === 'ready' && detail !== undefined && <>
          {/*
            照片：有就显示，没有就显示占位。
            上游 `xjimg` 为空说明学校没采集，不是我们取不到 ——
            实测当前账号能看到的 2026 级学生全都没照片。
            加载失败（比如后台目录不对外）也回落到占位，不留破图。
          */}
          <div className="dcu-sp-photo-row">
            {detail.photoUrl === '' || photoBroken
              ? <div className="dcu-sp-photo dcu-sp-photo-empty" data-dcu-sp-photo={photoBroken ? 'failed' : 'none'}>
                <span>{t('student.noPhoto')}</span>
              </div>
              : <img className="dcu-sp-photo" src={detail.photoUrl} alt={detail.name}
                loading="lazy" data-dcu-sp-photo="url"
                /* 空文件/404 都会走这里：切回占位，不留破图 */
                onError={() => setPhotoBroken(true)} />}
            <strong className="dcu-sp-photo-name">{detail.name}</strong>
          </div>
          {detail.groups.length === 0 && <p className="dcu-sp-idle">{t('student.noDetail')}</p>}
          {detail.groups.map(group => <section key={group.title} className="dcu-sp-group">
            <h4>{group.title}</h4>
            <dl>
              {group.fields.map(field => <div key={field.label} className="dcu-sp-row">
                <dt>{field.label}</dt>
                <dd>{field.value}</dd>
              </div>)}
            </dl>
          </section>)}
          {detail.familyMembers.length > 0 && <section className="dcu-sp-group">
            <h4>{t('student.familyMembers')}</h4>
            <ul className="dcu-sp-members">
              {detail.familyMembers.map((member, index) => <li key={index}>{member.value}</li>)}
            </ul>
          </section>}
        </>}
      </div>
    </div>
  </div>
}

// ------------------------------------------------------------------ 本地自建

const EMPTY_FORM: Record<string, string> = {}

function LocalPanel({ t }: { t: TranslateNS<typeof NS> }) {
  const [fields, setFields] = useState<LocalStudentField[]>([])
  const [students, setStudents] = useState<LocalStudent[]>([])
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  /** 正在编辑的表单；undefined 表示没打开。空对象 = 新增。 */
  const [editing, setEditing] = useState<Record<string, string> | undefined>(undefined)
  const [editingId, setEditingId] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  const reload = useCallback(async () => {
    try {
      const [nextFields, nextStudents] = await Promise.all([fetchLocalStudentFields(), fetchLocalStudents()])
      if (!alive.current) return
      setFields(nextFields)
      setStudents(nextStudents)
      setState('ready')
      setError('')
    } catch (cause) {
      if (!alive.current) return
      setError(cause instanceof Error ? cause.message : '本地数据加载失败。')
      setState('error')
    }
  }, [])

  useEffect(() => { void reload() }, [reload])

  const visible = useMemo(() => {
    const keyword = query.trim()
    if (keyword === '') return students
    return students.filter(item =>
      item.name.includes(keyword)
      || (item.studentNo ?? '').includes(keyword)
      || (item.className ?? '').includes(keyword))
  }, [students, query])

  const startAdd = (): void => { setEditing({ ...EMPTY_FORM }); setEditingId(''); setNotice('') }
  const startEdit = (student: LocalStudent): void => {
    const form: Record<string, string> = {}
    for (const field of fields) form[field.key] = student[field.key] ?? ''
    setEditing(form)
    setEditingId(student.id)
    setNotice('')
  }

  const save = async (): Promise<void> => {
    if (editing === undefined) return
    setBusy(true)
    setNotice('')
    try {
      const next = editingId === ''
        ? await addLocalStudent(editing)
        : await updateLocalStudent(editingId, editing)
      if (!alive.current) return
      setStudents(next)
      setEditing(undefined)
      setEditingId('')
      setNotice(t('student.saved'))
    } catch (cause) {
      if (!alive.current) return
      setError(cause instanceof Error ? cause.message : '保存失败。')
    } finally {
      if (alive.current) setBusy(false)
    }
  }

  const remove = async (student: LocalStudent): Promise<void> => {
    setBusy(true)
    try {
      const next = await removeLocalStudent(student.id)
      if (!alive.current) return
      setStudents(next)
      setNotice(t('student.removed').replace('{name}', student.name))
    } catch (cause) {
      if (!alive.current) return
      setError(cause instanceof Error ? cause.message : '删除失败。')
    } finally {
      if (alive.current) setBusy(false)
    }
  }

  /** 导入：读一个 .csv 文本文件，交给 Host 解析。 */
  const importFile = async (file: File): Promise<void> => {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const csv = await file.text()
      const result = await importLocalStudents({ csv })
      if (!alive.current) return
      setStudents(result.students)
      setNotice(t('student.imported')
        .replace('{added}', String(result.added))
        .replace('{skipped}', String(result.skipped)))
    } catch (cause) {
      if (!alive.current) return
      setError(cause instanceof Error ? cause.message : '导入失败。')
    } finally {
      if (alive.current) setBusy(false)
    }
  }

  return <>
    <div className="dcu-sp-toolbar" data-dcu-sp-local-toolbar="">
      <input value={query} data-dcu-sp-local-search="" placeholder={t('student.localSearchHint')}
        onChange={event => setQuery(event.target.value)} />
      <button type="button" className="dcu-ttv-apply" onClick={startAdd}
        disabled={busy}>{t('student.add')}</button>
      <label className="dcu-sp-import">
        <input type="file" accept=".csv,text/csv" data-dcu-sp-import=""
          onChange={event => {
            const file = event.target.files?.[0]
            if (file !== undefined) void importFile(file)
            event.target.value = ''
          }} />
        <span>{t('student.import')}</span>
      </label>
      <button type="button" className="dcu-ttv-reload" onClick={() => { void reload() }}
        disabled={busy}>{t('student.reload')}</button>
    </div>

    <p className="dcu-sp-hint" data-dcu-sp-local-hint="">{t('student.localHint')}</p>

    {notice !== '' && <p className="dcu-sp-notice-line" data-dcu-sp-notice="">{notice}</p>}
    {error !== '' && <p className="dcu-sp-error" role="alert" data-dcu-sp-error="">{error}</p>}
    {state === 'loading' && <LoadingBar testId="student-local" label={t('student.loadingLocal')} />}

    {editing !== undefined && <div className="dcu-sp-editor" data-dcu-sp-editor="">
      <div className="dcu-sp-editor-grid">
        {fields.map(field => <Field key={field.key} label={field.label + (field.required ? ' *' : '')}>
          <input value={editing[field.key] ?? ''}
            onChange={event => setEditing(prev => ({ ...(prev ?? {}), [field.key]: event.target.value }))} />
        </Field>)}
      </div>
      <div className="dcu-sp-editor-actions">
        <button type="button" className="dcu-ttv-apply" onClick={() => { void save() }}
          disabled={busy}>{(editingId === '' ? t('student.create') : t('student.save'))}</button>
        <button type="button" className="dcu-ttv-reload"
          onClick={() => { setEditing(undefined); setEditingId('') }}
          disabled={busy}>{t('student.cancel')}</button>
      </div>
    </div>}

    {state === 'ready' && students.length === 0 && <p className="dcu-sp-idle" data-dcu-sp-local-empty="">
      {t('student.localEmpty')}
    </p>}

    {state === 'ready' && students.length > 0 && <div className="dcu-sp-table-wrap">
      <table className="dcu-sp-table" data-dcu-sp-local-table="">
        <thead><tr>
          {fields.map(field => <th key={field.key}>{field.label}</th>)}
          <th>{t('student.colAction')}</th>
        </tr></thead>
        <tbody>
          {visible.map(student => <tr key={student.id} data-dcu-sp-local-id={student.id}>
            {fields.map(field => <td key={field.key}>{student[field.key] ?? ''}</td>)}
            <td className="dcu-sp-actions">
              <button type="button" className="dcu-sp-link"
                onClick={() => startEdit(student)}>{t('student.edit')}</button>
              <button type="button" className="dcu-sp-link dcu-sp-danger"
                onClick={() => { void remove(student) }}
                disabled={busy}>{t('student.delete')}</button>
            </td>
          </tr>)}
        </tbody>
      </table>
    </div>}

    {state === 'ready' && students.length > 0 && visible.length === 0 && <p className="dcu-sp-idle">
      {t('student.noMatch')}
    </p>}
  </>
}

// ------------------------------------------------------------------ 外层

export function StudentProfileView({ t }: { t: TranslateNS<typeof NS> }) {
  const [tab, setTab] = useState<Tab>('yiban')
  return <div className="dcu-sp-page" data-dcu-sp-page="">
    <style>{EXPORT_STYLE}{LOADING_STYLE}{SP_STYLE}</style>
    <div className="dcu-sp-tabs" role="tablist" data-dcu-sp-tabs="">
      <button type="button" role="tab" aria-selected={tab === 'yiban'}
        data-dcu-sp-tab="yiban" data-active={tab === 'yiban'}
        onClick={() => setTab('yiban')}>{t('student.tabYiban')}</button>
      <button type="button" role="tab" aria-selected={tab === 'local'}
        data-dcu-sp-tab="local" data-active={tab === 'local'}
        onClick={() => setTab('local')}>{t('student.tabLocal')}</button>
    </div>
    {/* 两个面板都常驻，切回来不用重新拉数据 */}
    <div className="dcu-sp-panel" hidden={tab !== 'yiban'} data-dcu-sp-panel="yiban">
      <YibanPanel t={t} />
    </div>
    <div className="dcu-sp-panel" hidden={tab !== 'local'} data-dcu-sp-panel="local">
      <LocalPanel t={t} />
    </div>
  </div>
}

/** 弹窗样式复用导出对话框的 `dcu-exp-*`，这里只补本页面自己的。 */
const EXPORT_STYLE = `
.dcu-exp-mask{position:fixed;inset:0;z-index:1200;display:grid;place-items:center;padding:24px;background:rgba(12,20,16,.42);-webkit-backdrop-filter:blur(2px);backdrop-filter:blur(2px)}
.dcu-exp-panel{width:min(720px,100%);max-height:86vh;display:flex;flex-direction:column;border-radius:14px;background:var(--dsw-alias-bg-base,#fff);box-shadow:0 24px 64px rgba(16,24,20,.28);overflow:hidden}
.dcu-exp-head{display:flex;align-items:center;gap:8px;padding:12px 14px;border-bottom:1px solid rgba(0,0,0,.08)}
.dcu-exp-head strong{flex:1;min-width:0;font-size:14px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dcu-exp-close{appearance:none;display:grid;place-items:center;width:26px;height:26px;flex:none;padding:0;border:0;border-radius:7px;background:transparent;color:inherit;font-size:18px;line-height:1;cursor:pointer}
.dcu-exp-close:hover{background:rgba(0,0,0,.06)}
`

const SP_STYLE = `
.dcu-sp-page{display:flex;flex-direction:column;gap:10px;min-height:0;height:100%}
/* 选项卡：下划线式，和设置页那种胶囊区分开，一眼看出是页内分区 */
.dcu-sp-tabs{display:flex;gap:4px;flex:none;border-bottom:1px solid rgba(0,0,0,.08)}
.dcu-sp-tabs button{appearance:none;font:inherit;font-size:13px;padding:8px 14px;border:0;border-bottom:2px solid transparent;background:transparent;color:var(--dcu-ttv-slot,#5b6961);cursor:pointer}
.dcu-sp-tabs button[data-active=true]{color:#15a93c;border-bottom-color:#15a93c;font-weight:600}
body[data-ds-dark-theme] .dcu-sp-tabs{border-bottom-color:rgba(255,255,255,.12)}
body[data-ds-dark-theme] .dcu-sp-tabs button[data-active=true]{color:#7fd79a;border-bottom-color:#7fd79a}
.dcu-sp-panel{display:flex;flex-direction:column;gap:10px;min-height:0;flex:1}
.dcu-sp-panel[hidden]{display:none}
.dcu-sp-filters{display:flex;align-items:flex-end;gap:8px 10px;flex-wrap:wrap;flex:none}
/* 「查询/清除」按钮与输入框底边对齐 */
.dcu-sp-actions-row{display:flex;gap:6px;align-items:center;height:28px}
.dcu-sp-field{display:flex;flex-direction:column;gap:4px;font-size:12px;color:var(--dcu-ttw-head,#41524a)}
body[data-ds-dark-theme] .dcu-sp-field{color:#c3cec7}
.dcu-sp-field select,.dcu-sp-field input{font:inherit;font-size:12.5px;height:28px;padding:0 8px;border-radius:6px;border:1px solid rgba(0,0,0,.16);background:var(--dsw-alias-bg-base,#fff);color:inherit;box-sizing:border-box;min-width:130px;max-width:200px}
body[data-ds-dark-theme] .dcu-sp-field select,body[data-ds-dark-theme] .dcu-sp-field input{border-color:rgba(255,255,255,.18);background:rgba(255,255,255,.04)}
.dcu-sp-field select:focus,.dcu-sp-field input:focus{outline:none;border-color:#15a93c;box-shadow:0 0 0 2px rgba(21,169,60,.15)}
.dcu-sp-field select:disabled{opacity:.6;cursor:not-allowed}
.dcu-sp-field select[data-empty=true]{color:var(--dcu-ttv-slot,#a8b3ad)}
.dcu-sp-summary{display:flex;gap:10px;align-items:baseline;font-size:12px;color:var(--dcu-ttv-slot,#5b6961)}
.dcu-sp-summary span:first-child{font-weight:600;color:var(--dcu-ttw-head,#41524a)}
body[data-ds-dark-theme] .dcu-sp-summary,body[data-ds-dark-theme] .dcu-sp-summary span:first-child{color:#c3cec7}
.dcu-sp-table-wrap{min-height:0;flex:1;overflow:auto;border-radius:10px;border:1px solid rgba(0,0,0,.08)}
body[data-ds-dark-theme] .dcu-sp-table-wrap{border-color:rgba(255,255,255,.1)}
.dcu-sp-table{width:100%;border-collapse:collapse;font-size:12.5px}
.dcu-sp-table th{position:sticky;top:0;z-index:1;text-align:left;padding:8px 10px;font-weight:600;background:color-mix(in srgb,#15a93c 7%,#fff);color:var(--dcu-ttw-head,#41524a);white-space:nowrap}
body[data-ds-dark-theme] .dcu-sp-table th{background:rgba(21,169,60,.16);color:#c3cec7}
.dcu-sp-table td{padding:7px 10px;border-top:1px solid rgba(0,0,0,.06);vertical-align:top}
body[data-ds-dark-theme] .dcu-sp-table td{border-top-color:rgba(255,255,255,.08)}
.dcu-sp-table tbody tr:hover{background:rgba(21,169,60,.06)}
.dcu-sp-num{color:var(--dcu-ttv-slot,#9aa0a1);width:44px}
.dcu-sp-link{appearance:none;font:inherit;font-size:12px;padding:1px 6px;border:0;border-radius:4px;background:transparent;color:#15a93c;cursor:pointer}
.dcu-sp-link:hover{background:rgba(21,169,60,.1)}
.dcu-sp-link:disabled{opacity:.5;cursor:not-allowed}
.dcu-sp-danger{color:#d9534f}
.dcu-sp-danger:hover{background:rgba(217,83,79,.1)}
.dcu-sp-actions{display:flex;gap:4px;white-space:nowrap}
.dcu-sp-idle{margin:0;padding:22px;text-align:center;font-size:12.5px;color:var(--dcu-ttv-slot,#5b6961)}
.dcu-sp-error{margin:0;padding:8px 12px;border-radius:8px;font-size:12px;background:rgba(217,83,79,.1);border:1px solid rgba(217,83,79,.35);color:#b0392f}
.dcu-sp-notice{display:flex;flex-direction:column;gap:2px;padding:8px 12px;border-radius:8px;font-size:12px;background:rgba(253,128,8,.1);border:1px solid rgba(253,128,8,.35);color:#a56a00}
.dcu-sp-notice strong{font-size:12.5px}
body[data-ds-dark-theme] .dcu-sp-notice{color:#f0b455}
.dcu-sp-notice-line{margin:0;padding:6px 10px;border-radius:6px;font-size:12px;background:rgba(21,169,60,.1);color:#127a2e}
body[data-ds-dark-theme] .dcu-sp-notice-line{color:#7fd79a}
.dcu-sp-hint{margin:0;font-size:11.5px;color:var(--dcu-ttv-slot,#8b9691)}
/* 本地数据工具栏 */
.dcu-sp-toolbar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;flex:none}
.dcu-sp-toolbar input[type=text],.dcu-sp-toolbar > input{font:inherit;font-size:12.5px;height:28px;padding:0 8px;border-radius:6px;border:1px solid rgba(0,0,0,.16);min-width:180px}
body[data-ds-dark-theme] .dcu-sp-toolbar > input{border-color:rgba(255,255,255,.18);background:rgba(255,255,255,.04);color:inherit}
.dcu-sp-import{position:relative;overflow:hidden;font-size:12px;padding:5px 12px;border-radius:6px;border:1px solid rgba(0,0,0,.16);cursor:pointer}
.dcu-sp-import input{position:absolute;inset:0;opacity:0;cursor:pointer}
.dcu-sp-import:hover{border-color:#15a93c;color:#127a2e}
/* 编辑器 */
.dcu-sp-editor{padding:10px 12px;border-radius:10px;border:1px solid rgba(21,169,60,.3);background:rgba(21,169,60,.04)}
.dcu-sp-editor-grid{display:flex;flex-wrap:wrap;gap:8px 10px}
.dcu-sp-editor-actions{display:flex;gap:8px;margin-top:10px}
/* 详情 */
.dcu-sp-detail-panel{width:min(760px,100%)}
.dcu-sp-detail-body{padding:10px 16px 16px;overflow:auto;min-height:0;display:flex;flex-direction:column;gap:14px}
/* 照片：左上角一张方图 + 姓名，没照片时显示占位框 */
.dcu-sp-photo-row{display:flex;align-items:center;gap:12px}
.dcu-sp-photo{width:72px;height:96px;flex:none;border-radius:8px;object-fit:cover;background:rgba(0,0,0,.05);border:1px solid rgba(0,0,0,.08)}
body[data-ds-dark-theme] .dcu-sp-photo{background:rgba(255,255,255,.06);border-color:rgba(255,255,255,.12)}
.dcu-sp-photo-empty{display:grid;place-items:center;font-size:11px;text-align:center;color:var(--dcu-ttv-slot,#9aa0a1);padding:6px}
.dcu-sp-photo-name{font-size:14px}
.dcu-sp-group h4{margin:0 0 6px;font-size:12.5px;font-weight:600;color:#127a2e}
body[data-ds-dark-theme] .dcu-sp-group h4{color:#7fd79a}
.dcu-sp-group dl{margin:0;display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:4px 14px}
.dcu-sp-row{display:flex;gap:8px;font-size:12px;line-height:18px}
.dcu-sp-row dt{flex:none;width:96px;color:var(--dcu-ttv-slot,#78857e)}
.dcu-sp-row dd{margin:0;min-width:0;word-break:break-all}
.dcu-sp-members{margin:0;padding-left:18px;font-size:12px;line-height:20px}
.dcu-ttv-apply{appearance:none;font:inherit;font-size:12.5px;height:28px;padding:0 14px;border-radius:6px;border:1px solid #15a93c;background:#15a93c;color:#fff;cursor:pointer}
.dcu-ttv-apply:hover{background:#127a2e;border-color:#127a2e}
.dcu-ttv-apply:disabled{opacity:.55;cursor:not-allowed}
.dcu-ttv-reload{appearance:none;font:inherit;font-size:12.5px;height:28px;padding:0 12px;border-radius:6px;border:1px solid rgba(0,0,0,.16);background:transparent;color:inherit;cursor:pointer}
.dcu-ttv-reload:hover{border-color:#15a93c;color:#127a2e}
.dcu-ttv-reload:disabled{opacity:.55;cursor:not-allowed}
`
