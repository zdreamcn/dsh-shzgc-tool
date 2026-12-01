/**
 * 人培修订：专家启动页。
 *
 * ## 界面
 *
 *     ┌──────────────────────────────────────────────────┐
 *     │  ┌────┐  人培修订专家                             │
 *     │  │头像│  按国家教学标准与数字化政策修订高职培养方案  │
 *     │  └────┘                                          │
 *     │                                                  │
 *     │  能做什么                                         │
 *     │   · 六重校验：依据 / 结构 / 算术 / 图谱 / 时代 / 地域│
 *     │   · 引用政策先查级别与文号，材料不全同句说明       │
 *     │   · 学时学分跑脚本校验，不靠心算                  │
 *     │   · 待核项一律写【待核】，不编造文号与数值         │
 *     │                                                  │
 *     │  从这句话开始（点一下就在新会话里打开）            │
 *     │  ┌────────────────────────────────────────────┐ │
 *     │  │ 帮我编制或修订一份专业人才培养方案…         │ │
 *     │  ├────────────────────────────────────────────┤ │
 *     │  │ 按石河子与兵团口径审核现有方案…             │ │
 *     │  └────────────────────────────────────────────┘ │
 *     │                                                  │
 *     │  [开始修订]                                       │
 *     └──────────────────────────────────────────────────┘
 *
 * ## 为什么是「启动页」而不是自己实现聊天
 *
 * 这个专家要读 60 KB 的 references、跑 Python 校验脚本、多轮补材料 ——
 * 自己实现对话要重造 Agent 循环（工具调用、上下文压缩、文件读写）。
 *
 * 所以点「开始修订」时直接调 DSH 的 `startSession`，**带上专家预设**：
 *
 *     uiWorkspace.startSession(undefined, {
 *       agentPreset: 'training-program',
 *       prompt: 选中的那句,
 *     })
 *
 * 会话打开后就是 DSH 原生新会话的界面 —— 能聊天、能拖文档、能跑脚本，
 * 预设已经是这个专家。用户的「默认调用」就落在这里。
 */

import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { NS } from './locales.ts'

/** 启动专家会话；`prompt` 是预填进输入框的开场白。 */
export type LaunchExpert = (prompt?: string) => void

/** 三条快捷提示（来自专家包 plugin.json 的 quickPrompts）。 */
const QUICK_PROMPTS = [
  'expertLaunch.prompt1',
  'expertLaunch.prompt2',
  'expertLaunch.prompt3',
] as const

export function ExpertLaunchPane({ t, launchExpert }: {
  t: TranslateNS<typeof NS>
  launchExpert: LaunchExpert
}) {
  /** 点快捷提示：把那一句带进新会话。 */
  const start = (prompt: string): void => { launchExpert(prompt) }

  return <div className="dcu-exp-launch" data-dcu-expert-launch="">
    <style>{STYLE}</style>

    {/* 专家名片 */}
    <div className="dcu-exp-card">
      <div className="dcu-exp-avatar" aria-hidden="true">📋</div>
      <div className="dcu-exp-intro">
        <h3 className="dcu-exp-name">{t('expertLaunch.name')}</h3>
        <p className="dcu-exp-desc">{t('expertLaunch.desc')}</p>
      </div>
    </div>

    {/* 能力清单 */}
    <div className="dcu-exp-block">
      <h4 className="dcu-exp-block-title">{t('expertLaunch.abilities')}</h4>
      <ul className="dcu-exp-list">
        <li>{t('expertLaunch.ability1')}</li>
        <li>{t('expertLaunch.ability2')}</li>
        <li>{t('expertLaunch.ability3')}</li>
        <li>{t('expertLaunch.ability4')}</li>
      </ul>
    </div>

    {/* 快捷提示 */}
    <div className="dcu-exp-block">
      <h4 className="dcu-exp-block-title">{t('expertLaunch.quickTitle')}</h4>
      <div className="dcu-exp-prompts">
        {QUICK_PROMPTS.map(key => <button
          key={key}
          type="button"
          className="dcu-exp-prompt"
          data-dcu-expert-prompt={key}
          onClick={() => { start(t(key)) }}
        >
          {t(key)}
        </button>)}
      </div>
    </div>

    {/* 主操作 */}
    <div className="dcu-exp-actions">
      <button
        type="button"
        className="dcu-exp-primary"
        data-dcu-expert-start=""
        onClick={() => { start(t('expertLaunch.prompt1')) }}
      >
        {t('expertLaunch.start')}
      </button>
      <p className="dcu-exp-hint">{t('expertLaunch.hint')}</p>
    </div>
  </div>
}

const STYLE = `
.dcu-exp-launch{display:flex;flex-direction:column;gap:16px;padding:20px 24px;max-width:760px}

/* ---- 名片 ---- */
.dcu-exp-card{display:flex;gap:14px;align-items:flex-start;padding:16px;border-radius:12px;background:rgba(22,163,74,.07);border:1px solid rgba(22,163,74,.18)}
.dcu-exp-avatar{flex:none;width:52px;height:52px;border-radius:12px;display:flex;align-items:center;justify-content:center;font-size:26px;background:rgba(22,163,74,.14)}
.dcu-exp-intro{flex:1;min-width:0}
.dcu-exp-name{margin:0 0 6px;font-size:15.5px;font-weight:600}
.dcu-exp-desc{margin:0;font-size:12.5px;line-height:1.7;color:var(--dcu-ttv-slot-text,#4b5563)}

/* ---- 区块 ---- */
.dcu-exp-block{display:flex;flex-direction:column;gap:8px}
.dcu-exp-block-title{margin:0;font-size:12.5px;font-weight:600;color:var(--dcu-ttv-slot-text,#6b7280)}
.dcu-exp-list{margin:0;padding-left:20px;display:flex;flex-direction:column;gap:5px;font-size:12.5px;line-height:1.7}
.dcu-exp-list li::marker{color:#16a34a}

/* ---- 快捷提示 ---- */
.dcu-exp-prompts{display:flex;flex-direction:column;gap:6px}
.dcu-exp-prompt{padding:11px 13px;border:1px solid rgba(0,0,0,.12);border-radius:8px;background:transparent;color:inherit;font:inherit;font-size:12.5px;line-height:1.65;text-align:left;cursor:pointer;transition:border-color .15s,background .15s}
.dcu-exp-prompt:hover{border-color:#16a34a;background:rgba(22,163,74,.06)}

/* ---- 操作 ---- */
.dcu-exp-actions{display:flex;flex-direction:column;gap:8px;align-items:flex-start}
.dcu-exp-primary{padding:9px 20px;border:none;border-radius:8px;background:#16a34a;color:#fff;font:inherit;font-size:13px;font-weight:500;cursor:pointer}
.dcu-exp-primary:hover{background:#15803d}
.dcu-exp-hint{margin:0;font-size:11.5px;line-height:1.7;color:var(--dcu-ttv-slot-text,#9ca3af)}

body[data-ds-dark-theme] .dcu-exp-card{background:rgba(22,163,74,.14);border-color:rgba(22,163,74,.3)}
body[data-ds-dark-theme] .dcu-exp-avatar{background:rgba(22,163,74,.22)}
body[data-ds-dark-theme] .dcu-exp-prompt{border-color:rgba(255,255,255,.16)}
body[data-ds-dark-theme] .dcu-exp-prompt:hover{background:rgba(22,163,74,.12)}
`
