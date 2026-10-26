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
  useStatusDict, type LeaveAttachment, type LeaveDetail, type LeaveFilter, type LeaveRow,
} from './yiban-leave-source.ts'
import { buildPageList, clampPageInput } from './leave-pager.ts'
import { shouldLoadThumbnail } from './leave-attachment-policy.ts'
import {
  daysLevel, formatDays, leaveTypeIcon, leaveTypeTone, travelIcon, travelTone,
} from './leave-list-style.ts'

/** 出行类型：学校给的是固定三项（1/2/3），照抄即可。 */
const TRAVEL_OPTIONS: readonly { value: string; label: string }[] = [
  { value: '', label: '全部' },
  { value: '1', label: '市内' },
  { value: '2', label: '省内（出市）' },
  { value: '3', label: '省外（出省）' },
]

const PAGE_SIZE_OPTIONS = [20, 50, 100] as const

/**
 * 请假类型徽章。
 *
 * 事假/病假/考试面试/其他 → 白字 + 彩底 + 图标。
 * 不在清单里的取值（实测有「课程冲突」）→ 不加背景、不加图标，
 * 直接用正文色输出，避免给未知类型套一个误导性的颜色。
 */
function TypeBadge({ type }: { type: string }) {
  const tone = leaveTypeTone(type)
  if (tone === 'plain') {
    // 未知类型：纯文字，无背景无图标
    return <span className="dcu-leave-type-plain" data-dcu-leave-type-plain="">{type}</span>
  }
  return <span className="dcu-leave-chip" data-chip="type" data-tone={tone} data-dcu-leave-type={tone}>
    <span className="dcu-leave-chip-icon" aria-hidden="true">{leaveTypeIcon(type)}</span>
    <span>{type}</span>
  </span>
}

/**
 * 出行类型徽章。
 *
 * 市内/省内/省外 → 白字 + 彩底 + 图标；其它取值 → 纯文字。
 */
function TravelBadge({ travel }: { travel: string }) {
  const tone = travelTone(travel)
  if (tone === 'plain') {
    return <span className="dcu-leave-type-plain" data-dcu-leave-travel-plain="">{travel}</span>
  }
  return <span className="dcu-leave-chip" data-chip="travel" data-tone={tone} data-dcu-leave-travel={tone}>
    <span className="dcu-leave-chip-icon" aria-hidden="true">{travelIcon(travel)}</span>
    <span>{travel}</span>
  </span>
}

/**
 * 列表里「附件内容」列的渲染。
 *
 * 与详情里同一套策略：
 *   - 已办结状态（已拒绝/终审通过/已销假/学生撤销/老师通过后撤销）→ 只给
 *     「📷 图片 ×N」标记，不加载任何图；点标记在灯箱里看。
 *   - 流转中的状态 → 直接出缩略图（lazy），这些是要处理的事。
 *   - 完全没有附件 → 给一个淡淡的「无」，不留空白。
 *
 * 图片点击走应用内灯箱，不跳浏览器。
 */
