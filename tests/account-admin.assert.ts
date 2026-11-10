/**
 * 账号管理页 + 首次登录强制改密的**前端**约定。
 *
 * 后端已经测过（导入建号、初始密码=工号、改密规则）。
 * 这里锁的是前端不该犯的错：
 *   · 侧栏订阅整个登录状态 → 每次状态变化就重渲染，插槽委托次数暴涨
 *   · 管理入口不该对所有人可见
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const t = (message: string): void => { console.log(`✓ ${message}`) }

const read = (path: string): string =>
  readFileSync(new URL(`../src/client/${path}`, import.meta.url), 'utf8')

const sidebar = read('CodexSidebar.tsx')
const hub = read('login-hub.ts')
const admin = read('AccountAdminView.tsx')
const hostSrc = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8')
const session = readFileSync(new URL('../src/xsg-session.ts', import.meta.url), 'utf8')
const profile = read('StudentProfileView.tsx')

/* ---------------- 一、侧栏只订阅「角色」这一个值 ---------------- */

assert.match(hub, /export function useXiaoshigongRole\(\): string/,
  '要有只订阅角色的选择器')
assert.match(hub, /useSyncExternalStore\(\s*subscribe,\s*\(\) => state\.extra\.xiaoshigong\.role/,
  '选择器返回原始字符串（useSyncExternalStore 用 Object.is 比较，值没变就不渲染）')

assert.doesNotMatch(
  sidebar.split('\n').filter(line => !/^\s*(\/\/|\*|\/\*)/.test(line)).join('\n'),
  /useLoginHub\(\)/,
  '侧栏不能用 useLoginHub —— 它返回整个状态对象，任何服务变化都会让侧栏重渲染，'
  + 'renderSlot 调用次数随之暴涨（实测 footer 从 1 次变 6 次）',
)
assert.match(sidebar, /useXiaoshigongRole\(\) === 'admin'/,
  '侧栏应该用选择器判断管理员')
t('侧栏：用选择器订阅角色，不订阅整个登录状态')

/* ---------------- 二、管理入口只对管理员出现 ---------------- */

assert.match(sidebar, /\.\.\.\(isXsgAdmin/, '账号管理入口要按管理员身份展开')
assert.match(sidebar, /key: 'account-admin'/, '要有账号管理菜单项')
t('侧栏：账号管理只对管理员显示')

/* ---------------- 三、管理页的关键行为 ---------------- */

assert.match(admin, /accountAdmin\}\/template/, '要能下载导入模板')
assert.match(admin, /accountAdmin\}\/import/, '要能上传名单')
assert.match(admin, /accountAdmin\}\/list/, '要能看账号列表')
// 初始密码 = 工号，页面必须明确告诉管理员
assert.match(admin, /accountAdmin\.initialPasswordNote/,
  '导入后必须提示「初始密码就是工号，要让老师改」')
t('管理页：模板下载 / 上传导入 / 账号列表 / 初始密码提示')


/* ---------------- 四、Host 的 /status 必须去问云端 ---------------- */

/*
 * 踩过两次同类问题：Host 从**本地会话文件**拼 `/status` 响应，
 * 云端返回的新字段一个都传不到前端。
 * 结果老师改完密码，前端还拿着登录那一刻的旧快照，
 * 永远停在「请先修改初始密码」，界面上根本没有改密入口。
 */
