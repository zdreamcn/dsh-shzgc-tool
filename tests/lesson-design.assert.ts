import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { en, zh } from '../src/client/locales.ts'

const read = (path: string): string => readFileSync(new URL(`../src/client/${path}`, import.meta.url), 'utf8')
const sidebar = read('CodexSidebar.tsx')
const panel = read('WorkspacePanel.tsx')
const view = read('LessonDesignView.tsx')
const form = read('lesson-design-form.ts')
const client = read('index.ts')
const host = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8')
const skillSrc = readFileSync(new URL('../src/teaching-plan-skill.ts', import.meta.url), 'utf8')
const skillConstants = readFileSync(new URL('../src/skill-constants.ts', import.meta.url), 'utf8')

// ---- 侧栏：教师工作下新增「教学设计」----
const teacherEntries = sidebar.slice(sidebar.indexOf('const TEACHER_MENU_ENTRIES'), sidebar.indexOf('const GROUP_ENTRIES'))
assert.match(teacherEntries, /key: 'lesson-design'/, '教师工作必须新增「教学设计」子项')
assert.match(teacherEntries, /label: 'sidebar\.lessonDesign'/, '子项文案必须走词典')
assert.match(teacherEntries, /id: 'lesson-design'[^}]*kind: 'builtin'/, '教学设计必须打开工作台的 builtin 选项卡')
assert.equal(zh['sidebar.lessonDesign'], '教学设计', '侧栏入口必须叫「教学设计」')
// 教学设计只读用户自己填的内容，不依赖教务登录；加守卫会让它白白弹登录框。
// （守卫已从 guardedTeacherRun 改名为 guardedRun(service, …)，这里按语义判断而不是按函数名。）
// 切片只到「教学设计」那一条结束，后面的注释块也提到了 requireLogin，不能一并算进来。
const lessonEntry = teacherEntries.slice(teacherEntries.indexOf("key: 'lesson-design'"))
  .split('\n').slice(0, 1).join('\n')
