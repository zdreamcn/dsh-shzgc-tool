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
import { CODEX_UI_API_ENDPOINTS } from '../business-api.ts'
import { LOADING_STYLE, LoadingBar } from './LoadingBar.tsx'
import { TIMETABLE_SHARED_STYLE } from './timetable-shared-style.ts'
import { usePersistentState } from './persist-state.ts'
import { GROUP_OF, StudentFormPanel, type DictMap } from './StudentFormPanel.tsx'

import {
  cleanFieldValue, cleanStudentForm, STUDENT_FIELDS, STUDENT_FIELD_BY_KEY,
  type StudentFieldKey,
} from '../local-student-schema.ts'
import { checkField } from './field-check.ts'
import { DIALOG_SHARED_STYLE, Z } from './dialog-style.ts'
import { ImageLightbox } from './ImageLightbox.tsx'
import { ToastHost, useToast } from './Toast.tsx'
import { DeleteStudentDialog, DELETE_DIALOG_STYLE } from './DeleteStudentDialog.tsx'
import { CloudBanner, CLOUD_BANNER_STYLE } from './CloudBanner.tsx'
import { ExportDialog, EXPORT_DIALOG_STYLE } from './ExportDialog.tsx'
import { ImportDialog, IMPORT_DIALOG_STYLE } from './ImportDialog.tsx'
import { buildXlsxBlob } from './browser-xlsx.ts'
import { fetchYibanStatus, type YibanLoginStatus } from './YibanLoginDialog.tsx'
import { loginHubSnapshot, openLoginHub, refreshLoginStatus, useLoginHub } from './login-hub.ts'
import {
  /* 采集功能已删除（需求）：不再引入 applyCollectLocalNodes / previewCollectLocalNodes / syncStudentOwner */
  LocalFieldError, YibanStudentNeedLoginError, addLocalStudent, fetchLocalDicts, fetchLocalStudentFields,
  fetchLocalStudents, fetchStudentClasses, fetchStudentColleges, fetchStudentDetail,
  fetchStudentList, findYibanStudentId, fetchStudentMajors, fetchStudentRow, importLocalStudents, removeLocalStudent,
  updateLocalStudent,
  type LocalStudent, type LocalStudentField, type StudentDetail, type StudentFieldGroup, type StudentListRow, type StudentOption,
} from './student-source.ts'

type Tab = 'yiban' | 'cloud'

/**
 * 把文件读成 base64（不含 data: 前缀）。
 *
 * 为什么不直接用 FormData：multipart 在 DSH 的 Host 那层会挂住不返回
 *（浏览器里连请求都看不到）。走 JSON 是项目里验证过的方式。
 */
