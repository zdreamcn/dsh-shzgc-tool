/**
 * 图片灯箱：点击缩略图后放大查看。
 *
 * ## 为什么抽成共享组件
 *
 * 请假审批那边先有一份完整实现（缩放 / 旋转 / 拖动 / 多图切换），
 * 学生资料的个人照片也要同样的体验。如果复制一份，
 * 两边很快就会长得不一样 —— 弹框样式那次已经吃过这个亏。
 *
 * ## 能力
 *
 * - 缩放：滚轮或 ＋/− 按钮，`ZOOM_MIN`~`ZOOM_MAX`
 * - 旋转：↺ / ↻ 每次 90°，归一化到 0~359
 * - 拖动：**只有放大后**才允许 —— 100% 时图片本就完整可见，
 *   拖动没有意义，还会让人以为图在乱跑
 * - 多图：‹ › 切换（循环），带「第几张 / 共几张」
 * - 键盘：Esc 关闭，← → 切换
 * - 点遮罩关闭，点图片本身不关闭
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { NS } from './locales.ts'
import { DIALOG_SHARED_STYLE, Z } from './dialog-style.ts'

/**
 * 一张可预览的图片。
 *
 * ## `downloadUrl` —— 保存到本地用的地址
 *
 * 它和 `url` 是**两个不同的地址**，不能混用：
 *
 * - `url` 是给 `<img src>` 的，浏览器能直接显示（跨域也行，不走 CORS）
 * - `downloadUrl` 是给 `fetch` 的，**必须同源**，否则取不到
 *
 * 例：易班照片的 `url` 指向易班服务器（跨域，fetch 被拦），
 * `downloadUrl` 指向 Host 的同源代理（`mode=image`）；
 * 本地学生照片的 `url` 已经是同源代理，所以两者相同。
 *
 * 不传就退回用 `url`（适用于本来就是同源的情况）。
 * 之所以做成**每个调用方自己给**而不是灯箱内部判断：
 * 之前灯箱里写死了易班的接口，导致本地学生照片「保存到本地」必然失败 ——
 * 灯箱不该知道任何业务接口。
 */
export type LightboxImage = {
  /** 稳定标识，用于切换与分组对齐。 */
  id: string
  /** 展示用的名称（标题栏）。 */
  name: string
  /** 图片完整 URL。 */
  url: string
  /**
   * 保存到本地时用来取图**字节**的同源地址。
   *
   * 不传则用 `url`（同源图片可以直接取）。
   */
  downloadUrl?: string
}

const ZOOM_STEP = 1.25
const ZOOM_MIN = 0.25
const ZOOM_MAX = 8
const ROTATE_STEP = 90

function clampZoom(value: number): number {
  if (!Number.isFinite(value)) return 1
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Number(value.toFixed(3))))
}

/** 归一化到 0~359，避免角度越加越大。 */
function normalizeAngle(value: number): number {
  return ((value % 360) + 360) % 360
}

