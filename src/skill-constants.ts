/**
 * 随包内置技能的稳定标识。
 *
 * 单独一个文件，是为了让 Host（注册技能、工具守卫）与浏览器客户端（教学设计页
 * 拼提示词）引用同一个常量：两边各写一遍字面量，改一处漏一处就会让模型按错名字加载。
 * 这里不能引入任何 Node 内置模块，客户端 bundle 也会引用它。
 */
export const TEACHING_PLAN_SKILL = 'shzgczyjsxy-teaching-plan-zmx'
