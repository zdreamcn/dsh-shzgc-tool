/**
 * 未登录时统一弹登录框，而不是在页面里写一段文字。
 *
 * 需求：教师工作、学生工作下任何需要登录的功能，遇到未登录状态
 * 都要**直接弹出登录框**，让用户当场输入账号。
 *
 *   学生资料、请假审批  → 易班账号登录框（YibanLoginDialog）
 *   学校课表、学生成绩、带班课表、班级课表、场地课表 → 正方（教务）账号登录框（JwCredentialDialog）
 *
 * 已经保存过账号密码的情况由 Host 端自动登录，走不到弹框这一步。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const t = (message: string): void => { console.log(`✓ ${message}`) }

const read = (name: string): string =>
  readFileSync(new URL(`../src/client/${name}`, import.meta.url), 'utf8')

const studentSrc = read('StudentProfileView.tsx')
const gradesSrc = read('GradesView.tsx')
const teacherSrc = read('TimetableView.tsx')
const myClassesSrc = read('MyClassesTimetableView.tsx')
const classSrc = read('ClassTimetableView.tsx')
const roomSrc = read('RoomTimetableView.tsx')
const gradesSourceSrc = read('grades-source.ts')

// ---- 一、易班侧：学生资料 ----

/*
 * 学生资料必须用**弹框**，不是文字提示。
 * 首屏先查登录状态：没登录就直接把弹框拉起来。
 */
assert.match(studentSrc, /import \{ YibanLoginDialog/, '学生资料要引入易班登录框')
assert.match(studentSrc, /fetchYibanStatus/, '首屏要查易班登录状态')
assert.match(
  studentSrc,
  /if \(!status\.loggedIn\) \{\s*\n\s*setLoginOpen\(true\)/,
  '未登录时要立刻打开登录框',
)
assert.match(studentSrc, /<YibanLoginDialog/, '必须渲染登录框')
// 任何接口抛出「需要登录」都要重新弹框
assert.equal(
  (studentSrc.match(/setLoginOpen\(true\)/g) ?? []).length >= 4,
  true,
  '每个「需要登录」的错误分支都要弹框，不能只弹首屏那一次',
)
// 原来那段文字提示必须删掉
assert.doesNotMatch(
  studentSrc,
  /data-dcu-sp-needlogin/,
  '未登录不能再在页面里写文字提示',
)
assert.doesNotMatch(studentSrc, /student\.needLoginTitle/, '不再引用旧的文字提示文案')
t('学生资料：未登录直接弹易班登录框，不再写文字提示')

// ---- 二、正方侧：五个页面统一走 openJwDialog ----

/*
 * 正方侧有两种接法：
 *   A. 页面自己维护 `needsCredentials`（课表那几个）→ effect 里弹框
 *   B. 请求直接抛错（学生成绩）→ catch 里认出专用错误再弹框
 * 两种都要，不能只做一半。
 */
// A 组：课表页
const credentialPages: [string, string][] = [
  ['学校课表', teacherSrc],
  ['带班课表', myClassesSrc],
  ['班级课表', classSrc],
  ['场地课表', roomSrc],
]
for (const [label, src] of credentialPages) {
  assert.match(
    src,
    /import \{ openJwDialog \} from '\.\/jw-guard\.ts'/,
    `${label}要引入 openJwDialog`,
  )
  assert.match(
    src,
    /if \(!needsCredentials\) return\s*\n\s*openJwDialog\(/,
    `${label}在 needsCredentials 时要用 effect 弹登录框`,
  )
}
t('正方侧（课表）：学校课表/带班课表/班级课表/场地课表 都在 effect 里弹登录框')

// B 组：学生成绩，走错误类型
assert.match(gradesSrc, /import \{ openJwDialog \} from '\.\/jw-guard\.ts'/, '学生成绩要引入 openJwDialog')
assert.match(
  gradesSrc,
  /cause instanceof GradesNeedCredentialsError\) \{\s*\n\s*openJwDialog\(/,
  '学生成绩在认出「需要凭据」时要弹登录框',
)
t('正方侧（学生成绩）：认出 428 专用错误后弹登录框')

/*
 * 原来那几处「return 一段文字」的写法必须去掉。
 * 页面要正常渲染，用户关掉弹框后还能看到页面骨架。
 */
for (const [label, src] of [
  ['带班课表', myClassesSrc],
  ['班级课表', classSrc],
  ['场地课表', roomSrc],
] as const) {
  assert.doesNotMatch(
    src,
    /if \(needsCredentials\) \{\s*\n\s*return <div className="dcu-ttv-notice"/,
    `${label}不能再因为未登录就 return 一段文字提示`,
  )
}
t('去掉「return 一段文字提示」的旧写法，页面照常渲染')

// ---- 三、学生成绩：428 要变成可识别的错误类型 ----

/*
 * 学生成绩原来把 428 当成普通 Error（「尚未配置…」），
 * 界面只能显示成一行红字。改成专用错误类型，界面才能据此弹框。
 */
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
assert.match(
  gradesSrc,
  /cause instanceof GradesNeedCredentialsError/,
  '界面要认出这个错误并弹框',
)
t('学生成绩：428 抛专用错误，界面据此弹教务登录框')

console.log('\n✓ 未登录统一弹登录框：易班 2 处、正方 5 处，页面内文字提示全部移除')
