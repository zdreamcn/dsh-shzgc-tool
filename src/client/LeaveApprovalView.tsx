/**
 * 请假审批页面：登录态 + 请假列表 + 筛选 + 详情 + 单条审核。
 *
 * 写操作只有一个：**单条**审核通过 / 退回（`mode=approve`）。
 *   - 「审核」和「教师撤销」提交的是同一个接口，只是按钮文案不同
 *   - 不做批量审核、删除、修改、附件上传 —— Host 侧根本没有这些路由
 *
 * 「查看」走不带 approveFlag 的只读详情页；审核弹窗是同一份详情 +
 * 一个审核备注框 + 两个动作按钮，结构与学校页面保持一致。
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
  EMPTY_LEAVE_FILTER, fetchLeaveDetail, LeaveSessionExpiredError, submitLeaveVerdict,
  useDeptCascade, useLeaveList, useStatusDict,
  type LeaveAttachment, type LeaveDetail, type LeaveFilter, type LeaveRow, type LeaveVerdict,
} from './yiban-leave-source.ts'
import { buildPageList, clampPageInput } from './leave-pager.ts'
import { shouldLoadThumbnail } from './leave-attachment-policy.ts'
import {
  clampZoom, daysLevel, formatDays, leaveTypeIcon, leaveTypeTone,
  normalizeAngle, ROTATE_STEP, travelIcon, travelTone, ZOOM_STEP,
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
 * 「是否出校」徽章。
 *
 * 数据来源特殊：列表接口没有这个字段，是从学校的 GBI 报表「请假列表」
 * 补来的（见 Host 的 fetchOutOfCampus）。取值实测是「校内」/「校外」。
 *
 * 三条规则：
 *   - 空串 → 什么都不渲染。报表里确实有记录这列为空，
 *     不能凭空显示「校内」，也不能显示成「—」（会被误读成「不出校」）。
 *   - 校内 → 灰绿（不出校门，风险低）
 *   - 校外 → 橙（要离校，审批人更该关注）
 *   - 其它取值 → 纯文字，不猜配色（学校以后可能改文案）
 */
function CampusBadge({ value }: { value: string }) {
  const text = value.trim()
  if (text === '') return null
  if (text !== '校内' && text !== '校外') {
    return <span className="dcu-leave-type-plain" data-dcu-leave-campus-plain="">{text}</span>
  }
  return <span className="dcu-leave-chip dcu-leave-campus" data-chip="campus" data-tone={text === '校外' ? 'out' : 'in'} data-dcu-leave-campus={text}>
    <span className="dcu-leave-chip-icon" aria-hidden="true">{text === '校外' ? '🚪' : '🏫'}</span>
    <span>{text}</span>
  </span>
}

/**
 * 列表里「附件内容」列的渲染。
 *
 * **列表里一律不加载任何图片**，只显示「📷 ×N」标记；点标记才在灯箱里
 * 加载那一张。理由：一张图平均 168KB，一页 20 条里十来条有附件，
 * 翻页就会拉几 MB，对学校服务器不友好。
 *
 * 文件（PDF 等）无法在应用内预览，只给「📎 ×N」标记，点击无动作。
 */
