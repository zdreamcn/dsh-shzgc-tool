/**
 * 易班会话状态必须**实测**，不能只看本地文件在不在。
 *
 * ## 问题
 *
 * 之前 `loggedIn: session !== undefined` 只表示「本地存过会话文件」。
 * 会话在服务器上早已失效时，界面上方仍显示「已登录」，下方列表却报
 * 「会话已过期，请重新登录」—— 两个判断依据不同，用户不知道该信哪个。
 *
 * ## 为什么易班不能像正方那样静默重登
 *
 * 正方不需要验证码，`jw-session` 能在后台用存下的密码重新登录，
 * 用户全程无感。易班登录**必须人工输入验证码**，做不到静默重登。
 * 所以这里只负责诚实报告状态，让界面自动弹登录框让用户填一次。
 *
 * ## 探测要点
 *
 * - 用真实 Cookie 打一次最小接口（院系字典），被退回登录页即判死
 * - 探测结果缓存 60 秒，避免每开一个页面就打一次
 * - **网络异常不算失效**，否则网络抖动会误报掉线
 * - 登录 / 登出后要清缓存，否则 60 秒内还在用旧结论
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const t = (m: string): void => { console.log(`✓ ${m}`) }
const read = (p: string): string =>
  readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8')

const cred = read('yiban-credentials.ts')
const index = read('index.ts')

// 探测函数存在
assert.match(cred, /export async function probeYibanSessionAlive/, '要有会话探测函数')
assert.match(cred, /export function invalidateYibanProbe/, '要有清缓存函数')
// 打的是真实的院系字典接口（不是编的路径）
assert.match(cred, /getGxqtDeptAllForStu\.do/, '探测要打真实存在的接口')
// 三种失效特征都要识别
assert.match(cred, /统一身份认证登录/, '要能识别登录页 HTML')
assert.match(cred, /loginssopage/, '要能识别 SSO 跳转')
assert.match(cred, /=== '301'/, '要能识别 JSON code=301')
// 网络异常不判死
assert.match(cred, /网络异常不判死/, '网络异常不能当会话失效')
t('探测：打真实接口、识别三种失效特征、网络异常不误判')

// 缓存 60 秒
assert.match(cred, /const PROBE_TTL_MS = 60 \* 1000/, '探测结果缓存 60 秒')

/*
 * 状态接口必须用探测结果，而不是「文件在不在」。
 *
 * 这一条是关键：改成实测之前，界面上方永远显示已登录。
 */
assert.match(
  index,
  /const alive = session === undefined \? false : await probeYibanSessionAlive\(session\.cookie\)/,
  '状态接口要实测会话',
)
assert.match(index, /loggedIn: alive,/, 'loggedIn 要用实测结果')
// 只匹配「真的作为代码在用」的那一行（注释里提到旧写法是说明，不算）
assert.doesNotMatch(
  index,
  /^\s+loggedIn: session !== undefined,\s*$/m,
  '不能再只看本地文件是否存在',
)
t('状态接口：loggedIn 来自实测，不再是「文件在不在」')

// 登录 / 登出后清缓存
assert.ok(
  index.split('invalidateYibanProbe()').length - 1 >= 2,
  '登录和登出后都要清掉探测缓存',
)
t('登录/登出：清掉探测缓存，不会沿用旧结论')

console.log('\n✓ 易班会话：状态实测、失效识别、缓存与失效边界都正确')
