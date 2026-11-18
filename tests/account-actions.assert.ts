/**
 * 统一登录：侧栏底部「登录」按钮 + 三个系统的统一弹窗。
 *
 * ## 改了什么
 *
 * 原来侧栏底部在未登录时直出一排「登录 / 设置 / 意见反馈」，其中「登录」
 * 只是把点击**转发给宿主菜单项**，只能登录 DeepSeek —— 易班、教务没有任何入口，
 * 必须进设置页里分别找。
 *
 * 现在那一排收掉了：
 *   - 「登录」由 `LoginHubButton` 接管，点开的是**统一弹窗**（三个选项卡）；
 *   - 「设置」「意见反馈」交还给宿主自己的菜单 —— 它本来就提供这两项，
 *     我们没必要再画一遍（宿主头像菜单一直存在，之前是我们把它藏了）。
 *   - 右侧三盏固定位置的灯：绿=已登录、黄=过期、红=未登录。
 *
 * 转发宿主的机制本身（`account-actions.ts`）仍然保留：
 * 统一弹窗里 DeepSeek 那一栏还是靠它打开宿主的 OAuth。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { en, zh } from '../src/client/locales.ts'

const read = (p: string): string => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8')
const sidebar = read('client/CodexSidebar.tsx')
const button = read('client/LoginHubButton.tsx')
const dialog = read('client/LoginHubDialog.tsx')
const hub = read('client/login-hub.ts')
const actions = read('client/account-actions.ts')

/* ---------------- 侧栏底部：一个按钮，不是一排 ---------------- */

assert.match(sidebar, /<LoginHubButton t=\{t\} compact=\{visualCompact\} \/>/, '侧栏底部必须渲染统一登录按钮')
assert.doesNotMatch(sidebar, /<AccountActionsRow/, '不再渲染「登录/设置/意见反馈」那一排')
assert.match(sidebar, /<LoginHubDialog t=\{t\} \/>/, '统一登录弹窗必须在侧栏挂一份')

// 宿主自己的「更多」头像菜单不能再被隐藏：设置/意见反馈交还给它。
assert.doesNotMatch(
  sidebar,
  /aria-haspopup="menu"\]\[data-signed-out="true"\]\{display:none\}/,
  '不能继续隐藏宿主的头像菜单，否则设置与意见反馈会失去入口',
)

/* ---------------- 按钮与三盏状态灯 ---------------- */

assert.match(button, /openLoginHub\(\)/, '点按钮必须打开统一登录弹窗')
/*
 * 一个数字角标只知道「几个没登录」，看不出「哪几个」。
 * 所以按钮右侧改成三盏固定位置的灯，一个系统一盏：
 *   绿=已登录、黄=过期、红=未登录。
 */