function RowAttachments({
  row, onPreview, pending, unknown,
}: {
  row: LeaveRow
  /**
   * 打开预览回调。
   *
   * 第二个参数是这一行的全部图片：点「📷 ×3」时只看第一张不够，
   * 灯箱要能左右翻看。不传则只预览这一张。
   */
  onPreview: (item: LeaveAttachment, group?: readonly LeaveAttachment[]) => void
  /**
   * 附件信息是否还在后台补。
   *
   * 为 true 时先显示「…」，不要显示「—」——「—」的意思是「确实没有附件」，
   * 在还没拿到数据时用它会造成误导。
   */
  pending: boolean
  /**
   * 附件信息是否**取失败**（不是没有附件）。
   *
   * 常见于 Host 端未重启、`mode=attachments` 路由不存在。
   * 这时显示「?」，绝不能显示「—」，否则用户会以为真的没有附件。
   */
  unknown: boolean
}) {
  // 防御：旧数据或异常响应可能没有 attachments 字段，当成没有附件处理
  const all = row.attachments ?? []
  // 还在补的时候，先给一个占位，别急着下「没有附件」的结论
  if (pending && all.length === 0) {
    return <span className="dcu-leave-attach-pending" data-dcu-leave-attach-pending="" title="正在读取附件…">…</span>
  }
  // 取失败：明确表示「不知道」，而不是「没有」
  if (unknown && all.length === 0) {
    return <span className="dcu-leave-attach-unknown" data-dcu-leave-attach-unknown="" title="附件信息读取失败（可能是插件后端未重启）">?</span>
  }
  const images = all.filter(item => item.isImage)
  const files = all.filter(item => !item.isImage)
  if (all.length === 0) {
    return <span className="dcu-leave-attach-none" data-dcu-leave-attach-none="">—</span>
  }

  return <div className="dcu-leave-row-attach" data-dcu-leave-row-attach={row.id}>
    {/*
      图片：只给数量标记，不渲染任何 <img>。
      点它打开灯箱，那时才真正去加载图片。
    */}
    {images.length > 0 && <button
      type="button"
      className="dcu-leave-row-badge"
      data-dcu-leave-row-badge=""
      title={images.length === 1
        ? `${images[0]!.name}（点击查看）`
        : `共 ${images.length} 张（点击查看，可左右切换）`}
      onClick={() => onPreview(images[0]!, images)}
    >{`📷 ×${images.length}`}</button>}

    {/* 文件标记是纯展示：PDF 不在应用内预览，点了也没意义 */}
    {files.length > 0 && <span
      className="dcu-leave-row-badge dcu-leave-row-badge-static"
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

  // ---- 审核备注模态框（唯一的写操作） ----
  /**
   * 待确认的审核动作。
   *
   * 非 undefined 就是「审核备注」模态框开着。它同时决定了
   * 模态框标题和最终提交的 verdict：
   *   { row, verdict: 'Y' } → 同意请假 / 教师撤销（看 row.rowAction）
   *   { row, verdict: 'N' } → 退回
   *
   * 为什么把 verdict 放进 state 而不是让模态框里再选：
   * 用户点的就是「同意请假」或「退回」那个按钮，意图已经明确，
   * 模态框只负责补一句备注，不该再让人选一遍。
   */
  const [reviewTarget, setReviewTarget] = useState<{ row: LeaveRow; verdict: LeaveVerdict } | undefined>(undefined)
  /** 审核备注草稿。 */
  const [reviewMemo, setReviewMemo] = useState('')
  /** 提交中（防重复点击）。 */
  const [reviewBusy, setReviewBusy] = useState(false)
  /** 提交失败的原因；空串表示没有错误。 */
  const [reviewError, setReviewError] = useState('')
  /** 提交成功的提示；非空时模态框显示成功态。 */
  const [reviewDone, setReviewDone] = useState('')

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

  /**
   * 预览时同一组图片的完整列表。
   *
   * 点「📷 ×3」标记只看第一张显然不够，灯箱要能左右翻看全部。
   * 所以打开预览时把这一行的所有图片一起记下来。
   */
  const [previewGroup, setPreviewGroup] = useState<LeaveAttachment[]>([])

  /** 打开预览：同时记录这一行的图片组，供左右切换。 */
  const openPreview = useCallback((item: LeaveAttachment, group?: readonly LeaveAttachment[]) => {
    const images = (group ?? []).filter(entry => entry.isImage)
    setPreviewGroup(images.length > 0 ? [...images] : [item])
    setPreview(item)
  }, [])

  /** 在图片组内切换（dir=1 下一张，-1 上一张），循环。 */
  const stepPreview = useCallback((dir: number) => {
    setPreview(current => {
      if (current === undefined || previewGroup.length < 2) return current
      const index = previewGroup.findIndex(entry => entry.id === current.id)
      if (index < 0) return current
      const next = (index + dir + previewGroup.length) % previewGroup.length
      return previewGroup[next]!
    })
  }, [previewGroup])

  /**
   * 图片的缩放倍率与旋转角度。
   *
   * 学生截图常是歪的、或字太小，需要放大看清、转正再读。
   * 用 CSS transform 做，不动原图；换图片或重新打开时复位到 1 / 0。
   */
  const [zoom, setZoom] = useState(1)
  const [rotate, setRotate] = useState(0)

  /**
   * 图片的平移偏移（像素）。
   *
   * 为什么需要它：`transform: scale()` 只做视觉放大，**不改变元素布局尺寸**，
   * 所以外层 `overflow:auto` 不会产生可滚动区域 —— 放大后超出视口的部分
   * 直接被裁掉，看不到也拖不动。改成手动平移，用户才能拖到任意角落。
   */
  const [pan, setPan] = useState({ x: 0, y: 0 })
  /** 是否正在拖动（用于切换 cursor）。 */
  const [panning, setPanning] = useState(false)
  /** 拖动起点：指针位置与当时的偏移，用 ref 避免每次移动都触发渲染。 */
  const panOrigin = useRef({ pointerX: 0, pointerY: 0, panX: 0, panY: 0 })

  /** 切换图片时复位视图，避免上一张的缩放/角度/位置带到下一张。 */
  useEffect(() => {
    setZoom(1)
    setRotate(0)
    setPan({ x: 0, y: 0 })
  }, [preview?.id])

  /**
   * 开始拖动。
   *
   * 只有放大后才允许拖 —— 100% 时图片本来就完整可见，
   * 拖动没有意义，还会让人误以为图在乱跑。
   */
  const startPan = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (zoom <= 1) return
    event.preventDefault()
    setPanning(true)
    panOrigin.current = {
      pointerX: event.clientX,
      pointerY: event.clientY,
      panX: pan.x,
      panY: pan.y,
    }
    // 捕获指针：拖出图片区域也能继续跟手
    event.currentTarget.setPointerCapture?.(event.pointerId)
  }, [zoom, pan.x, pan.y])

  const movePan = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (!panning) return
    event.preventDefault()
    const origin = panOrigin.current
    setPan({
      x: origin.panX + (event.clientX - origin.pointerX),
      y: origin.panY + (event.clientY - origin.pointerY),
    })
  }, [panning])

  const endPan = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (!panning) return
    setPanning(false)
    event.currentTarget.releasePointerCapture?.(event.pointerId)
  }, [panning])

  /** 滚轮缩放：向上放大、向下缩小。 */
  const wheelZoom = useCallback((event: React.WheelEvent<HTMLDivElement>) => {
    event.preventDefault()
    const factor = event.deltaY < 0 ? ZOOM_STEP : 1 / ZOOM_STEP
    setZoom(current => {
      const next = clampZoom(current * factor)
      // 缩回 100% 以内时把平移也归零，避免图片跑出视野
      if (next <= 1) setPan({ x: 0, y: 0 })
      return next
    })
  }, [])

  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  /*
   * 灯箱键盘操作：
   *   Esc 关闭、←/→ 切换图片、+/- 缩放、R 旋转 90°、0 复位。
   * 只挂一个 window 监听、且在 preview 有值时才处理，
   * 避免常驻监听影响其它页面。
   */
  useEffect(() => {
    if (preview === undefined) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        setPreview(undefined)
        return
      }
      if (event.key === 'ArrowLeft') {
        event.preventDefault()
        stepPreview(-1)
        return
      }
      if (event.key === 'ArrowRight') {
        event.preventDefault()
        stepPreview(1)
        return
      }
      if (event.key === '+' || event.key === '=') {
        event.preventDefault()
        setZoom(current => clampZoom(current * ZOOM_STEP))
        return
      }
      if (event.key === '-' || event.key === '_') {
        event.preventDefault()
        setZoom(current => clampZoom(current / ZOOM_STEP))
        return
      }
      if (event.key === 'r' || event.key === 'R') {
        event.preventDefault()
        setRotate(current => normalizeAngle(current + ROTATE_STEP))
        return
      }
      if (event.key === '0') {
        event.preventDefault()
        setZoom(1)
        setRotate(0)
        setPan({ x: 0, y: 0 })
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => { window.removeEventListener('keydown', onKeyDown) }
  }, [preview, stepPreview])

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

  /**
   * 打开「审核备注」模态框。
   *
   * 只带 row 和 verdict，**不加载详情** —— 用户点的是动作按钮，
   * 不是要看详情；这里只需要补一句备注然后提交。
   * 想看详情另有「查看」按钮。
   */
  const openReview = useCallback((row: LeaveRow, verdict: LeaveVerdict) => {
    setReviewTarget({ row, verdict })
    setReviewMemo('')
    setReviewError('')
    setReviewDone('')
    setReviewBusy(false)
  }, [])

  const closeReview = useCallback(() => {
    if (reviewBusy) return
    setReviewTarget(undefined)
    setReviewMemo('')
    setReviewError('')
    setReviewDone('')
  }, [reviewBusy])

  /**
   * 提交审核结论。
   *
   * 备注规则（与学校一致，前端先拦一道）：
   *   - 「审核通过 / 教师撤销」（verdict=Y）→ 备注可空
   *   - 「退回」（verdict=N）→ 备注必填
   *
   * 为什么要在前端拦：少发一次注定被服务端拒绝的请求，
   * 也避免出现「无理由退回」——退回是会被学生看到的，写清楚原因很重要。
   */
  const submitReview = useCallback(async () => {
    const target = reviewTarget
    if (target === undefined || reviewBusy) return
    const { row, verdict } = target
    const memo = reviewMemo.trim()
    if (verdict === 'N' && memo === '') {
      setReviewError(t('yiban.reviewMemoRequired'))
      return
    }
    setReviewBusy(true)
    setReviewError('')
    try {
      const result = await submitLeaveVerdict({ id: row.id, verdict, memo })
      if (!alive.current) return
      setReviewDone(result.message)
      // 结果已生效，刷新列表让状态/按钮跟着变
      list.reload()
    } catch (cause) {
      if (!alive.current) return
      if (cause instanceof LeaveSessionExpiredError) {
        setDialogOpen(true)
        setReviewError(cause.message)
      } else {
        setReviewError(cause instanceof Error ? cause.message : t('yiban.reviewFailed'))
      }
    } finally {
      if (alive.current) setReviewBusy(false)
    }
  }, [reviewTarget, reviewBusy, reviewMemo, list, t])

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
        {/*
          这里原来挂的是「只读」徽章。现在页面有了唯一的写操作（单条审核），
          再写「只读」就是错的 —— 换成如实提示：审核会立刻生效。
        */}
        <span className="dcu-yiban-readonly" data-dcu-yiban-note="">{t('yiban.reviewNote')}</span>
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
                {/*
                  「是否出校」：列表接口没有这个字段，是从学校的 GBI 报表补来的。
                  取值实测是「校内」/「校外」（不是「不出校园」/「出校园」），
                  也可能为空 —— 空的时候什么都不显示，不硬造一个值出来。
                */}
                <CampusBadge value={row.outOfCampus} />
              </td>
              {/*
                长文本列（请假原因 / 请假去向）统一最多显示两行，超出用省略号，
                鼠标悬停通过 title 看全文。

                「请假去向」必须是 省 + 市 + 区县 + 详细地址。
                学校把去向拆成四个字段，只取详细地址（qjqx）会把省市县丢掉，
                列表里就只剩「红庙子路天海小区…」这种门牌号。
                Host 已用 composeDestination 拼好放在 row.destination 里。
              */}
              <td className="dcu-leave-reason" title={row.reason}>
                <span className="dcu-leave-clamp">{row.reason}</span>
              </td>
              <td className="dcu-leave-dest" title={row.destination}>
                <span className="dcu-leave-clamp">{row.destination}</span>
              </td>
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
                <RowAttachments
                row={row}
                onPreview={openPreview}
                pending={list.attachmentsPending}
                unknown={list.attachmentsUnknown}
              />
              </td>
              <td>
                <span className="dcu-leave-badge" data-tone={statusTone(row.statusKey)}>{row.status}</span>
              </td>
              <td>{row.createdAt}</td>
              <td className="dcu-leave-actions">
                {/*
                  操作列：审核动作直接摆在这里，不再藏进详情弹窗。

                  按服务端给的 rowAction 决定摆哪一组（需求明确）：
                    review（首次提交）→ 同意请假 / 退回
                    revoke（终审通过）→ 教师撤销 / 退回
                    空（已办结）      → 不摆动作按钮

                  点任一动作按钮只弹一个「审核备注」模态框，不打开详情 ——
                  想看记录本身另有「查看」。

                  rowAction 来自列表接口的 samplewfcode，是「当前账号此刻
                  能做什么」的权威答案，不要按状态自己判断。
                */}
                <button
                  type="button"
                  className="dcu-leave-view"
                  data-dcu-leave-view={row.id}
                  onClick={() => { void openDetail(row) }}
                >{t('yiban.viewDetail')}</button>
                {row.rowAction === 'review' && <>
                  <button
                    type="button"
                    className="dcu-leave-action-pass"
                    data-dcu-leave-action="pass"
                    data-dcu-leave-action-row={row.id}
                    onClick={() => openReview(row, 'Y')}
                  >{t('yiban.reviewPass')}</button>
                  <button
                    type="button"
                    className="dcu-leave-action-reject"
                    data-dcu-leave-action="reject"
                    data-dcu-leave-action-row={row.id}
                    onClick={() => openReview(row, 'N')}
                  >{t('yiban.reviewReject')}</button>
                </>}
                {row.rowAction === 'revoke' && <>
                  <button
                    type="button"
                    className="dcu-leave-action-revoke"
                    data-dcu-leave-action="revoke"
                    data-dcu-leave-action-row={row.id}
                    onClick={() => openReview(row, 'Y')}
                  >{t('yiban.actionRevoke')}</button>
                  <button
                    type="button"
                    className="dcu-leave-action-reject"
                    data-dcu-leave-action="reject"
                    data-dcu-leave-action-row={row.id}
                    onClick={() => openReview(row, 'N')}
                  >{t('yiban.reviewReject')}</button>
                </>}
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

    {/* ---- 详情弹窗（纯查看） ---- */}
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
          <button
            type="button"
            className="dcu-exp-close"
            onClick={closeDetail}
            aria-label={t('timetable.export.close')}
          >×</button>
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
                        onClick={() => openPreview(item, detail.attachments)}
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
                          onClick={() => openPreview(item, detail.attachments)}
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
                    onClick={() => openPreview(item, detail.attachments)}
                  >
                    <img src={item.url} alt={item.name} loading="lazy" />
                  </button>
                  : <span className="dcu-leave-attachment-icon" aria-hidden="true">📄</span>}
                <div className="dcu-leave-attachment-meta">
                  {item.isImage
                    ? <button
                      type="button"
                      className="dcu-leave-attachment-name dcu-leave-attachment-name-btn"
                      onClick={() => openPreview(item, detail.attachments)}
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
      审核备注模态框：唯一的写操作入口。

      刻意做得很小 —— 只有一个备注框和「确认/取消」。
      动作意图在点按钮时就已经确定了（同意请假 / 教师撤销 / 退回），
      这里只补一句备注，不需要再把记录详情铺一遍。

      备注规则：退回必填（前端拦，Host 再兜一次）；通过/撤销可空。
    */}
    {reviewTarget !== undefined && <div
      className="dcu-exp-mask"
      role="dialog"
      aria-modal="true"
      aria-label={t('yiban.reviewTitle')}
      data-dcu-leave-review-dialog=""
      onClick={event => { if (event.target === event.currentTarget) closeReview() }}
    >
      <div className="dcu-exp-panel dcu-leave-review-panel">
        <div className="dcu-exp-head">
          <strong data-dcu-leave-review-title="">
            {reviewTarget.verdict === 'N'
              ? t('yiban.reviewReject')
              : (reviewTarget.row.rowAction === 'revoke' ? t('yiban.actionRevoke') : t('yiban.reviewPass'))}
          </strong>
          <button type="button" className="dcu-exp-close" onClick={closeReview} aria-label={t('timetable.export.close')}>×</button>
        </div>

        <div className="dcu-leave-review-body">
          {/* 交代清楚这是谁、哪条记录，避免点错行 */}
          <p className="dcu-leave-review-subject" data-dcu-leave-review-subject="">
            {reviewTarget.row.name}
            {reviewTarget.row.className === '' ? '' : ` · ${reviewTarget.row.className}`}
          </p>

          {reviewDone !== ''
            ? <p className="dcu-leave-review-done" data-dcu-leave-review-done="" role="status">{reviewDone}</p>
            : <>
              <label className="dcu-leave-review-label" htmlFor="dcu-leave-review-memo">
                <span>{t('yiban.reviewMemo')}</span>
                {/* 红星只在退回时才有意义；通过/撤销可以不填 */}
                {reviewTarget.verdict === 'N' && <em className="dcu-leave-review-required" aria-hidden="true">*</em>}
              </label>
              <textarea
                id="dcu-leave-review-memo"
                className="dcu-leave-review-memo"
                data-dcu-leave-review-memo=""
                rows={4}
                value={reviewMemo}
                disabled={reviewBusy}
                placeholder={reviewTarget.verdict === 'N' ? t('yiban.reviewMemoRequiredHint') : t('yiban.reviewMemoHint')}
                onChange={event => { setReviewMemo(event.target.value); setReviewError('') }}
              />
              {reviewError !== '' && <p className="dcu-yiban-msg" role="alert" data-dcu-leave-review-error="">{reviewError}</p>}
            </>}
        </div>

        <div className="dcu-exp-foot">
          <span className="dcu-exp-gap" />
          {reviewDone === ''
            ? <>
              <button type="button" className="dcu-exp-cancel" onClick={closeReview} disabled={reviewBusy}>{t('yiban.reviewCancel')}</button>
              <button
                type="button"
                className={
                  // 否决 → 橙红；教师撤销 → 绿色（和列表里的撤销按钮一致）；
                  // 其余（同意请假）→ 黄橙
                  reviewTarget.verdict === 'N'
                    ? 'dcu-leave-review-reject'
                    : reviewTarget.row.rowAction === 'revoke'
                      ? 'dcu-leave-review-revoke'
                      : 'dcu-leave-review-pass'
                }
                data-dcu-leave-review-confirm=""
                disabled={reviewBusy}
                onClick={() => { void submitReview() }}
              >{reviewBusy ? t('yiban.reviewSubmitting') : t('yiban.reviewConfirm')}</button>
            </>
            : <button type="button" className="dcu-exp-cancel" onClick={closeReview}>{t('yiban.reviewClose')}</button>}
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
          {/* 组内序号：告诉用户这是第几张、一共几张 */}
          {previewGroup.length > 1 && <span className="dcu-leave-lightbox-count" data-dcu-leave-lightbox-count="">
            {`${previewGroup.findIndex(entry => entry.id === preview.id) + 1} / ${previewGroup.length}`}
          </span>}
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
        <div className="dcu-leave-lightbox-body">
          {/* 多张时给左右按钮，配合方向键切换 */}
          {previewGroup.length > 1 && <button
            type="button"
            className="dcu-leave-lightbox-nav"
            data-dcu-leave-lightbox-prev=""
            aria-label={t('yiban.prevImage')}
            onClick={() => stepPreview(-1)}
          >‹</button>}
          {/*
            缩放 + 旋转 + 平移：
            学生截图常是歪的或字很小，需要放大看清、转正再读。
            用 transform 做，不改动原图；切换图片时自动复位。

            关键：`transform: scale()` **不改变元素布局尺寸**，
            所以单靠外层 overflow:auto 滚不动 —— 放大后超出视口的部分
            会被直接裁掉、看不到。因此额外用 translate 做拖动平移，
            让用户可以拖到任意角落看细节。
          */}
          <div
            className="dcu-leave-lightbox-stage"
            data-dcu-leave-lightbox-stage=""
            data-panning={panning ? 'true' : 'false'}
            onPointerDown={startPan}
            onPointerMove={movePan}
            onPointerUp={endPan}
            onPointerCancel={endPan}
            /*
             * 滚轮缩放：放大后想细看某个角落时，滚轮比反复点「＋」更顺手。
             * 必须 preventDefault，否则页面/遮罩会跟着滚。
             */
            onWheel={wheelZoom}
          >
            <img
              className="dcu-leave-lightbox-img"
              src={preview.url}
              alt={preview.name}
              data-dcu-leave-lightbox-img=""
              style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom}) rotate(${rotate}deg)` }}
              data-zoom={zoom}
              data-rotate={rotate}
              data-pan-x={Math.round(pan.x)}
              data-pan-y={Math.round(pan.y)}
              draggable={false}
            />
          </div>
          {previewGroup.length > 1 && <button
            type="button"
            className="dcu-leave-lightbox-nav"
            data-dcu-leave-lightbox-next=""
            aria-label={t('yiban.nextImage')}
            onClick={() => stepPreview(1)}
          >›</button>}
        </div>

        {/* 缩放 / 旋转工具栏 */}
        <div className="dcu-leave-lightbox-tools" data-dcu-leave-lightbox-tools="">
          <button
            type="button"
            className="dcu-leave-lightbox-tool"
            data-dcu-leave-lightbox-zoom-out=""
            title={t('yiban.zoomOut')}
            aria-label={t('yiban.zoomOut')}
            onClick={() => setZoom(current => clampZoom(current / ZOOM_STEP))}
          >−</button>
          <span className="dcu-leave-lightbox-zoomval" data-dcu-leave-lightbox-zoomval="">
            {`${Math.round(zoom * 100)}%`}
          </span>
          <button
            type="button"
            className="dcu-leave-lightbox-tool"
            data-dcu-leave-lightbox-zoom-in=""
            title={t('yiban.zoomIn')}
            aria-label={t('yiban.zoomIn')}
            onClick={() => setZoom(current => clampZoom(current * ZOOM_STEP))}
          >＋</button>
          <button
            type="button"
            className="dcu-leave-lightbox-tool"
            data-dcu-leave-lightbox-rotate-left=""
            title={t('yiban.rotateLeft')}
            aria-label={t('yiban.rotateLeft')}
            onClick={() => setRotate(current => normalizeAngle(current - ROTATE_STEP))}
          >↺</button>
          <button
            type="button"
            className="dcu-leave-lightbox-tool"
            data-dcu-leave-lightbox-rotate-right=""
            title={t('yiban.rotateRight')}
            aria-label={t('yiban.rotateRight')}
            onClick={() => setRotate(current => normalizeAngle(current + ROTATE_STEP))}
          >↻</button>
          <button
            type="button"
            className="dcu-leave-lightbox-tool"
            data-dcu-leave-lightbox-reset=""
            title={t('yiban.resetView')}
            aria-label={t('yiban.resetView')}
            onClick={() => { setZoom(1); setRotate(0); setPan({ x: 0, y: 0 }) }}
          >{t('yiban.resetView')}</button>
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
/* 顶部提示标记：说明本页能做什么（现在有单条审核，不再是纯查看页） */
.dcu-yiban-note{font-size:11px;padding:2px 8px;border-radius:999px;border:1px solid rgba(0,0,0,.12);color:var(--dcu-ttw-slot,#78857e)}
body[data-ds-dark-theme] .dcu-yiban-note{color:#94a29a;border-color:rgba(255,255,255,.16)}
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
/*
 * 明显一点的垂直滚动条。
 *
 * 默认滚动条太细、又只在悬停时才明显，用户常常看不出「下面还有内容」，
 * 以为列表就只有这么多。这里把滚动条加宽、用品牌绿做滑块，
 * 并让轨道始终可见（不用 hover 才显示），滚动条本身就成了一种提示。
 */
.dcu-leave-table-wrap{scrollbar-width:auto;scrollbar-color:#15a93c rgba(0,0,0,.06)}
.dcu-leave-table-wrap::-webkit-scrollbar{width:14px;height:14px}
.dcu-leave-table-wrap::-webkit-scrollbar-track{background:rgba(0,0,0,.05);border-radius:7px}
.dcu-leave-table-wrap::-webkit-scrollbar-thumb{background:#15a93c;border-radius:7px;border:3px solid transparent;background-clip:content-box;min-height:40px}
.dcu-leave-table-wrap::-webkit-scrollbar-thumb:hover{background:#127a2e;background-clip:content-box}
.dcu-leave-table-wrap::-webkit-scrollbar-corner{background:transparent}
body[data-ds-dark-theme] .dcu-leave-table-wrap{scrollbar-color:#19ab7b rgba(255,255,255,.08)}
body[data-ds-dark-theme] .dcu-leave-table-wrap::-webkit-scrollbar-track{background:rgba(255,255,255,.07)}
body[data-ds-dark-theme] .dcu-leave-table-wrap::-webkit-scrollbar-thumb{background:#19ab7b;background-clip:content-box}
body[data-ds-dark-theme] .dcu-leave-table-wrap::-webkit-scrollbar-thumb:hover{background:#7fd79a;background-clip:content-box}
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
 * 请假类型五档：事假=蓝、病假=红、考试面试=紫、课程冲突=青绿、其他=灰蓝。
 * 都用较深的底色，保证白字对比度足够。
 *
 * 课程冲突是 2026-10 补的：实测 529 条里有 2 条在用它。
 * 选青绿而不是再加一个暖色，是因为它在语义上既不是「身体原因」也不是
 * 「家事」，跟病假的红、事假的蓝要能一眼分开；青绿与「其他」的灰蓝
 * 也有足够色差，不会看混。
 */
.dcu-leave-chip[data-chip=type][data-tone=personal]{background:#3b7dd8}
.dcu-leave-chip[data-chip=type][data-tone=sick]{background:#d9534f}
.dcu-leave-chip[data-chip=type][data-tone=exam]{background:#8a5cd6}
.dcu-leave-chip[data-chip=type][data-tone=conflict]{background:#12876f}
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
body[data-ds-dark-theme] .dcu-leave-chip[data-chip=type][data-tone=conflict]{background:#19a889}
body[data-ds-dark-theme] .dcu-leave-chip[data-chip=type][data-tone=other]{background:#6c8fa1}
body[data-ds-dark-theme] .dcu-leave-chip[data-chip=travel][data-tone=city]{background:#4a8fe8}
body[data-ds-dark-theme] .dcu-leave-chip[data-chip=travel][data-tone=province]{background:#f08e88}
body[data-ds-dark-theme] .dcu-leave-chip[data-chip=travel][data-tone=country]{background:#e0645f}
/*
 * 「是否出校」：校内 = 灰绿（不出校门，风险低）、校外 = 橙（要离校，更该关注）。
 * 刻意不用出行类型那套蓝/红 —— 它是**另一个维度**（出不出校门 vs 去多远），
 * 用同色系会让人误以为两者是一回事。
 */
.dcu-leave-chip[data-chip=campus][data-tone=in]{background:#5b7c8d}
.dcu-leave-chip[data-chip=campus][data-tone=out]{background:#c47a00}
body[data-ds-dark-theme] .dcu-leave-chip[data-chip=campus][data-tone=in]{background:#6c8fa1}
body[data-ds-dark-theme] .dcu-leave-chip[data-chip=campus][data-tone=out]{background:#d99418}
/*
 * 两个 chip 挨在一起（出行类型 + 是否出校），要留一点间距，
 * 否则看起来像一个双色徽章。
 */
.dcu-leave-campus{margin-left:5px}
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

/*
 * 长文本列（请假原因 / 请假去向）：最多两行，超出显示「…」，悬停看全文。
 *
 * 为什么不做成单行省略号：去向是「省 市 区县 + 详细地址」，单行根本放不下，
 * 一截就只剩门牌号，省市县又白丢了。给两行既能看清是哪儿的、又不至于把行高撑爆。
 *
 * 为什么不用 text-overflow:ellipsis：那个只在单行（nowrap）下生效。
 * 两行必须靠 -webkit-line-clamp（Chromium / Electron 都支持，DSH 界面就是）。
 * 同时给 max-height 兜底：万一某个环境不认 line-clamp，也不会无限撑高，
 * 只是尾部不会出现「…」而已。
 *
 * 选择器要写成 .dcu-leave-table td.dcu-leave-x：
 * 表格基样式 .dcu-leave-table td{white-space:nowrap} 是「类+元素」，
 * 单独一个 .dcu-leave-dest 的优先级压不过它，换行不会生效。
 *
 * 宽度写在**内层 span** 上而不是 td 上：auto 表格布局里 td 的 max-width
 * 基本被浏览器忽略（列宽由内容决定），只有换成块级盒子才管用。
 */
.dcu-leave-table td.dcu-leave-reason,.dcu-leave-table td.dcu-leave-dest{white-space:normal;overflow-wrap:anywhere;vertical-align:top}
.dcu-leave-table td.dcu-leave-reason .dcu-leave-clamp{max-width:180px}
.dcu-leave-table td.dcu-leave-dest .dcu-leave-clamp{max-width:260px}
.dcu-leave-clamp{
  display:-webkit-box;
  -webkit-box-orient:vertical;
  -webkit-line-clamp:2;
  line-clamp:2;
  overflow:hidden;
  line-height:1.45;
  /* 两行 = 2 × 1.45em，兜底用，防止不认 line-clamp 时无限撑高 */
  max-height:2.9em;
}

/* ---- 列表里的「附件内容」列 ---- */
/*
 * 列表里**不加载任何图片**，只放「📷 ×N」「📎 ×N」标记，
 * 点标记才在灯箱里加载。所以这里没有任何缩略图样式。
 */
.dcu-leave-row-attach{display:flex;align-items:center;gap:5px;flex-wrap:nowrap}
/*
 * 数量标记。
 * **必须看起来可点** —— 之前写成 cursor:default 的纯 span，
 * 用户看到「📷 ×1」却点不动，以为是坏的。
 */
.dcu-leave-row-badge{appearance:none;-webkit-appearance:none;font:inherit;font-size:11px;line-height:15px;padding:1px 7px;border-radius:999px;border:1px solid rgba(0,0,0,.12);color:var(--dcu-ttw-head,#41524a);background:rgba(0,0,0,.03);white-space:nowrap;cursor:zoom-in;transition:border-color .14s ease,background .14s ease,color .14s ease}
.dcu-leave-row-badge:hover{border-color:#15a93c;color:#127a2e;background:rgba(21,169,60,.1)}
body[data-ds-dark-theme] .dcu-leave-row-badge{border-color:rgba(255,255,255,.16);color:#c3cec7;background:rgba(255,255,255,.06)}
body[data-ds-dark-theme] .dcu-leave-row-badge:hover{color:#7fd79a;border-color:rgba(21,169,60,.5)}
/* 文件标记是纯展示（PDF 不在应用内预览），不要给可点的暗示 */
.dcu-leave-row-badge-static{cursor:default}
.dcu-leave-row-badge-static:hover{border-color:rgba(0,0,0,.12);color:var(--dcu-ttw-head,#41524a);background:rgba(0,0,0,.03)}
body[data-ds-dark-theme] .dcu-leave-row-badge-static:hover{border-color:rgba(255,255,255,.16);color:#c3cec7;background:rgba(255,255,255,.06)}
/* 完全没有附件时给一个淡淡的占位，比空白更清楚 */
.dcu-leave-attach-none{font-size:11.5px;color:var(--dcu-ttw-slot,#a8b3ad)}
/* 附件还在后台读取：给一个淡淡的省略号，避免误显示成「没有附件」 */
.dcu-leave-attach-pending{font-size:11.5px;color:var(--dcu-ttw-slot,#a8b3ad);cursor:progress}
/*
 * 附件取失败：显示「?」而不是「—」。
 * 「—」= 确实没有附件；「?」= 不知道（多为 Host 未重启、路由不存在）。
 * 两者语义不同，混用会让用户以为数据真的没有。
 */
.dcu-leave-attach-unknown{font-size:11.5px;font-weight:700;color:#c47a00;cursor:help}
body[data-ds-dark-theme] .dcu-leave-attach-unknown{color:#f0b455}

.dcu-leave-view{font:inherit;font-size:11.5px;padding:2px 9px;border-radius:999px;border:1px solid rgba(21,169,60,.4);background:transparent;color:#127a2e;cursor:pointer}
.dcu-leave-view:hover{background:rgba(21,169,60,.1)}
body[data-ds-dark-theme] .dcu-leave-view{color:#7fd79a;border-color:rgba(21,169,60,.5)}

/* ---- 操作列：查看 + 动作按钮直接摆在行内 ---- */
.dcu-leave-actions{display:flex;align-items:center;gap:6px;white-space:nowrap}
/*
 * 动作按钮用实心色，和「查看」的空心描边区分开：
 * 一个是看、一个是改，视觉上必须能一眼分清，避免误点。
 */
/*
 * 通过类按钮用**黄橙色**，不再用绿色。
 *
 * 原因：绿色（#15a93c）在这个页面里被大量复用 —— 侧栏主色、表头、
 * 各种状态点都是绿的，通过按钮混在里面毫不突出，一眼扫过去
 * 分不出哪颗是可点的动作按钮。
 *
 * 黄橙（#e8912d）和否决类按钮的橙红（#e4572e）同属暖色但色相拉开约 20°，
 * 明度也更亮：一个是通过、一个是否决，不会看错。
 * 深色主题下同步提亮，保证对比度。
 *
 * **「教师撤销」不跟着变**：它和通过按钮虽然都提交 verdict=Y，
 * 但语义完全不同 —— 一个是批准新申请，一个是撤回已批的假。
 * 撤销保持原来的绿色，避免两种动作看起来像同一件事。
 */
.dcu-leave-action-pass,.dcu-leave-action-reject,.dcu-leave-action-revoke{font:inherit;font-size:11.5px;padding:2px 9px;border-radius:999px;border:1px solid transparent;color:#fff;cursor:pointer;transition:background .14s ease,border-color .14s ease}
.dcu-leave-action-pass{background:#e8912d;border-color:#e8912d}
.dcu-leave-action-pass:hover{background:#c97718;border-color:#c97718}
.dcu-leave-action-revoke{background:#15a93c;border-color:#15a93c}
.dcu-leave-action-revoke:hover{background:#127a2e;border-color:#127a2e}
.dcu-leave-action-reject{background:#e4572e;border-color:#e4572e}
.dcu-leave-action-reject:hover{background:#c4471f;border-color:#c4471f}
body[data-ds-dark-theme] .dcu-leave-action-pass{background:#f0a03e;border-color:#f0a03e}
body[data-ds-dark-theme] .dcu-leave-action-revoke{background:#19ab7b;border-color:#19ab7b}
body[data-ds-dark-theme] .dcu-leave-action-reject{background:#ef6b46;border-color:#ef6b46}

/* ---- 审核备注模态框（小而专注） ---- */
.dcu-leave-review-panel{width:min(480px,100%)}
.dcu-leave-review-body{display:flex;flex-direction:column;gap:8px;padding:14px 16px 6px}
/* 标题下面交代「给谁审」，避免点错行 */
.dcu-leave-review-subject{margin:0;font-size:12.5px;font-weight:600;color:var(--dcu-ttw-head,#41524a)}
body[data-ds-dark-theme] .dcu-leave-review-subject{color:#c3cec7}
.dcu-leave-review-label{display:flex;align-items:center;gap:4px;font-size:12.5px;font-weight:600;color:var(--dcu-ttw-head,#41524a)}
body[data-ds-dark-theme] .dcu-leave-review-label{color:#c3cec7}
/* 红星只在「退回」时出现 —— 通过/撤销不必填 */
.dcu-leave-review-required{font-style:normal;color:#d9534f}
.dcu-leave-review-memo{font:inherit;font-size:12.5px;line-height:1.5;padding:8px 10px;border-radius:8px;border:1px solid rgba(0,0,0,.16);background:var(--dsw-alias-bg-base,#fff);color:inherit;resize:vertical;min-height:76px}
.dcu-leave-review-memo:focus{outline:none;border-color:#15a93c;box-shadow:0 0 0 2px rgba(21,169,60,.15)}
.dcu-leave-review-memo:disabled{opacity:.6;cursor:progress}
body[data-ds-dark-theme] .dcu-leave-review-memo{border-color:rgba(255,255,255,.18);background:rgba(255,255,255,.04)}
.dcu-leave-review-done{margin:0;padding:10px 12px;border-radius:8px;background:rgba(21,169,60,.1);border:1px solid rgba(21,169,60,.35);color:#127a2e;font-size:12.5px}
body[data-ds-dark-theme] .dcu-leave-review-done{color:#7fd79a}
.dcu-leave-review-pass,.dcu-leave-review-reject,.dcu-leave-review-revoke{font:inherit;font-size:12.5px;padding:5px 16px;border-radius:8px;border:1px solid transparent;color:#fff;cursor:pointer;transition:background .14s ease}
/* 与列表里一致：黄橙 = 通过，绿色 = 教师撤销，橙红 = 否决 */
.dcu-leave-review-pass{background:#e8912d;border-color:#e8912d}
.dcu-leave-review-pass:hover:not([disabled]){background:#c97718;border-color:#c97718}
.dcu-leave-review-revoke{background:#15a93c;border-color:#15a93c}
.dcu-leave-review-revoke:hover:not([disabled]){background:#127a2e;border-color:#127a2e}
.dcu-leave-review-reject{background:#e4572e;border-color:#e4572e}
.dcu-leave-review-reject:hover:not([disabled]){background:#c4471f;border-color:#c4471f}
.dcu-leave-review-pass[disabled],.dcu-leave-review-reject[disabled],.dcu-leave-review-revoke[disabled]{opacity:.55;cursor:not-allowed}
body[data-ds-dark-theme] .dcu-leave-review-pass{background:#f0a03e;border-color:#f0a03e}
body[data-ds-dark-theme] .dcu-leave-review-revoke{background:#19ab7b;border-color:#19ab7b}
body[data-ds-dark-theme] .dcu-leave-review-reject{background:#ef6b46;border-color:#ef6b46}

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
 * 图片舞台。
 *
 * 注意不能靠 overflow:auto 来滚 —— transform: scale() 只做视觉放大，
 * 不改变元素布局尺寸，所以不会产生可滚动区域，超出部分会被直接裁掉。
 * 这里用「拖动平移」（translate）来解决，见 startPan/movePan。
 *
 * overflow:hidden 是为了放大后不让图片溢出到工具栏上；
 * 平移由 JS 控制，所以不需要原生滚动条。
 */
.dcu-leave-lightbox-stage{position:relative;display:flex;align-items:center;justify-content:center;overflow:hidden;min-width:0;min-height:0;max-width:100%;max-height:calc(100vh - 190px);cursor:grab;touch-action:none}
/* 放大后切换成抓手，提示可以拖动 */
.dcu-leave-lightbox-stage[data-panning=true]{cursor:grabbing}
/* 拖动中不要选中文字或触发图片原生拖拽 */
.dcu-leave-lightbox-stage[data-panning=true] *{user-select:none}
/*
 * 图片本身：默认限制在视口内并保持比例，不裁切 ——
 * 灯箱的目的就是看完整内容。放大/旋转/平移由内联 transform 控制。
 *
 * 拖动时关掉过渡，否则会跟手迟滞；不拖时保留短过渡让缩放更顺滑。
 */
.dcu-leave-lightbox-img{max-width:100%;max-height:calc(100vh - 190px);object-fit:contain;border-radius:8px;background:#fff;display:block;transform-origin:center center;transition:transform .12s ease;user-select:none;-webkit-user-drag:none}
.dcu-leave-lightbox-stage[data-panning=true] .dcu-leave-lightbox-img{transition:none}
/* 组内序号，如「2 / 3」 */
.dcu-leave-lightbox-count{font-size:11.5px;color:#a8b8ae;flex:none}
/* 图片区：左右导航按钮夹着图片 */
.dcu-leave-lightbox-body{display:flex;align-items:center;gap:10px;min-height:0;max-width:100%}
.dcu-leave-lightbox-nav{flex:none;width:36px;height:56px;display:grid;place-items:center;font-size:26px;line-height:1;border-radius:8px;border:1px solid rgba(255,255,255,.22);background:rgba(255,255,255,.1);color:#e8efeb;cursor:pointer;transition:background .14s ease,border-color .14s ease}
.dcu-leave-lightbox-nav:hover{background:rgba(255,255,255,.22);border-color:rgba(255,255,255,.4)}

/* ---- 灯箱工具栏：缩放 / 旋转 ---- */
.dcu-leave-lightbox-tools{display:flex;align-items:center;justify-content:center;gap:6px;flex-wrap:wrap}
.dcu-leave-lightbox-tool{font:inherit;font-size:12px;line-height:18px;min-width:30px;height:26px;padding:0 8px;border-radius:6px;border:1px solid rgba(255,255,255,.22);background:rgba(255,255,255,.1);color:#e8efeb;cursor:pointer;transition:background .14s ease,border-color .14s ease}
.dcu-leave-lightbox-tool:hover{background:rgba(255,255,255,.22);border-color:rgba(255,255,255,.4)}
.dcu-leave-lightbox-zoomval{font-size:11.5px;color:#c3cec7;min-width:44px;text-align:center;font-variant-numeric:tabular-nums}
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
