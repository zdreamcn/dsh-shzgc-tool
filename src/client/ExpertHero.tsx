/**
 * 专家会话的首页内容：专家用法 + 快速话术。
 *
 * ## 放哪
 *
 * 和 `NavHome` 一样 portal 到宿主 hero 的 stack 容器
 *（`_composerHero > :first-child > _stack`）—— 宿主的标题、输入框、
 * 工具条全部保持原生，我们只往里面塞一块自己的 DOM。
 *
 * 差别：普通会话塞导航站，专家会话塞这个。二选一，由 `CodexSidebar`
 * 根据「当前会话是不是专家会话」决定。
 *
 * ## 为什么要「三问对齐」
 *
 * 专家文档里明确要求开工前先确认三件事（专业名称及代码 / 学制与总学时 /
 * 面向岗位群），缺了它只能反问。把这三点摆在首页，老师一眼知道该准备什么，
 * 少一轮往返。
 *
 * ## 话术为什么是「填进输入框」而不是「直接发送」
 *
 * 老师多半要改一改（换成自己的专业名、加上班级）。填进去让他改，
 * 比直接发出去更实用。
 */

import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { BookOpen, FileText } from 'lucide-react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import { NS } from './locales.ts'

/** 快速话术：文案 key + 实际填进输入框的句子。 */
const PROMPTS: readonly ('expertHero.prompt1' | 'expertHero.prompt2' | 'expertHero.prompt3'
  | 'expertHero.prompt4' | 'expertHero.prompt5' | 'expertHero.prompt6')[] = [
  'expertHero.prompt1',
  'expertHero.prompt2',
  'expertHero.prompt3',
  'expertHero.prompt4',
  'expertHero.prompt5',
  'expertHero.prompt6',
]

export function ExpertHero({ t, onPick, onOpenTab }: PropsLocale<typeof NS> & {
  /** 把话术填进输入框。 */
  onPick: (text: string) => void
  /** 打开查询类工作台页签（专业教学标准 / 政策文件）。 */
  onOpenTab?: (id: 'teaching-standard' | 'policy-docs') => void
}) {
  const [target, setTarget] = useState<HTMLElement | null>(null)

  useEffect(() => {
    /*
     * 宿主会在会话间重建 hero 节点，所以跟着 DOM 变化重新找落点。
     * 选择器和 `NavHome` 保持一致 —— 用的是宿主自己的结构，不是猜的。
     */
    const sync = (): void => {
      setTarget(document.querySelector(
        '[data-phase=hero] [class*="_composerHero"]>:first-child>[class$="_stack"]',
      ))
    }
    sync()
    const observer = new MutationObserver(sync)
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-phase'],
    })
    return () => { observer.disconnect() }
  }, [])

  if (target === null) return null

  return createPortal(<ExpertBoard t={t} onPick={onPick} onOpenTab={onOpenTab} />, target)
}

/** 内容本体。导出是为了让布局校验脚本能直接渲染静态标记。 */
export function ExpertBoard({ t, onPick, onOpenTab }: PropsLocale<typeof NS> & {
  onPick: (text: string) => void
  onOpenTab?: (id: 'teaching-standard' | 'policy-docs') => void
}) {
  return <div className="dcu-eh" data-dcu-expert-hero="">
    <style>{STYLE}</style>

    <div className="dcu-eh-head">
      <span className="dcu-eh-avatar" aria-hidden="true">📋</span>
      <div className="dcu-eh-titles">
        <h1 className="dcu-eh-name">{t('expertHero.name')}</h1>
        <p className="dcu-eh-desc">{t('expertHero.desc')}</p>
      </div>
    </div>

    {/* 三问对齐 */}
    <div className="dcu-eh-ask">
      <span className="dcu-eh-ask-title">{t('expertHero.askTitle')}</span>
      <ol className="dcu-eh-ask-list">
        <li>{t('expertHero.ask1')}</li>
        <li>{t('expertHero.ask2')}</li>
        <li>{t('expertHero.ask3')}</li>
      </ol>
    </div>

    {/* 快速话术 */}
    <div className="dcu-eh-prompts">
      {PROMPTS.map(key => <button
        key={key}
        type="button"
        className="dcu-eh-prompt"
        data-dcu-expert-prompt={key}
        onClick={() => { onPick(t(key)) }}
      >
        {t(key)}
      </button>)}
    </div>

    {/*
      两个查询工具在这里给入口：修订方案时经常要翻标准和政策，
      但它们是「看表格 / 读全文」，不需要会话，所以单独开工作台页签。
    */}
    {onOpenTab !== undefined && <div className="dcu-eh-tools">
      <button
        type="button"
        className="dcu-eh-tool"
        data-dcu-expert-tool="teaching-standard"
        onClick={() => { onOpenTab('teaching-standard') }}
      >
        <BookOpen size={14} strokeWidth={1.7} />
        {t('talentPlan.tab.standard')}
      </button>
      <button
        type="button"
        className="dcu-eh-tool"
        data-dcu-expert-tool="policy-docs"
        onClick={() => { onOpenTab('policy-docs') }}
      >
        <FileText size={14} strokeWidth={1.7} />
        {t('talentPlan.tab.policy')}
      </button>
    </div>}

    <p className="dcu-eh-hint">{t('expertHero.hint')}</p>
  </div>
}

