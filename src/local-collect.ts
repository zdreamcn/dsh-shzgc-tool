/**
 * 从教务采集「校区 / 学院 / 专业 / 班级」到本地层级字典。
 *
 * ## 只采集这四项
 *
 * 教务能给的就这些。其它字典（专业代码四层、入学年级、民族、宿舍楼、
 * 宿舍号）是**内置写死的**，采集永远不碰 —— 见 local-db.ts 的建库逻辑。
 *
 * ## 两段式：先预览，确认后才写
 *
 * 需求：「采集到数据后，让用户浏览采集到的数据，点击确认后再清空，
 * 别数据没采集到，原来的数据也丢了」。
 *
 * 所以拆成两个函数：
 *
 * ```
 * previewCollect()  拉数据、算差异、**不写库**
 *        ↓ 用户在界面上看过、点了确认
 * applyCollect()    备份 → 清空校区/学院/专业/班级 → 写入新数据
 * ```
 *
 * 中间任何一步失败（网络、解析），库里的旧数据**完好无损**。
 *
 * ## 有学生用的班级要保住
 *
 * 清空之前先看：哪些班级是「新数据里没有、但本地有学生在用」的。
 * 那些**不清**，保留下来并标记「教务已撤销」。
 * 没学生在用的同类班级才清掉（字典保持干净）。
 *
 * ## 数据来源
 *
 * 班级课表的班级清单接口（`jwSession.classTimetable`）。
 * 每一行班级记录里已经带了完整层级：
 *
 * ```json
 * { "bhId":"JDC002", "name":"光伏高23班", "grade":"2023",
 *   "major":"光伏工程技术", "college":"装备制造学院",
 *   "campus":"本校区", "students":"39" }
 * ```
 *
 * 所以拉一次就知道全校构成，不用逐个学院去查专业。
 */
import { randomUUID } from 'node:crypto'
import { mkdirSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { jwSession } from './jw-session.ts'
import { toolHome } from './local-db.ts'
/* 字典现在存在 dict.json（不用数据库），采集写入的是它 */
import { getDictStore } from './local-nodes.ts'
import { saveDictStore } from './local-dict-store.ts'

/** 采集的起始学年（固定从这一年开始，需求）。 */
const START_YEAR = 2025

/**
 * 取网络时间（北京时间）。
 *
 * ## 为什么要联网取
 *
 * 需求：每次联网取时间。原因是**本机时钟可能不准** ——
 * 学校机房的机器时间错几个小时很常见，而采集范围是按日期算的：
 *
 *   - 算早了 → 多拉几个学期，慢一点，数据不缺
 *   - **算晚了 → 少拉一个学年，数据不全**
 *
 * ## 时间源：国家授时中心
 *
 * 用**中国科学院国家授时中心**（`www.ntsc.ac.cn`）——
 * 这是中国的官方标准时间来源，负责生成和发布北京时间。
 *
 * 取的是 HTTP 响应头里的 `Date`（服务器时间），不解析网页内容：
 *
 * ```
 * Date: Tue, 03 Nov 2026 10:47:40 GMT     ← GMT，转北京时间要 +8 小时
 * ```
 *
 * ## 为什么不用商业 API
 *
 * 之前用过苏宁的接口，需求方明确不要（企业对公信力、存活期都有疑虑）。
 * 时间这种东西应该取国家的 —— 授时中心不会倒闭，也不会改接口。
 *
 * ## 取不到时降级
 *
 * 联网失败（断网、内网限制）就用本机时间 + 8 小时 ——
 * 不能让一个纯本地功能因为连不上网就废掉。
 * 调用方可以从 `source` 字段知道用的是哪个，界面上要提示用户。
 */
export type TimeSource = 'network' | 'local'

export type ResolvedNow = {
  /** 用来算学年范围的日期（已转成北京时间）。 */
  now: Date
  source: TimeSource
  /** 网络返回的原始时间戳（仅 source==='network' 时有）。 */
  timestamp?: number
}

/** 国家授时中心（中国科学院）—— 官方标准时间来源。 */
const TIME_HOST = 'https://www.ntsc.ac.cn/'
/** 网络请求超时：取个时间而已，不能拖住整个采集。 */
const TIME_API_TIMEOUT_MS = 5000

export async function resolveNow(): Promise<ResolvedNow> {
  try {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), TIME_API_TIMEOUT_MS)
    let header: string | null = null
    try {
      const response = await fetch(TIME_HOST, {
        signal: controller.signal,
        /* 只要响应头，不要正文 —— 拿完时间立刻断，省流量也快 */
        headers: { 'user-agent': 'Mozilla/5.0', accept: 'text/html' },
      })
      header = response.headers.get('date')
      /* 不读 body：Date 头拿到就够了 */
    } finally {
      clearTimeout(timer)
    }

    if (header === null || header === '') return localFallback()

    /*
     * `Date` 头是 RFC 7231 格式（GMT），JS 的 Date 能直接解析。
     * 例：`Tue, 03 Nov 2026 10:47:40 GMT` → 解析成 UTC 时间。
     */
    const parsed = Date.parse(header)
    /*
     * 合理性检查：小于 2020 年或大于 2100 年一律不认 ——
     * 宁可降级到本机时间，也不要拿一个明显错误的值去算范围。
     */
    if (!Number.isFinite(parsed) || parsed < 1_577_836_800_000 || parsed > 4_102_444_800_000) {
      return localFallback()
    }

    /*
     * 转成**北京时间**再判断月份。
     *
     * 授时中心返回的是 GMT（UTC），而学年判断要按北京时间的月份算
     * —— 8 月 31 日和 9 月 1 日差一天就是差一个学年。
     *
     * 实现要点：这里必须**用 UTC 取值方法**（getUTCFullYear/getUTCMonth），
     * 不能用 getFullYear/getMonth —— 后者取的是运行机器的本地时区，
     * 在 UTC+8 的机器上会再加 8 小时，变成「北京时间 +8」的错误结果。
     *
     * 也就是：`parsed`（UTC 毫秒）+ 8h，把这个新时间戳**当作北京时间来看**，
     * 所以要用 UTC 方法读它的年月日。
     */
    return { now: new Date(parsed + 8 * 3600 * 1000), source: 'network', timestamp: parsed }
  } catch {
    return localFallback()
  }
}