async function fileToBase64(file: File): Promise<string> {
  const buffer = await file.arrayBuffer()
  const bytes = new Uint8Array(buffer)
  /* 分块转，避免 String.fromCharCode(...大数组) 撑爆调用栈 */
  const chunk = 0x8000
  let binary = ''
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

/** 批量上传照片的结果。 */
type PhotoUploadResult = {
  total: number
  saved: number
  unmatched: { file: string; reason: string }[]
  rejected: { file: string; reason: string }[]
  items: { file: string; studentNo: string; name: string; photo: string; matchedBy: string }[]
}

/**
 * 字典节点（层级）。
 *
 * 原本从 DictManager.tsx 导入，但字典管理功能已删除，
 * 所以类型定义搬到这里 —— 学生表单和筛选都还要用。
 */
type DictNode = {
  id: string
  kind: string
  name: string
  parentId: string
  externalId?: string
  sortOrder?: number
}

/**
 * 「毕业班」这个伪班级的取值。
 *
 * 用一个不可能和真实班级 id 撞车的字符串当哨兵：上游的班级 id 是 32 位十六进制，
 * 不会长成这样。选中它时，查名单只传专业、不传班级 ——
 * 实测这样能拿到该专业全部学生（含已毕业的班）。
 */
const GRADUATED_CLASS = '__graduated__'

/** 每页学生数（需求：默认 15）。 */
const STUDENTS_PER_PAGE = 15

/**
 * 模块级缓存：让「离开页面再回来」不用重新拉数据。
 *
 * 为什么需要它：工作台内部已经做了「标签页常驻」（切标签不卸载），
 * 但当用户从工作台切回对话区、再点侧栏进来时，宿主会重新挂载整个
 * 工作台面板 —— 组件状态全丢，于是又跑一遍：角色探测 + 学院 + 逐人补主档，
 * 一个班要 20 多秒。用户看到的就是「明明没关却重新加载」。
 *
 * 把结果放在模块级（模块只加载一次，组件重挂也在），
 * 回到页面时先拿缓存渲染，用户立刻看到内容；需要刷新时点「刷新」即可。
 *
 * 只缓存「上次查过的那一屏」，不缓存整库 —— 数据量可控，也不会显示过期太久的列表。
 */
/**
 * 学生资料的「这一屏」缓存。
 *
 * ## 为什么必须跨挂载存
 *
 * 宿主的主区域是这样渲染的（读自 `dsh-client-ui-layout`）：
 *
 * ```js
 * function MainPanel({ usePanelInfo, renderSlot }) {
 *   return renderSlot('main', {}, {
 *     entryKey: usePanelInfo(info => info.activePanelId) ?? 'conversation',
 *   })
 * }
 * ```
 *
 * `selectPanel(null)` 只是把 `activePanelId` 改成 `null`，于是 `entryKey`
 * 从我们的面板 id 变成 `'conversation'` —— **渲染的是另一个插槽条目**，
 * React 把工作台整棵子树卸载。再点回来是**全新挂载**，不是「切隐藏」。
 *
 * 所以「标签页没关闭」保住的只是标签列表（那份在 localStorage），
 * 页面里的数据必须自己放到组件外面，否则每次回来都要重新拉。
 *
 * ## 为什么用 localStorage 而不是模块级变量
 *
 * 模块级变量在「同一个渲染进程内」确实能跨挂载存活，但：
 *   - 页面刷新、DSH 重启后就没了（用户会觉得「还是又加载了一遍」）
 *   - 宿主的 HMR / 插件重载会重新求值模块
 * 写进 localStorage 两者都能覆盖，代价只是序列化一次（一个班几十行，很小）。
 */
const STUDENT_CACHE_KEY = 'dcu-student-profile-cache-v1'

type StudentPageCache = {
  colleges: StudentOption[]
  majors: StudentOption[]
  classes: StudentOption[]
  college: string
  major: string
  className: string
  /** 名单 + 已补齐的主档/家庭情况。 */
  students: StudentListRow[]
  /** 页码。 */
  page: number
  /** 缓存建立时刻，用于判断是否过期。 */
  at: number
  /** 用户停在哪个选项卡。 */
  tab: 'yiban' | 'cloud'
  /**
   * 这份缓存属于哪个登录用户（小石工账号的显示名）。
   *
   * 缓存键是固定的，不按用户分。没有这个字段的话，
   * 换个账号登录会直接读到上一个人的名单 —— 看起来像权限失效，
   * 实际是把别人的数据显示出来了。
   */
  owner?: string
}

/**
 * 把历史缓存里的选项卡 id 归一化。
 *
 * 这一栏原来叫 `local`（本机 SQLite 时代的名字），现在数据全在云端，已统一定为 `cloud`。
 * 但用户浏览器的 localStorage 里还存着旧的 `'local'` —— 直接丢掉会让老用户
 * 每刷新一次就跳回「易班采集数据」。所以这里把旧值映射过来。
 */
function normalizeTab(value: string | undefined): Tab | undefined {
  if (value === 'yiban' || value === 'cloud') return value
  if (value === 'local') return 'cloud'
  return undefined
}

/**
 * 读缓存；损坏、过期都当没有。
 *
 * 打了诊断日志：`localStorage` 在插件宿主里**不一定可用**
 *（沙箱、隐私模式、配额满都可能抛异常），而那会让缓存静默失效 ——
 * 表现就是「明明加了缓存还是每次重新加载」，且完全看不出原因。
 * 用 console.info 而不是 warn，正常情况不吵，需要排查时能捞到。
 */
function readStudentCache(): StudentPageCache | undefined {
  try {
    if (typeof window === 'undefined' || window.localStorage === undefined) {
      console.info('[student-cache] localStorage 不可用，无法读缓存')
      return undefined
    }
    const raw = window.localStorage.getItem(STUDENT_CACHE_KEY)
    if (raw === null || raw === '') {
      console.info('[student-cache] 没有缓存')
      return undefined
    }
    const parsed = JSON.parse(raw) as StudentPageCache
    if (typeof parsed?.at !== 'number' || !Array.isArray(parsed.students)) {
      console.info('[student-cache] 缓存结构不对，忽略')
      return undefined
    }
    const age = Date.now() - parsed.at
    if (age >= STUDENT_CACHE_TTL_MS) {
      console.info('[student-cache] 缓存过期（%d 秒前），忽略', Math.round(age / 1000))
      return undefined
    }
    /*
     * **缓存必须属于当前登录的用户**。
     *
     * 缓存键是固定的（不按用户分），所以 A 老师登录时缓存下来的名单，
     * B 老师登录后会直接读到 —— 界面显示的仍是 A 的班级和学生。
     * 用户实测过：「切换到 admin 账号，学生资料的权限还是上一个账号的」。
     *
     * 这比"数据没刷新"更严重：看起来像权限失效，实际是显示了别人的数据。
     *
     * 旧缓存没有 `owner` 字段（那时还没有这个校验），一律当作不匹配 ——
     * 宁可多加载一次，也不能把别人的数据摆出来。
     */
    const currentOwner = loginHubSnapshot().extra.xiaoshigong.displayName ?? ''
    if ((parsed.owner ?? '') !== currentOwner) {
      console.info('[student-cache] 缓存属于「%s」，当前是「%s」，忽略',
        parsed.owner ?? '(未知)', currentOwner)
      return undefined
    }
    console.info('[student-cache] 命中缓存：%d 行，%d 秒前', parsed.students.length, Math.round(age / 1000))
    return parsed
  } catch (error) {
    // 隐私模式 / 配额满 / 数据损坏：当作没有，走正常加载
    console.info('[student-cache] 读缓存失败：', error)
    return undefined
  }
}

/** 写缓存；失败打日志（缓存不是关键路径，但失败要能查）。 */
function writeStudentCache(value: StudentPageCache): void {
  try {
    if (typeof window === 'undefined' || window.localStorage === undefined) {
      console.info('[student-cache] localStorage 不可用，无法写缓存')
      return
    }
    /*
     * 写入时**必须记下当前登录用户**，否则下次换账号登录会读到别人的数据。
     * 这里统一在写入层盖章，调用方不用各自记得传。
     */
    const stamped: StudentPageCache = {
      ...value,
      owner: loginHubSnapshot().extra.xiaoshigong.displayName ?? '',
    }
    window.localStorage.setItem(STUDENT_CACHE_KEY, JSON.stringify(stamped))
  } catch (error) {
    // 写不进去就算了，功能照常，只是下次得重新拉
    console.info('[student-cache] 写缓存失败：', error)
  }
}

/** 缓存有效期：30 分钟。学生数据变动不频繁，留久一点更省事。 */
const STUDENT_CACHE_TTL_MS = 30 * 60 * 1000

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
  /*
   * 初始值优先取模块级缓存：工作台被宿主重新挂载时（离开再回来），
   * 这里能立刻恢复上次的筛选和列表，不用重新跑一遍 20 多秒的补全。
   * 缓存过期或没有就是空，走正常加载。
   */
  /*
   * 只在**首次挂载**时读缓存，之后不再重算。
   *
   * 之前这里是个普通表达式，每次 render 都重算：下面的 effect 依赖它，
   * 而缓存又会被 effect 写回 → `restored` 引用变了 → effect 重跑 →
   * 又走一遍加载链。用 useState 的惰性初值锁死，只取一次。
   */
  const [restored] = useState(() => readStudentCache())
  const [colleges, setColleges] = useState<StudentOption[]>(restored?.colleges ?? [])
  const [majors, setMajors] = useState<StudentOption[]>(restored?.majors ?? [])
  const [classes, setClasses] = useState<StudentOption[]>(restored?.classes ?? [])
  const [college, setCollege] = useState(restored?.college ?? '')
  const [major, setMajor] = useState(restored?.major ?? '')
  const [className, setClassName] = useState(restored?.className ?? '')
  /**
   * 列表数据 = 名单 + 每个人的主档字段。
   *
   * 上游名单接口只回 id + 姓名，照片/班级/学号/民族这些全在详情接口里，
   * 且没有批量接口，一个班 40 多人要逐人拉一遍（约 20 秒）。
   * 所以分两步：先拿名单立刻显示姓名，再拿补全结果把各列填上。
   */
  const [students, setStudents] = useState<StudentListRow[]>(restored?.students ?? [])
  const [listState, setListState] = useState<'idle' | 'loading' | 'ready' | 'error'>(
    restored !== undefined && restored.students.length > 0 ? 'ready' : 'idle')
  /** 正在补全主档字段（此时姓名已可见，其余列还在路上）。 */
  const [enriching, setEnriching] = useState(false)
  /** 照片加载失败的 id 集合：失败就显示占位，避免反复触发 onError。 */
  const [brokenPhotos, setBrokenPhotos] = useState<Record<string, boolean>>({})
  /** 正在放大查看的照片所属学生 id；空串表示没开灯箱。 */
  const [lightboxId, setLightboxId] = useState('')
  const [listError, setListError] = useState('')
  /** 当前页码（1 基）。换班级/换查询条件时重置为 1。 */
  const [page, setPage] = useState(restored?.page ?? 1)
  /**
   * 点了「查询」但一个条件都没填。
   *
   * 需求：按钮要**常亮**（不能禁用），所以拦在点击时用弹框提醒，
   * 而不是灰掉按钮让人猜为什么点不动。
   */
  const [needCondition, setNeedCondition] = useState(false)
  const [needLogin, setNeedLogin] = useState(false)
  /**
   * 易班登录状态（用于「已保存密码」之类提示）。
   *
   * 登录框**不在这里**：本页所有「未登录」的时机统一调 `openLoginHub('yiban')`，
   * 弹的是全局那一份三选项卡弹窗，不再自带一个 `YibanLoginDialog` ——
   * 以前请假审批和学生资料各弹各的，同时触发时页面上会出现两个登录框。
   */
  const [loginStatus, setLoginStatus] = useState<YibanLoginStatus | undefined>(undefined)
  /** 姓名/学号本地搜索：整个班已在内存里，边输边筛。 */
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
        openLoginHub('yiban')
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
    /*
     * 已经从缓存恢复过（说明刚才是「离开再回来」），就不再重跑一遍
     * 角色探测 + 学院 + 逐人补主档 —— 用户要的就是「回来还是刚才那样」。
     * 想看最新数据点「刷新」即可。
     */
    if (restored !== undefined) return
    void (async () => {
      let status: YibanLoginStatus | undefined
      try {
        status = await fetchYibanStatus()
        if (!alive.current) return
        setLoginStatus(status)
      } catch {
        if (!alive.current) return
        openLoginHub('yiban')
        return
      }
      if (!status.loggedIn) {
        openLoginHub('yiban')
        return
      }
      await loadColleges()
    })()
  }, [loadColleges, restored])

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
        if (cause instanceof YibanStudentNeedLoginError) { setNeedLogin(true); openLoginHub('yiban') }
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
        if (cause instanceof YibanStudentNeedLoginError) { setNeedLogin(true); openLoginHub('yiban') }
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
      const scope = {
        college: nextCollege,
        major: nextMajor,
        /*
         * 选了「毕业班」就把班级置空：上游班级接口不返回毕业班，
         * 只传专业反而能查出该专业全部学生（实测电子商务 → 45 人）。
         */
        className: nextClass === GRADUATED_CLASS ? '' : nextClass,
        ...exact,
      }
      /*
       * 第 1 步：先拿名单。这一步很快（一次请求），
       * 立刻把姓名显示出来，用户不用对着空白表格等。
       */
      const briefs = await fetchStudentList(scope)
      if (!alive.current) return
      setStudents(briefs.map(brief => ({
        ...brief, photoUrl: '', className: '', studentNo: '', gender: '',
        nation: '', politicalStatus: '', idCard: '', major: '', phone: '',
        groups: [], family: [], familyMembers: [],
      })))
      setListState('ready')
      setNeedLogin(false)
      setPage(1)
      /*
       * 第 2 步：补主档**交给下面按页触发的 effect**。
       * 这里不再整班拉一遍 —— 一页 15 人约 7 秒，整班 46 人 22 秒，
       * 用户先看到第一页才有意义。
       */
    } catch (cause) {
      if (!alive.current) return
      if (cause instanceof YibanStudentNeedLoginError) {
        setNeedLogin(true)
        openLoginHub('yiban')
      } else {
        setListError(cause instanceof Error ? cause.message : '学生名单加载失败。')
      }
      setStudents([])
      setListState('error')
    } finally {
      if (alive.current) setEnriching(false)
    }
  }, [])

  /*
   * **不自动查询**（需求）：改条件时不发任何请求，只有点「查询」才算数。
   *
   * 这里只负责「改条件就把上一次的结果作废」—— 否则用户换了班级
   * 还看着上个班的学生，会以为已经查到新数据了。
   *
   * ⚠️ **必须跳过首次执行**。
   * effect 在挂载后会立刻跑一次，如果无条件清空，就会把刚从缓存
   * 恢复出来的列表抹掉 —— 表现是「缓存明明命中了，界面还是空的」。
   * 这正是「切回工作台依旧重新加载」反复修不好的真正原因：
   * 缓存读写都没问题，是被这个 effect 清掉了。
   */
  const firstConditionRun = useRef(true)
  useEffect(() => {
    if (firstConditionRun.current) {
      firstConditionRun.current = false
      return
    }
    setStudents([])
    setListState('idle')
    setEnriching(false)
  }, [className, college, major])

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
    /*
     * 需求：查询按钮**常亮**（不再禁用），但条件为空时点下去要弹框提醒。
     *
     * 四个条件里任意一个都行：班级（下拉）、学号、姓名、身份证。
     * 一个都没有就提示「请至少补充一个查询条件」，不发请求 ——
     * 上游空条件会把整个专业甚至全校学生都吐回来，既慢又没意义。
     */
    if (!hasExact && className === '') {
      setNeedCondition(true)
      return
    }
    setNeedCondition(false)
    setExactActive(true)
    /*
     * 只选了班级（没填精确条件）时，走「按班级列全部」；
     * 填了精确条件就带上，服务端会按条件收窄。
     */
    void loadStudents(college, major, className, hasExact ? exact : {})
  }, [college, major, className, exact, hasExact, loadStudents])

  /**
   * 清掉精确条件，并**把结果也清空**回到空态。
   *
   * 不再顺带重查一次：需求是「只有点查询才查」，
   * 让用户看着刚清空的条件又自动刷出一批数据，反而混乱。
   */
  const clearExact = (): void => {
    setExact({ studentNo: '', name: '', idCard: '' })
    setExactActive(false)
    setStudents([])
    setListState('idle')
    setEnriching(false)
  }

  /*
   * 「本页筛选」已去掉（需求），列表就是查询结果本身。
   * 精确查人走上面的学号/姓名/身份证三个输入框，由服务端筛选。
   */
  const visible = students

  /*
   * 分页：一页 15 人（需求）。
   *
   * 这个数字不只是排版考虑：每个人的主档要单独拉一次（上游没有批量接口、
   * 且串行处理），一页 15 人约 7 秒，比整班 46 人的 22 秒好受得多。
   * 所以**只补当前页的主档**，翻页再补下一页。
   */
  const pageCount = Math.max(1, Math.ceil(visible.length / STUDENTS_PER_PAGE))
  /** 当前页（1 基）。筛选变化导致页数变少时自动夹到有效范围内。 */
  const safePage = Math.min(page, pageCount)
  const pagedRows = useMemo(
    () => visible.slice((safePage - 1) * STUDENTS_PER_PAGE, safePage * STUDENTS_PER_PAGE),
    [visible, safePage],
  )

  const currentClassName = classes.find(item => item.value === className)?.label ?? ''

  /*
   * 把当前这一屏写进模块级缓存。
   *
   * **每次变化都写**（不只是补全完成后）：用户很可能在补主档的中途
   * 就切走了，那时也应该把已经拿到的行存下来 —— 否则回来又从头拉一遍。
   * 写入很便宜（只是赋值），不必精打细算。
   */
  useEffect(() => {
    if (listState !== 'ready' || students.length === 0) return
    /*
     * 保留已有的 tab 字段：tab 由外层组件管，这里只负责列表那部分，
     * 不能把它覆盖成固定值。
     */
    const previous = readStudentCache()
    writeStudentCache({
      colleges, majors, classes, college, major, className,
      students, page: safePage, at: Date.now(),
      tab: previous?.tab ?? 'yiban',
    })
  }, [listState, students, colleges, majors, classes, college, major, className, safePage])

  /*
   * 按页补主档：只拉当前页里还没补过的人。
   *
   * 上游没有批量接口、而且**串行处理**（实测并发 6→24，46 人总耗时都是 22 秒），
   * 所以一次只补一页 15 人（约 7 秒），翻页再补下一页。
   * 已经补过的记在 students 里，翻回来不会重复请求。
   *
   * 依赖里用 `pagedKey`（当前页 id 串）而不是数组本身，
   * 避免每次 setStudents 都重跑这个 effect。
   */
  const enrichedIds = useMemo(
    () => new Set(students.filter(row => row.studentNo !== '' || row.groups.length > 0).map(row => row.id)),
    [students],
  )
  const pagedKey = pagedRows.map(row => row.id).join(',')
  useEffect(() => {
    if (listState !== 'ready' || pagedKey === '') return
    const pending = pagedRows.filter(row => !enrichedIds.has(row.id))
    if (pending.length === 0) { setEnriching(false); return }
    let cancelled = false
    setEnriching(true)
    void (async () => {
      let cursor = 0
      const worker = async (): Promise<void> => {
        while (cursor < pending.length) {
          if (cancelled || !alive.current) return
          const brief = pending[cursor]!
          cursor += 1
          try {
            const row = await fetchStudentRow(brief.id)
            if (cancelled || !alive.current) return
            // 按 id 定位更新，避免等待期间换页导致写错行
            setStudents(prev => prev.map(item => (item.id === row.id ? { ...item, ...row } : item)))
          } catch {
            // 单人失败保持空白格，不影响其它人
          }
        }
      }
      await Promise.all(Array.from({ length: 6 }, worker))
      if (!cancelled && alive.current) setEnriching(false)
    })()
    return () => { cancelled = true }
    // enrichedIds 故意不入依赖：它每次 setStudents 都会变，进来会打成死循环
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pagedKey, listState])

  return <>
    {/*
      未登录时**不再用文字提示**，而是直接弹易班登录框（需求）。
      弹框由下面的 `needLogin &&` 渲染，这里只保留一个可点的状态条，
      方便用户手动关掉弹框后再打开。
    */}

    <div className="dcu-sp-filters" data-dcu-sp-filters="">
      <Field label={t('student.college')}>
        <Select value={college} options={colleges}
          onChange={value => { setCollege(value); setMajor(''); setClassName('') }} />
      </Field>
      <Field label={t('student.major')}>
        <Select value={major} options={majors}
          disabled={college === ''}
          hint={college === '' ? t('student.pickUpperFirst') : undefined}
          onChange={value => { setMajor(value); setClassName('') }} />
      </Field>
      <Field label={t('student.class')}>
        <Select value={className} options={classes}
          disabled={major === ''}
          hint={major === '' ? t('student.pickUpperFirst') : undefined}
          onChange={value => { setClassName(value) }} />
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
        {/* 常亮：不因条件为空而禁用（需求），条件不足时点下去弹框提醒 */}
        <button type="button" className="dcu-ttv-apply" data-dcu-sp-exact-search=""
          onClick={runExact}>{t('student.doSearch')}</button>
        {hasExact && <button type="button" className="dcu-ttv-reload"
          onClick={clearExact}>{t('student.clearSearch')}</button>}
        {/* 未登录时自动弹框；这里再给一个手动入口，关掉弹框后也能回来 */}
        {needLogin && <button type="button" className="dcu-ttv-reload" data-dcu-sp-login=""
          onClick={() => { openLoginHub('yiban') }}>{t('student.loginYiban')}</button>}
      </div>
      {/* 需求：去掉「本页筛选」—— 精确查询已经够用，多一个框反而干扰 */}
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
      {/*
        补齐主档字段期间给个进度提示。
        姓名已经可见，只是照片/班级/学号等列还在路上（一个班几十人、
        每人一次请求，约 20 秒），不提示会让人以为表格坏了。
      */}
      {enriching && <span className="dcu-sp-enriching" data-dcu-sp-enriching="">
        {t('student.enriching')
          .replace('{done}', String(students.filter(row => row.studentNo !== '').length))
          .replace('{total}', String(students.length))}
      </span>}
    </div>}

    {listError !== '' && <p className="dcu-sp-error" role="alert" data-dcu-sp-error="">{listError}</p>}

    {(className !== '' || exactActive) && listState === 'ready' && visible.length > 0 && <div className="dcu-sp-table-wrap">
      <table className="dcu-sp-table dcu-sp-frozen" data-dcu-sp-table="">
        <thead><tr>
          <th className="dcu-frozen-1">{t('student.colIndex')}</th>
          <th className="dcu-frozen-2">{t('student.colPhoto')}</th>
          <th className="dcu-frozen-3">{t('student.colName')}</th>
          <th>{t('student.colStudentNo')}</th>
          <th>{t('student.colGender')}</th>
          <th>{t('student.colNation')}</th>
          <th>{t('student.colPolitical')}</th>
          <th>{t('student.colClass')}</th>
          <th>{t('student.colMajor')}</th>
          <th>{t('student.colIdCard')}</th>
          <th>{t('student.colPhone')}</th>
          <th>{t('student.colAction')}</th>
        </tr></thead>
        <tbody>
          {pagedRows.map((item, index) => <tr key={item.id} data-dcu-sp-student={item.id}>
            {/* 序号按全局排，不按页内重排，方便对人数 */}
            <td className="dcu-sp-num dcu-frozen-1">{(safePage - 1) * STUDENTS_PER_PAGE + index + 1}</td>
            <td className="dcu-frozen-2">
              {/* 照片列：有就显示；没有或加载失败都给占位，不留破图。
                  点开走与请假审批附件同一个灯箱（缩放/旋转/拖动、多图切换） */}
              {item.photoUrl === '' || brokenPhotos[item.id] === true
                ? <span className="dcu-sp-thumb dcu-sp-thumb-empty" data-dcu-sp-thumb="none">—</span>
                : <img className="dcu-sp-thumb dcu-sp-thumb-clickable" src={item.photoUrl} alt={item.name} loading="lazy"
                  data-dcu-sp-thumb="url"
                  title={t('student.clickPhoto')}
                  onClick={() => setLightboxId(item.id)}
                  onError={() => setBrokenPhotos(prev => ({ ...prev, [item.id]: true }))} />}
            </td>
            <td className="dcu-frozen-3">{item.name}</td>
            <td>{item.studentNo ?? ''}</td>
            <td>{item.gender ?? ''}</td>
            <td>{item.nation ?? ''}</td>
            <td>{item.politicalStatus ?? ''}</td>
            <td>{item.className ?? ''}</td>
            <td>{item.major ?? ''}</td>
            <td className="dcu-sp-idcard">{item.idCard ?? ''}</td>
            <td>{item.phone ?? ''}</td>
            <td><button type="button" className="dcu-sp-link"
              onClick={() => setDetailId(item.id)}>{t('student.viewDetail')}</button></td>
          </tr>)}
        </tbody>
      </table>
    </div>}

    {/* 分页：一页 15 人。只补当前页的主档，所以翻页才是可接受的等待 */}
    {(className !== '' || exactActive) && listState === 'ready' && pageCount > 1 && <div className="dcu-sp-pager" data-dcu-sp-pager="">
      <button type="button" className="dcu-ttv-reload" disabled={safePage <= 1}
        onClick={() => setPage(safePage - 1)}>{t('student.prevPage')}</button>
      <span className="dcu-sp-pager-text">
        {t('student.pageOf').replace('{page}', String(safePage)).replace('{count}', String(pageCount))}
      </span>
      <button type="button" className="dcu-ttv-reload" disabled={safePage >= pageCount}
        onClick={() => setPage(safePage + 1)}>{t('student.nextPage')}</button>
    </div>}

    {className !== '' && listState === 'ready' && students.length > 0 && visible.length === 0 && <p className="dcu-sp-idle">
      {t('student.noMatch')}
    </p>}

    {/*
      照片灯箱：和请假审批的附件预览是同一个组件（ImageLightbox），
      缩放/旋转/拖动/多图切换都一致。
      传整页有照片的学生，这样看的时候可以左右翻看其他人。
    */}
    {lightboxId !== '' && <ImageLightbox
      t={t}
      images={students
        .filter(row => row.photoUrl !== '' && brokenPhotos[row.id] !== true)
        .map(row => ({
          id: row.id,
          name: row.name,
          url: row.photoUrl,
          /*
           * 保存到本地必须走同源代理：易班图片服务器不给 CORS 头，
           * 前端 fetch 跨域地址会被拦（照片看得见、存不下来）。
           * Host 是 Node 进程没有这个限制，由它代取。
           */
          downloadUrl: `${CODEX_UI_API_ENDPOINTS.studentYiban}?${new URLSearchParams({ mode: 'image', url: row.photoUrl })}`,
        }))}
      initialId={lightboxId}
      onClose={() => setLightboxId('')}
    />}

    {detailId !== '' && <StudentDetailDialog
      t={t}
      id={detailId}
      /*
       * 列表已补过主档时把**分组和照片**一起带上：
       * 弹窗不再请求主档。照片必须一起传 —— 不请求主档就拿不到 xjimg，
       * 照片会空着（之前就是这样丢的）。
       */
      known={{
        groups: students.find(row => row.id === detailId)?.groups,
        /*
         * family 必须一起传。
         *
         * `ready` 的判断条件包含它，缺了就会回退到「请求详情」分支；
         * 而那个分支复用已传的 groups 时不再请求主档 → 拿不到 xjimg
         * → 照片是空的（之前就是这样丢的）。
         */
        family: students.find(row => row.id === detailId)?.family,
        familyMembers: students.find(row => row.id === detailId)?.familyMembers,
        photoUrl: students.find(row => row.id === detailId)?.photoUrl,
      }}
      onClose={() => setDetailId('')}
    />}

    {/* 条件不足时的提醒：按钮常亮，点下去才发现没填，所以要说清楚缺什么 */}
    {needCondition && <div className="dcu-exp-mask" role="alertdialog" aria-modal="true"
      aria-label={t('student.needConditionTitle')} data-dcu-sp-needcondition="">
      <div className="dcu-exp-panel" style={{ maxWidth: 400 }}>
        <div className="dcu-exp-head">
          <strong>{t('student.needConditionTitle')}</strong>
          <button type="button" className="dcu-exp-close" aria-label={t('student.close')}
            onClick={() => setNeedCondition(false)}>×</button>
        </div>
        <div style={{ padding: '12px 16px 16px', fontSize: 12.5, lineHeight: '20px' }}>
          {t('student.needConditionHint')}
        </div>
        <div className="dcu-sp-editor-actions" style={{ justifyContent: 'flex-end', padding: '0 16px 14px' }}>
          <button type="button" className="dcu-ttv-apply"
            onClick={() => setNeedCondition(false)}>{t('student.gotIt')}</button>
        </div>
      </div>
    </div>}

    {/*
      易班登录不在这页里画：统一登录弹窗是全局那一份（侧栏挂载）。
      这里只在「用户已登录、页面上还挂着未登录提示」时兜一下状态，
      让用户回到本页后提示能自己消失。
    */}
    {needLogin && <YibanLoginWatcher onSignedIn={() => {
      setNeedLogin(false)
      void loadColleges()
      void fetchYibanStatus().then(setLoginStatus).catch(() => { /* 状态拿不到不影响使用 */ })
    }} />}
  </>
}

