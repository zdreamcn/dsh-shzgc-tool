/**
 * 统一登录状态中心 —— 三个系统的登录态合成成一份 store。
 *
 * ## 为什么要一个中心
 *
 * 本插件依赖三个互相独立的账号体系：
 *
 * | 系统 | 状态从哪查 | 过期后怎么恢复 |
 * |---|---|---|
 * | DeepSeek | 宿主的 DOM 上有没有 `data-signed-out` 触发按钮 | 只能用户自己去宿主的 OAuth |
 * | 易班 | `GET /yiban-login`（Host 会真的去学校服务器探一次会话） | 人工输验证码 |
 * | 正方教务 | `GET /jw-session`（Host 用已存凭据静默重登） | 通常自动完成 |
 *
 * 以前每个入口各写一遍「未登录就弹窗」，于是同一时刻页面上可能同时冒出两个不一样的登录框
 * （易班一个、教务一个）。现在所有入口只问这里要状态、只让这里弹窗。
 *
 * ## 为什么不做定时轮询
 *
 * 易班那次查询是**真的去打学校服务器**的。每 30 秒问一次，开着界面就在替用户刷学校的接口，
 * 既没礼貌也容易触发风控。因此这里只在三种时机刷新：组件首次挂载、打开登录弹窗、
 * 用户手动点「重新检查」。平时读缓存，缓存永不过期 —— 因为状态只会由这三种时机或
 * 登录/退出动作本身改变。
 *
 * ## 为什么登录态探测串行
 *
 * 三个接口里两个要打到外网。并发虽然更快，但 Host 端教务那个探测带自动重登，
 * 并发起来更容易在弱网络下互相拖慢、把 15 秒超时一起用光。串行最坏 3 条链路，
 * 对「打开登录窗」这种低频动作完全可以接受。
 */
import { useSyncExternalStore } from 'react'
import { CODEX_UI_API_ENDPOINTS } from '../business-api.ts'
import { isSignedOut, observeSignedOut } from './account-actions.ts'

/*
 * 这里刻意**不 import `YibanLoginDialog.tsx`**，只 import 它的类型。
 *
 * 原因：本模块会被侧栏、各业务页、守卫一起引用，是全局的「状态层」。
 * 一旦它 import 了界面组件，整条链路就绑死了那一个 TSX 文件，
 * 以后把易班登录界面换掉会牵动所有调用方。
 * 所以易班状态在这里用同一份接口自行查询 —— 协议是 Host 定死的（见 `/yiban-login`），不会漂。
 */

/** 易班登录状态。字段与 `YibanLoginDialog.tsx` 里的同名类型保持一致。 */
export type YibanLoginStatus = {
  loggedIn: boolean
  username: string
  loggedInAt: string
  hasSavedPassword: boolean
}

/** 查易班登录状态（Host 会真的去学校服务器探一次会话，不做本地猜测）。 */
async function fetchYibanStatus(): Promise<YibanLoginStatus> {
  const response = await fetch(CODEX_UI_API_ENDPOINTS.yibanLogin, { cache: 'no-store' })
  if (!response.ok) throw new Error(`状态查询失败（${response.status}）`)
  const data = await response.json() as Partial<YibanLoginStatus> & { ok?: boolean }
  return {
    loggedIn: data.loggedIn === true,
    username: typeof data.username === 'string' ? data.username : '',
    loggedInAt: typeof data.loggedInAt === 'string' ? data.loggedInAt : '',
    hasSavedPassword: data.hasSavedPassword === true,
  }
}

/**
 * 小石工账号状态。
 *
 * **token 由 Host 持有**，前端的 localStorage 里没有它 ——
 * 和教务凭据、易班凭据一个模式（凭据不出 Host）。
 * 所以这里只需要问 Host「现在登着谁」，不需要自己管 token。
 */
export type XiaoshigongStatus = {
  loggedIn: boolean
  username: string
  displayName: string
  role: string
  /** 被授权的班级名；管理员为空数组（不受限）。 */
  classes: string[]
  /** 首次登录还没改密码（批量导入的账号初始密码 = 工号）。 */
  mustChangePassword: boolean
}

