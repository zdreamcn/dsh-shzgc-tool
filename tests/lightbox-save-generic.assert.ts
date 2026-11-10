/**
 * 「保存到本地」必须是通用的（用户反馈：本地数据保存总是失败）。
 *
 * ## 根因
 *
 * `ImageLightbox` 里把取图地址**写死**成了易班的同源代理：
 *
 * ```
 * fetch(`${studentYiban}?mode=image&url=...`)
 * ```
 *
 * 教务学生照片走易班接口，没问题；但本地自建学生照片走的是
 * `studentLocal?mode=photo`，被套上易班代理后取不到 → 必然失败。
 *
 * ## 修法
 *
 * 灯箱不再知道任何业务接口，改为每个调用方在 `downloadUrl` 里
 * 告诉它「这张图该从哪个同源地址取字节」。不传就退回 `url`。
 *
 * 这样以后再加新的图片来源（易班、本地、请假附件…）都不用改灯箱。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const t = (m: string): void => { console.log(`✓ ${m}`) }
const read = (p: string): string =>
  readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8')

const lightbox = read('client/ImageLightbox.tsx')
const view = read('client/StudentProfileView.tsx')
const leave = read('client/LeaveApprovalView.tsx')

// ① 灯箱不能再引用任何业务接口
assert.doesNotMatch(lightbox, /studentYiban/, '不能写死易班接口')
assert.doesNotMatch(lightbox, /studentLocal/, '不能写死本地接口')
assert.doesNotMatch(lightbox, /CODEX_UI_API_ENDPOINTS/, '不该 import 业务接口表')
t('解耦：灯箱不引用任何业务接口（这才是「总是失效」的根因）')

// ② 改成由调用方给 downloadUrl
assert.match(lightbox, /downloadUrl\?: string/, 'LightboxImage 要有 downloadUrl')
assert.match(lightbox, /fetch\(current\.downloadUrl \?\? current\.url/, '取图用 downloadUrl，缺省退回 url')
assert.match(lightbox, /current\.url, current\.downloadUrl, current\.name/, '依赖数组要带上 downloadUrl')
t('通用：调用方给 downloadUrl，不传就用 url 兜底')

// ③ 三处调用方各给各的地址
/* 教务：跨域，必须走易班同源代理 */
assert.match(view, /downloadUrl: `\$\{CODEX_UI_API_ENDPOINTS\.studentYiban\}\?\$\{new URLSearchParams\(\{ mode: 'image', url: row\.photoUrl \}\)\}`/,
  '教务照片：保存走易班同源代理（跨域 fetch 会被拦）')
/* 本地：本来就是同源接口，不需要再套一层 */
assert.match(view, /downloadUrl: src/, '本地照片：显示和下载是同一个同源地址')
/* 请假附件：公开静态路径，同源 */
assert.match(leave, /images=\{previewGroup\.map\(entry => \(\{ id: entry\.id, name: entry\.name, url: entry\.url \}\)\)\}/,
  '请假附件本来就同源，不用给 downloadUrl')
t('三方各给各的：教务走代理、本地直接用、请假附件同源')

// ④ 本地照片地址确实是同源接口
// 常量已改名 studentLocal → studentCloud（数据在云端），路由路径仍是 student-local。
assert.match(view, /const src = `\$\{CODEX_UI_API_ENDPOINTS\.studentCloud\}\?\$\{new URLSearchParams\(\{ mode: 'photo', path: row\.photo \?\? '' \}\)\}`/,
  '学生照片地址来自 studentCloud?mode=photo（同源）')
t('本地照片：由 Host 同源接口提供，所以保存能成功')

// ⑤ 待保存的 data URL 也能存（同源，fetch 直接可用）
assert.match(view, /images=\{\[\{ id: 'form-photo', name: formPhoto\.name, url: formPhoto\.src \}\]\}/,
  '待保存的照片走 data URL，本身同源')
t('待保存照片：data URL 本身同源，保存可用（未传 downloadUrl 时退回 url）')

console.log('\n✓ 保存到本地：灯箱不再写死业务接口，改由调用方给 downloadUrl —— 新增图片来源不用再改灯箱')
