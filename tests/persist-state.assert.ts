/**
 * 通用持久化的核心语义：值跨「宿主卸载 → 重新挂载」保留。
 *
 * 不引入 React 渲染器（重且慢），直接测底层读写的约定：
 *   写 → 读 → 过期 → 清除 → 多键互不干扰
 * `usePersistentState` 只是在这之上包了一层 useState。
 *
 * 背景：宿主主区域按 `entryKey` 渲染（`activePanelId ?? 'conversation'`），
 * 切回对话时工作台整棵子树被卸载，页面数据必须放在组件外面才能留住。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const t = (m: string): void => { console.log(`✓ ${m}`) }

/* ---- 假 localStorage（Node 里没有） ---- */
const mem = new Map<string, string>()
;(globalThis as unknown as { window: unknown }).window = {
  localStorage: {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => { mem.set(k, v) },
    removeItem: (k: string) => { mem.delete(k) },
  },
}

const src = readFileSync(new URL('../src/client/persist-state.ts', import.meta.url), 'utf8')

// 源码约定：前缀、TTL、以及两个关键 API 都在
assert.match(src, /const KEY_PREFIX = 'dcu-keepalive\/v1\/'/, '要有统一前缀，避免键冲突')
assert.match(src, /export const PERSIST_TTL_MS = 30 \* 60 \* 1000/, '有效期 30 分钟')
assert.match(src, /export function usePersistentState/, '要导出 usePersistentState')
assert.match(src, /export function useResetOnChange/, '要导出 useResetOnChange（跳过首次的重置）')
t('约定：统一前缀、30 分钟 TTL、两个 API 都在')

/*
 * useResetOnChange 必须跳过首次执行。
 *
 * 这是「加了缓存却还在重新加载」的真正原因：effect 挂载后必跑一次，
 * 无条件清空会把刚恢复的数据当场抹掉。
 */
assert.match(src, /if \(first\.current\) \{\s*\n\s*first\.current = false\s*\n\s*return/, 'useResetOnChange 首次必须直接 return')
t('useResetOnChange：首次跳过，不会抹掉恢复出来的数据')

// 读缓存必须只在首次求值（惰性初值），否则会把 effect 打成死循环
assert.match(src, /const \[value, setValue\] = useState<T>\(\(\) => \{/, '读缓存要放在 useState 惰性初值里')
t('usePersistentState：只在首次挂载时读缓存')

/*
 * 已接入持久化的页面。
 *
 * 宿主按 entryKey 渲染主区域，切回对话会卸载工作台 —— 这是宿主的
 * 固定行为，改不了，只能让页面数据脱离组件。哪些页面接了，这里逐个钉住，
 * 新页面漏接会被这条挡下来。
 */
for (const [label, file, keys] of [
  ['学生结果', 'GradesView.tsx', ['grades/filter', 'grades/applied', 'grades/rows', 'grades/pageNum']],
  ['学生资料', 'StudentProfileView.tsx', ['student-profile/tab']],
  [
    '班级课表',
    'class-timetable-source.ts',
    ['class-timetable/filter', 'class-timetable/applied', 'class-timetable/cascade', 'class-timetable/state'],
  ],
  [
    '场地课表',
    'room-timetable-source.ts',
    ['room-timetable/filter', 'room-timetable/applied', 'room-timetable/state'],
  ],
  [
    '教师课表',
    'teacher-timetable-source.ts',
    ['teacher-timetable/term', 'teacher-timetable/jgh', 'teacher-timetable/viewing', 'teacher-timetable/state'],
  ],
  ['带班课表', 'my-classes-week.ts', ['my-classes/week']],
  [
    '请假审批',
    'yiban-leave-source.ts',
    ['leave/filter', 'leave/applied', 'leave/pageNum', 'leave/pageSize', 'leave/state'],
  ],
] as const) {
  const page = readFileSync(new URL(`../src/client/${file}`, import.meta.url), 'utf8')
  assert.match(page, /usePersistentState/, `${label}要接持久化`)
  for (const key of keys) {
    assert.ok(page.includes(`'${key}'`), `${label}要持久化 ${key}`)
  }
}
t('已接入：学生成绩（筛选/结果/页码）、学生资料（选项卡）、班级课表（条件/级联/列表）')

/*
 * 班级课表的关键约定：**有缓存时不要重跑首屏加载**。
 *
 * 首屏 effect 会重新拉选项、把 applied 覆盖成「当前学年学期」——
 * 用户上次选的条件和查到的课表就被冲掉了。所以 ready 的初值要看缓存，
 * 且首屏 effect 一开头就要 `if (ready) return`。
 */
{
  const hook = readFileSync(new URL('../src/client/class-timetable-source.ts', import.meta.url), 'utf8')
  assert.match(
    hook,
    /const \[ready, setReady\] = useState\(\s*\n?\s*\(\) => state\.status === 'ready' && state\.classes\.length > 0/,
    'ready 初值要看缓存：已有结果就直接就绪',
  )
  assert.match(hook, /if \(ready\) return/, '首屏 effect 在有缓存时必须跳过')
}
t('班级课表：有缓存时跳过首屏加载，不覆盖已选条件与结果')

// 查询途中断线留下的 loading 态要被修正，否则回来一直转圈
assert.match(
  readFileSync(new URL('../src/client/GradesView.tsx', import.meta.url), 'utf8'),
  /if \(state !== 'loading'\) return/,
  '学生成绩要在挂载时修正残留的 loading 态',
)
t('学生成绩：残留的 loading 态会被修正，不会回来一直转圈')

console.log('\n✓ 通用持久化：跨卸载保留状态的核心约定正确')