async function fetchXiaoshigongStatus(): Promise<XiaoshigongStatus> {
  const response = await fetch(`${CODEX_UI_API_ENDPOINTS.xiaoshigongAuth}/status`, { cache: 'no-store' })
  if (!response.ok) throw new Error(`状态查询失败（${response.status}）`)
  const data = await response.json() as Partial<XiaoshigongStatus> & { ok?: boolean }
  return {
    loggedIn: data.loggedIn === true,
    username: typeof data.username === 'string' ? data.username : '',
    displayName: typeof data.displayName === 'string' ? data.displayName : '',
    role: typeof data.role === 'string' ? data.role : '',
    classes: Array.isArray(data.classes) ? data.classes.map(String) : [],
    mustChangePassword: data.mustChangePassword === true,
  }
}

/**
 * 四个可登录的系统。选项卡顺序也按这个来。
 *
 * 前三个是**外部系统**（宿主的 DeepSeek、学校的易班、学校的教务），
 * 第四个 `xiaoshigong` 是**我们自己的账号** —— 决定"你是谁、能看哪个班"。
 * 放在最后，因为性质不同：前三个是"取数据的凭证"，它是"用户身份"。
 */
export type LoginServiceId = 'deepseek' | 'yiban' | 'jw' | 'xiaoshigong'

/** 选项卡展示顺序。 */
export const LOGIN_SERVICE_ORDER: readonly LoginServiceId[] =
  ['deepseek', 'yiban', 'jw', 'xiaoshigong']

/**
 * 单个系统的状态。
 *
 * `expired` 与 `out` 必须分开：前者是「登录过、现在失效了」（要重点提示用户），
 * 后者是「从来没登录过」（正常情况）。合并成一个会让首次使用的人以为出了故障。
 */
export type ServiceState =
  | { kind: 'checking' }
  | { kind: 'in'; username: string }
  | { kind: 'out' }
  | { kind: 'expired' }
  | { kind: 'error'; message: string }

/** 单个系统的补充信息：不属于登录态，但界面显示要用。 */
export type ServiceExtra = {
  /** 易班：是否存过密码（决定密码框能不能留空）。 */
  hasSavedPassword?: boolean
  /** 教务：是否存过账号密码（决定密码框能不能留空）。 */
  hasSavedCredentials?: boolean
  /** 小石工：显示名、角色、被授权的班级（管理员为空）。 */
  displayName?: string
  role?: string
  classes?: string[]
  /**
   * 首次登录还没改密码。
   *
   * 批量导入的账号初始密码 = 工号（公开信息），
   * 后端在改密码前会拒绝所有数据接口（403）。
   * 前端据此弹「请修改初始密码」，而不是让老师对着一堆加载失败发呆。
   */
  mustChangePassword?: boolean
}

type HubState = {
  status: Record<LoginServiceId, ServiceState>
  extra: Record<LoginServiceId, ServiceExtra>
  /** 正在刷新状态。 */
  pending: boolean
  /** 登录弹窗是否打开。 */
  open: boolean
  /** 弹窗里当前激活的选项卡。 */
  tab: LoginServiceId
  /** 每次「刷新」自增，组件据此丢弃上一轮的过期结果。 */
  generation: number
  /**
   * 强制模式：不能关、不能点遮罩、Esc 无效。
   *
   * 给「没登录就整页拦住」的页面用。出口只有两个：
   * 登录成功，或用户点「离开，不登录」调 `leaveForcedLogin()`。
   */
  locked: boolean
  /** 宿主启动后这次运行里是否已经自动弹过一次（只在首次进入工作台时弹）。 */
  autoOpened: boolean
}

/**
 * 宿主是否处于「未登录」。
 *
 * 套一层 try/catch 而不是直接调 `isSignedOut()`：本模块会在**模块加载时**求初值，
 * 而这个初值在非浏览器环境（构建期、诊断脚本、将来可能的 SSR）里执行时没有 `document`，
 * 直接抛错会让整个插件的客户端入口加载失败。
 * 读不到 DOM 就当作「还不知道」，交给第一次 refresh 去查。
 */
