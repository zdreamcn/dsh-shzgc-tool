/**
 * 附件是否加载缩略图的判定。
 *
 * 单独放在 `.ts` 里而不是留在组件文件：
 *   - 它是纯逻辑，独立成文件便于直接单测（组件文件是 .tsx，Node 不能直接加载）
 *   - 判定规则要按业务调整时，不用碰渲染代码
 */

/**
 * 已办结的状态 key：这些记录不会再变，附件只是留档。
 *
 * 5 类：已拒绝(9)、终审通过(5)、已销假(6)、学生撤销(8)、老师通过后撤销(99)。
 * 对它们只显示「📷 图片 ×2」标记，不加载缩略图 ——
 * 一张图平均 168KB，翻页时省下这部分流量。
 */
export const SETTLED_STATUS_KEYS: readonly string[] = Object.freeze(['9', '5', '6', '8', '99'])

/**
 * 该状态是否应该加载缩略图。
 *
 * 流转中（首次提交/重新提交/各级待审核）才加载 —— 那些是要处理的事，
 * 看一眼截图有助于判断。已办结的只给标记，点开才加载。
 *
 * 状态 key 为空（字典没匹配上）时保守处理：当作流转中，
 * 宁可多加载一张，也不要让用户以为没有附件。
 */
export function shouldLoadThumbnail(statusKey: string): boolean {
  if (statusKey === '') return true
  return !SETTLED_STATUS_KEYS.includes(statusKey)
}
