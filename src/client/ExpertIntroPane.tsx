/**
 * 人培修订选项卡：专家介绍 + 开始对话。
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
 *     │            [ 开始对话 ]                      │
 *     └──────────────────────────────────────────────┘
 *
 * ## 为什么不在这里放输入框
 *
 * 宿主不让我们在面板里渲染会话 composer 和对话流（会话 UI 绑在宿主布局上，
 * 插件拿不到那些组件）。在这里放一个仿制输入框，用户输入完还得跳走 ——
 * 多一步，且体验割裂。
 *
 * 所以只给两件事：
 *   · 点快捷话术 → **直接开对话并带上那句话**
 *   · 点「开始对话」 → 开空的专家对话
 *
 * 真正的对话界面（原生 composer + 对话流）在点下去之后才出现。
 */

import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import { NS } from './locales.ts'
import { ExpertBoard } from './ExpertHero.tsx'

export function ExpertIntroPane({ t, launchExpert }: PropsLocale<typeof NS> & {
  /** 打开带专家预设的原生会话，可带一句开场白。 */
  launchExpert?: (prompt?: string) => void
}) {
  return <div className="dcu-ei" data-dcu-expert-intro="">
    <style>{STYLE}</style>

    {/* 三问 + 六条话术（和会话首页同一份内容） */}
    <ExpertBoard t={t} onPick={prompt => { launchExpert?.(prompt) }} />

    {/* 开始对话 */}
    <div className="dcu-ei-actions">
      <button
        type="button"
        className="dcu-ei-start"
        data-dcu-expert-start=""
        onClick={() => { launchExpert?.() }}
      >
        {t('expertIntro.start')}
      </button>
      <p className="dcu-ei-hint">{t('expertIntro.hint')}</p>
    </div>
  </div>
}

const STYLE = `
.dcu-ei{display:flex;flex-direction:column;gap:16px;padding:24px 28px 40px;width:100%;max-width:1080px;margin:0 auto;box-sizing:border-box}

.dcu-ei-actions{display:flex;flex-direction:column;gap:8px;align-items:flex-start}
.dcu-ei-start{padding:10px 26px;border:none;border-radius:9px;background:#16a34a;color:#fff;font:inherit;font-size:13.5px;font-weight:500;cursor:pointer;transition:background .15s}
.dcu-ei-start:hover{background:#15803d}
.dcu-ei-hint{margin:0;font-size:11.5px;line-height:1.6;color:var(--dsw-alias-label-tertiary,#9ca3af)}
`