function hostSignedOut(): boolean {
  try {
    return isSignedOut()
  } catch {
    return false
  }
}

const initialState: HubState = {
  status: {
    // DeepSeek 的登录态在同步阶段就能从 DOM 读出来，不必等接口。
    deepseek: hostSignedOut() ? { kind: 'out' } : { kind: 'in', username: '' },
    yiban: { kind: 'checking' },
    jw: { kind: 'checking' },
    xiaoshigong: { kind: 'checking' },
  },
  extra: {
    deepseek: {},
    yiban: {},
    jw: {},
    xiaoshigong: {},
  },
  pending: false,
  open: false,
  tab: 'deepseek',
  generation: 0,
  autoOpened: false,
  locked: false,
}

let state: HubState = initialState
const listeners = new Set<() => void>()

function setState(patch: Partial<HubState>): void {
  state = { ...state, ...patch }
  for (const listener of listeners) listener()
}

function setService(id: LoginServiceId, next: ServiceState, extra?: ServiceExtra): void {
  setState({
    status: { ...state.status, [id]: next },
    extra: extra === undefined ? state.extra : { ...state.extra, [id]: { ...state.extra[id], ...extra } },
  })
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

function getSnapshot(): HubState {
  return state
}

/** 供组件订阅整个登录状态。 */
export function useLoginHub(): HubState {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

/** 非 React 代码（守卫、侧栏点击）读快照。 */
export function loginHubSnapshot(): HubState {
  return state
}

/**
 * 只订阅「小石工账号的角色」。
 *
 * ## 为什么不用 `useLoginHub()`
 *
 * `useLoginHub` 返回**整个状态对象**。任何服务的状态一变
 *（查登录态、点刷新、别人登录…）都会产生新对象，订阅者立刻重渲染。
 *
 * 侧栏是常驻组件，跟着重渲染有两个代价：
 *   · 白费性能
 *   · `renderSlot` 每渲染一次调一次，插槽委托次数被放大
 *     （实测：footer 的 renderSlot 从 1 次变 6 次，直接把测试打挂）
 *
 * 这里用选择器订阅：快照是**原始字符串**，
 * `useSyncExternalStore` 用 `Object.is` 比较，值没变就不触发渲染。
 */
export function useXiaoshigongRole(): string {
  return useSyncExternalStore(
    subscribe,
    () => state.extra.xiaoshigong.role ?? '',
    () => '',
  )
}

/* ------------------------------------------------------------------ */
/* 状态判定                                                            */
/* ------------------------------------------------------------------ */

/** 是否已登录。`checking` / `error` 都算「不保证可用」，调用方自行决定要不要拦。 */
export function isSignedIn(service: ServiceState): boolean {
  return service.kind === 'in'
}

/** 尚未登录的系统列表，按选项卡顺序。 */
export function signedOutServices(snapshot: HubState = state): LoginServiceId[] {
  return LOGIN_SERVICE_ORDER.filter(id => snapshot.status[id].kind !== 'in')
}

/**
 * 三个系统各自的「灯」：绿=已登录、黄=过期、红=未登录。
 * 查询中 / 查询失败也按红处理 —— 对用户来说那同样是「现在还不可用」。
 *
 * 侧栏按钮用它画三个小圆点，一个系统一个点、**顺序固定**。
 * 顺序固定很关键：点的位置必须和选项卡一一对应，否则用户会看混。
 */
export type LoginLight = 'in' | 'expired' | 'out'

export function loginLights(snapshot: HubState = state): { id: LoginServiceId; light: LoginLight }[] {
  return LOGIN_SERVICE_ORDER.map(id => {
    const kind = snapshot.status[id].kind
    const light: LoginLight = kind === 'in' ? 'in' : kind === 'expired' ? 'expired' : 'out'
    return { id, light }
  })
}

/** 用掉这次运行里「已自动弹过一次」的名额。返回 false 表示已经用过了。 */
export function claimAutoOpen(): boolean {
  if (state.autoOpened) return false
  setState({ autoOpened: true })
  return true
}

/**
 * 当前该把哪个选项卡设为激活。
 *
 * 优先级：
 *   1. 调用方点名的那个（例如从「请假审批」进来就是易班）
 *   2. 已过期的（用户最需要处理的就是这个）
 *   3. 从未登录的，按选项卡顺序
 *   4. 全都登录好了，那就保持现状
 */
export function pickActiveTab(preferred?: LoginServiceId, snapshot: HubState = state): LoginServiceId {
  if (preferred !== undefined && snapshot.status[preferred].kind !== 'in') return preferred
  const expired = LOGIN_SERVICE_ORDER.find(id => snapshot.status[id].kind === 'expired')
  if (expired !== undefined) return expired
  const out = LOGIN_SERVICE_ORDER.find(id => snapshot.status[id].kind === 'out')
  if (out !== undefined) return out
  return preferred ?? snapshot.tab
}

/* ------------------------------------------------------------------ */
/* 状态刷新                                                            */
/* ------------------------------------------------------------------ */

async function jsonGet(path: string): Promise<{ status: number; data: Record<string, unknown> }> {
  const response = await fetch(path, { cache: 'no-store' })
  let data: Record<string, unknown> = {}
  try {
    data = await response.json() as Record<string, unknown>
  } catch {
    // 宿主 404 时返回的是 HTML，不是 JSON；交给调用方按状态码判断。
  }
  return { status: response.status, data }
}

/** 宿主的登录态：DOM 上有没有 `data-signed-out`。同步、零网络、可在任意环境安全调用。 */
function refreshDeepSeek(): void {
  setService('deepseek', hostSignedOut() ? { kind: 'out' } : { kind: 'in', username: '' })
}

async function refreshYiban(): Promise<void> {
  try {
    const status = await fetchYibanStatus()
    setService(
      'yiban',
      status.loggedIn
        ? { kind: 'in', username: status.username }
        : { kind: 'out' },
      { hasSavedPassword: status.hasSavedPassword },
    )
  } catch (error) {
    setService('yiban', {
      kind: 'error',
      message: error instanceof Error ? error.message : '易班登录状态查询失败。',
    })
  }
}

async function refreshJw(): Promise<void> {
  try {
    const { status, data } = await jsonGet(CODEX_UI_API_ENDPOINTS.jwSession)
    if (status === 404) {
      // 插件后端没加载：这不是「教务未登录」，不能让用户去填账号密码。
      setService('jw', { kind: 'error', message: '课表服务未启用：插件后端未加载，请重启 DSH 后重试。' })
      return
    }
    if (status === 200 && data.ok === true) {
      const loggedIn = data.loggedIn === true
      const username = typeof data.username === 'string' ? data.username : ''
      if (loggedIn) {
        setService('jw', { kind: 'in', username }, { hasSavedCredentials: true })
        return
      }
      /*
       * 未登录时区分「过期」和「从没登录过」：
       * Host 报 needsCredentials 说明它手里有账号但进不去（密码错/会话死了），
       * 对用户就是「过期」；username 为空说明根本没配过账号，是「未登录」。
       */
      const needsCredentials = data.needsCredentials === true
      setService(
        'jw',
        needsCredentials && username !== '' ? { kind: 'expired' } : { kind: 'out' },
        { hasSavedCredentials: username !== '' },
      )
      return
    }
    setService('jw', {
      kind: 'error',
      message: typeof data.error === 'string' ? data.error : `登录态检查失败（${status}）`,
    })
  } catch (error) {
    setService('jw', {
      kind: 'error',
      message: error instanceof Error ? error.message : '教务登录状态查询失败。',
    })
  }
}

/** 正在跑的那一轮刷新。并发的调用共享同一次，避免重复打接口。 */
let inflight: Promise<void> | undefined

/**
 * 刷新小石工账号状态。
 *
 * Host 那边 token 存在文件里，重启仍在 —— 所以这里查到「已登录」
 * 就是真的还能用；过期只能由 Host 在请求云端时发现（401）。
 */
async function refreshXiaoshigong(): Promise<void> {
  try {
    const status = await fetchXiaoshigongStatus()
    if (status.loggedIn) {
      setService('xiaoshigong', { kind: 'in', username: status.displayName || status.username }, {
        displayName: status.displayName,
        role: status.role,
        classes: status.classes,
        mustChangePassword: status.mustChangePassword,
      })
    } else {
      setService('xiaoshigong', { kind: 'out' })
    }
  } catch (error) {
    setService('xiaoshigong', {
      kind: 'error',
      message: error instanceof Error ? error.message : '小石工账号状态查询失败。',
    })
  }
}
/**
 * 刷新登录状态。
 *
 * @param which 只刷新其中几个；省略表示全部四个。
 * @returns 刷新完成后的快照。
 */
export function refreshLoginStatus(which: readonly LoginServiceId[] = LOGIN_SERVICE_ORDER): Promise<HubState> {
  if (inflight !== undefined) return inflight.then(() => state)
  const generation = state.generation + 1
  setState({ pending: true, generation })
  /*
   * ⚠️ 先存到局部变量 `run`，return 用 `run` 而不是 `inflight`。
   *
   * 原来写成 `inflight = (...)(); return inflight.then(...)` ——
   * 如果 async 体执行得快，`finally` 里的 `inflight = undefined`
   * 会在 `return` 之前跑完，于是 `inflight.then` 抛 TypeError，
   * 调用方的 `await refreshLoginStatus(...)` 直接失败，
   * **状态永远不更新**（用户看到：「登录成功但界面还是未登录」）。
   */
  const run = (async () => {
    try {
      for (const id of which) {
        /*
         * generation 变了说明用户又点了「重新检查」，这一轮的结果已经过时。
         *
         * ⚠️ 用 `break` 而不是 `return`：原来写 `return` 时，
         * 如果这一轮在 deepseek 那一步就被新的一轮顶掉，
         * 后面的 xiaoshigong **一次都查不到**，
         * 状态永远停在 `checking`，学生资料页就一直显示"正在检查登录状态"
         * 而永远不弹登录框 —— 用户看到的就是"还是老样子"。
         */
        if (state.generation !== generation) break
        /*
         * 每个服务单独 try：某个接口挂了（云端没起来、网络抖动）
         * 不能让后面的服务连查都没查过 —— 那样界面会一直转圈。
         */
        try {
          if (id === 'deepseek') refreshDeepSeek()
          else if (id === 'yiban') await refreshYiban()
          else if (id === 'jw') await refreshJw()
          else await refreshXiaoshigong()
        } catch (error) {
          setService(id, {
            kind: 'error',
            message: error instanceof Error ? error.message : '登录状态查询失败。',
          })
        }
      }
    } finally {
      inflight = undefined
      if (state.generation === generation) setState({ pending: false })
    }
  })()
  inflight = run
  return run.then(() => state)
}

/** 组件首次挂载时用：只在还没查过的情况下触发一次。 */
export function ensureLoginStatusLoaded(): void {
  if (state.pending) return
  const stale = LOGIN_SERVICE_ORDER.some(id => state.status[id].kind === 'checking')
  if (!stale) return
  void refreshLoginStatus()
}

/* ------------------------------------------------------------------ */
/* 小石工账号的登录 / 退出                                             */
/* ------------------------------------------------------------------ */

/**
 * 登录小石工账号。
 *
 * 前端只把账号密码交给 **Host**，Host 去云端换 token 并**存在本地文件**，
 * token 不会回到浏览器。所以这里返回值里没有 token。
 *
 * @returns `ok=false` 时 `error` 是给用户看的原因（账号密码错、已停用、连不上云端）。
 */
export async function loginXiaoshigong(
  username: string,
  password: string,
): Promise<{ ok: boolean; error: string }> {
  try {
    const response = await fetch(
      `${CODEX_UI_API_ENDPOINTS.xiaoshigongAuth}/login`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        // Host 侧还会校验长度/字符集；这里只做最基本的“别传空的”
        body: JSON.stringify({ username, password }),
        cache: 'no-store',
      },
    )
    const data = await response.json() as Record<string, unknown>
    if (data.ok === true) {
      setService('xiaoshigong', { kind: 'in', username }, {
        displayName: typeof data.displayName === 'string' ? data.displayName : '',
        role: typeof data.role === 'string' ? data.role : '',
        classes: Array.isArray(data.classes) ? data.classes.map(String) : [],
        mustChangePassword: data.mustChangePassword === true,
      })
      return { ok: true, error: '' }
    }
    return {
      ok: false,
      error: typeof data.error === 'string' && data.error !== ''
        ? data.error
        : '登录失败，请检查账号密码。',
    }
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : '登录失败，请联系管理员。',
    }
  }
}