/**
 * 监听「易班登录成功」，通知所在页面重新拉数据。
 *
 * 登录动作发生在**全局**的统一登录弹窗里，本页收不到任何回调；
 * 唯一可靠的信号是登录中心里易班那一栏从「未登录/过期」变成「已登录」。
 * 所以这里订阅那份 store，检测到跃迁就回调一次。
 *
 * 用 ref 存上一次的登录态而不是用 state：回调里要清 needLogin，
 * 若把它放进依赖，会在同一次渲染里反复触发。
 */
function YibanLoginWatcher({ onSignedIn }: { onSignedIn: () => void }) {
  const hub = useLoginHub()
  const wasIn = useRef(hub.status.yiban.kind === 'in')
  const handler = useRef(onSignedIn)
  handler.current = onSignedIn
  useEffect(() => {
    const nowIn = hub.status.yiban.kind === 'in'
    if (nowIn && !wasIn.current) handler.current()
    wasIn.current = nowIn
  }, [hub.status.yiban.kind])
  return null
}

/** 学生详情弹窗：按分组展示有值的字段。 */
/**
 * 「易班信息」选项卡（需求）。
 *
 * 在本地学生详情里挂一个选项卡，用**身份证号**去易班找同一个人，
 * 找到就展示教务那一整套资料（主档 + 家庭情况 + 成员 + 照片）。
 *
 * ## 只在切到这个选项卡时才请求
 *
 * 大部分时候用户只看本地资料，没必要一开弹框就去打易班接口
 *（而且易班接口串行慢，实测一个班 20 多秒）。
 *
 * ## 匹配不到就明说
 *
 * 需求：显示「易班系统中未找到该学生」。本地是自己录的，可能新生
 * 还没进教务系统，这不是错误。
 */
function YibanTab({ t, student }: {
  t: TranslateNS<typeof NS>
  student: LocalStudent
}) {
  const [state, setState] = useState<'loading' | 'ready' | 'empty' | 'nocert' | 'error'>('loading')
  const [yibanId, setYibanId] = useState('')
  const [error, setError] = useState('')

  const idCard = (student.idCard ?? '').trim()

  useEffect(() => {
    /* 没有身份证就不必发请求 —— 提示用户去补 */
    if (idCard === '') {
      setState('nocert')
      return
    }
    let mounted = true
    void (async () => {
      try {
        const found = await findYibanStudentId({
          idCard,
          college: student.college ?? '',
          major: student.major ?? '',
          className: student.className ?? '',
        })
        if (!mounted) return
        if (found.id === '') {
          setState('empty')
          return
        }
        setYibanId(found.id)
        setState('ready')
      } catch (cause) {
        if (!mounted) return
        setError(cause instanceof Error ? cause.message : '易班数据加载失败。')
        setState('error')
      }
    })()
    return () => { mounted = false }
  }, [idCard, student.college, student.major, student.className])

  if (state === 'nocert') {
    return <p className="dcu-sp-idle" data-dcu-sp-yiban="nocert">{t('student.yibanNoCert')}</p>
  }
  if (state === 'loading') {
    return <LoadingBar testId="student-yiban" label={t('student.yibanLoading')} />
  }
  if (state === 'empty') {
    return <p className="dcu-sp-idle" data-dcu-sp-yiban="empty">{t('student.yibanNotFound')}</p>
  }
  if (state === 'error') {
    return <p className="dcu-sp-error" role="alert" data-dcu-sp-yiban="error">{error}</p>
  }
  /*
   * 复用教务详情的内容组件 —— 两边显示的东西必须一样，
   * 分成两份很快就会不一致。
   */
  return <div data-dcu-sp-yiban="found">
    <StudentDetailContent t={t} id={yibanId} />
  </div>
}

/**
 * 易班学生详情的**内容区**（不含外框）。
 *
 * 抽出来是为了两处复用：
 *   ① 教务学生详情弹框（StudentDetailDialog）
 *   ② 本地自建数据详情里的「易班信息」选项卡（需求）
 *
 * 两处的外壳不一样（一个是有自己标题栏的弹框，一个是嵌在选项卡里），
 * 但里面显示的东西必须一模一样 —— 分成两份很快就会不一致。
 */
