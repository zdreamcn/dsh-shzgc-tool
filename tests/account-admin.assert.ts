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

console.log('\n✓ 账号管理前端约定全部到位')