export function ImageLightbox({ t, images, initialId, onClose }: {
  t: TranslateNS<typeof NS>
  /** 同组图片（至少一张）。切换在组内循环。 */
  images: readonly LightboxImage[]
  /** 打开时显示哪一张。 */
  initialId: string
  onClose: () => void
}) {
  const [currentId, setCurrentId] = useState(initialId)
  const current = images.find(entry => entry.id === currentId) ?? images[0]!

  const [zoom, setZoom] = useState(1)
  const [rotate, setRotate] = useState(0)
  /**
   * 平移偏移（像素）。
   *
   * `transform: scale()` 只做视觉放大、**不改变布局尺寸**，所以外层
   * `overflow:auto` 不会产生可滚动区域 —— 放大后超出视口的部分直接被裁掉、
   * 拖不动。改成手动平移，用户才能看到任意角落。
   */
  const [pan, setPan] = useState({ x: 0, y: 0 })
  const [panning, setPanning] = useState(false)
  /** 拖动起点，用 ref 存避免每次移动都触发渲染。 */
  const origin = useRef({ pointerX: 0, pointerY: 0, panX: 0, panY: 0 })

  /**
   * 舞台引用：给绝对定位的图片当定位父级。
   *
   * ## 一次失败的尝试（记下来免得重走）
   *
   * 为了让「小图放大后完整可见」，曾改成按舞台尺寸算出适配尺寸、
   * 再把 `fit × zoom` 写成布局宽高（方案 A+C）。结果是两个问题：
   *   ① 图片尺寸反过来撑大舞台 → ResizeObserver 重算 → 图片再变，
   *      形成反馈循环，缩到某个值图直接消失；
   *   ② 一旦量不到尺寸，宽高退化成 100%，图片被硬拉成舞台大小、
   *      又和 max-* 打架，**整个不显示**。
   *
   * 现在的做法回到单一路径：布局永远 `max-*` 自适应，缩放只叠在 transform 上。
   * 代价是放大后超出部分会被裁（可用拖动查看），但**稳定、不会坏**。
   */
  const stageRef = useRef<HTMLDivElement | null>(null)

  /** 换图时复位视图，避免上一张的缩放/角度/位置带过来。 */
  useEffect(() => {
    setZoom(1)
    setRotate(0)
    setPan({ x: 0, y: 0 })
  }, [currentId])

  const step = useCallback((dir: number) => {
    if (images.length < 2) return
    setCurrentId(previous => {
      const index = images.findIndex(entry => entry.id === previous)
      if (index < 0) return previous
      return images[(index + dir + images.length) % images.length]!.id
    })
  }, [images])

  // 键盘：Esc 关闭、←/→ 切换、+/− 缩放、R 旋转、0 复位
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') { onClose(); return }
      if (event.key === 'ArrowLeft') { step(-1); return }
      if (event.key === 'ArrowRight') { step(1); return }
      /*
       * 缩放/旋转快捷键：学生截图常是歪的、字又小，
       * 来回点工具栏很费事；键盘能直接调。
       */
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
    window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('keydown', onKey) }
  }, [onClose, step])

  /**
   * 任何比例都允许拖（需求）。
   *
   * 之前限制 `zoom > 1` 才可拖，理由是「100% 时图片完整可见，拖没意义」。
   * 但用户缩小到 <100% 时，图片很小、位置被固定在正中，
   * 想挪到视野里更方便的位置就做不到 —— 限制比收益更碍事。
   * 现在一律可拖，拖动是纯粹的位移，不会改变图片本身。
   */
  const startPan = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault()
    setPanning(true)
    origin.current = { pointerX: event.clientX, pointerY: event.clientY, panX: pan.x, panY: pan.y }
    event.currentTarget.setPointerCapture?.(event.pointerId)
  }, [pan.x, pan.y])

  const movePan = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (!panning) return
    event.preventDefault()
    const start = origin.current
    const next = {
      x: start.panX + (event.clientX - start.pointerX),
      y: start.panY + (event.clientY - start.pointerY),
    }
    /*
     * 限制拖动范围：图片中心不能离开舞台。
     *
     * 不限制的话，图可以被拖到视野外、彻底看不见，
     * 用户会以为「图没了」，只能按「复位」救回来。
     * 以舞台尺寸的一半为界，保证任何时候都还有一部分图在视野里。
     *
     * 舞台量不到尺寸时（未布局 / 测试环境）不限制 ——
     * 宁可让它能拖，也不要因为量不到就把拖动彻底禁掉。
     */
    const stage = event.currentTarget.getBoundingClientRect()
    const limitX = stage.width > 0 ? stage.width / 2 : Number.POSITIVE_INFINITY
    const limitY = stage.height > 0 ? stage.height / 2 : Number.POSITIVE_INFINITY
    setPan({
      x: Math.min(limitX, Math.max(-limitX, next.x)),
      y: Math.min(limitY, Math.max(-limitY, next.y)),
    })
  }, [panning])

  const endPan = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (!panning) return
    setPanning(false)
    event.currentTarget.releasePointerCapture?.(event.pointerId)
  }, [panning])

  const wheelZoom = useCallback((event: React.WheelEvent<HTMLDivElement>) => {
    event.preventDefault()
    const factor = event.deltaY < 0 ? ZOOM_STEP : 1 / ZOOM_STEP
    // 缩放只改变比例，不重置平移 —— 用户可能刚把图片拖到某处再看细节
    setZoom(previous => clampZoom(previous * factor))
  }, [])

  /** 当前是第几张（1 基），保存文件名和「第几张/共几张」都用它。 */
  const index = images.findIndex(entry => entry.id === current.id) + 1

  /**
   * 保存到本地（需求）。
   *
   * 为什么用 fetch + Blob 而不是给 `<a download>` 直接挂图片地址：
   * 照片来自易班站点（跨域），浏览器对跨域 URL 会**忽略 download 属性**
   * 直接打开新标签，用户还是得手动另存。取成 Blob 后是同源的 object URL，
   * download 才生效。
   *
   * 文件名用「姓名-序号.扩展名」，便于一次存多张后区分。
   * 失败时提示一下，不要静默 —— 用户会以为是按钮坏了。
   */
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')

  const saveImage = useCallback(async () => {
    if (saving) return
    setSaving(true)
    setSaveError('')
    try {
      /*
       * 取图走 `downloadUrl`（同源），不是 `current.url`。
       *
       * 为什么必须同源：跨域图片**没有 CORS 头**时，`<img>` 能显示、
       * 但 `fetch` 会被浏览器拦下 —— 表现就是「照片看得见，却存不下来」。
       *
       * 之前这里写死了易班的代理地址，本地学生照片走的是另一个接口，
       * 于是「保存到本地」必然失败。现在由调用方在 `downloadUrl` 里
       * 给出该用哪个地址，灯箱不再猜业务接口。
       */
      const response = await fetch(current.downloadUrl ?? current.url, { cache: 'no-store' })
      if (!response.ok) throw new Error(String(response.status))
      const blob = await response.blob()
      /*
       * 扩展名**只从响应头的 content-type 取**。
       *
       * 之前还尝试从 URL 里抠，结果 `...jpg?sign=xx.gnd` 取到了 `.gnd` ——
       * 存出来是个打不开的 GND 文件。类型以上游给的为准才可靠。
       */
      const mime = /^image\/([a-z0-9.+-]+)/i.exec(
        response.headers.get('content-type') ?? blob.type,
      )?.[1]?.toLowerCase()
      const ext = mime === undefined
        ? 'jpg'
        : mime === 'jpeg' ? 'jpg' : mime === 'svg+xml' ? 'svg' : mime
      const objectUrl = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = objectUrl
      anchor.download = `${current.name || 'photo'}-${index}.${ext}`
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
      /*
       * 撤销要**延后**。
       *
       * 浏览器的下载是异步的：点了之后它才去读 Blob 内容。
       * 之前这里用 setTimeout(..., 0)，等于立刻撤销 —— 数据还没被读走就没了，
       * 于是「保存失败」。60 秒足够任何下载启动，又不至于长期占内存。
       */
      setTimeout(() => { URL.revokeObjectURL(objectUrl) }, 60_000)
    } catch {
      setSaveError(t('lightbox.saveFailed'))
    } finally {
      setSaving(false)
    }
  }, [current.url, current.downloadUrl, current.name, index, saving, t])

  const indexLabel = index

  /*
   * 点遮罩关闭：只认「按在遮罩上」的点击。
   *
   * 早先直接把 onClick 挂在遮罩上也能用，但在放大后拖动图片时，
   * 指针从图片区拖到遮罩再松手，click 会冒泡到遮罩 → 灯箱意外关掉。
   *
   * 判据用 `event.target === event.currentTarget`（确实点在遮罩本身，
   * 不是面板内部），这对真实点击和程序化点击都成立。
   * 再额外排除「按下后明显位移」的拖动收尾。
   */
  const downOnMask = useRef<{ x: number; y: number } | undefined>(undefined)

  return <div
    className="dcu-lightbox"
    role="dialog"
    aria-modal="true"
    aria-label={current.name}
    data-dcu-lightbox=""
    onPointerDown={event => {
      downOnMask.current = { x: event.clientX, y: event.clientY }
    }}
    onClick={event => {
      // 点在面板内部 → 不关
      if (event.target !== event.currentTarget) return
      const start = downOnMask.current
      downOnMask.current = undefined
      // 有起点且位移明显 → 是拖动的终点，不关；没有起点（程序化 click）按点击处理
      if (start !== undefined && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 6) return
      onClose()
    }}
  >
    <style>{DIALOG_SHARED_STYLE}{LIGHTBOX_STYLE}</style>
    {/* 面板内部不阻止冒泡：遮罩那边靠 target === currentTarget 判断，更可靠 */}
    <div className="dcu-lightbox-inner">
      <div className="dcu-lightbox-head">
        <strong data-dcu-lightbox-name="">{current.name}</strong>
        {images.length > 1 && <span className="dcu-lightbox-count" data-dcu-lightbox-count="">
          {`${index} / ${images.length}`}
        </span>}
        <div className="dcu-lightbox-actions">
          {/* 想存原图时仍可开新页 */}
          <a className="dcu-lightbox-open" data-dcu-lightbox-open=""
            href={current.url} target="_blank" rel="noreferrer">{t('yiban.openOriginal')}</a>
          <button type="button" className="dcu-exp-close" data-dcu-lightbox-close=""
            aria-label={t('timetable.export.close')} onClick={onClose}>×</button>
        </div>
      </div>

      <div className="dcu-lightbox-body">
        {images.length > 1 && <button type="button" className="dcu-lightbox-nav"
          data-dcu-lightbox-prev="" aria-label={t('yiban.prevImage')}
          onClick={() => step(-1)}>‹</button>}
        <div
          className="dcu-lightbox-stage"
          ref={stageRef}
          data-dcu-lightbox-stage=""
          data-panning={panning ? 'true' : 'false'}
          onPointerDown={startPan}
          onPointerMove={movePan}
          onPointerUp={endPan}
          onPointerCancel={endPan}
          onWheel={wheelZoom}
        >
          <img
            className="dcu-lightbox-img"
            src={current.url}
            alt={current.name}
            data-dcu-lightbox-img=""
            /*
             * 方案 A：**布局宽高**跟着 zoom 变（不是 transform:scale）。
             * 这样浏览器真的给图片让出空间，容器够大就完整显示。
             * fit 还没算出来时先按自适应显示，避免闪一下原尺寸。
             */
            style={{
              /*
               * 缩放用 CSS `zoom`（**不是 transform:scale**）。
               *
               * transform:scale 只做视觉放大、**不改变布局尺寸**：容器里明明
               * 有空位，图片仍按原尺寸占位，放大后的部分被父级 overflow 裁掉 ——
               * 那就是「小图放大后显示不全」。这也是之前几轮反复没解决的原因。
               *
               * `zoom` 直接改变**布局尺寸**，浏览器会为它重新排版、让出空间，
               * 所以放大后真的占据更大的区域、能完整显示。
               * 不依赖任何 JS 量的尺寸，因此不会有反馈循环、也不会量不到。
               * （Electron/Chromium 完整支持；我们只跑在这个环境里。）
               *
               * 平移和旋转仍走 transform —— 它们不该影响布局。
               */
              zoom,
              transform: `translate(${pan.x}px, ${pan.y}px) rotate(${rotate}deg)`,
            }}
            data-zoom={zoom}
            data-rotate={rotate}
            /* 平移量也暴露出来：调试和自动化测试都要靠它判断有没有拖动 */
            data-pan-x={Math.round(pan.x)}
            data-pan-y={Math.round(pan.y)}
            draggable={false}
          />
        </div>
        {images.length > 1 && <button type="button" className="dcu-lightbox-nav"
          data-dcu-lightbox-next="" aria-label={t('yiban.nextImage')}
          onClick={() => step(1)}>›</button>}
      </div>

      <div className="dcu-lightbox-tools" data-dcu-lightbox-tools="">
        <button type="button" className="dcu-lightbox-tool" data-dcu-lightbox-zoom-out=""
          title={t('yiban.zoomOut')} aria-label={t('yiban.zoomOut')}
          onClick={() => setZoom(current => clampZoom(current / ZOOM_STEP))}>−</button>
        <span className="dcu-lightbox-zoomval" data-dcu-lightbox-zoomval="">
          {`${Math.round(zoom * 100)}%`}
        </span>
        <button type="button" className="dcu-lightbox-tool" data-dcu-lightbox-zoom-in=""
          title={t('yiban.zoomIn')} aria-label={t('yiban.zoomIn')}
          onClick={() => setZoom(current => clampZoom(current * ZOOM_STEP))}>＋</button>
        <button type="button" className="dcu-lightbox-tool" data-dcu-lightbox-rotate-left=""
          title={t('yiban.rotateLeft')} aria-label={t('yiban.rotateLeft')}
          onClick={() => setRotate(current => normalizeAngle(current - ROTATE_STEP))}>↺</button>
        <button type="button" className="dcu-lightbox-tool" data-dcu-lightbox-rotate-right=""
          title={t('yiban.rotateRight')} aria-label={t('yiban.rotateRight')}
          onClick={() => setRotate(current => normalizeAngle(current + ROTATE_STEP))}>↻</button>
        <button type="button" className="dcu-lightbox-tool" data-dcu-lightbox-reset=""
          title={t('yiban.resetView')} aria-label={t('yiban.resetView')}
          onClick={() => { setZoom(1); setRotate(0); setPan({ x: 0, y: 0 }) }}>{t('yiban.resetView')}</button>
        {/* 保存到本地：跨域图片必须先取成 Blob，download 才生效（见 saveImage） */}
        <button type="button" className="dcu-lightbox-tool" data-dcu-lightbox-save=""
          title={t('lightbox.save')} aria-label={t('lightbox.save')}
          disabled={saving} onClick={() => { void saveImage() }}>
          {saving ? t('lightbox.saving') : t('lightbox.save')}</button>
      </div>
      {saveError !== '' && <p className="dcu-lightbox-err" role="alert" data-dcu-lightbox-err="">{saveError}</p>}
    </div>
  </div>
}