function RowAttachments({
  row, onPreview,
}: {
  row: LeaveRow
  onPreview: (item: LeaveAttachment) => void
}) {
  // 防御：旧数据或异常响应可能没有 attachments 字段，当成没有附件处理
  const all = row.attachments ?? []
  const images = all.filter(item => item.isImage)
  const files = all.filter(item => !item.isImage)
  if (all.length === 0) {
    return <span className="dcu-leave-attach-none" data-dcu-leave-attach-none="">—</span>
  }

  const showThumbs = shouldLoadThumbnail(row.statusKey)

  return <div className="dcu-leave-row-attach" data-dcu-leave-row-attach={row.id}>
    {showThumbs && images.length > 0 && <div className="dcu-leave-row-thumbs">
      {/* 列表里只出前两张缩略图，多的用 +N 收起来，避免行高被撑爆 */}
      {images.slice(0, 2).map(item => <button
        key={item.id}
        type="button"
        className="dcu-leave-row-thumb"
        data-dcu-leave-row-thumb={item.id}
        title={`${item.name}（点击放大）`}
        onClick={() => onPreview(item)}
      >
        <img src={item.url} alt={item.name} loading="lazy" />
      </button>)}
      {images.length > 2 && <span className="dcu-leave-row-more">+{images.length - 2}</span>}
    </div>}

    {/* 已办结、或图片被收起时，用标记说明数量 */}
    {(!showThumbs || images.length === 0) && images.length > 0 && <span
      className="dcu-leave-row-badge"
      data-dcu-leave-row-badge=""
    >{`📷 ×${images.length}`}</span>}

    {files.length > 0 && <span
      className="dcu-leave-row-badge"
      data-dcu-leave-row-file-badge=""
      title={files.map(item => item.name).join('\n')}
    >{`📎 ×${files.length}`}</span>}
  </div>
}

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
  /**
   * 当前详情对应记录的状态 key。
   *
   * 用来决定附件要不要真的加载缩略图：已办结的记录只看标记，
   * 流转中的才加载图（见 shouldLoadThumbnail）。
   */
  const [detailStatusKey, setDetailStatusKey] = useState('')

  /**
   * 已办结记录的附件是否被用户手动展开。
   *
   * 默认不展开 = 不加载任何图；点「📷 图片 ×N」标记才展开。
   * 每次打开新详情都重置。
   */
  const [expandSettled, setExpandSettled] = useState(false)

  /** 已办结状态只显示标记、不加载缩略图。 */
  const loadThumbs = shouldLoadThumbnail(detailStatusKey)
  /** 已办结记录的展开态（只有手动点开才为 true）。 */
  const expanded = expandSettled

  /** 附件里图片与其它文件各几个，用于「📷 图片 ×2」标记。 */
  const attachments = detail?.attachments ?? []
  const imageCount = attachments.filter(item => item.isImage).length
  const fileCount = attachments.length

  /**
   * 正在应用内预览的图片附件。
   *
   * 用灯箱在页面内放大看，不跳浏览器 —— 附件是公开静态地址，
   * 直接 `<img src>` 就能显示，没必要把用户踢出应用。
   */
  const [preview, setPreview] = useState<LeaveAttachment | undefined>(undefined)

  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  /*
   * 灯箱打开时按 Esc 关闭。
   * 只挂一个 window 监听、且在 preview 有值时才处理，
   * 避免常驻监听影响其它页面。
   */
  useEffect(() => {
    if (preview === undefined) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setPreview(undefined)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => { window.removeEventListener('keydown', onKeyDown) }
  }, [preview])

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
    setDetailStatusKey(row.statusKey)
    // 换记录时收起上一份的展开态，避免串到新记录上
    setExpandSettled(false)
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
    setDetailStatusKey('')
    setExpandSettled(false)
    // 关详情时一并收掉图片预览，避免留下一个孤立的灯箱
    setPreview(undefined)
  }, [])

  const loggedIn = status?.loggedIn === true

  const totalPages = Math.max(1, list.totalPage)

  /**
   * 跳转输入框的草稿值。
   *
   * 不直接绑到 pageNum：用户输「12」的过程中会经过「1」，若边输边跳，
   * 每敲一个数字就发一次请求，还会把输入框重置。所以先存草稿，
   * 按回车或点「跳转」才真正生效。
   */
  const [jumpText, setJumpText] = useState('')

  const submitJump = useCallback(() => {
    const target = clampPageInput(jumpText, totalPages)
    if (target === undefined) {
      // 输入无效就还原成当前页，不跳也不报错
      setJumpText('')
      return
    }
    list.goPage(target)
    setJumpText('')
  }, [jumpText, totalPages, list])

  /*
   * 翻页成功后清掉草稿，避免输入框里留着上一次的页码
   * 让人误以为还要再跳一次。
   */
  useEffect(() => { setJumpText('') }, [list.pageNum])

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
              默认 Y（只看 15 天内）。上游不传这个参数时虽然也按近 15 天过滤，
              但那是隐式行为，必须显式传值；所以这里不设空串选项，
              两个取值都写清楚。
            */}
            <option value="Y">{t('yiban.fifteenYes')}</option>
            <option value="N">{t('yiban.fifteenNo')}</option>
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
      {/*
        列顺序按需求对齐学校表格：
        姓名 | 班级 | 请假类型 | 出行类型 | 请假原因 | 请假去向 |
        请假时间范围 | 附件内容 | 审核状态 | 提交时间 | 操作
        共 11 列，表头与数据行严格一一对应（单行表头）。
      */}
      {list.status === 'ready' && list.rows.length > 0 && <div className="dcu-leave-table-wrap" data-dcu-leave-table="">
        <table className="dcu-leave-table">
          <thead>
            <tr>
              <th>{t('yiban.colName')}</th>
              <th>{t('yiban.colClass')}</th>
              <th>{t('yiban.colLeaveType')}</th>
              <th>{t('yiban.colTravel')}</th>
              <th>{t('yiban.colReason')}</th>
              <th>{t('yiban.colDestination')}</th>
              {/*
                「请假时间范围」是**单列单行**表头。
                「开始时间-结束时间（xx天）」是单元格的数据格式样例，不是表头，
                所以不做第二行 —— 之前误做成两行表头，导致表头 12 列、
                数据 11 列，列对不上而错位。
              */}
              <th>{t('yiban.colTimeRange')}</th>
              <th>{t('yiban.colAttachment')}</th>
              <th>{t('yiban.colStatus')}</th>
              <th>{t('yiban.colCreated')}</th>
              <th>{t('yiban.colAction')}</th>
            </tr>
          </thead>
          <tbody>
            {list.rows.map(row => <tr key={row.id} data-dcu-leave-row={row.id}>
              <td>{row.name}</td>
              <td title={[row.college, row.major, row.className].filter(text => text !== '').join(' / ')}>
                {row.className}
              </td>
              <td>
                {/* 事假/病假/考试面试/其他 → 白字彩底；其它取值（如「课程冲突」）→ 纯文字 */}
                <TypeBadge type={row.type} />
              </td>
              <td>
                {/* 市内/省内/省外 → 白字彩底；其它取值 → 纯文字 */}
                <TravelBadge travel={row.travelType} />
              </td>
              <td className="dcu-leave-reason" title={row.reason}>{row.reason}</td>
              <td className="dcu-leave-dest" title={row.destination}>{row.destination}</td>
              <td className="dcu-leave-time" data-days-level={daysLevel(row.days)}>
                <span className="dcu-leave-time-range">{row.startTime} - {row.endTime}</span>
                <span className="dcu-leave-days">（{formatDays(row.days)}）</span>
              </td>
              <td>
                {/*
                  「附件内容」直接展示附件本身，不是跳转入口。
                  已办结记录只给「📷 图片 ×N」标记（不加载图），
                  流转中的才出缩略图 —— 与详情里的策略保持一致，
                  否则翻一页就要拉几十张图。
                */}
                <RowAttachments row={row} onPreview={setPreview} />
              </td>
              <td>
                <span className="dcu-leave-badge" data-tone={statusTone(row.statusKey)}>{row.status}</span>
              </td>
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
          className="dcu-leave-pagebtn"
          data-dcu-leave-first=""
          disabled={list.pageNum <= 1}
          onClick={() => list.goPage(1)}
          title={t('yiban.firstPage')}
        >«</button>
        <button
          type="button"
          className="dcu-leave-pagebtn"
          data-dcu-leave-prev=""
          disabled={list.pageNum <= 1}
          onClick={() => list.goPage(list.pageNum - 1)}
        >{t('yiban.prevPage')}</button>

        {/* 页码按钮：当前页高亮，被省略的区间显示「…」 */}
        {buildPageList({ pageNum: list.pageNum, totalPages }).map((page, index) => page === null
          ? <span key={`gap-${index}`} className="dcu-leave-pagegap" aria-hidden="true">…</span>
          : <button
            key={page}
            type="button"
            className="dcu-leave-pagebtn"
            data-dcu-leave-page={page}
            data-current={page === list.pageNum ? 'true' : 'false'}
            aria-current={page === list.pageNum ? 'page' : undefined}
            onClick={() => list.goPage(page)}
          >{page}</button>)}

        <button
          type="button"
          className="dcu-leave-pagebtn"
          data-dcu-leave-next=""
          disabled={list.pageNum >= totalPages}
          onClick={() => list.goPage(list.pageNum + 1)}
        >{t('yiban.nextPage')}</button>
        <button
          type="button"
          className="dcu-leave-pagebtn"
          data-dcu-leave-last=""
          disabled={list.pageNum >= totalPages}
          onClick={() => list.goPage(totalPages)}
          title={t('yiban.lastPage')}
        >»</button>

        {/* 跳转到指定页：输入框 + 按钮，回车也可 */}
        <label className="dcu-leave-jump">
          <span>{t('yiban.jumpTo')}</span>
          <input
            type="text"
            inputMode="numeric"
            value={jumpText}
            data-dcu-leave-jump=""
            placeholder={String(list.pageNum)}
            onChange={event => setJumpText(event.target.value)}
            onKeyDown={event => { if (event.key === 'Enter') submitJump() }}
          />
          <span>{t('yiban.pageUnit')}</span>
        </label>
        <button
          type="button"
          className="dcu-ttv-reload"
          data-dcu-leave-jump-go=""
          onClick={submitJump}
        >{t('yiban.jumpGo')}</button>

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

            {/* ---- 附件：学生上传的图片截图 / PDF ---- */}
            <h4 className="dcu-leave-history-title">{t('yiban.attachmentsTitle')}</h4>
            {detail.attachments.length === 0
              ? <p className="dcu-yiban-pending" data-dcu-leave-no-attachment="">{t('yiban.attachmentsEmpty')}</p>
              : loadThumbs
                /*
                 * 流转中的记录：加载缩略图（lazy，滚到可见才下载）。
                 * 这些是待处理的事，看一眼截图有助于判断。
                 */
                ? <div className="dcu-leave-attachments" data-dcu-leave-attachments="">
                  {detail.attachments.map(item => <div className="dcu-leave-attachment" key={item.id} data-dcu-leave-attachment={item.id}>
                    {item.isImage
                      ? <button
                        type="button"
                        className="dcu-leave-attachment-thumb"
                        data-dcu-leave-preview={item.id}
                        title={`${item.name}（点击放大）`}
                        onClick={() => setPreview(item)}
                      >
                        {/* 实测附件是公开静态路径，不需要 Cookie，可以直接当图片引用 */}
                        <img src={item.url} alt={item.name} loading="lazy" />
                      </button>
                      : <span className="dcu-leave-attachment-icon" aria-hidden="true">📄</span>}
                    <div className="dcu-leave-attachment-meta">
                      {item.isImage
                        ? <button
                          type="button"
                          className="dcu-leave-attachment-name dcu-leave-attachment-name-btn"
                          onClick={() => setPreview(item)}
                        >{item.name}</button>
                        /* 非图片（PDF 等）浏览器里没法预览，保留外链打开 */
                        : <a className="dcu-leave-attachment-name" href={item.url} target="_blank" rel="noreferrer">
                          {item.name}
                        </a>}
                      <span className="dcu-leave-attachment-sub">
                        {item.mime === '' ? item.ext : item.mime}
                        {item.uploadedAt === '' ? '' : ` · ${item.uploadedAt}`}
                      </span>
                    </div>
                  </div>)}
                </div>
                /*
                 * 已办结的记录（已拒绝/终审通过/已销假/学生撤销/老师通过后撤销）：
                 * 只给一个「📷 图片 ×2」标记，**不加载任何图**。
                 * 一张图平均 168KB，翻页时这部分流量直接省掉；
                 * 想看再点标记，才逐张拉取。
                 *
                 * 注意 imageCount 可能是 0（只有 PDF 之类），
                 * 那种情况不能显示「图片 ×0」，要换成按文件数描述。
                 */
                : <div className="dcu-leave-attachments-collapsed" data-dcu-leave-attachments-collapsed="">
                  <button
                    type="button"
                    className="dcu-leave-attach-badge"
                    data-dcu-leave-attach-badge=""
                    title={t('yiban.attachmentBadgeHint')}
                    onClick={() => setExpandSettled(true)}
                  >
                    {imageCount > 0
                      ? t('yiban.attachmentBadge').replace('{count}', String(imageCount))
                      : t('yiban.attachmentFilesBadge').replace('{count}', String(fileCount))}
                  </button>
                  {imageCount > 0 && fileCount > imageCount && <span className="dcu-leave-attachment-sub">
                    {t('yiban.attachmentOtherFiles').replace('{count}', String(fileCount - imageCount))}
                  </span>}
                </div>}

            {/*
              已办结记录点开标记后的展开态：这时才逐张加载，
              并且仍是 lazy —— 用户明确要看，才付这份流量。
            */}
            {!loadThumbs && expanded && detail.attachments.length > 0 && <div className="dcu-leave-attachments" data-dcu-leave-attachments="">
              {detail.attachments.map(item => <div className="dcu-leave-attachment" key={item.id} data-dcu-leave-attachment={item.id}>
                {item.isImage
                  ? <button
                    type="button"
                    className="dcu-leave-attachment-thumb"
                    data-dcu-leave-preview={item.id}
                    title={`${item.name}（点击放大）`}
                    onClick={() => setPreview(item)}
                  >
                    <img src={item.url} alt={item.name} loading="lazy" />
                  </button>
                  : <span className="dcu-leave-attachment-icon" aria-hidden="true">📄</span>}
                <div className="dcu-leave-attachment-meta">
                  {item.isImage
                    ? <button
                      type="button"
                      className="dcu-leave-attachment-name dcu-leave-attachment-name-btn"
                      onClick={() => setPreview(item)}
                    >{item.name}</button>
                    : <a className="dcu-leave-attachment-name" href={item.url} target="_blank" rel="noreferrer">
                      {item.name}
                    </a>}
                  <span className="dcu-leave-attachment-sub">
                    {item.mime === '' ? item.ext : item.mime}
                    {item.uploadedAt === '' ? '' : ` · ${item.uploadedAt}`}
                  </span>
                </div>
              </div>)}
            </div>}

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

    {/*
      图片灯箱：在应用内放大看，不跳浏览器。
      层级要高于详情弹窗（dcu-exp-mask 是 z-index 80），所以给 120。
      点遮罩或按 Esc 关闭，图片本身点击不关闭（避免误触）。
    */}
    {preview !== undefined && <div
      className="dcu-leave-lightbox"
      role="dialog"
      aria-modal="true"
      aria-label={preview.name}
      data-dcu-leave-lightbox=""
      onClick={() => setPreview(undefined)}
    >
      <div className="dcu-leave-lightbox-inner" onClick={event => event.stopPropagation()}>
        <div className="dcu-leave-lightbox-head">
          <strong data-dcu-leave-lightbox-name="">{preview.name}</strong>
          <div className="dcu-leave-lightbox-actions">
            {/* 想存原图时仍可开新页，但不是唯一途径 */}
            <a
              className="dcu-leave-lightbox-open"
              data-dcu-leave-lightbox-open=""
              href={preview.url}
              target="_blank"
              rel="noreferrer"
            >{t('yiban.openOriginal')}</a>
            <button
              type="button"
              className="dcu-exp-close"
              data-dcu-leave-lightbox-close=""
              aria-label={t('timetable.export.close')}
              onClick={() => setPreview(undefined)}
            >×</button>
          </div>
        </div>
        <img className="dcu-leave-lightbox-img" src={preview.url} alt={preview.name} data-dcu-leave-lightbox-img="" />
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
.dcu-leave-table th{position:sticky;top:0;z-index:2;font-weight:600;font-size:11.5px;color:var(--dcu-ttw-head,#41524a);background:var(--dcu-ttw-empty,#fbfdfb);text-align:center;vertical-align:middle}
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

/* ---- 请假类型 / 出行类型：白字 + 半圆矩形彩底 + 图标 ---- */
.dcu-leave-chip{display:inline-flex;align-items:center;gap:4px;font-size:11px;line-height:15px;padding:2px 9px;border-radius:999px;color:#fff;font-weight:600;white-space:nowrap}
.dcu-leave-chip-icon{font-size:11px;line-height:1}
/*
 * 请假类型四档：事假=蓝、病假=红、考试面试=紫、其他=灰蓝。
 * 都用较深的底色，保证白字对比度足够。
 */
.dcu-leave-chip[data-chip=type][data-tone=personal]{background:#3b7dd8}
.dcu-leave-chip[data-chip=type][data-tone=sick]{background:#d9534f}
.dcu-leave-chip[data-chip=type][data-tone=exam]{background:#8a5cd6}
.dcu-leave-chip[data-chip=type][data-tone=other]{background:#5b7c8d}
/*
 * 出行类型三档，配色与请假类型对齐（需求明确）：
 *   市内 = 事假的蓝、省外 = 病假的红、省内 = 浅红（介于两者之间的轻一档）。
 * 省外与病假、市内与事假必须**完全同色**，改动时两边要一起改。
 */
.dcu-leave-chip[data-chip=travel][data-tone=city]{background:#3b7dd8}
.dcu-leave-chip[data-chip=travel][data-tone=province]{background:#ee7d78}
.dcu-leave-chip[data-chip=travel][data-tone=country]{background:#d9534f}
/* 深色主题下略微提亮，避免糊在背景里（同色关系保持不变） */
body[data-ds-dark-theme] .dcu-leave-chip[data-chip=type][data-tone=personal]{background:#4a8fe8}
body[data-ds-dark-theme] .dcu-leave-chip[data-chip=type][data-tone=sick]{background:#e0645f}
body[data-ds-dark-theme] .dcu-leave-chip[data-chip=type][data-tone=exam]{background:#9b6ee6}
body[data-ds-dark-theme] .dcu-leave-chip[data-chip=type][data-tone=other]{background:#6c8fa1}
body[data-ds-dark-theme] .dcu-leave-chip[data-chip=travel][data-tone=city]{background:#4a8fe8}
body[data-ds-dark-theme] .dcu-leave-chip[data-chip=travel][data-tone=province]{background:#f08e88}
body[data-ds-dark-theme] .dcu-leave-chip[data-chip=travel][data-tone=country]{background:#e0645f}
/* 清单之外的取值：不加背景、不加图标，直接用正文色 */
.dcu-leave-type-plain{font-size:12px;color:var(--dsw-alias-label-primary,#23292b);white-space:nowrap}
body[data-ds-dark-theme] .dcu-leave-type-plain{color:#e6ebe8}

/* ---- 请假时间范围：按天数分级着色 ---- */
.dcu-leave-time{display:flex;flex-direction:column;gap:1px;font-size:11.5px;line-height:15px;white-space:nowrap}
.dcu-leave-time-range{color:var(--dcu-ttw-slot,#5b6961)}
.dcu-leave-days{font-size:11px;font-weight:600}
/* ≤1 天：绿色 */
.dcu-leave-time[data-days-level=green] .dcu-leave-days{color:#127a2e}
/* >1 且 ≤3 天：加粗橙色 */
.dcu-leave-time[data-days-level=orange] .dcu-leave-days{color:#c47a00;font-weight:800}
/* >3 且 ≤7 天：加粗红色 */
.dcu-leave-time[data-days-level=red] .dcu-leave-days{color:#c9302c;font-weight:800}
/* >7 天：加粗紫色 */
.dcu-leave-time[data-days-level=purple] .dcu-leave-days{color:#7a3fb8;font-weight:800}
body[data-ds-dark-theme] .dcu-leave-time[data-days-level=green] .dcu-leave-days{color:#7fd79a}
body[data-ds-dark-theme] .dcu-leave-time[data-days-level=orange] .dcu-leave-days{color:#f0b455}
body[data-ds-dark-theme] .dcu-leave-time[data-days-level=red] .dcu-leave-days{color:#f08a86}
body[data-ds-dark-theme] .dcu-leave-time[data-days-level=purple] .dcu-leave-days{color:#c49be8}

/* 长文本列：限宽 + 省略号，避免把表格撑得无法阅读 */
.dcu-leave-reason,.dcu-leave-dest{max-width:180px;overflow:hidden;text-overflow:ellipsis}

/* ---- 列表里的「附件内容」列 ---- */
.dcu-leave-row-attach{display:flex;align-items:center;gap:5px;flex-wrap:nowrap}
.dcu-leave-row-thumbs{display:flex;align-items:center;gap:4px}
/*
 * 列表缩略图比详情里更小（40×40），只用来快速辨认有没有截图；
 * 看清内容点开灯箱。固定尺寸避免行高被不同截图拉高。
 */
.dcu-leave-row-thumb{flex:none;display:block;width:40px;height:40px;padding:0;border-radius:5px;overflow:hidden;border:1px solid rgba(0,0,0,.12);background:#f4f7f5;cursor:zoom-in;appearance:none;-webkit-appearance:none}
.dcu-leave-row-thumb img{width:100%;height:100%;object-fit:cover;display:block}
.dcu-leave-row-thumb:hover{border-color:#15a93c}
body[data-ds-dark-theme] .dcu-leave-row-thumb{background:#242827;border-color:rgba(255,255,255,.18)}
.dcu-leave-row-more{font-size:10.5px;color:var(--dcu-ttw-slot,#78857e);white-space:nowrap}
/* 数量标记：已办结记录、或图片超过两张被收起时用 */
.dcu-leave-row-badge{font-size:11px;line-height:15px;padding:1px 7px;border-radius:999px;border:1px solid rgba(0,0,0,.12);color:var(--dcu-ttw-head,#41524a);background:rgba(0,0,0,.03);white-space:nowrap;cursor:default}
body[data-ds-dark-theme] .dcu-leave-row-badge{border-color:rgba(255,255,255,.16);color:#c3cec7;background:rgba(255,255,255,.06)}
/* 完全没有附件时给一个淡淡的占位，比空白更清楚 */
.dcu-leave-attach-none{font-size:11.5px;color:var(--dcu-ttw-slot,#a8b3ad)}

.dcu-leave-view{font:inherit;font-size:11.5px;padding:2px 9px;border-radius:999px;border:1px solid rgba(21,169,60,.4);background:transparent;color:#127a2e;cursor:pointer}
.dcu-leave-view:hover{background:rgba(21,169,60,.1)}
body[data-ds-dark-theme] .dcu-leave-view{color:#7fd79a;border-color:rgba(21,169,60,.5)}

/* 分页 */
.dcu-leave-pager{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:12px;color:var(--dcu-ttw-slot,#5b6961)}
.dcu-leave-total{margin-right:auto}
.dcu-leave-pager button[disabled]{opacity:.45;cursor:not-allowed}
/*
 * 页码按钮：等宽方形，当前页用品牌绿实心，
 * 与「上一页/下一页」区分开，扫一眼就知道自己在第几页。
 */
.dcu-leave-pagebtn{font:inherit;font-size:12px;min-width:28px;height:26px;padding:0 7px;border-radius:6px;border:1px solid rgba(0,0,0,.14);background:var(--dsw-alias-bg-base,#fff);color:var(--dcu-ttw-head,#41524a);cursor:pointer;line-height:1;transition:border-color .14s ease,background .14s ease,color .14s ease}
.dcu-leave-pagebtn:hover:not([disabled]){border-color:#15a93c;color:#127a2e;background:rgba(21,169,60,.06)}
.dcu-leave-pagebtn[data-current=true]{border-color:#15a93c;background:#15a93c;color:#fff;font-weight:600}
.dcu-leave-pagebtn[data-current=true]:hover{background:#127a2e;color:#fff}
body[data-ds-dark-theme] .dcu-leave-pagebtn{background:#242827;border-color:rgba(255,255,255,.18);color:#c3cec7}
body[data-ds-dark-theme] .dcu-leave-pagebtn[data-current=true]{background:#15a93c;border-color:#15a93c;color:#fff}
/* 被省略的页码区间 */
.dcu-leave-pagegap{min-width:16px;text-align:center;color:var(--dcu-ttw-slot,#78857e);user-select:none}
/* 跳转到指定页 */
.dcu-leave-jump{display:flex;align-items:center;gap:5px;margin-left:4px}
.dcu-leave-jump input[type=text]{font:inherit;font-size:12px;width:52px;height:26px;padding:0 6px;box-sizing:border-box;border-radius:6px;border:1px solid rgba(0,0,0,.14);background:var(--dsw-alias-bg-base,#fff);color:inherit;outline:none;text-align:center}
.dcu-leave-jump input[type=text]:focus{border-color:#15a93c;box-shadow:0 0 0 3px rgba(21,169,60,.16)}
body[data-ds-dark-theme] .dcu-leave-jump input[type=text]{background:#242827;border-color:rgba(255,255,255,.18);color:#e6ebe8}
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

/* ---- 附件：图片缩略图 + 文件名 ---- */
.dcu-leave-attachments{display:flex;flex-direction:column;gap:8px;margin:0 0 12px}
.dcu-leave-attachment{display:flex;align-items:center;gap:10px;padding:8px;border-radius:8px;border:1px solid rgba(0,0,0,.08);background:var(--dsw-alias-bg-base,#fff)}
body[data-ds-dark-theme] .dcu-leave-attachment{background:#1e2222;border-color:rgba(255,255,255,.1)}
/*
 * 缩略图：固定 88×88 且 object-fit:cover，
 * 学生截图通常很高，用固定高度 + 裁切保证列表不被撑开；
 * 点开在应用内灯箱看完整内容。
 *
 * 用 button 而不是 a：这里不导航，只是放大。所以要显式清掉
 * 浏览器给 button 的默认边框/内边距，否则会多出一圈灰框。
 */
.dcu-leave-attachment-thumb{flex:none;display:block;width:88px;height:88px;padding:0;border-radius:6px;overflow:hidden;border:1px solid rgba(0,0,0,.1);background:#f4f7f5;cursor:zoom-in;appearance:none;-webkit-appearance:none}
.dcu-leave-attachment-thumb img{width:100%;height:100%;object-fit:cover;display:block}
.dcu-leave-attachment-thumb:hover{border-color:#15a93c}
body[data-ds-dark-theme] .dcu-leave-attachment-thumb{background:#242827;border-color:rgba(255,255,255,.16)}
.dcu-leave-attachment-icon{flex:none;display:grid;place-items:center;width:88px;height:88px;border-radius:6px;border:1px solid rgba(0,0,0,.1);background:#f4f7f5;font-size:28px}
body[data-ds-dark-theme] .dcu-leave-attachment-icon{background:#242827;border-color:rgba(255,255,255,.16)}
.dcu-leave-attachment-meta{display:flex;flex-direction:column;gap:3px;min-width:0}
.dcu-leave-attachment-name{font-size:12.5px;color:#127a2e;text-decoration:none;overflow-wrap:anywhere}
.dcu-leave-attachment-name:hover{text-decoration:underline}
/* 文件名也做成按钮（点它同样打开灯箱），要清掉 button 默认样式 */
.dcu-leave-attachment-name-btn{appearance:none;-webkit-appearance:none;padding:0;border:0;background:transparent;font:inherit;font-size:12.5px;color:#127a2e;text-align:left;cursor:pointer;overflow-wrap:anywhere}
.dcu-leave-attachment-name-btn:hover{text-decoration:underline}
body[data-ds-dark-theme] .dcu-leave-attachment-name{color:#7fd79a}
body[data-ds-dark-theme] .dcu-leave-attachment-name-btn{color:#7fd79a}
.dcu-leave-attachment-sub{font-size:11px;color:var(--dcu-ttw-slot,#78857e)}

/*
 * 已办结记录的附件标记：只有一个「📷 图片 ×N」胶囊，
 * 不加载任何图。点它才展开缩略图。
 */
.dcu-leave-attachments-collapsed{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:0 0 12px}
.dcu-leave-attach-badge{appearance:none;-webkit-appearance:none;font:inherit;font-size:12px;line-height:18px;padding:4px 11px;border-radius:999px;border:1px solid rgba(0,0,0,.14);background:var(--dsw-alias-bg-base,#fff);color:var(--dcu-ttw-head,#41524a);cursor:pointer;transition:border-color .14s ease,background .14s ease,color .14s ease}
.dcu-leave-attach-badge:hover{border-color:#15a93c;color:#127a2e;background:rgba(21,169,60,.06)}
body[data-ds-dark-theme] .dcu-leave-attach-badge{background:#242827;border-color:rgba(255,255,255,.18);color:#c3cec7}
body[data-ds-dark-theme] .dcu-leave-attach-badge:hover{color:#7fd79a;border-color:rgba(21,169,60,.5)}

/* ---- 图片灯箱（应用内预览，不跳浏览器） ---- */
.dcu-leave-lightbox{position:fixed;inset:0;z-index:120;display:flex;align-items:center;justify-content:center;padding:32px;background:rgba(8,12,10,.82);cursor:zoom-out}
.dcu-leave-lightbox-inner{display:flex;flex-direction:column;gap:8px;max-width:100%;max-height:100%;cursor:default}
.dcu-leave-lightbox-head{display:flex;align-items:center;gap:12px;min-width:0}
.dcu-leave-lightbox-head strong{font-size:12.5px;font-weight:600;color:#e8efeb;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.dcu-leave-lightbox-actions{display:flex;align-items:center;gap:8px;flex:none;margin-left:auto}
.dcu-leave-lightbox-open{font-size:11.5px;color:#a8d8b8;text-decoration:none;padding:3px 9px;border-radius:999px;border:1px solid rgba(168,216,184,.4);white-space:nowrap}
.dcu-leave-lightbox-open:hover{background:rgba(168,216,184,.14)}
.dcu-leave-lightbox .dcu-exp-close{color:#e8efeb;background:rgba(255,255,255,.1);border-color:rgba(255,255,255,.2)}
.dcu-leave-lightbox .dcu-exp-close:hover{background:rgba(255,255,255,.2)}
/*
 * 图片本身：限制在视口内并保持比例，不裁切 ——
 * 灯箱的目的就是看完整内容。
 */
.dcu-leave-lightbox-img{max-width:100%;max-height:calc(100vh - 140px);object-fit:contain;border-radius:8px;background:#fff;display:block}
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
