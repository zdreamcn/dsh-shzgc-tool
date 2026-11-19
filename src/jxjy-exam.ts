/**
 * 考试情况：待参加 / 已通过数量。
 *
 * ## 两个站点
 *
 *   · 公需课  `xjbt.gxk.yxlearning.com`（projectId=005）
 *   · 专业课  `xjbt.zyk.yxlearning.com`（projectId=002）
 *
 * 会话都要各走一遍 OAuth（不互通）。
 *
 * ## 接口
 *
 *     GET /train/cms/paper/find-paper-list.gson
 *         ?pageNo=1&pageSize=9999&cmsType=9&mathRandom=<随机数>
 *
 * 响应顶层就带了要的数字：
 *
 *     {
 *       "attribute": {
 *         "joined": 0,     ← 待参加考试数量
 *         "passed": 5,     // 已通过数量
 *         "listPage": { "list": [ …每场考试… ] }
 *       }
 *     }
 *
 * `cmsType=9` 是固定值 —— 两个站点一样。不去猜它的含义，
 * 照抄浏览器发什么就发什么。
 *
 * ## 为什么不解析 listPage.list
 *
 * 页面上「待参加考试 (N)」显示的就是 `joined`，`passed` 对应
 * 「考试通过 (N)」。这两个数已经够用了，解析每场考试的详情
 * 反而多一份出错的地方。真要详情，点进站点页面看更直接。
 */

import type { YxSession } from './jxjy-annual.ts'

/** 浏览器 UA。 */
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
  + '(KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36'

/** 公需课站点的考试页。 */
export const GXK_EXAM_URL = 'http://xjbt.gxk.yxlearning.com/my/exam'

/** 专业课站点的考试页。 */
export const ZYK_EXAM_URL = 'http://xjbt.zyk.yxlearning.com/my/exam'

/** 一个站点的考试统计。 */
export type ExamStats = {
  /** 待参加数量。 */
  joined: number
  /** 已通过数量。 */
  passed: number
}

/**
 * 拉一个站点的考试统计。
 *
 * @param session 该站点的 OAuth 会话
 * @returns 待参加 / 已通过数量
 * @throws 请求失败时抛错（含 HTTP 状态码）
 */
export async function fetchExamStats(session: YxSession): Promise<ExamStats> {
  const url = 'http://' + session.host + '/train/cms/paper/find-paper-list.gson'
    + '?pageNo=1&pageSize=9999&cmsType=9&mathRandom=' + String(Math.random())

  const response = await fetch(url, {
    headers: {
      'user-agent': USER_AGENT,
      cookie: session.cookie,
      referer: 'http://' + session.host + '/my/exam',
      'x-requested-with': 'XMLHttpRequest',
      accept: 'application/json, text/javascript, */*; q=0.01',
    },
    redirect: 'manual',
  })

  if (response.status !== 200) {
    throw new Error('拉考试信息失败（HTTP ' + String(response.status) + '）')
  }

  return parseExamStats(await response.json())
}

/**
 * 从 `find-paper-list.gson` 的响应里取出待参加 / 已通过数量。
 *
 * ## 为什么单独抽出来
 *
 * Host 那边要自己控制「请求 → 判断状态码 → 重试」的流程，
 * 所以解析逻辑得能独立调用，不能绑死在 `fetchExamStats` 里。
 */
export function parseExamStats(body: unknown): ExamStats {
  const root = body as {
    attribute?: { joined?: number | string; passed?: number | string }
  }
  const attribute = root.attribute

  /*
   * 接口有时给数字、有时给字符串。统一转一遍，转不出来当 0 ——
   * 这个数字只用于显示，算错成 0 最坏只是少显示一个角标，
   * 不至于误导老师。
   */
  const toCount = (value: number | string | undefined): number => {
    if (value === undefined) return 0
    const parsed = typeof value === 'number' ? value : Number(value)
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0
  }

  return {
    joined: toCount(attribute?.joined),
    passed: toCount(attribute?.passed),
  }
}
