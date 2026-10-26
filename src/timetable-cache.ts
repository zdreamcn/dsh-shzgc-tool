/**
 * 课表数据的进程内缓存。
 *
 * 为什么需要：四个课表视图（教师/班级/场地/带班）每次进入都会重新打教务接口，
 * 带班课表更是「2 + 班级数」次串行请求，点进去要等好几秒。
 * 而课表一天变不了几次，5 分钟内的重复读取纯属浪费。
 *
 * 设计取舍：
 *   - **只放内存，不落盘**。课表会因调课、临时换教室而变；落盘后可能
 *     读到昨天的安排，风险高于收益。内存缓存随进程重启清空，最坏也旧 5 分钟。
 *   - **TTL 5 分钟**（需求确认）。调课不频繁，5 分钟内看到旧数据可接受。
 *   - **有容量上限 + LRU 淘汰**。防止长时间运行后内存无限增长
 *     （每个班级、每位老师都是一条缓存）。
 *   - **刷新按钮绕过缓存**：用户主动点刷新时传 bypass，保证能拿到最新。
 *   - **只缓存成功结果**：失败不缓存，否则一次网络抖动会让错误结果停留 5 分钟。
 */

/** 默认有效期：5 分钟（需求确认）。 */
export const TIMETABLE_CACHE_TTL_MS = 5 * 60 * 1000

/** 最多缓存多少条。一条是一个班级/老师的整周课表，估算几百条足够。 */
export const TIMETABLE_CACHE_MAX_ENTRIES = 400

type Entry = {
  /** 缓存的值，原样存 JSON 可序列化的对象。 */
  value: unknown
  /** 写入时刻（毫秒）。 */
  at: number
}

export type TimetableCacheStats = {
  /** 当前条数。 */
  size: number
  /** 命中次数，用于观察效果。 */
  hits: number
  /** 未命中次数。 */
  misses: number
}

/**
 * 一个带 TTL 与 LRU 的小缓存。
 *
 * 用 Map 的插入顺序实现 LRU：命中时把条目重新 set 一遍（移到末尾），
 * 淘汰时删掉第一个 key（最久未使用）。
 */
export class TimetableCache {
  private readonly entries = new Map<string, Entry>()
  private hits = 0
  private misses = 0

  constructor(
    private readonly ttlMs: number = TIMETABLE_CACHE_TTL_MS,
    private readonly maxEntries: number = TIMETABLE_CACHE_MAX_ENTRIES,
    /** 时间源，测试可注入固定值。 */
    private readonly now: () => number = () => Date.now(),
  ) {}

  /** 读缓存；过期或不存在返回 undefined。 */
  get(key: string): unknown {
    const entry = this.entries.get(key)
    if (entry === undefined) {
      this.misses += 1
      return undefined
    }
    if (this.now() - entry.at >= this.ttlMs) {
      // 过期即删除，避免继续占用容量
      this.entries.delete(key)
      this.misses += 1
      return undefined
    }
    // 命中：移到末尾（最近使用）
    this.entries.delete(key)
    this.entries.set(key, entry)
    this.hits += 1
    return entry.value
  }

  /** 写缓存，超容量时淘汰最久未使用的。 */
  set(key: string, value: unknown): void {
    this.entries.delete(key)
    this.entries.set(key, { value, at: this.now() })
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next()
      if (oldest.done === true) break
      this.entries.delete(oldest.value)
    }
  }

  /** 清空（如切换教务账号、退出登录时调用）。 */
  clear(): void {
    this.entries.clear()
  }

  stats(): TimetableCacheStats {
    return { size: this.entries.size, hits: this.hits, misses: this.misses }
  }
}

/**
 * 按 URL 查询参数拼缓存键。
 *
 * 参数排序后再拼，保证「同条件不同顺序」得到同一个键
 * （否则 a=1&b=2 与 b=2&a=1 会被当成两条缓存，白占容量）。
 */
export function cacheKeyFrom(scope: string, params: URLSearchParams, ignoreKeys: readonly string[] = []): string {
  const ignore = new Set(ignoreKeys)
  const pairs: string[] = []
  for (const [key, value] of params) {
    if (ignore.has(key)) continue
    pairs.push(`${key}=${value}`)
  }
  pairs.sort()
  return `${scope}?${pairs.join('&')}`
}
