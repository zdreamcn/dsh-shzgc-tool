/**
 * 失败明细 = **在老师上传的原文件上标色**（用户需求：一比一反馈）。
 *
 * 之前是前端从后端数据重新拼一份 Excel，问题一堆：
 *   · 列顺序和模板对不上
 *   · 地址字段（籍贯省/市/区）取不到值，一片空白
 *   · 行号对不上，老师说「第 10 行」不知道指哪个
 *
 * 现在改成后端用 openpyxl 打开原文件、标色、加说明 sheet、原样返回。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const t = (m: string): void => { console.log(`✓ ${m}`) }

const backend = readFileSync(
  new URL('../../shzgc-server/app/import_students.py', import.meta.url), 'utf8')
const api = readFileSync(
  new URL('../../shzgc-server/app/api/imports.py', import.meta.url), 'utf8')
const dialog = readFileSync(
  new URL('../src/client/ImportDialog.tsx', import.meta.url), 'utf8')

/* ── ① 后端：打开原文件、保存原文件 ── */
assert.match(backend, /load_workbook\(io\.BytesIO\(original\)\)/,
  'build_error_report 要打开**上传的原文件**')
assert.match(backend, /source\.save\(buffer\)/,
  '在原文件对象上保存（不是新建 workbook）')
t('后端：打开原文件 → 标色 → 保存')

/* ── ② 红字 + 黄底 ── */
assert.match(backend, /RED_FONT = Font\(color='FFC00000'\)/, '有红色字体定义')
assert.match(backend, /cell\.font = RED_FONT/, '出错的格子设红字')
assert.match(backend, /cell\.fill = ROW_WARN_FILL/, '整行黄底')
t('红字标出错格子 + 黄底标问题行')

/* ── ③ 说明放新 sheet，不动原表 ── */
assert.match(backend, /create_sheet\('错误说明', 0\)/,
  '说明放在新 sheet「错误说明」，插在最前面')
t('说明放新 sheet，原「学生数据」84 列不动')

/* ── ④ 表头字母从原文件读，不依赖外部传入 ── */
const reportBlock = backend.split('def build_error_report')[1]?.split('\ndef ')[0] ?? ''
assert.match(reportBlock, /header_letter\[plain\] = get_column_letter\(index\)/,
  '表头 → 列字母要从原文件自己读')
t('列字母从原文件读（外部不用传）')

/*
 * ── ④b 只保留失败行 ──────────────────────────────────────
 *
 * 需求：下载的失败明细**只含没导入成功的行**。
 *
 * 以前是全部保留、只把问题行标黄 —— 老师得从 200 行里自己翻出那 136 行，
 * 而且改完重新上传时，之前成功的那批又会被判「学号/身份证重复」。
 *
 * 两个必须遵守的细节，这里都断言住：
 *   ① **从下往上删**：openpyxl 的 delete_rows 不补偿下标，
 *      从上往下删会错位（删完第 3 行，下一个"第 4 行"其实已是原第 5 行）。
 *   ② **删在标色之前**：删完行号全变，先标色会把红字标到别的行上。
 */
assert.match(reportBlock, /ws\.delete_rows\(row_number, 1\)/, '要删掉成功导入的行')
assert.match(
  reportBlock,
  /for row_number in range\(ws\.max_row, 1, -1\)/,
  '必须从下往上删（delete_rows 不补偿下标）',
)
const deleteAt = reportBlock.indexOf('ws.delete_rows')
const fillAt = reportBlock.indexOf('cell.fill = ROW_WARN_FILL')
assert.ok(deleteAt > 0 && fillAt > 0 && deleteAt < fillAt,
  '删行必须在标色之前，否则红字/黄底会标到别的行上')
t('失败明细只留失败行：从下往上删，且删在标色之前')

/* 「错误说明」要同时给出原行号和本表行号（删过行，两者不一样） */
assert.match(reportBlock, /'原行号', '本表行号', '字段', '原因'/,
  '错误说明要有原行号与本表行号两列')
t('错误说明：原行号 + 本表行号，改完能直接定位')

/* ── ⑤ 接口：校验逻辑和 apply 一致 ── */
assert.match(api, /check_unique\(/,
  'error-report 也要查重（否则标出来的行号和 apply 对不上）')
assert.match(api, /if not errors:\s*\n\s*payload = build_payload/,
  '先看单行校验过了才查重（和 run_import 同样的顺序）')
assert.match(api, /build_error_report\(data, row_errors\)/,
  '调用新的两参数签名')
t('error-report 的校验顺序和 apply 一致')

/* ── ⑥ 前端：调后端接口，不在前端拼 Excel ── */
assert.match(dialog, /mode=import-error-report/, '前端调 error-report 接口')
assert.doesNotMatch(dialog, /buildXlsxBlob/,
  '前端不再自己拼 Excel（那是之前的老做法）')
t('前端走后端，不再自己拼 Excel')

/* ── ⑦ 下载的文件名带原文件名 ── */
assert.match(dialog, /const downloadName = `失败明细-\$\{file\.name\}`/,
  '文件名带原文件名，老师知道是哪个文件改出来的')
t('下载文件名：失败明细-原文件名.xlsx')

/* ── ⑧ 下载成功要有提示（不能点了没反应）── */
assert.match(dialog, /setNotice\(/, '下载成功要弹提示')
assert.match(dialog, /data-dcu-import-notice/, '提示要渲染出来')
assert.match(dialog, /blob\.size === 0/, '空文件要报错（不下 0 字节的文件）')
t('下载成功/失败都有提示')

/* ── ⑨ Host 转发必须用二进制 ── */
const hostSrc = readFileSync(
  new URL('../src/index.ts', import.meta.url), 'utf8')
const forward = hostSrc.split('async function forwardJsonUpload')[1]
  ?.split('\nasync function ')[0] ?? ''
/* 去掉注释再检查（注释里提到 text() 是解释「为什么不用」） */
const forwardCode = forward.replace(/\/\*[\s\S]*?\*\//g, '')
assert.match(forwardCode, /upstream\.arrayBuffer\(\)/,
  'Host 转发要用 arrayBuffer 读字节')
assert.doesNotMatch(forwardCode, /upstream\.text\(\)/,
  '不能用 text()（会把 xlsx 二进制当 UTF-8 解码 → 文件损坏）')
t('Host 转发用二进制（xlsx 不会损坏）')

console.log('\n✓ 失败明细：在原文件上标色（红字 + 黄底 + 错误说明 sheet）')
