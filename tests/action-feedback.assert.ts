/**
 * 操作反馈：每个按钮都要有明确的成功/失败提示。
 *
 * 需求：「新增 / 下载导入模板 / 通过 Excel 批量导入 / 批量导入个人照片 /
 *        刷新 / 批量导出 —— 成功失败都要弹 Toast」+「点删除要弹确认框」。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const t = (m: string): void => { console.log(`✓ ${m}`) }

const view = readFileSync(
  new URL('../src/client/StudentProfileView.tsx', import.meta.url), 'utf8')
const toast = readFileSync(
  new URL('../src/client/Toast.tsx', import.meta.url), 'utf8')
const del = readFileSync(
  new URL('../src/client/DeleteStudentDialog.tsx', import.meta.url), 'utf8')
const exportDialog = readFileSync(
  new URL('../src/client/ExportDialog.tsx', import.meta.url), 'utf8')
const accountActions = readFileSync(
  new URL('../src/client/account-actions.ts', import.meta.url), 'utf8')
const clientIndex = readFileSync(
  new URL('../src/client/index.ts', import.meta.url), 'utf8')

// ── ① 删除要有确认框 ────────────────────────────────────
assert.match(view, /setPendingDelete\(student\)/,
  '点删除先记下要删的学生（弹确认框），不能直接删')
assert.match(view, /<DeleteStudentDialog/, '渲染确认框')
assert.match(del, /不可恢复/, '文案要写明不可恢复')
assert.match(del, /照片文件也会一并删除/, '要提醒照片也会删')
assert.match(del, /data-dcu-delete-cancel/, '有取消按钮')
assert.match(del, /data-dcu-delete-confirm/, '有删除按钮')
t('删除：弹确认框 + 写明不可恢复 + 照片一并删除')

// ── ② Toast 支持四种语气和时长 ──────────────────────────
assert.match(toast, /export type ToastTone = 'success' \| 'error' \| 'info' \| 'loading'/,
  'Toast 要有 loading 语气（进度提示不自动消失）')
assert.match(toast, /const DURATION: Record<ToastTone, number>/, '按语气给不同时长')
assert.match(toast, /error: 5000/, '失败停留 5 秒（够看完错误信息）')
assert.match(toast, /loading: 0/, 'loading 不自动消失')
assert.match(toast, /hide: \(\) => setCurrent\(undefined\)/, '提供 hide()')
t('Toast：四种语气 + 失败 5 秒 + loading 常驻 + hide()')

// ── ③ 各项操作都有 Toast ────────────────────────────────
const checks: [string, RegExp, string][] = [
  ['新增/保存', /toast\.show\(t\('student\.toast\.saved'\)/, '保存成功'],
  ['保存失败', /toast\.show\(cause instanceof Error \? cause\.message : '保存失败。', 'error'\)/, '保存失败'],
  ['删除成功', /toast\.show\(t\('student\.removed'\)/, '删除成功'],
  ['删除失败', /toast\.show\(cause instanceof Error \? cause\.message : '删除失败。', 'error'\)/, '删除失败'],
  // 模板现在在本地生成，文件名由 Host 返回（可能是「学生数据导入模板.xlsx」）
  ['下载模板', /已下载「/, '下载模板成功'],
  ['刷新', /toast\.show\(`查到 \$\{next\.length\} 条`/, '查询显示条数'],
  ['照片上传', /照片上传完成：成功 \$\{data\.saved\} 张/, '照片上传结果'],
  ['照片失败', /没有照片导入成功/, '照片全部失败'],
  ['导出', /已导出「\$\{info\.filename\}」/, '导出文件名'],
]
for (const [label, pattern] of checks) {
  assert.match(view, pattern, `${label} 要弹 Toast`)
}
t(`9 项操作反馈齐全：${checks.map(c => c[0]).join(' / ')}`)

// ── ④ 查询区分手动/自动 ────────────────────────────────
/*
 * 原来是「刷新 reload(manual)」，现在改成「搜索 search(manual)」——
 * 因为**进页面不再拉全部学生**（服务器压力），
 * 老师选班级/填条件后点「搜索」才查。
 */
