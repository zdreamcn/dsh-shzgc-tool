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
  readFileSync(new URL(`../../shzgc-server/app/${path}`, import.meta.url), 'utf8')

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
 * 模板里的占位符是「带下划线的填空线」（run[1] 空格 + run[2] 占位符 + run[3] 空格
 * 都带下划线）。**填进去的值要保留下划线** —— 学校的证明就是这种格式，
 * 填的内容带横线，像手填的公文。
 *
 * 唯一要清的：占位符被拆成多个 run 时（老生版 {@学生身份证@} 是 5 个），
 * 替换后那些只剩空字符串的 run 下划线会留一小截残线。
 * 所以只能清「已经变空」的 run，不能无差别清下划线。
 */
assert.doesNotMatch(cert, /run\.text = text\[:local_start\] \+ value \+ text\[local_end:\]\s*\n\s*run\.font\.underline = False/,
  '不能把填进去的值去掉下划线 —— 模板就是填空线格式')
assert.match(cert, /if residue\.text == '' and residue\.font\.underline:/,
  '只能清「已变空」的 run 的下划线（拆开的占位符残留）')
t('排版：填进去的值保留下划线，只清空 run 的残线')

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

const templates = new URL('../../shzgc-server/templates/certificate/', import.meta.url)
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
/* ---------------- 八、学院 + 班级多选（按专业分组） ---------------- */

/*
 * 班级改成**多选**（需求）：教务老师一次要给 8~9 个班开证明，
 * 一个班一个班查太慢。班级按专业分组平铺，勾几个都行。
 *
 * 注意现在**没有「专业下拉」**了 —— 专业只作为分组的标题出现，
 * 不再是需要选择的层级。
 *
 * 更关键的是**班级选项只来自被权限裁剪过的字典** ——
 * 后端对老师只下发自己管的班，所以前端天然选不到别人的班。
 */
assert.match(view, /data-dcu-cert-college=""/, '要有学院下拉')
assert.match(view, /data-dcu-cert-pickclass=/, '班级要能勾选（多选）')
assert.match(view, /data-dcu-cert-group=/, '班级要按专业分组')
assert.match(view, /const \[filterClasses, setFilterClasses\] = useState<string\[\]>\(\[\]\)/,
  '已选班级是数组（多选）')
// 换学院要清掉已勾的班级，否则会留下别的学院的班
assert.match(view, /setFilterCollege\(event\.target\.value\)[\s\S]{0,120}setFilterClasses\(\[\]\)/,
  '换学院时要清空已勾的班级')
t('前端：学院下拉 + 班级多选（按专业分组）')

/* 后端字典按权限裁剪 —— 老师只能拿到自己管的班 */
const dictsSrc = backend('api/dicts.py')
assert.match(dictsSrc, /node\.kind != 'class' or node\.name in user\.classes/,
  '字典裁剪：老师只看到自己管的班（学院/专业不裁）')
t('后端：字典只下发自己管的班')
/* ---------------- 九、落款在表格里（不是段落） ---------------- */

/*
 * 踩过的真 bug：落款那一行
 *
 *     （{@二级学院名称@}）        （学籍专用章）
 *
 * 看着像一行文字，实际是**无边框表格**（Word 里常这么对齐）。
 * 一开始只遍历 `document.paragraphs`，结果这个占位符没被替换，
 * 直接印成 `{@二级学院名称@}` 交到学生手上。
 *
 * 所以必须连表格一起处理。
 */
assert.match(cert, /for table in document\.tables:/,
  '要遍历表格 —— 落款那行是无边框表格')
assert.match(cert, /for cell in row\.cells:/, '要进到单元格里替换')
t('落款在表格里：连表格一起处理，不会残留占位符')
/* ---------------- 十、专业名要去掉内部备注的括号 ---------------- */

/*
 * 学校内部为了区分办学形式，专业名后面带备注：
 *     大数据技术(黄冈教育)       ← 校企合作
 *     汽车制造与试验技术(五)      ← 五年制
 *
 * 这些是内部管理用的，不该印在正式公文上 ——
 * 对外（办贷款、征兵、签证）认的是教育部标准专业名。
 */
