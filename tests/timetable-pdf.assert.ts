/**
 * 课表导出 PDF 的断言。
 *
 * 覆盖三块：
 *   1. 打印 HTML 的结构（彩色、页眉页脚、无课标注、转义）
 *   2. 文件命名与 Host 侧路径/文件名清洗
 *   3. 真实生成一份 PDF，验证 Chrome/Edge 探测与落盘链路
 *
 * 第 3 项会真的调浏览器；机器上没有 Chrome/Edge 时跳过而不是失败，
 * 因为那属于「用户环境没有」，不是代码错。
 */
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  buildPrintHtml, exportFileName, type PrintSheet,
} from '../src/client/timetable-print.ts'
import { buildTimetable } from '../src/client/timetable-data.ts'
import { mergedJob, sheetToJob } from '../src/client/timetable-export.ts'
import {
  PdfBrowserMissingError, exportTimetablePdfs, findPdfBrowser, normalizeTargetDirectory, sanitizeFileName,
} from '../src/timetable-pdf.ts'

const t = (message: string): void => { console.log(`✓ ${message}`) }

function sheetOf(overrides: Partial<PrintSheet> = {}): PrintSheet {
  return {
    kind: '教师课表',
    subject: '张梦翔',
    scope: '信息工程学院',
    term: '2026-2027 第1学期',
    timetable: buildTimetable([
      { weekday: 1, section: 1, course: 'Linux操作系统', room: '机房301', weeks: '1-18周', classes: '计科2301', teacher: '张梦翔' },
      { weekday: 3, section: 2, course: '计算机网络基础', room: '教学楼201', weeks: '1-18周', classes: '计科2302', teacher: '张梦翔' },
    ]),
    ...overrides,
  }
}