/** 退出小石工账号（Host 会丢掉本地 token）。 */
export async function logoutXiaoshigong(): Promise<void> {
  try {
    await fetch(
      `${CODEX_UI_API_ENDPOINTS.xiaoshigongAuth}/logout`,
      { method: 'POST', cache: 'no-store' },
    )
  } catch {
    // 网络失败也把界面翻成未登录：状态条不该卡在「已登录」骗人
  }
  setService('xiaoshigong', { kind: 'out' })
}

/* ------------------------------------------------------------------ */
/* 打开 / 关闭弹窗                                                     */
/* ------------------------------------------------------------------ */

/**
 * 打开统一登录弹窗。
 *
 * @param preferred 指定默认激活的选项卡（用不到时会自动挑「更该处理」的那个）。
 * @param refresh 是否先重新查一遍状态。点侧栏按钮时为 true。
 * @param locked 为 true 时是**强制模式**：不能关、不能点遮罩、Esc 无效，
 *               只能登录成功，或点「离开，不登录」主动退出。
 *
 * ## 强制模式给谁用
 *
 * 「没登录就整页拦住」的页面（学生资料的云端数据）。
 * 但**必须留一个出口**：否则用户被困在里面，只能关掉整个 DSH。
 * 出口就是 `leaveForcedLogin()` —— 它会关掉弹窗并让调用方切回对话页。
 */
