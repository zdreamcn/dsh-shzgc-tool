/**
 * 请假审批页面：登录态 + 请假列表 + 筛选 + 详情。
 *
 * **全部只读。** 不提供审核通过/退回/教师撤销/批量审核任何入口：
 *   - Host 侧没有对应路由（从代码层面堵死）
 *   - 详情走不带 approveFlag 的只读页，服务端本身就不渲染审核按钮
 *
 * 列表来自易班 `listjsonGxqtQingJia.do`，详情来自 `viewGxqtQingJia.do`。
 * 姓名/学号是精确匹配（学校接口不支持模糊），界面上明确写出来，
 * 免得用户输一个字查不到以为坏了。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { NS } from './locales.ts'
import { fetchYibanStatus, logoutYiban, type YibanLoginStatus } from './YibanLoginDialog.tsx'
import { YibanLoginDialog } from './YibanLoginDialog.tsx'
import { EXPORT_STYLE } from './BatchExportDialog.tsx'
import { TIMETABLE_SHARED_STYLE } from './timetable-shared-style.ts'
import {
  EMPTY_LEAVE_FILTER, fetchLeaveDetail, LeaveSessionExpiredError, useDeptCascade, useLeaveList,
  useStatusDict, type LeaveDetail, type LeaveFilter, type LeaveRow,
} from './yiban-leave-source.ts'

/** 出行类型：学校给的是固定三项（1/2/3），照抄即可。 */
const TRAVEL_OPTIONS: readonly { value: string; label: string }[] = [
  { value: '', label: '全部' },
  { value: '1', label: '市内' },
  { value: '2', label: '省内（出市）' },
  { value: '3', label: '省外（出省）' },
]

const PAGE_SIZE_OPTIONS = [20, 50, 100] as const

/**
 * 状态徽章的色调。
 *
 * 服务端也给了 samplewfstyle（内联颜色），但那是给它的表格用的，
 * 深色主题下会看不清，所以这里按状态 key 自己配一套，
 * 保留服务端文案不变。
 */
function statusTone(key: string): string {
  switch (key) {
    case '0': return 'pending'
    case '1': return 'pending'
    case '2': return 'progress'
    case '3': return 'progress'
    case '4': return 'progress'
    case '5': return 'approved'
    case '6': return 'done'
    case '8': return 'revoked'
    case '9': return 'rejected'
    case '99': return 'revoked'
    default: return 'plain'
  }
}

