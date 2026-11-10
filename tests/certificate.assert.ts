/**
 * 在校证明的约定。
 *
 * 这块的核心是**不动模板格式、只替换文字**。
 * 一旦有人「顺手重建排版」，学校那份正式公文就对不上了，
 * 所以关键点都锁在这里。
 */
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'

const t = (message: string): void => { console.log(`✓ ${message}`) }

const backend = (path: string): string =>
  readFileSync(new URL(`../backend/app/${path}`, import.meta.url), 'utf8')

const cert = backend('certificate.py')
const api = backend('api/certificates.py')
const view = readFileSync(
  new URL('../src/client/CertificateView.tsx', import.meta.url), 'utf8')
const panel = readFileSync(
  new URL('../src/client/WorkspacePanel.tsx', import.meta.url), 'utf8')

/* ---------------- 一、只替换文字，不重建排版 ---------------- */

assert.match(cert, /def _replace_in_paragraph/, '要有「按段落替换文字」的实现')
assert.match(cert, /from docx import Document/, '用 python-docx 打开原模板')
assert.doesNotMatch(cert, /render_html|build_html|weasyprint|reportlab/,
  '不得用 HTML/PDF 库重建排版 —— 那样等于仿制模板，正式公文对不上')

/*
 * 占位符可能被拆成多个 run（老生版里 {@学生身份证@} 就是 5 个），
 * 所以必须按**整段文字**定位，不能按单个 run 匹配。
 */
assert.match(cert, /full = ''\.join\(run\.text for run in runs\)/,
  '要先把整段文字拼起来再找占位符')
t('在校证明：在原 docx 上替换文字，不重建排版')

/* ---------------- 二、数据格式的三个坑 ---------------- */

/*
 * 库里 enrollYear 存的是「2022级」、schoolLength 存的是「2年」，
 * 而模板写的是「{@入学年级@} 级」「学制 {@学制@} 年」。
 * 不剥掉会印成「2022级 级」「2年 年」。
 */
assert.match(cert, /removesuffix\('年'\)/, '学制要剥掉末尾的「年」')
assert.match(cert, /removesuffix\('级'\)/, '入学年级要剥掉末尾的「级」')
t('数据：学制/年级的修饰字要剥掉（否则印出「2年 年」「2022级 级」）')

/* ---------------- 三、占位符的下划线 ---------------- */

/*
 * 模板里的占位符是「带下划线的填空线」，前后空格也算在内。
 * 不清掉下划线，会印成 `_王伟伟_`。
 * 另外被拆开的 run 里残留的空 run 也要清（身份证号后面那截横线）。
 */
assert.match(cert, /run\.font\.underline = False/, '替换后要关掉下划线')
assert.match(cert, /residue\.font\.underline = False/,
  '被拆开的占位符残留的空 run 也要清下划线')
t('排版：占位符下划线要清干净')

/* ---------------- 四、CoInitialize（线程问题） ---------------- */

/*
 * Word COM 要求每个线程先 CoInitialize。
 * FastAPI 在线程池里跑同步接口，第二次请求落到别的线程就会报
 * 「尚未调用 CoInitialize」—— 实测出现过（先调一个模板成功、再调另一个 500）。
 */
assert.match(cert, /pythoncom\.CoInitialize\(\)/, 'Word COM 前必须 CoInitialize')
assert.match(cert, /pythoncom\.CoUninitialize\(\)/, '用完要 CoUninitialize')
t('PDF：Word COM 有 CoInitialize，换线程也不会 500')

/* ---------------- 五、接口权限 ---------------- */

assert.match(api, /class_scope_condition\(Student\.class_name, user\)/,
  '生成证明也要按班级范围过滤')
assert.match(api, /require_password_changed/, '必须改过初始密码才能用')
assert.match(api, /学信网未注册学籍（刚报到）/, '模板名要按学校的说法')
assert.match(api, /在学证明/, '第二个模板叫「在学证明」')
t('接口：按班级过滤 + 必须已改密码 + 两个模板名')

/* ---------------- 六、模板文件在插件里 ---------------- */

const templates = new URL('../backend/templates/certificate/', import.meta.url)
assert.ok(existsSync(templates), 'backend/templates/certificate 目录要存在')
for (const name of ['附件1-新生在学证明.docx', '附件1· 在学证明 - 老生新版.docx']) {
  assert.ok(existsSync(new URL(name, templates)), `模板文件要在插件里：${name}`)
}
t('模板：两个 .docx 随插件分发')

/* ---------------- 七、前端接入 ---------------- */

assert.match(panel, /tab\.id === 'school-certificate'/, '工作台要点到在校证明页面')
assert.match(panel, /<CertificateView/, '渲染在校证明组件')
assert.match(view, /certificates\}\/generate/, '前端调生成接口')
// 和学生资料一样：必须带条件才查，不拉全部
assert.match(view, /cert\.needCondition/, '没条件时要提示，不是拉全部学生')
t('前端：接入工作台，搜索必须带条件')

console.log('\n✓ 在校证明：原版式替换 + 数据清洗 + 权限 + 前端接入 全部到位')
