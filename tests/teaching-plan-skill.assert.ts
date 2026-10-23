import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  TEACHING_PLAN_SKILL,
  lessonPlanIntent,
  readSkillDescription,
  registerTeachingPlanSkill,
  skillBody,
  teachingPlanSkillDirectory,
} from '../src/teaching-plan-skill.ts'
import { isLessonDesignSession, markLessonDesignSession, resetLessonDesignSessions } from '../src/lesson-design-sessions.ts'

// ---- 随包技能目录：模板、脚本、参考文档必须齐全 ----
const directory = teachingPlanSkillDirectory()
for (const file of [
  'SKILL.md',
  'assets/石河子工程职业技术学院教案模板.docx',
  'scripts/fill_lesson_plan.py',
  'references/template-structure.md',
  'references/writing-guide.md',
]) {
  assert.ok(existsSync(join(directory, file)), `内置技能必须随包携带 ${file}`)
}
// 模板是唯一版式基准，必须是真的 docx（zip 头 PK），不能是空壳占位文件。
const template = readFileSync(join(directory, 'assets/石河子工程职业技术学院教案模板.docx'))
assert.equal(template.subarray(0, 2).toString('latin1'), 'PK', '教案模板必须是有效的 docx（zip）文件')
assert.ok(template.length > 100_000, '教案模板必须带完整版式，不能是空文档')

