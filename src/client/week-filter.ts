/**
 * 周次输入校验（纯函数，便于单测）。
 *
 * 教务场地课表的 zcd 参数只接受两种写法：
 *   "3"     单周
 *   "1-3"   区间（只允许一个连字符）
 *
 * 实测：逗号（如 "2,4"）、负号、字母都会让服务端抛异常，
 * 所以必须在提交前挡住，不能把用户的随手输入直接发给教务。
 * 空串表示「全部周次」，是合法值。
 */
export type WeekQuery =
  | { ok: true; value: string }
  | { ok: false; reason: 'format' | 'range' | 'order' }

export const MAX_WEEK = 30

export function parseWeekQuery(input: string): WeekQuery {
  const text = input.trim()
  if (text === '') return { ok: true, value: '' }

  const single = /^(\d+)$/.exec(text)
  const range = /^(\d+)\s*-\s*(\d+)$/.exec(text)

  if (single !== null) {
    const week = Number(single[1])
    if (week < 1 || week > MAX_WEEK) return { ok: false, reason: 'range' }
    return { ok: true, value: String(week) }
  }

  if (range !== null) {
    const from = Number(range[1])
    const to = Number(range[2])
    if (from < 1 || to > MAX_WEEK) return { ok: false, reason: 'range' }
    if (from > to) return { ok: false, reason: 'order' }
    return { ok: true, value: `${from}-${to}` }
  }

  return { ok: false, reason: 'format' }
}