assert.match(cert, /def clean_major_name/, '要有专业名清洗函数')
assert.match(cert, /_BRACKET_PATTERN = re\.compile\(r'\[\(（\]\[\^\)）\]\*\[\)）\]'\)/,
  '要能匹配中英文括号及其内容')
assert.match(cert, /if field == 'major':\s*\n\s*return clean_major_name\(self\.major\)/,
  '专业名取值要过清洗')

/*
 * 「(五)」是五年制的内部简写，但**学制字段本来就是准的**（用户确认）。
 * 所以括号里的「五」只能在学制为空时兜底，不能反过来覆盖准确数据。
 */
assert.match(cert, /if length == '' and FIVE_YEAR_PATTERN\.search\(self\.major\)/,
  '学制为空时才用「(五)」兜底，不覆盖已填的学制')
t('专业名：去掉括号备注；「(五)」只在学制为空时兜底')
/* ---------------- 十一、学生不允许全选 + 量大提醒 ---------------- */

/*
 * 用户明确要求：**不允许全选，会挑一部分**。
 *
 * 有个全选按钮很容易手一滑把几百人全勾上 —— 那是几百页纸和
 * 几百次盖章，收不回来。所以学生列表里只能一个个勾。
 */
assert.doesNotMatch(view, /data-dcu-cert-all=/,
  '学生列表不能有「全选」勾选框')
assert.match(view, /cert\.noSelectAll/, '要说明为什么没有全选')

/*
 * 超过 100 人时先确认。
 *
 * 正常一次开 100 份左右，但 8~9 个班勾下来可能到两三百 ——
 * 打印和盖章都是重活。不禁止，但让老师确认一下。
 */
assert.match(view, /const LARGE_BATCH = 100/, '量大阈值 100')
assert.match(view, /if \(picked\.length > LARGE_BATCH && !confirmLarge\)/,
  '超阈值要先弹确认')
assert.match(view, /data-dcu-cert-confirm-ok=""/, '确认弹窗有「还是生成」')
t('学生逐个勾选（无全选）+ 超 100 人先确认')
/* ---------------- 十二、生成前校验：学籍状态 + 必填字段 ---------------- */

/*
 * 需求：开证明前要检查字段是不是空的，还要判断学籍状态是不是「在校」。
 *
 * 空值不只是 null / '' —— 实际数据里有一堆「看着填了、其实等于没填」的值：
 *   · Excel 导入把字符串 "None"/"null" 写进库
 *   · 老师拿「无」「暂无」「-」当占位
 *   · 民族一栏点「未识别」（用户明确要求按空处理）
 *   · 数字 0（用户要求算空）
 */
assert.match(cert, /def is_blank/, '要有空值判定函数')
for (const token of ['未识别', '暂无', 'null', 'none']) {
  assert.ok(cert.includes(`'${token}'`), `空值集合要含「${token}」`)
}
assert.match(cert, /'0',/, '「0」也算空（用户要求）')

/*
 * 只有「在校」能开在校证明。其余 10 种都不行：
 * 保留学籍/休学（人不在校）、保留入学资格/未报到/暂缓注册（还没在校）、
 * 退学/开除/肄业（已离校）、毕业/结业（该开别的证明）。
 */
assert.match(cert, /ALLOWED_ENROLL_STATUS = frozenset\(\{'在校'\}\)/,
  '只有「在校」允许开证明')

/*
 * 只校验**当前模板用到的**字段：新生版没有「录取年月」，
 * 老生版没有「入学年级」。混在一起查会误报。
 */
