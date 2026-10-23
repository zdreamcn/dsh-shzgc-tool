/**
 * 内置「石河子工程职业技术学院教案生成」技能。
 *
 * 三件事：
 * 1. 把随包发布的技能目录注册成 `skills` 服务里的 bundled 提供方，
 *    这样模型看到的技能说明、资源目录（模板、脚本、参考文档）都来自本插件，
 *    不依赖用户机器上是否另外装过同一份技能。
 * 2. 用一条系统提示段落说明：本校教案必须走这份技能，不得自己排版 docx。
 * 3. 用工具守卫硬性拦住「绕过技能直接产出教案」的调用：
 *    未在本会话加载过该技能时，禁止运行填充脚本或写出教案 .docx。
 *    提示词只能劝，守卫才能保证——这两层缺一层都可能被模型跳过去。
 */
import { readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import { TEACHING_PLAN_SKILL } from './skill-constants.ts'
import { isLessonDesignSession } from './lesson-design-sessions.ts'

/** 技能名必须与 SKILL.md 的 name 一致，否则模型按名字加载会落空。 */
export { TEACHING_PLAN_SKILL }

/** 与宿主 bundled 技能同级的名次；数值越小越优先，600 是宿主给随包技能的固定档。 */
const BUNDLED_SKILL_RANK = 600

/** 提示段落位置：排在计划策略之后、工具说明之前，模型先读规则再看工具。 */
const PROMPT_SECTION_ORDER = 700

/** 记住「哪些会话已加载过本技能」的上限，防止长进程里无限增长。 */
const LOADED_SESSIONS_LIMIT = 500

type SkillCandidate = {
  name: string
  description: string
  invocation: { modelInvocable: boolean; userInvocable: boolean }
  provider: string
  source: string
  rank: number
  resourceBase: { kind: 'directory'; path: string }
  locator: string
}

type SkillDefinition = Omit<SkillCandidate, 'rank' | 'locator'> & { content: string }

type SkillProvider = {
  name: string
  list: () => Promise<readonly SkillCandidate[]>
  get: (candidate: SkillCandidate, options: { signal?: AbortSignal }) => Promise<SkillDefinition | undefined>
}

type SkillRegistry = { registerProvider: (create: () => SkillProvider) => () => void }

type PromptRegistry = {
  section: (section: { name: string; order: number; text: string }) => () => void
}

type ToolExecutionLike = {
  name: string
  arguments: unknown
  agent?: { id: string }
}

type PreToolDecision = { kind: 'allow' } | { kind: 'deny'; reason: string }

type ToolRegistry = {
  guard: (guard: (execution: Readonly<ToolExecutionLike>) => string | undefined) => () => void
}

/**
 * 随包技能目录。
 *
 * 构建产物是 `lib/index.mjs`，技能目录在包根的 `skills/` 下；
 * 用 import.meta.url 推算，安装到 profile 的 node_modules 后仍然成立。
 */
export function teachingPlanSkillDirectory(): string {
  return fileURLToPath(new URL('../skills/shzgczyjsxy-teaching-plan-zmx/', import.meta.url))
}

/** 从 SKILL.md 的 YAML frontmatter 取 description；取不到就让注册失败，不要静默用空描述。 */
export function readSkillDescription(markdown: string): string {
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(markdown)
  if (frontmatter?.[1] === undefined) throw new Error('教案技能的 SKILL.md 缺少 YAML frontmatter')
  const line = /^description:\s*(.*)$/m.exec(frontmatter[1])
  if (line === null) throw new Error('教案技能的 SKILL.md 缺少 description')
  // 允许整行带引号的写法；只去掉成对的首尾引号，不改内容本身。
  const raw = line[1].trim()
  const unquoted = /^(['"])([\s\S]*)\1$/.exec(raw)
  const value = (unquoted === null ? raw : unquoted[2]).trim()
  if (value === '') throw new Error('教案技能的 SKILL.md description 为空')
  return value
}

/** 技能正文：去掉 frontmatter，只留模型要读的指令部分。 */
export function skillBody(markdown: string): string {
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(markdown)
  return (frontmatter === null ? markdown : markdown.slice(frontmatter[0].length)).trim()
}

/** 判断一次工具调用是不是「在产出教案」，而不是普通读写。 */
export function lessonPlanIntent(execution: Readonly<ToolExecutionLike>): 'script' | 'document' | undefined {
  const args = execution.arguments
  if (args === null || typeof args !== 'object') return undefined
  const record = args as Record<string, unknown>
  if (execution.name === 'pwsh' || execution.name === 'bash') {
    const command = typeof record.command === 'string' ? record.command : ''
    if (command.includes('fill_lesson_plan.py')) return 'script'
    // 绕过技能自己用 python-docx 等写教案，同样要拦：命令里出现教案 docx 产物即可。
    if (/\.docx/i.test(command) && /教案|教学设计/.test(command)) return 'document'
    return undefined
  }
  if (execution.name === 'write' || execution.name === 'edit') {
    const path = typeof record.file_path === 'string' ? record.file_path : ''
    if (!/\.docx$/i.test(path)) return undefined
    // 只认教案/教学设计命名的产物；其它 docx 与本校教案无关，不能拦。
    return /教案|教学设计/.test(path) ? 'document' : undefined
  }
  return undefined
}

/**
 * 注册随包教案技能与它的强制约束。
 *
 * `skills` 用可选注入：宿主没有技能服务时插件其余功能照常，
 * 只是这份技能不可用——比整个插件激活失败要好。
 */
export function registerTeachingPlanSkill(ctx: Context): void {
  const directory = teachingPlanSkillDirectory()
  const documentPath = join(directory, 'SKILL.md')
  let markdown: string
  try {
    // 目录缺失说明打包漏了 skills/，属于发布错误，必须显式报出来。
    if (!statSync(directory).isDirectory()) throw new Error('技能目录不是目录')
    markdown = readFileSync(documentPath, 'utf8')
  } catch (error) {
    ctx.logger.warn('[michengai-codex-ui] 内置教案技能不可用（%s）：%s', documentPath, error)
    return
  }

  const description = readSkillDescription(markdown)
  const body = skillBody(markdown)
  const candidate: SkillCandidate = {
    name: TEACHING_PLAN_SKILL,
    description,
    invocation: { modelInvocable: true, userInvocable: true },
    provider: 'shzgczyjsxy-tool',
    source: 'bundled',
    rank: BUNDLED_SKILL_RANK,
    // 资源目录让模型能直接找到模板与填充脚本，不必猜包内路径。
    resourceBase: { kind: 'directory', path: directory },
    locator: documentPath,
  }

  ctx.inject(['skills'], skillCtx => {
    const skills = skillCtx.get('skills') as unknown as SkillRegistry | undefined
    if (skills === undefined || typeof skills.registerProvider !== 'function') {
      ctx.logger.warn('[michengai-codex-ui] 宿主没有 skills 服务，内置教案技能未注册。')
      return
    }
    skillCtx.effect(() => skills.registerProvider(() => ({
      name: 'shzgczyjsxy-tool',
      list: () => Promise.resolve([candidate]),
      async get(_candidate: SkillCandidate) {
        const { rank: _rank, locator: _locator, ...summary } = candidate
        return { ...summary, content: body }
      },
    })), 'michengai-codex-ui: teaching plan skill')
  })

  registerTeachingPlanPrompt(ctx)
  registerTeachingPlanGuard(ctx)
}

/**
 * 系统提示：说明随包技能的存在与用途。
 *
 * 这里只做「告知」——本校教案技能随插件内置、用它生成才符合学校模板。
 * 真正的强制在工具守卫里，而且只作用于教学设计菜单发起的会话；
 * 全局硬性要求会让普通对话里的一句「帮我写份教案」也被拦，那是过度约束。
 */
function registerTeachingPlanPrompt(ctx: Context): void {
  ctx.inject(['systemPrompt'], promptCtx => {
    const prompts = promptCtx.get('systemPrompt') as unknown as PromptRegistry | undefined
    if (prompts === undefined || typeof prompts.section !== 'function') return
    promptCtx.effect(() => prompts.section({
      name: 'michengai:teaching-plan-skill',
      order: PROMPT_SECTION_ORDER,
      text: [
        '本校（石河子工程职业技术学院）教案生成技能 ' + TEACHING_PLAN_SKILL + ' 已随插件内置，模板与填充脚本都在它的 resourceBase 目录下，无需另行安装。',
        '需要按本校模板产出教案/教学设计 .docx 时，先用 skill 工具加载它，再按它的工作流执行：读模板结构 → 编排课次 → 写 data.json → 运行 fill_lesson_plan.py 填充 → 自检后交付。',
        '不要用 python-docx、Word COM 或其它方式自行排版本校教案 .docx，也不要在未加载该技能时跳过它的填充脚本。',
      ].join('\n'),
    }), 'michengai-codex-ui: teaching plan prompt')
  })
}

/**
 * 工具守卫：只对「教学设计」菜单发起的会话，强制先加载技能再产出教案。
 *
 * 范围是刻意的：用户随口让模型写一份教案属于普通对话，不该被插件的守卫拦下；
 * 只有从教学设计页面点「生成教学设计」带出来的会话（Host 端已登记）才强制走技能。
 * 判定只认两类明确信号——运行填充脚本、写出教案 .docx——
 * 读文件、写 data.json、其它课程的 docx 都不受影响。
 */
function registerTeachingPlanGuard(ctx: Context): void {
  const loaded = new Map<string, true>()
  const markLoaded = (sessionId: string): void => {
    loaded.delete(sessionId)
    loaded.set(sessionId, true)
    // 超出上限时丢最早的一条；Map 的插入顺序天然就是 LRU 队列。
    if (loaded.size > LOADED_SESSIONS_LIMIT) {
      const oldest = loaded.keys().next()
      if (!oldest.done) loaded.delete(oldest.value)
    }
  }

  // 只有成功加载过才算数：调用失败时模型仍应被拦住。
  // 事件名不在本仓库 cordis 版本的 Events 类型表里，按宿主契约以字符串注册。
  // 没有事件总线时守卫退化为「一直要求加载技能」——比直接抛错让插件激活失败要好。
  const onEvent = (ctx as unknown as { on?: (name: string, listener: (...args: unknown[]) => void) => () => void }).on
  if (typeof onEvent === 'function') {
    onEvent.call(ctx, 'tools/result', (...args: unknown[]) => {
      const exec = args[0] as ToolExecutionLike | undefined
      const result = args[1] as { isError?: boolean } | undefined
      if (exec === undefined || result === undefined) return
      if (exec.name !== 'skill' || result.isError === true) return
      const name = (exec.arguments as { name?: unknown } | undefined)?.name
      if (name !== TEACHING_PLAN_SKILL) return
      const sessionId = exec.agent?.id
      if (typeof sessionId === 'string' && sessionId !== '') markLoaded(sessionId)
    })
  } else {
    ctx.logger.warn('[michengai-codex-ui] 宿主没有事件总线，无法识别技能加载，教案守卫会一直要求先加载技能。')
  }

  ctx.effect(() => {
    const tools = ctx.get('tools') as unknown as ToolRegistry | undefined
    if (tools === undefined || typeof tools.guard !== 'function') {
      ctx.logger.warn('[michengai-codex-ui] 宿主没有 tools 服务，教案技能守卫未启用。')
      return () => {}
    }
    return tools.guard(execution => {
      const intent = lessonPlanIntent(execution)
      if (intent === undefined) return undefined
      const sessionId = execution.agent?.id
      // 取不到会话（例如子代理调用）时不拦：宁可放过也不能误伤别的会话。
      if (typeof sessionId !== 'string' || sessionId === '') return undefined
      // 不是从教学设计菜单发起的会话：普通对话，不拦。
      if (!isLessonDesignSession(sessionId)) return undefined
      if (loaded.has(sessionId)) return undefined
      return intent === 'script'
        ? '这个会话由「教学设计」生成：必须先加载技能 ' + TEACHING_PLAN_SKILL + '，请先调用 skill 工具读取该技能，再按其工作流运行 fill_lesson_plan.py。'
        : '这个会话由「教学设计」生成：写出教案文档前必须先加载技能 ' + TEACHING_PLAN_SKILL + '，请先调用 skill 工具，用技能自带的 fill_lesson_plan.py 按模板生成，不要自行排版 .docx。'
    })
  }, 'michengai-codex-ui: teaching plan guard')
}
