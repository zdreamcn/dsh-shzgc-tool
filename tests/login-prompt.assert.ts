/**
 * 页面自己声明依赖：需要数据的页面在缺登录时打开**统一登录弹窗**。
 *
 * 需求复盘：教师工作、学生工作下任何需要登录的功能，遇到未登录状态都要
 * **直接弹出登录框**，让用户当场输入，而不是在页面里写一段文字让他自己找路。
 *
 * ## 这一版改了什么
 *
 * 以前是「各弹各的」：
 *   学生资料、请假审批  → 页面内部自己渲染一个 `YibanLoginDialog`
 *   课表五个页面        → 调 `openJwDialog()` 拉起全局的 `JwCredentialDialog`
 *
 * 两个框长得不一样，而且页面内部那份一旦和全局那份同时触发，
 * 用户会看到**两个叠在一起的登录框**。
 *
 * 现在统一成「页面声明依赖 → 登录中心决定弹什么」：
 *   - 需要教务数据：`requireLogin('jw')`
 *   - 需要易班数据：`openLoginHub('yiban')`（已在页面内察觉缺登录时直接打开对应选项卡）
 *   - **不读上游数据的页面不调用任何一个是**（教学设计、学生资料的本地自建数据）
 *
 * 已经保存过账号密码的情况由 Host 端自动登录，走不到弹框这一步。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const t = (message: string): void => { console.log(`✓ ${message}`) }

const read = (name: string): string =>
  readFileSync(new URL(`../src/client/${name}`, import.meta.url), 'utf8')

const studentSrc = read('StudentProfileView.tsx')
const leaveSrc = read('LeaveApprovalView.tsx')
const gradesSrc = read('GradesView.tsx')
const teacherSrc = read('TimetableView.tsx')
const myClassesSrc = read('MyClassesTimetableView.tsx')
const classSrc = read('ClassTimetableView.tsx')
const roomSrc = read('RoomTimetableView.tsx')
const gradesSourceSrc = read('grades-source.ts')
const lessonSrc = read('LessonDesignView.tsx')
const sidebarSrc = read('CodexSidebar.tsx')

// ---- 一、教务侧：五个页面全部改走 requireLogin('jw') ----

const jwPages: [string, string][] = [
  ['学校课表', teacherSrc],
  ['带班课表', myClassesSrc],
  ['班级课表', classSrc],
  ['场地课表', roomSrc],
  ['学生成绩', gradesSrc],
]
for (const [label, src] of jwPages) {
  assert.match(
    src,
    /import \{ requireLogin \} from '\.\/login-hub\.ts'/,
    `${label}要从登录中心引入 requireLogin`,
  )
  assert.doesNotMatch(
    src,
    /openJwDialog/,
    `${label}不能再自己拉教务弹窗（会和统一弹窗撞车）`,
  )
  assert.match(src, /requireLogin\('jw'\)/, `${label}必须声明自己依赖教务`)
}
t('教务侧：课表四个页面 + 学生成绩全部改走 requireLogin(\'jw\')')

/*
 * 课表页是「察觉缺凭据就弹」，所以要保持「只在从有到无时弹一次」的写法：
 * effect 依赖 needsCredentials，且页面照常渲染（不要 return 一段文字）。
 */
for (const [label, src] of [
  ['学校课表', teacherSrc],
  ['带班课表', myClassesSrc],
  ['班级课表', classSrc],
  ['场地课表', roomSrc],
] as const) {
  assert.match(
    src,
    /if \(!needsCredentials\) return\s*\n\s*void requireLogin\('jw'\)/,
    `${label}要在 needsCredentials 时走登录中心`,
  )
  assert.doesNotMatch(
    src,
    /if \(needsCredentials\) \{\s*\n\s*return <div className="dcu-ttv-notice"/,
    `${label}不能再因为未登录就 return 一段文字提示`,
  )
}
t('课表页：只在「从不需要变成需要」时弹一次，页面照常渲染')

// 学生成绩走的是错误类型分支。
assert.match(
  gradesSrc,
  /cause instanceof GradesNeedCredentialsError\) \{\s*\n\s*void requireLogin\('jw'\)/,
  '学生成绩在认出「需要凭据」时要走登录中心',
)

// ---- 二、易班侧：学生资料与请假审批 ----

for (const [label, src] of [['学生资料', studentSrc], ['请假审批', leaveSrc]] as const) {
  assert.match(
    src,
    /import \{[^}]*\bopenLoginHub\b[^}]*\} from '\.\/login-hub\.ts'/,
    `${label}要么打开统一弹窗的易班选项卡`,
  )
  assert.match(src, /openLoginHub\('yiban'\)/, `${label}必须指定易班那个选项卡`)
  assert.doesNotMatch(
    src,
    /<YibanLoginDialog/,
    `${label}不能自己再渲染一个易班登录框（会和统一弹窗叠两个）`,
  )
}
t('易班侧：学生资料与请假审批改为打开统一弹窗的易班选项卡，不再各画一份')