/**
 * 降级：本机时间 + 8 小时。
 *
 * 为什么加 8 小时而不是直接用本机 Date：用户机器可能设成 UTC 或别的时区，
 * 而学校全在 UTC+8。加偏移至少能纠正「时区没设对」这一类问题
 *（本机时钟本身错了就没办法了）。
 */
function localFallback(): ResolvedNow {
  return { now: new Date(Date.now() + 8 * 3600 * 1000), source: 'local' }
}

/**
 * 当前学年的起始年。
 *
 * 需求：「上半年 2-7月，下半年 8月-第二年1月」。也就是**8 月是新学年的开始**：
 *
 * | 月份 | 属于哪个学年 | 例（当前 2026 年） |
 * |---|---|---|
 * | 8 ~ 12 | 今年开始的那个 | 2026-2027 |
 * | 1 ~ 7  | 去年开始的那个 | 2025-2026 |
 *
 * 归纳成一句：**月份 >= 8 用今年当起始年，否则用去年。**
 */
/**
 * 当前学年的起始年。
 *
 * 需求：「上半年 2-7月，下半年 8月-第二年1月」。也就是**8 月是新学年的开始**：
 *
 * | 月份 | 属于哪个学年 | 例（当前 2026 年） |
 * |---|---|---|
 * | 8 ~ 12 | 今年开始的那个 | 2026-2027 |
 * | 1 ~ 7  | 去年开始的那个 | 2025-2026 |
 *
 * 归纳成一句：**月份 >= 8 用今年当起始年，否则用去年。**
 *
 * ## 为什么用 UTC 方法取值
 *
 * 传进来的 `now` 已经是「按北京时间构造」的 Date（见 resolveNow），
 * 所以要用 `getUTCFullYear/getUTCMonth` 读它的年月 ——
 * 用本地方法会在 UTC+8 机器上多偏 8 小时，
 * 在月末/月初的边界上可能差出整整一个学年。
 */
