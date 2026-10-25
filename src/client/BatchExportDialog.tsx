/**
 * 批量导出课表 PDF 的弹窗。
 *
 * 交互（三种课表共用）：
 *   1. 上方按类型给出筛选：教师=学院+老师；班级=学院+班级；场地=校区+楼宇+场地
 *   2. 中间是候选清单，带「全选」总开关和逐项勾选
 *   3. 底部显示已选数量；超过 20 个时先提示预计耗时，确认后才开始
 *   4. 导出过程显示进度，可看到「第 n / N 张」
 *
 * 列表项本身由各视图提供（它们才知道怎么取数据），本组件只负责
 * 筛选、勾选与导出编排，避免三处各写一套。
 */
import { useMemo, useState } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { NS } from './locales.ts'
import type { PrintSheet } from './timetable-print.ts'
import { printFallback, runTimetableExport, type DirectoryPicker } from './timetable-export.ts'

/** 一个可导出的对象（老师 / 班级 / 场地）。 */
export type ExportCandidate = {
  /** 稳定键，用于勾选状态。 */
  id: string
  /** 显示名。 */
  label: string
  /** 次级说明，如学院、楼宇。 */
  scope: string
  /** 一级分组（学院 / 校区），用于筛选。 */
  group: string
  /** 二级分组（楼宇），没有就留空。 */
  subgroup: string
}

/** 超过这个数量就先提示预计耗时。 */
export const BATCH_WARN_THRESHOLD = 20

export type BatchExportDialogProps = {
  t: TranslateNS<typeof NS>
  /** 课表类型名，如「教师课表」。 */
  kind: string
  candidates: readonly ExportCandidate[]
  /** 当前学年学期文字。 */
  term: string
  /** 一级分组标签，如「学院」「校区」。 */
  groupLabel: string
  /** 二级分组标签，如「楼宇」；为空表示该类型没有二级筛选。 */
  subgroupLabel: string
  picker: DirectoryPicker | undefined
  onClose: () => void
  /** 取某对象的课表，由视图提供。 */
  loadSheet: (candidate: ExportCandidate) => Promise<PrintSheet | undefined>
}

type Phase = 'pick' | 'confirm' | 'running' | 'done'