// 每个「需要登录」的错误分支都要处理，不能只处理首屏那一次。
assert.ok(
  (studentSrc.match(/openLoginHub\('yiban'\)/g) ?? []).length >= 4,
  '学生资料每个「需要登录」的错误分支都要拉起登录',
)
assert.ok(
  (leaveSrc.match(/openLoginHub\('yiban'\)/g) ?? []).length >= 3,
  '请假审批首屏、会话过期、详情失败等分支都要拉起登录',
)

// 未登录也不能退回到「写一段文字」。
assert.doesNotMatch(studentSrc, /data-dcu-sp-needlogin/, '未登录不能再在页面里写文字提示')
assert.doesNotMatch(studentSrc, /student\.needLoginTitle/, '不再引用旧的文字提示文案')
t('错误分支全覆盖；页面内不再有「请先登录」的文字提示')

/*
 * 登录成功后的自动恢复。
 *
 * 登录动作发生在全局弹窗里，页面收不到回调 —— 只能订阅登录中心，
 * 在「易班从没登录变成已登录」那一次跃迁时自己重新拉数据。
 * 两个易班页面都必须有这条接线，否则用户登录完回到页面还是一片空。
 */
for (const [label, src] of [['学生资料', studentSrc], ['请假审批', leaveSrc]] as const) {
  assert.match(src, /useLoginHub\(\)/, `${label}要订阅登录中心感知登录成功`)
  assert.match(
    src,
    /hub\.status\.yiban\.kind === 'in'/,
    `${label}要判断易班是否已登录`,
  )
  assert.match(
    src,
    /if \(nowIn && !wasIn\.current\) handler\.current\(\)/,
    `${label}只在「未登录 → 已登录」跃迁时刷新，不能每次查状态都重拉`,
  )
}
t('登录成功后：两个易班页面靠「未登录 → 已登录」跃迁自动恢复数据')

// ---- 三、不读上游数据的页面：不能加守卫 ----

/*
 * 这两处是**刻意**不加登录守卫的：
 *   「教学设计」只把用户自己填的信息带进新会话，不读教务也不读易班；
 *   「学生资料的本地自建数据」存在本机，同样不依赖上游。
 * 给它们加守卫会把本来能用的功能挡在登录框后面。
 */
assert.doesNotMatch(lessonSrc, /requireLogin|openLoginHub/, '教学设计不读上游数据，不得加登录守卫')
assert.match(
  sidebarSrc,
  /「教学设计」只收集用户自己填的信息，不读教务数据，因此\*\*不走登录守卫\*\*/,
  '侧栏里要保留这条判断依据，避免以后有人又给它加上守卫',
)
t('教学设计：刻意不加守卫（不读上游数据，加了只会挡住可用功能）')

// 学生工作**不能**在菜单层一刀切加守卫：六个入口依赖的系统并不相同。
assert.match(
  sidebarSrc,
  /const openStudentTab = \(id: string, labelKey: string\): void => \{\s*\n\s*openWorkspaceTab/,
  '学生工作的入口不能统一加守卫，依赖由各页面自己声明',
)
t('学生工作：菜单层不加守卫，依赖由页面自己声明')

// ---- 四、学生成绩：428 要变成可识别的错误类型 ----

assert.match(
  gradesSourceSrc,
  /export class GradesNeedCredentialsError/,
  '要有一个「需要凭据」的专用错误类型',
)
assert.equal(
  (gradesSourceSrc.match(/throw new GradesNeedCredentialsError\(\)/g) ?? []).length,
  4,
  '四个请求入口的 428 都要抛专用错误',
)
assert.doesNotMatch(
  gradesSourceSrc,
  /response\.status === 428\) throw new Error\('尚未配置/,
  '不能再把 428 当成普通 Error',
)
t('学生成绩：428 抛专用错误，界面据此走登录中心')

console.log('\n✓ 页面声明依赖 → 统一登录：教务 5 处、易班 2 处、教学设计刻意不加')
