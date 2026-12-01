/**
 * 人培修订选项卡：专家首页 + 输入框。
 *
 * ## 界面
 *
 *     ┌──────────────────────────────────────────────┐
 *     │ 📋 人培修订专家                               │
 *     │ 按国家教学标准与数字化政策修订高职培养方案     │
 *     │                                              │
 *     │ 开工前先告诉我三件事                          │
 *     │   ① 专业名称及代码  ② 学制与总学时            │
 *     │   ③ 面向的岗位群                             │
 *     │                                              │
 *     │ ┌──────────────────┬────────────────────────┐│
 *     │ │ 帮我编制或修订…  │ 按石河子与兵团口径…    ││
 *     │ └──────────────────┴────────────────────────┘│
 *     │                                              │
 *     │ ┌──────────────────────────────────── 发送 ─┐│
 *     │ │ 说点什么，或者点上面的快捷话术…            ││
 *     │ └──────────────────────────────────────────┘│
 *     └──────────────────────────────────────────────┘
 *
 * ## 为什么发送后要跳走
 *
 * 宿主不让我们在这个面板里渲染完整会话（会话 UI 绑在宿主布局上）。
 * 所以这里只做「输入」，发送时调 `startSession` 建一个**带专家预设的
 * 原生会话**，把这段文字带过去 —— 之后的对话（工具调用、读 references、
 * 跑脚本、多轮补材料）全在原生会话里进行。
 *
 * 内容和会话首页共用 `ExpertBoard`（三问 + 快捷话术），避免两处维护。
 */

import { useCallback, useRef, useState } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import { NS } from './locales.ts'
import { ExpertBoard } from './ExpertHero.tsx'

export function ExpertLaunchPane({ t, launchExpert }: PropsLocale<typeof NS> & {
  /** 打开带专家预设的新会话，并把文字带过去。 */
  launchExpert?: (prompt?: string) => void
}) {
  const [text, setText] = useState('')
  const areaRef = useRef<HTMLTextAreaElement | null>(null)

  /** 点快捷话术：填进输入框并聚焦，让老师接着改。 */
  const pick = useCallback((value: string): void => {
    setText(value)
    areaRef.current?.focus()
  }, [])

  /** 发送：把文字带进专家会话。 */
  const send = useCallback((): void => {
    const value = text.trim()
    if (value === '') return
    launchExpert?.(value)
    setText('')
  }, [text, launchExpert])

  return <div className="dcu-exl" data-dcu-expert-launch="">
    <style>{STYLE}</style>

    {/* 三问 + 快捷话术（和会话首页同一份内容） */}
    <ExpertBoard t={t} onPick={pick} />

    {/* 输入框 */}
    <div className="dcu-exl-composer">
      <textarea
        ref={areaRef}
        className="dcu-exl-input"
        data-dcu-expert-input=""
        value={text}
        rows={3}
        placeholder={t('expertLaunch.placeholder')}
        onChange={event => { setText(event.target.value) }}
        onKeyDown={event => {
          /* Enter 发送，Shift+Enter 换行 */
          if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault()
            send()
          }
        }}
      />
      <button
        type="button"
        className="dcu-exl-send"
        data-dcu-expert-send=""
        aria-label={t('expertLaunch.send')}
        title={t('expertLaunch.send')}
        disabled={text.trim() === ''}
        onClick={send}
      >
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path d="M8 13V3M3.5 7.5 8 3l4.5 4.5" stroke="currentColor" strokeWidth="1.6"
            strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
    </div>

    <p className="dcu-exl-hint">{t('expertLaunch.sendHint')}</p>
  </div>
}

const STYLE = `
/* 内容区宽度和截图一致：居中、最宽 1080px */
.dcu-exl{display:flex;flex-direction:column;gap:14px;padding:24px 28px 40px;width:100%;max-width:1080px;margin:0 auto;box-sizing:border-box}

/* ---- 输入框（仿原生：大圆角、右下角圆形发送键） ---- */
.dcu-exl-composer{position:relative;display:flex;align-items:flex-end;gap:10px;padding:12px 14px;border:1px solid rgba(0,0,0,.14);border-radius:16px;background:var(--dsw-alias-bg-base,#fff);transition:border-color .15s,box-shadow .15s}
.dcu-exl-composer:focus-within{border-color:rgba(22,163,74,.55);box-shadow:0 0 0 3px rgba(22,163,74,.08)}
.dcu-exl-input{flex:1;min-height:52px;max-height:200px;border:none;outline:none;background:transparent;color:inherit;font:inherit;font-size:13.5px;line-height:1.7;resize:none}
.dcu-exl-input::placeholder{color:var(--dsw-alias-label-tertiary,#9ca3af)}

.dcu-exl-send{flex:none;width:30px;height:30px;display:flex;align-items:center;justify-content:center;border:none;border-radius:999px;background:#16a34a;color:#fff;cursor:pointer;transition:background .15s}
.dcu-exl-send:hover:not(:disabled){background:#15803d}
.dcu-exl-send:disabled{opacity:.4;cursor:default}

.dcu-exl-hint{margin:0;font-size:11.5px;line-height:1.6;color:var(--dsw-alias-label-tertiary,#9ca3af)}

body[data-ds-dark-theme] .dcu-exl-composer{border-color:rgba(255,255,255,.16);background:#1b201d}
body[data-ds-dark-theme] .dcu-exl-composer:focus-within{border-color:rgba(34,197,94,.6)}
`
