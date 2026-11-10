/**
 * 教务凭据的提交动作（唯一入口）。
 *
 * ## 这个文件以前是什么
 *
 * 它原本还带着一整套「登录态检查 + 弹窗开关」的状态机
 * （`ensureJwLogin` / `openJwDialog` / `useJwGuard` / `dismissJwDialog`），
 * 由一个全局的 `JwCredentialDialog` 消费。
 *
 * 现在这些**全部迁到了登录中心**（`login-hub.ts` + `LoginHubDialog.tsx`）：
 * 教务不再有自己的弹窗，而是统一登录弹窗里的一个选项卡，
 * 和易班、DeepSeek 共用同一个框，不会同时冒出两个。
 *
 * 所以这里只留「把账号密码交给 Host」这一件事 ——
 * 它被统一登录弹窗和设置页共用，两边提交走的必须是同一条路径，
 * 否则「在设置里能存、在弹窗里存不了」这种差异迟早出现。
 */
import { CODEX_UI_API_ENDPOINTS } from '../business-api.ts'

/**
 * 用账号密码登录教务，成功后 Host 会落盘供后续静默重登。
 *
 * @returns `ok` 表示 Host 确认登录成功；否则 `error` 是给用户看的原因。
 */
export async function submitJwCredentials(
  username: string,
  password: string,
): Promise<{ ok: boolean; error: string }> {
  try {
    const response = await fetch(CODEX_UI_API_ENDPOINTS.jwSession, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username, password }),
      cache: 'no-store',
    })
    let data: Record<string, unknown> = {}
    try {
      data = await response.json() as Record<string, unknown>
    } catch {
      // 宿主 404 时回的是 HTML，下面按状态码兜底。
    }
    if (response.status === 200 && data.ok === true) return { ok: true, error: '' }
    const message = typeof data.error === 'string' && data.error !== ''
      ? data.error
      : response.status === 404
        ? '课表服务未启用：插件后端未加载，请重启 DSH 后重试。'
        : '账号或密码不正确。'
    return { ok: false, error: message }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : '登录失败。' }
  }
}
