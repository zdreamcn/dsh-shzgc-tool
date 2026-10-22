/**
 * 教务登录态守卫 + 凭据弹窗。
 *
 * 教师工作下的每个子项在打开前都要过一遍这里：
 *   1. 问 Host `/jw-session` 是否已登录（Host 会用已保存的凭据自动登录）
 *   2. 已登录 → 直接放行
 *   3. 需要账号密码 → 弹窗让用户填，提交成功后自动落盘（设置页可改）
 *
 * 用一个模块级的 store 而不是 React context：
 * 侧栏（点击处）、工作台（内容页）是两棵不同的渲染树，
 * 走事件 + 订阅更简单，也避免为了一个弹窗把状态穿过整个 widget 树。
 */
import { useSyncExternalStore } from 'react'
import { CODEX_UI_API_ENDPOINTS } from '../business-api.ts'

type SessionStatus = {
  loggedIn: boolean
  username: string
  needsCredentials: boolean
  error: string
}

type GuardState = {
  /** 是否正在检查/登录。 */
  pending: boolean
  /** 是否显示凭据弹窗。 */
  dialogOpen: boolean
  /** 弹窗里的错误提示。 */
  dialogError: string
  /** 当前已登录的教务账号。 */
  username: string
}

let state: GuardState = { pending: false, dialogOpen: false, dialogError: '', username: '' }
const listeners = new Set<() => void>()

function setState(patch: Partial<GuardState>): void {
  state = { ...state, ...patch }
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

function getSnapshot(): GuardState {
  return state
}

/** 供组件订阅登录态与弹窗状态。 */
export function useJwGuard(): GuardState {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

/** 只读快照，给非 React 代码用。 */
export function jwGuardSnapshot(): GuardState {
  return state
}

async function jsonFetch(path: string, init?: RequestInit): Promise<{ status: number; data: Record<string, unknown> }> {
  const response = await fetch(path, { cache: 'no-store', ...init })
  let data: Record<string, unknown> = {}
  try {
    data = await response.json() as Record<string, unknown>
  } catch {
    // 非 JSON（如宿主 404 的 HTML 错误页）
  }
  return { status: response.status, data }
}

async function checkStatus(): Promise<SessionStatus> {
  const { status, data } = await jsonFetch(CODEX_UI_API_ENDPOINTS.jwSession)
  if (status === 200 && data.ok === true) {
    return {
      loggedIn: data.loggedIn === true,
      username: typeof data.username === 'string' ? data.username : '',
      needsCredentials: data.needsCredentials === true,
      error: typeof data.error === 'string' ? data.error : '',
    }
  }
  if (status === 404) {
    // Host 未加载时不要谎报「教务连不上」，直接说明要重启。
    throw new Error('课表服务未启用：插件后端未加载，请重启 DSH 后重试。')
  }
  throw new Error(typeof data.error === 'string' ? data.error : `登录态检查失败（${status}）`)
}

/**
 * 确保已登录教务。
 *
 * @returns true 表示可以继续打开功能；false 表示已弹出凭据框，等用户填。
 */
export async function ensureJwLogin(): Promise<boolean> {
  setState({ pending: true })
  try {
    const status = await checkStatus()
    if (status.loggedIn) {
      setState({ pending: false, username: status.username, dialogOpen: false, dialogError: '' })
      return true
    }
    // 未登录：有凭据但密码错、或干脆没配，都交给用户重填。
    setState({
      pending: false,
      username: status.username,
      dialogOpen: true,
      dialogError: status.error === '' ? '' : status.error,
    })
    return false
  } catch (error) {
    setState({
      pending: false,
      dialogOpen: false,
      dialogError: error instanceof Error ? error.message : '登录态检查失败。',
    })
    throw error
  }
}

/** 弹窗提交：用账号密码登录，成功后记住。 */
export async function submitJwCredentials(username: string, password: string): Promise<{ ok: boolean; error: string }> {
  setState({ pending: true, dialogError: '' })
  try {
    const { status, data } = await jsonFetch(CODEX_UI_API_ENDPOINTS.jwSession, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username, password }),
    })
    if (status === 200 && data.ok === true) {
      setState({ pending: false, dialogOpen: false, dialogError: '', username })
      return { ok: true, error: '' }
    }
    const message = typeof data.error === 'string' && data.error !== ''
      ? data.error
      : status === 404 ? '课表服务未启用：插件后端未加载，请重启 DSH 后重试。' : '账号或密码不正确。'
    setState({ pending: false, dialogError: message })
    return { ok: false, error: message }
  } catch (error) {
    const message = error instanceof Error ? error.message : '登录失败。'
    setState({ pending: false, dialogError: message })
    return { ok: false, error: message }
  }
}

/** 用户关掉弹窗（表示放弃本次操作）。 */
export function dismissJwDialog(): void {
  setState({ dialogOpen: false, dialogError: '' })
}

/** 打开弹窗（设置页发现未登录时用）。 */
export function openJwDialog(error = ''): void {
  setState({ dialogOpen: true, dialogError: error })
}

/** 退出教务登录（不影响 DSH 自身登录）。 */
export async function logoutJw(): Promise<void> {
  setState({ username: '', dialogOpen: false, dialogError: '' })
}
