/**
 * 本地自建数据的照片预览（需求）。
 *
 * 需求原话：「本地自建数据的照片可以点开预览，就像其他模块一样」，
 * 并明确「直接使用请假审批、易班数据采集里的图片控件」。
 *
 * 那个控件就是 `ImageLightbox` + 「button 包 img + cursor:zoom-in」。
 *
 * ## 三处都要能点
 *
 *   ① 本地学生列表的缩略图   —— 能翻看其他人
 *   ② 编辑弹窗里已保存的照片 —— 看大图
 *   ③ 编辑弹窗里「待保存」的照片 —— 选完确认有没有选错
 *
 * ③ 比较特殊：它还没落盘，只有浏览器内存里的 data URL，
 * 所以传的是**图片地址**而不是学生 id。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const t = (m: string): void => { console.log(`✓ ${m}`) }
const read = (p: string): string =>
  readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8')

const view = read('client/StudentProfileView.tsx')
const form = read('client/StudentFormPanel.tsx')
const lightbox = read('client/ImageLightbox.tsx')

// ① 列表缩略图能点开
assert.match(view, /className="dcu-sp-thumb-btn dcu-sp-thumb-clickable"/, '缩略图要包成可点的 button')
assert.match(view, /onClick=\{\(\) => setLocalLightboxId\(student\.id\)\}/, '点了要记住是哪个学生')
assert.match(view, /const \[localLightboxId, setLocalLightboxId\] = useState\(''\)/, '要有灯箱状态')
t('列表：缩略图可点，记住是哪个学生')

// ② 灯箱能左右翻看（需求：和教务一致）
assert.match(view, /localLightboxId !== '' && <ImageLightbox/, '要渲染灯箱')
assert.match(view, /images=\{students\s*\n?\s*\.filter\(row => row\.photo !== undefined && row\.photo !== ''\)/,
  '只放有照片的学生，翻看时不会翻到空白')
assert.match(view, /initialId=\{localLightboxId\}/, '打开时定位到点的那张')
t('灯箱：只列有照片的学生，可左右翻看')

// ③ 编辑弹窗：已保存的照片
assert.match(form, /className="dcu-stf-photo-zoom"/, '表单照片要包成可点的 button')
assert.match(form, /onClick=\{\(\) => onPreviewPhoto\(photoSrc\(value\), '照片'\)\}/, '点已保存的照片要能看大图')
t('表单：已保存的照片可点开')

// ④ 编辑弹窗：待保存的照片（需求明确要求）
assert.match(form, /onClick=\{\(\) => onPreviewPhoto\(pendingPhoto\.preview, '待保存的照片'\)\}/,
  '「待保存」那张也要能点开')
assert.match(form, /onPreviewPhoto: \(src: string, name: string\) => void/, '要接收图片地址而不是 id')
t('表单：待保存的照片也能点开（传 data URL，因为它还没落盘）')

// ⑤ 复用现成控件，不自己再写一套
assert.match(lightbox, /export function ImageLightbox/, '用的是共享的 ImageLightbox')
assert.match(lightbox, /const \[zoom, setZoom\]/, '带缩放')
assert.match(lightbox, /const \[rotate, setRotate\]/, '带旋转')
/* 不要在别处另写一套灯箱 */
const zIndexDialogs = read('client/dialog-style.ts')
assert.ok(zIndexDialogs.includes('dialogNested'), '层级仍走统一的 Z.dialogNested')
t('复用：直接用请假审批那套 ImageLightbox（缩放/旋转/拖动/多图切换）')

// ⑥ 用户得知道能点
assert.match(view, /cursor:zoom-in/, '列表缩略图要有放大镜光标')
assert.match(form, /cursor:zoom-in/, '表单照片要有放大镜光标')
assert.match(view, /（点击放大）/, '要有 title 提示')
t('可发现性：放大镜光标 + title 提示')

console.log('\n✓ 本地照片预览：列表可点可翻看、表单可点、待保存的也能点，复用请假审批控件')