/**
 * 灯箱样式。
 *
 * 深色底是刻意的：看图时周围越暗越能看清内容，也避免把注意力分散到页面其余部分。
 */
export const LIGHTBOX_STYLE = `
/* 遮罩：铺满视口并居中 */
.dcu-lightbox{position:fixed;inset:0;z-index:${Z.lightbox};display:flex;align-items:center;justify-content:center;padding:24px;background:rgba(8,12,10,.82);-webkit-backdrop-filter:blur(3px);backdrop-filter:blur(3px)}
/*
  面板尺寸**必须固定**，不能只给 max-height。
  之前只有 max-height:92vh，高度由内容撑开 —— 小图时容器矮、大图时撑满，
  看起来「一会大一会小」。而且 body 用了 flex:1 却没有确定高度，
  图片的 max-height:100% 会退化成 none，大图直接溢出、把关闭按钮顶出可视区。
  现在给 height，并用 grid 行把「头 / 图 / 工具条」三段固定下来。
*/
.dcu-lightbox-inner{display:grid;grid-template-rows:auto minmax(0,1fr) auto;width:min(1100px,100%);height:min(760px,92vh);border-radius:12px;background:#141917;box-shadow:0 24px 64px rgba(0,0,0,.5);overflow:hidden}
.dcu-lightbox-head{display:flex;align-items:center;gap:10px;padding:10px 14px;border-bottom:1px solid rgba(255,255,255,.1)}
.dcu-lightbox-head strong{font-size:12.5px;font-weight:600;color:#e8efeb;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.dcu-lightbox-count{font-size:11.5px;color:#a8d8b8;flex:none}
.dcu-lightbox-actions{display:flex;align-items:center;gap:8px;flex:none;margin-left:auto}
.dcu-lightbox-open{font-size:11.5px;color:#a8d8b8;text-decoration:none;padding:3px 9px;border-radius:999px;border:1px solid rgba(168,216,184,.4);white-space:nowrap}
.dcu-lightbox-open:hover{background:rgba(168,216,184,.14)}
.dcu-lightbox .dcu-exp-close{color:#e8efeb;background:rgba(255,255,255,.1);border-color:rgba(255,255,255,.2)}
.dcu-lightbox .dcu-exp-close:hover{background:rgba(255,255,255,.2)}
/* 图片区：min-height:0 让它能被压缩（grid/flex 子项默认不肯缩） */
.dcu-lightbox-body{display:flex;align-items:center;gap:6px;min-height:0;padding:8px;overflow:hidden}
/*
  舞台：flex 居中，图片留在正常流里。

  踩过一个很隐蔽的坑：为了让「放大不影响舞台尺寸」，曾把图片改成
  position:absolute 居中。但 stage 只有 flex:1、**没有内容撑开**，
  再配 min-height:0，高度直接塌成 0 —— 图片又没有尺寸参照，
  结果**整个舞台一片黑**。所以图片必须留在正常流里。

  overflow:auto：用 CSS zoom 放大后图片会超出舞台，给滚动条让用户能看到全貌。
*/
.dcu-lightbox-stage{flex:1;min-width:0;min-height:0;display:flex;align-items:center;justify-content:center;overflow:auto;cursor:grab;touch-action:none}
.dcu-lightbox-stage[data-panning=true]{cursor:grabbing}
/*
  图片：正常流 + 自适应。

  缩放由内联的 CSS zoom 负责（会改布局尺寸）。
  注意 max-width/max-height 这里写的是 100% —— 它们参与 zoom 计算，
  所以放大后上限也跟着放大，不会把 zoom 的效果压回去。
*/
.dcu-lightbox-img{max-width:100%;max-height:100%;width:auto;height:auto;object-fit:contain;transform-origin:center center;user-select:none;-webkit-user-drag:none}
.dcu-lightbox-nav{appearance:none;flex:none;width:32px;height:64px;border:0;border-radius:8px;background:rgba(255,255,255,.08);color:#e8efeb;font-size:22px;line-height:1;cursor:pointer}
.dcu-lightbox-nav:hover{background:rgba(255,255,255,.18)}
.dcu-lightbox-tools{display:flex;align-items:center;justify-content:center;gap:6px;padding:8px 14px;border-top:1px solid rgba(255,255,255,.1);flex-wrap:wrap}
.dcu-lightbox-tool{appearance:none;font:inherit;font-size:12px;line-height:18px;padding:3px 10px;border-radius:6px;border:1px solid rgba(255,255,255,.18);background:rgba(255,255,255,.06);color:#e8efeb;cursor:pointer}
.dcu-lightbox-tool:hover{background:rgba(255,255,255,.16)}
.dcu-lightbox-err{margin:0;padding:0 14px 10px;font-size:11.5px;color:#f0a8a8}
.dcu-lightbox-zoomval{font-size:11.5px;color:#a8b3ad;min-width:44px;text-align:center;font-variant-numeric:tabular-nums}
`
