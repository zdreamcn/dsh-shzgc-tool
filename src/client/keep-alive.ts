/**
 * 跨挂载/卸载的状态缓存。
 *
 * ## 为什么需要它
 *
 * 工作台面板是宿主主区域里的一个 keyed 插槽条目。用户在对话区和工作台之间
 * 来回切换时，宿主通过 `layout.selectPanel(id | null)` 换主区域内容 ——
 * **切回对话会把工作台整个从渲染树里摘掉**，我们面板里的组件（以及所有
 * `useState`/`useRef`）随之销毁。再切回来是**重新挂载**，数据自然重新拉。
 *
 * 「标签页没关闭」保住的是**标签列表**（那份状态存在 localStorage 里），
 * 保不住的是**页面里的数据**。这是两者容易混淆的地方。
 *
 * 宿主的行为我们改不了（那是宿主的主区域渲染逻辑），所以对策是把数据
 * 放在**模块级**：模块只求值一次，组件卸载再挂载也在。
 *
 * ## 用法
 *
 * ```ts
 * const [state, setState] = useKeepAlive('grades', () => ({ rows: [], page: 1 }))
 * ```
 *
 * 与 `useState` 用法一致，区别是：
 *   - 初值优先取缓存（缓存过期则用工厂函数的返回值）
 *   - 每次 `setState` 都会写回缓存
 *
 * ## 注意
 *
 * 缓存都是**模块级单例**，所以 key 必须全局唯一；同一页面如果可能
 * 同时开多个（比如拖出浮层），需要自己加区分前缀。
 */
import { useCallback, useRef, useState } from 'react'

/** 缓存有效期：10 分钟。超过就当没有，避免用户看到很久以前的旧数据。 */
export const KEEP_ALIVE_TTL_MS = 10 * 60 * 1000

type Entry = { value: unknown; at: number }

/** 全局缓存表。key -> 值 + 写入时刻。 */
const store = new Map<string, Entry>()

/** 读一个缓存；过期或没有就返回 undefined。 */
export function readKeepAlive<T>(key: string): T | undefined {
  const entry = store.get(key)
  if (entry === undefined) return undefined
  if (Date.now() - entry.at >= KEEP_ALIVE_TTL_MS) {
    store.delete(key)
    return undefined
  }
  return entry.value as T
}

/** 写一个缓存。 */
export function writeKeepAlive<T>(key: string, value: T): void {
  store.set(key, { value, at: Date.now() })
}

/** 清掉一个缓存（用户点「刷新」时可以调，强制下次重新拉）。 */
export function clearKeepAlive(key: string): void {
  store.delete(key)
}

/** 清掉全部缓存。 */
export function clearAllKeepAlive(): void {
  store.clear()
}

/**
 * 带缓存的 state。
 *
 * 和 `useState` 一样用，但值会被记到模块级缓存里，
 * 组件卸载（宿主切回对话）再挂载时自动恢复。
 */
export function useKeepAlive<T>(
  key: string,
  initial: T | (() => T),
): [T, (next: T | ((prev: T) => T)) => void] {
  /*
   * 只在首次挂载时读一次缓存。
   *
   * 这里必须是 `useState` 的惰性初值：如果写成每次 render 都读的普通表达式，
   * 而缓存又由下面的 setter 写回，引用一变就会触发依赖它的 effect 重跑 ——
   * 那正是「加了缓存却还在重新加载」的原因（踩过）。
   */
  const [value, setValue] = useState<T>(() => {
    const cached = readKeepAlive<T>(key)
    if (cached !== undefined) return cached
    return typeof initial === 'function' ? (initial as () => T)() : initial
  })
  /** 缓存 key 变了要跟着换（理论上不会，防御一下）。 */
  const keyRef = useRef(key)
  keyRef.current = key

  const set = useCallback((next: T | ((prev: T) => T)) => {
    setValue(prev => {
      const resolved = typeof next === 'function' ? (next as (p: T) => T)(prev) : next
      writeKeepAlive(keyRef.current, resolved)
      return resolved
    })
  }, [])

  return [value, set]
}
