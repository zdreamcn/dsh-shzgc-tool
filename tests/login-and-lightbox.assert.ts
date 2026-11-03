/**
 * 易班登录：勾过「保存密码」后，会话过期时不必再手输密码。
 *
 * ## 原来的问题
 *
 * 密码**确实存下来了**（`yiban-credentials.json`），但登录时从来没用过它：
 * 前端密码框初始值是空串，Host 也只认请求体里的值。于是用户明明勾了
 * 「保存密码」，会话过期后还是得把密码再敲一遍 —— 保存本身形同虚设。
 *
 * ## 现在的做法
 *
 * 密码留空时，Host 回落到已保存的那份（且要求用户名对得上）。
 * 用户主动填了新密码则以他填的为准。
 *
 * ## 仍然做不到的
 *
 * 易班登录**必须人工输入验证码**，所以做不到正方那种全程静默重登。
 * 这里省掉的只是「密码」这一个字段。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const t = (m: string): void => { console.log(`✓ ${m}`) }
const read = (p: string): string =>
  readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8')

const host = read('index.ts')
const dialog = read('client/YibanLoginDialog.tsx')

// Host：密码为空时回落到已保存的密码
assert.match(
  host,
  /if \(password === ''\) \{\s*\n\s*const saved = await readYibanCredentials\(\)/,
  '密码为空时要读已保存的凭据',
)
assert.match(host, /password = saved\.credentials\.password/, '要用已保存的密码补上')
// 用户名对不上就不能乱用别人/旧的密码
assert.match(
  host,
  /saved\.credentials\.username === username\.trim\(\)/,
  '已保存密码的用户名要与本次登录的用户名一致',
)
t('Host：密码留空时用已保存的，且要求用户名匹配')

// 前端：已保存密码时允许留空
assert.match(
  dialog,
  /if \(password === '' && !hasSavedPassword\) \{ setMessage\(t\('yiban\.needPassword'\)\); return \}/,
  '未保存密码时才强制必填；保存过就允许留空',
)
assert.match(
  dialog,
  /placeholder=\{hasSavedPassword \? t\('yiban\.passwordSaved'\) : ''\}/,
  '密码框要提示「已保存，留空即可」',
)
t('前端：保存过密码就允许留空，并在输入框里说清楚')

/*
 * 灯箱必须共用一份。
 *
 * 学生资料的个人照片和请假审批的附件预览用同一个 ImageLightbox ——
 * 各写一份的话，两边的缩放/旋转/拖动行为迟早会不一致。
 */
const lightbox = read('client/ImageLightbox.tsx')
const student = read('client/StudentProfileView.tsx')
const leave = read('client/LeaveApprovalView.tsx')

for (const [label, src] of [['学生资料', student], ['请假审批', leave]] as const) {
  assert.match(src, /import \{ ImageLightbox \}/, `${label}要引入共享灯箱`)
  assert.match(src, /<ImageLightbox/, `${label}要用共享灯箱`)
}
assert.doesNotMatch(leave, /dcu-leave-lightbox/, '请假审批里不能再有自己那份灯箱')
t('灯箱：学生资料与请假审批共用 ImageLightbox，无重复实现')

// 灯箱能力齐全
for (const [what, re] of [
  ['缩放按钮', /data-dcu-lightbox-zoom-in/],
  ['旋转按钮', /data-dcu-lightbox-rotate-left/],
  ['复位', /data-dcu-lightbox-reset/],
  ['多图切换', /data-dcu-lightbox-next/],
  ['Esc 关闭', /event\.key === 'Escape'/],
  ['滚轮缩放', /onWheel=\{wheelZoom\}/],
] as const) {
  assert.match(lightbox, re, `灯箱要有${what}`)
}
t('灯箱：缩放/旋转/复位/多图/键盘/滚轮都具备')

// 学生资料的照片要可点
assert.match(student, /onClick=\{\(\) => setLightboxId\(item\.id\)\}/, '缩略图点击要打开灯箱')
assert.match(student, /data-dcu-sp-thumb="url"/, '照片列仍要正常渲染缩略图')
t('学生资料：点缩略图打开灯箱')

/*
 * 灯箱尺寸必须固定，不能随图片大小变化。
 *
 * 踩过两个坑：
 *   ① 面板只给 `max-height:92vh`，高度由内容撑开 —— 小图时容器矮、
 *      大图时撑满，看起来「一会大一会小」。
 *   ② `body` 用了 `flex:1` 却没有确定高度，图片的 `max-height:100%`
 *      退化成 `none`，大图按原始尺寸渲染直接撑破容器，
 *      还把右上角关闭按钮顶出可视区 —— 表现为「关闭按钮点不动」。
 *
 * 现在面板用 grid 三行 + 固定 height，图片 max-* 才有参照物。
 */
assert.match(
  lightbox,
  /\.dcu-lightbox-inner\{display:grid;grid-template-rows:auto minmax\(0,1fr\) auto[^}]*height:min\(760px,92vh\)/,
  '面板要固定高度并用 grid 分行，否则容器大小随图片变化',
)
assert.doesNotMatch(
  lightbox,
  /\.dcu-lightbox-inner\{[^}]*max-height:92vh/,
  '不能只给 max-height（高度会被内容撑开）',
)
/*
 * 缩放用 CSS `zoom`，不用 transform:scale。
 *
 * transform:scale 只做视觉放大、**不改变布局尺寸** —— 容器里明明有空位，
 * 图片仍按原尺寸占位，放大后的部分被父级 overflow 裁掉，
 * 这就是「小图放大后显示不全」。
 *
 * 曾经试过「按舞台算适配尺寸 + 设布局宽高」，但需要 JS 量尺寸，
 * 引出了反馈循环和「量不到就全黑」两个更严重的问题。
 * CSS zoom 一步到位：改变布局尺寸、触发重新排版，且不依赖任何测量。
 */
