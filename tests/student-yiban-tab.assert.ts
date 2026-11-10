/**
 * 本地学生详情里的「易班信息」选项卡（需求）。
 *
 * 需求：
 *   ① 详情弹框最上面加一层选项卡：本地资料 / 易班信息
 *   ② 易班信息用**身份证号**匹配同一个人
 *   ③ 匹配不到显示「易班系统中未找到该学生」
 *   ④ 点开选项卡时才请求
 *   ⑤ 易班信息只读（切过去只留「关闭」）
 *   ⑥ 复用教务那一整套（StudentDetailContent）
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const t = (m: string): void => { console.log(`✓ ${m}`) }
const read = (p: string): string =>
  readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8')

const view = read('client/StudentProfileView.tsx')
const form = read('client/StudentFormPanel.tsx')
const source = read('client/student-source.ts')
const locales = read('client/locales.ts')

// ① 第一层选项卡
assert.match(form, /className="dcu-stf-top-tabs"/, '要有第一层选项卡')
// 选项卡 id 已从 local 改为 cloud：数据在云端，名字不该再叫本地。
assert.match(form, /data-dcu-stf-top-tab="cloud"[\s\S]{0,200}data-dcu-stf-top-tab="yiban"/, '两个选项卡：云端/易班')
assert.match(view, /const \[topTab, setTopTab\] = useState<'cloud' \| 'yiban'>\('cloud'\)/, '默认停在云端资料')
t('选项卡：详情顶部有「云端资料 / 易班信息」两层')

// ② 只在详情里显示（新增没有）
assert.match(view, /yibanSlot=\{editingId === '' \? undefined : <YibanTab/, '新增时不显示易班选项卡')
t('范围：只在详情里出现，新增没有')

// ③ 用身份证匹配
assert.match(source, /export async function findYibanStudentId/, '要有按身份证找学生的方法')
assert.match(source, /idCard: string/, '入参用身份证')
t('匹配：按身份证号查易班')

// ④ 兜底：身份证查不到时带上班级再试一次
assert.match(source, /matchedBy: 'idCard' \| 'classAndIdCard' \| 'none'/, '要区分匹配方式')
assert.match(source, /① 只传身份证[\s\S]{0,400}② 兜底/, '先只传身份证，再兜底')
assert.match(source, /const second = await fetchStudentList\(\{[\s\S]{0,200}idCard,/, '兜底带上学院/专业/班级')
t('兜底：身份证查不到再带班级试一次')

// ⑤ 空身份证不发请求
assert.match(view, /if \(idCard === ''\) \{[\s\S]{0,80}setState\('nocert'\)/, '空身份证直接提示')
assert.match(locales, /'student\.yibanNoCert': '本地无身份证号，无法匹配易班'/, '提示文案要对')
t('空值：本地无身份证时直接提示，不发请求')

// ⑥ 匹配不到明说
assert.match(locales, /'student\.yibanNotFound': '易班系统中未找到该学生'/, '要有未找到文案')
assert.match(view, /setState\('empty'\)/, '找不到要进 empty 状态')
t('未找到：显示「易班系统中未找到该学生」')

// ⑦ 点开才请求（useEffect 里没有预加载）
assert.match(view, /function YibanTab[\s\S]{0,2000}useEffect\(\(\) => \{[\s\S]{0,300}findYibanStudentId/,
  '请求在 YibanTab 的 effect 里')
/* 组件只在切到 yiban 时渲染 → 天然做到「点开才请求」 */
assert.match(form, /\{topTab === 'yiban' && yibanSlot !== undefined/, '只有切到易班才渲染内容')
t('懒加载：切到易班选项卡才发请求')

// ⑧ 只读：切过去只留「关闭」
assert.match(form, /\{topTab === 'yiban'\s*\n\s*\? null/, '易班页隐藏编辑相关按钮')
assert.match(form, /data-dcu-stf-close=""/, '「关闭」始终存在')
t('只读：易班页只剩「关闭」')

// ⑨ 复用教务那一整套
assert.match(view, /function StudentDetailContent/, '内容抽成可复用组件')
/* 两处都用同一个组件（YibanTab 在前、定义在后，所以分开断言） */
assert.match(view, /function YibanTab[\s\S]{0,3000}<StudentDetailContent t=\{t\} id=\{yibanId\} \/>/,
  '易班页复用同一份内容组件')
assert.match(view, /function StudentDetailDialog[\s\S]{0,1500}<StudentDetailContent t=\{t\} id=\{id\} known=\{known\} \/>/,
  '教务详情也用它')
t('复用：易班页和教务详情共用 StudentDetailContent')

console.log('\n✓ 易班信息选项卡：身份证匹配、可兜底、懒加载、只读、复用教务详情')