assert.match(hostSrc, /api\/xiaoshigong-auth\/status`/,
  'Host 的 /status 要转发到云端，而不是只读本地会话文件')
assert.match(hostSrc, /mustChangePassword: live\.mustChangePassword === true/,
  '必须把云端的 mustChangePassword 透传出去')
// 云端 401（token 失效/账号停用）要清本地会话，否则前端一直以为还登着
assert.match(hostSrc, /if \(upstream\.status === 401\)[\s\S]{0,300}clearXsgSession\(\)/,
  '云端说 401 时要清掉本地会话')
// 离线兜底也要存这个字段
assert.match(session, /mustChangePassword\?: boolean/,
  '会话文件要存 mustChangePassword，云端连不上时才不会误判')
t('Host /status：转发云端取实时状态，401 清会话，离线有兜底')
/* ---------------- 五、Host 请求云端必须统一走 resolveHostAuthToken ---------------- */

/*
 * 小石工 token 存在**会话文件**里；`cloud-config.json` 里的 `token` 是
 * 早期占位字段，恒为空。
 *
 * 只读 `config.token` 的地方，请求发到云端就没有身份 → 一律 401 →
 * 用户看到「请先登录」，而他明明已经登录了。
 *
 * 这个坑出现过**四次**（forwardMultipart、/status、forwardJsonUpload、
 * import-template），所以现在收成一个函数，并用断言禁止再手写。
 */
assert.match(hostSrc, /async function resolveHostAuthToken/,
  '要有统一的 token 解析入口')
assert.match(hostSrc, /async function resolveHostAuthToken[\s\S]{0,300}readXsgSession\(\)/,
  '解析时必须先读会话文件（那才是真实 token 所在）')

// 反向断言：除去函数内部的兜底，其它地方不得直接用 config.token 做鉴权
const authLines = hostSrc.split('\n')
  .filter(line => /authorization\s*=/.test(line) && /config\.token/.test(line))
assert.equal(authLines.length, 0,
  `不得直接用 config.token 做鉴权（会让请求变成未登录），发现 ${authLines.length} 处：\n`
  + authLines.join('\n'))
t('Host：所有云端请求统一走 resolveHostAuthToken，禁止直接用 config.token')
/* ---------------- 六、写库成功后，刷新列表失败不能变成错误响应 ---------------- */

/*
 * 踩过的真 bug：新增的写法是
 *   send(200, { ok: true, id, students: await cloudListStudents('') })
 *
 * `await` 在参数位置先执行。刷新列表一旦抛异常（401 / 网络抖动 / 超时），
 * `send(200, …)` 根本不执行，异常冒到外层 catch → 用户看到「无法保存 · 请先登录」，
 * 但**数据其实已经进库了**。他会重试，然后撞唯一约束。
 *
 * 现在必须：先拿到写库结果 → 单独 try 刷新列表 → 无论如何都发成功响应。
 */
const hostCode = hostSrc.split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')
assert.doesNotMatch(hostCode, /send\(200, \{[^}]*await cloudListStudents/,
  '不能在 send(...) 的参数里 await 刷新列表 —— 它一失败，成功响应就发不出去，'
  + '而数据其实已经写进库了')
assert.match(hostSrc, /let students: unknown\[\] = \[\][\s\S]{0,200}catch \(refreshError\)[\s\S]{0,200}send\(200, \{ ok: true, id: result\.id, students \}\)/,
  '新增：刷新列表失败要吞掉，照样返回成功')
assert.match(hostSrc, /let updated: unknown\[\] = \[\][\s\S]{0,200}catch \(refreshError\)/,
  '修改：同样要吞掉刷新失败')
assert.match(hostSrc, /let remaining: unknown\[\] = \[\][\s\S]{0,200}catch \(refreshError\)/,
  '删除：同样要吞掉刷新失败')
t('写库成功 ≠ 刷新列表成功：刷新失败不能把成功响应顶掉')
/* ---------------- 七、换账号必须换数据 ---------------- */

/*
 * 用户实测：「切换到 admin 账号，学生资料里的权限还是上一个账号的」。
 *
 * 两层原因：
 *   ① localStorage 缓存键是固定的，没记是谁的
 *   ② CloudStudentPanel 的状态（学生列表/字段/字典）在换账号时不会重置
 *      （工作台标签页常驻，组件没卸载）
 *
 * 结果是**把上一个人的数据摆在了新用户面前** —— 看起来像权限失效，
 * 实际是数据串了，比"没刷新"严重得多。
 */
assert.match(profile, /owner\?: string/, '缓存要记下属于哪个登录用户')
assert.match(profile, /if \(\(parsed\.owner \?\? ''\) !== currentOwner\)/,
  '读缓存时要校验归属，不是当前用户的直接丢掉')
assert.match(profile, /owner: loginHubSnapshot\(\)\.extra\.xiaoshigong\.displayName/,
  '写缓存时统一盖上当前用户的戳')
assert.match(profile, /key=\{`cloud-\$\{currentOwner\}`\}/,
  '面板要以当前用户为 key —— 换账号时整块重新挂载，状态和缓存一起重置')
t('换账号：缓存校验归属 + 面板按用户重新挂载')
/* ---------------- 十、改密面板必须有「退出」 ---------------- */

/*
 * 用户实测反馈：「首次登录没改密码的情况下，没有退出按钮」。
 *
 * 改密面板一出现就占满整个小石工选项卡。如果只给「修改密码」，
 * 老师登错了账号（用了别人的工号）就卡死在这儿 ——
 * 既进不去（没改密码拿不到数据），也退不出来（面板里没有退出），
 * 只能关掉整个 DSH。这是很实在的可用性问题。
 */
const hubDialog = read('LoginHubDialog.tsx')
const changePane = hubDialog.slice(hubDialog.indexOf('function ChangePasswordPane'))
const paneBody = changePane.slice(0, changePane.indexOf('/* 易班'))
assert.match(paneBody, /data-dcu-xsg-changepw-logout=""/,
  '改密面板里要有退出按钮')
assert.match(paneBody, /logoutXiaoshigong\(\)/,
  '退出按钮要真的清会话（不是只关弹窗）')
t('改密面板：有退出按钮，登错账号能退出来')

console.log('\n✓ 账号管理前端约定全部到位')
