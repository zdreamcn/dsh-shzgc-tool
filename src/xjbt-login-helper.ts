/**
 * 继续教育登录页的辅助脚本（注入到 `https://jxjy.xjbthrss.cn/`）。
 *
 * ## 做什么
 *
 *   ① 识别验证码（4 位数字）并自动填入
 *   ② 账号密码已保存过 → 自动填好
 *   ③ 老师点「登录」→ 记住账号密码（下次自动填）
 *
 * ## 为什么要「字符串 + 注入」而不是普通模块
 *
 * 这段代码要跑在**别人的网页里**，不能 `import`。所以由 Host 拼成
 * 一整段文本，用 `Page.addScriptToEvaluateOnNewDocument` 注入。
 *
 * ## ⚠️ 注入脚本必须写成**独立文件**，不能塞进模板字符串
 *
 * 第一版把 200 多行 JS 直接写在 TS 的模板字符串里，结果脚本内部的
 * 反引号（比如注释里的 `jxjy-mgm.xjbthrss.cn`）把外层模板串提前截断，
 * 报了一堆语法错误。
 *
 * 现在脚本放在 `assets/scripts/xjbt-login-helper.js`，
 * 运行时读进来 + 替换占位符即可。
 */

import fsp from 'node:fs/promises'
import path from 'node:path'

/** 注入脚本要用的账号密码（由 Host 从本机凭据读出）。 */
export type ContinueEduCredential = {
  account: string
  password: string
}

/** 脚本模板里的占位符 —— 运行时替换成真实数据。 */
const PLACEHOLDER_TEMPLATES = '__DSH_DIGIT_TEMPLATES__'
const PLACEHOLDER_CREDENTIAL = '__DSH_SAVED_CREDENTIAL__'

/**
 * 读注入脚本并填好配置。
 *
 * @param root        插件根目录
 * @param templates   数字模板（来自 `vcode-recognize.ts`）
 * @param credential  已保存的账号密码；没有就传 `undefined`
 * @returns 可以直接注入的完整源码
 */
export async function buildLoginHelperScript(
  root: string,
  templates: Readonly<Record<string, string>>,
  credential: ContinueEduCredential | undefined,
): Promise<string> {
  const file = path.join(root, 'assets', 'scripts', 'xjbt-login-helper.js')

  let source: string
  try {
    source = await fsp.readFile(file, 'utf8')
  } catch {
    throw new Error(`找不到登录辅助脚本：${file}`)
  }

  /*
   * 用 `JSON.stringify` 生成字面量 —— 自带引号转义，
   * 不会因为内容里有什么字符出问题。
   */
  const templateLiteral = JSON.stringify(templates)
  const credentialLiteral = credential === undefined
    ? 'null'
    : JSON.stringify({ account: credential.account, password: credential.password })

  return source
    .split(PLACEHOLDER_TEMPLATES).join(templateLiteral)
    .split(PLACEHOLDER_CREDENTIAL).join(credentialLiteral)
}