function StudentDetailContent({
  t, id, known,
}: {
  t: TranslateNS<typeof NS>
  id: string
  known?: Parameters<typeof StudentDetailDialog>[0]['known']
}) {
  /*
   * 有预取数据就**一枪不发**，直接用它渲染。
   *
   * 列表补主档时已经把主档分组和家庭情况都拉好了，
   * 点「详情」只是换一个展示形式，没必要再打一次接口。
   * 只有没预取到（比如直接从别处打开）才回退到请求。
   */
  const ready = known?.groups !== undefined && known.groups.length > 0
    && known.family !== undefined
  const [detail, setDetail] = useState<StudentDetail | undefined>(() =>
    ready
      ? {
        id,
        name: known!.groups!.flatMap(group => group.fields).find(f => f.label === '姓名')?.value ?? '',
        groups: [...known!.groups!, ...(known!.family ?? [])],
        familyMembers: known!.familyMembers ?? [],
        photoUrl: known!.photoUrl ?? '',
      }
      : undefined)
  const [state, setState] = useState<'loading' | 'ready' | 'error'>(ready ? 'ready' : 'loading')
  /**
   * 照片加载失败标记。
   *
   * 实测有些学生的照片文件是**空的（200 但 0 字节）**，浏览器会触发 onError。
   * 那时候要回到「暂无照片」的占位，而不是留一个空白破图。
   */
  const [photoBroken, setPhotoBroken] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    // 已经用预取数据渲染好了，不发请求
    if (ready) return
    let mounted = true
    void (async () => {
      try {
        const next = await fetchStudentDetail(id, known)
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
    // known 只在打开时成型，不必进依赖（否则父组件每次渲染都会重新请求）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id])

  return <>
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
  </>
}

function StudentDetailDialog({ t, id, known, onClose }: {
  t: TranslateNS<typeof NS>
  id: string
  /**
   * 列表已经补过的主档信息：有 groups 就不再去请求主档，只补家庭情况；
   * photoUrl 也一起带过来，否则复用分支拿不到照片。
   */
  known?: {
    groups?: StudentFieldGroup[]
    family?: StudentFieldGroup[]
    familyMembers?: { label: string; value: string }[]
    photoUrl?: string
  }
  onClose: () => void
}) {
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
        <strong>{t('student.detailTitle')}</strong>
        <button type="button" className="dcu-exp-close" onClick={onClose}
          aria-label={t('student.close')}>×</button>
      </div>
      <div className="dcu-sp-detail-body">
        <StudentDetailContent t={t} id={id} known={known} />
      </div>
    </div>
  </div>
}

// ------------------------------------------------------------------ 本地自建

const EMPTY_FORM: Record<string, string> = {}

function CloudStudentPanel({ t, blocked }: {
  t: TranslateNS<typeof NS>
  /**
   * 为什么拿不到云端数据。
   *
   * - `'needLogin'` 没登录小石工账号
   * - `'noClasses'` 登录了但没被分配任何班级
   * - `undefined`   正常
   *
   * ## 为什么在**面板内**提示，而不是整页挡掉
   *
   * 需求：**未登录时界面也应该能正常加载**。
   * 所以页面骨架、选项卡、按钮照常显示，只在真正要数据的这块给提示 ——
   * 老师能先看到功能长什么样，想用时再登录。
   */
  blocked?: 'needLogin' | 'noClasses' | 'mustChangePassword'
}) {
  const [fields, setFields] = useState<LocalStudentField[]>([])
  /** 可维护字典（民族/学院/专业/班级/校区/宿舍楼…），由 Host 一次下发。 */
  const [dicts, setDicts] = useState<DictMap>({})
  /** 层级节点（校区/学院/专业/班级），与扁平字典分开管。 */
  const [nodes, setNodes] = useState<DictNode[]>([])
  /** 字段级校验错误：字段键 → 提示。显示在对应输入框下面。 */
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  /**
   * 保存失败汇总框。
   *
   * 除了在字段下标红，还要弹一个框 —— 字段散在 7 个选项卡里，
   * 用户可能正在另一页，只标红看不见，会以为「点了保存没反应」。
   */
  const [saveFailure, setSaveFailure] = useState<
    { message: string; items: { label: string; tab: string; text: string }[] } | undefined
  >(undefined)
  const [students, setStudents] = useState<LocalStudent[]>([])
  /**
   * 老师是否已经查过一次。
   *
   * 用来区分「还没查」和「查了但没结果」——
   * 这两种情况的界面完全不同：
   *   · 还没查 → 提示"选个班级或输入条件后点搜索"
   *   · 查了没结果 → 提示"没有符合条件的学生"
   * 混在一起会让老师以为搜坏了。
   */
  const [searched, setSearched] = useState(false)
  /** 正在查询（和"首次加载元数据"分开，两者的提示不一样）。 */
  const [searching, setSearching] = useState(false)

  /**
   * 筛选条件（需求：界面照搬易班那 6 项，但输入框用**模糊匹配**）。
   *
   * 学院/专业/班级走字典联动；学号/姓名/身份证是输入框。
   * 易班那边是精确匹配，这里放宽成包含匹配 —— 老师经常记不全学号。
   */
  const [filterCollege, setFilterCollege] = useState('')
  const [filterMajor, setFilterMajor] = useState('')
  const [filterClass, setFilterClass] = useState('')
  const [filterStudentNo, setFilterStudentNo] = useState('')
  const [filterName, setFilterName] = useState('')
  const [filterIdCard, setFilterIdCard] = useState('')
  /**
   * 本地学生的照片灯箱：存学生 id，非空即打开。
   *
   * 只用当前列表里**有照片**的学生，翻看时不会翻到空白。
   */
  const [localLightboxId, setLocalLightboxId] = useState('')
  /** 导出对话框是否打开（需求：导出前可选字段）。 */
  const [exportOpen, setExportOpen] = useState(false)
  /** 待导入的 Excel 文件（选了文件就弹预览框）。 */
  const [excelFile, setExcelFile] = useState<File | undefined>(undefined)
  /** 待批量上传的照片（选了就弹上传框）。 */
  const [photoFiles, setPhotoFiles] = useState<File[]>([])
  /** 照片上传结果（上传完显示）。 */
  const [photoResult, setPhotoResult] = useState<PhotoUploadResult | undefined>(undefined)
  /** 等待确认删除的学生（非空就弹确认框）。 */
  const [pendingDelete, setPendingDelete] = useState<LocalStudent | undefined>(undefined)
  /**
   * 编辑弹窗里点开的那张照片（需求：选完能放大确认）。
   *
   * 存图片地址而不是学生 id：**待保存**的那张还没落盘，
   * 只有浏览器内存里的 data URL，按 id 找不到。
   */
  const [formPhoto, setFormPhoto] = useState<{ src: string; name: string } | undefined>(undefined)
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [error, setError] = useState('')
  /** 正在编辑的表单；undefined 表示没打开。空对象 = 新增。 */
  const [editing, setEditing] = useState<Record<string, string> | undefined>(undefined)
  const [editingId, setEditingId] = useState('')
  /**
   * 详情弹框是否为**只读**（需求：默认只读，点「切换编辑状态」才能改）。
   *
   * 新增时恒为 false —— 新增没有「只读查看」这一步。
   */
  const [readOnly, setReadOnly] = useState(false)
  /**
   * 打开详情时的表单快照，用来判断「有没有未保存的改动」。
   *
   * 只比这一份和当前表单的差异；沉下去比较字段值不做深比较（都是字符串）。
   */
  const [baseline, setBaseline] = useState<Record<string, string>>({})
  /* 关闭时「有未保存改动」需要点两次：第一次提示，第二次才真关 */
  const [closeArmed, setCloseArmed] = useState(false)
  /** 第一层选项卡（需求）：本地资料 / 易班信息。 */
  const [topTab, setTopTab] = useState<'cloud' | 'yiban'>('cloud')
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  /**
   * 重新拉数据。
   *
   * `manual` 为 true 时（老师点「刷新」）弹 Toast 说加载了几条；
   * 自动刷新（首次进页面、导入完成后）不弹 —— 太吵。
   */
  /**
   * 只拉**元数据**（字段定义 + 字典树）。
   *
   * ## 为什么不在这里拉学生数据
   *
   * 以前进页面就把全部学生拉下来 —— 全校几千条，每次进页面、
   * 每次操作后都要拉一遍，服务器压力很大。而老师 99% 的时候
   * 只想看某一个班。
   *
   * 现在：元数据很小（几百 KB 的字典 + 字段表），照常拉；
   * **学生数据等老师选班级 / 输入搜索词后才拉**（见 `search`）。
   */
  const loadMeta = useCallback(async (manual = false) => {
    try {
      const [nextFields, nextDicts] = await Promise.all([
        fetchLocalStudentFields(), fetchLocalDicts(),
      ])
      if (!alive.current) return
      setFields(nextFields)
      setDicts(nextDicts.dicts)
      setNodes(nextDicts.nodes)
      setState('ready')
      setError('')
      if (manual) toast.show('元数据已刷新', 'success')
    } catch (cause) {
      if (!alive.current) return
      const message = cause instanceof Error ? cause.message : '元数据加载失败。'
      setError(message)
      setState('error')
      if (manual) toast.show(message, 'error')
    }
  }, [])

  /**
   * 按当前筛选条件查一次学生。
   *
   * ## 为什么要求「至少一个条件」
   *
   * 允许空条件查询等于允许"拉全部" —— 就是我们要避免的事。
   * 老师想查全班的做法是：**选一个班级**（一个班也就几十人），
   * 而不是不填任何条件。
   */
  const search = useCallback(async (manual = false): Promise<void> => {
    const filter = {
      college: filterCollege,
      major: filterMajor,
      className: filterClass,
      studentNo: filterStudentNo,
      name: filterName,
      idCard: filterIdCard,
    }
    const hasCondition = Object.values(filter).some(value => value.trim() !== '')
    if (!hasCondition) {
      setStudents([])
      setSearched(false)
      setState('ready')
      if (manual) toast.show('请先选班级或填写搜索条件', 'error')
      return
    }

    setSearching(true)
    setError('')
    try {
      const next = await fetchLocalStudents(filter)
      if (!alive.current) return
      setStudents(next)
      setSearched(true)
      setState('ready')
      if (manual) toast.show(`查到 ${next.length} 条`, 'success')
    } catch (cause) {
      if (!alive.current) return
      const message = cause instanceof Error ? cause.message : '查询失败。'
      setError(message)
      setState('error')
      if (manual) toast.show(message, 'error')
    } finally {
      if (alive.current) setSearching(false)
    }
  }, [filterCollege, filterMajor, filterClass, filterStudentNo, filterName, filterIdCard])

  /** 清空筛选条件并回到"还没查"的状态。 */
  const clearSearch = useCallback((): void => {
    setFilterCollege('')
    setFilterMajor('')
    setFilterClass('')
    setFilterStudentNo('')
    setFilterName('')
    setFilterIdCard('')
    setStudents([])
    setSearched(false)
    setError('')
  }, [])

  /*
   * 只在「能拿数据」时才请求。
   *
   * 未登录时发请求会拿回 401，界面会显示"加载失败"——
   * 那是误导：不是系统坏了，是没登录。所以干脆不请求，
   * 直接在下面渲染提示。
   *
   * `blocked` 从有值变成 undefined（用户登录成功）时这里会重新跑，自动加载。
   */
  useEffect(() => {
    if (blocked !== undefined) {
      setState('ready')
      setStudents([])
      setFields([])
      setSearched(false)
      return
    }
    /*
     * 进页面**只拉元数据**，不拉学生。
     *
     * 学生数据等老师选班级 / 填搜索词后调 `search()` ——
     * 全校几千条一进页面就拉，服务器压力太大，而且大部分时候用不上。
     */
    void loadMeta()
  }, [loadMeta, blocked])


  /*
   * 列表直接用查询结果 —— **过滤已经在后端做了**。
   *
   * 以前这里是前端对"全量学生"做 filter，因为那时候一次拉全部。
   * 现在拉回来的就是符合条件的那批，再筛一遍只会让
   * "改条件不重新查"时界面和数据对不上（看起来像假数据）。
   */
  const visible = students

  /*
   * 筛选下拉的选项：从字典树里取（和录入表单用的是同一份数据）。
   * 联动的规则也一样：选了学院才列它的专业，选了专业才列它的班级。
   */
  const filterCollegeOptions = useMemo(
    () => nodes.filter(node => node.kind === 'college')
      .map(node => ({ value: node.name, label: node.name })),
    [nodes],
  )
  const filterMajorOptions = useMemo(() => {
    if (filterCollege === '') return []
    const college = nodes.find(node => node.kind === 'college' && node.name === filterCollege)
    if (college === undefined) return []
    return nodes
      .filter(node => node.kind === 'major' && node.parentId === college.id)
      .map(node => ({ value: node.name, label: node.name }))
  }, [nodes, filterCollege])
  const filterClassOptions = useMemo(() => {
    if (filterMajor === '') return []
    const college = nodes.find(node => node.kind === 'college' && node.name === filterCollege)
    const major = nodes.find(node =>
      node.kind === 'major' && node.name === filterMajor
      && (college === undefined || node.parentId === college.id))
    if (major === undefined) return []
    return nodes
      .filter(node => node.kind === 'class' && node.parentId === major.id)
      .map(node => ({ value: node.name, label: node.name }))
  }, [nodes, filterCollege, filterMajor])

  /*
   * 新建时先填好默认值（需求）：
   *   校区   → 「本校区」（学校只有一个校区）
   *   班级职务 → 「无」
   * 其余留空。
   */
  const startAdd = (): void => {
    setEditing({ ...EMPTY_FORM, campus: '本校区', classDuty: '无' })
    setEditingId('')
    setNotice('')
    /* 新增本来就是编辑状态，没有「只读」这一说 */
    setReadOnly(false)
    setBaseline({})
  }
  /**
   * 打开「详情」（需求：原来的「编辑」按钮改成「详情」）。
   *
   * 打开时是**只读**的，用户点「切换编辑状态」才变成可编辑。
   * `baseline` 存一份打开时的快照，用来判断「有没有未保存的改动」。
   */
  const startEdit = (student: LocalStudent): void => {
    const form: Record<string, string> = {}
    for (const field of fields) form[field.key] = student[field.key] ?? ''
    setEditing(form)
    setEditingId(student.id)
    setNotice('')
    setReadOnly(true)
    setBaseline(form)
    setPendingPhoto(undefined)
    /* 每次打开都从「本地资料」开始，不要停在上一个人的易班页 */
    setTopTab('cloud')
  }

  /**
   * 上传照片：交给 Host 落盘到 `photos\`，拿回相对路径填进表单。
   *
   * 只写文件、不改记录 —— 用户点了「保存」才会把路径存进数据库。
   * 这样中途取消编辑不会留下「照片换了但记录没变」的错位。
   * 文件名用学号，所以**没填学号时不允许上传**（否则命名无从下手）。
   */
  /**
   * 照片不再"选完立刻上传"，改成**保存时才落盘**（需求）。
   *
   * 为什么：照片按学号命名，而用户可能先选照片、后填学号。
   * 原来的实现要求先有学号才能选照片，顺序被卡死。
   *
   * 现在：选完只暂存到 `pendingPhoto`（含 base64 和本地预览地址），
   * 点保存时先校验（学号必填会在这里被拦下），通过了才写文件。
   */
  const [pendingPhoto, setPendingPhoto] = useState<
    { base64: string; ext: string; preview: string } | undefined
  >(undefined)

  /**
   * 保存时把暂存的照片写进 photos\ 并返回相对路径。
   *
   * 抛错表示上传失败（调用方要中断保存）。
   */
  const flushPendingPhoto = async (studentId: string): Promise<string | undefined> => {
    if (pendingPhoto === undefined) return undefined
    const response = await fetch(`${CODEX_UI_API_ENDPOINTS.studentCloud}?mode=photo`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      /*
       * 传的是**学生 id**（云端按 id 存照片）。
       * 之前传学号 —— 那是本机版的做法，云端没有学号到目录的映射。
       */
      body: JSON.stringify({ studentId, data: pendingPhoto.base64, ext: pendingPhoto.ext }),
    })
    const data = await response.json() as { ok?: boolean; photo?: string; error?: string }
    if (data.ok !== true || typeof data.photo !== 'string') {
      throw new Error(data.error ?? '照片上传失败。')
    }
    return data.photo
  }


  /**
   * 切换编辑状态（需求 A 方案）。
   *
   * 只读 → 编辑：直接放开。
   * 编辑 → 只读：算「取消编辑」，**丢弃未保存的改动**（恢复 baseline），
   * 所以要点一次确认，不能悄悄把用户输入扔掉。
   */
  const toggleEdit = (): void => {
    if (readOnly) {
      setReadOnly(false)
      setCloseArmed(false)
      toast.show(t('student.toast.editOn'), 'success')
      return
    }
    /* 已经在编辑状态：如果改过，先确认一次 */
    if (hasChanges()) {
      if (!closeArmed) {
        setCloseArmed(true)
        toast.show(t('student.toast.dirty'), 'info')
        return
      }
      /* 第二次点击才真放弃改动 */
      setEditing({ ...baseline })
    }
    setReadOnly(true)
    setCloseArmed(false)
    setFieldErrors({})
    setError('')
    toast.show(t('student.toast.editOff'), 'info')
  }

  /** 当前表单和打开时的快照有没有差异（只看字段值，照片另算）。 */
  const hasChanges = (): boolean => {
    if (editing === undefined) return false
    if (pendingPhoto !== undefined) return true
    for (const field of STUDENT_FIELDS) {
      const key = field.key
      if ((editing[key] ?? '') !== (baseline[key] ?? '')) return true
    }
    return false
  }

  /**
   * 关闭详情/新增弹框。
   *
   * 需求 ①B：编辑状态且有未保存改动时，第一次点只提示，再点一次才关。
   * 只读状态直接关（没什么可丢的）。
   */
  const closeDialog = (): void => {
    if (!readOnly && hasChanges() && !closeArmed) {
      setCloseArmed(true)
      toast.show(t('student.toast.dirty'), 'info')
      return
    }
    setEditing(undefined)
    setEditingId('')
    setPendingPhoto(undefined)
    setFieldErrors({})
    setError('')
    setCloseArmed(false)
    setReadOnly(false)
  }

  const save = async (): Promise<void> => {
    if (editing === undefined) return
    setBusy(true)
    setNotice('')
    setError('')
    setFieldErrors({})

    /*
     * 保存前**先在前端全量校验一遍**，不依赖「失焦时设置的错误状态」。
     *
     * 为什么必须这样：用户直接点保存时，最后一个输入框可能还有焦点、
     * 从没触发过 onBlur，它的错误就没被记录 —— 那样会漏过校验。
     * 这里把每个字段重新算一次，有错立刻拦下，一次请求都不发。
     */
    /*
     * **保存前统一清理一次空格**（用户要求"失焦时 + 提交时"都清）。
     *
     * 为什么不能只靠失焦：用户直接点保存时，最后一个输入框可能还有焦点、
     * 从没触发过 onBlur —— 那里的空格就没被清理。
     * 所以这里对整份表单再清一遍，并且**把清理结果写回 editing**，
     * 让界面显示的和真正提交的一致。
     */
    const cleanedEditing = cleanStudentForm(editing as unknown as Record<string, string>)
    let formChanged = false
    for (const [key, value] of Object.entries(cleanedEditing)) {
      if ((editing as unknown as Record<string, string>)[key] !== value) {
        formChanged = true
        break
      }
    }
    if (formChanged) {
      setEditing(cleanedEditing as unknown as typeof editing)
    }

    const localErrors: Record<string, string> = {}
    for (const field of STUDENT_FIELDS) {
      // 用**清理后**的值校验 —— 否则「  张三  」会因为空格被判不合格
      const issue = checkField(field.key, cleanedEditing[field.key] ?? '')
      if (issue !== undefined) localErrors[field.key] = issue.message
    }
    if (Object.keys(localErrors).length > 0) {
      setFieldErrors(localErrors)
      setSaveFailure({
        message: '有几项内容不符合规则，已标在对应输入框下面。',
        items: Object.entries(localErrors).map(([key, text]) => ({
          label: STUDENT_FIELD_BY_KEY.get(key)?.label ?? key,
          tab: GROUP_OF.get(key as StudentFieldKey) ?? '',
          text,
        })),
      })
      setBusy(false)
      return
    }

    try {
      /*
       * 保存流程（需求：照片可以先选，保存时才落盘）。
       *
       * 云端按**学生 id** 存照片，所以顺序是：
       *   ① 先保存学生（新增时创建、编辑时更新）→ 拿到 id
       *   ② 再传照片（用 id）
       *   ③ 照片传完把相对路径补进学生记录（第二次更新）
       *
       * 为什么要第二次更新：新增时还不知道 id，没法先传照片；
       * 而照片路径要存进 student.photo 才能显示。
       */
      const payload = { ...editing }
      const isNew = editingId === ''

      /* ① 保存学生本体（照片先不带） */
      const saved = isNew
        ? await addLocalStudent(payload)
        : { students: await updateLocalStudent(editingId, payload), id: editingId }

      /* ② 有照片就传（用刚拿到的 id） */
      if (pendingPhoto !== undefined && saved.id !== '') {
        const photoPath = await flushPendingPhoto(saved.id)
        if (photoPath !== undefined) {
          payload.photo = photoPath
          /* ③ 把照片路径写回学生记录 */
          await updateLocalStudent(saved.id, { photo: photoPath })
        }
      }

      if (!alive.current) return
      /*
       * 重新拉一次列表 —— 上面可能有第二次更新（照片路径），
       * 用旧的列表会显示不出照片。
       */
      setStudents(await fetchLocalStudents())
      setEditingId(saved.id)
      setPendingPhoto(undefined)
      /*
       * 需求 ⑥A：保存成功后**不关弹框**，留在原地（用户点的是「保存」
       * 不是「保存并关闭」）。所以这里只清掉编辑痕迹，不动 editing：
       *   - 回到只读（保存完再看一眼，最自然）
       *   - 更新 baseline，免得「刚保存的改动」被算成未保存
       */
      setReadOnly(true)
      setBaseline(payload)
      setEditing(payload)
      toast.show(t('student.toast.saved'), 'success')
    } catch (cause) {
      if (!alive.current) return
      /*
       * 校验失败：把每个字段的错误摆到对应输入框下面，
       * **同时**弹一个汇总框 —— 用户可能在另一个选项卡里，
       * 只标红而看不到，会以为点了保存没反应。
       */
      if (cause instanceof LocalFieldError) {
        setFieldErrors(cause.fieldErrors)
        setSaveFailure({
          message: cause.message,
          items: Object.entries(cause.fieldErrors).map(([key, text]) => ({
            label: STUDENT_FIELD_BY_KEY.get(key)?.label ?? key,
            tab: GROUP_OF.get(key) ?? '',
            text,
          })),
        })
      } else {
        toast.show(cause instanceof Error ? cause.message : '保存失败。', 'error')
        setSaveFailure({
          message: cause instanceof Error ? cause.message : '保存失败。',
          items: [],
        })
      }
      /* 不管哪种失败，都给一条 Toast —— 用户可能正在另一个选项卡里看不到红字 */
      toast.show(t('student.toast.saveFailed'), 'error')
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
      toast.show(t('student.removed').replace('{name}', student.name), 'success')
    } catch (cause) {
      if (!alive.current) return
      toast.show(cause instanceof Error ? cause.message : '删除失败。', 'error')
    } finally {
      if (alive.current) setBusy(false)
    }
  }

  /**
   * 下载导入模板。
   *
   * 后端**每次实时生成**（从云端读字典），所以教务处新加了班级，
   * 老师下次下载就能选到。
   */
  const downloadTemplate = async (): Promise<void> => {
    setBusy(true)
    setError('')
    try {
      /*
       * ## 模板在**本机生成**
       *
       * 原来是 GET `mode=import-template` 让后端生成 xlsx 再下载。
       * 现在插件的 `import-template.ts` 直接生成 —— 快得多，
       * 而且不用传文件。
       *
       * 生成要用字典数据（下拉选项），页面已经在 `nodes` 和 `dicts`
       * 里有了，一起传上去。地区三级数据由 Host 自己读。
       */
      const groupedNodes: Record<string, { id: string; name: string; parentId?: string | null }[]> = {}
      for (const node of nodes) {
        const list = groupedNodes[node.kind] ?? []
        list.push({ id: node.id, name: node.name, parentId: node.parentId })
        groupedNodes[node.kind] = list
      }

      const response = await fetch(
        `${CODEX_UI_API_ENDPOINTS.studentCloud}/import-template-local`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            nodes: groupedNodes,
            values: dicts,
            // 地区三级数据由 Host 从插件内置的 `src/data/region-3.json` 读，
            // 不用前端传（那份数据 124 KB，来回传没意义）
          }),
        })
      const text = await response.text()
      let data: { ok?: boolean; fileName?: string; data?: string; error?: string }
      try {
        data = JSON.parse(text) as typeof data
      } catch {
        throw new Error(text.trim() === ''
          ? `生成失败（HTTP ${response.status}）`
          : `生成失败：${text.slice(0, 150)}`)
      }
      if (!response.ok || data.ok !== true || data.data === undefined) {
        throw new Error(data.error ?? `生成失败（HTTP ${response.status}）`)
      }

      // base64 → Blob → 触发下载
      const binary = atob(data.data)
      const bytes = new Uint8Array(binary.length)
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
      const blob = new Blob([bytes], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      })

      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = data.fileName ?? '学生导入模板.xlsx'
      document.body.appendChild(link)
      link.click()
      link.remove()
      URL.revokeObjectURL(url)

      toast.show(`已下载「${data.fileName ?? '学生导入模板.xlsx'}」`
        + `（${Math.round(blob.size / 1024)} KB），按提示填写后上传`, 'success')
    } catch (cause) {
      if (!alive.current) return
      toast.show(cause instanceof Error ? cause.message : '生成模板失败', 'error')
    } finally {
      if (alive.current) setBusy(false)
    }
  }

  /**
   * 批量上传照片。
   *
   * 后端按**文件名**匹配学生（身份证号优先，学号兜底），
   * 匹配不到的会列在 unmatched 里，不影响其它照片。
   */
  const uploadPhotos = async (files: File[]): Promise<void> => {
    setBusy(true)
    setError('')
    setPhotoResult(undefined)
    /* 进度提示常驻（loading 不会自动消失），完成后换成结果提示 */
    toast.show(`正在上传 ${files.length} 张照片…`, 'loading')
    try {
      /*
       * 走 base64 + JSON，不用 multipart ——
       * multipart 在 DSH 的 Host 那层会挂住不返回（浏览器里连请求都看不到）。
       */
      const payload: { filename: string; data: string }[] = []
      for (const file of files) {
        payload.push({ filename: file.name, data: await fileToBase64(file) })
      }
      const response = await fetch(
        `${CODEX_UI_API_ENDPOINTS.studentCloud}?mode=import-photos`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ files: payload }),
        })
      const text = await response.text()
      let data: (PhotoUploadResult & { error?: string; detail?: string }) | undefined
      try {
        data = JSON.parse(text) as PhotoUploadResult & { error?: string; detail?: string }
      } catch {
        throw new Error(`上传失败（HTTP ${response.status}）：${text.slice(0, 150)}`)
      }
      if (!response.ok) {
        throw new Error(data.error ?? data.detail ?? `上传失败（HTTP ${response.status}）`)
      }
      if (!alive.current) return
      setPhotoResult(data)
      /* Toast 说个总数，详细结果在弹框里看 */
      if (data.saved > 0) {
        const extra = data.unmatched.length > 0
          ? `，${data.unmatched.length} 张没找到学生`
          : ''
        toast.show(`照片上传完成：成功 ${data.saved} 张${extra}`, 'success')
        /* 有照片变了，刷新列表才能看到 */
        setStudents(await fetchLocalStudents())
      } else if (data.total > 0) {
        toast.show(`没有照片导入成功：${data.unmatched.length} 张没找到学生，`
          + `${data.rejected.length} 张格式不对`, 'error')
      }
    } catch (cause) {
      if (!alive.current) return
      const message = cause instanceof Error ? cause.message : '上传照片失败'
      setError(message)
      toast.show(message, 'error')
    } finally {
      if (alive.current) setBusy(false)
    }
  }

  /**
   * 把照片上传结果导出成 Excel。
   *
   * 列出**全部**照片的处理结果（成功 + 没找到 + 格式不对），
   * 老师能对照检查哪几张要重传。
   */
  const downloadPhotoReport = (result: PhotoUploadResult): void => {
    const rows: string[][] = []
    for (const item of result.items) {
      rows.push([
        item.file, '成功', item.name, item.studentNo,
        item.matchedBy === 'studentNo' ? '按学号匹配' : '按身份证号匹配',
      ])
    }
    for (const item of result.unmatched) {
      rows.push([item.file, '没找到学生', '', '', item.reason])
    }
    for (const item of result.rejected) {
      rows.push([item.file, '格式不对', '', '', item.reason])
    }

    const blob = buildXlsxBlob({
      name: '照片上传结果',
      header: ['文件名', '结果', '学生姓名', '学号', '说明'],
      rows,
      widths: [40, 12, 14, 16, 40],
    })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = '照片上传结果-' + new Date().toISOString().slice(0, 10) + '.xlsx'
    document.body.appendChild(link)
    link.click()
    link.remove()
    URL.revokeObjectURL(url)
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
    {/*
      云端连接状态条（需求：学生数据存云端）。
      放在最上面，用户一眼能看到「连的是哪台服务器、通不通」。
      连不上时给红色提示，避免用户以为是「没有数据」。
    */}
    <CloudBanner t={t} />

    {/*
      筛选区（需求）：界面照搬易班那 6 项，但数据来自本地、输入框用模糊匹配。
      替换掉原来的单个「关键词搜索」—— 那三个输入框已经覆盖了它的用途。
    */}
    <div className="dcu-sp-filters" data-dcu-sp-local-filters="">
      <Field label={t('student.college')}>
        <Select value={filterCollege} options={filterCollegeOptions} hint="全部"
          onChange={value => { setFilterCollege(value); setFilterMajor(''); setFilterClass('') }} />
      </Field>
      <Field label={t('student.major')}>
        <Select value={filterMajor} options={filterMajorOptions} hint={filterCollege === '' ? '先选学院' : '全部'}
          disabled={filterCollege === ''}
          onChange={value => { setFilterMajor(value); setFilterClass('') }} />
      </Field>
      <Field label={t('student.class')}>
        <Select value={filterClass} options={filterClassOptions} hint={filterMajor === '' ? '先选专业' : '全部'}
          disabled={filterMajor === ''}
          onChange={setFilterClass} />
      </Field>
      <Field label={t('student.studentNo')}>
        <input value={filterStudentNo} data-dcu-sp-local-filter-no=""
          placeholder="模糊匹配" onChange={event => setFilterStudentNo(event.target.value)} />
      </Field>
      <Field label={t('student.name')}>
        <input value={filterName} data-dcu-sp-local-filter-name=""
          placeholder="模糊匹配" onChange={event => setFilterName(event.target.value)} />
      </Field>
      <Field label={t('student.idCard')}>
        <input value={filterIdCard} data-dcu-sp-local-filter-cert=""
          placeholder="模糊匹配" onChange={event => setFilterIdCard(event.target.value)} />
      </Field>
      {/* 清除：一键恢复「全部」 */}
      <div className="dcu-sp-actions-row">
        {/* 需求：搜索按钮紧跟在「清除」旁边，别跟下面的操作按钮混在一起 */}
        <button type="button" className="dcu-ttv-reload" data-dcu-sp-local-filter-clear=""
          onClick={clearSearch}>清除</button>
        <button type="button" className="dcu-ttv-apply" data-dcu-sp-cloudsearch=""
          disabled={busy || searching}
          onClick={() => { void search(true) }}>
          {searching ? '搜索中…' : t('student.doSearch')}
        </button>
      </div>
    </div>

    <div className="dcu-sp-toolbar" data-dcu-sp-local-toolbar="">
      <button type="button" className="dcu-ttv-apply" onClick={startAdd}
        disabled={busy}>{t('student.add')}</button>

      {/* 下载导入模板：每次实时从云端拉字典生成 */}
      <button type="button" className="dcu-ttv-reload" data-dcu-sp-template=""
        disabled={busy} onClick={() => { void downloadTemplate() }}>
        下载导入模板
      </button>

      {/* 通过 Excel 批量导入 */}
      <label className="dcu-sp-import">
        <input type="file" accept=".xlsx,.xlsm" data-dcu-sp-import=""
          onChange={event => {
            const file = event.target.files?.[0]
            if (file !== undefined) setExcelFile(file)
            event.target.value = ''
          }} />
        <span>通过 Excel 批量导入</span>
      </label>

      {/* 批量导入个人照片（多选） */}
      <label className="dcu-sp-import">
        <input type="file" accept=".jpg,.jpeg,.png,.webp,.bmp" multiple
          data-dcu-sp-import-photos=""
          onChange={event => {
            const picked = Array.from(event.target.files ?? [])
            /* 选完直接传，不用二次确认 —— 传完弹结果框看哪几张没成功 */
            if (picked.length > 0) void uploadPhotos(picked)
            event.target.value = ''
          }} />
        <span>批量导入个人照片</span>
      </label>

      {/* 搜索按钮已移到筛选行（紧跟在「清除」旁边） */}
      {/* 字典管理已删除（需求）：字典统一在云端维护，插件里不提供修改入口 */}
      {/*
        批量导出：先弹字段选择框（需求：可以选导出哪些字段），
        确认后由对话框自己触发下载。
        导出的是 .xlsx —— 所有字段按**文本**存，身份证/学号/电话不会变形。
      */}
      <button type="button" className="dcu-ttv-reload dcu-sp-export" data-dcu-sp-export=""
        onClick={() => setExportOpen(true)}>批量导出</button>
    </div>

    <p className="dcu-sp-hint" data-dcu-sp-local-hint="">{t('student.localHint')}</p>

    {notice !== '' && <p className="dcu-sp-notice-line" data-dcu-sp-notice="">{notice}</p>}
    {error !== '' && <p className="dcu-sp-error" role="alert" data-dcu-sp-error="">{error}</p>}
    {(state === 'loading' || searching) && <LoadingBar testId="student-local" label={t('student.loadingLocal')} />}

    {/*
      「还没查」和「查了没结果」必须分开：
        · 还没查 → 引导老师去选班级 / 填条件（不是错误，别用红字）
        · 查了没结果 → 说"没有符合条件的学生"
      混在一起会让老师以为系统搜坏了。
    */}
    {blocked === undefined && !searching && !searched && <div className="dcu-sp-blocked"
      data-dcu-sp-notsearched="">
      <p>{t('student.needSearch')}</p>
    </div>}
    {blocked === undefined && !searching && searched && students.length === 0 && <div
      className="dcu-sp-blocked" data-dcu-sp-empty="">
      <p>{t('student.noResult')}</p>
      <button type="button" className="dcu-ttv-reload"
        data-dcu-sp-clear="" onClick={clearSearch}>
        {t('student.clearFilter')}
      </button>
    </div>}

    {/*
      未登录 / 没分配班级：**只在数据区**给提示，页面其它部分照常可用。
      登录成功后 `blocked` 变成 undefined，上面的 effect 会自动重新拉数据。
    */}
    {blocked !== undefined && <div className="dcu-sp-blocked" data-dcu-sp-blocked={blocked}>
      <p>
        {blocked === 'noClasses'
          ? t('loginHub.xsg.noClasses')
          : blocked === 'mustChangePassword'
            ? t('student.gateChangePassword')
            : t('student.gateNeedLogin')}
      </p>
      {blocked !== 'noClasses' && <button
        type="button"
        className="dcu-ttv-apply"
        data-dcu-sp-blocked-login=""
        onClick={() => { openLoginHub('xiaoshigong') }}
      >
        {blocked === 'mustChangePassword' ? t('student.gateChangePasswordAction') : t('student.gateOpen')}
      </button>}
    </div>}

    {/*
      71 字段编辑区：**模态框**（需求）。

      原来它是页内一块区域，字段一多就把下面的列表挤走、还得整页滚动。
      现在是独立遮罩 + 居中面板：
        - 面板宽高有上限（`min(1100px,100%)` / `min(820px,92vh)`）
        - **中间内容区自己滚**（.dcu-stf-body 的 overflow-y:auto）
        - 头（学生名）和底（取消/保存）固定，滚的时候始终可见

      分组切换、按类型渲染控件、身份证自动带出、户籍判断都在
      StudentFormPanel 里 —— 塞本文件会失控。
    */}
    {editing !== undefined && <div className="dcu-sp-modal-mask" role="dialog" aria-modal="true"
      aria-label={editingId === '' ? '新增学生' : '编辑学生'} data-dcu-sp-editor="">
      <div className="dcu-sp-modal">
        <div className="dcu-sp-modal-head">
          <strong>{editingId === '' ? '新增学生' : '编辑学生'}</strong>
          <button type="button" className="dcu-exp-close" aria-label={t('timetable.export.close')}
            onClick={() => { setEditing(undefined); setEditingId('') }}>×</button>
        </div>
        <div className="dcu-sp-modal-body">
          <StudentFormPanel
            t={t}
            form={editing}
            dicts={dicts}
            nodes={nodes}
            fieldErrors={fieldErrors}
            onChange={(key, value) => {
              setEditing(prev => ({ ...(prev ?? {}), [key]: value }))
              /* 用户一改就清掉这个字段的报错，别一直红着 */
              setFieldErrors(prev => {
                if (prev[key] === undefined) return prev
                const next = { ...prev }
                delete next[key]
                return next
              })
            }}
            /*
             * 批量写入：户籍三项必须和户口本地址在同一次 state 更新里落下去。
             * 分开发多次 onChange 会被批处理合并、互相覆盖（见 StudentFormPanel 的注释）。
             */
            onChangeMany={patch => {
              /*
               * `Partial<Record<…, string>>` 展开后值可能是 undefined，
               * 而表单 state 是 `Record<string, string>`，所以剔掉空值再合并。
               */
              const clean: Record<string, string> = {}
              for (const [key, value] of Object.entries(patch)) {
                if (value !== undefined) clean[key] = value
              }
              setEditing(prev => ({ ...(prev ?? {}), ...clean }))
              setFieldErrors(prev => {
                const keys = Object.keys(clean)
                if (keys.every(key => prev[key] === undefined)) return prev
                const next = { ...prev }
                for (const key of keys) delete next[key]
                return next
              })
            }}
            /*
             * 失焦即校验（需求）：不让用户等到点保存才知道哪里不对。
             * 规则在 schema 里，纯前端判断，不发请求。
             */
            onBlurField={(key, value) => {
              /*
               * 空格清理已经由 StudentFormPanel 在失焦时做完
               *（那里有 onChange，能直接把清理后的值回写到输入框）。
               * 这里只负责**用清理后的值做校验**。
               *
               * 不清理就校验的话，「  张三  」会因首尾空格被判不合格，
               * 而数据本身是好的。
               */
              const issue = checkField(key, cleanFieldValue(key, value))
              setFieldErrors(prev => {
                const next = { ...prev }
                if (issue === undefined) delete next[key]
                else next[key] = issue.message
                return next
              })
            }}
            onSave={() => { void save() }}
            onCancel={closeDialog}
            busy={busy}
            error={error}
            /* 详情弹框默认只读；新增时 readOnly=false 且 editing=true */
            readOnly={readOnly}
            editing={editingId !== ''}
            onToggleEdit={toggleEdit}
            /*
             * 「易班信息」只在**详情**里显示（新增时还没有这个人，
             * 传 undefined 就不渲染第一层选项卡）。
             */
            yibanSlot={editingId === '' ? undefined : <YibanTab
              t={t}
              student={students.find(row => row.id === editingId) ?? (editing as unknown as LocalStudent)}
            />}
            topTab={topTab}
            onTopTabChange={setTopTab}
            pendingPhoto={pendingPhoto}
            onPickPhoto={setPendingPhoto}
            /* 点照片看大图；「待保存」那张也在内（传的是图片地址，不是 id） */
            onPreviewPhoto={(src, name) => setFormPhoto({ src, name })}
            /* 「同身份证地址」：一次写多个字段，所以不能用单字段的 onChange */
            onSync={(key, value) => setEditing(prev => ({ ...(prev ?? {}), [key]: value }))}
          />
        </div>
      </div>

      {/*
        编辑弹窗里点开照片看的灯箱（需求：选完能放大确认）。
        只有一张，所以 images 就一个元素 —— ImageLightbox 没有多图时
        不显示左右箭头，行为和预期一致。
      */}
      {formPhoto !== undefined && <ImageLightbox
        t={t}
        images={[{ id: 'form-photo', name: formPhoto.name, url: formPhoto.src }]}
        initialId="form-photo"
        onClose={() => setFormPhoto(undefined)}
      />}
    </div>}

    {/*
      Toast（需求：切换状态/保存成功/保存失败都要提示）。
      放在最外层，用 Z.alert 层级，保证盖在详情弹框之上。
    */}
    <ToastHost toast={toast.current} />

    {/*
      保存失败汇总。必须**盖在新增弹框之上** ——
      挂 data-layer="alert" 走 Z.alert（1500）；通用弹框层是 1200、
      新增弹框是 1260，之前它被压在下面，用户点了保存以为没反应。
      层级统一由 dialog-style 的 Z 表管，不再各处写数字。
    */}
    {saveFailure !== undefined && <div className="dcu-exp-mask" role="alertdialog" aria-modal="true"
        data-layer="alert"
        data-dcu-sp-savefail="" onClick={() => setSaveFailure(undefined)}>
        <div className="dcu-exp-panel" style={{ maxWidth: 460 }} onClick={event => event.stopPropagation()}>
          <div className="dcu-exp-head">
            <strong>无法保存</strong>
            <button type="button" className="dcu-exp-close" aria-label={t('timetable.export.close')}
              onClick={() => setSaveFailure(undefined)}>×</button>
          </div>
          <div style={{ padding: '12px 16px', fontSize: 12.5, lineHeight: '20px', maxHeight: '50vh', overflowY: 'auto' }}>
            <p style={{ margin: '0 0 8px' }}>{saveFailure.message}</p>
            {saveFailure.items.length > 0 && <ul style={{ margin: 0, paddingLeft: 18 }}>
              {saveFailure.items.map(item => <li key={item.label} style={{ marginBottom: 4 }}>
                <strong>{item.label}</strong>：{item.text}
                {item.tab !== '' && <span style={{ color: '#78857e' }}>（在「{item.tab}」）</span>}
              </li>)}
            </ul>}
          </div>
          <div className="dcu-sp-editor-actions" style={{ justifyContent: 'flex-end', padding: '0 16px 14px' }}>
            <button type="button" className="dcu-ttv-apply"
              onClick={() => setSaveFailure(undefined)}>{t('student.gotIt')}</button>
          </div>
        </div>
      </div>}

    {state === 'ready' && students.length === 0 && <p className="dcu-sp-idle" data-dcu-sp-local-empty="">
      {t('student.localEmpty')}
    </p>}

    {state === 'ready' && students.length > 0 && <div className="dcu-sp-table-wrap">
      {/*
        列顺序和易班对齐（需求）：序号|照片|姓名|学号|性别|民族|政治面貌|
        班级|专业|身份证号|电话|操作。
        前 3 列（序号/照片/姓名）横向滚动时冻结。
      */}
      <table className="dcu-sp-table dcu-sp-frozen" data-dcu-sp-local-table="">
        <thead><tr>
          <th className="dcu-frozen-1">{t('student.colIndex')}</th>
          <th className="dcu-frozen-2">{t('student.colPhoto')}</th>
          <th className="dcu-frozen-3">{t('student.colName')}</th>
          <th>{t('student.colStudentNo')}</th>
          <th>{t('student.colGender')}</th>
          <th>{t('student.colNation')}</th>
          <th>{t('student.colPolitical')}</th>
          <th>{t('student.colClass')}</th>
          <th>{t('student.colMajor')}</th>
          <th>{t('student.colIdCard')}</th>
          <th>{t('student.colPhone')}</th>
          <th>{t('student.colAction')}</th>
        </tr></thead>
        <tbody>
          {visible.map((student, index) => <tr key={student.id} data-dcu-sp-local-id={student.id}>
            {/* 序号：每页从 1 开始（需求） */}
            <td className="dcu-frozen-1">{index + 1}</td>
            <td className="dcu-frozen-2">
              {/*
                照片走同源代理：照片目录在 C 盘，不在静态资源里。
                点开看大图 —— 和请假审批的附件预览是同一个控件
                （button 包 img + cursor:zoom-in + ImageLightbox）。
              */}
              {student.photo === undefined || student.photo === ''
                ? <span className="dcu-sp-thumb dcu-sp-thumb-empty" data-dcu-sp-local-thumb="none">—</span>
                : <button type="button" className="dcu-sp-thumb-btn dcu-sp-thumb-clickable"
                  data-dcu-sp-local-thumb="url"
                  title={`${student.name ?? ''}（点击放大）`}
                  onClick={() => setLocalLightboxId(student.id)}>
                  <img className="dcu-sp-thumb" loading="lazy"
                    src={`${CODEX_UI_API_ENDPOINTS.studentCloud}?${new URLSearchParams({ mode: 'photo', path: student.photo })}`}
                    alt={student.name ?? ''} />
                </button>}
            </td>
            <td className="dcu-frozen-3">{student.name || '—'}</td>
            <td>{student.studentNo || '—'}</td>
            <td>{student.gender || '—'}</td>
            <td>{student.nation || '—'}</td>
            <td>{student.political || '—'}</td>
            <td>{student.className || '—'}</td>
            <td>{student.major || '—'}</td>
            <td className="dcu-sp-idcard">{student.idCard || '—'}</td>
            <td>{student.phone || '—'}</td>
            <td className="dcu-sp-actions">
              <button type="button" className="dcu-sp-link" data-dcu-sp-local-detail=""
                onClick={() => startEdit(student)}>{t('student.detail')}</button>
              <button type="button" className="dcu-sp-link dcu-sp-danger"
                onClick={() => setPendingDelete(student)}
                disabled={busy}>{t('student.delete')}</button>
            </td>
          </tr>)}
        </tbody>
      </table>
    </div>}

    {/*
      本地学生的照片灯箱（需求：和教务那边一样能放大、能左右翻看）。

      只放**当前列表里有照片的学生**，这样翻看时不会翻到空白。
      用的是请假审批同一个 ImageLightbox，缩放/旋转/拖动都一致。
    */}
    {localLightboxId !== '' && <ImageLightbox
      t={t}
      images={students
        .filter(row => row.photo !== undefined && row.photo !== '')
        .map(row => {
          /*
           * 本地照片本来就由 Host 的同源接口提供（`mode=photo`），
           * 所以显示地址和下载地址是同一个 —— 不需要再套一层代理。
           */
          const src = `${CODEX_UI_API_ENDPOINTS.studentCloud}?${new URLSearchParams({ mode: 'photo', path: row.photo ?? '' })}`
          return { id: row.id, name: row.name ?? '', url: src, downloadUrl: src }
        })}
      initialId={localLightboxId}
      onClose={() => setLocalLightboxId('')}
    />}

    {exportOpen && <ExportDialog
      t={t}
      /*
       * 可选班级从**已加载的学生列表**里现取 ——
       * 那份数据本来就在手上，再打一次接口纯属浪费。
       * 排序后去重：下拉里按班级名排，找起来快。
       */
      classOptions={[...new Set(students.map(item => item.className).filter(name => name !== ''))].sort()}
      /* 本地导出要用的完整记录（已经在内存里，不用再请求） */
      students={students as unknown as readonly Record<string, unknown>[]}
      onClose={() => setExportOpen(false)}
      onDone={info => {
        toast.show(`已导出「${info.filename}」（${Math.round(info.size / 1024)} KB）`,
          'success')
      }}
    />}

    {/* 删除确认（需求：点删除要弹确认框，写明不可恢复） */}
    {pendingDelete !== undefined && <DeleteStudentDialog
      t={t}
      name={pendingDelete.name}
      studentNo={pendingDelete.studentNo}
      busy={busy}
      onCancel={() => setPendingDelete(undefined)}
      onConfirm={() => {
        const target = pendingDelete
        setPendingDelete(undefined)
        void remove(target)
      }}
    />}

    {/* Excel 批量导入：选了文件就弹预览框（先校验、再确认导入） */}
    {excelFile !== undefined && <ImportDialog
      t={t}
      file={excelFile}
      /*
       * 字典节点按 kind 分组传给弹窗 —— 本地预演要用它判断
       * 「填的学院/专业/班级在不在字典里、层级对不对」。
       *
       * `nodes` 是扁平数组（每个带 kind），这里转成
       * `{ college: [...], major: [...], ... }` 的形状。
       */
      dictNodes={(() => {
        const grouped: Record<string, { id: string; name: string; parentId?: string | null }[]> = {}
        for (const node of nodes) {
          const list = grouped[node.kind] ?? []
          list.push({ id: node.id, name: node.name, parentId: node.parentId })
          grouped[node.kind] = list
        }
        return grouped
      })()}
      onClose={() => setExcelFile(undefined)}
      onDone={(result, options) => {
        /*
         * **有失败行就别关弹窗**。
         *
         * 以前这里无条件 setExcelFile(undefined)，于是「成功 64 / 失败 136」
         * 这种情况弹窗连同失败明细瞬间消失，老师根本不知道哪些行没导进去。
         * 现在由弹窗告诉我们 keepOpen：
         *   · 全部成功 → 关掉，列表已经刷新
         *   · 有失败   → 留在原地，让老师看明细、点「下载失败明细」
         */
        if (!options.keepOpen) setExcelFile(undefined)
        setNotice(`导入完成：成功 ${result.success} 条，失败 ${result.failed} 条`)
        /*
         * 刷新列表 —— 用**当前筛选条件重新查**，而不是 reload。
         *
         * 导入成功后直接清空重查会丢掉老师的筛选（比如他正看着某个班），
         * 而且列表里突然出现全校数据又成了我们想避免的负载。
         */
        if (searched) void search()
      }}
    />}

    {/*
      照片批量上传的结果。
      匹配不上的和格式不对的分别列出来 —— 能传的已经传进去了，
      这里只是告诉老师哪几张没成功。
    */}
    {photoResult !== undefined && <div className="dcu-impdlg-mask"
      onClick={event => {
        if (event.target === event.currentTarget) setPhotoResult(undefined)
      }}>
      <div className="dcu-impdlg" role="dialog" aria-modal="true"
        data-dcu-photo-result="">
        <h3 className="dcu-impdlg-title">照片上传结果</h3>
        <div className="dcu-impdlg-summary">
          <span>共 <strong>{photoResult.total}</strong> 张</span>
          <span className="dcu-impdlg-ok">成功 {photoResult.saved}</span>
          {photoResult.unmatched.length > 0 && <span className="dcu-impdlg-bad">
            没找到学生 {photoResult.unmatched.length}
          </span>}
          {photoResult.rejected.length > 0 && <span className="dcu-impdlg-bad">
            格式不对 {photoResult.rejected.length}
          </span>}
        </div>
        <div className="dcu-impdlg-body">
          {photoResult.items.map(item => <div key={item.photo}
            className="dcu-impdlg-row" data-ok="true">
            <span className="dcu-impdlg-lineno">{item.file}</span>
            <span className="dcu-impdlg-ok-text">
              → {item.name}（{item.studentNo}）
              {item.matchedBy === 'studentNo' ? '（按学号匹配）' : ''}
            </span>
          </div>)}
          {photoResult.unmatched.map(item => <div key={item.file}
            className="dcu-impdlg-row" data-ok="false">
            <span className="dcu-impdlg-lineno">{item.file}</span>
            <ul className="dcu-impdlg-errors"><li>{item.reason}</li></ul>
          </div>)}
          {photoResult.rejected.map(item => <div key={item.file}
            className="dcu-impdlg-row" data-ok="false">
            <span className="dcu-impdlg-lineno">{item.file}</span>
            <ul className="dcu-impdlg-errors"><li>{item.reason}</li></ul>
          </div>)}
        </div>
        <div className="dcu-impdlg-actions">
          {/* 全部结果导出成 Excel，老师方便对照检查 */}
          <button type="button" className="dcu-impdlg-download"
            data-dcu-photo-report=""
            onClick={() => downloadPhotoReport(photoResult)}>
            下载上传报告
          </button>
          <button type="button" className="dcu-impdlg-submit"
            data-dcu-photo-result-close=""
            onClick={() => setPhotoResult(undefined)}>知道了</button>
        </div>
      </div>
    </div>}

    {state === 'ready' && students.length > 0 && visible.length === 0 && <p className="dcu-sp-idle">
      {t('student.noMatch')}
    </p>}
  </>
}

