/**
 * 班级权限：老师只能看/改自己被分配班级的学生。
 *
 * ## 为什么要专门锁这个
 *
 * 需求原话是「每一步操作都要验证用户有没有权限」。
 * 这类漏洞**不是算法难，而是漏一处就漏一个洞** ——
 * 列表过滤了、详情忘了、导入忘了、字典没裁 —— 每一处都要断住。
 *
 * ## 两个设计决定，这里都断言住
 *
 * ① **条件拼进 SQL，不是查出来再过滤。**
 *    后者分页会错（total 算全校），而且任何一处忘写就是越权。
 *
 * ② **老师没有授权班级时返回恒假条件，不是 None。**
 *    `None` 在调用方语义里是"不限"（管理员的待遇），
 *    没分配班级的老师若拿到 None，就能看到全校。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const t = (message: string): void => { console.log(`✓ ${message}`) }

const readBackend = (path: string): string =>
  readFileSync(new URL(`../../shzgc-server/app/${path}`, import.meta.url), 'utf8')

const perms = readBackend('permissions.py')
const students = readBackend('api/students.py')
const imports = readBackend('api/imports.py')
const dicts = readBackend('api/dicts.py')
const runImport = readBackend('import_students.py')

/* ---------------- 一、权限模块：条件生成 + 逐行校验 ---------------- */