assert.doesNotMatch(lessonEntry, /guardedRun|requireLogin/, '教学设计不得走登录守卫')
assert.match(teacherEntries, /guardedRun\('jw', \(\) => \{\s*openWorkspaceTab\(\{ id: 'timetable'/, '学校课表仍必须保留教务登录守卫')
assert.match(sidebar, /function LessonDesignIcon[\s\S]*?<NotebookPen size=\{size\} className=\{className\} strokeWidth=\{1\.6\}/, '教学设计必须使用笔记本图标（lucide NotebookPen）')

// ---- 工作台：按选项卡 id 渲染自有页面 ----
assert.match(panel, /import \{ LessonDesignView \}/, '工作台必须引入教学设计页面')
assert.match(panel, /tab\.id === 'lesson-design'[\s\S]*?<LessonDesignView t=\{t\} startPromptSession=\{host\?\.startPromptSession\}/, '教学设计选项卡必须渲染表单并接上生成通道')
assert.match(panel, /startPromptSession\?: \(prompt: string\) => Promise<void>/, '工作台必须声明提示词通道')

// ---- 十五个问题：字段、编号与分组 ----
const fields = [
  'courseName', 'teacherName', 'classes', 'majors', 'writeDate', 'totalWeeks', 'sessionsPerWeek',
  'hoursPerSession', 'location', 'prerequisite', 'studentLevel', 'studentProfile', 'chapters',
  'academicYear', 'semester',
] as const
for (const field of fields) {
  assert.match(form, new RegExp(`'${field}'`), `字段清单必须包含 ${field}`)
  // 单行/多行字段走 textField / areaField 助手，下拉档位字段直接写 data-dcu-ld-field。
  assert.match(
    view,
    new RegExp(`(data-dcu-ld-field="${field}"|textField\\('${field}'|areaField\\('${field}')`),
    `界面必须渲染 ${field} 的输入项`,
  )
}
assert.match(form, /export const LESSON_DESIGN_FIELDS = \[[\s\S]*?'courseName'[\s\S]*?'semester',\s*\] as const/, '字段顺序必须以问题一…问题十五为准')
// 编号：基本信息 1-5、14、15；课时安排 6-9；学情 10-12；课程内容 13。
// 单行/多行字段把编号作为第二个参数传给助手；下拉档位字段直接写 index={N}。
for (const [index, label] of [
  [1, 'courseName'], [2, 'teacherName'], [3, 'classes'], [4, 'majors'], [5, 'writeDate'],
  [6, 'totalWeeks'], [7, 'sessionsPerWeek'], [8, 'hoursPerSession'], [9, 'location'],
  [10, 'prerequisite'], [11, 'studentLevel'], [12, 'studentProfile'], [13, 'chapters'],
  [14, 'academicYear'], [15, 'semester'],
] as const) {
  assert.ok(
    view.includes(`'${label}', ${index},`) || view.includes(`data-dcu-ld-field="${label}"`)
      && view.slice(view.indexOf(`data-dcu-ld-field="${label}"`)).slice(0, 200).includes(`index={${index}}`),
    `问题${index}必须编号为 ${String(index).padStart(2, '0')}`,
  )
}
for (const key of ['lessonDesign.group.basic', 'lessonDesign.group.plan', 'lessonDesign.group.students', 'lessonDesign.group.content'] as const) {
  assert.ok((zh[key] as string).length > 0, `${key} 必须有中文分组标题`)
}

// ---- 选项口径：严格按需求给的三/四档 ----
assert.match(form, /export type TotalWeeksChoice = '18' \| '16' \| '12' \| 'custom'/, '教学周数必须是 18/16/12 周 + 自行输入')
assert.match(form, /export type SessionsPerWeekChoice = '2' \| '1' \| 'custom'/, '一周次数必须是 2 次/1 次 + 自行输入')
assert.match(form, /export type HoursPerSessionChoice = '4' \| '2' \| '6' \| 'custom'/, '一次课学时必须是 4/2/6 学时 + 自行输入')
assert.match(form, /export type StudentLevel = 'college' \| 'joint' \| 'vocational'/, '培养层次必须是专科 / 3+2 联合培养 / 职业本科')
assert.match(form, /export type TermChoice = '1' \| '2'/, '学期必须是一 / 二两档')
assert.equal(zh['lessonDesign.choice.college'], '专科')
assert.equal(zh['lessonDesign.choice.joint'], '3+2 联合培养')
assert.equal(zh['lessonDesign.choice.vocational'], '职业本科')
// 授课地点按要求允许留空
assert.doesNotMatch(form, /push\('location'/, '授课地点不得作为必填校验')

// ---- 校验与提示词 ----
assert.match(form, /normalizeAcademicYear/, '学年必须按 2026-2027 校验')
assert.match(form, /end !== start \+ 1/, '学年前后两年必须连续')
assert.match(form, /normalizeIsoDate/, '撰写时间必须校验为合法日期')
assert.match(form, /formatChineseDate/, '撰写时间必须按「YYYY年MM月DD日」展示')
assert.match(form, /parsePositiveInt/, '自定义档位必须是正整数')
assert.match(form, /export function validateLessonDesign/, '必须有表单校验')
assert.match(form, /export function buildLessonDesignPrompt/, '必须能拼装提示词')
assert.match(form, /value\.trim\(\) === ''\) return/, '留空的可选项不得在提示词里留下占位')
assert.match(form, /LESSON_DESIGN_STORAGE_KEY = 'dsh-codex-ui\.lesson-design\.v1'/, '草稿必须使用固定存储键')
assert.match(form, /export function parseLessonDesign/, '草稿读取必须容错')

// ---- 生成通道：与连接器示例 Prompt 共用同一条路径 ----
assert.match(client, /startPromptSessionWith\(ctx, t, promptText, CONNECTOR_PROMPT_KEYS\)/, '连接器 Prompt 必须复用共用通道')
assert.match(client, /startLessonDesignPromptSession[\s\S]*?LESSON_DESIGN_PROMPT_KEYS/, '教学设计必须有自己的错误文案口径')
assert.match(client, /startPromptSession: startLessonDesignPromptSession/, '工作台必须拿到教学设计的生成通道')
assert.match(view, /startPromptSession\(buildLessonDesignPrompt\(draft, key => t\(key\)\)\)/, '点生成必须把表单内容拼成提示词')
assert.match(view, /userErrorText\(error, t\)/, '生成失败必须显示本地化原因，不得一律吞成「重试」')
assert.match(view, /browserStorage\(\)/, '草稿必须复用统一的浏览器存储访问器')

// ---- 生成必须调用内置教案技能 ----
// 提示词首尾都点名技能：模型看到的第一行和最后一行都指向同一个技能，不能只写在一处。
assert.match(form, /import \{ TEACHING_PLAN_SKILL \} from '\.\.\/skill-constants\.ts'/, '提示词必须引用技能常量，不得手写技能名')
assert.match(form, /prompt\.intro'\)\.replace\('\{skill\}', TEACHING_PLAN_SKILL\)/, '提示词开头必须点名教案技能')
assert.match(form, /prompt\.outro'\)\.replace\('\{skill\}', TEACHING_PLAN_SKILL\)/, '提示词结尾必须点名教案技能')
assert.match(zh['lessonDesign.prompt.intro'], /\{skill\}/, '开头文案必须留技能占位符')
assert.match(zh['lessonDesign.prompt.outro'], /\{skill\}/, '结尾文案必须留技能占位符')
assert.match(zh['lessonDesign.prompt.outro'], /fill_lesson_plan\.py/, '结尾必须点名填充脚本，堵住自行排版')
assert.match(zh['lessonDesign.prompt.outro'], /不得自行排版/, '结尾必须禁止自行排版')
// 技能常量与随包技能目录同名，改一处不会让模型按错名字加载。
assert.match(skillConstants, /TEACHING_PLAN_SKILL = 'shzgczyjsxy-teaching-plan-zmx'/, '技能常量必须是随包技能名')
assert.ok(existsSync(new URL('../skills/shzgczyjsxy-teaching-plan-zmx/SKILL.md', import.meta.url)), '技能必须随包发布')
// 生成后必须把会话登记成「教学设计发起」，否则守卫不知道要拦。
assert.match(client, /markLessonDesignSessionOnHost\(sessionId\)/, '写草稿后必须登记会话')
assert.match(client, /lessonDesignSession/, '登记必须走 Host 接口')
assert.match(host, /lessonDesignSessionEndpoint/, 'Host 必须注册教学设计会话接口')
assert.match(host, /markLessonDesignSession\(sessionId\)/, 'Host 必须落库登记')
assert.match(skillSrc, /isLessonDesignSession\(sessionId\)/, '守卫必须按登记判定范围')

// ---- 文案：中英齐备且占位符一致 ----
for (const [key, value] of Object.entries(en)) {
  assert.doesNotMatch(value, /[\u3400-\u9fff]/, `英文词典 ${key} 不得残留中文`)
  const zhParams = [...zh[key as keyof typeof zh].matchAll(/\{([^}]+)\}/g)].map(match => match[1]).sort()
  const enParams = [...value.matchAll(/\{([^}]+)\}/g)].map(match => match[1]).sort()
  assert.deepEqual(enParams, zhParams, `中英文词典 ${key} 的占位符必须一致`)
}

console.log('✓ 教学设计：侧栏入口、十五项字段、选项口径、校验、草稿持久化与生成通道全部通过')