// ------------------------------------------------------------------ 外层

export function StudentProfileView({ t, onLeave }: {
  t: TranslateNS<typeof NS>
  /**
   * 「离开，不登录」/「没分配班级」时的出口：退回会话页。
   *
   * 强制登录弹窗不能关（用户被挡住），但**必须留一个不登录也能走的路**，
   * 否则用户只能关掉整个 DSH。见 `login-hub.ts::openLoginHub` 的 locked 参数。
   */
  onLeave?: () => void
}) {
  /*
   * 选项卡状态也要跨挂载保留：宿主切回对话再进来是全新挂载，
   * 用 keep-alive 记住上次停在哪一栏，不会跳回默认。
   *
   * 初值优先取整屏缓存里的 tab（那份已含筛选与列表），
   * 再用通用持久化记住，两者都失效时回到易班栏。
   */
  const [tab, setTabState] = usePersistentState<Tab>(
    'student-profile/tab',
    () => normalizeTab(readStudentCache()?.tab) ?? 'yiban',
  )
  /** 切栏时同步写进 localStorage 缓存，保证刷新页面后也记得住。 */
  const setTab = (next: Tab): void => {
    setTabState(next)
    const cached = readStudentCache()
    if (cached !== undefined) writeStudentCache({ ...cached, tab: next })
  }

  /*
   * ============ 小石工账号：没登录就整页拦住 ============
   *
   * 需求原话：**弹出统一的登录窗口，可以关闭**。
   *
   * ## 为什么在**页面**这一层拦，而不是在数据栏里
   *
   * 这一页有**两个**数据来源：
   *   · 小石工云端数据 —— 要小石工账号
   *   · 易班采集数据   —— 要易班账号
   * 但两者都读「学生」这类敏感数据。统一用**小石工账号**把整页挡住，
   * 比"这一栏要这个、那一栏要那个"清楚得多，也不会出现
   * 用户切到另一栏就看到数据的情况。
   *
   * ## 可以关闭，不需要离开出口
   *
   * 以前做成了强制模式（不能关、要「离开，不登录」才能走），
   * 那是多余的 —— 关掉弹窗后页面本来就只有一行「需要登录」的说明，
   * 没有任何数据。用户想关就关，想登再点按钮。
   */
  const hub = useLoginHub()
  const xsg = hub.status.xiaoshigong
  const xsgSignedIn = xsg.kind === 'in'
  /** 已登录但一个班都没分配：不能让他看到空表格，要说清楚。 */
  const noClasses = xsgSignedIn
    && hub.extra.xiaoshigong.role !== 'admin'
    && (hub.extra.xiaoshigong.classes ?? []).length === 0
  /** 查询中：先别弹，避免"闪一下登录框" */
  const checking = xsg.kind === 'checking'
  /**
   * 进页面时自动弹过一次没有。
   *
   * 为什么要有它：用户点 × 关掉弹窗后，如果每次重渲染又弹一次，
   * 那个 × 就形同虚设 —— 他会觉得关不掉。
   * 所以每次进入这一页只自动弹**一次**，之后靠页面上的按钮手动打开。
   */
  const autoOpened = useRef(false)

  /*
   * 进页面时**自己查一次**小石工登录态。
   *
   * 不能只指望侧栏那个 `ensureLoginStatusLoaded()`：
   * 它只在侧栏挂载时调，而且一旦状态已经是 `checking` 就直接返回。
   * 如果有人先点过「登录」按钮触发过一轮刷新、之后状态卡在 checking，
   * 这一页就会永远显示"正在检查登录状态"，永远不弹登录框 ——
   * 用户看到的就是"还是老样子"。
   *
   * 这里显式只查 `xiaoshigong` 一个 —— 这一页不关心 DeepSeek/易班/教务。
   */
  useEffect(() => {
    if (xsg.kind !== 'checking') return
    void refreshLoginStatus(['xiaoshigong'])
  }, [xsg.kind])

  /*
   * 弹统一登录窗口（可关闭）：只在**确定没登录**时自动弹一次。
   *
   * 查询中不弹 —— 否则每次进页面都会闪一下。
   * 只自动弹一次（autoOpened）—— 否则用户点 × 之后每次重渲染又弹，
   * 那个 × 就形同虚设。
   */
  useEffect(() => {
    if (checking || xsgSignedIn) return
    if (autoOpened.current) return
    autoOpened.current = true
    openLoginHub('xiaoshigong')
  }, [checking, xsgSignedIn])

  /*
   * ============ 换账号 → 换人 → 换数据 ============
   *
   * 用户实测反馈：「切换到 admin 账号，学生资料里的权限还是上一个账号的」。
   *
   * 原因不止缓存：`CloudStudentPanel` 里那份学生列表、字段定义、字典，
   * 都是**组件状态**。只要组件没被卸载（工作台标签页常驻），
   * 换账号后它们原样留着 —— 显示的仍是上一个人的班级和学生。
   *
   * 这比"没刷新"严重得多：看起来像权限失效，实际是把别人的数据摆出来了。
   *
   * 修法：把「当前是谁」当 key 传给面板，换人时整块重新挂载 ——
   * 状态、缓存、请求全部跟着重置。比逐个清状态可靠得多。
   */
  const currentOwner = xsgSignedIn
    ? (hub.extra.xiaoshigong.displayName ?? hub.extra.xiaoshigong.role ?? '')
    : ''

  /*
   * ============ 未登录也照常渲染页面 ============
   *
   * 原来这里是 `if (checking || !xsgSignedIn) return <拦截页>`，
   * 整页白掉只剩一行提示。反馈很明确：**界面应该能正常加载**。
   *
   * 所以放开：
   *   · 页面骨架、两个选项卡、筛选栏、按钮 —— 全部正常显示
   *   · 只有「拿数据」的地方才需要登录，未登录时在那里给提示 + 登录按钮
   *   · 登录窗口照样自动弹一次，关掉也不影响浏览界面
   *
   * 这也更符合使用习惯：老师想先看看这个功能长什么样，
   * 不该被一个弹窗挡住整页。
   */
  /**
   * 首次登录还没改初始密码。
   *
   * 后端在改掉之前拒绝所有数据接口 —— 所以这里也不发请求，
   * 直接给「去改密码」的入口，别让老师对着一堆 403 发呆。
   */
  const mustChangePassword = xsgSignedIn
    && hub.extra.xiaoshigong.mustChangePassword === true
  /** 云端数据这一栏当前能不能拿数据：没登录 / 没分班 / 还没改初始密码 都不行。 */
  const cloudBlocked = !xsgSignedIn || noClasses || mustChangePassword

  return <div className="dcu-sp-page" data-dcu-sp-page="">
    <style>{TIMETABLE_SHARED_STYLE}{EXPORT_STYLE}{LOADING_STYLE}{SP_STYLE}{CLOUD_BANNER_STYLE}{EXPORT_DIALOG_STYLE}{IMPORT_DIALOG_STYLE}{DELETE_DIALOG_STYLE}</style>
    <div className="dcu-sp-tabs" role="tablist" data-dcu-sp-tabs="">
      {/* 需求：本地自建数据在第一栏，易班采集数据在第二栏 */}
      <button type="button" role="tab" aria-selected={tab === 'cloud'}
        data-dcu-sp-tab="cloud" data-active={tab === 'cloud'}
        onClick={() => setTab('cloud')}>{t('student.tabCloud')}</button>
      <button type="button" role="tab" aria-selected={tab === 'yiban'}
        data-dcu-sp-tab="yiban" data-active={tab === 'yiban'}
        onClick={() => setTab('yiban')}>{t('student.tabYiban')}</button>
    </div>
    {/* 两个面板都常驻，切回来不用重新拉数据 */}
    <div className="dcu-sp-panel" hidden={tab !== 'yiban'} data-dcu-sp-panel="yiban">
      <YibanPanel t={t} />
    </div>
    <div className="dcu-sp-panel" hidden={tab !== 'cloud'} data-dcu-sp-panel="cloud">
      {/*
        `key` 用当前登录人 —— 换账号时 React 会卸载重建整个面板，
        学生列表、字段定义、字典、筛选条件全部重置，
        不会残留上一个人的数据。
      */}
      <CloudStudentPanel key={`cloud-${currentOwner}`} t={t} blocked={
        cloudBlocked
          ? mustChangePassword ? 'mustChangePassword' : noClasses ? 'noClasses' : 'needLogin'
          : undefined
      } />
    </div>
  </div>
}

