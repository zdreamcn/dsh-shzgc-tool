/**
 * 给「考试页」生成一个**免登录**的链接。
 *
 * ## 问题
 *
 * Host 靠 OAuth 拿到了 gxk / zyk 的 cookie，但那在**进程内存**里。
 * 老师点「待参加」时，用系统浏览器打开 `http://…/my/exam` ——
 * 浏览器里没有那个 cookie，于是被踢到登录页，得重新输账号密码。
 *
 * ## 解法：不直接给考试页，给 OAuth 授权入口
 *
 *     https://jxjy-mgm.xjbthrss.cn/common/authorize.shtml
 *         ?response_type=code
 *         &client_id=123
 *         &redirect_uri=http://<host>/train/api/client/oauth_callback.gson
 *         &relationId=<projectId>,<身份证号>
 *         &titleOne=…
 *         &titleTwo=…
 *
 * 浏览器打开它之后会自己走一遍：
 *
 *     authorize（签发 code）
 *       → yxlearning /oauth_callback?code=…（**响应里 set-cookie**）
 *       → /index
 *
 * 关键在于**跳转链里的 `set-cookie` 由浏览器自己收下** ——
 * 落地的页面已经是登录状态，老师不用输任何东西。
 *
 * ## 落点是首页不是考试页
 *
 * `redirect_uri` 是服务端白名单里的固定值（只能指向 oauth_callback），
 * 改不了。所以只能在 `titleOne` / `titleTwo` 这类**展示用**参数上做文章，
 * 实际落点是站点首页。
 *
 * 实测确认 `/index` 页面里没有「自动跳到某个子页」的逻辑，
 * 所以老师落地后还得自己点一下「我的考试」。
 *
 * 这是可接受的折中：**免登录**是主要诉求，少一次点击是次要的。
 *
 * ## ⚠️ 服务端不校验调用者身份
 *
 * 实测三种情况：
 *
 *     只带 apiToken    → 照常签发 code
 *     只带 cookie      → 照常签发 code
 *     **两个都不带**   → 照常签发 code
 *
 * 也就是说 `authorize.shtml` **只认 `relationId` 里的身份证号**，
 * 不校验是谁在请求。所以：
 *
 *   · 链接里不用带 apiToken（省得把 token 暴露在地址栏）
 *   · 反过来说，拿到这个链接的人就能登进对应账号 ——
 *     这是校方系统的设计问题，不是我们能改的
 *
 * 我们能做的是：**链接只在本地使用、不写日志、不外发**。
 */

import { JXJY_API, type JxjySession } from './jxjy-client.ts'
import { fetchIdCard } from './jxjy-annual.ts'

/** OAuth 的 projectId（从 HAR 里抓到的固定值）。 */
const PROJECT_ID = 'DFG65ASD321QWE654123Z13Z465ADA'

/**
 * 生成某个站点的免登录入口链接。
 *
 * @param host    目标站点域名（`xjbt.gxk.yxlearning.com` 之类）
 * @param idCard  身份证号（`fetchIdCard` 拿，OAuth 的 relationId 要用）
 * @returns 可以直接给浏览器打开的 URL
 */
export function buildAuthorizeUrl(
  host: string,
  idCard: string,
): string {
  const url = new URL(`${JXJY_API}/common/authorize.shtml`)
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('client_id', '123')
  url.searchParams.set('redirect_uri', `http://${host}/train/api/client/oauth_callback.gson`)
  url.searchParams.set('relationId', `${PROJECT_ID},${idCard}`)
  url.searchParams.set('titleOne', '网络学习')
  url.searchParams.set('titleTwo', '我的考试')

  return url.toString()
}

/**
 * 一次生成两个站点的免登录链接。
 *
 * @returns `{ gxk, zyk }` —— 每个站点的授权入口
 */
export async function buildExamEntryUrls(
  session: JxjySession,
): Promise<{ gxk: string; zyk: string }> {
  const idCard = await fetchIdCard(session)
  return {
    gxk: buildAuthorizeUrl('xjbt.gxk.yxlearning.com', idCard),
    zyk: buildAuthorizeUrl('xjbt.zyk.yxlearning.com', idCard),
  }
}
