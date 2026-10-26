/**
 * 分页页码序列。
 *
 * 这是纯函数，边界情况（页数少、页数多、当前页在头/中/尾）最容易出错，
 * 单独测比在视图里测更直接。
 */
import { expect, test } from 'vitest'
import { buildPageList, clampPageInput } from '../src/client/leave-pager.ts'

test('页数少：全部显示，不出现省略号', () => {
  expect(buildPageList({ pageNum: 1, totalPages: 1 })).toEqual([1])
  expect(buildPageList({ pageNum: 1, totalPages: 5 })).toEqual([1, 2, 3, 4, 5])
  expect(buildPageList({ pageNum: 3, totalPages: 7 })).toEqual([1, 2, 3, 4, 5, 6, 7])
})

test('页数多：首末页始终显示，当前页附近展开', () => {
  const pages = buildPageList({ pageNum: 10, totalPages: 20 })
  expect(pages).toContain(1)
  expect(pages).toContain(20)
  expect(pages).toContain(10)
  // 当前页左右各 2 个
  for (const page of [8, 9, 10, 11, 12]) expect(pages).toContain(page)
  // 中间断开处要有省略号占位
  expect(pages).toContain(null)
})

test('页数多：当前页在头部时不留空洞省略号', () => {
  const pages = buildPageList({ pageNum: 1, totalPages: 20 })
  expect(pages[0]).toBe(1)
  // 头部连续，不该出现「1 … 2」
  expect(pages[1]).toBe(2)
  expect(pages).toContain(20)
})

test('页数多：当前页在尾部时尾部连续', () => {
  const pages = buildPageList({ pageNum: 20, totalPages: 20 })
  expect(pages.at(-1)).toBe(20)
  expect(pages.at(-2)).toBe(19)
  expect(pages).toContain(1)
})

test('页码必须是升序且不重复', () => {
  for (const total of [1, 5, 8, 20, 100]) {
    for (const current of [1, 2, 3, Math.ceil(total / 2), total - 1, total]) {
      if (current < 1 || current > total) continue
      const numbers = buildPageList({ pageNum: current, totalPages: total })
        .filter((page): page is number => page !== null)
      // 升序
      expect(numbers).toEqual([...numbers].sort((a, b) => a - b))
      // 不重复
      expect(new Set(numbers).size).toBe(numbers.length)
      // 当前页一定在里面
      expect(numbers).toContain(current)
      // 首末页一定在里面
      expect(numbers).toContain(1)
      expect(numbers).toContain(total)
    }
  }
})

test('非法输入被夹到合法范围，不抛错', () => {
  // 当前页越界
  expect(buildPageList({ pageNum: 0, totalPages: 5 })).toEqual([1, 2, 3, 4, 5])
  expect(buildPageList({ pageNum: 99, totalPages: 5 })).toEqual([1, 2, 3, 4, 5])
  // 总页数为 0 或负数当作 1 页
  expect(buildPageList({ pageNum: 1, totalPages: 0 })).toEqual([1])
  expect(buildPageList({ pageNum: 1, totalPages: -3 })).toEqual([1])
  // 小数被截断
  expect(buildPageList({ pageNum: 2.7, totalPages: 5.9 })).toEqual([1, 2, 3, 4, 5])
})

test('页码按钮数量有上限，不会撑爆一屏', () => {
  const pages = buildPageList({ pageNum: 50, totalPages: 100 })
  const numbers = pages.filter((page): page is number => page !== null)
  // 默认 maxButtons=7，实际数字不超过这个量级（首末+窗口）
  expect(numbers.length).toBeLessThanOrEqual(9)
  // 省略号也不该太多
  expect(pages.filter(page => page === null).length).toBeLessThanOrEqual(2)
})

// ---- 跳转输入 ----

test('跳转输入：合法数字夹到 1..总页数', () => {
  expect(clampPageInput('5', 20)).toBe(5)
  expect(clampPageInput(' 12 ', 20)).toBe(12)
  expect(clampPageInput('0', 20)).toBe(1)
  expect(clampPageInput('999', 20)).toBe(20)
  expect(clampPageInput('1', 1)).toBe(1)
})

test('跳转输入：非法内容返回 undefined，不跳页', () => {
  expect(clampPageInput('', 20)).toBeUndefined()
  expect(clampPageInput('   ', 20)).toBeUndefined()
  expect(clampPageInput('abc', 20)).toBeUndefined()
  expect(clampPageInput('1.5', 20)).toBeUndefined()
  expect(clampPageInput('-3', 20)).toBeUndefined()
  expect(clampPageInput('1e3', 20)).toBeUndefined()
})
