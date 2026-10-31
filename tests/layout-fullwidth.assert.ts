/**
 * 页面内容区要撑满，不再左右留白。
 *
 * ## 背景
 *
 * 用户反馈：「学校课表和教学设计的界面，不用两边留白了，参考下学生工作的界面」。
 *
 * 查明两处宽度限制：
 *
 *   - `WorkspaceContainer` 的 `.dcu-ws-timetable{max-width:1080px;margin:0 auto}`
 *   - `LessonDesignView` 的 `.dcu-ld{...max-width:920px;margin:0 auto}`
 *
 * 学生工作的页面（`.dcu-sp-page`）没有这类限制，所以能撑满。
 * 现在两处都去掉，与之一致。
 *
 * ## 注意
 *
 * `@media (max-width:900px)` 这种是**响应式断点**，不是宽度上限，不能一并去掉。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const t = (m: string): void => { console.log(`✓ ${m}`) }
const read = (p: string): string =>
  readFileSync(new URL(`../src/client/${p}`, import.meta.url), 'utf8')

// 学校课表：撑满
const container = read('WorkspaceContainer.tsx')
assert.match(container, /\.dcu-ws-timetable\{width:100%\}/, '学校课表要撑满宽度')
assert.doesNotMatch(
  container,
  /\.dcu-ws-timetable\{max-width/,
  '学校课表不能再限制 max-width',
)
t('学校课表：撑满内容区，不再左右留白')

// 教学设计：撑满
const lesson = read('LessonDesignView.tsx')
const ldRule = /\.dcu-ld\{[^}]*\}/.exec(lesson)
assert.ok(ldRule !== null, '要能找到 .dcu-ld 规则')
assert.match(ldRule[0], /width:100%/, '教学设计要 width:100%')
assert.doesNotMatch(ldRule[0], /max-width:\d+px/, '教学设计不能再限制 max-width')
assert.doesNotMatch(ldRule[0], /margin:0 auto/, '教学设计不能再居中留白')
t('教学设计：撑满内容区，不再左右留白')

// 学生工作的页面作为参照系，本来就不该有宽度上限
const student = read('StudentProfileView.tsx')
const spRule = /\.dcu-sp-page\{[^}]*\}/.exec(student)
assert.ok(spRule !== null, '要能找到 .dcu-sp-page 规则')
assert.doesNotMatch(spRule[0], /max-width/, '学生资料页不应有宽度上限')
t('参照：学生工作页面本来就没有宽度上限')

/*
 * 其余 max-width 必须都是响应式断点（@media），不是布局宽度限制。
 */
for (const [label, file] of [
  ['学校课表', 'TimetableView.tsx'],
  ['教学设计', 'LessonDesignView.tsx'],
] as const) {
  const src = read(file)
  // 找所有 max-width，检查是不是都在 @media 里
  const all = [...src.matchAll(/max-width:(\d+)px/g)]
  for (const hit of all) {
    const before = src.slice(Math.max(0, hit.index! - 60), hit.index!)
    // 900px 这类断点是允许的；布局上限（>=900 的容器宽度）在 @media 外则不允许
    if (Number(hit[1]) >= 900 && !before.includes('@media')) {
      assert.fail(`${label} 里还有布局宽度限制 max-width:${hit[1]}px`)
    }
  }
}
t('其余 max-width 都是响应式断点，不是布局限制')

console.log('\n✓ 布局：学校课表与教学设计撑满内容区，与其他页面一致')
