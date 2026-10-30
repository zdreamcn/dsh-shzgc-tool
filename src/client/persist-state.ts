/**
 * 跨「宿主卸载 → 重新挂载」的状态持久化。
 *
 * ## 为什么需要
 *
 * 宿主的主区域这样渲染（读自 `dsh-client-ui-layout`）：
 *
 * ```js
 * function MainPanel({ usePanelInfo, renderSlot }) {
 *   return renderSlot('main', {}, {
 *     entryKey: usePanelInfo(info => info.activePanelId) ?? 'conversation',
 *   })
 * }
 * ```
 *
 * 用户从工作台切回对话时 `selectPanel(null)` 把 `activePanelId` 置空，
 * `entryKey` 变成 `'conversation'` —— 渲染的是**另一个插槽条目**，
 * React 把工作台整棵子树**卸载**。再点回来是全新挂载。
 *
 * 「标签页没关闭」保住的只是标签列表（在 localStorage），
 * 页面里的数据必须自己放到组件外面，否则每次回来都要重新拉。
 *
 * ## 用法
 *
 * 和 `useState` 一模一样，只是把 `useState` 换成它：
 *
 * ```ts
 * const [rows, setRows] = usePersistentState('grades/rows', [])
 * ```
 *
 * 第一次挂载时优先读缓存；之后每次 `set` 都写回。
 *
 * ## 踩过的坑（务必留意）
 *
 * 1. **不能在挂载后的第一个 effect 里无条件清空状态**。
 *    effect 挂载后必跑一次，无条件 `set([])` 会把刚恢复的数据抹掉，
 *    看起来就像「缓存没生效、还在重新加载」。要清空请用
 *    `useResetOnChange`（它会跳过首次）。
 *
 * 2. **读缓存必须只在首次求值**（`useState` 的惰性初值）。
 *    写成每次 render 都读的普通表达式，会因为它依赖的 effect 写回缓存
 *    而反复变化，把 effect 打成死循环。
 */
import { useCallback, useEffect, useRef, useState } from 'react'

/** 缓存有效期：30 分钟。过久的数据不该自动恢复。 */
export const PERSIST_TTL_MS = 30 * 60 * 1000

/** 统一前缀，避免和别的 localStorage 键撞车。 */
const KEY_PREFIX = 'dcu-keepalive/v1/'

type Envelope<T> = { v: T; at: number }

/** localStorage 在插件宿主里不一定可用（沙箱、隐私模式、配额满）—— 兜一层。 */
function safeStorage(): Storage | undefined {
  try {
    if (typeof window === 'undefined') return undefined
    return window.localStorage
  } catch {
    return undefined
  }
}

function readKey<T>(key: string): T | undefined {
  const storage = safeStorage()
  if (storage === undefined) {
    console.info('[keepalive] localStorage 不可用，跳过 %s', key)
    return undefined
  }
  try {
    const raw = storage.getItem(KEY_PREFIX + key)
    if (raw === null || raw === '') return undefined
    const parsed = JSON.parse(raw) as Envelope<T>
    if (typeof parsed?.at !== 'number') return undefined
    const age = Date.now() - parsed.at
    if (age >= PERSIST_TTL_MS) {
      console.info('[keepalive] %s 已过期（%d 分钟前），忽略', key, Math.round(age / 60000))
      return undefined
    }
    console.info('[keepalive] %s 命中缓存（%d 分钟前）', key, Math.round(age / 60000))
    return parsed.v
  } catch (error) {
    console.info('[keepalive] %s 读取失败：', key, error)
    return undefined
  }
}

function writeKey<T>(key: string, value: T): void {
  const storage = safeStorage()
  if (storage === undefined) return
  try {
    storage.setItem(KEY_PREFIX + key, JSON.stringify({ v: value, at: Date.now() } satisfies Envelope<T>))
  } catch (error) {
    // 配额满等情况：功能照常，只是这次没存下来
    console.info('[keepalive] %s 写入失败：', key, error)
  }
}

/** 清掉某个键（用户点「刷新」时用）。 */
export function clearPersisted(key: string): void {
  safeStorage()?.removeItem(KEY_PREFIX + key)
}

/**
 * 带持久化的 state，用法与 `useState` 相同。
 *
 * @param key 全局唯一的键（建议 `页面名/字段名`）
 * @param initial 初值，或返回初值的函数
 */
export function usePersistentState<T>(
  key: string,
  initial: T | (() => T),
): [T, (next: T | ((prev: T) => T)) => void] {
  /*
   * 只在首次挂载时读一次缓存。
   *
   * 必须是 `useState` 的惰性初值 —— 写成每次 render 都读的普通表达式，
   * 会因为下面的 setter 写回缓存而反复变化，把依赖它的 effect 打成死循环。
   */
  const [value, setValue] = useState<T>(() => {
    const cached = readKey<T>(key)
    if (cached !== undefined) return cached
    return typeof initial === 'function' ? (initial as () => T)() : initial
  })

  const keyRef = useRef(key)
  keyRef.current = key

  const set = useCallback((next: T | ((prev: T) => T)) => {
    setValue(prev => {
      const resolved = typeof next === 'function' ? (next as (p: T) => T)(prev) : next
      writeKey(keyRef.current, resolved)
      return resolved
    })
  }, [])

  return [value, set]
}

/**
 * 当 `deps` 变化时重置、但**跳过首次执行**。
 *
 * 这是 `useEffect(() => reset(), deps)` 的安全版本：
 * 直接那样写会在挂载后立刻跑一次，把 `usePersistentState` 刚恢复的
 * 数据当场抹掉 —— 表现就是「加了缓存却还在重新加载」。
 *
 * @param reset 重置动作
 * @param deps 触发条件
 */
export function useResetOnChange(reset: () => void, deps: readonly unknown[]): void {
  const first = useRef(true)
  /** 用 ref 存最新回调，避免把它塞进依赖（调用方通常传内联箭头函数）。 */
  const resetRef = useRef(reset)
  resetRef.current = reset

  useEffect(() => {
    if (first.current) {
      first.current = false
      return
    }
    resetRef.current()
    // deps 由调用方给，故意只依赖它
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps)
}