export function openLoginHub(preferred?: LoginServiceId, refresh = true, locked = false): void {
  setState({ open: true, tab: pickActiveTab(preferred), locked })
  if (refresh) {
    void refreshLoginStatus().then(next => {
      // 查完之后如果激活的那个已经登录好了，自动跳到下一个还需要的。
      if (state.open && state.status[state.tab].kind === 'in') {
        const nextTab = pickActiveTab(preferred, next)
        if (nextTab !== state.tab) setState({ tab: nextTab })
      }
    })
  }
}

/**
 * 关掉弹窗。
 *
 * **强制模式下拒绝关闭** —— 唯一的合法出口见 `leaveForcedLogin`。
 * 这样即使某个子组件误调了 closeLoginHub，也关不掉强制弹窗。
 */
export function closeLoginHub(): void {
  if (state.locked) return
  setState({ open: false })
}

/**
 * 强制模式下的「离开，不登录」。
 *
 * 两个动作由调用方完成：本函数只负责关弹窗并解除锁定，
 * 切回对话页由页面自己调 `selectPanel(null)` —— 这里不 import 布局层，
 * 否则这个「状态模块」就绑死了 UI，测试里也不好跑。
 */
export function leaveForcedLogin(): void {
  setState({ open: false, locked: false })
}