const STYLE = `
.dcu-eh{width:100%;display:flex;flex-direction:column;gap:14px;margin:0 0 20px;text-align:left}

/* ---- 标题 ---- */
.dcu-eh-head{display:flex;align-items:center;gap:12px}
.dcu-eh-avatar{flex:none;width:44px;height:44px;border-radius:11px;display:flex;align-items:center;justify-content:center;font-size:22px;background:rgba(22,163,74,.12)}
.dcu-eh-titles{min-width:0}
.dcu-eh-name{margin:0;font-size:20px;font-weight:600;line-height:1.4}
.dcu-eh-desc{margin:2px 0 0;font-size:13px;line-height:1.6;color:var(--dsw-alias-label-secondary,#6b7280)}

/* ---- 三问 ---- */
.dcu-eh-ask{display:flex;flex-direction:column;gap:5px;padding:10px 13px;border-radius:10px;background:rgba(22,163,74,.06);border-left:3px solid #16a34a}
.dcu-eh-ask-title{font-size:12.5px;font-weight:600;color:#15803d}
.dcu-eh-ask-list{margin:0;padding-left:20px;display:flex;flex-direction:column;gap:2px;font-size:12.5px;line-height:1.65}
.dcu-eh-ask-list li::marker{color:#16a34a}

/* ---- 话术 ---- */
.dcu-eh-prompts{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
.dcu-eh-prompt{padding:10px 12px;border:1px solid rgba(0,0,0,.1);border-radius:9px;background:transparent;color:inherit;font:inherit;font-size:12.5px;line-height:1.6;text-align:left;cursor:pointer;transition:border-color .15s,background .15s}
.dcu-eh-prompt:hover{border-color:#16a34a;background:rgba(22,163,74,.05)}

/* ---- 查询工具入口 ---- */
.dcu-eh-tools{display:flex;gap:8px;flex-wrap:wrap}
.dcu-eh-tool{display:inline-flex;align-items:center;gap:6px;padding:7px 13px;border:1px solid rgba(0,0,0,.1);border-radius:8px;background:transparent;color:inherit;font:inherit;font-size:12.5px;cursor:pointer;transition:border-color .15s,background .15s}
.dcu-eh-tool:hover{border-color:#16a34a;background:rgba(22,163,74,.05)}
body[data-ds-dark-theme] .dcu-eh-tool{border-color:rgba(255,255,255,.14)}
body[data-ds-dark-theme] .dcu-eh-tool:hover{background:rgba(22,163,74,.12)}

/* ---- 提示 ---- */
.dcu-eh-hint{margin:0;font-size:11.5px;line-height:1.6;color:var(--dsw-alias-label-tertiary,#9ca3af)}

@container dcu-new-conversation (max-width:720px){
  .dcu-eh-prompts{grid-template-columns:minmax(0,1fr)}
}
body[data-ds-dark-theme] .dcu-eh-avatar{background:rgba(22,163,74,.2)}
body[data-ds-dark-theme] .dcu-eh-ask{background:rgba(22,163,74,.12);border-left-color:#22c55e}
body[data-ds-dark-theme] .dcu-eh-ask-title{color:#4ade80}
body[data-ds-dark-theme] .dcu-eh-prompt{border-color:rgba(255,255,255,.14)}
body[data-ds-dark-theme] .dcu-eh-prompt:hover{background:rgba(22,163,74,.12)}
`