assert.match(button, /loginLights\(hub\)/, '灯的状态来自登录中心')
assert.match(button, /className="dcu-login-lights"/, '宽态必须有灯组')
assert.match(button, /lights\.map\(/, '三盏灯按系统逐个渲染，不是写死三个')
assert.match(button, /className="dcu-login-light"/, '每盏灯一个元素')
assert.match(button, /data-light=\{light\}/, '灯要带状态属性，CSS 才能上色')
assert.match(button, /data-service=\{id\}/, '灯要带系统标识，方便定位是哪一路掉了')
// 窄轨放不下横排，改竖排三盏。
assert.match(button, /className="dcu-compact-login-stack"/, '窄轨必须竖排三盏灯')
assert.match(sidebar, /\.dcu-login-light\[data-light=in\]\{background:#12a150\}/, '已登录是绿灯')
assert.match(sidebar, /\.dcu-login-light\[data-light=expired\]\{background:#e0a02c\}/, '过期是黄灯')
assert.match(sidebar, /\.dcu-login-light\[data-light=out\]\{background:#d93a3a\}/, '未登录是红灯')
// 读屏用户看不到颜色，无障碍名称必须把三盏灯逐盏念出来。
assert.match(button, /const ariaLabel = `\$\{label\}，\$\{summary\}`/, '无障碍名称要包含三盏灯的状态')
assert.doesNotMatch(button, /dcu-login-hub-badge/, '数字角标已被灯取代，不应再渲染')

/* ---------------- 统一弹窗：四个选项卡 ---------------- */

assert.match(dialog, /LOGIN_SERVICE_ORDER\.map/, '选项卡顺序来自统一的系统列表，不在这里硬编码')
/*
 * 第四个选项卡是小石工账号。
 *
 * 前三个是**外部系统**（宿主的 DeepSeek、学校的易班、学校的教务），
 * 小石工账号是**我们自己的用户体系**，决定“你是谁、能看哪些班”。
 * 放在最后，因为性质不同。
 */
assert.match(
  hub,
  /LOGIN_SERVICE_ORDER: readonly LoginServiceId\[\]\s*=\s*\[[^\]]*'deepseek'[^\]]*'yiban'[^\]]*'jw'[^\]]*'xiaoshigong'/,
  '四个系统顺序：DeepSeek / 易班 / 教务 / 小石工',
)
assert.match(hub, /export type LoginServiceId = 'deepseek' \| 'yiban' \| 'jw' \| 'xiaoshigong'/,
  'LoginServiceId 要含 xiaoshigong')
assert.match(dialog, /<XiaoshigongPane/, '要有小石工账号面板')
// 小石工账号的 token 由 Host 持有，前端不接触
assert.match(hub, /xiaoshigongAuth/, '要走 Host 的 xiaoshigong-auth 接口')
assert.doesNotMatch(hub, /localStorage\.setItem\([^)]*token/,
  'token 不能存进浏览器 localStorage（凭据不出 Host）')
assert.match(dialog, /role="tablist"/, '必须是选项卡结构')
assert.match(dialog, /role="tab"/, '每个系统一个 tab')
assert.match(dialog, /role="tabpanel"/, '选项卡要有对应面板')
assert.match(dialog, /aria-selected=\{hub\.tab === id\}/, '激活的选项卡要正确标记 aria-selected')
// 过期优先激活。
assert.match(hub, /const expired = LOGIN_SERVICE_ORDER\.find\(id => snapshot\.status\[id\]\.kind === 'expired'\)/,
  '有系统过期时优先激活它')
assert.match(hub, /const out = LOGIN_SERVICE_ORDER\.find\(id => snapshot\.status\[id\]\.kind === 'out'\)/,
  '没有过期时激活第一个从未登录的')

/* ---------------- 工号联动：共享工号，不共享密码 ---------------- */

assert.match(dialog, /let sharedStaffId = ''/, '工号要在选项卡之间共享')
assert.match(dialog, /const \[username, setUsername\] = useState\(sharedStaffId\)/, '两条表单都用共享工号做初值')
assert.match(dialog, /sharedStaffId = staffId/, '登录成功后要记住工号给另一条选项卡用')
assert.doesNotMatch(dialog, /sharedPassword|sharedPass/, '密码绝不能共享：两个系统密码经常不同')
/*
 * 工号提示已按用户要求删除。
 *
 * 原来两个工号框上方各有一行「与教务使用同一个工号，密码可能不同」——
 * 用户看懂了共享工号的逻辑后，那句话显得啰嗦，要求去掉。
 *
 * 「共享工号、不共享密码」这个**行为**仍然由上面几条锁住
 *（`sharedStaffId` 共享、`sharedPassword` 禁止），只是不再在界面上说明。
 */
assert.doesNotMatch(dialog, /accountIdHint/, '工号提示已删除（用户要求）')

/* ---------------- 状态：过期与未登录要分开 ---------------- */

assert.match(hub, /\{ kind: 'expired' \}/, '要有独立的过期状态')
assert.match(hub, /\{ kind: 'out' \}/, '要有独立的未登录状态')
assert.match(dialog, /t\('loginHub\.state\.expired'\)/, '过期要有单独的文案')

/* ---------------- 三个系统的登录方式各不相同 ---------------- */

// DeepSeek 只能转发给宿主 OAuth：登录与退出各用各的触发按钮。
// 注意别断言 `invokeAccountAction('signin', …)` 这种字面写法 —— 实现在 forward() 里
// 用一个变量转发，字面量只出现在调用点上，硬套会是假失败。
assert.match(dialog, /forward\('signin', ACCOUNT_TRIGGER_SELECTOR\)/, 'DeepSeek 登录要转发给宿主（未登录菜单）')
assert.match(
  dialog,
  /forward\('signout', ACCOUNT_MENU_SELECTOR\)/,
  'DeepSeek 退出要转发给宿主的「退出登录」，并且用**已登录**菜单的触发按钮',
)
assert.match(
  dialog,
  /await invokeAccountAction\(id, selector\)/,
  '两个动作必须走同一条转发路径，只是换触发按钮',
)
assert.match(dialog, /data-dcu-lh-deepseek-logout/, '已登录时的 DeepSeek 选项卡必须有退出按钮')
/*
 * 两个菜单的选择器不能混用：未登录时按钮带 data-signed-out="true"，
 * 已登录时同一个位置换成头像菜单、没有这个属性。用错就点不到「退出登录」。 */
assert.match(
  actions,
  /ACCOUNT_MENU_SELECTOR = '\[aria-haspopup="menu"\]:not\(\[data-signed-out="true"\]\)'/,
  '已登录菜单要用 :not([data-signed-out="true"]) 选择器',
)
// 退出项要能从宿主菜单里被认出来（中英文两套）。
assert.match(actions, /signout: \['退出登录'/, '必须认得宿主菜单里的「退出登录」项')
// 易班要验证码。
assert.match(dialog, /fetchCaptcha\(/, '易班要拉验证码')
assert.match(dialog, /submitYibanLogin\(\{/, '易班要提交验证码')
// 教务走凭据提交，且允许用已保存的凭据。
assert.match(dialog, /submitJwCredentials\(/, '教务要提交账号密码')
assert.match(dialog, /extra\.hasSavedCredentials !== true/, '存过凭据时允许留空')

/* ---------------- 退出 ---------------- */

assert.match(dialog, /data-dcu-lh-yiban-logout/, '易班已登录时要有退出')
assert.match(dialog, /data-dcu-lh-jw-logout/, '教务已登录时要有退出')
// 退出教务不能顺手删掉已存的账号密码：那会让用户下次连静默重登都没有。
assert.match(hub, /body: JSON\.stringify\(\{ action: 'logout' \}\)/, '退出教务走 logout 动作，只清会话')
assert.doesNotMatch(hub, /method: 'DELETE'/, '退出不能调用 DELETE（那是删除凭据）')

/* ---------------- 刷新策略：不轮询 ---------------- */

assert.doesNotMatch(hub, /setInterval/, '登录态不得定时轮询（易班探测会真的打学校服务器）')
assert.match(hub, /组件首次挂载、打开登录弹窗、/, '刷新时机必须写清楚：首挂、开窗、手动')
// 初值在模块加载时求，必须能容忍没有 DOM 的环境，否则客户端入口整体加载失败。
assert.match(hub, /function hostSignedOut\(\): boolean \{\s*\n\s*try \{/, '读宿主登录态要包 try/catch')
assert.match(hub, /deepseek: hostSignedOut\(\) \?/, 'DeepSeek 初值走安全读法')
assert.match(dialog, /void refreshLoginStatus\(\)/, '打开弹窗时要重查一次状态')
assert.match(dialog, /data-dcu-lh-refresh/, '要有手动「重新检查」')

/* ---------------- 启动自动弹一次 ---------------- */

assert.match(hub, /autoOpened: false/, '要有「本次运行是否已自动弹过」的标记')
assert.match(sidebar, /claimAutoOpen/, '侧栏挂载时申请自动弹窗名额')
assert.match(
  sidebar,
  /if \(signedOutServices\(next\)\.length > 0\) openLoginHub\(\)/,
  '首次进入工作台只要有系统没登录就自动弹一次',
)

/* ---------------- 转发宿主的能力仍然保留 ---------------- */

assert.match(actions, /invokeAccountAction/, '转发宿主的机制仍要保留（DeepSeek 登录靠它）')
assert.match(actions, /\[role="menu"\] button\[role="menuitem"\]/, '必须按宿主菜单项的 role 定位')
assert.match(actions, /text\.startsWith\(label\)/, '菜单项匹配必须用前缀，不能精确相等（设置项带快捷键后缀）')
assert.doesNotMatch(actions, /fetch\(|window\.open|localStorage/, '不得自行发起登录或反馈请求，业务仍在宿主')

/* ---------------- 文案 ---------------- */

for (const key of ['loginHub.title', 'loginHub.tab.deepseek', 'loginHub.tab.yiban', 'loginHub.tab.jw', 'loginHub.sidebarLabel'] as const) {
  assert.ok(zh[key].length > 0, `中文缺文案：${key}`)
  assert.ok((en[key] ?? '').length > 0, `英文缺文案：${key}`)
}
assert.equal(zh['loginHub.sidebarLabel'], '登录')
assert.equal(zh['loginHub.tab.yiban'], '学校易班')
assert.equal(zh['loginHub.tab.jw'], '正方教务')
// 角标与提示里要能插入数字。
assert.match(zh['loginHub.badgeHint'], /\{count\}/, '角标文案要能插入未登录数量')

console.log('✓ 统一登录：一个按钮 + 三盏状态灯 + 三选项卡弹窗、工号联动、退出、不轮询')
