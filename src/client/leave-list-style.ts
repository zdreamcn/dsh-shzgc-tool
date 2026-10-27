/**
 * 请假列表的视觉规则：天数配色、出行类型徽章、请假类型徽章，
 * 以及图片灯箱的缩放/旋转范围。
 *
 * 全部是纯函数，独立成文件的原因：
 *   - 阈值和配色是业务规则，会调整，不该埋在 JSX 里
 *   - 可以直接单测边界值（1/3/7 天这些临界点最容易错）
 */

// ---------------------------------------------------------------------------
// 图片灯箱：缩放与旋转
// ---------------------------------------------------------------------------

/** 每次缩放的倍率。 */
export const ZOOM_STEP = 1.25
/** 缩放上下限：太小看不清、太大会糊成一片。 */
export const ZOOM_MIN = 0.25
export const ZOOM_MAX = 8
/** 每次旋转的角度。 */
export const ROTATE_STEP = 90

/** 把缩放值夹到合法范围。非有限值回落到 1。 */
export function clampZoom(value: number): number {
  if (!Number.isFinite(value)) return 1
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, value))
}

/** 把角度归一到 [0, 360)，避免连点旋转后数值无限增长。 */
export function normalizeAngle(value: number): number {
  if (!Number.isFinite(value)) return 0
  const wrapped = value % 360
  return wrapped < 0 ? wrapped + 360 : wrapped
}

// ---------------------------------------------------------------------------
// 请假时间范围：天数配色
// ---------------------------------------------------------------------------

/**
 * 天数的强调等级。
 *
 * 阈值（需求明确）：
 *   ≤1 天  → green
 *   >1 且 ≤3 天 → orange（加粗）
 *   >3 且 ≤7 天 → red（加粗）
 *   >7 天  → purple（加粗）
 */
export type DaysLevel = 'green' | 'orange' | 'red' | 'purple' | 'plain'

export function daysLevel(days: string | number): DaysLevel {
  /*
   * 注意 `Number('')` 是 0，不是 NaN —— 若直接转数字，
   * 空天数会被判成「≤1 天」而错误地显示绿色。
   * 所以空串要先拦掉。
   */
  const raw = typeof days === 'number' ? days : String(days).trim()
  if (raw === '') return 'plain'
  const value = typeof raw === 'number' ? raw : Number(raw)
  // 拿不到有效天数就不上色，原样输出
  if (!Number.isFinite(value) || value < 0) return 'plain'
  if (value <= 1) return 'green'
  if (value <= 3) return 'orange'
  if (value <= 7) return 'red'
  return 'purple'
}

/** 天数文案：`1` → `1天`；非法值原样返回。 */
export function formatDays(days: string): string {
  const text = String(days).trim()
  if (text === '') return ''
  const value = Number(text)
  if (!Number.isFinite(value)) return text
  // 去掉多余小数位（接口给的是整数，但保险起见）
  const shown = Number.isInteger(value) ? String(value) : value.toFixed(1)
  return `${shown}天`
}

// ---------------------------------------------------------------------------
// 出行类型
// ---------------------------------------------------------------------------

/**
 * 出行类型徽章。
 *
 * 需求：市内/省内/省外 三种用白色文字 + 不同背景色 + 图标；
 * **不在清单内的取值不加背景、直接用正文色**（学校以后可能加新类型）。
 */
export type TravelTone = 'city' | 'province' | 'country' | 'plain'

export function travelTone(travel: string): TravelTone {
  switch (travel.trim()) {
    case '市内': return 'city'
    case '省内': return 'province'
    case '省外': return 'country'
    default: return 'plain'
  }
}

/** 出行类型对应的图标（用系统 emoji，避免额外字体依赖）。 */
export function travelIcon(travel: string): string {
  switch (travelTone(travel)) {
    case 'city': return '🏙️'
    case 'province': return '🚌'
    case 'country': return '✈️'
    default: return ''
  }
}

// ---------------------------------------------------------------------------
// 请假类型
// ---------------------------------------------------------------------------

/**
 * 请假类型徽章。
 *
 * 需求：事假/病假/考试面试/其他 四种用白色文字 + 不同背景色 + 图标；
 * 不在清单内的不加背景、直接用正文色。
 *
 * 2026-10 补了「课程冲突」：实测 529 条里出现 2 条，学校确实在用它。
 * 它是「上课时间与要办的事撞了」而不是身体或家事原因，
 * 所以给一个独立的青绿色 + 日历图标，和事假/病假/考试面试/其他都能分开。
 */
export type LeaveTypeTone = 'personal' | 'sick' | 'exam' | 'conflict' | 'other' | 'plain'

export function leaveTypeTone(type: string): LeaveTypeTone {
  switch (type.trim()) {
    case '事假': return 'personal'
    case '病假': return 'sick'
    case '考试面试': return 'exam'
    case '课程冲突': return 'conflict'
    case '其他': return 'other'
    default: return 'plain'
  }
}

/** 请假类型对应的图标。 */
export function leaveTypeIcon(type: string): string {
  switch (leaveTypeTone(type)) {
    case 'personal': return '📝'
    case 'sick': return '🏥'
    case 'exam': return '🎓'
    // 课程冲突 = 上课时间撞了，用日历比用感叹号更贴切
    case 'conflict': return '📅'
    case 'other': return '📌'
    default: return ''
  }
}