assert.match(lightbox, /^\s+zoom,$/m, '缩放要用 CSS zoom（会改变布局尺寸）')
assert.doesNotMatch(lightbox, /scale\(\$\{zoom\}\)/, '不再用 transform:scale 缩放')
// 不能再出现「按 fit 设布局宽高」那套逻辑（注释里提到历史不算）
assert.doesNotMatch(lightbox, /width: fit\.w/, '不能再用 fit 设布局宽度（会引入反馈循环）')
assert.doesNotMatch(lightbox, /new ResizeObserver\(/, '不能再监听舞台尺寸重算（会导致循环 + 图片消失）')

/*
 * 图片尺寸来自 max-* + object-fit，且**必须留在正常流里**。
 *
 * 曾用 position:absolute 让它「不影响舞台尺寸」，但 stage 只有 flex:1、
 * 本身不产生高度，图片一脱离流，stage 就塌成 0 —— 整个舞台全黑。
 * 详见 tests/lightbox-layout.assert.ts。
 */
assert.match(
  lightbox,
  /\.dcu-lightbox-img\{max-width:100%;max-height:100%;width:auto;height:auto/,
  '图片用 max-* 自适应，且在正常流里',
)
assert.match(
  lightbox,
  /\.dcu-lightbox-body\{[^}]*min-height:0[^}]*overflow:hidden/,
  '图片区要能被压缩并裁掉溢出，避免顶开头部',
)
t('灯箱尺寸：固定高度 + grid 分行，图片不会撑破容器')

/*
 * 任何比例都能拖动（需求）。
 *
 * 早先限制 `zoom > 1` 才可拖；用户缩小后图被固定在正中、挪不动。
 * 现在一律可拖，拖完要能复位。
 */
assert.doesNotMatch(
  lightbox,
  /if \(zoom <= 1\) return/,
  '不能再限制「只有放大才可拖」',
)
assert.match(lightbox, /const startPan = useCallback/, '要能开始拖动')
t('拖动：任何缩放比例都能拖')

/*
 * 拖动要有边界，否则图会被拖出视野、彻底看不见。
 * 但量不到舞台尺寸时不能把拖动禁掉（未布局 / 测试环境）。
 */
assert.match(lightbox, /limitX = stage\.width > 0 \? stage\.width \/ 2 : Number\.POSITIVE_INFINITY/,
  '量不到尺寸时不应把拖动限制成 0')
t('拖动边界：限制在图心不离开舞台，量不到尺寸时不限制')

/*
 * 保存：必须走 Host 的同源代理。
 *
 * 实测易班图片服务器**不下发 CORS 头**：
 *   content-type: image/jpeg，没有任何 access-control-*
 * 所以 `<img>` 能显示，但浏览器里 `fetch(图片地址)` 会被拦 —— 这就是
 * 「照片看得见却存不下来」的原因。Host 是 Node 进程、没有 CORS 限制，
 * 由它代取一次、以同源身份回给前端，前端才拿得到字节。
 */
assert.match(lightbox, /data-dcu-lightbox-save/, '要有保存按钮')
/*
 * 保存取图走 `downloadUrl`（调用方给的同源地址），不再写死易班接口。
 *
 * 之前是 `fetch(`${studentYiban}?mode=image&url=...`)` —— 教务照片能用，
 * 但本地自建学生的照片走 `studentLocal?mode=photo`，被套错代理后必然
 * 保存失败（用户反馈「这个功能总是失效」）。现在由调用方各给各的地址。
 */
assert.match(lightbox, /fetch\(current\.downloadUrl \?\? current\.url/, '取图用 downloadUrl，缺省退回 url')
assert.doesNotMatch(lightbox, /mode: 'image'/, '灯箱里不该再写死任何接口参数')
assert.match(lightbox, /URL\.createObjectURL\(blob\)/, '要用 object URL 触发下载')
assert.match(lightbox, /anchor\.download = /, '要指定下载文件名')
assert.match(lightbox, /lightbox\.saveFailed/, '保存失败要有提示，不能静默')

// 扩展名只能来自响应头，不能从 URL 猜（曾经把 ?...xx.gnd 当成扩展名）
assert.match(lightbox, /response\.headers\.get\('content-type'\)/, '扩展名要取自响应头 content-type')
assert.doesNotMatch(
  lightbox,
  /\\\.\(\\w\{2,4\}\)[^\n]*current\.url/,
  '不能从 URL 里抠扩展名（会把查询参数里的片段当成后缀）',
)

// 撤销 object URL 必须延后：立刻撤销会让下载还没读就被清掉
assert.doesNotMatch(lightbox, /revokeObjectURL\([^)]*\)\s*\},\s*0\)/, '不能立刻撤销 object URL')
assert.match(lightbox, /revokeObjectURL\(objectUrl\) \}, 60_000\)/, '撤销要延后到下载启动之后')
t('保存：走同源代理、扩展名取自响应头、撤销延后')

/*
 * 关闭按钮必须始终可点。
 *
 * 之前「点不动」是布局问题（按钮被挤出去）导致的；
 * 布局修好后，还要保证点遮罩不会因为拖动被误触发关闭。
 */
assert.match(lightbox, /data-dcu-lightbox-close/, '要有独立的关闭按钮')
assert.match(
  lightbox,
  /if \(event\.target !== event\.currentTarget\) return/,
  '点遮罩关闭要判断点的是遮罩本身，不能把面板内的点击也算进去',
)
t('灯箱关闭：按钮独立可点，遮罩点击只认遮罩本身')

console.log('\n✓ 登录密码复用 + 共享图片灯箱')
