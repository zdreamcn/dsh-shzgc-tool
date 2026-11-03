/**
 * 验证「选入学年级 → 当前年级自动同步 + 闪一下」的实现。
 *
 * 这是纯前端行为，用读源码 + 断言来锁住：
 *   ① 只在 enrollYear 的 onChange 里同步
 *   ② 同步后设置 flashField
 *   ③ CSS 动画时长 0.6 秒（0.3s × 2）
 *   ④ outline 不占布局，不会挤动相邻字段
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const t = (m: string): void => { console.log(`✓ ${m}`) }
const form = readFileSync(new URL('../src/client/StudentFormPanel.tsx', import.meta.url), 'utf8')

// ① 联动发生点
assert.match(form, /if \(field\.key === 'enrollYear' && next\.trim\(\) !== ''\) \{/,
  '要在「选入学年级」时触发')
assert.match(form, /onChange\('currentGrade', next\)/, '要把入学年级的值同步给当前年级')
assert.match(form, /setFlashField\('currentGrade'\)/, '要标记当前年级去闪一下')
t('联动：选入学年级 → 当前年级自动同步 + 触发闪烁')

// ② 只在这个时刻同步（不能每次渲染都覆盖）
const syncCount = (form.match(/onChange\('currentGrade'/g) ?? []).length
assert.equal(syncCount, 1, `只应在选入学年级处同步（实际 ${syncCount} 处）`)
/* 不能有 effect 把两者绑死 —— 那样用户手改的值会被冲掉 */
assert.doesNotMatch(form, /useEffect\([^)]*onChange\('currentGrade'/, '不能在 effect 里持续同步，会冲掉用户手改的值')
t('只同步一次：用户之后手改的值不会被覆盖')

// ③ 闪烁状态与定时器
assert.match(form, /const \[flashField, setFlashField\] = useState\(''\)/, '要有闪烁状态')
assert.match(form, /setTimeout\(\(\) => setFlashField\(''\), 600\)/, '0.6 秒后清除（和动画时长一致）')
assert.match(form, /data-flash=\{flashField === field\.key \? 'true' : undefined\}/, '字段要带闪烁标记')
t('闪烁状态：0.6 秒后自动清除，可重复触发')

// ④ CSS 动画
assert.match(form, /@keyframes dcu-stf-flash\{/, '要有闪烁动画')
assert.match(form, /animation:dcu-stf-flash \.3s ease-in-out 2/, '0.3 秒 × 2 次 = 0.6 秒')
assert.match(form, /\.dcu-stf-field\[data-flash="true"\] \.dcu-stf-control\{/, '闪的是输入框外框')
assert.match(form, /outline:2px solid/, '用 outline 而不是 border')
/* outline 不占空间 —— 用 border 会让字段尺寸跳变、把相邻字段挤动 */
assert.doesNotMatch(form, /\[data-flash="true"\][^}]*border:\d/, '不能用 border（会挤动布局）')
t('动画：outline 闪 2 次共 0.6 秒，不挤动布局')

// ⑤ 深色主题 + 无障碍
assert.match(form, /@keyframes dcu-stf-flash-dark/, '深色主题要有对应动画')
assert.match(form, /prefers-reduced-motion: reduce/, '用户设了减少动态效果就不闪')
t('暗色适配 + 尊重「减少动态效果」')

console.log('\n✓ 当前年级联动：选入学年级自动同步、边框闪 0.6 秒、之后可手动改')
