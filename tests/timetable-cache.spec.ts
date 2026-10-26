/**
 * 课表缓存。
 *
 * 背景：四个课表视图每次进入都重新打教务接口，带班课表更是
 * 「2 + 班级数」次串行请求，点进去要等几秒。加了 5 分钟内存缓存。
 *
 * 这里锁死缓存的关键语义：TTL、LRU 淘汰、键规范化、统计与清空。
 * 这些一旦出错，用户会看到「明明刷新了还是旧数据」或内存无限增长。
 */
import { expect, test } from 'vitest'
import {
  TIMETABLE_CACHE_MAX_ENTRIES, TIMETABLE_CACHE_TTL_MS, TimetableCache, cacheKeyFrom,
} from '../src/timetable-cache.ts'

test('TTL：5 分钟内命中，到期后失效', () => {
  expect(TIMETABLE_CACHE_TTL_MS).toBe(5 * 60 * 1000)
  let now = 1_000_000
  const cache = new TimetableCache(5 * 60 * 1000, 10, () => now)
  cache.set('k', { v: 1 })
  expect(cache.get('k')).toEqual({ v: 1 })

  // 差 1 毫秒到期：仍命中
  now += 5 * 60 * 1000 - 1
  expect(cache.get('k')).toEqual({ v: 1 })

  // 到期：失效
  now += 1
  expect(cache.get('k')).toBeUndefined()
})

test('过期条目读取时被删除，不占用容量', () => {
  let now = 0
  const cache = new TimetableCache(1000, 10, () => now)
  cache.set('a', 1)
  expect(cache.stats().size).toBe(1)
  now += 1001
  cache.get('a')
  expect(cache.stats().size).toBe(0)
})

test('LRU：超容量淘汰最久未使用，最近访问的保留', () => {
  const cache = new TimetableCache(60_000, 3)
  cache.set('a', 1)
  cache.set('b', 2)
  cache.set('c', 3)
  // 访问 a，让它变成最近使用
  cache.get('a')
  // 插入 d，应淘汰最久未使用的 b
  cache.set('d', 4)
  expect(cache.stats().size).toBe(3)
  expect(cache.get('b')).toBeUndefined()
  expect(cache.get('a')).toBe(1)
  expect(cache.get('c')).toBe(3)
  expect(cache.get('d')).toBe(4)
})

test('容量上限介于合理区间', () => {
  expect(TIMETABLE_CACHE_MAX_ENTRIES).toBeGreaterThanOrEqual(100)
  expect(TIMETABLE_CACHE_MAX_ENTRIES).toBeLessThanOrEqual(2000)
})

test('键规范化：参数顺序无关、scope 区分、bypass 不参与', () => {
  const a = cacheKeyFrom('class', new URLSearchParams('xnm=2026&xqm=3'))
  const b = cacheKeyFrom('class', new URLSearchParams('xqm=3&xnm=2026'))
  expect(a).toBe(b)

  const teacher = cacheKeyFrom('teacher', new URLSearchParams('xnm=2026'))
  expect(teacher).not.toBe(cacheKeyFrom('class', new URLSearchParams('xnm=2026')))

  // bypass 与 t 不参与键：否则每次刷新都产生新键，缓存白存
  const withBypass = cacheKeyFrom('class', new URLSearchParams('xnm=2026&bypass=1'), ['bypass', 't'])
  expect(withBypass).toBe(cacheKeyFrom('class', new URLSearchParams('xnm=2026'), ['bypass', 't']))
})

test('命中与未命中计数正确', () => {
  const cache = new TimetableCache(60_000, 10)
  cache.get('missing')
  cache.set('hit', 1)
  cache.get('hit')
  cache.get('hit')
  const stats = cache.stats()
  expect(stats.hits).toBe(2)
  expect(stats.misses).toBe(1)
})

test('clear 清空后读不到任何缓存', () => {
  const cache = new TimetableCache(60_000, 10)
  cache.set('a', 1)
  cache.set('b', 2)
  cache.clear()
  expect(cache.stats().size).toBe(0)
  expect(cache.get('a')).toBeUndefined()
})

test('路由语义：第二次请求命中缓存不再取数，bypass 强制重取', async () => {
  const cache = new TimetableCache()
  let loads = 0
  const load = async (): Promise<{ n: number }> => { loads += 1; return { n: loads } }

  /** 复刻 respondWithCachedTimetable 的决策顺序。 */
  const respond = async (rawUrl: string): Promise<{ fromCache: boolean; value: unknown }> => {
    const url = new URL(rawUrl)
    const bypass = url.searchParams.get('bypass') === '1'
    const key = cacheKeyFrom('class', url.searchParams, ['bypass', 't'])
    if (!bypass) {
      const cached = cache.get(key)
      if (cached !== undefined) return { fromCache: true, value: cached }
    }
    const value = await load()
    cache.set(key, value)
    return { fromCache: false, value }
  }

  const first = await respond('http://x/api?xnm=2026&xqm=3')
  expect(first.fromCache).toBe(false)
  expect(loads).toBe(1)

  // 同参数再请求：命中缓存，不再取数
  const second = await respond('http://x/api?xnm=2026&xqm=3')
  expect(second.fromCache).toBe(true)
  expect(loads).toBe(1)
  expect(second.value).toEqual(first.value)

  // 参数顺序不同也算同一条件
  const reordered = await respond('http://x/api?xqm=3&xnm=2026')
  expect(reordered.fromCache).toBe(true)
  expect(loads).toBe(1)

  // bypass：即使有缓存也重新取数
  const bypassed = await respond('http://x/api?xnm=2026&xqm=3&bypass=1')
  expect(bypassed.fromCache).toBe(false)
  expect(loads).toBe(2)

  // 不同参数：不同键，各自取数
  await respond('http://x/api?xnm=2026&xqm=3&bhId=B1')
  expect(loads).toBe(3)
})