export function BatchExportDialog({
  t, kind, candidates, term, groupLabel, subgroupLabel, picker, onClose, loadSheet,
}: BatchExportDialogProps) {
  const [group, setGroup] = useState('')
  const [subgroup, setSubgroup] = useState('')
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<Set<string>>(() => new Set(candidates.map(item => item.id)))
  const [phase, setPhase] = useState<Phase>('pick')
  const [done, setDone] = useState(0)
  const [message, setMessage] = useState('')
  const [failures, setFailures] = useState<{ name: string; reason: string }[]>([])
  /**
   * 合并模式，默认开启：全部课表合成一个多页 PDF。
   * 关掉则每个老师/班级/场地各生成一个独立 PDF。
   */
  const [merge, setMerge] = useState(true)

  // 分组选项来自候选数据本身，不另取接口
  const groups = useMemo(() => {
    const set = new Set<string>()
    for (const item of candidates) if (item.group !== '') set.add(item.group)
    return [...set].sort()
  }, [candidates])
  const subgroups = useMemo(() => {
    const set = new Set<string>()
    for (const item of candidates) {
      if (item.subgroup === '') continue
      if (group !== '' && item.group !== group) continue
      set.add(item.subgroup)
    }
    return [...set].sort()
  }, [candidates, group])

  const visible = useMemo(() => {
    const keyword = query.trim()
    return candidates.filter(item => {
      if (group !== '' && item.group !== group) return false
      if (subgroup !== '' && item.subgroup !== subgroup) return false
      if (keyword === '') return true
      return `${item.label} ${item.scope}`.includes(keyword)
    })
  }, [candidates, group, subgroup, query])

  const visibleSelected = visible.filter(item => selected.has(item.id))
  const allVisibleSelected = visible.length > 0 && visibleSelected.length === visible.length

  /*
   * 实际要导出的范围 = 「当前筛选可见」∩「已勾选」。
   *
   * 只用 selected 会出错：初始是全选，用户把学院筛成「信息工程学院」后
   * 勾选集合里仍留着其它学院的人，直接按 selected 导出就会把全部人导出去
   * ——筛选看起来完全没生效。所以必须再和 visible 求交。
   */
  const targets = visibleSelected

  const toggleAll = (): void => {
    setSelected(previous => {
      const next = new Set(previous)
      if (allVisibleSelected) for (const item of visible) next.delete(item.id)
      else for (const item of visible) next.add(item.id)
      return next
    })
  }
  const toggleOne = (id: string): void => {
    setSelected(previous => {
      const next = new Set(previous)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const start = async (): Promise<void> => {
    // 以「当前筛选可见且已勾选」为准，而不是整个勾选集合
    if (targets.length === 0) { setMessage(t('timetable.export.noneSelected')); return }
    setPhase('running')
    setDone(0)
    setMessage('')
    setFailures([])
    const sheets: PrintSheet[] = []
    const skipped: string[] = []
    for (let index = 0; index < targets.length; index += 1) {
      const candidate = targets[index]!
      try {
        const sheet = await loadSheet(candidate)
        if (sheet === undefined) skipped.push(candidate.label)
        else sheets.push(sheet)
      } catch {
        skipped.push(candidate.label)
      }
      setDone(index + 1)
    }
    if (sheets.length === 0) {
      setPhase('done')
      setMessage(t('timetable.export.allFailed'))
      return
    }
    /*
     * 合并模式：所有课表进同一个 PDF，每个对象各占一页（多页 PDF）。
     * 分别模式：每个对象一个独立文件。
     *
     * runTimetableExport 的 sheets 参数决定合并与否：传一个元素就是单文件，
     * 传多个元素会按张数生成多个文件。所以这里按模式组装。
     */
    const outcome = merge
      ? await runTimetableExport(sheets, picker, new Date(), { singleFile: true })
      : await runTimetableExport(sheets, picker)
    if (outcome.cancelled) { setPhase('pick'); setMessage(''); return }
    if (outcome.browserMissing) {
      // 没有 Chrome/Edge：降级为浏览器打印，用户仍能存成 PDF
      const printed = printFallback(sheets)
      setPhase('done')
      setMessage(printed ? t('timetable.export.printFallback') : outcome.error)
      return
    }
    setPhase('done')
    setFailures([...outcome.failures, ...skipped.map(name => ({ name, reason: t('timetable.export.noData') }))])
    setMessage(outcome.ok
      ? t('timetable.export.done').replace('{count}', String(outcome.files.length))
      : outcome.error)
  }

  // 计数与按钮也按「当前筛选可见且已勾选」算，与真正导出的范围一致
  const total = targets.length

  return <div className="dcu-exp-mask" role="dialog" aria-modal="true" aria-label={t('timetable.export.batchTitle').replace('{kind}', kind)} data-dcu-export-dialog="">
    <div className="dcu-exp-panel">
      <div className="dcu-exp-head">
        <strong>{t('timetable.export.batchTitle').replace('{kind}', kind)}</strong>
        <button type="button" className="dcu-exp-close" onClick={onClose} aria-label={t('timetable.export.close')}>×</button>
      </div>

      {phase === 'pick' && <>
        <div className="dcu-exp-filters">
          <label>
            <span>{groupLabel}</span>
            <select value={group} data-dcu-export-group="" onChange={event => { setGroup(event.target.value); setSubgroup('') }}>
              <option value="">{t('timetable.export.all')}</option>
              {groups.map(value => <option key={value} value={value}>{value}</option>)}
            </select>
          </label>
          {subgroupLabel !== '' && <label>
            <span>{subgroupLabel}</span>
            <select value={subgroup} data-dcu-export-subgroup="" onChange={event => setSubgroup(event.target.value)}>
              <option value="">{t('timetable.export.all')}</option>
              {subgroups.map(value => <option key={value} value={value}>{value}</option>)}
            </select>
          </label>}
          <label className="dcu-exp-search">
            <span>{t('timetable.export.search')}</span>
            <input value={query} data-dcu-export-search="" onChange={event => setQuery(event.target.value)} placeholder={t('timetable.export.searchHint')} />
          </label>
        </div>

        <label className="dcu-exp-all">
          <input type="checkbox" checked={allVisibleSelected} onChange={toggleAll} data-dcu-export-all="" />
          <span>{t('timetable.export.selectAll')}（{visibleSelected.length} / {visible.length}）</span>
        </label>

        {/* 导出方式：合并成一个 PDF（默认）或每个对象单独一个 PDF */}
        <div className="dcu-exp-mode" data-dcu-export-mode="">
          <span className="dcu-exp-mode-label">{t('timetable.export.mode')}</span>
          <label className="dcu-exp-radio">
            <input
              type="radio"
              name="dcu-export-mode"
              checked={merge}
              onChange={() => setMerge(true)}
              data-dcu-export-merge=""
            />
            <span>{t('timetable.export.modeMerge')}</span>
          </label>
          <label className="dcu-exp-radio">
            <input
              type="radio"
              name="dcu-export-mode"
              checked={!merge}
              onChange={() => setMerge(false)}
              data-dcu-export-separate=""
            />
            <span>{t('timetable.export.modeSeparate')}</span>
          </label>
        </div>

        <div className="dcu-exp-list" data-dcu-export-list="">
          {visible.length === 0 && <p className="dcu-exp-empty">{t('timetable.export.empty')}</p>}
          {visible.map(item => <label key={item.id} className="dcu-exp-item" data-dcu-export-item={item.id}>
            <input type="checkbox" checked={selected.has(item.id)} onChange={() => toggleOne(item.id)} />
            <span className="dcu-exp-name">{item.label}</span>
            {item.scope !== '' && <span className="dcu-exp-scope">{item.scope}</span>}
          </label>)}
        </div>

        <div className="dcu-exp-foot">
          <span className="dcu-exp-count" data-dcu-export-count="">{t('timetable.export.selected').replace('{count}', String(total))}</span>
          {message !== '' && <span className="dcu-exp-msg" role="status">{message}</span>}
          <span className="dcu-exp-gap" />
          <button type="button" className="dcu-exp-cancel" onClick={onClose}>{t('timetable.export.cancel')}</button>
          <button
            type="button"
            className="dcu-exp-go"
            data-dcu-export-go=""
            disabled={total === 0}
            onClick={() => {
              if (total > BATCH_WARN_THRESHOLD) setPhase('confirm')
              else void start()
            }}
          >{t('timetable.export.start')}</button>
        </div>
      </>}

      {phase === 'confirm' && <div className="dcu-exp-confirm" data-dcu-export-confirm="">
        <p>{t('timetable.export.warn').replace('{count}', String(total)).replace('{minutes}', String(Math.max(1, Math.ceil(total * 2 / 60))))}</p>
        <div className="dcu-exp-foot">
          <span className="dcu-exp-gap" />
          <button type="button" className="dcu-exp-cancel" onClick={() => setPhase('pick')}>{t('timetable.export.back')}</button>
          <button type="button" className="dcu-exp-go" onClick={() => void start()} data-dcu-export-confirm-go="">{t('timetable.export.confirm')}</button>
        </div>
      </div>}

      {(phase === 'running' || phase === 'done') && <div className="dcu-exp-progress" data-dcu-export-progress="" data-phase={phase}>
        <p>{phase === 'running'
          ? t('timetable.export.running').replace('{done}', String(done)).replace('{total}', String(total))
          : message}</p>
        <div className="dcu-exp-bar"><span style={{ width: `${total === 0 ? 0 : Math.round(done / total * 100)}%` }} /></div>
        {failures.length > 0 && <ul className="dcu-exp-failures" data-dcu-export-failures="">
          {failures.map((item, index) => <li key={`${item.name}-${index}`}>{item.name}：{item.reason}</li>)}
        </ul>}
        {phase === 'done' && <div className="dcu-exp-foot">
          <span className="dcu-exp-gap" />
          <button type="button" className="dcu-exp-go" onClick={onClose}>{t('timetable.export.close')}</button>
        </div>}
      </div>}
    </div>
  </div>
}

/** 弹窗与按钮的样式，三个视图共用一份。 */
export const EXPORT_STYLE = `
.dcu-exp-btn{display:inline-flex;align-items:center;gap:4px;font:inherit;font-size:12px;padding:4px 9px;border-radius:6px;border:1px solid rgba(21,169,60,.45);background:rgba(21,169,60,.08);color:#127a2e;cursor:pointer;white-space:nowrap}
.dcu-exp-btn:hover{background:rgba(21,169,60,.16)}
.dcu-exp-btn:disabled{opacity:.5;cursor:default}
body[data-ds-dark-theme] .dcu-exp-btn{color:#7fd79a;border-color:rgba(21,169,60,.5);background:rgba(21,169,60,.16)}
.dcu-exp-mask{position:fixed;inset:0;background:rgba(16,24,20,.42);display:flex;align-items:center;justify-content:center;z-index:80;padding:24px}
.dcu-exp-panel{width:min(720px,100%);max-height:min(82vh,720px);display:flex;flex-direction:column;background:var(--dsw-alias-bg-base,#fff);border-radius:12px;box-shadow:0 18px 48px rgba(0,0,0,.28);overflow:hidden}
body[data-ds-dark-theme] .dcu-exp-panel{background:#1e2222}
.dcu-exp-head{display:flex;align-items:center;gap:8px;padding:12px 14px;border-bottom:1px solid rgba(0,0,0,.08);font-size:13px}
body[data-ds-dark-theme] .dcu-exp-head{border-color:rgba(255,255,255,.1)}
.dcu-exp-head strong{flex:1}
.dcu-exp-close{border:0;background:transparent;font-size:18px;line-height:1;cursor:pointer;color:inherit;padding:0 4px}
.dcu-exp-filters{display:flex;flex-wrap:wrap;gap:8px;padding:10px 14px;border-bottom:1px solid rgba(0,0,0,.06)}
body[data-ds-dark-theme] .dcu-exp-filters{border-color:rgba(255,255,255,.08)}
.dcu-exp-filters label{display:inline-flex;align-items:center;gap:5px;font-size:12px;color:var(--dcu-sidebar-tertiary,#5b6961)}
.dcu-exp-filters select,.dcu-exp-filters input{font:inherit;font-size:12px;padding:3px 6px;border-radius:6px;border:1px solid rgba(0,0,0,.16);background:var(--dsw-alias-bg-base,#fff);color:inherit}
body[data-ds-dark-theme] .dcu-exp-filters select,body[data-ds-dark-theme] .dcu-exp-filters input{background:#262b2b;border-color:rgba(255,255,255,.16)}
.dcu-exp-search input{min-width:150px}
.dcu-exp-all{display:flex;align-items:center;gap:6px;padding:8px 14px;font-size:12px;font-weight:600;border-bottom:1px solid rgba(0,0,0,.06)}
body[data-ds-dark-theme] .dcu-exp-all{border-color:rgba(255,255,255,.08)}
/* 导出方式：单选框横排 */
.dcu-exp-mode{display:flex;align-items:center;gap:14px;flex-wrap:wrap;padding:8px 14px;font-size:12px;border-bottom:1px solid rgba(0,0,0,.06)}
body[data-ds-dark-theme] .dcu-exp-mode{border-color:rgba(255,255,255,.08)}
.dcu-exp-mode-label{font-weight:600;color:var(--dcu-sidebar-tertiary,#5b6961)}
.dcu-exp-radio{display:inline-flex;align-items:center;gap:5px;cursor:pointer}
.dcu-exp-list{flex:1;overflow-y:auto;padding:6px 8px;min-height:120px}
.dcu-exp-item{display:flex;align-items:center;gap:7px;padding:5px 6px;border-radius:6px;font-size:12px;cursor:pointer}
.dcu-exp-item:hover{background:rgba(21,169,60,.08)}
.dcu-exp-name{font-weight:600}
.dcu-exp-scope{color:var(--dcu-sidebar-tertiary,#78857e);font-size:11px}
.dcu-exp-empty{margin:16px;font-size:12px;color:#78857e;text-align:center}
.dcu-exp-foot{display:flex;align-items:center;gap:8px;padding:10px 14px;border-top:1px solid rgba(0,0,0,.08);font-size:12px}
body[data-ds-dark-theme] .dcu-exp-foot{border-color:rgba(255,255,255,.1)}
.dcu-exp-gap{flex:1}
.dcu-exp-count{font-weight:600}
.dcu-exp-msg{color:#b0546e}
.dcu-exp-cancel,.dcu-exp-go{font:inherit;font-size:12px;padding:5px 12px;border-radius:6px;cursor:pointer;border:1px solid rgba(0,0,0,.16);background:transparent;color:inherit}
.dcu-exp-go{border-color:#15a93c;background:#15a93c;color:#fff}
.dcu-exp-go:disabled{opacity:.5;cursor:default}
.dcu-exp-confirm{padding:14px;font-size:13px;line-height:1.6}
.dcu-exp-progress{padding:14px;font-size:13px}
.dcu-exp-bar{height:6px;border-radius:3px;background:rgba(0,0,0,.08);overflow:hidden;margin:10px 0}
.dcu-exp-bar span{display:block;height:100%;background:#15a93c;transition:width .2s ease}
.dcu-exp-failures{margin:8px 0 0;padding-left:18px;font-size:11.5px;color:#b0546e;max-height:140px;overflow-y:auto}
/* 导出结果弹窗：明确告知存到哪，并列出失败项 */
.dcu-exp-result{max-height:min(70vh,560px)}
.dcu-exp-result-body{padding:14px;font-size:13px;overflow-y:auto}
.dcu-exp-result-ok{margin:0 0 10px;font-weight:600;color:#127a2e}
body[data-ds-dark-theme] .dcu-exp-result-ok{color:#7fd79a}
.dcu-exp-result-dir{margin:0 0 10px;display:flex;flex-direction:column;gap:3px;font-size:12px;color:var(--dcu-sidebar-tertiary,#5b6961)}
.dcu-exp-result-dir code{font-family:ui-monospace,Consolas,monospace;font-size:11.5px;padding:5px 8px;border-radius:6px;background:rgba(0,0,0,.05);word-break:break-all;color:inherit}
body[data-ds-dark-theme] .dcu-exp-result-dir code{background:rgba(255,255,255,.08)}
.dcu-exp-result-files{margin:0;padding-left:18px;font-size:12px;line-height:1.7;color:#41524a}
body[data-ds-dark-theme] .dcu-exp-result-files{color:#c3cec7}
.dcu-exp-result-more{margin:6px 0 0;font-size:12px;color:var(--dcu-sidebar-tertiary,#78857e)}
.dcu-exp-result-fail{margin-top:12px;padding-top:10px;border-top:1px solid rgba(0,0,0,.08);font-size:12px}
body[data-ds-dark-theme] .dcu-exp-result-fail{border-color:rgba(255,255,255,.1)}
.dcu-exp-result-fail strong{color:#b0546e}
.dcu-exp-result-fail ul{margin:6px 0 0;padding-left:18px;color:#b0546e;max-height:120px;overflow-y:auto}
`