// ---- 打印 HTML ----
{
  const html = buildPrintHtml([sheetOf()], '2026-10-25 16:00')
  assert.match(html, /<!doctype html>/i, '必须是完整 HTML 文档')
  assert.match(html, /charset="utf-8"/i, '必须声明 UTF-8，否则中文乱码')
  assert.match(html, /@page\{size:A4 landscape/, '必须用 A4 横向，7 列才放得下')
  assert.match(html, /print-color-adjust:exact/, '必须强制输出背景色，否则配色丢失')
  assert.match(html, /教师课表 · 张梦翔/, '页眉必须带课表类型与对象名')
  assert.match(html, /2026-2027 第1学期/, '页眉必须带学年学期')
  assert.match(html, /信息工程学院/, '页眉必须带学院/楼宇说明')
  assert.match(html, /石河子工程职业技术学院/, '页眉必须带学校名')
  assert.match(html, /导出时间 2026-10-25 16:00/, '页眉必须带导出时间')
  // 彩色：每门课下发自己的 CSS 变量
  const colors = [...html.matchAll(/--bg:(#[0-9a-f]{6});--bar:(#[0-9a-f]{6})/g)]
  assert.equal(colors.length, 2, `两门课必须各自下发配色，实际 ${colors.length} 组`)
  assert.notEqual(colors[0]![1], colors[1]![1], '两门课的底色必须不同')
  // 表格结构：7 天 + 10 节
  assert.equal((html.match(/class="day"/g) ?? []).length, 7, '必须有 7 个星期表头')
  assert.equal((html.match(/class="slot"/g) ?? []).length, 10, '必须有 10 个节次格')
  t('打印 HTML：结构、页眉、彩色配色与 UTF-8 均正确')
}

// ---- 自适应缩放：一页放得下，且绝不裁字 ----
{
  /*
   * 排版方案演进过两次，这里锁死当前（也是正确）的约束：
   *
   * 1) 最初用 min-height → 满课时行被文字撑高，PDF 变两页；
   * 2) 改成固定行高 + overflow:hidden → 一页了，但文字被裁掉（线上反馈）；
   * 3) 现在用「内容自然撑高 + 整块 transform 等比缩小」→
   *    既保证一页，又保证一个字都不丢。
   *
   * 因此绝不能出现 overflow:hidden / line-clamp / nowrap 这类裁字规则。
   */
  const html = buildPrintHtml([sheetOf()], '2026-10-25')
  assert.match(html, /data-fit-done/, '必须注入自适应缩放脚本')
  assert.match(html, /AVAIL_H/, '脚本必须按可用高度计算缩放')
  assert.match(html, /transform = 'scale\('/, '必须用 transform 等比缩小，而不是裁内容')
  // 反例：任何裁字规则都会导致打印件信息缺失
  assert.doesNotMatch(html, /-webkit-line-clamp/, '不得用 line-clamp 截断课程名')
  assert.doesNotMatch(html, /\.cell\{[^}]*overflow:hidden/, '课程格不得 overflow:hidden，否则会裁字')
  assert.doesNotMatch(html, /\.meta\{[^}]*white-space:nowrap/, '元信息不得 nowrap 省略')
  assert.doesNotMatch(html, /\.meta\{[^}]*text-overflow:ellipsis/, '元信息不得用省略号截断')
  assert.doesNotMatch(html, /\.course\{[^}]*overflow:hidden/, '课程名不得裁剪')
  // 行高必须大于字号，否则多行会粘在一起看不清
  assert.match(html, /\.meta\{font-size:8\.5px;line-height:1\.4/, '元信息行高必须留出行距')

  // 满课：70 个格子都必须有内容，且仍然只有 10 行
  const dense: { weekday: number; section: number; course: string; room: string; weeks: string; classes: string; teacher?: string }[] = []
  for (let day = 1; day <= 7; day += 1) {
    for (let section = 1; section <= 10; section += 1) {
      dense.push({ weekday: day, section, course: '课程名称较长的一门课', room: '教学楼101', weeks: '1-18周', classes: '计科2301班', teacher: '张梦翔' })
    }
  }
  const denseHtml = buildPrintHtml([sheetOf({ timetable: buildTimetable(dense) })], '2026-10-25')
  assert.equal((denseHtml.match(/class="cell" data-empty="false"/g) ?? []).length, 70, '满课必须有 70 个有课格')
  assert.equal((denseHtml.match(/class="slot"/g) ?? []).length, 10, '满课仍然只有 10 行')
  t('自适应缩放：一页放得下且不裁字（无 line-clamp / nowrap / overflow:hidden）')
}

// ---- 无课标注 ----
{
  const html = buildPrintHtml([sheetOf({ timetable: {} })], '2026-10-25')
  assert.match(html, /本学年无课/, '空课表必须标注「本学年无课」')
  assert.match(html, /class="empty-note"/, '标注必须有独立样式节点')
  t('无课标注：空课表输出「本学年无课」')
}

// ---- 转义：课程名含特殊字符不能破坏结构 ----
{
  const nasty = buildPrintHtml([sheetOf({
    subject: '<script>alert(1)</script>',
    timetable: buildTimetable([
      { weekday: 1, section: 1, course: 'A&B <C>', room: '"quoted"', weeks: '1-8周', classes: '班' },
    ]),
  })], '2026-10-25')
  assert.doesNotMatch(nasty, /<script>alert\(1\)<\/script>/, '对象名必须被转义')
  assert.match(nasty, /&lt;script&gt;/, '尖括号必须转成实体')
  assert.match(nasty, /A&amp;B &lt;C&gt;/, '课程名必须被转义')
  assert.doesNotMatch(nasty, /<C>/, '不得输出未转义的尖括号')
  t('HTML 转义：对象名与课程名中的特殊字符不会破坏结构')
}

// ---- 多页：每张一页 + 页码 ----
{
  const html = buildPrintHtml([sheetOf(), sheetOf({ subject: '李四' }), sheetOf({ subject: '王五' })], '2026-10-25')
  assert.equal((html.match(/class="sheet"/g) ?? []).length, 3, '三张课表必须是三个分页块')
  assert.match(html, /第 1 \/ 3 页/, '必须标页码')
  assert.match(html, /第 3 \/ 3 页/, '最后一页页码必须正确')
  assert.match(html, /page-break-after:always/, '必须声明分页')
  t('多页：每张课表独占一页并标注页码')
}

// ---- 文件命名 ----
{
  const date = new Date(2026, 9, 25, 16, 30)
  const name = exportFileName(sheetOf(), date)
  assert.equal(name, '教师课表-张梦翔-2026-2027第1学期-20261025', `命名规则不符：${name}`)
  assert.match(name, /20261025$/, '必须以 YYYYMMDD 日期结尾，便于按名排序')
  assert.doesNotMatch(name, /[\\/:*?"<>|]/, '文件名不得含 Windows 非法字符')
  t('文件命名：类型-对象-学期-日期')
}

// ---- 文件名清洗 ----
{
  assert.equal(sanitizeFileName('a/b\\c:d*e?f"g<h>i|j'), 'a_b_c_d_e_f_g_h_i_j', '非法字符必须替换为下划线')
  assert.equal(sanitizeFileName('  正常名字  '), '正常名字', '首尾空白必须去掉')
  assert.equal(sanitizeFileName(''), '课表', '空名必须有兜底')
  assert.equal(sanitizeFileName('...'), '课表', '全是点的名字必须兜底')
  assert.ok(sanitizeFileName('长'.repeat(300)).length <= 120, '超长名必须截断')
  t('文件名清洗：非法字符、空名、超长均处理')
}

// ---- 导出目录校验：必须绝对路径且存在 ----
{
  assert.throws(() => normalizeTargetDirectory(''), /未指定导出目录/, '空目录必须拒绝')
  assert.throws(() => normalizeTargetDirectory('relative/dir'), /绝对路径/, '相对路径必须拒绝')
  assert.throws(() => normalizeTargetDirectory(join(tmpdir(), 'definitely-not-exists-xyz')), /不存在/, '不存在的目录必须拒绝')
  const real = normalizeTargetDirectory(tmpdir())
  assert.ok(existsSync(real), '存在的绝对路径必须通过')
  t('导出目录：拒绝空值、相对路径与不存在的目录')
}

// ---- 真实生成一份 PDF ----
{
  const browser = findPdfBrowser()
  if (browser === undefined) {
    console.log('… 跳过真实 PDF 生成：本机未找到 Chrome/Edge')
  } else {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-pdf-assert-'))
    try {
      const html = buildPrintHtml([sheetOf()], '2026-10-25 16:00')
      const result = await exportTimetablePdfs([{ name: '教师课表-张梦翔-测试', html }], dir)
      assert.equal(result.failures.length, 0, `不应有失败：${JSON.stringify(result.failures)}`)
      assert.equal(result.files.length, 1, '必须生成一个 PDF')
      const file = result.files[0]!
      assert.ok(existsSync(file), `PDF 必须存在：${file}`)
      assert.match(file, /教师课表-张梦翔-测试\.pdf$/, '文件名必须按规则')
      const bytes = readFileSync(file)
      assert.ok(bytes.length > 2000, `PDF 太小，可能生成失败：${bytes.length} 字节`)
      assert.equal(bytes.subarray(0, 5).toString('latin1'), '%PDF-', '必须是合法 PDF 头')
      // 同名再导一次不能覆盖：应追加序号
      const again = await exportTimetablePdfs([{ name: '教师课表-张梦翔-测试', html }], dir)
      assert.equal(again.files.length, 1)
      assert.notEqual(again.files[0], file, '同名文件不得覆盖，必须追加序号')
      assert.match(again.files[0]!, /\(2\)\.pdf$/, '重名必须追加 (2)')
      t(`真实 PDF：浏览器 ${browser.split('\\').pop()} 生成成功（${bytes.length} 字节），重名自动加序号`)

      /*
       * 页数回归：单张课表必须只有 1 页。
       * 用 /Type /Page（不含 /Pages）计数，并同时看 /Count，
       * 满课是最容易溢出的情况，所以专门测它。
       */
      const countPages = (pdfBytes: Buffer): number => {
        const text = pdfBytes.toString('latin1')
        const matches = text.match(/\/Count\s+(\d+)/g) ?? []
        const counts = matches.map(item => Number(/(\d+)/.exec(item)![1]))
        return counts.length > 0 ? Math.max(...counts) : (text.match(/\/Type\s*\/Page[^s]/g) ?? []).length
      }
      assert.equal(countPages(bytes), 1, `单张课表必须只有 1 页，实际 ${countPages(bytes)} 页`)

      const denseCells: { weekday: number; section: number; course: string; room: string; weeks: string; classes: string; teacher?: string }[] = []
      for (let day = 1; day <= 7; day += 1) {
        for (let section = 1; section <= 10; section += 1) {
          denseCells.push({ weekday: day, section, course: '课程名称较长的一门课', room: '教学楼101', weeks: '1-18周', classes: '计科2301班', teacher: '张梦翔' })
        }
      }
      const denseHtml = buildPrintHtml([sheetOf({ timetable: buildTimetable(denseCells) })], '2026-10-25 16:00')
      const denseResult = await exportTimetablePdfs([{ name: '满课单页测试', html: denseHtml }], dir)
      assert.equal(denseResult.files.length, 1, '满课也必须生成成功')
      const densePages = countPages(readFileSync(denseResult.files[0]!))
      assert.equal(densePages, 1, `满课（70 格）也必须只有 1 页，实际 ${densePages} 页`)
      t('页数：单张与满课（70 格）都只有 1 页')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
}

// ---- 合并 / 分别导出：文件数与页数必须符合两种模式 ----
{
  const sheets = ['张梦翔', '李四', '王五'].map(name => sheetOf({ subject: name }))
  const date = new Date(2026, 9, 25, 16, 0)

  // 合并模式：一个 job，内含全部课表
  const merged = mergedJob(sheets, date)
  assert.match(merged.name, /教师课表-全部3份/, `合并文件名必须带「全部N份」：${merged.name}`)
  assert.equal((merged.html.match(/class="sheet"/g) ?? []).length, 3, '合并 HTML 必须含 3 个分页块')
  assert.match(merged.html, /第 1 \/ 3 页/, '合并时必须标页码')

  // 分别模式：三个 job
  const jobs = sheets.map(sheet => sheetToJob(sheet, date))
  assert.equal(jobs.length, 3, '分别模式必须每张课表一个 job')
  assert.equal(jobs[0]!.name.includes('全部'), false, '分别模式的文件名不得带「全部N份」')
  t('合并/分别：合并生成一个含 3 页的任务，分别生成 3 个任务')

  const browser = findPdfBrowser()
  if (browser === undefined) {
    console.log('… 跳过合并/分别的真实 PDF：本机未找到 Chrome/Edge')
  } else {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-pdf-merge-'))
    try {
      const countPages = (pdfBytes: Buffer): number => {
        const text = pdfBytes.toString('latin1')
        const counts = (text.match(/\/Count\s+(\d+)/g) ?? []).map(item => Number(/(\d+)/.exec(item)![1]))
        return counts.length > 0 ? Math.max(...counts) : 0
      }
      const mergedResult = await exportTimetablePdfs([merged], dir)
      assert.equal(mergedResult.files.length, 1, '合并模式必须只产出 1 个文件')
      assert.equal(countPages(readFileSync(mergedResult.files[0]!)), 3, '合并模式必须是一个 3 页 PDF')

      const separateResult = await exportTimetablePdfs(jobs, dir)
      assert.equal(separateResult.files.length, 3, '分别模式必须产出 3 个文件')
      for (const file of separateResult.files) {
        assert.equal(countPages(readFileSync(file)), 1, '分别模式下每个文件必须只有 1 页')
      }
      t('合并/分别（真实 PDF）：合并 = 1 个 3 页文件，分别 = 3 个各 1 页文件')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
}

// ---- 没有浏览器时必须明确报错，不能假装成功 ----
{
  const dir = mkdtempSync(join(tmpdir(), 'dsh-pdf-missing-'))
  try {
    if (findPdfBrowser() === undefined) {
      await assert.rejects(
        () => exportTimetablePdfs([{ name: 'x', html: '<html></html>' }], dir),
        (error: unknown) => error instanceof PdfBrowserMissingError,
        '没有浏览器时必须抛 PdfBrowserMissingError',
      )
      t('无浏览器：抛出 PdfBrowserMissingError 而不是静默失败')
    } else {
      // 有浏览器时验证空任务被拒
      await assert.rejects(() => exportTimetablePdfs([], dir), /没有要导出的课表/, '空任务必须拒绝')
      t('空任务：exportTimetablePdfs 拒绝空列表')
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

console.log('✓ 课表导出 PDF：打印 HTML、命名、清洗、目录校验与真实生成全部通过')
