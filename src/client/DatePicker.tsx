/**
 * 统一的日期选择控件（需求：4 处日历都换掉，弹层和输入框都要好看）。
 *
 * ## 为什么不用原生 `<input type="date">`
 *
 * 原生控件的**弹层是浏览器画的，CSS 完全管不到** ——
 * 各浏览器长相不同、也没法匹配本插件的绿白风格。
 * 需求要求「弹层样式」也好看，所以只能自己接管。
 *
 * ## 为什么选 flatpickr
 *
 * - 只做日期选择，不是整套 UI 库（不受 Arco 那种「引一个组件拉进整个包」的拖累）
 * - 无框架依赖，和现有 React 代码并存很容易
 * - 体积小（dist 121 KB，压缩后进 bundle 约 40 KB）
 * - 自带中文语言包
 *
 * ## 用法
 *
 * 平时它就是一个普通输入框（可以手打 `2026-11-03`），
 * 点一下弹出自己画的日历面板 —— 那个面板的样式完全由本文件的 CSS 控制。
 *
 * ## 两种模式
 *
 * - `date`：`2026-11-03`
 * - `month`：`2026-11`（入学年月只要年月，不要日）
 */
import { useEffect, useRef } from 'react'
/*
 * flatpickr 的产物是 UMD，`module.exports = flatpickr` ——
 * **没有 `.default`**。
 *
 * 打包器（rolldown）用 `__toESM(mod, 1)` 包装它，得到的对象形状是：
 *
 * ```
 * { default: <原 module.exports>, ...具名导出 }
 * ```
 *
 * 所以 `import flatpickrFactory from 'flatpickr'` 拿到的确实是函数 ——
 * 前提是**不要**让打包器直接引用 `.default`。之前就在这踩过：
 * 产物里生成的是 `import_flatpickr.default(...)`，而那个对象上
 * `.default` 是 undefined，于是 `undefined(input, {...})` 直接抛错，
 * 控件根本没初始化 —— 表现就是「点击没反应」。
 *
 * 这里改成在运行时**显式兜一次**：优先取 `.default`，
 * 取不到就认为模块本身就是函数。两种打包形状都能用。
 */
import flatpickrModule from 'flatpickr'
import { Mandarin } from 'flatpickr/dist/l10n/zh.js'

/** 从各种模块形状里取出真正的 flatpickr 函数。 */
function resolveFlatpickr(): FlatpickrFn {
  const candidate = flatpickrModule as unknown
  if (typeof candidate === 'function') return candidate as FlatpickrFn
  const withDefault = (candidate as { default?: unknown })?.default
  if (typeof withDefault === 'function') return withDefault as FlatpickrFn
  throw new Error('flatpickr 加载失败')
}

type FlatpickrFn = (
  element: HTMLElement,
  options: Record<string, unknown>,
) => { destroy: () => void }
import { DATE_PICKER_CSS } from './date-picker-css.ts'

export type DatePickerProps = {
  /** 当前值：`2026-11-03`（date）或 `2026-11`（month）。空串表示未填。 */
  value: string
  /** 只选年月还是完整日期。 */
  mode: 'date' | 'month'
  onChange: (next: string) => void
  /** 失焦时触发（用于即时校验）。 */
  onBlur?: () => void
  /** 无障碍标签。 */
  label: string
  /** 标红边框（校验失败时）。 */
  invalid?: boolean
  /** 测试用选择器。 */
  testId?: string
}

/** `2026-11-03` / `2026-11` → Date；空串或非法返回 undefined。 */
function parseValue(text: string, mode: 'date' | 'month'): Date | undefined {
  const trimmed = text.trim()
  if (trimmed === '') return undefined
  /* month 补上 1 号，让 flatpickr 能定位到那个月 */
  const normalized = mode === 'month' ? `${trimmed}-01` : trimmed
  const parsed = new Date(`${normalized}T00:00:00`)
  return Number.isNaN(parsed.getTime()) ? undefined : parsed
}

/** Date → `2026-11-03` / `2026-11`。 */
function formatValue(date: Date, mode: 'date' | 'month'): string {
  const pad = (n: number): string => String(n).padStart(2, '0')
  const y = date.getFullYear()
  const m = pad(date.getMonth() + 1)
  return mode === 'month' ? `${y}-${m}` : `${y}-${m}-${pad(date.getDate())}`
}

export function DatePicker({
  value, mode, onChange, onBlur, label, invalid, testId,
}: DatePickerProps) {
  const inputRef = useRef<HTMLInputElement>(null)
  /*
   * 用 ref 存最新的 onChange —— flatpickr 的实例只创建一次，
   * 如果它闭包捕获了旧的 onChange，父组件重渲染后回调就失效了
   *（表现为「点了日期但值没变」）。
   */
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange

  useEffect(() => {
    const input = inputRef.current
    if (input === null) return

    /*
     * 用 resolveFlatpickr() 取函数，而不是直接引用模块的 `.default` ——
     * 后者在 UMD 打包下可能是 undefined（详见文件顶部说明）。
     */
    let picker: { destroy: () => void }
    try {
      picker = resolveFlatpickr()(input, {
        locale: Mandarin,
      dateFormat: mode === 'month' ? 'Y-m' : 'Y-m-d',
      /* 不用 flatpickr 自带的 altInput —— 我们自己控制输入框样式 */
      altInput: false,
      allowInput: true,
      disableMobile: true,
      defaultDate: parseValue(value, mode),
      plugins: [],
      onChange: (_dates: Date[], dateStr: string) => {
        onChangeRef.current(dateStr)
      },
      onClose: () => {
        /* 面板关掉才算失焦，避免「点日期时先触发 blur 再触发 change」 */
        onBlur?.()
      },
      })
    } catch (cause) {
      /* 初始化失败不能静默 —— 否则又是「点击没反应」却查不到原因 */
      // eslint-disable-next-line no-console
      console.error('[DatePicker] 初始化失败：', cause)
      return
    }

    return () => {
      picker.destroy()
    }
    /*
     * 只依赖 mode：改 mode 要重建实例。
     * value 不放进依赖 —— 否则每次输入都销毁重建，面板会闪、
     * 光标也会丢。值的同步走下面那个 effect。
     */
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode])

  /* 外部改值（比如自动填充）时同步到控件 */
  useEffect(() => {
    const input = inputRef.current
    if (input === null) return
    if (input.value === value) return
    input.value = value
  }, [value])

  return <>
    <style>{DATE_PICKER_CSS}</style>
    <input
      ref={inputRef}
      className="dcu-date-input"
      type="text"
      inputMode="numeric"
      placeholder={mode === 'month' ? 'YYYY-MM' : 'YYYY-MM-DD'}
      defaultValue={value}
      aria-label={label}
      data-invalid={invalid === true}
      data-dcu-date-picker={testId ?? ''}
      onChange={event => onChange(event.target.value)}
      onBlur={() => onBlur?.()}
    />
  </>
}