// ---- SKILL.md 解析 ----
const markdown = readFileSync(join(directory, 'SKILL.md'), 'utf8')
assert.match(markdown, /^---\r?\n[\s\S]*?\r?\n---/, 'SKILL.md 必须有 YAML frontmatter')
const description = readSkillDescription(markdown)
assert.ok(description.length > 40, '技能描述必须足够长，供模型路由')
assert.ok(description.includes('石河子工程职业技术学院'), '技能描述必须点明本校')
assert.doesNotMatch(description, /^['"]|['"]$/, '描述必须去掉成对引号')
const body = skillBody(markdown)
assert.ok(body.length > 1000, '技能正文必须包含完整工作流')
assert.doesNotMatch(body, /^---/, '技能正文不得包含 frontmatter')
assert.ok(body.includes('fill_lesson_plan.py'), '技能正文必须说明填充脚本')
assert.ok(body.includes('data.json'), '技能正文必须说明 data.json 结构')

// 缺 frontmatter 或 description 时必须报错，不能静默注册一个空技能。
assert.throws(() => readSkillDescription('# 无 frontmatter'), /frontmatter/)
assert.throws(() => readSkillDescription('---\nname: x\n---\n正文'), /description/)

// ---- 工具调用意图识别：只认「产出教案」的两类信号 ----
assert.equal(lessonPlanIntent({ name: 'pwsh', arguments: { command: 'python scripts/fill_lesson_plan.py --data a.json --out b.docx' } }), 'script')
assert.equal(lessonPlanIntent({ name: 'bash', arguments: { command: 'python3 fill_lesson_plan.py --list' } }), 'script')
assert.equal(lessonPlanIntent({ name: 'pwsh', arguments: { command: 'python -c "import docx"' } }), undefined, '其它命令不得被拦')
assert.equal(lessonPlanIntent({ name: 'read', arguments: { file_path: 'scripts/fill_lesson_plan.py' } }), undefined, '读脚本不算产出教案')
assert.equal(lessonPlanIntent({ name: 'write', arguments: { file_path: 'C:/x/张梦翔-《光伏》-教案.docx' } }), 'document')
assert.equal(lessonPlanIntent({ name: 'edit', arguments: { file_path: 'C:/x/教学设计.docx' } }), 'document')
assert.equal(lessonPlanIntent({ name: 'write', arguments: { file_path: 'C:/x/课程总结.docx' } }), undefined, '与教案无关的 docx 不得被拦')
assert.equal(lessonPlanIntent({ name: 'write', arguments: { file_path: 'C:/x/lesson.json' } }), undefined, 'data.json 必须允许写')
assert.equal(lessonPlanIntent({ name: 'write', arguments: { file_path: 'C:/x/a.txt' } }), undefined)
assert.equal(lessonPlanIntent({ name: 'pwsh', arguments: null }), undefined)
assert.equal(lessonPlanIntent({ name: 'pwsh', arguments: {} }), undefined)

// ---- 会话登记表：LRU 与容量 ----
{
  resetLessonDesignSessions()
  assert.equal(isLessonDesignSession('a'), false)
  markLessonDesignSession('a')
  assert.equal(isLessonDesignSession('a'), true)
  markLessonDesignSession('')
  assert.equal(isLessonDesignSession(''), false, '空 id 不得登记')
  resetLessonDesignSessions()
  assert.equal(isLessonDesignSession('a'), false, '重置必须清空')
}

// ---- 注册行为：三个扩展点都必须挂上 ----
{
  const sections: { name: string; order: number; text: string }[] = []
  const providers: (() => unknown)[] = []
  const guards: ((exec: { name: string; arguments: unknown; agent?: { id: string } }) => string | undefined)[] = []
  const listeners: { name: string; listener: (...args: unknown[]) => void }[] = []
  const services: Record<string, unknown> = {
    skills: { registerProvider: (create: () => unknown) => { providers.push(create); return () => {} } },
    systemPrompt: { section: (section: { name: string; order: number; text: string }) => { sections.push(section); return () => {} } },
    tools: { guard: (guard: (exec: { name: string; arguments: unknown; agent?: { id: string } }) => string | undefined) => { guards.push(guard); return () => {} } },
  }
  const ctx = {
    logger: { warn: () => {}, info: () => {} },
    get: (name: string) => services[name],
    inject: (_deps: string[], callback: (scope: unknown) => void) => {
      callback({ get: (name: string) => services[name], effect: (mount: () => unknown) => { mount() } })
    },
    effect: (mount: () => unknown) => { mount() },
    on: (name: string, listener: (...args: unknown[]) => void) => { listeners.push({ name, listener }); return () => {} },
  }
  registerTeachingPlanSkill(ctx as never)
  resetLessonDesignSessions()

  assert.equal(sections.length, 1, '必须注册一条教案技能系统提示')
  assert.equal(sections[0].name, 'michengai:teaching-plan-skill')
  assert.ok(sections[0].text.includes(TEACHING_PLAN_SKILL), '提示必须点名技能')
  assert.ok(sections[0].text.includes('resourceBase'), '提示必须说明资源目录随包内置')
  assert.ok(sections[0].order > 0 && sections[0].order < 900, '提示必须排在工具说明之前')

  assert.equal(providers.length, 1, '必须注册一个技能提供方')
  const provider = providers[0]() as { name: string; list: () => Promise<readonly { name: string; resourceBase: { kind: string; path: string } }[]>; get: (candidate: unknown) => Promise<{ content: string }> }
  assert.equal(provider.name, 'shzgczyjsxy-tool')
  const candidates = await provider.list()
  assert.equal(candidates.length, 1)
  assert.equal(candidates[0].name, TEACHING_PLAN_SKILL)
  assert.equal(candidates[0].resourceBase.kind, 'directory')
  assert.equal(candidates[0].resourceBase.path, directory, '资源目录必须指向随包技能目录')
  const loaded = await provider.get(candidates[0])
  assert.ok(loaded.content.length > 1000, '加载必须返回完整技能正文')

  assert.equal(guards.length, 1, '必须注册教案守卫')
  const guard = guards[0]
  const session = { id: 'session-a' }
  // 未登记为教学设计会话：普通对话，任何教案产出都不拦。
  assert.equal(guard({ name: 'pwsh', arguments: { command: 'python fill_lesson_plan.py --data a.json' }, agent: session }), undefined, '非教学设计会话不得被拦')
  assert.equal(guard({ name: 'write', arguments: { file_path: '张老师-《光伏》-教案.docx' }, agent: session }), undefined, '非教学设计会话写教案不得被拦')

  // 登记为教学设计会话后：未加载技能即产出教案被拒。
  markLessonDesignSession('session-a')
  assert.match(String(guard({ name: 'pwsh', arguments: { command: 'python fill_lesson_plan.py --data a.json' }, agent: session })), /必须先加载技能/)
  assert.match(String(guard({ name: 'write', arguments: { file_path: '张老师-《光伏》-教案.docx' }, agent: session })), /必须先加载技能/)
  // 与教案无关的调用仍不受影响
  assert.equal(guard({ name: 'write', arguments: { file_path: 'lesson.json' }, agent: session }), undefined)
  assert.equal(guard({ name: 'pwsh', arguments: { command: 'git status' }, agent: session }), undefined)
  assert.equal(guard({ name: 'write', arguments: { file_path: '课程总结.docx' }, agent: session }), undefined, '与教案无关的 docx 不得被拦')

  // 加载技能后放行——只有成功结果才算
  const resultListener = listeners.find(item => item.name === 'tools/result')?.listener
  assert.ok(resultListener !== undefined, '必须监听技能加载结果')
  resultListener({ name: 'skill', arguments: { name: TEACHING_PLAN_SKILL }, agent: session }, { isError: true })
  assert.match(String(guard({ name: 'pwsh', arguments: { command: 'python fill_lesson_plan.py --data a.json' }, agent: session })), /必须先加载技能/, '加载失败不得放行')
  resultListener({ name: 'skill', arguments: { name: TEACHING_PLAN_SKILL }, agent: session }, { isError: false })
  assert.equal(guard({ name: 'pwsh', arguments: { command: 'python fill_lesson_plan.py --data a.json' }, agent: session }), undefined, '加载成功后必须放行')
  assert.equal(guard({ name: 'write', arguments: { file_path: '张老师-《光伏》-教案.docx' }, agent: session }), undefined, '加载成功后写教案也必须放行')
  // 其它会话不受影响：登记与加载都不能串
  markLessonDesignSession('session-b')
  assert.match(String(guard({ name: 'pwsh', arguments: { command: 'python fill_lesson_plan.py --data a.json' }, agent: { id: 'session-b' } })), /必须先加载技能/, '会话之间的放行不能串')
  // 加载其它技能不算
  resultListener({ name: 'skill', arguments: { name: 'lesson-plan' }, agent: { id: 'session-b' } }, { isError: false })
  assert.match(String(guard({ name: 'pwsh', arguments: { command: 'python fill_lesson_plan.py' }, agent: { id: 'session-b' } })), /必须先加载技能/, '加载其它技能不得放行')
  // 取不到会话时不拦（子代理等场景宁可放过）
  assert.equal(guard({ name: 'pwsh', arguments: { command: 'python fill_lesson_plan.py' } }), undefined)
}

// ---- 宿主缺少技能服务时不得让插件崩溃 ----
{
  const ctx = {
    logger: { warn: () => {}, info: () => {} },
    get: () => undefined,
    inject: (_deps: string[], callback: (scope: unknown) => void) => { callback({ get: () => undefined, effect: (mount: () => unknown) => { mount() } }) },
    effect: (mount: () => unknown) => { mount() },
    on: () => () => {},
  }
  assert.doesNotThrow(() => { registerTeachingPlanSkill(ctx as never) })
}

console.log('✓ 内置教案技能：随包资源、SKILL.md 解析、注册、系统提示与「必须加载技能」守卫全部通过')
