/**
 * 人培修订：三个选项卡。
 *
 * ## 界面
 *
 *     ┌──────────────────────────────────────────────────┐
 *     │ 人培修订                                          │
 *     ├──────────────────────────────────────────────────┤
 *     │  人培修订  │  专业教学标准  │  政策文件           │
 *     │ ━━━━━━━━                                          │
 *     ├──────────────────────────────────────────────────┤
 *     │                                                  │
 *     │         （各选项卡内容）                          │
 *     │                                                  │
 *     └──────────────────────────────────────────────────┘
 *
 * ## 三个选项卡做什么
 *
 * 现在都是占位 —— 先把结构搭好，具体功能下一轮做：
 *
 *   · 人培修订     — 修订人才培养方案（拿现有方案改）
 *   · 专业教学标准  — 查/对照专业教学标准
 *   · 政策文件     — 国家、自治区、学校的相关政策文件
 *
 * ## 为什么用三选项卡而不是一个长页面
 *
 * 这三件事的操作节奏不同：修订是「拿方案改」，标准是「查阅对照」，
 * 政策是「找依据」。混在一页会让老师不知道从哪下手。
 */

import { useState } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { NS } from './locales.ts'
import { TeachingStandardPane } from './TeachingStandardPane.tsx'
import { PolicyPane } from './PolicyPane.tsx'
import { ExpertLaunchPane } from './ExpertLaunchPane.tsx'

/**
 * 三个选项卡。
 *
 * key 写全（`talentPlan.tab.talent` 而不是 `talent` + 拼接）——
 * 词典的「未引用键」断言靠静态扫描，拼接出来的 key 它认不出来。
 */
const TABS = [
  { key: 'talent', label: 'talentPlan.tab.talent' },
  { key: 'standard', label: 'talentPlan.tab.standard' },
  { key: 'policy', label: 'talentPlan.tab.policy' },
] as const

type TabKey = typeof TABS[number]['key']

export function TalentPlanView({ t, launchExpertSession }: {
  t: TranslateNS<typeof NS>
  /** 打开带专家预设的新会话；宿主没注入时按钮点了没反应（不会崩）。 */
  launchExpertSession?: (prompt?: string) => void
}) {
  const [tab, setTab] = useState<TabKey>('talent')

  return <div className="dcu-tp" data-dcu-talent-plan="">
    <style>{STYLE}</style>

    <header className="dcu-tp-header">
      <h2>{t('talentPlan.title')}</h2>
    </header>

    <nav className="dcu-tp-tabs" role="tablist">
      {TABS.map(item => <button
        key={item.key}
        type="button"
        role="tab"
        aria-selected={tab === item.key}
        className={tab === item.key ? 'dcu-tp-tab dcu-tp-tab-active' : 'dcu-tp-tab'}
        data-dcu-tp-tab={item.key}
        onClick={() => { setTab(item.key) }}
      >
        {t(item.label)}
      </button>)}
    </nav>

    <div className="dcu-tp-body" role="tabpanel">
      {/* 人培修订：上传方案查缺。标准 / 政策文件：从 cvae.com.cn 拉真实数据 */}
      {/*
        * 三个选项卡各有真实内容，没有占位分支了：
        *   standard → 专业教学标准（1299 条 + PDF）
        *   policy   → 政策文件（14 条通知公告）
        *   talent   → 专家启动页（打开带预设的新会话）
        */}
      {tab === 'standard'
        ? <TeachingStandardPane t={t} />
        : tab === 'policy'
          ? <PolicyPane t={t} />
          : <ExpertLaunchPane t={t} launchExpert={prompt => { launchExpertSession?.(prompt) }} />}
    </div>
  </div>
}

const STYLE = `
.dcu-tp{display:flex;flex-direction:column;height:100%;min-height:0}
.dcu-tp-header{padding:18px 20px 10px;flex:none}
.dcu-tp-header h2{margin:0;font-size:16px;font-weight:600}

/* ---- 选项卡 ---- */
.dcu-tp-tabs{display:flex;gap:4px;padding:0 20px;border-bottom:1px solid rgba(0,0,0,.08);flex:none}
.dcu-tp-tab{padding:9px 16px;border:none;background:transparent;color:var(--dcu-ttv-slot-text,#6b7280);font-size:13px;cursor:pointer;border-bottom:2px solid transparent;margin-bottom:-1px;transition:color .15s,border-color .15s;white-space:nowrap}
.dcu-tp-tab:hover{color:inherit}
.dcu-tp-tab-active{color:#16a34a;border-bottom-color:#16a34a;font-weight:500}

/* ---- 内容区 ---- */
/* 三个选项卡各自管布局（表格占满 / 启动页居中留有边距） */
.dcu-tp-body{flex:1;min-height:0;overflow-y:auto;display:flex;flex-direction:column}

body[data-ds-dark-theme] .dcu-tp-tabs{border-bottom-color:rgba(255,255,255,.1)}
`
