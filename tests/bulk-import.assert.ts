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
  readFileSync(new URL(`../../shzgc-server/app/${p}`, import.meta.url), 'utf8')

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

/*
 * ── ④b 部分成功时**不能**把失败明细一起关掉 ──────────────
 *
 * 用户反馈：第一次导入「成功 64 / 失败 136」，弹窗直接没了，看不到哪些行错了；
 * 第二次（全部失败，因为都重复了）反而弹出了失败窗口。
 *
 * 原因就是这个条件：`if (data.success > 0) onDone(...)` —— 调用方收到就关框。
 * 部分成功时 success>0 所以关框；全部失败时 success=0 所以不回调、框反而留着。
 * 两个结果正好相反。
 *
 * 现在要求：**回调必须带上 keepOpen，且由 failed 决定**。
 */
assert.match(
  dialog,
  /onDone\(data, \{ keepOpen: data\.failed > 0 \}\)/,
  '回调要带 keepOpen，且由 failed 决定（不能只看 success）',
)
assert.match(
  dialog,
  /onDone: \(result: ApplyResult, options: \{ keepOpen: boolean \}\) => void/,
  'onDone 的类型要声明 keepOpen',
)
/*
 * 反向断言要看**代码**，不能误伤注释 —— 注释里引用了旧写法作说明，
 * 直接对整份文件 doesNotMatch 会假失败（这里踩过）。
 * 做法：把整行注释剔掉再查。
 */
const dialogCode = dialog
  .split('\n')
  .filter(line => !/^\s*(\/\/|\*|\/\*)/.test(line))
  .join('\n')
assert.doesNotMatch(
  dialogCode,
  /if \(data\.success > 0\) onDone\(/,
  '不能再写成「只要有成功就回调」（这正是关框关掉明细的原因）',
)
assert.match(
  view,
  /if \(!options\.keepOpen\) setExcelFile\(undefined\)/,
  '有失败行时不能关掉导入弹窗',
)
t('部分成功：有失败行就保留弹窗，失败明细能看能下载')

/*
 * ── ④c 导入方式：全自动，不让人选 ────────────────────────
 *
 * 曾经做成「仅新增 / 新增并更新」两个单选。实际用下来两个问题：
 *   · 老师的工作流是「导出 → 改 → 整张传回」，每次都要重新想"这次选哪个"
 *   · 更糟的是「仅新增」在整张传回时会把已导入的 168 条全判成重复，
 *     老师以为系统坏了
 *
 * 现在系统按身份证号自动判断，界面不给选择：
 *   不存在        → 新增
 *   有且内容变了  → 更新（整行覆盖）
 *   有但一模一样  → 跳过，不写库（原样重传不会产生任何改动）
 */
assert.doesNotMatch(dialog, /<input type="radio"/, '不能再让用户选导入方式')
assert.match(dialog, /data-dcu-import-intro=""/, '开始前要说明系统会怎么判断')
assert.match(dialog, /data-dcu-import-start=""/, '要有「开始导入」按钮')
/*
 * 预演改成**本地**跑了，不再传 `dryRun` 给后端。
 *
 * 原来：选文件 → base64 上传 → 后端 dryRun 跑一遍再回滚 → 返回统计。
 * 现在：选文件 → 插件本地读 Excel + 校验（50ms）→ 老师看结果 → 确认才上传。
 *
 * 好处：即时反馈、同一个文件只传一次、原始 Excel 不出本机。
 * 写库仍然在后端（唯一性、班级权限、事务都需要全局视角）。
 */
assert.match(dialog, /import-preview/, '预演要走本地接口')
assert.doesNotMatch(dialog, /dryRun: asPreview/, '预演不再传 dryRun 给后端')
assert.match(dialog, /dryRun: false/, '只有正式导入才上传，且明确不是预演')
assert.match(dialog, /data-dcu-import-preview=""/, '要有预演面板')
assert.match(dialog, /data-dcu-import-confirm=""/, '预演后要有「确认导入」按钮')
// 变更明细：只有数字看不出"改了什么"
assert.match(dialog, /data-dcu-import-changes=""/, '要能展开看改了哪些字段')
assert.match(dialog, /dcu-impdlg-change-old/, '要显示变更前的值')
assert.match(dialog, /（清空）/, '清空字段要醒目标出')
// 预演阶段不能同时出现「关闭」那排按钮，否则会和「确认导入」混在一起
assert.match(dialog, /\{started && preview === undefined && <div className="dcu-impdlg-actions">/,
  '预演阶段要独占按钮区；未开始时底部也不显示按钮')
// 不能一打开就自动跑
assert.doesNotMatch(
  dialog.split('\n').filter(line => !/^\s*(\/\/|\*|\/\*)/.test(line)).join('\n'),
  /useEffect\(\(\) => \{[^}]*void doApply\(\)/,
  '不能再用 effect 自动开始导入',
)
// 风险提示必须写明"留空的格子会被清空"
assert.match(dialog, /留空的格子会被清空/, '必须明确提示整行覆盖的后果')
t('导入方式：全自动（按身份证号判断），先预演再确认，能看字段级变更')

/* 后端：默认 auto，且「内容完全相同就跳过」 */
const importSrc = readFileSync(
  new URL('../../shzgc-server/app/import_students.py', import.meta.url), 'utf8')
assert.match(importSrc, /mode: str = 'auto'/, '后端默认 auto 模式')
assert.match(importSrc, /if changes:/, '有变化才写库')
assert.match(importSrc, /result\.unchanged \+= 1/, '没变化计入 unchanged，不算失败')
assert.match(importSrc, /updated_rows\.append/, '要记录字段级变更明细')
t('后端：auto 模式 + 无变化跳过 + 变更明细')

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