assert.match(cert, /TEMPLATE_REQUIRED_FIELDS = \{/, '要按模板区分必填字段')
assert.match(cert, /def check_student/, '要能检查单个学生')

/*
 * build_pdf 也守一道 —— 校验和生成是两个入口，
 * 以后谁直接调 build_pdf 也不该漏掉校验。
 */
assert.match(cert, /if not skip_check:/, 'build_pdf 里也要校验（测试可跳过）')

/*
 * 接口层返回**结构化错误**，前端才能逐条列出「谁 + 缺什么」。
 * 只回一句"有 4 名学生不能开"，老师不知道该补什么。
 */
assert.match(api, /certificate\/students-not-eligible/, '要返回结构化错误码')
assert.match(api, /'code': 'certificate\/students-not-eligible'/, '错误码写进 detail')
assert.match(api, /'missing': p\.missing/, '要带缺失字段列表')
assert.match(api, /'reasons': p\.messages\(\)/, '要带人话原因')
t('校验：学籍状态只认「在校」+ 必填字段（含未识别/无/暂无/0 等空值）')

/* 前端：弹窗逐条列出不能开的学生 */
assert.match(view, /data-dcu-cert-blocked=""/, '要有「不能开」弹窗')
assert.match(view, /data-dcu-cert-blocked-item=/, '要逐条列出学生')
assert.match(view, /certificate\/students-not-eligible|setBlocked\(/, '要把后端明细显示出来')
t('前端：一次性列出所有不能开的学生及原因')
/* ---------------- 十三、身份证号搜索 ---------------- */

/*
 * 老师经常只拿到一张身份证号（或者只记得后几位）来找学生。
 * 后端本来就支持 `idCard` 参数（ilike 模糊匹配），前端补上输入框即可。
 */
assert.match(view, /data-dcu-cert-idcard=""/, '在校证明要能按身份证号搜')
assert.match(view, /const \[filterIdCard, setFilterIdCard\] = useState\(''\)/, '要有身份证筛选状态')
assert.match(view, /idCard,\s*\n\s*\}\)/, '搜索时要把 idCard 传给后端')
// 只填身份证、不勾班级也要能搜（在权限范围内的所有班里找）
assert.match(view, /name !== '' \|\| idCard !== ''/, '只填身份证也算有条件')
t('搜索：支持身份证号（模糊匹配，含末位片段）')
/* ---------------- 十四、点整行勾选学生 ---------------- */

/*
 * 一行一千多像素，复选框只有 13px —— 老师点偏了没反应会以为选不上。
 * 所以整行可点。
 *
 * 但有两个坑必须避开：
 *   ① 老师想**复制学号**时会拖选文字，松手浏览器照样派发 click
 *      → 用 mousedown 记位置 + 移动阈值判断「是在拖选还是在点」
 *   ② 复选框本身保留（老师可能习惯点它），点它不能触发两次
 *      → handleRowClick 里 closest('input') 提前返回
 */
assert.match(view, /onClick=\{event => \{ handleRowClick\(event, row\.id\) \}\}/,
  '学生行要能整行点击')
assert.match(view, /onMouseDown=\{handleRowMouseDown\}/, '要记录按下的位置')
assert.match(view, /const DRAG_THRESHOLD = 5/, '要有拖动阈值')
assert.match(view, /if \(moved\) return/, '拖动（选文字）时不触发勾选')
assert.match(view, /target\.closest\('input, a, button'\) !== null\) return/,
  '点在复选框/按钮上时不要重复触发')
assert.match(view, /dcu-cert-table tbody tr\{cursor:pointer/, '整行要显示手形光标')
t('学生列表：点整行勾选，拖选文字不误触，复选框保留')
/* ---------------- 十五、模板顺序与默认选中 ---------------- */

/*
 * 用户要求：「在学证明」排在「学信网未注册学籍」前面，并且默认选中。
 *
 * 顺序由**后端一处**决定（`/templates` 的返回顺序），前端取第一个作默认，
 * 不硬编码 id —— 以后学校想调顺序只改后端。
 */
assert.match(api, /for key in \('senior', 'freshman'\)/,
  '模板顺序：在学证明(senior) 要在前面')
assert.match(view, /prev === '' \? list\[0\]!\.id : prev/,
  '前端默认选中第一个（由后端顺序决定）')
assert.doesNotMatch(view, /setTemplate\('senior'\)/,
  '不要在界面代码里写死默认模板 —— 顺序归后端管')
t('模板：在学证明排第一且默认选中（顺序由后端决定）')

console.log('\n✓ 在校证明：版式/数据/权限/多选/校验/搜索/整行勾选/模板顺序 全部到位')