/** 弹窗样式复用导出对话框的 `dcu-exp-*`，这里只补本页面自己的。 */
/*
 * 弹框样式已统一到 dialog-style.ts。
 *
 * 之前这里自己定义了一份 `.dcu-exp-*`，和 BatchExportDialog 那份**不一致**
 *（圆角 14px vs 12px、头部内边距也不同），于是同一个登录框在
 * 学生资料和请假审批里长得不一样。现在统一引用同一份。
 */
const EXPORT_STYLE = DIALOG_SHARED_STYLE

const SP_STYLE = `
/* 未登录 / 没班级：只在数据区提示，不影响页面其余部分 */
.dcu-sp-blocked{display:flex;flex-direction:column;align-items:center;gap:12px;margin:28px auto;padding:20px 24px;max-width:520px;border-radius:12px;border:1px dashed rgba(0,0,0,.16);text-align:center}
body[data-ds-dark-theme] .dcu-sp-blocked{border-color:rgba(255,255,255,.2)}
.dcu-sp-blocked p{margin:0;font-size:13px;line-height:20px;color:var(--dcu-ttv-slot,#5b6961)}
body[data-ds-dark-theme] .dcu-sp-blocked p{color:rgba(255,255,255,.65)}
/* 整页拦截：没登录 / 没分配班级时的占位页 */
.dcu-sp-gate{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;min-height:60vh;text-align:center}
.dcu-sp-gate-text{margin:0;font-size:13px;line-height:20px;color:var(--dcu-ttv-slot,#5b6961);max-width:420px}
body[data-ds-dark-theme] .dcu-sp-gate-text{color:rgba(255,255,255,.6)}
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
/*
 * 下拉框未选时**不再染灰**（需求：字体颜色要和后面的输入框一致）。
 * 之前这里是 #a8b3ad 的浅灰，看起来像禁用态，和旁边的学号/姓名输入框
 * 不是一个颜色。现在沿用输入框的字色，只有真正 disabled 才变淡。
 */
.dcu-sp-field select[data-empty=true]{color:inherit}
.dcu-sp-summary{display:flex;gap:10px;align-items:baseline;font-size:12px;color:var(--dcu-ttv-slot,#5b6961)}
.dcu-sp-summary span:first-child{font-weight:600;color:var(--dcu-ttw-head,#41524a)}
body[data-ds-dark-theme] .dcu-sp-summary,body[data-ds-dark-theme] .dcu-sp-summary span:first-child{color:#c3cec7}
.dcu-sp-table-wrap{min-height:0;flex:1;overflow:auto;border-radius:10px;border:1px solid rgba(0,0,0,.08)}
body[data-ds-dark-theme] .dcu-sp-table-wrap{border-color:rgba(255,255,255,.1)}
.dcu-sp-table{width:100%;border-collapse:collapse;font-size:12.5px}
/*
  冻结列（需求：横向滚动时序号/照片/姓名固定）。
  用 position:sticky + left 偏移 + 较高 z-index；
  表头本身也是 sticky（top:0），所以要更靠上层，否则滚动时被行盖住。

  背景必须显式给 —— sticky 元素默认透明，滚动内容会从下面透出来。
*/
.dcu-sp-frozen .dcu-frozen-1,
.dcu-sp-frozen .dcu-frozen-2,
.dcu-sp-frozen .dcu-frozen-3{position:sticky;background:#fff}
.dcu-sp-frozen .dcu-frozen-1{left:0;z-index:3;width:52px;text-align:right}
.dcu-sp-frozen .dcu-frozen-2{left:52px;z-index:3;width:56px}
.dcu-sp-frozen .dcu-frozen-3{left:108px;z-index:3;min-width:88px;box-shadow:1px 0 0 rgba(0,0,0,.06)}
body[data-ds-dark-theme] .dcu-sp-frozen .dcu-frozen-1,
body[data-ds-dark-theme] .dcu-sp-frozen .dcu-frozen-2,
body[data-ds-dark-theme] .dcu-sp-frozen .dcu-frozen-3{background:#171c19}
body[data-ds-dark-theme] .dcu-sp-frozen .dcu-frozen-3{box-shadow:1px 0 0 rgba(255,255,255,.08)}
/* 表头的冻结列要再高一层，才能盖住粘顶的表头本身 */
.dcu-sp-frozen th.dcu-frozen-1,
.dcu-sp-frozen th.dcu-frozen-2,
.dcu-sp-frozen th.dcu-frozen-3{background:color-mix(in srgb,#15a93c 7%,#fff);z-index:5}
body[data-ds-dark-theme] .dcu-sp-frozen th.dcu-frozen-1,
body[data-ds-dark-theme] .dcu-sp-frozen th.dcu-frozen-2,
body[data-ds-dark-theme] .dcu-sp-frozen th.dcu-frozen-3{background:rgba(21,169,60,.16)}
/* 悬停时冻结列跟着变色，否则会出现一条白条卡在中间 */
.dcu-sp-frozen tbody tr:hover .dcu-frozen-1,
.dcu-sp-frozen tbody tr:hover .dcu-frozen-2,
.dcu-sp-frozen tbody tr:hover .dcu-frozen-3{background:color-mix(in srgb,#15a93c 6%,#fff)}
body[data-ds-dark-theme] .dcu-sp-frozen tbody tr:hover .dcu-frozen-1,
body[data-ds-dark-theme] .dcu-sp-frozen tbody tr:hover .dcu-frozen-2,
body[data-ds-dark-theme] .dcu-sp-frozen tbody tr:hover .dcu-frozen-3{background:#1f2521}

.dcu-sp-table th{position:sticky;top:0;z-index:1;text-align:left;padding:8px 10px;font-weight:600;background:color-mix(in srgb,#15a93c 7%,#fff);color:var(--dcu-ttw-head,#41524a);white-space:nowrap}
body[data-ds-dark-theme] .dcu-sp-table th{background:rgba(21,169,60,.16);color:#c3cec7}
.dcu-sp-table td{padding:7px 10px;border-top:1px solid rgba(0,0,0,.06);vertical-align:top}
body[data-ds-dark-theme] .dcu-sp-table td{border-top-color:rgba(255,255,255,.08)}
.dcu-sp-table tbody tr:hover{background:rgba(21,169,60,.06)}
.dcu-sp-num{color:var(--dcu-ttv-slot,#9aa0a1);width:44px}
/* 列表缩略图：小方图，没照片时给个破折号占位 */
.dcu-sp-thumb{width:28px;height:36px;border-radius:3px;object-fit:cover;display:block;background:rgba(0,0,0,.05)}
body[data-ds-dark-theme] .dcu-sp-thumb{background:rgba(255,255,255,.08)}
.dcu-sp-thumb-empty{display:grid;place-items:center;font-size:11px;color:var(--dcu-ttv-slot,#c0c8c3)}
/* 可点开看大图：给指针和悬停反馈，不然没人知道能点 */
.dcu-sp-thumb-clickable{cursor:zoom-in}
.dcu-sp-thumb-clickable:hover{outline:2px solid rgba(21,169,60,.55);outline-offset:1px}
/* 包住缩略图的按钮：去掉默认样式，让 28×36 的图看起来还是原来那样 */
.dcu-sp-thumb-btn{
  appearance:none;-webkit-appearance:none;padding:0;border:0;background:transparent;
  display:block;line-height:0;border-radius:3px;
}
.dcu-sp-thumb-btn:focus-visible{outline:2px solid #15a93c;outline-offset:2px}
.dcu-sp-idcard{font-variant-numeric:tabular-nums;white-space:nowrap}
/* 补齐详情期间的进度提示 */
/* 分页条 */
.dcu-sp-pager{display:flex;align-items:center;gap:10px;flex:none;padding:4px 0}
.dcu-sp-pager-text{font-size:12px;color:var(--dcu-ttv-slot,#5b6961);font-variant-numeric:tabular-nums}
.dcu-sp-enriching{font-size:11.5px;color:#a56a00;font-variant-numeric:tabular-nums}
body[data-ds-dark-theme] .dcu-sp-enriching{color:#f0b455}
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
/* 编辑器 → 已改为模态框，样式见下方 dcu-sp-modal-* */
.dcu-sp-editor-grid{display:flex;flex-wrap:wrap;gap:8px 10px}
.dcu-sp-editor-actions{display:flex;gap:8px;margin-top:10px}
/*
  模态框：遮罩铺满视口，面板居中。
  面板用 grid 三行（头 / 内容 / 底），中间行 minmax(0,1fr) —— 这是让
  内容区**能够滚动**的关键（grid/flex 子项默认不肯缩，不加 minmax(0,…)
  会撑破面板、把底部按钮顶出屏幕）。
*/
.dcu-sp-modal-mask{position:fixed;inset:0;z-index:${Z.dialogNested};display:grid;place-items:center;padding:24px;background:rgba(12,20,16,.5);-webkit-backdrop-filter:blur(3px);backdrop-filter:blur(3px)}
.dcu-sp-modal{
  display:grid;grid-template-rows:auto minmax(0,1fr);
  width:min(1120px,100%);height:min(840px,92vh);border-radius:16px;
  background:var(--dsw-alias-bg-base,#fff);
  box-shadow:0 32px 80px rgba(16,24,20,.32),0 2px 8px rgba(16,24,20,.12);
  overflow:hidden;
}
body[data-ds-dark-theme] .dcu-sp-modal{background:#1e2222}
.dcu-sp-modal-head{
  display:flex;align-items:center;gap:12px;
  padding:18px 24px 16px;border-bottom:1px solid rgba(0,0,0,.08);
}
.dcu-sp-modal-head strong{
  flex:1;font-size:17px;font-weight:600;letter-spacing:.01em;
}
body[data-ds-dark-theme] .dcu-sp-modal-head{border-bottom-color:rgba(255,255,255,.1)}
/*
  内容区：flex + min-height:0 是关键。
  grid 的中间行给了 minmax(0,1fr)，这里再 flex:1 + min-height:0，
  表单内部的 .dcu-stf-scroll 才能真正拿到确定高度并滚动。
  少任何一层 min-height:0，子元素就会撑破面板、把底部按钮顶出屏幕。
*/
.dcu-sp-modal-body{min-height:0;overflow:hidden;display:flex;flex-direction:column;padding:0 24px}
@media (max-width:640px){
  .dcu-sp-modal-mask{padding:0}
  .dcu-sp-modal{width:100%;height:100vh;border-radius:0}
  .dcu-sp-modal-head{padding:14px 16px}
  .dcu-sp-modal-body{padding:0 16px}
}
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
/*
  主按钮/次按钮统一用 TIMETABLE_SHARED_STYLE 里的 .dcu-ttv-apply / .dcu-ttv-reload，
  这里不再重复定义，只补一个禁用态。 */
.dcu-ttv-reload:disabled{opacity:.55;cursor:not-allowed}
`