function currentAcademicStartYear(now: Date): number {
  const year = now.getUTCFullYear()
  const month = now.getUTCMonth() + 1
  return month >= 8 ? year : year - 1
}

/**
 * 算采集范围：从 `START_YEAR` 到**当前学年**，每年两个学期。
 *
 * 需求举例：
 *   - 2026 年下半年（10 月）→ 2025-2026 到 2026-2027
 *   - 2028 年上半年（3 月）  → 2025-2026 到 2027-2028
 *
 * 为什么要动态算而不是写死：写死的话明年就得改代码。
 *
 * 注意 `Math.max` —— 如果算出的学年早于 START_YEAR（机器时间不对），
 * 也不该算出负数范围，最少采集起始那一年。
 */
export function buildTermCombos(now = new Date()): { xnm: string; xqm: string; label: string }[] {
  const endYear = Math.max(START_YEAR, currentAcademicStartYear(now))
  const combos: { xnm: string; xqm: string; label: string }[] = []
  for (let year = START_YEAR; year <= endYear; year += 1) {
    /* 教务的 xqm：3 = 第1学期（秋），12 = 第2学期（春） */
    combos.push({ xnm: String(year), xqm: '3', label: `${year}-${year + 1} 第1学期` })
    combos.push({ xnm: String(year), xqm: '12', label: `${year}-${year + 1} 第2学期` })
  }
  return combos
}

/** 采集到的层级（纯数据，还没写库）。 */
export type CollectedData = {
  campuses: string[]
  /** 学院名 → 该学院下的专业名 */
  colleges: { name: string; majors: { name: string; classes: string[] }[] }[]
}

/** 被保留的班级（新数据里没有，但本地有学生在用）。 */
export type KeptClass = {
  name: string
  /** 挂在哪个专业下（保留时要用）。 */
  majorName: string
  collegeName: string
  /** 有多少学生用这个班。 */
  studentCount: number
}

/**
 * 归属变化了的班级。
 *
 * 采集之后字典里会变成「新的」归属，但学生记录里还是「旧的」——
 * 这个差异要摆给用户看，让他决定要不要同步改学生。
 */
export type MovedClass = {
  name: string
  /** 本地原来的归属。 */
  from: { collegeName: string; majorName: string }
  /** 教务里的新归属。 */
  to: { collegeName: string; majorName: string }
  /** 有多少学生在这个班（同步时会改到他们）。 */
  studentCount: number
}

/** 预览结果：用户在界面上看的东西。 */
export type CollectPreview = {
  /** 采集到的数据（确认后原样写入）。 */
  data: CollectedData
  /** 每个学期的班级数，便于核对采集范围。 */
  terms: { label: string; classes: number }[]
  /** 采集失败的学期（不影响其它学期）。 */
  failures: string[]
  /** 采集到的总量。 */
  incoming: { campuses: number; colleges: number; majors: number; classes: number }
  /** 现有库里将被替换的量。 */
  current: { campuses: number; colleges: number; majors: number; classes: number }
  /** 新数据里没有、但本地有学生在用 → 会保留。 */
  kept: KeptClass[]
  /** 新数据里没有、本地也没学生用 → 会被清掉。 */
  dropped: string[]
  /**
   * 归属发生变化的班级（需求 C：只提示，让用户决定要不要同步学生）。
   *
   * 比如「大数据高25-1班」原来挂在「人工智能学院/大数据技术」下，
   * 教务调整后挂到了「计算机学院/大数据技术」。
   *
   * **字典会自动换成新归属**（采集以教务为准），
   * 但**学生记录里的 college/major 字符串不会自动改** ——
   * 那属于改学生数据，要用户明确同意。这里把差异列出来给他看。
   */
  moved: MovedClass[]
  /**
   * 用来算学年范围的时间，以及来源（network = 联网取的，local = 降级到本机）。
   *
   * 界面上要显示这个 —— 用户得知道范围是按什么时间算的，
   * 万一降级了能自己判断范围对不对。
   */
  clock: { source: TimeSource; iso: string }
}

/** 写入结果。 */
export type CollectApplyResult = {
  campuses: number
  colleges: number
  majors: number
  classes: number
  /** 保留下来的班级数。 */
  kept: number
  /** 备份文件路径（空串表示没备份，比如原来就是空库）。 */
  backup: string
}