/** 切换选项卡（用户点击）。 */
export function selectLoginTab(tab: LoginServiceId): void {
  setState({ tab })
}

/* ------------------------------------------------------------------ */
/* 守卫                                                                */
/* ------------------------------------------------------------------ */

/**
 * 要求某个系统已登录，未登录就打开统一登录弹窗。
 *
 * 页面**自己声明依赖**：需要教务数据的页面传 `'jw'`，需要易班数据的传 `'yiban'`，
 * 两者都不读的页面（教学设计、本地自建数据）**不要调用它** ——
 * 那些页面不读上游数据，先弹登录框只会把本来能用的功能挡在外面。
 *
 * @returns 已登录返回 true；否则弹窗并返回 false，调用方应中止本次操作。
 */
export async function requireLogin(service: LoginServiceId, refresh = false): Promise<boolean> {
  const snapshot = refresh ? await refreshLoginStatus([service]) : state
  const current = snapshot.status[service]
  if (current.kind === 'in') return true
  /*
   * 查询失败（比如后端没加载）时仍然弹窗：弹窗里会把具体错误原样显示出来，
   * 比让用户点一下没反应更容易排查。
   */
  openLoginHub(service, false)
  return false
}

/* ------------------------------------------------------------------ */
/* 退出                                                                */
/* ------------------------------------------------------------------ */

