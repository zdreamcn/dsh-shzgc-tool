/**
 * 在校证明的约定。
 *
 * ## 这块的核心
 *
 * **不改模板格式、只替换文字。** 学校那份是正式公文，一旦有人
 * 「顺手重建排版」，就对不上了。
 *
 * ## 实现搬过家
 *
 * 原来是后端 `app/certificate.py`（python-docx），现在已经搬到插件的
 * `src/certificate.ts`（手写 OOXML）。这个文件跟着改成检查那边。
 *
 * 搬家的原因：老师电脑上不能有 Python，而「填模板」是纯文件操作。
 */
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'

const t = (message: string): void => { console.log(`✓ ${message}`) }

/** 读插件的源码。 */
const plugin = (path: string): string =>
  readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8')

const cert = plugin('certificate.ts')
const view = readFileSync(
  new URL('../src/client/CertificateView.tsx', import.meta.url), 'utf8')

/* ---------------- 一、只替换文字，不重建排版 ---------------- */

assert.match(cert, /export function replaceInParagraph/, '要有「按段落替换文字」的实现')
assert.match(cert, /import JSZip from 'jszip'/, '用 JSZip 解 docx（本质是 zip）')
assert.doesNotMatch(cert, /buildHtml|htmlToDocx|weasyprint|reportlab/,
  '不得用 HTML/PDF 库重建排版 —— 那样等于仿制模板，正式公文对不上')

/*
 * 必须按「整段文字」拼起来找占位符。
 *
 * 在校证明模板里 `{@学生身份证@}` 被 Word 拆成 5 个 run
 * （`{` `@` `学生身份证` `@` `}`）。按单个 run 匹配会漏掉 ——
 * 身份证号会印成空白，其它字段却正常（踩过）。
 */
assert.match(cert, /const full = texts\.join\(''\)/,
  '要把整段 run 文字拼起来再找占位符')
assert.match(cert, /lastIndexOf\(placeholder\)/,
  '每轮找最靠后的一处（倒序处理不会错位）')
t('在校证明：在原 docx 上替换文字，不重建排版')

/* ---------------- 二、数据的修饰字要剥掉 ---------------- */

assert.match(cert, /replace\(\/年\$\/, ''\)/, '学制要剥掉末尾的「年」')
assert.match(cert, /replace\(\/级\$\/, ''\)/, '入学年级要剥掉末尾的「级」')
assert.match(cert, /replace\(\/\^0\+\/, ''\)/, '录取月要去掉前导零')
t('数据：学制/年级的修饰字要剥掉（否则印出「2年 年」「2022级 级」）')

/* ---------------- 三、只改文字，不动格式 ---------------- */

/*
 * 替换时只能动 `w:t` 的文字，不能碰 `w:rPr`（字体/字号/下划线）。
 * 这是「格式不变」的根本保证。
 */
assert.match(cert, /setTextOfT\(/, '要用 setTextOfT 改文字')
assert.doesNotMatch(cert, /rPr\.\w+\s*=/, '不能改 rPr 的属性（格式）')
t('排版：只改 w:t 的文字，w:rPr 一个字不碰')

/* ---------------- 四、专业名的内部备注要去掉 ---------------- */

assert.match(cert, /export function cleanMajorName/, '要去掉专业名里的内部备注')
assert.match(cert, /BRACKET_PATTERN/, '用正则匹配中英文括号')
t('专业名：去掉「(黄冈教育)」「(五)」这类内部备注')

/* ---------------- 五、只有「在校」能开 ---------------- */

assert.match(cert, /ALLOWED_ENROLL_STATUS[\s\S]{0,120}'在校'/,
  '只有「在校」能开在校证明')
assert.match(cert, /NULL_LIKE_VALUES/, '要有「看起来填了其实等于没填」的判定')
assert.match(cert, /'未识别'/, '「未识别」按空处理（用户要求）')
t('校验：只有「在校」能开，各种占位值都算空')

/* ---------------- 六、不转 PDF ---------------- */

/*
 * 原版会用 LibreOffice 转 PDF。老师电脑上多半没装 —— 转了也是失败。
 * 用户确认「出 docx 就行」，所以这里**不该**再有 PDF 转换。
 *
 * ⚠️ 要先剥掉注释再查 —— 注释里会解释「为什么不再转 PDF」，
 * 那是有价值的文档，不能当成违规。
 */
const certCode = cert
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, '')
assert.doesNotMatch(certCode, /soffice|libreoffice|docx2pdf/i,
  '不再转 PDF（老师电脑上没装 LibreOffice）')
t('输出：只出 .docx，不依赖 LibreOffice')

/* ---------------- 七、模板要在插件里 ---------------- */

const templateDir = new URL('../assets/templates/certificate/', import.meta.url)
assert.ok(existsSync(templateDir), '模板要在插件里（离线可用）')
t('模板：两个 .docx 都在插件里，离线可用')

/* ---------------- 八、界面 ---------------- */

assert.match(view, /CODEX_UI_API_ENDPOINTS\.certificates\}\/generate/, '界面要调生成接口')
assert.match(view, /CODEX_UI_API_ENDPOINTS\.certificates\}\/templates/, '界面要能列模板')
t('界面：模板列表 + 生成')

/*
 * 生成按钮的位置（用户指定）：放在「已选 N / M 人」那一行右侧。
 *
 * 原来在表格下方 —— 名单几十行时要滚到底才够得着，而「已选 N 人」
 * 正是判断要不要生成的依据，放一起更顺。
 */
assert.match(view, /dcu-cert-listhead[\s\S]{0,1200}data-dcu-cert-generate/,
  '生成按钮要在「已选」那一行里')
assert.match(view, /\.dcu-cert-generate\{margin-left:auto/,
  '按钮要靠右（margin-left:auto）')
assert.doesNotMatch(view, /dcu-cert-actions/,
  '不要再把按钮放回表格下方')
t('界面：生成按钮在「已选」那行右侧')

console.log('\n✓ 在校证明：只换文字不重建排版、只有在校能开、不依赖 LibreOffice')