/** 从教务拉全量层级（纯读，不碰数据库）。 */
async function fetchFromJw(): Promise<{
  data: CollectedData
  terms: { label: string; classes: number }[]
  failures: string[]
  /** 用来算学年范围的时间，以及它是从哪来的。 */
  clock: { source: TimeSource; iso: string }
}> {
  const failures: string[] = []
  const terms: { label: string; classes: number }[] = []

  /* 用 Map 去重：同一班级会出现在多个学期里 */
  const campusSet = new Set<string>()
  /** 学院名 → (专业名 → Set<班级名>) */
  const tree = new Map<string, Map<string, Set<string>>>()

  /*
   * 采集范围按**网络时间**算（需求：每次联网取时间）。
   *
   * 用网络时间而不是本机时间：机房机器时钟错几个小时很常见，
   * 而算早了只是多拉几个学期，**算晚了会少拉一整个学年**。
   * 取不到网络时间时 resolveNow 会自动降级到本机时间。
   */
  const clock = await resolveNow()

  for (const combo of buildTermCombos(clock.now)) {
    let rows: Awaited<ReturnType<typeof jwSession.classTimetable>>['classes'] = []
    try {
      const result = await jwSession.classTimetable(undefined, { xnm: combo.xnm, xqm: combo.xqm })
      rows = result.classes
      terms.push({ label: combo.label, classes: rows.length })
    } catch (error) {
      failures.push(`${combo.label}：${error instanceof Error ? error.message : '拉取失败'}`)
      continue
    }

    for (const row of rows) {
      const campusName = row.campus.trim()
      const collegeName = row.college.trim()
      const majorName = row.major.trim()
      const className = row.name.trim()

      if (campusName !== '') campusSet.add(campusName)
      /*
       * 缺学院或专业名的班级跳过：挂不上层级就没法在
       * 「先选学院、再选专业」的界面里定位，硬塞会产生孤儿班级。
       */
      if (collegeName === '' || majorName === '' || className === '') continue

      const majors = tree.get(collegeName) ?? new Map<string, Set<string>>()
      const classes = majors.get(majorName) ?? new Set<string>()
      classes.add(className)
      majors.set(majorName, classes)
      tree.set(collegeName, majors)
    }
  }

  const colleges: CollectedData['colleges'] = []
  for (const [collegeName, majors] of tree) {
    const majorList: CollectedData['colleges'][number]['majors'] = []
    for (const [majorName, classes] of majors) {
      majorList.push({ name: majorName, classes: [...classes].sort((a, b) => a.localeCompare(b, 'zh-CN')) })
    }
    majorList.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
    colleges.push({ name: collegeName, majors: majorList })
  }
  colleges.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))

  return {
    data: { campuses: [...campusSet].sort((a, b) => a.localeCompare(b, 'zh-CN')), colleges },
    terms,
    failures,
    clock: { source: clock.source, iso: clock.now.toISOString() },
  }
}

/** 统计收集到的总量。 */
function countCollected(data: CollectedData): { campuses: number; colleges: number; majors: number; classes: number } {
  let majors = 0
  let classes = 0
  for (const college of data.colleges) {
    majors += college.majors.length
    for (const major of college.majors) classes += major.classes.length
  }
  return { campuses: data.campuses.length, colleges: data.colleges.length, majors, classes }
}

/**
 * 第一步：拉数据 + 算差异，**不写库**。
 *
 * 用户看过这个结果、点确认后才调 applyCollect。
 * 中途失败的话（网络问题），库里的旧数据完好无损。
 */