/** 数字安全取值。 */
function safeNumber(value: unknown, fallback: number): number {
  const parsed = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

export function LeaveApprovalView({ t }: { t: TranslateNS<typeof NS> }) {
  const [status, setStatus] = useState<YibanLoginStatus | undefined>(undefined)
  const [error, setError] = useState('')
  const [dialogOpen, setDialogOpen] = useState(false)
  /**
   * 是否已自动弹过登录框。
   *
   * 用 ref 而不是 state：它只影响「要不要再弹」，不参与渲染。
   * 有了它，用户手动关掉弹窗后能安静看页面说明，不会被立刻再弹一次。
   */
  const autoOpened = useRef(false)
  const alive = useRef(true)

  const list = useLeaveList(status?.loggedIn === true)
  const cascade = useDeptCascade({ college: list.filter.college, major: list.filter.major })
  /*
   * 状态字典来自上游接口，不写死 —— 学校以后加状态，下拉和「全部」自动跟上。
   * 拿不到时 dict.options 为空，Host 侧还有兜底字典保证「全部」不是空串。
   */
  const statusDict = useStatusDict()

  /** 详情弹窗。 */
  const [detailId, setDetailId] = useState('')
  const [detail, setDetail] = useState<LeaveDetail | undefined>(undefined)
  const [detailError, setDetailError] = useState('')
  const [detailLoading, setDetailLoading] = useState(false)

  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  const reload = useCallback(async () => {
    try {
      const next = await fetchYibanStatus()
      if (!alive.current) return
      setStatus(next)
      setError('')
      /*
       * 未登录且还没自动弹过 → 直接弹登录框。
       * 这个页面的全部内容都依赖登录态，先给一个空壳再让用户点一下
       * 只是多一次点击，所以进入即弹。
       */
      if (!next.loggedIn && !autoOpened.current) {
        autoOpened.current = true
        setDialogOpen(true)
      }
    } catch (cause) {
      if (alive.current) setError(cause instanceof Error ? cause.message : t('yiban.statusFailed'))
    }
  }, [t])

  useEffect(() => { void reload() }, [reload])

  /*
   * 会话过期时 Host 会回 session-expired。这里统一处理：
   * 把登录框弹出来，用户重新登录后重新拉列表。
   */
  useEffect(() => {
    if (!list.needsLogin) return
    setDialogOpen(true)
    autoOpened.current = true
  }, [list.needsLogin])

  const logout = async (): Promise<void> => {
    await logoutYiban()
    // 主动退出后允许再次自动弹登录框，符合「退出就要重新登录」的预期
    autoOpened.current = false
    await reload()
  }

  /** 打开详情。 */
  const openDetail = useCallback(async (row: LeaveRow) => {
    setDetailId(row.id)
    setDetail(undefined)
    setDetailError('')
    setDetailLoading(true)
    try {
      const next = await fetchLeaveDetail(row.id)
      if (!alive.current) return
      setDetail(next)
    } catch (cause) {
      if (!alive.current) return
      if (cause instanceof LeaveSessionExpiredError) {
        setDialogOpen(true)
        setDetailError(cause.message)
      } else {
        setDetailError(cause instanceof Error ? cause.message : t('yiban.detailFailed'))
      }
    } finally {
      if (alive.current) setDetailLoading(false)
    }
  }, [t])

  const closeDetail = useCallback(() => {
    setDetailId('')
    setDetail(undefined)
    setDetailError('')
  }, [])

  const loggedIn = status?.loggedIn === true

  const totalPages = Math.max(1, list.totalPage)

  return <div className="dcu-yiban-page" data-dcu-yiban-page="">
    <style>{TIMETABLE_SHARED_STYLE}{EXPORT_STYLE}{YIBAN_STYLE}</style>

    <div className="dcu-yiban-card" data-dcu-yiban-card="">
      <div className="dcu-yiban-card-head">
        <strong>{t('yiban.systemName')}</strong>
        <span className="dcu-yiban-badge" data-dcu-yiban-state={loggedIn ? 'in' : 'out'}>
          {status === undefined
            ? t('yiban.stateUnknown')
            : loggedIn ? t('yiban.stateIn') : t('yiban.stateOut')}
        </span>
        <span className="dcu-yiban-readonly" data-dcu-yiban-readonly="">{t('yiban.readonly')}</span>
      </div>

      {loggedIn && <p className="dcu-yiban-account" data-dcu-yiban-account="">
        {t('yiban.loggedInAs').replace('{name}', status?.username === '' ? '—' : (status?.username ?? '—'))}
      </p>}

      {error !== '' && <p className="dcu-yiban-msg" role="alert" data-dcu-yiban-error="">{error}</p>}

      <div className="dcu-yiban-actions">
        {loggedIn
          ? <button type="button" className="dcu-ttv-reload" data-dcu-yiban-logout="" onClick={() => { void logout() }}>
            {t('yiban.logout')}
          </button>
          : <button type="button" className="dcu-ttv-apply" data-dcu-yiban-open="" onClick={() => setDialogOpen(true)}>
            {t('yiban.openLogin')}
          </button>}
        <button type="button" className="dcu-ttv-reload" onClick={() => { void reload() }}>{t('timetable.reload')}</button>
      </div>

      {/* 登录入口已移到设置里，这里说明一句，避免用户找不到「账号管理」 */}
      <p className="dcu-yiban-pending" data-dcu-yiban-where="">{t('yiban.loginMoved')}</p>
    </div>

    {loggedIn && <div className="dcu-leave" data-dcu-leave="">
      {/* ---- 筛选栏 ---- */}
      <div className="dcu-leave-filters" data-dcu-leave-filters="">
        <label className="dcu-leave-field">
          <span>{t('yiban.filterStudentNo')}</span>
          <input
            type="text"
            value={list.filter.studentNo}
            data-dcu-leave-student-no=""
            placeholder={t('yiban.filterExactHint')}
            onChange={event => list.setFilter({ studentNo: event.target.value })}
            onKeyDown={event => { if (event.key === 'Enter') list.applyFilter() }}
          />
        </label>
        <label className="dcu-leave-field">
          <span>{t('yiban.filterName')}</span>
          <input
            type="text"
            value={list.filter.name}
            data-dcu-leave-name=""
            placeholder={t('yiban.filterExactHint')}
            onChange={event => list.setFilter({ name: event.target.value })}
            onKeyDown={event => { if (event.key === 'Enter') list.applyFilter() }}
          />
        </label>
        <label className="dcu-leave-field">
          <span>{t('yiban.filterCollege')}</span>
          <select
            value={list.filter.college}
            data-dcu-leave-college=""
            onChange={event => list.setFilter({ college: event.target.value })}
          >
            <option value="">{t('yiban.filterAll')}</option>
            {cascade.colleges.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </label>
        <label className="dcu-leave-field">
          <span>{t('yiban.filterMajor')}</span>
          <select
            value={list.filter.major}
            data-dcu-leave-major=""
            onChange={event => list.setFilter({ major: event.target.value })}
          >
            <option value="">{t('yiban.filterAll')}</option>
            {cascade.majors.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </label>
        <label className="dcu-leave-field">
          <span>{t('yiban.filterClass')}</span>
          <select
            value={list.filter.className}
            data-dcu-leave-class=""
            onChange={event => list.setFilter({ className: event.target.value })}
          >
            <option value="">{t('yiban.filterAll')}</option>
            {cascade.classes.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </label>
        <label className="dcu-leave-field">
          <span>{t('yiban.filterType')}</span>
          <select
            value={list.filter.travelType}
            data-dcu-leave-travel=""
            onChange={event => list.setFilter({ travelType: event.target.value })}
          >
            {TRAVEL_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </label>
        <label className="dcu-leave-field">
          <span>{t('yiban.filterStatus')}</span>
          <select
            value={list.filter.status}
            data-dcu-leave-status=""
            onChange={event => list.setFilter({ status: event.target.value })}
          >
            {/* 「全部」= 空串，Host 会补成字典里全部 key（上游不传只给终审通过） */}
            <option value="">{t('yiban.filterAll')}</option>
            {statusDict.options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </label>
        <label className="dcu-leave-field">
          <span>{t('yiban.filterDays')}</span>
          <input
            type="text"
            inputMode="numeric"
            value={list.filter.days}
            data-dcu-leave-days=""
            placeholder={t('yiban.filterExactHint')}
            onChange={event => list.setFilter({ days: event.target.value })}
            onKeyDown={event => { if (event.key === 'Enter') list.applyFilter() }}
          />
        </label>
        <label className="dcu-leave-field">
          <span>{t('yiban.filterFifteenDays')}</span>
          <select
            value={list.filter.fifteenDays}
            data-dcu-leave-fifteen=""
            onChange={event => list.setFilter({ fifteenDays: event.target.value })}
          >
            {/*
              默认 N（不限时间）。上游不传这个参数时默认只给近 15 天，
              所以这里必须始终有明确取值，不能出现「全部」这种空串选项。
            */}
            <option value="N">{t('yiban.fifteenNo')}</option>
            <option value="Y">{t('yiban.fifteenYes')}</option>
          </select>
        </label>

        <div className="dcu-leave-filter-actions">
          <button type="button" className="dcu-ttv-apply" data-dcu-leave-search="" onClick={list.applyFilter}>
            {t('yiban.search')}
          </button>
          <button type="button" className="dcu-ttv-reload" data-dcu-leave-reset="" onClick={list.resetFilter}>
            {t('yiban.reset')}
          </button>
          {list.dirty && <span className="dcu-leave-dirty">{t('yiban.filterDirty')}</span>}
        </div>
      </div>

      {/* ---- 错误 / 空态 / 加载 ---- */}
      {list.status === 'error' && list.error !== undefined && <div className="dcu-ttv-notice" role="alert" data-dcu-leave-error="">
        <strong>{t('yiban.listFailed')}</strong>
        <span>{list.error}</span>
        <button type="button" className="dcu-ttv-reload" onClick={list.reload}>{t('timetable.reload')}</button>
      </div>}

      {list.status === 'loading' && <p className="dcu-ttv-loading" role="status" data-dcu-leave-loading="">
        {t('yiban.listLoading')}
      </p>}

      {list.status === 'ready' && list.rows.length === 0 && <div className="dcu-ttv-notice" data-dcu-leave-empty="">
        <strong>{t('yiban.listEmptyTitle')}</strong>
        <span>{t('yiban.listEmptyHint')}</span>
      </div>}

      {/* ---- 表格 ---- */}
      {list.status === 'ready' && list.rows.length > 0 && <div className="dcu-leave-table-wrap" data-dcu-leave-table="">
        <table className="dcu-leave-table">
          <thead>
            <tr>
              <th>{t('yiban.colStudentNo')}</th>
              <th>{t('yiban.colName')}</th>
              <th>{t('yiban.colClass')}</th>
              <th>{t('yiban.colLeaveType')}</th>
              <th>{t('yiban.colDays')}</th>
              <th>{t('yiban.colStatus')}</th>
              <th>{t('yiban.colStart')}</th>
              <th>{t('yiban.colEnd')}</th>
              <th>{t('yiban.colTravel')}</th>
              <th>{t('yiban.colCreated')}</th>
              <th>{t('yiban.colAction')}</th>
            </tr>
          </thead>
          <tbody>
            {list.rows.map(row => <tr key={row.id} data-dcu-leave-row={row.id}>
              <td>{row.studentNo}</td>
              <td>{row.name}</td>
              <td title={[row.college, row.major, row.className].filter(text => text !== '').join(' / ')}>
                {row.className}
              </td>
              <td>{row.type}</td>
              <td>{row.days}</td>
              <td>
                <span className="dcu-leave-badge" data-tone={statusTone(row.statusKey)}>{row.status}</span>
              </td>
              <td>{row.startTime}</td>
              <td>{row.endTime}</td>
              <td>{row.travelType}</td>
              <td>{row.createdAt}</td>
              <td>
                <button
                  type="button"
                  className="dcu-leave-view"
                  data-dcu-leave-view={row.id}
                  onClick={() => { void openDetail(row) }}
                >{t('yiban.viewDetail')}</button>
              </td>
            </tr>)}
          </tbody>
        </table>
      </div>}

      {/* ---- 分页 ---- */}
      {list.status === 'ready' && list.total > 0 && <div className="dcu-leave-pager" data-dcu-leave-pager="">
        <span className="dcu-leave-total">{t('yiban.totalRows').replace('{count}', String(list.total))}</span>
        <button
          type="button"
          className="dcu-ttv-reload"
          data-dcu-leave-prev=""
          disabled={list.pageNum <= 1}
          onClick={() => list.goPage(list.pageNum - 1)}
        >{t('yiban.prevPage')}</button>
        <span className="dcu-leave-pageinfo">
          {t('yiban.pageInfo')
            .replace('{page}', String(safeNumber(list.pageNum, 1)))
            .replace('{pages}', String(totalPages))}
        </span>
        <button
          type="button"
          className="dcu-ttv-reload"
          data-dcu-leave-next=""
          disabled={list.pageNum >= totalPages}
          onClick={() => list.goPage(list.pageNum + 1)}
        >{t('yiban.nextPage')}</button>
        <label className="dcu-leave-pagesize">
          <span>{t('yiban.pageSize')}</span>
          <select
            value={String(list.pageSize)}
            data-dcu-leave-pagesize=""
            onChange={event => list.setPageSize(safeNumber(event.target.value, 20))}
          >
            {PAGE_SIZE_OPTIONS.map(size => <option key={size} value={String(size)}>{size}</option>)}
          </select>
        </label>
      </div>}
    </div>}

    {/* ---- 详情弹窗 ---- */}
    {detailId !== '' && <div
      className="dcu-exp-mask"
      role="dialog"
      aria-modal="true"
      aria-label={t('yiban.detailTitle')}
      data-dcu-leave-detail=""
      onClick={event => { if (event.target === event.currentTarget) closeDetail() }}
    >
      <div className="dcu-exp-panel dcu-leave-detail-panel">
        <div className="dcu-exp-head">
          <strong>{t('yiban.detailTitle')}</strong>
          <button type="button" className="dcu-exp-close" onClick={closeDetail} aria-label={t('timetable.export.close')}>×</button>
        </div>

        <div className="dcu-leave-detail-body">
          {detailLoading && <p className="dcu-ttv-loading" data-dcu-leave-detail-loading="">{t('yiban.detailLoading')}</p>}
          {detailError !== '' && <p className="dcu-yiban-msg" role="alert" data-dcu-leave-detail-error="">{detailError}</p>}

          {detail !== undefined && <>
            <dl className="dcu-leave-fields">
              {detail.fields.map(field => <div className="dcu-leave-field-row" key={field.label}>
                <dt>{field.label}</dt>
                <dd>{field.value === '' ? '—' : field.value}</dd>
              </div>)}
            </dl>

            <h4 className="dcu-leave-history-title">{t('yiban.historyTitle')}</h4>
            {detail.history.length === 0
              ? <p className="dcu-yiban-pending">{t('yiban.historyEmpty')}</p>
              : <table className="dcu-leave-history">
                <thead>
                  <tr>
                    <th>{t('yiban.historyStep')}</th>
                    <th>{t('yiban.historyHandler')}</th>
                    <th>{t('yiban.historyMemo')}</th>
                    <th>{t('yiban.historyStatus')}</th>
                    <th>{t('yiban.historyTime')}</th>
                  </tr>
                </thead>
                <tbody>
                  {detail.history.map((entry, index) => <tr key={`${entry.time}-${index}`}>
                    <td>{entry.step}</td>
                    <td>{entry.handler}</td>
                    <td>{entry.memo === '' ? '—' : entry.memo}</td>
                    <td>{entry.status}</td>
                    <td>{entry.time}</td>
                  </tr>)}
                </tbody>
              </table>}
          </>}
        </div>

        <div className="dcu-exp-foot">
          <span className="dcu-exp-gap" />
          <button type="button" className="dcu-exp-cancel" onClick={closeDetail}>{t('timetable.export.close')}</button>
        </div>
      </div>
    </div>}

    {dialogOpen && <YibanLoginDialog
      t={t}
      initialUsername={status?.username ?? ''}
      hasSavedPassword={status?.hasSavedPassword === true}
      onClose={() => setDialogOpen(false)}
      onSuccess={() => { setDialogOpen(false); void reload(); list.reload() }}
    />}
  </div>
}

/** 登录卡片与弹窗的样式。 */
export const YIBAN_STYLE = `
.dcu-yiban-page{display:flex;flex-direction:column;gap:12px;padding:4px 0;height:100%;min-height:0}
.dcu-yiban-card{display:flex;flex-direction:column;gap:10px;padding:16px 18px;border-radius:10px;border:1px solid rgba(0,0,0,.08);background:var(--dsw-alias-bg-base,#fff);max-width:640px}
body[data-ds-dark-theme] .dcu-yiban-card{background:#1e2222;border-color:rgba(255,255,255,.1)}
.dcu-yiban-card-head{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.dcu-yiban-card-head strong{font-size:14px;font-weight:600}
.dcu-yiban-badge{font-size:11.5px;padding:2px 8px;border-radius:999px;border:1px solid rgba(0,0,0,.12);color:var(--dcu-ttw-slot,#5b6961)}
.dcu-yiban-badge[data-dcu-yiban-state=in]{color:#127a2e;border-color:rgba(21,169,60,.45);background:rgba(21,169,60,.1)}
.dcu-yiban-badge[data-dcu-yiban-state=out]{color:#b0546e;border-color:rgba(176,84,110,.4);background:rgba(176,84,110,.08)}
body[data-ds-dark-theme] .dcu-yiban-badge[data-dcu-yiban-state=in]{color:#7fd79a}
/* 「只读」标记：提醒用户这里不会改动任何数据 */
.dcu-yiban-readonly{font-size:11px;padding:2px 8px;border-radius:999px;border:1px solid rgba(0,0,0,.12);color:var(--dcu-ttw-slot,#78857e)}
body[data-ds-dark-theme] .dcu-yiban-readonly{color:#94a29a;border-color:rgba(255,255,255,.16)}
.dcu-yiban-account{margin:0;font-size:12.5px;color:var(--dcu-ttw-head,#41524a)}
body[data-ds-dark-theme] .dcu-yiban-account{color:#c3cec7}
.dcu-yiban-actions{display:flex;gap:8px;flex-wrap:wrap}
.dcu-yiban-pending{margin:2px 0 0;font-size:12px;line-height:1.7;color:var(--dcu-ttw-slot,#5b6961);padding-top:8px;border-top:1px dashed rgba(0,0,0,.08)}
body[data-ds-dark-theme] .dcu-yiban-pending{border-color:rgba(255,255,255,.1);color:#94a29a}

/* ---- 请假列表 ---- */
.dcu-leave{display:flex;flex-direction:column;gap:10px;flex:1;min-height:0}
.dcu-leave-filters{display:flex;flex-wrap:wrap;gap:8px 10px;align-items:flex-end;padding:10px 12px;border-radius:10px;border:1px solid rgba(0,0,0,.08);background:var(--dsw-alias-bg-base,#fff)}
body[data-ds-dark-theme] .dcu-leave-filters{background:#1e2222;border-color:rgba(255,255,255,.1)}
.dcu-leave-field{display:flex;flex-direction:column;gap:4px;font-size:11.5px;color:var(--dcu-ttw-slot,#5b6961)}
.dcu-leave-field input[type=text],.dcu-leave-field select{font:inherit;font-size:12px;padding:4px 7px;border-radius:6px;border:1px solid rgba(0,0,0,.14);background:var(--dsw-alias-bg-base,#fff);color:inherit;outline:none;min-width:104px;max-width:190px}
.dcu-leave-field input[type=text]:focus,.dcu-leave-field select:focus{border-color:#15a93c;box-shadow:0 0 0 3px rgba(21,169,60,.16)}
body[data-ds-dark-theme] .dcu-leave-field input[type=text],body[data-ds-dark-theme] .dcu-leave-field select{background:#242827;border-color:rgba(255,255,255,.18);color:#e6ebe8}
.dcu-leave-filter-actions{display:flex;align-items:center;gap:8px;margin-left:auto}
.dcu-leave-dirty{font-size:11px;color:#b0546e}
body[data-ds-dark-theme] .dcu-leave-dirty{color:#e08aa0}

/* 表格：外层滚动，表头冻结 */
.dcu-leave-table-wrap{flex:1;min-height:0;overflow:auto;border-radius:10px;border:1px solid rgba(0,0,0,.08)}
body[data-ds-dark-theme] .dcu-leave-table-wrap{border-color:rgba(255,255,255,.1)}
.dcu-leave-table{width:100%;border-collapse:separate;border-spacing:0;font-size:12px}
.dcu-leave-table th,.dcu-leave-table td{padding:7px 10px;text-align:left;white-space:nowrap;border-bottom:1px solid rgba(0,0,0,.06)}
body[data-ds-dark-theme] .dcu-leave-table th,body[data-ds-dark-theme] .dcu-leave-table td{border-color:rgba(255,255,255,.08)}
.dcu-leave-table th{position:sticky;top:0;z-index:2;font-weight:600;font-size:11.5px;color:var(--dcu-ttw-head,#41524a);background:var(--dcu-ttw-empty,#fbfdfb)}
body[data-ds-dark-theme] .dcu-leave-table th{background:#1b211d;color:#c3cec7}
.dcu-leave-table tbody tr:hover{background:rgba(21,169,60,.05)}
body[data-ds-dark-theme] .dcu-leave-table tbody tr:hover{background:rgba(21,169,60,.1)}

/* 状态徽章 */
.dcu-leave-badge{display:inline-block;font-size:11px;line-height:15px;padding:0 7px;border-radius:999px;white-space:nowrap;border:1px solid transparent}
.dcu-leave-badge[data-tone=pending]{color:#a56a00;background:rgba(253,128,8,.12);border-color:rgba(253,128,8,.4)}
.dcu-leave-badge[data-tone=progress]{color:#1f6fb2;background:rgba(31,111,178,.1);border-color:rgba(31,111,178,.35)}
.dcu-leave-badge[data-tone=approved]{color:#127a2e;background:rgba(21,169,60,.1);border-color:rgba(21,169,60,.4)}
.dcu-leave-badge[data-tone=done]{color:#127a2e;background:rgba(21,169,60,.16);border-color:rgba(21,169,60,.5)}
.dcu-leave-badge[data-tone=rejected]{color:#b0322e;background:rgba(217,83,79,.12);border-color:rgba(217,83,79,.4)}
.dcu-leave-badge[data-tone=revoked]{color:#6b6b6b;background:rgba(0,0,0,.06);border-color:rgba(0,0,0,.14)}
.dcu-leave-badge[data-tone=plain]{color:var(--dcu-ttw-slot,#5b6961);background:rgba(0,0,0,.04)}
body[data-ds-dark-theme] .dcu-leave-badge[data-tone=revoked]{color:#b8c0bb;background:rgba(255,255,255,.08);border-color:rgba(255,255,255,.16)}

.dcu-leave-view{font:inherit;font-size:11.5px;padding:2px 9px;border-radius:999px;border:1px solid rgba(21,169,60,.4);background:transparent;color:#127a2e;cursor:pointer}
.dcu-leave-view:hover{background:rgba(21,169,60,.1)}
body[data-ds-dark-theme] .dcu-leave-view{color:#7fd79a;border-color:rgba(21,169,60,.5)}

/* 分页 */
.dcu-leave-pager{display:flex;align-items:center;gap:10px;flex-wrap:wrap;font-size:12px;color:var(--dcu-ttw-slot,#5b6961)}
.dcu-leave-total{margin-right:auto}
.dcu-leave-pager button[disabled]{opacity:.45;cursor:not-allowed}
.dcu-leave-pagesize{display:flex;align-items:center;gap:5px}
.dcu-leave-pagesize select{font:inherit;font-size:12px;padding:3px 6px;border-radius:6px;border:1px solid rgba(0,0,0,.14);background:var(--dsw-alias-bg-base,#fff);color:inherit}
body[data-ds-dark-theme] .dcu-leave-pagesize select{background:#242827;border-color:rgba(255,255,255,.18);color:#e6ebe8}

/* ---- 详情弹窗 ---- */
.dcu-leave-detail-panel{width:min(760px,100%);max-height:86vh;display:flex;flex-direction:column}
.dcu-leave-detail-body{overflow:auto;padding:4px 16px 12px}
.dcu-leave-fields{display:grid;grid-template-columns:120px 1fr;gap:1px 10px;margin:0 0 12px}
.dcu-leave-field-row{display:contents}
.dcu-leave-fields dt{margin:0;padding:6px 0;font-size:12px;font-weight:600;color:var(--dcu-ttw-slot,#5b6961)}
.dcu-leave-fields dd{margin:0;padding:6px 0;font-size:12.5px;line-height:1.6;color:var(--dsw-alias-label-primary,#23292b);overflow-wrap:anywhere}
body[data-ds-dark-theme] .dcu-leave-fields dd{color:#e6ebe8}
body[data-ds-dark-theme] .dcu-leave-fields dt{color:#94a29a}
.dcu-leave-history-title{margin:6px 0 8px;font-size:13px;font-weight:600;padding-top:10px;border-top:1px dashed rgba(0,0,0,.08)}
body[data-ds-dark-theme] .dcu-leave-history-title{border-color:rgba(255,255,255,.1)}
.dcu-leave-history{width:100%;border-collapse:collapse;font-size:12px}
.dcu-leave-history th,.dcu-leave-history td{padding:6px 8px;text-align:left;border-bottom:1px solid rgba(0,0,0,.06)}
body[data-ds-dark-theme] .dcu-leave-history th,body[data-ds-dark-theme] .dcu-leave-history td{border-color:rgba(255,255,255,.08)}
.dcu-leave-history th{font-weight:600;font-size:11.5px;color:var(--dcu-ttw-slot,#5b6961)}

/* ---- 登录弹窗 ---- */
.dcu-yiban-panel{width:min(460px,100%)}
.dcu-yiban-body{display:flex;flex-direction:column;gap:12px;padding:14px}
.dcu-yiban-field{display:flex;flex-direction:column;gap:5px;font-size:12px;color:var(--dcu-ttw-slot,#5b6961)}
.dcu-yiban-field input[type=text],.dcu-yiban-field input[type=password]{font:inherit;font-size:13px;padding:6px 9px;border-radius:6px;border:1px solid rgba(0,0,0,.14);background:var(--dsw-alias-bg-base,#fff);color:inherit;outline:none}
.dcu-yiban-field input:focus{border-color:#15a93c;box-shadow:0 0 0 3px rgba(21,169,60,.16)}
body[data-ds-dark-theme] .dcu-yiban-field input[type=text],body[data-ds-dark-theme] .dcu-yiban-field input[type=password]{background:#242827;border-color:rgba(255,255,255,.18);color:#e6ebe8}
.dcu-yiban-captcha-row{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
/*
 * 验证码放大显示：原图 75×30 直接看几乎认不出。
 * pixelated 让放大后边缘保持硬朗，而不是插值糊成一团。
 */
.dcu-yiban-captcha{width:260px;height:104px;object-fit:fill;image-rendering:pixelated;border-radius:6px;border:1px solid rgba(0,0,0,.12);background:#fff;cursor:pointer}
body[data-ds-dark-theme] .dcu-yiban-captcha{border-color:rgba(255,255,255,.18)}
.dcu-yiban-captcha-empty{display:inline-flex;align-items:center;justify-content:center;width:260px;height:104px;border-radius:6px;border:1px dashed rgba(0,0,0,.14);font-size:12px;color:var(--dcu-ttw-slot,#5b6961)}
.dcu-yiban-remember{display:flex;align-items:center;gap:6px;font-size:12px;color:var(--dcu-ttw-head,#41524a)}
body[data-ds-dark-theme] .dcu-yiban-remember{color:#c3cec7}
.dcu-yiban-hint{margin:0;font-size:11px;line-height:1.6;color:var(--dcu-ttw-slot,#78857e)}
.dcu-yiban-msg{margin:0;padding:0 14px 10px;font-size:12px;color:#b0546e}
.dcu-yiban-msg[data-ok=true]{color:#127a2e}
body[data-ds-dark-theme] .dcu-yiban-msg[data-ok=true]{color:#7fd79a}
`
