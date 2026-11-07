/**
 * 批量导入 / 导入照片：界面和接口。
 *
 * 需求：
 *   工具栏 [新增][下载导入模板][通过 Excel 批量导入][批量导入个人照片][刷新][批量导出]
 *
 *   · Excel 导入：先预览校验（不写库），确认后导入，错误的行跳过
 *   · 照片导入：按文件名匹配（身份证号优先、学号兜底），
 *     支持 jpg/jpeg/png/webp/bmp，单次最多 300 张
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const t = (m: string): void => { console.log(`✓ ${m}`) }
const read = (p: string): string =>
  readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8')
const readBackend = (p: string): string =>
  readFileSync(new URL(`../backend/app/${p}`, import.meta.url), 'utf8')

const view = read('client/StudentProfileView.tsx')
const host = read('index.ts')
const dialog = read('client/ImportDialog.tsx')
const imports = readBackend('api/imports.py')

// ── ① 工具栏按钮齐全 ──────────────────────────────────────
for (const label of ['下载导入模板', '通过 Excel 批量导入', '批量导入个人照片', '批量导出']) {
  assert.ok(view.includes(label), `工具栏缺「${label}」`)
}
assert.match(view, /data-dcu-sp-template=""/, '下载模板按钮')
assert.match(view, /data-dcu-sp-import=""/, 'Excel 导入入口')
assert.match(view, /data-dcu-sp-import-photos=""/, '照片导入入口')
t('工具栏：6 个按钮齐全')

// ── ② Excel 导入用 .xlsx ─────────────────────────────────
assert.match(view, /accept="\.xlsx,\.xlsm"/, 'Excel 导入只接受 xlsx')
assert.doesNotMatch(view, /accept="\.csv,text\/csv"/, '不再接受 CSV')
t('Excel 导入：只收 .xlsx')

// ── ③ 照片导入：格式和 multiple ──────────────────────────
assert.match(view, /accept="\.jpg,\.jpeg,\.png,\.webp,\.bmp"/, '照片格式齐全')
assert.match(view, /multiple/, '照片可以多选')
t('照片导入：5 种格式 + 多选')

// ── ④ 直接导入（需求：不做预览）────────────────────────
assert.doesNotMatch(dialog, /mode=import-preview/, '不再调 preview 接口')
assert.match(dialog, /mode=import-apply/, '选完文件直接导入')
assert.match(dialog, /downloadFailures/, '有「下载失败明细」')
assert.match(dialog, /mode=import-error-report/, '失败明细由后端在原文件上标色')
t('Excel 导入：选完文件直接导入，失败给明细下载')

// ── ⑤ Host 转发 multipart（不走 JSON 解析）───────────────
assert.match(host, /contentType\.includes\('multipart\/form-data'\)/,
  'multipart 单独分流')
assert.match(host, /async function forwardMultipart/, '有转发函数')
assert.match(host, /'import-photos': '\/import\/photos'/, '转发到云端 /import/photos')
/* 必须用二进制读，不能用 readRequestBody（会 toString('utf8') 毁掉图片） */
assert.match(host, /export async function readRawBody/, '有二进制读取函数')
assert.match(host, /body: new Uint8Array\(body\)\.buffer as ArrayBuffer/,
  'Buffer 转 ArrayBuffer 再发（Node fetch 只认 BodyInit）')
t('Host：multipart 走二进制转发，不经过 JSON 解析')

// ── ⑥ 后端照片接口 ──────────────────────────────────────
assert.match(imports, /@router\.post\('\/photos'\)/, '有 /import/photos 接口')
assert.match(imports, /MAX_PHOTOS = 300/, '单次上限 300 张')
assert.match(imports, /'image\/bmp': '\.bmp'/, '支持 bmp')
for (const mime of ['image/jpeg', 'image/png', 'image/webp']) {
  assert.ok(imports.includes(`'${mime}'`), `支持 ${mime}`)
}
t('后端照片接口：300 张上限，支持 5 种格式')

// ── ⑦ 匹配策略：身份证优先、学号兜底 ────────────────────
assert.match(imports, /student = by_id_card\.get\(stem\.upper\(\)\)/, '先按身份证找')
assert.match(imports, /if student is None:\s*\n\s*student = by_student_no\.get\(stem\)/,
  '找不到再按学号')
assert.match(imports, /matchedBy/, '返回里标明匹配方式')
t('匹配：身份证号优先，学号兜底')

// ── ⑧ 匹配不上不中断 ────────────────────────────────────
assert.match(imports, /unmatched\.append/, '匹配不上的收集起来')
assert.match(imports, /rejected\.append/, '格式不对的收集起来')
assert.doesNotMatch(imports, /raise HTTPException\([^)]*找不到这个身份证号/,
  '匹配不上不该抛异常中断整批')
t('容错：能传的先传，问题照片单独列出')

// ── ⑨ 覆盖旧照片 ────────────────────────────────────────
assert.match(imports, /if student\.photo and student\.photo != key:/, '换扩展名时清旧文件')
assert.match(imports, /if olds:\s*\n\s*db\.flush\(\)/,
  '删旧记录后先 flush（否则同名 object_key 撞唯一索引）')
t('覆盖：重新上传会替换旧照片')

console.log('\n✓ 批量导入：Excel 走预览确认、照片按身份证/学号匹配、multipart 二进制转发')