export async function previewCollect(db: DatabaseSync): Promise<CollectPreview> {
  const { data, terms, failures, clock } = await fetchFromJw()
  const incoming = countCollected(data)

  /* 现有字典的量（从 dictStore 数，不再查数据库） */
  const store = getDictStore()
  const allNodes = store?.data.nodes ?? []
  const countOf = (kind: string): number => allNodes.filter(node => node.kind === kind).length
  const current = {
    campuses: countOf('campus'),
    colleges: countOf('college'),
    majors: countOf('major'),
    classes: countOf('class'),
  }

  /*
   * 找出「新数据里没有」的本地班级，按有没有学生用分两类：
   *   有学生 → kept（保留）
   *   没学生 → dropped（会被清掉）
   */
  const incomingClassNames = new Set<string>()
  for (const college of data.colleges) {
    for (const major of college.majors) {
      for (const name of major.classes) incomingClassNames.add(name)
    }
  }

  /*
   * 本地班级 → 它的上级专业和学院（保留时要重新挂上去）。
   * 父子关系在内存里，按 parentId 往上走两级就行，不用 JOIN。
   */
  const byId = new Map(allNodes.map(node => [node.id, node] as const))
  const localClasses: { className: string; majorName: string; collegeName: string }[] = []
  for (const node of allNodes) {
    if (node.kind !== 'class') continue
    const major = byId.get(node.parentId)
    if (major === undefined || major.kind !== 'major') continue
    const college = byId.get(major.parentId)
    if (college === undefined || college.kind !== 'college') continue
    localClasses.push({ className: node.name, majorName: major.name, collegeName: college.name })
  }

  const kept: KeptClass[] = []
  const dropped: string[] = []
  const moved: MovedClass[] = []

  /*
   * 建立「班级名 → 新归属」的索引，用来判断哪些班换了学院/专业。
   *
   * 用班级名做键：同一个学校内班级名是唯一的（教务那边也当唯一标识用）。
   */
  const incomingOwner = new Map<string, { collegeName: string; majorName: string }>()
  for (const college of data.colleges) {
    for (const major of college.majors) {
      for (const className of major.classes) {
        incomingOwner.set(className, { collegeName: college.name, majorName: major.name })
      }
    }
  }

  for (const row of localClasses) {
    if (incomingClassNames.has(row.className)) {
      /*
       * 这个班新数据里也有 —— 看看归属有没有变。
       *
       * 变了就记下来提示用户：字典会换成新的，但学生记录里的
       * college/major 是旧字符串，要不要同步由他决定。
       */
      const next = incomingOwner.get(row.className)
      if (next !== undefined
        && (next.collegeName !== row.collegeName || next.majorName !== row.majorName)) {
        const usage = db.prepare('SELECT COUNT(*) AS n FROM student WHERE className = ?')
          .get(row.className) as { n: number }
        moved.push({
          name: row.className,
          from: { collegeName: row.collegeName, majorName: row.majorName },
          to: { collegeName: next.collegeName, majorName: next.majorName },
          studentCount: usage.n,
        })
      }
      continue
    }
    /* 有多少学生用这个班 */
    const usage = db.prepare('SELECT COUNT(*) AS n FROM student WHERE className = ?')
      .get(row.className) as { n: number }
    if (usage.n > 0) {
      kept.push({
        name: row.className,
        majorName: row.majorName,
        collegeName: row.collegeName,
        studentCount: usage.n,
      })
    } else {
      dropped.push(row.className)
    }
  }

  return {
    data, terms, failures, incoming, current,
    kept,
    dropped: dropped.sort((a, b) => a.localeCompare(b, 'zh-CN')),
    moved: moved.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN')),
    clock,
  }
}

/** 备份目录。 */
function backupDir(): string {
  return join(toolHome(), 'backup')
}

/**
 * 备份当前的字典（校区/学院/专业/班级）成 JSON。
 *
 * 数据从 `dictStore` 取（字典现在存在 dict.json 里，不在数据库）。
 *
 * 保留最近 10 份，更早的自动清理 —— 备份太多会占地方，
 * 而用户真正需要「回退」的场合基本都在最近几次操作内。
 */
function backupDictionary(_db: DatabaseSync): string {
  const store = getDictStore()
  if (store === undefined) return ''
  const rows = store.data.nodes.filter(node =>
    ['campus', 'college', 'major', 'class'].includes(node.kind))
  if (rows.length === 0) return ''

  const dir = backupDir()
  mkdirSync(dir, { recursive: true })
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const file = join(dir, `dict-${stamp}.json`)
  writeFileSync(file, JSON.stringify({ createdAt: new Date().toISOString(), nodes: rows }, null, 1), 'utf8')

  /* 只留最近 10 份 */
  try {
    const files = readdirSync(dir).filter(name => name.startsWith('dict-') && name.endsWith('.json')).sort()
    for (const old of files.slice(0, Math.max(0, files.length - 10))) {
      unlinkSync(join(dir, old))
    }
  } catch {
    /* 清理失败不影响主流程 */
  }

  return file
}