/** 退出易班。保留已存账号密码（和设置页的行为一致）。 */
export async function logoutYibanFromHub(): Promise<void> {
  await fetch(CODEX_UI_API_ENDPOINTS.yibanLogin, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'logout' }),
  })
  setService('yiban', { kind: 'out' })
}

/**
 * 退出教务：**只清会话，保留已存的账号密码**。
 *
 * 走 `POST /jw-credentials { action: 'logout' }`，不是 DELETE —— 后者是「删掉账号密码」，
 * 会让用户下次连静默重登都没有。退出后下次进入教务功能，Host 仍会拿存好的凭据自动登回来；
 * 真要换账号，设置页里才有「清除」。
 */
export async function logoutJwFromHub(): Promise<void> {
  try {
    await fetch(CODEX_UI_API_ENDPOINTS.jwCredentials, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'logout' }),
      cache: 'no-store',
    })
  } catch {
    // 后端不可达时仍然把界面翻成未登录：状态条不应卡在「已登录」骗人。
  }
  setService('jw', { kind: 'out' }, { hasSavedCredentials: state.extra.jw.hasSavedCredentials })
}

/**
 * 监听宿主 DeepSeek 登录态变化。
 *
 * 宿主的登录动作发生在它自己的弹窗里，我们的界面不会收到回调，
 * 只能观察 DOM 上那个 `data-signed-out` 属性消失。这也是宿主唯一的公开信号。
 */
export function observeHostSignIn(): () => void {
  return observeSignedOut(signedOut => {
    setService('deepseek', signedOut ? { kind: 'out' } : { kind: 'in', username: '' })
  })
}
/**
 * 修改自己的密码（首次登录强制改密也走这里）。
 *
 * 后端规则：
 *   · 必须先验旧密码
 *   · 新密码至少 8 位、不能是同一个字符重复
 *   · **不能和工号相同** —— 工号是公开信息，改回去等于没改
 *
 * @returns ok=false 时 error 是可以直接展示给老师的原因
 */
export async function changeXiaoshigongPassword(
  oldPassword: string,
  newPassword: string,
): Promise<{ ok: boolean; error: string }> {
  try {
    const response = await fetch(`${CODEX_UI_API_ENDPOINTS.accountAdmin}/change-password`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ oldPassword, newPassword }),
      cache: 'no-store',
    })
    const text = await response.text()
    let data: Record<string, unknown> = {}
    try {
      data = JSON.parse(text) as Record<string, unknown>
    } catch {
      return { ok: false, error: `修改失败（HTTP ${response.status}）` }
    }
    if (!response.ok || data.ok !== true) {
      return {
        ok: false,
        error: typeof data.detail === 'string' && data.detail !== ''
          ? data.detail
          : typeof data.error === 'string' ? data.error : '修改失败，请重试。',
      }
    }
    // 改完立刻刷新：`mustChangePassword` 要变回 false，页面才会放行
    await refreshLoginStatus(['xiaoshigong'])
    return { ok: true, error: '' }
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : '修改失败，请检查网络。',
    }
  }
}