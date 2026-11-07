/**
 * 轻量 Toast（需求：切换状态/保存成功/保存失败都给提示）。
 *
 * ## 为什么自己写
 *
 * 项目里没有现成的 Toast —— 宿主 primitives 的提示在 portal 白名单之外，
 * 硬要复用容易和会话树的 role=alert 打架。这个组件只做一件事：
 * 在屏幕顶部中间偏下显示一条自动消失的提示。
 *
 * ## 层级
 *
 * 用 `Z.toast`（比对话框高）—— 提示必须能盖在模态框之上，
 * 否则在「学生详情」弹框里保存时看不到反馈。
 *
 * ## 无障碍
 *
 * `role="status"` + `aria-live="polite"`：读屏软件会念出来，
 * 又不会打断用户当前操作（对比 `role="alert"` 会抢占焦点）。
 */
import { useEffect, useState } from 'react'
import { Z } from './dialog-style.ts'

/**
 * 提示语气：
 *   success  成功（绿）
 *   error    失败（红）
 *   info     普通（灰）
 *   loading  进行中（灰，**不会自动消失**，要用 hide() 或换成别的提示收回）
 */
export type ToastTone = 'success' | 'error' | 'info' | 'loading'

export type ToastMessage = {
  /** 唯一 id：同一条提示重复触发时用来重置计时器。 */
  id: number
  text: string
  tone: ToastTone
  /** 自定义停留时长（毫秒）。0 = 常驻。不传用 tone 的默认值。 */
  durationMs?: number
}

/**
 * 各类提示的默认停留时长（毫秒）。
 *
 * 失败给 5 秒 —— 错误信息通常有好几句，2 秒根本看不完。
 * 进行中给 0 表示**不自动消失**（导入 125 行可能要几十秒）。
 */
const DURATION: Record<ToastTone, number> = {
  success: 2500,
  error: 5000,
  info: 2500,
  loading: 0,
}

/**
 * Toast 状态机。
 *
 * 用法：
 * ```tsx
 * const toast = useToast()
 * toast.show('已保存成功', 'success')
 * toast.show('正在导入…', 'loading')   // 不会自动消失
 * toast.hide()                        // 手动收掉
 * // 渲染：<ToastHost toast={toast.current} />
 * ```
 *
 * 同一条文字连续触发（比如连点两次保存）会**重置计时器**，
 * 不会出现「提示还在闪但内容没变」的困惑。
 */
export function useToast(): {
  current: ToastMessage | undefined
  show: (text: string, tone?: ToastTone, durationMs?: number) => void
  hide: () => void
} {
  const [current, setCurrent] = useState<ToastMessage | undefined>(undefined)

  useEffect(() => {
    if (current === undefined) return
    const duration = current.durationMs ?? DURATION[current.tone]
    /* 0 表示常驻（进度提示），不设计时器 */
    if (duration <= 0) return
    const timer = setTimeout(() => setCurrent(undefined), duration)
    return () => clearTimeout(timer)
    /* 依赖 id：同一条文字再触发会拿到新 id，计时器随之重置 */
  }, [current])

  return {
    current,
    show: (text, tone = 'info', durationMs) => {
      setCurrent({
        id: Date.now(),
        text,
        tone,
        /* 传了自定义时长就用它（0 = 常驻） */
        ...(durationMs === undefined ? {} : { durationMs }),
      })
    },
    hide: () => setCurrent(undefined),
  }
}

export function ToastHost({ toast }: { toast: ToastMessage | undefined }) {
  if (toast === undefined) return null
  return <>
    <style>{TOAST_STYLE}</style>
    <div
      className="dcu-toast"
      data-tone={toast.tone}
      data-dcu-toast=""
      /* 读屏会念出来，但不抢占焦点 */
      role="status"
      aria-live="polite"
    >
      {toast.text}
    </div>
  </>
}

const TOAST_STYLE = `
.dcu-toast{
  position:fixed;
  left:50%;
  /*
   * 顶部中间偏下（需求）：距离顶部 88px。
   * 比顶栏高一点，不压住标题栏，又比正中更靠近用户视线起点。
   */
  top:88px;
  transform:translateX(-50%);
  z-index:${Z.alert};
  max-width:min(420px,calc(100vw - 32px));
  padding:11px 20px;
  border-radius:10px;
  font-size:13px;
  line-height:1.5;
  font-weight:500;
  color:#fff;
  background:rgba(45,55,50,.96);
  box-shadow:0 8px 28px rgba(16,24,20,.24);
  pointer-events:none;
  animation:dcu-toast-in .18s ease-out;
  /* 长文本换行，不撑出屏幕 */
  word-break:break-word;
}
.dcu-toast[data-tone="success"]{background:#128a34}
.dcu-toast[data-tone="error"]{background:#c0362c}

@keyframes dcu-toast-in{
  /* 从上方滑入：位置在顶部，往下进场更自然 */
  from{opacity:0;transform:translateX(-50%) translateY(-8px)}
  to{opacity:1;transform:translateX(-50%) translateY(0)}
}
/* 用户设了「减少动态效果」就只淡入，不做位移 */
@media (prefers-reduced-motion: reduce){
  .dcu-toast{animation:none}
}
`