assert.match(view, /const search = useCallback\(async \(manual = false\)/,
  'search 要能区分手动/自动')
assert.match(view, /if \(manual\) toast\.show/, '只有手动搜索才弹 Toast')
assert.match(view, /void search\(true\)/, '搜索按钮传 true')
// 进页面只拉元数据，不拉学生
assert.match(view, /void loadMeta\(\)/, '进页面只加载元数据')
assert.doesNotMatch(view, /Promise\.all\(\[\s*\n\s*fetchLocalStudentFields\(\),\s*fetchLocalStudents\(\)/,
  '进页面不得同时拉学生列表 —— 那正是要避免的负载')
t('查询：手动弹 Toast，自动不弹；进页面只拉元数据不拉学生')

// ── ⑤ 进度提示 ──────────────────────────────────────────
assert.match(view, /toast\.show\(`正在上传 \$\{files\.length\} 张照片…`, 'loading'\)/,
  '照片上传要有进度提示')
t('照片上传：先弹进度，完成换成结果')

// ── ⑥ 导出改成 fetch（能知道成功/失败/大小）─────────────
/*
 * 导出改成**本地生成**了。
 *
 * 原来：`fetch(url)` 拿 Blob → 检查 `blob.size === 0` →
 *       从 `content-disposition` 取文件名 → `<a download>` 触发下载。
 *
 * 现在：`fetch('/export-local')` → 后端（Host）在本机生成 xlsx 并写盘 →
 *       返回文件路径 → 界面提示「已存到 xxx」。
 *
 * 共同点：**都用 fetch 而不是 `<a download>`** —— 那样拿不到成功/失败。
 */
assert.match(exportDialog, /await fetch\(/, '导出用 fetch（<a download> 拿不到结果）')
assert.match(exportDialog, /export-local/, '导出走本地接口')
assert.match(exportDialog, /data\.error/, '失败要把后端的错误显示出来')
assert.match(exportDialog, /savedPath|data\.path/, '成功后要能拿到保存路径')
t('导出：走本地生成，成功/失败都有明确反馈')

/*
 * 照片必须是**可选项**且默认导出（用户需求）。
 *
 * 照片存在云端，勾了要先把图片拉下来再打包（200 个学生约 40 MB），
 * 所以做成开关；默认带上（老师最常要「数据 + 照片」一起走）。
 * 这里锁三条：
 *   ① 有独立的「照片」复选框，位置在「全选」条下面、字段列表上面
 *   ② 初始值 false（默认不选，用户需求）
 *   ③ 传给后端的是这个状态，不是硬编码
 */
assert.match(exportDialog, /data-dcu-export-photos/, '导出框要有独立的「照片」复选框')
assert.match(exportDialog, /includePhotos[\s\S]{0,80}useState\(false\)|useState\(false\)[\s\S]{0,200}includePhotos/,
  '照片默认不选（useState(false)）')
assert.match(exportDialog, /dcu-expdlg-bar[\s\S]*dcu-export-photo-group[\s\S]*dcu-expdlg-body/,
  '照片开关要在「全选」条下面、字段列表上面')
assert.doesNotMatch(exportDialog, /includePhotos:\s*true,/,
  '照片不能硬编码为 true（要跟着复选框走）')
assert.match(exportDialog, /includePhotos,/, '导出时要把复选框状态传给后端')
t('导出：照片是可选字段，默认不选，开关在全选下面')

/*
 * 「设置 / 意见反馈 / 登录」这个菜单是宿主 ui-settings-account 渲染的，
 * 插件没有注册入口。用户要求去掉「意见反馈」—— 只能等菜单弹出后
 * 把那一项藏起来（和改 hero 文案同一套 DOM 做法）。
 *
 * 这里锁三条：
 *   ① 有 hideAccountMenuItem 且按文案匹配（宿主会给设置项加 Ctrl+, 后缀）
 *   ② 插件里注册了藏 contact
 *   ③ 不再自己画一排账号按钮（那套已经废弃）
 */
assert.match(accountActions, /export function hideAccountMenuItem/,
  '要能藏掉宿主账号菜单项')
assert.match(accountActions, /\[role="menu"\].*button\[role="menuitem"\]/,
  '按 role=menuitem 找菜单项')
assert.match(clientIndex, /hideAccountMenuItem\('contact'\)/,
  '插件里要注册藏掉「意见反馈」')
assert.doesNotMatch(clientIndex, /AccountActionsRow/,
  '不要自己再画一排账号按钮（改由宿主提供）')
t('账号菜单：去掉「意见反馈」这一项')

// ── ⑦ 失败提示保留细节 ──────────────────────────────────
assert.match(view, /toast\.show\(message, 'error'\)/,
  '失败提示要带具体原因（不是笼统的「操作失败」）')
t('失败提示带具体原因')

console.log('\n✓ 操作反馈：删除确认框 + 7 项操作全程 Toast + 进度提示')