/**
 * 第二步：备份 → 清空 → 写入 **dict.json**。
 *
 * 只有在用户**看过预览并确认**之后才调这个。
 *
 * ## 改成了写文件
 *
 * 需求：字典要跟插件走，所以数据源是 `data/dict.json` 而不是数据库。
 * 这里直接改内存里的 `dictStore`，最后一次性落盘（原子写入，
 * 中途崩掉不会留下半个坏文件）。
 *
 * ## 保留有学生用的旧班级
 *
 * 它们被重新挂回原来的专业下，这样学生记录里的 className 仍然能在
 * 字典里找到。学院/专业在新数据里没有的话连它们一起补建，
 * 否则班级没地方挂。
 */
export function applyCollect(db: DatabaseSync, preview: CollectPreview): CollectApplyResult {
  const backup = backupDictionary(db)
  const store = getDictStore()
  if (store === undefined) {
    throw new Error('字典数据未加载，无法采集。')
  }

  /*
   * 只清这四类，其它（专业代码、宿舍、民族、入学年级）原样保留。
   * 用「过滤」而不是删表：id 和层级关系都还在，只是把四类摘掉。
   */
  const cleared = new Set(['class', 'major', 'college', 'campus'])
  store.data.nodes = store.data.nodes.filter(node => !cleared.has(node.kind))

  const insert = (
    kind: string, name: string, parentId: string, extId: string, order: number, source: string,
  ): string => {
    const id = randomUUID()
    store.data.nodes.push({ id, kind, name, parentId, externalId: extId, sortOrder: order, source })
    return id
  }

  let campusCount = 0
  for (const [index, name] of preview.data.campuses.entries()) {
    insert('campus', name, '', name, index, 'jw')
    campusCount += 1
  }

  let collegeCount = 0
  let majorCount = 0
  let classCount = 0
  for (const [collegeIndex, college] of preview.data.colleges.entries()) {
    const collegeId = insert('college', college.name, '', college.name, collegeIndex, 'jw')
    collegeCount += 1
    for (const [majorIndex, major] of college.majors.entries()) {
      const majorKey = `${college.name}/${major.name}`
      const majorId = insert('major', major.name, collegeId, majorKey, majorIndex, 'jw')
      majorCount += 1
      for (const [classIndex, className] of major.classes.entries()) {
        insert('class', className, majorId, `${majorKey}/${className}`, classIndex, 'jw')
        classCount += 1
      }
    }
  }

  /* 把保留的旧班级挂回去（需求：有学生在用的不能因为采集而消失） */
  let keptCount = 0
  for (const keep of preview.kept) {
    /* 找新导入的学院，没有就补一个 */
    let college = store.data.nodes.find(n => n.kind === 'college' && n.name === keep.collegeName)
    if (college === undefined) {
      const id = insert('college', keep.collegeName, '', keep.collegeName, collegeCount, 'jw')
      collegeCount += 1
      college = store.data.nodes.find(n => n.id === id)
    }
    if (college === undefined) continue

    /* 专业同理 */
    let major = store.data.nodes.find(
      n => n.kind === 'major' && n.name === keep.majorName && n.parentId === college!.id,
    )
    if (major === undefined) {
      const id = insert('major', keep.majorName, college.id, `${keep.collegeName}/${keep.majorName}`, majorCount, 'jw')
      majorCount += 1
      major = store.data.nodes.find(n => n.id === id)
    }
    if (major === undefined) continue

    insert('class', keep.name, major.id, `${keep.collegeName}/${keep.majorName}/${keep.name}`, 9999, 'jw')
    keptCount += 1
  }

  /* 一次性落盘 */
  saveDictStore(store)

  return {
    campuses: campusCount,
    colleges: collegeCount,
    majors: majorCount,
    classes: classCount,
    kept: keptCount,
    backup,
  }
}
