/**
 * 弹框样式必须只有一处定义。
 *
 * ## 背景
 *
 * 用户发现「学生资料」和「请假审批」弹出的**同一个**易班登录框，UI 不一样。
 *
 * 查明原因：CSS 是全局生效的，而 `.dcu-exp-*` / `.dcu-yiban-*` 被各页面
 * 各自定义过：
 *
 * | class | 定义在哪 | 差异 |
 * |---|---|---|
 * | `.dcu-exp-mask` / `.dcu-exp-panel` / `.dcu-exp-head` / `.dcu-exp-close` | `BatchExportDialog` 与 `StudentProfileView` 各一份 | z-index 80 vs 1200、圆角 12px vs 14px |
 * | `.dcu-yiban-*`（登录框专用） | **只在** `LeaveApprovalView` | 学生资料页完全没定义 |
 *
 * 于是同一个组件：
 *   - 请假审批里打开 → 宽 460px（`.dcu-yiban-panel` 生效）
 *   - 学生资料里打开 → 宽 720px、圆角 14px，且缺一半样式
 *
 * ## 约定
 *
 * - 骨架样式只在 `dialog-style.ts` 定义一次
 * - **弹框组件自己引入**（不依赖「碰巧挂载了哪个页面」）
 * - 页面里不得再重复定义这些 class
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const t = (m: string): void => { console.log(`✓ ${m}`) }
const read = (p: string): string =>
  readFileSync(new URL(`../src/client/${p}`, import.meta.url), 'utf8')

const shared = read('dialog-style.ts')

// dialog-style 里要有骨架和登录框两套
assert.match(shared, /export const DIALOG_SHARED_STYLE/, '要有共用弹框骨架')
assert.match(shared, /export const YIBAN_LOGIN_STYLE/, '要有易班登录框样式')
for (const cls of ['.dcu-exp-mask', '.dcu-exp-panel', '.dcu-exp-head', '.dcu-exp-close',
  '.dcu-yiban-panel', '.dcu-yiban-body', '.dcu-yiban-captcha']) {
  assert.ok(shared.includes(cls + '{'), `dialog-style 要定义 ${cls}`)
}
t('dialog-style：骨架与登录框样式集中在一处')

/*
 * 弹框组件要自带样式。
 *
 * 这一条是关键：如果只把样式放进共享文件、却仍靠宿主页面引用，
 * 那么「从哪个页面打开」依旧决定外观。
 */
const login = read('YibanLoginDialog.tsx')
assert.match(login, /import \{ DIALOG_SHARED_STYLE, YIBAN_LOGIN_STYLE \}/, '登录框要引入共享样式')
assert.match(login, /<style>\{DIALOG_SHARED_STYLE\}\{YIBAN_LOGIN_STYLE\}<\/style>/, '登录框要自己注入样式')
t('YibanLoginDialog：自带样式，不依赖宿主页面')

// 页面里不得再重复定义
const pages = ['StudentProfileView.tsx', 'LeaveApprovalView.tsx', 'BatchExportDialog.tsx'] as const
for (const file of pages) {
  const src = read(file)
  for (const cls of ['.dcu-exp-mask', '.dcu-exp-panel', '.dcu-exp-head', '.dcu-yiban-panel',
    '.dcu-yiban-body', '.dcu-yiban-captcha']) {
    // 允许针对性的覆盖（如 .dcu-leave-lightbox .dcu-exp-close），但不允许裸定义
    const bare = new RegExp(`^\\${cls}\\{`, 'm')
    assert.doesNotMatch(src, bare, `${file} 不得再裸定义 ${cls}（会导致同组件不同样）`)
  }
}
t('页面：不再重复定义弹框骨架样式')

// 导出框也走共享骨架
const exportSrc = read('BatchExportDialog.tsx')
assert.match(exportSrc, /export const EXPORT_STYLE = DIALOG_SHARED_STYLE \+/, '导出框样式要拼上共享骨架')
t('导出框：与登录框共用同一套骨架')

console.log('\n✓ 弹框样式：只有一处定义，组件自带，页面不重复')
