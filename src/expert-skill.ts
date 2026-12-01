/**
 * 内置「人培修订专家」知识库技能。
 *
 * ## 它是什么
 *
 * 从 `training-program-architect-v3.1.1.zip`（codebuddy 格式专家包）转来的
 * 知识库：政策依据分级、十要素、学时校验、能力图谱、数字素养、新疆兵团
 * 地域证据，外加 3 个校验脚本和 4 个输出模板。
 *
 * ## 为什么随包注册，而不是让用户装到 ~/.dsh/skills
 *
 * 用户要把插件发给别的老师用。装在用户目录意味着「每台机器还要手动复制
 * 一份」，漏了就没这份知识库。随包注册后 —— 装插件就有。
 *
 * 机制和教案技能一样：`skills.registerProvider()` 里 `list`/`get` 直接
 * 返回本事目录的内容，`resourceBase` 指向包内目录，模型能顺着找
 * references / templates / scripts。
 *
 * ## 和教案技能的区别
 *
 *   · provider 名不同（`shzgczyjsxy-tool-expert`）—— 一个插件注册两个
 *     知识库，用两个 provider 名才不会互相覆盖
 *   · 没有工具守卫 —— 这个技能是「查资料」，不需要强制先加载；
 *     人培修订专家（agent preset）的 persona 里已经要求先加载
 */

import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import { readSkillDescription, skillBody } from './teaching-plan-skill.ts'

/** 技能名，必须与 SKILL.md 的 `name` 一致。 */
export const TALENT_PLAN_SKILL = 'training-program-architect'

/** 与教案技能同级的名次（宿主给随包技能的固定档）。 */
const BUNDLED_SKILL_RANK = 600

/** 注册用的 provider 名，和教案技能区分开。 */
const PROVIDER_NAME = 'shzgczyjsxy-tool-expert'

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

/**
 * 随包技能目录。
 *
 * 产物是 `lib/index.mjs`，技能在包根 `skills/training-program-architect/`；
 * 用 `import.meta.url` 推算，装到 profile 的 node_modules 后仍成立
 *（和教案技能的 `teachingPlanSkillDirectory()` 同一个道理）。
 */
export function talentPlanSkillDirectory(): string {
  return fileURLToPath(new URL('../skills/training-program-architect/', import.meta.url))
}

/**
 * 注册随包的人培修订知识库。
 *
 * `skills` 用可选注入：宿主没有技能服务时插件其余功能照常，
 * 只是这份知识库不可用 —— 比整个插件激活失败要好。
 */
export function registerTalentPlanSkill(ctx: Context): void {
  const directory = talentPlanSkillDirectory()
  const documentPath = join(directory, 'SKILL.md')

  let markdown: string
  try {
    /* 目录缺失说明打包漏了 skills/，属于发布错误，必须显式报出来 */
    if (!statSync(directory).isDirectory()) throw new Error('技能目录不是目录')
    markdown = readFileSync(documentPath, 'utf8')
  } catch (error) {
    ctx.logger.warn('[michengai-codex-ui] 内置人培修订知识库不可用（%s）：%s', documentPath, error)
    return
  }

  let description: string
  let body: string
  try {
    description = readSkillDescription(markdown)
    body = skillBody(markdown)
  } catch (error) {
    ctx.logger.warn('[michengai-codex-ui] 人培修订知识库的 SKILL.md 解析失败：%s', error)
    return
  }

  const candidate: SkillCandidate = {
    name: TALENT_PLAN_SKILL,
    description,
    invocation: { modelInvocable: true, userInvocable: true },
    provider: PROVIDER_NAME,
    source: 'bundled',
    rank: BUNDLED_SKILL_RANK,
    /*
     * 资源目录让模型能直接找到 references / templates / scripts，
     * 不必猜包内路径。
     */
    resourceBase: { kind: 'directory', path: directory },
    locator: documentPath,
  }

  ctx.inject(['skills'], skillCtx => {
    const skills = skillCtx.get('skills') as unknown as SkillRegistry | undefined
    if (skills === undefined || typeof skills.registerProvider !== 'function') {
      ctx.logger.warn('[michengai-codex-ui] 宿主没有 skills 服务，内置人培修订知识库未注册。')
      return
    }
    skillCtx.effect(() => skills.registerProvider(() => ({
      name: PROVIDER_NAME,
      list: () => Promise.resolve([candidate]),
      async get(_candidate: SkillCandidate) {
        const { rank: _rank, locator: _locator, ...summary } = candidate
        return { ...summary, content: body }
      },
    })), 'michengai-codex-ui: talent plan skill')
  })
}