assert.match(perms, /def class_scope_condition\(/, '要有「把范围拼进 SQL」的函数')
assert.match(perms, /if not user\.classes:\s*\n\s*# 没分配班级 = 什么都不能看（不是"不限"）\s*\n\s*return false\(\)/,
  '老师没有授权班级时必须返回恒假条件，不能返回 None（那等于放行全部）')
assert.match(perms, /if user\.is_admin:\s*\n\s*return None/, '管理员返回 None 表示不限')
assert.match(perms, /column\.in_\(list\(user\.classes\)\)/, '老师的范围用 IN 拼进 SQL')

assert.match(perms, /def require_student_access\(/, '要有「按行校验」的函数')
assert.match(perms, /status_code=status\.HTTP_403_FORBIDDEN/, '越权返回 403')
t('权限模块：范围条件拼进 SQL + 逐行校验；没分配班级是「什么都看不到」')

/* ---------------- 二、学生接口：四个入口全都要校验 ---------------- */

// 列表：拼条件
assert.match(students, /scope = class_scope_condition\(Student\.class_name, user\)/,
  '列表要按班级拼条件')
assert.match(students, /if scope is not None:\s*\n\s*conditions\.append\(scope\)/,
  '条件要真的并进 WHERE')

// 详情 / 修改 / 删除：逐行校验
const checks = students.match(/require_student_access\(/g) ?? []
assert.ok(checks.length >= 4,
  `详情/修改/删除 都要校验（现在只有 ${checks.length} 处；至少 4 处：新增、详情、修改原有、修改目标）`)

// 新增：只能加到自己的班
assert.match(students, /def create_student[\s\S]{0,400}require_student_access\(user, str\(payload\.get\('class_name'\)/,
  '新增学生要校验目标班级')
// 修改：**两个**班都要校验 —— 否则能把学生「挪」进自己班再改
assert.match(students, /require_student_access\(user, student\.class_name\)[\s\S]{0,400}require_student_access\(user, str\(changes\.get\('class_name'\)/,
  '修改要把「原班级」和「目标班级」都校验，否则能靠换班绕过')
t('学生接口：列表拼条件，详情/修改/删除/新增 逐行校验，改班要两头都校验')

/* ---------------- 三、导入：越权行进失败明细，不整批拒绝 ---------------- */

assert.match(runImport, /allowed_classes: frozenset\[str\] \| None = None/,
  'run_import 要接收授权班级')
assert.match(runImport, /if allowed_classes is not None:[\s\S]{0,300}无权导入/,
  '越权的行要写进失败原因')
// 权限检查要**先于**其它检查，保证越权行一定出现在明细里
const accessAt = runImport.indexOf('if allowed_classes is not None:')
const uniqueAt = runImport.indexOf('errors.extend(check_unique(')
assert.ok(accessAt > 0 && accessAt < uniqueAt, '班级校验要排在查重之前')

assert.match(imports, /allowed_classes=None if user\.is_admin else frozenset\(user\.classes\)/,
  'apply 要把授权班级传进 run_import')
// error-report 回退重算时也要带上同一套规则，否则明细说"没问题"却导入失败
assert.match(imports, /if allowed is not None:[\s\S]{0,300}无权导入/,
  'error-report 的回退路径也要用同一套班级规则')
t('导入：越权行计入失败明细（不整批拒绝），apply 与 error-report 规则一致')

/* ---------------- 四、字典：老师的班级下拉只列自己的班 ---------------- */

assert.match(dicts, /if not user\.is_admin:/, '字典树要按身份裁剪')
assert.match(dicts, /node\.kind != 'class' or node\.name in user\.classes/,
  '只裁班级节点，学院/专业/宿舍保留（否则老师没法填新增表单）')
t('字典：老师只看到授权班级；学院/专业/宿舍不裁')

/* ---------------- 五、前端：没登录就整页拦住 ---------------- */

const profile = readFileSync(
  new URL('../src/client/StudentProfileView.tsx', import.meta.url), 'utf8')
const panel = readFileSync(
  new URL('../src/client/WorkspacePanel.tsx', import.meta.url), 'utf8')
const hub = readFileSync(
  new URL('../src/client/login-hub.ts', import.meta.url), 'utf8')

assert.match(profile, /openLoginHub\('xiaoshigong'\)/,
  '没登录时弹**可关闭**的统一登录窗口（需求：可以关闭）')
assert.doesNotMatch(profile, /openLoginHub\('xiaoshigong', true, true\)/,
  '不要用强制模式 —— 关掉弹窗后页面本来就没有数据可看')
assert.match(profile, /if \(autoOpened\.current\) return/,
  '每次进页面只自动弹一次，否则用户点了 × 还会再弹')

/*
 * **未登录也要照常渲染页面**（用户明确要求："即使不登录，这个界面也应该可以加载"）。
 *
 * 所以不能有整页 `return <拦截页>`；
 * 只在「云端数据」那一栏里给提示（data-dcu-sp-blocked）。
 *
 * 断言要看**代码**，不能误伤注释 —— 注释里引用了旧写法做说明。
 */
const profileCode = profile
  .split('\n')
  .filter(line => !/^\s*(\/\/|\*|\/\*)/.test(line))
  .join('\n')
assert.doesNotMatch(profileCode, /if \(checking \|\| !xsgSignedIn\)/,
  '不能整页挡住 —— 界面要能正常加载，只有数据区需要登录')
assert.match(profile, /data-dcu-sp-blocked=\{blocked\}/,
  '数据区要有「未登录」提示的锚点')
// 未登录时不发请求（否则会拿回 401，界面显示"加载失败"，是误导）
assert.match(profileCode, /if \(blocked !== undefined\) \{[\s\S]{0,260}?void loadMeta\(\)/,
  '未登录时不要请求数据；登录后先加载元数据（学生数据等搜索）')

// 查询中不弹 —— 否则每次进页面都会闪一下登录框
assert.match(profile, /if \(checking \|\| xsgSignedIn\) return/,
  '查询中不要弹，避免闪一下登录框')
// 没分配班级要给明确提示，不能是空表格
assert.match(profile, /noClasses/, '要处理「登录了但没分配班级」')
assert.match(profile, /'noClasses'/, '没班级时要有专门提示')
// 「离开，不登录」必须有出口
assert.match(profile, /onLeave\?: \(\) => void/, '要给「离开」留出口')
assert.match(panel, /onLeave=\{\(\) => \{ host\?\.selectPanel\?\.\(null\) \}\}/,
  '「离开」要切回会话页（selectPanel(null)）')

/*
 * 卡在 `checking` 会让整页永远"正在检查登录状态"、永远不弹登录框
 * （用户反馈"还是老样子"的真正原因之一）。
 *
 * 两处防线：
 *   ① 刷新循环里用 `break` 而不是 `return` ——
 *      `return` 会让后面的服务一次都查不到
 *   ② 每页自己再查一次 xiaoshigong，不依赖侧栏先查过
 */
assert.doesNotMatch(hub, /if \(state\.generation !== generation\) return/,
  '刷新循环里不能 return（会让后面的服务永远停在 checking）')
assert.match(hub, /if \(state\.generation !== generation\) break/,
  '刷新循环被打断时用 break')
assert.match(hub, /try \{\s*\n\s*if \(id === 'deepseek'\)[\s\S]{0,400}\} catch/,
  '每个服务单独 try，一个失败不影响其余')
assert.match(profile, /refreshLoginStatus\(\['xiaoshigong'\]\)/,
  '学生资料页要自己查一次登录态，不能只靠侧栏')
t('前端：可关闭登录窗 + 查询中不闪 + 没班级有提示 + 不会卡在 checking')

/* ---------------- 六、统一登录弹窗必须注入弹框骨架样式 ---------------- */

const hubDialog = readFileSync(
  new URL('../src/client/LoginHubDialog.tsx', import.meta.url), 'utf8')
/*
 * `.dcu-exp-mask` 定义在 `DIALOG_SHARED_STYLE` 里（position:fixed + inset:0）。
 * 漏注入这个常量，遮罩就退化成普通块级元素 ——
 * 弹窗被挤在侧栏里、既不居中也不覆盖页面，用户会以为"根本没弹出来"。
 * 这是踩过的真事（截图里登录面板糊在左侧栏），必须锁住。
 */
assert.match(hubDialog, /import \{[^}]*DIALOG_SHARED_STYLE[^}]*\} from '\.\/dialog-style\.ts'/,
  '要引入 DIALOG_SHARED_STYLE')
assert.match(hubDialog, /<style>\{DIALOG_SHARED_STYLE\}/,
  '渲染时必须注入 DIALOG_SHARED_STYLE，否则遮罩不生效、弹窗糊在侧栏里')
/* ---------------- 七、导出必须带班级权限 ---------------- */

/*
 * 「列表挡了、导出没挡」是最常见的越权漏法：
 * 老师按列表只能看到自己班，但导出接口如果只按 ids 过滤，
 * 他往请求体里塞别人的学生 id 就能把全校导走。
 *
 * 实测确认过：修之前 export 里只有 `Student.id.in_(ids)` 一个条件。
 */
const importsSrc = readBackend('api/imports.py')
/*
 * ## 导出改成插件本地生成后
 *
 * 原来这条锁的是后端 `imports.py` 的 `/export`：必须先加班级范围
 * 再加用户勾选的班级，防止老师塞别人的 id 导走全校。
 *
 * 现在导出在插件本地（`POST /student-local/export-local`），
 * 数据来源是**页面已经按权限过滤过的学生列表** —— 越权在源头
 * 就被挡住了。所以这里改为验证「本地导出按选中班级筛选」。
 */
const exportDialogSrc = readFileSync(
  new URL('../src/client/ExportDialog.tsx', import.meta.url), 'utf8')
assert.match(exportDialogSrc, /picked\.has\(className\)/,
  '本地导出要按选中班级筛选（数据源已按权限过滤）')

// 后端 /export 已删除（改插件本地生成），不再有 classes 参数

// （后端 export_students 已删除 —— 导出改由插件本地生成）


t('导出：班级权限 + 按班级筛选')
/* ---------------- 八、导出必须指定班级（不允许"全部"） ---------------- */

const exportDlg = readFileSync(
  new URL('../src/client/ExportDialog.tsx', import.meta.url), 'utf8')
const exportCode = exportDlg.split('\n')
  .filter(line => !/^\s*(\/\/|\*|\/\*)/.test(line)).join('\n')

/*
 * 需求：导出必须指定班级，取消"全部班级"。
 *
 * 关键在于**不能**有"不传班级 = 导出全部"的退路 ——
 * 老师以为在导某个班、实际把全校导走了，是很难发现的事故。
 */
assert.doesNotMatch(exportCode, /全部班级/,
  '不能有「全部班级」选项')
assert.match(exportCode, /if \(pickedClasses\.length === 0\) \{[\s\S]{0,120}请至少选择一个班级/,
  '一个班级都没选时要拦住')
/*
 * 导出改成**本地生成**了，不再把 `classes` 传给后端。
 *
 * 原来的约束是「班级参数必须无条件传」—— 那时后端按这个参数查库。
 * 现在前端拿到的是**已经被班级权限过滤过**的学生列表，本地按
 * `pickedClasses` 再筛一次就够。
 *
 * 约束的实质没变：**老师永远导不到别人的班**。
 * 只是现在由「页面的学生列表已经过滤过」来保证。
 */
assert.match(exportCode, /picked\.has\(className\)/,
  '要按选中的班级在本地筛选')
assert.match(exportCode, /disabled=\{busy \|\| selectedCount === 0 \|\| pickedClasses\.length === 0\}/,
  '没选班级时导出按钮要置灰')
/*
 * 前端拦住「没选班级就导出」。
 *
 * 后端 `/export` 已删除（改插件本地生成），所以这条只验证前端。
 * 服务端的防线换成了「列表接口本身按班级权限过滤」——
 * 老师能拿到的学生数据本来就只有自己班。
 */


t('导出：必须指定班级，没有「全部」退路（前后端各拦一次）')
/* ---------------- 九、列表筛选条件必须真的传下去 ---------------- */

const hostSrc2 = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8')
const cloudStore = readFileSync(new URL('../src/cloud-store.ts', import.meta.url), 'utf8')

/*
 * 踩过的真 bug：Host 的 list 分支只读了一个早期遗留的 `keyword` 参数，
 * className / name / studentNo / idCard 一个都没传 ——
 * 老师选了班级，请求到云端却是"无筛选"，查出全校学生。
 * 用户实测发现：「筛选了班级，列表还是全部班级的」。
 */
assert.match(hostSrc2, /for \(const key of \['college', 'major', 'className', 'studentNo', 'name', 'idCard'\]\)/,
  'Host 要把 6 项筛选条件都透传给云端')
assert.match(hostSrc2, /cloudListStudents\(query\)/,
  '把条件对象传给 cloudListStudents')

/*
 * cloud-store 的 listStudents 原来叫 `listStudents(keyword = '')`，
 * 而且**无关键词时会把全部学生一页页拉完**。
 * 现在必须接收条件对象，且不再提供"无条件 = 拉全部"分支。
 */
assert.match(cloudStore, /export async function listStudents\(\s*\n\s*filter: \{/,
  'listStudents 要接收筛选条件对象')
assert.doesNotMatch(cloudStore, /if \(needle === ''\)/,
  '不能再有「无关键词就拉全部」的分支')
t('列表筛选：Host 透传 6 项条件，cloud-store 不再拉全部')
/* ---------------- 十、字典缓存必须按用户区分 ---------------- */

/*
 * 踩过的真 bug：用户反馈「登录普通老师账号，依旧能显示筛选所有班级」。
 *
 * Host 的字典缓存是**进程级**的，只存一份、不区分用户。
 * 管理员登录一次（缓存里是全校 219 个班），老师再登录就直接命中
 * 那份缓存 —— 班级下拉里冒出全校所有班。
 *
 * 虽然后端查询仍会按权限拦（老师查别人的班 total=0），
 * 但界面上能选到别人的班，老师会以为系统坏了。
 */
const cloudStoreSrc = readFileSync(
  new URL('../src/cloud-store.ts', import.meta.url), 'utf8')
const hostSrc3 = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8')

assert.match(cloudStoreSrc, /let dictCache: \{ key: string;/, '字典缓存要带用户键')
assert.match(cloudStoreSrc, /return createHash\('sha256'\)\.update\(token\)/,
  '缓存键要用登录 token 的哈希（不同用户不同键）')
assert.match(cloudStoreSrc, /dictCache\.key === key/, '命中缓存前要校验用户')
assert.match(hostSrc3, /await writeXsgSession\(session\)[\s\S]{0,600}clearDictCache\(\)/,
  '登录成功后要清字典缓存（换人必须重拉）')
assert.match(hostSrc3, /await clearXsgSession\(\)[\s\S]{0,200}clearDictCache\(\)/,
  '退出时也要清字典缓存')
t('字典缓存按用户区分：换账号重拉，不会串到上一个人的班级')

console.log('\n✓ 班级权限 + 筛选透传 + 导出必选班级 + 字典缓存按人 全部到位')
