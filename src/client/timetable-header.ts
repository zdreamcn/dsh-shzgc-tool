/**
 * 课表表头需要的两项信息：登录用户名称、当前第几周。
 *
 * 用户名称来自宿主账号服务的 `remote.account.getProfile`（与官方账号设置页同源）；
 * 未登录或取不到名字时退回「我的课表」，不让表头出现空占位。
 */

/** 学期起始日（第 1 周周一）。真实学期开始后只需改这里，或用采集结果覆盖。 */
export const TERM_START = '2026-09-01'

/** 一个学期的总周数，用于把“放假后”的周次钳制在合理范围。 */
export const TERM_WEEKS = 20

const MS_PER_WEEK = 7 * 24 * 60 * 60 * 1000

/** 把 YYYY-MM-DD 按本地时区解析为当天 0 点，避免 UTC 偏移导致差一天。 */
export function parseLocalDate(text: string): Date | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text.trim())
  if (match === null) return undefined
  const [, year, month, day] = match
  const monthIndex = Number(month) - 1
  const dayOfMonth = Number(day)
  // 月份或日期越界（如 13 月、2 月 30 日）时 Date 会自动进位成别的日子，
  // 这里回读字段确认没被改写，否则视为非法输入。
  const date = new Date(Number(year), monthIndex, dayOfMonth)
  if (date.getFullYear() !== Number(year) || date.getMonth() !== monthIndex || date.getDate() !== dayOfMonth) return undefined
  return Number.isNaN(date.getTime()) ? undefined : date
}

/** 计算给定日期落在学期第几周（1 起，钳制在 1..TERM_WEEKS）。 */
export function weekOfTerm(now: Date, termStart = TERM_START, totalWeeks = TERM_WEEKS): number {
  const start = parseLocalDate(termStart)
  if (start === undefined) return 1
  const dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  // 用「距开学多少天」而不是时间差除法：夏令时与跨月都不会漂移。
  const days = Math.round((dayStart.getTime() - start.getTime()) / 86_400_000)
  const week = Math.floor(days / 7) + 1
  return Math.min(totalWeeks, Math.max(1, week))
}

/** 当前周次。 */
export function currentWeek(now = new Date()): number {
  return weekOfTerm(now)
}

type ProfileOutcome =
  | null
  | { status: 'failed' }
  | { status: 'ready'; value: { id: string | null; name: string | null; contact?: string | null } }

type ProfileResult = { ok: true; value: ProfileOutcome } | { ok: false; error?: unknown }

/** 只声明本模块用到的部分，避免与余额模块的 AccountRemote 相互覆盖。 */
export type ProfileRemote = {
  getProfile?: (client: { version: string; locale: string; timezoneOffsetSeconds: number }) => Promise<ProfileResult>
}

/** 从 profile 结果里挑一个可展示的名字：昵称优先，其次联系方式。 */
export function displayNameFrom(outcome: ProfileOutcome): string | undefined {
  if (outcome === null || outcome.status !== 'ready') return undefined
  const name = (outcome.value.name ?? '').trim()
  if (name !== '') return name
  const contact = (outcome.value.contact ?? '').trim()
  return contact === '' ? undefined : contact
}

/**
 * 读取登录用户名称。
 * @returns 取不到时返回 undefined，调用方退回通用标题。
 */
export async function fetchAccountName(account: ProfileRemote | undefined): Promise<string | undefined> {
  if (typeof account?.getProfile !== 'function') return undefined
  try {
    const result = await account.getProfile({
      version: '1',
      locale: typeof navigator === 'undefined' || navigator.language === '' ? 'zh-CN' : navigator.language,
      timezoneOffsetSeconds: -new Date().getTimezoneOffset() * 60,
    })
    if (!result.ok) return undefined
    return displayNameFrom(result.value)
  } catch {
    return undefined
  }
}
