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
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { NS } from './locales.ts'
import { TIMETABLE_SHARED_STYLE } from './timetable-shared-style.ts'
import { EXPORT_STYLE } from './BatchExportDialog.tsx'
import { LoadingBar, LOADING_STYLE } from './LoadingBar.tsx'
import { openJwDialog } from './jw-guard.ts'
import { usePersistentState } from './persist-state.ts'
import {
  fetchGradeCascade, fetchGradeMeta, fetchGradesAll, fetchGradesPage, fetchRoles,
  readStoredRole, storeRole,
  EMPTY_GRADE_FILTER,
  GradesNeedCredentialsError,
  type GradeFilter, type GradeMeta, type GradeOption, type GradeRow, type JwRole,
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
  /**
   * 这一项是否必填且当前没选。
   *
   * 为 true 时下拉框会标红；配合外层的 `invalidPulse` 计数器，
   * 用户点「查询」而没填时能闪几下提示。
   */
  required?: boolean
  /** 用户点查询但被拦下的次数；每次 +1 会让必填项重新闪一次。 */
  invalidPulse?: number
}

/** 统一的下拉筛选控件。 */
function Picker({
  label, value, options, onChange, allowAll = true, disabled = false, testId,
  required = false, invalidPulse = 0,
}: PickerProps) {
  /*
   * 值不在选项里时浏览器会回落到第一个 option。
   * 「全部」是空串，正好对应「不限」；所以这里用空串兜底是安全的。
   */
  const valid = value === '' ? allowAll : options.some(option => option.value === value)
  const safe = valid ? value : ''
  /*
   * 必填未填：默认就标红（让人一眼看到还没填完），
   * 再靠 key 变化重新挂载来重放一次闪烁动画。
   *
   * 但「被禁用」时（上一级还没选）不算未填 —— 那不是用户的错，
   * 标红只会让人困惑，所以禁用时不标。
   */
  const missing = required && safe === '' && !disabled
  /*
   * 级联下拉的占位文案：
   *   - 被禁用（上一级没选）→ 「请先选上一级」，讲清为什么不能点
   *   - 可用但确实没有选项 → 「无匹配项」，别让人以为还在加载
   */
  const emptyHint = disabled
    ? '请先选上一级'
    : options.length === 0
      ? '无匹配项'
      : undefined
  return <label className="dcu-grade-field" data-required={required} data-empty={emptyHint !== undefined}>
    <span>{label}{required && <span className="dcu-grade-req">*</span>}</span>
    <select
      value={safe}
      disabled={disabled}
      data-dcu-grade-filter={testId ?? label}
      data-missing={missing}
      /* key 变化 = 重新挂载 → CSS 动画重播，实现「再闪一次」 */
      key={missing ? `missing-${invalidPulse}` : 'filled'}
      onChange={event => onChange(event.target.value)}
    >
      {emptyHint !== undefined
        ? <option value="">{emptyHint}</option>
        : <>
          {allowAll ? <option value="">全部</option> : null}
          {options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
        </>}
    </select>
  </label>
}

export function GradesView({ t }: { t: TranslateNS<typeof NS> }) {
  /*
   * 筛选条件与查询结果都做持久化（`usePersistentState`）。
   *
   * 宿主切回对话时会把工作台整棵子树卸载，再点回来是全新挂载 ——
   * 不持久化的话，用户查好的成绩一离开就没了，回来要重查（一次 13~29 秒）。
   * 这里把「填了什么条件、查出哪一页」都记住，回来直接还原。
   */
  const [filter, setFilter] = usePersistentState<GradeFilter>(
    'grades/filter', () => ({ ...EMPTY_GRADE_FILTER }))
  /** 已应用的筛选：点「查询」才从 filter 复制过来。 */
  const [applied, setApplied] = usePersistentState<GradeFilter>(
    'grades/applied', () => ({ ...EMPTY_GRADE_FILTER }))
  /*
   * 加载状态也持久化：恢复时若停在 'loading'（用户切走时正在查），
   * 就退回 'ready'（已有 rows 就照常显示）或 'idle'，
   * 避免回来看到一个永远转不完的加载态。
   */
  const [state, setState] = usePersistentState<LoadState>(
    'grades/state',
    () => 'idle' as LoadState,
  )
  const [rows, setRows] = usePersistentState<GradeRow[]>('grades/rows', [])
  /*
   * 上次是在查询途中被卸载的话，持久化下来的 state 会停在 'loading'，
   * 回来就会看到一个永远转不完的加载态。挂载后修正一次：
   * 有结果当 ready，没结果退回 idle。
   */
  useEffect(() => {
    if (state !== 'loading') return
    setState(rows.length > 0 ? 'ready' : 'idle')
    // 只在挂载时修一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const [total, setTotal] = usePersistentState('grades/total', 0)
  const [totalPage, setTotalPage] = usePersistentState('grades/totalPage', 0)
  const [pageNum, setPageNum] = usePersistentState('grades/pageNum', 1)
  const [pageSize, setPageSize] = usePersistentState<number>('grades/pageSize', PAGE_SIZE_OPTIONS[0])
  const [error, setError] = useState('')
  const [searched, setSearched] = usePersistentState('grades/searched', false)

  // 角色：优先教师角色（能查全校班级），没有才让用户挑
  const [roles, setRoles] = useState<JwRole[]>([])
  /*
   * 角色也持久化：重新挂载时如果还是空的，下面「探测角色」的 effect
   * 会重跑一遍（实测 ~6s），用户看到的就是「进度条又转了一次」。
   * 记住角色后，探测流程可以直接跳过。
   */
  const [role, setRole] = usePersistentState('grades/role', '')
  /**
   * 角色还没定下来时先别查数据，避免用错角色白跑一趟。
   *
   * **持久化**（需求）：界面没关闭、只是切走再回来时，不该重新走
   * 「判断身份 → 加载校区/学院」这一整套。有缓存就直接就绪。
   */
  const [roleReady, setRoleReady] = usePersistentState('grades/roleReady', false)
  const [roleError, setRoleError] = useState('')
  /** 没有教师角色、又有多个可选角色时，弹框让用户挑一个。 */
  const [rolePickerOpen, setRolePickerOpen] = useState(false)

  // 字典与级联
  const [meta, setMeta] = useState<GradeMeta>(EMPTY_META)
  /*
   * 学年学期下拉的选项。
   *
   * 教务字典**是降序的**（实测 51 项，`203316` 在最前、`201703` 在最后），
   * 直接照搬会让「区间」看起来上下颠倒。这里统一按 value 升序排列
   *（`202603` → `203316`），符合「从早到晚」的直觉。
   *
   * `GradeOption.value` 是 6 位「年+学期」（如 202612），
   * 直接比字符串就是时间先后，不必解析。
   */
  const termFromOptions = useMemo(
    () => [...meta.terms].sort((a, b) => a.value.localeCompare(b.value)),
    [meta.terms],
  )
  /*
   * 终止学年学期的可选范围：只保留**不早于**起始学期的那些。
   *
   * 需求：终止下拉的内容必须在起始下拉之后。
   * 这样用户不可能选出反区间 —— 反区间上游会返回空结果，
   * 而且从界面上看不出是自己填反了。
   *
   * 起始学期没选时给全量（此时无从比较，拦在这里只会让人莫名其妙）。
   */
  const termToOptions = useMemo(() => {
    if (filter.termFrom === '') return termFromOptions
    return termFromOptions.filter(option => option.value >= filter.termFrom)
  }, [termFromOptions, filter.termFrom])
  const [metaError, setMetaError] = useState('')
  /**
   * 筛选项是否还在加载。
   *
   * 进页面要串行做三件事：探测角色（~6s）→ 拉筛选字典（~2.2s）→ 拉级联（~0.5s），
   * 全程近 9 秒。之前这段时间筛选区就是一堆空下拉框，用户会以为没数据。
   * 现在用这个标记在筛选区盖一层加载遮罩，明确告诉用户「正在准备筛选条件」。
   *
   * 初值看缓存：已经探测过角色就不再进加载态（需求：界面没关闭时
   * 不该反复显示进度条）。
   */
  const [metaLoading, setMetaLoading] = useState(() => !roleReady)
  /**
   * 加载到了哪一步，用于进度条文字与进度。
   *
   *   roles   探测账号角色（最慢，实测 ~6s）
   *   filters 拉筛选字典（~2.2s）
   *   done    可以用了
   */
  const [loadingStage, setLoadingStage] = useState<'roles' | 'filters' | 'done'>(
    () => (roleReady ? 'done' : 'roles'),
  )
  /**
   * 逐级级联选项：校区 → 学院 → 年级 → 专业 → 班级。
   * 上一级没选，后面几级就是空数组，对应下拉框会被禁用。
   */
  const [cascade, setCascade] = useState<{
    colleges: GradeOption[]
    grades: GradeOption[]
    majors: GradeOption[]
    classes: GradeOption[]
  }>({ colleges: [], grades: [], majors: [], classes: [] })
  /**
   * 是否额外补出毕业班。
   *
   * 上游班级接口不返回毕业班，只能从成绩数据反推 —— 实测 12~16 秒，
   * 所以默认关着；用户勾上才付这个等待。
   */
  const [includeGraduated, setIncludeGraduated] = useState(false)
  /** 级联正在加载（补毕业班时会有明显等待，给个提示）。 */
  const [cascadeBusy, setCascadeBusy] = useState(false)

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

  /**
   * 首次进入：探测该账号有哪些角色，并决定用哪个查成绩。
   *
   * 规则（需求）：
   *   1. **一律用教师角色** —— 教师角色的班级接口能看到全校 227 个班
   *      （跨 7 个学院、含毕业班），是唯一能「查任意班级」的角色。
   *      班主任只看得到自己带的 1 个，辅导员看本院 54 个。
   *   2. **没有教师角色时弹框让用户选**（纯班主任/辅导员账号）。
   *      选完记住，下次不再弹。
   *   3. 记住的选择失效（账号角色变了）时重新判断。
   */
  useEffect(() => {
    /*
     * 已经探测过（角色和就绪标记都来自缓存）就**不再重跑**。
     *
     * 这一趟要 6 秒，界面切走再回来时重跑一遍毫无意义 ——
     * 用户看到的就是「我没关页面，为什么又在转圈」。
     * 需要重新判断时，用户点「查询」或改条件即可。
     */
    if (roleReady && role !== '') return
    void (async () => {
      try {
        const list = await fetchRoles()
        if (!alive.current) return
        setRoles(list)
        const usable = list.filter(item => item.canQueryGrades)
        /*
         * 优先教师角色。scopeNote 之类按 isTeacher 判断，
         * 所以这里不用去比 classCount（那个值依赖上游是否会变）。
         */
        const teacher = usable.find(item => item.isTeacher)
        if (teacher !== undefined) {
          setRole(teacher.code)
          setRoleReady(true)
          setLoadingStage('filters')
          return
        }
        /*
         * 没有教师角色：能查成绩的角色只有一个就直接用它（不必打扰用户），
         * 有多个才弹框让用户挑。
         */
        const stored = readStoredRole()
        const remembered = usable.find(item => item.code === stored)
        if (remembered !== undefined) {
          setRole(remembered.code)
          setRoleReady(true)
          setLoadingStage('filters')
          return
        }
        if (usable.length === 1) {
          setRole(usable[0]!.code)
          setRoleReady(true)
          setLoadingStage('filters')
          return
        }
        // 多个可选角色且没记住过 → 先不查数据，弹框等用户选
        setRolePickerOpen(true)
        setRoleReady(false)
        // 弹框本身就是要用户操作了，不需要再显示进度条
        setMetaLoading(false)
        setLoadingStage('done')
      } catch (cause) {
        if (!alive.current) return
        /*
         * 未配置教务账号密码 → **直接弹登录框**（需求），
         * 不在页面上写一行文字让用户自己找路。
         * 登录成功后由弹框回调重新走一遍探测。
         */
        if (cause instanceof GradesNeedCredentialsError) {
          openJwDialog(t('grades.needLoginHint'))
          setMetaLoading(false)
          setLoadingStage('done')
          setRoleReady(false)
          return
        }
        // 其它失败不阻断：直接用默认角色查，真不行会在查询时报错
        setRoleError(cause instanceof Error ? cause.message : '角色获取失败')
        setRole('js')
        setRoleReady(true)
        setLoadingStage('filters')
      }
    })()
  }, [])

  /** 首次加载字典。角色定下来之后才查，因为它依赖角色。 */
  useEffect(() => {
    if (!roleReady) return
    void (async () => {
      try {
        const next = await fetchGradeMeta(role)
        if (!alive.current) return
        setMeta(next)
      } catch (cause) {
        if (!alive.current) return
        setMetaError(cause instanceof Error ? cause.message : '筛选项加载失败')
      } finally {
        // 字典到位（或失败）就撤掉进度条；级联只影响专业/班级两个下拉，
        // 不值得让整个筛选区一直盖着
        if (alive.current) {
          setMetaLoading(false)
          setLoadingStage('done')
        }
      }
    })()
  }, [roleReady, role])

  /**
   * 学院/年级/专业变了就刷新专业与班级级联。
   *
   * 专业也要作为依赖：班级接口吃 `zyh_id`，选了专业之后班级列表
   * 必须跟着收窄。之前只依赖学院和年级，导致「选了专业班级不变」。
   *
   * `includeGraduated` 也在这里：勾上「含毕业班」要重新拉一次，
   * 这趟比较慢，所以由用户主动触发。
   */
  useEffect(() => {
    if (!roleReady) return
    void (async () => {
      /*
       * 整个包在 try 里：级联失败（网络、未登录、测试环境的相对 URL）
       * 都不该冒泡成未捕获异常，下拉留空即可 —— 它是可选辅助。
       */
      try {
        const next = await fetchGradeCascade({
          // 逐级级联：学院 → 年级 → 专业 → 班级（校区已移除）
          campus: filter.campus,
          college: filter.college,
          grade: filter.grade,
          // 专业留空 = 全部，此时班级列出该年级所有班
          major: filter.major,
          role,
          includeGraduated,
        })
        if (!alive.current) return
        setCascade(next)
      } catch {
        if (!alive.current) return
        setCascade({ colleges: [], grades: [], majors: [], classes: [] })
      } finally {
        if (alive.current) setCascadeBusy(false)
      }
    })()
  }, [filter.college, filter.grade, filter.major, role, roleReady, includeGraduated])

  const load = useCallback(async (nextFilter: GradeFilter, nextPage: number, nextSize: number) => {
    setState('loading')
    setError('')
    try {
      const result = await fetchGradesPage({
        filter: nextFilter,
        pageNum: nextPage,
        pageSize: nextSize,
        role,
      })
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
  }, [t, role])

  /**
   * 必选项：校区、学院、年级、专业、班级。
   *
   * 不选的话上游要扫全部数据，实测院级辅导员 60 秒超时、班主任 13~17 秒。
   * 缺哪项就在界面上标红并给出对应提示。
   */
  /**
   * 哪些必选项没填（按界面顺序）。
   *
   * **只有学院和年级是必选**（需求）：
   *   - 校区：只有本校区一个，没有区分意义，已从界面移除
   *   - 专业、班级：可以是「全部」（留空即全部）
   *   - 学院、年级：必须选，否则上游要扫全校，实测会 60 秒超时
   */
  const missingKeys = (
    [
      ['college', filter.college],
      ['grade', filter.grade],
    ] as const
  ).filter(([, value]) => value === '').map(([key]) => key)

  /**
   * 查询方式二选一（需求）：
   *
   *   A. 按「位置」查 —— **学院 + 年级必选**，专业和班级可以留空（= 全部）。
   *      适合知道学生在哪个学院/年级的情况。
   *   B. 按「人」查 —— 填学号或姓名，其它条件全不用选。
   *      适合只知道学生是谁、不知道在哪个班的情况。
   *
   * 实测（教师角色）：
   *   纯学号 XX20210273 → 2056ms / 43 条
   *   纯学号 202510856 → 696ms / 17 条
   *   姓名 + 学年学期   → 1347ms / 1 条
   *   什么都不填        → 超时（必须挡住）
   * 所以「按人查」是可行的，不该被必选项挡住。
   */
  const byPerson = filter.studentNo.trim() !== '' || filter.name.trim() !== ''
  /** 按人查时，学院/年级也可以不选。 */
  const needScope = !byPerson

  const missingScopeText = !needScope || missingKeys.length === 0
    ? ''
    : missingKeys[0] === 'college'
      ? t('grades.requireCollege')
      : missingKeys[0] === 'grade'
        ? t('grades.requireGrade')
        : missingKeys[0] === 'major'
          ? t('grades.requireMajor')
          : t('grades.requireClass')

  /*
   * 学年学期区间是**无条件必填**（需求）—— 连「按人查」也要选。
   *
   * 和上面的学院/年级不同：那两个在「按人查」时可以放宽（上游按学号
   * 查得动），而学年学期是上游的硬性入参，不传会按「全部学期」扫，
   * 既慢又容易超时。所以单独判，不受 needScope 影响。
   */
  const missingTermText = filter.termFrom === '' && filter.termTo === ''
    ? t('grades.requireTerm')
    : filter.termFrom === ''
      ? t('grades.requireTermFrom')
      : filter.termTo === ''
        ? t('grades.requireTermTo')
        : ''

  /**
   * 用户点查询被拦下的次数。
   *
   * 每点一次 +1，传给必填的下拉框当 key 的一部分 —— key 变了组件会
   * 重新挂载，CSS 动画随之重播，于是每点一次就再闪一下。
   */
  const [invalidPulse, setInvalidPulse] = useState(0)

  const submit = useCallback(() => {
    /*
     * 学年学期先查：它是无条件必填，而且不传会按「全部学期」扫全校，
     * 实测会超时。先拦这个，提示更具体。
     */
    if (missingTermText !== '') {
      setInvalidPulse(value => value + 1)
      setState('error')
      setError(missingTermText)
      return
    }
    // 缺必选项直接拦下，避免撞上 60 秒超时
    if (missingScopeText !== '') {
      // 每拦一次就让必填项再闪一下，提示「这里没填」
      setInvalidPulse(value => value + 1)
      setState('error')
      setError(missingScopeText)
      return
    }
    /*
     * 「只看已毕业」已从界面移除（需求），这里强制清掉它和毕业年份。
     * 否则持久化缓存里可能还留着旧值（用户以前勾过），
     * 界面看不到了却仍在影响查询，排查起来很费劲。
     */
    const effective: GradeFilter = { ...filter, graduated: false, graduationYear: '' }
    setApplied(effective)
    void load(effective, 1, pageSize)
  }, [filter, load, pageSize, missingScopeText, missingTermText])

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
      const result = await fetchGradesAll({ filter: applied, role })
      if (!alive.current) return
      setStatRows(result.rows)
      setStatTruncated(result.truncated)
      setStatState('ready')
    } catch {
      if (!alive.current) return
      setStatState('error')
    }
  }, [applied, role])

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
      // 班级是多选数组
      if (Array.isArray(value)) return value.length > 0
      return typeof value === 'string' && value !== ''
    })

  /** 必选项是否缺失（用于禁用查询按钮并给提示）。 */
  const missingScope = missingScopeText !== ''

  /** 顶部说明：告诉用户班级列表的范围。 */
  const currentRoleInfo = roles.find(item => item.code === role)
  const scopeNote = currentRoleInfo === undefined
    ? t('grades.scopeNote')
    : currentRoleInfo.isTeacher
      ? t('grades.scopeAllSchool').replace('{count}', String(currentRoleInfo.classCount))
      : t('grades.scopeOwnClasses')
        .replace('{count}', String(currentRoleInfo.classCount))
        .replace('{role}', currentRoleInfo.name)

  const set = <K extends keyof GradeFilter>(key: K, value: GradeFilter[K]): void => {
    setFilter(prev => ({ ...prev, [key]: value }))
  }

  return <div className="dcu-grade-page" data-dcu-grade-page="">
    <style>{TIMETABLE_SHARED_STYLE}{EXPORT_STYLE}{LOADING_STYLE}{GRADE_STYLE}</style>

    <div className="dcu-grade-card">
      <div className="dcu-grade-head">
        <strong>{t('grades.title')}</strong>
        <span className="dcu-grade-note" data-dcu-grade-scope-note="">{scopeNote}</span>
        {/*
          正常情况下会自动用教师角色（班级接口能看到全校 227 个班），
          用户根本不关心角色这回事，所以这里不放角色控件。

          只有「账号没有教师角色」时才弹框让用户挑 —— 见下方的弹框。
        */}
        {roleError !== '' && <span className="dcu-grade-metaerr" data-dcu-grade-roleerr="">{roleError}</span>}
        {metaError !== '' && <span className="dcu-grade-metaerr" data-dcu-grade-metaerr="">{metaError}</span>}
      </div>

      {/* ================= 筛选区 ================= */}
      {/*
        筛选项还在加载时显示进度条。进页面要串行探测角色 + 拉字典 + 拉级联，
        近 9 秒 —— 之前这段时间是一堆空下拉框，很容易被当成「没有数据」。
        进度条按实际阶段给文字，让用户知道卡在哪一步。
      */}
      {metaLoading && <LoadingBar
        testId="grades-filters"
        label={loadingStage === 'roles'
          ? t('grades.preparingRoles')
          : t('grades.preparingFilters')}
        progress={loadingStage === 'roles' ? 0.15 : loadingStage === 'filters' ? 0.7 : 0.9}
      />}
      <div className="dcu-grade-filters" data-dcu-grade-filters="" data-loading={metaLoading}>
        {/*
          学年学期区间：两个都必选（需求）。

          终止学期的选项要在起始学期「之后」—— 否则用户可能选出反区间，
          上游返回空结果，还看不出是自己填反了。
          `meta.terms` 的 value 是 6 位「年+学期」（如 202612），
          直接比字符串就是时间先后，不必再解析。
          起始学期没选时，终止学期给全量选项（此时还无从比较）。
        */}
        <Picker testId="termFrom" label={t('grades.filterTermFrom')} value={filter.termFrom}
          allowAll={false} required invalidPulse={invalidPulse}
          options={termFromOptions} onChange={value => {
            setFilter(prev => ({
              ...prev,
              termFrom: value,
              /*
               * 起始学期往后调之后，原来的终止学期可能就「早于起始」了。
               * 那种情况下把它清空，让用户重选 —— 留着反而会提交一个反区间。
               */
              termTo: prev.termTo !== '' && value !== '' && prev.termTo < value ? '' : prev.termTo,
            }))
          }} />
        <Picker testId="termTo" label={t('grades.filterTermTo')} value={filter.termTo}
          allowAll={false} required invalidPulse={invalidPulse}
          options={termToOptions}
          disabled={meta.terms.length === 0}
          onChange={value => set('termTo', value)} />
        {/*
          逐级级联：学院 → 年级 → 专业 → 班级。
          上一级没选，下一级就是空的并被禁用（不给「全部」）。
          改上一级会清空下面所有已选值，避免留下「不在选项里」的旧值。

          **不做校区这一级**：学校目前只有一个校区（本校区），
          上游学院接口虽然认 xqh_id，但选了也没有任何收窄效果，
          放在最前面只会多一次无意义的点击。学院直接作为第一级。
        */}
        <Picker testId="college" label={t('grades.filterCollege')} value={filter.college}
          options={cascade.colleges} required={needScope} invalidPulse={invalidPulse}
          onChange={value => {
            setFilter(prev => ({
              ...prev, college: value, grade: '', major: '', classNames: [],
            }))
          }} />
        <Picker testId="grade" label={t('grades.filterGrade')} value={filter.grade}
          options={cascade.grades} required={needScope} invalidPulse={invalidPulse}
          disabled={filter.college === ''}
          onChange={value => {
            setFilter(prev => ({
              ...prev, grade: value, major: '', classNames: [],
            }))
          }} />
        {/*
          专业：**可以选「全部」**。
          选了就按专业收窄；留空就是该年级的全部专业。
          变更时清空已选班级 —— 班列表会随专业收窄，
          留着旧班级会变成「不在选项里」的值，用户看不出为什么查不到。
        */}
        <Picker testId="major" label={t('grades.filterMajor')} value={filter.major}
          options={cascade.majors}
          disabled={filter.grade === ''}
          onChange={value => { setFilter(prev => ({ ...prev, major: value, classNames: [] })) }} />
        {/*
          班级：**也可以选「全部」**，且只依赖年级（专业留空时列出该年级所有班）。

          班级只能单选：上游 bh_id 只认单值，而每个班一次查询实测要 29 秒，
          多选就得串行查多个班（2 个班 53 秒）。
        */}
        <Picker
          testId="className"
          label={cascadeBusy ? t('grades.filterClassBusy') : t('grades.filterClass')}
          value={filter.classNames[0] ?? ''}
          options={cascade.classes}
          disabled={filter.grade === ''}
          onChange={value => set('classNames', value === '' ? [] : [value])}
        />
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
          说明两种查法。只知道学生是谁（不知道在哪个班）时，
          填学号或姓名就能查，上面那五个定位条件可以全不选。
        */}
        {byPerson && <div className="dcu-grade-modehint" data-dcu-grade-byperson="">
          {t('grades.byPersonHint')}
        </div>}

        {/* 需求：去掉「只看已毕业」及其连带的「毕业年份」。
            `graduated` / `graduationYear` 仍留在过滤器类型里（上游 sfbys
            参数还在），只是界面不再暴露 —— 永远按「全部」查。 */}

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
          {/*
            必选项没齐时按钮禁用：让「还不能查」这件事一眼可见，
            而不是等用户点了才报错。
          */}
          <button type="button" className="dcu-ttv-apply" data-dcu-grade-search=""
            disabled={missingScope}
            title={missingScope ? missingScopeText : undefined}
            onClick={submit}>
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
      {/* 必选项未齐时给出明确的下一步，而不是让用户对着灰按钮猜 */}
      {missingScope && <div className="dcu-grade-hint" data-dcu-grade-requirescope="">{missingScopeText}</div>}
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

    {/*
      角色选择弹框：只在「账号没有教师角色」时出现。

      教师角色是唯一能看到全校班级的角色（227 个班、跨 7 个学院），
      所以有它就静默用它，不打扰用户。纯班主任/辅导员账号没有教师角色，
      且可选角色不止一个时，才需要用户自己定一个。
    */}
    {rolePickerOpen && <div
      className="dcu-exp-mask"
      role="dialog"
      aria-modal="true"
      aria-label={t('grades.roleDialogTitle')}
      data-dcu-grade-roledialog=""
    >
      <div className="dcu-exp-panel" style={{ maxWidth: 420 }}>
        <div className="dcu-exp-head">
          <strong>{t('grades.roleDialogTitle')}</strong>
        </div>
        <p className="dcu-grade-statnote" style={{ margin: '4px 0 12px' }}>{t('grades.roleDialogHint')}</p>
        <div className="dcu-grade-rolelist">
          {roles.filter(item => item.canQueryGrades).map(item => <button
            key={item.code}
            type="button"
            className="dcu-ttv-apply"
            data-dcu-grade-rolepick={item.code}
            style={{ justifyContent: 'space-between', display: 'flex', width: '100%', marginBottom: 8 }}
            onClick={() => {
              setRole(item.code)
              // 记住选择，下次进来不再弹
              storeRole(item.code)
              setRolePickerOpen(false)
              setRoleReady(true)
            }}
          >
            <span>{item.name}</span>
            <span className="dcu-grade-muted">{item.classCount} {t('grades.classUnit')}</span>
          </button>)}
        </div>
      </div>
    </div>}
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
.dcu-grade-role{display:flex;align-items:center;gap:6px;font-size:11.5px;margin-left:auto;color:var(--dcu-ttw-head,#41524a)}
body[data-ds-dark-theme] .dcu-grade-role{color:#c3cec7}
.dcu-grade-role select{font:inherit;font-size:12px;height:26px;padding:0 8px;border-radius:6px;border:1px solid rgba(0,0,0,.16);background:var(--dsw-alias-bg-base,#fff);color:inherit;cursor:pointer}
.dcu-grade-role select:focus{outline:none;border-color:#15a93c;box-shadow:0 0 0 2px rgba(21,169,60,.15)}
body[data-ds-dark-theme] .dcu-grade-role select{border-color:rgba(255,255,255,.18);background:rgba(255,255,255,.04)}
.dcu-grade-filters{display:flex;align-items:flex-end;gap:8px 10px;flex-wrap:wrap;transition:opacity .18s ease}
/* 加载中把筛选区淡下去，避免用户对着空下拉框操作 */
.dcu-grade-filters[data-loading=true]{opacity:.35;pointer-events:none}
.dcu-grade-field{display:flex;flex-direction:column;gap:4px;font-size:12px;color:var(--dcu-ttw-head,#41524a)}
body[data-ds-dark-theme] .dcu-grade-field{color:#c3cec7}
.dcu-grade-field input,.dcu-grade-field select{font:inherit;font-size:12px;height:28px;padding:0 8px;border-radius:6px;border:1px solid rgba(0,0,0,.16);background:var(--dsw-alias-bg-base,#fff);color:inherit;min-width:120px;max-width:190px}
.dcu-grade-field select{max-width:210px}
/* 必填标记：小小的红星，跟在标签后面 */
.dcu-grade-req{color:#d9534f;margin-left:2px;font-weight:600}
/* 级联下拉：被禁用（上一级没选）或无匹配项时整块淡下去，明确「现在还用不了」 */
.dcu-grade-field[data-empty=true] select{color:var(--dcu-ttv-slot,#a8b3ad);font-style:italic}
.dcu-grade-field[data-empty=true]{opacity:.7}
/*
 * 必填未选：红色描边 + 短暂脉冲。
 *
 * 描边常驻（让人一眼看到还没填完），脉冲只在组件重新挂载时播一次 ——
 * 组件靠 key={invalidPulse} 重挂，所以每点一次「查询」就再闪一下。
 */
.dcu-grade-field select[data-missing=true]{
  border-color:#d9534f;
  background:rgba(217,83,79,.06);
  animation:dcu-grade-pulse .5s ease-in-out 3;
}
.dcu-grade-field select[data-missing=true]:focus{
  border-color:#d9534f;
  box-shadow:0 0 0 2px rgba(217,83,79,.2);
}
body[data-ds-dark-theme] .dcu-grade-field select[data-missing=true]{
  border-color:#f08a86;
  background:rgba(240,138,134,.1);
}
@keyframes dcu-grade-pulse{
  0%,100%{border-color:#d9534f;box-shadow:0 0 0 0 rgba(217,83,79,.45)}
  50%{border-color:#ff2d26;box-shadow:0 0 0 4px rgba(217,83,79,.28)}
}
.dcu-grade-field input:focus,.dcu-grade-field select:focus{outline:none;border-color:#15a93c;box-shadow:0 0 0 2px rgba(21,169,60,.15)}
body[data-ds-dark-theme] .dcu-grade-field input,body[data-ds-dark-theme] .dcu-grade-field select{border-color:rgba(255,255,255,.18);background:rgba(255,255,255,.04)}
.dcu-grade-size select{min-width:80px;max-width:90px}
.dcu-grade-check{display:flex;align-items:center;gap:6px;font-size:12px;height:28px;padding:0 10px;border-radius:6px;border:1px solid rgba(0,0,0,.16);cursor:pointer;user-select:none;color:var(--dcu-ttw-head,#41524a)}
body[data-ds-dark-theme] .dcu-grade-check{border-color:rgba(255,255,255,.18);color:#c3cec7}
.dcu-grade-check input{width:14px;height:14px;accent-color:#15a93c;cursor:pointer}
.dcu-grade-buttons{display:flex;gap:8px;margin-left:auto;align-items:flex-end}
.dcu-grade-hint{margin:0;padding:8px 12px;border-radius:8px;background:rgba(253,128,8,.1);border:1px solid rgba(253,128,8,.35);color:#a56a00;font-size:12px}
body[data-ds-dark-theme] .dcu-grade-hint{color:#f0b455}
/* 「按人查」提示：偏中性，说明必选项已自动放开 */
.dcu-grade-modehint{flex-basis:100%;padding:6px 10px;border-radius:6px;font-size:11.5px;background:rgba(21,169,60,.08);color:#127a2e}
body[data-ds-dark-theme] .dcu-grade-modehint{background:rgba(21,169,60,.14);color:#7fd79a}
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
