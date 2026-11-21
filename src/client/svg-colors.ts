/**
 * 科研绘图：颜色计算。
 *
 * 全部是从原编辑器（编辑器 - 精简.html）复刻过来的纯函数：
 *   `parseColor` `rgbToHsl` `hslToRgb` `rgbToHex` `adjustColor`
 *
 * ## 为什么单拎出来
 *
 * 这是整个编辑器里最容易写错、也最值得测的部分 ——
 * 色相旋转、饱和度缩放、无彩色特殊处理，每一项都有自己的边界。
 * 放在组件里既测不了，也不好读。
 */

export type Rgb = { r: number, g: number, b: number }
export type Hsl = { h: number, s: number, l: number }

/** 解析颜色字符串为 RGB。支持 `#rgb` `#rrggbb` `rgb()` `rgba()` 和常见颜色名。 */
export function parseColor(color: string): Rgb | undefined {
  const value = color.trim().toLowerCase()
  if (value === '') return undefined
  if (value === 'none' || value === 'transparent') return undefined

  /* #rgb / #rrggbb / #rrggbbaa */
  const hex = /^#([0-9a-f]{3,8})$/i.exec(value)
  if (hex !== null) {
    const raw = hex[1]!
    if (raw.length === 3) {
      return {
        r: Number.parseInt(raw[0]! + raw[0]!, 16),
        g: Number.parseInt(raw[1]! + raw[1]!, 16),
        b: Number.parseInt(raw[2]! + raw[2]!, 16),
      }
    }
    if (raw.length >= 6) {
      return {
        r: Number.parseInt(raw.slice(0, 2), 16),
        g: Number.parseInt(raw.slice(2, 4), 16),
        b: Number.parseInt(raw.slice(4, 6), 16),
      }
    }
    return undefined
  }

  /* rgb() / rgba() */
  const fn = /^rgba?\(([^)]+)\)$/.exec(value)
  if (fn !== null) {
    const parts = fn[1]!.split(/[,/\s]+/).filter(part => part !== '')
    if (parts.length < 3) return undefined
    const toByte = (part: string): number => {
      /* 支持百分比 */
      if (part.endsWith('%')) return Math.round((Number.parseFloat(part) / 100) * 255)
      return Math.round(Number.parseFloat(part))
    }
    const r = toByte(parts[0]!)
    const g = toByte(parts[1]!)
    const b = toByte(parts[2]!)
    if (![r, g, b].every(Number.isFinite)) return undefined
    return { r: clamp(r, 0, 255), g: clamp(g, 0, 255), b: clamp(b, 0, 255) }
  }

  /* 常见颜色名（素材里偶尔会用 white/black/red 这种） */
  const named: Record<string, string> = {
    white: '#ffffff',
    black: '#000000',
    red: '#ff0000',
    green: '#008000',
    blue: '#0000ff',
    yellow: '#ffff00',
    orange: '#ffa500',
    purple: '#800080',
    gray: '#808080',
    grey: '#808080',
    silver: '#c0c0c0',
    navy: '#000080',
    teal: '#008080',
    maroon: '#800000',
    olive: '#808000',
    lime: '#00ff00',
    aqua: '#00ffff',
    cyan: '#00ffff',
    fuchsia: '#ff00ff',
    magenta: '#ff00ff',
  }
  const mapped = named[value]
  return mapped === undefined ? undefined : parseColor(mapped)
}

/** 数字夹在区间内。 */
function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

/** RGB → HSL（h: 0~360，s/l: 0~100）。 */
export function rgbToHsl(r: number, g: number, b: number): Hsl {
  const rn = r / 255
  const gn = g / 255
  const bn = b / 255

  const max = Math.max(rn, gn, bn)
  const min = Math.min(rn, gn, bn)
  const delta = max - min

  let h = 0
  if (delta !== 0) {
    if (max === rn) h = ((gn - bn) / delta) % 6
    else if (max === gn) h = (bn - rn) / delta + 2
    else h = (rn - gn) / delta + 4
    h *= 60
    if (h < 0) h += 360
  }

  const l = (max + min) / 2
  const s = delta === 0 ? 0 : delta / (1 - Math.abs(2 * l - 1))

  return { h, s: s * 100, l: l * 100 }
}

/** HSL → RGB（输入 s/l 是 0~100）。 */
export function hslToRgb(h: number, s: number, l: number): Rgb {
  const sn = clamp(s, 0, 100) / 100
  const ln = clamp(l, 0, 100) / 100

  const c = (1 - Math.abs(2 * ln - 1)) * sn
  const hp = ((h % 360) + 360) % 360 / 60
  const x = c * (1 - Math.abs((hp % 2) - 1))

  let rn = 0
  let gn = 0
  let bn = 0
  if (hp < 1) { rn = c; gn = x }
  else if (hp < 2) { rn = x; gn = c }
  else if (hp < 3) { gn = c; bn = x }
  else if (hp < 4) { gn = x; bn = c }
  else if (hp < 5) { rn = x; bn = c }
  else { rn = c; bn = x }

  const m = ln - c / 2
  return {
    r: Math.round((rn + m) * 255),
    g: Math.round((gn + m) * 255),
    b: Math.round((bn + m) * 255),
  }
}

/** RGB → `#rrggbb`。 */
export function rgbToHex(r: number, g: number, b: number): string {
  const hex = (value: number): string =>
    clamp(Math.round(value), 0, 255).toString(16).padStart(2, '0')
  return `#${hex(r)}${hex(g)}${hex(b)}`
}

/**
 * 调整颜色：色相旋转 + 饱和度缩放 + 亮度缩放。
 *
 * ## 无彩色的特殊处理（原编辑器的做法，原样保留）
 *
 * 黑色/灰色/白色的饱和度是 0。直接 `h += 30` 出来的还是灰的 ——
 * 色相对无彩色不起作用。
 *
 * 所以要先把饱和度提到 60，顺序是：
 *
 *   · 中间亮度（10~90）  → 饱和度直接提到 60
 *   · 极暗（≤10）        → 亮度抬到 20，饱和度 60
 *   · 极亮（≥90）        → 亮度压到 80，饱和度 60
 *
 * 这样「给整张黑白图换个色调」才有可见效果。
 *
 * @param color 原色（任意 CSS 颜色）
 * @param hueDelta 色相偏移（度）
 * @param saturationPercent 饱和度百分比（100 = 不变）
 * @param lightnessPercent 亮度百分比（100 = 不变）
 * @returns `#rrggbb`；解析不了原色时原样返回
 */
export function adjustColor(
  color: string,
  hueDelta: number,
  saturationPercent: number,
  lightnessPercent: number,
): string {
  const rgb = parseColor(color)
  if (rgb === undefined) return color

  const hsl = rgbToHsl(rgb.r, rgb.g, rgb.b)

  if (hsl.s < 5 && (hueDelta !== 0 || saturationPercent !== 100)) {
    if (hsl.l > 10 && hsl.l < 90) {
      hsl.s = 60
    } else if (hsl.l <= 10) {
      hsl.l = Math.max(20, hsl.l)
      hsl.s = 60
    } else {
      hsl.l = Math.min(80, hsl.l)
      hsl.s = 60
    }
  }

  hsl.h = (hsl.h + hueDelta) % 360
  if (hsl.h < 0) hsl.h += 360

  hsl.s = clamp(hsl.s * (saturationPercent / 100), 0, 100)
  hsl.l = clamp(hsl.l * (lightnessPercent / 100), 0, 100)

  const next = hslToRgb(hsl.h, hsl.s, hsl.l)
  return rgbToHex(next.r, next.g, next.b)
}
