/**
 * 字段值清理：去掉空白和不可见字符。
 *
 * ## 需求
 *
 * 用户反馈：录入的数据里常带空格 ——
 *
 *     "张 梦想"        →  "张梦翔"     （中间的空格）
 *     "  张梦翔"       →  "张梦翔"     （首尾）
 *     "张梦翔  "       →  "张梦翔"     （尾随）
 *
 * 这些空格肉眼很难发现，但会让「张三」和「张 三」变成两个人，
 * 搜索匹配不上、唯一性校验也失效。
 *
 * ## 清理什么
 *
 * 不只普通空格。实际粘贴数据里常见这些「看不见但会捣乱」的字符：
 *
 * | 字符 | 名字 | 来源 |
 * |---|---|---|
 * | `' '` | 半角空格 | 键盘 |
 * | `'　'` (U+3000) | 全角空格 | 中文输入法、Excel |
 * | `'\t'` | 制表符 | 从表格复制 |
 * | `'\n'` `'\r'` | 换行 | 多行粘贴 |
 * | U+00A0 | 不间断空格 | 网页复制 |
 * | U+200B~U+200D | 零宽空格/连接符 | 网页复制 |
 * | U+FEFF | BOM | CSV/Excel 导出 |
 *
 * ## 例外：备注
 *
 * `note` 字段**完全不动** —— 连首尾空格都不去（用户确认）。
 *
 * 理由：备注是老师写的一段话，可能有换行和缩进格式，
 * 清理会把多行压成一坨，反而毁掉内容。
 *
 * ## 这段代码的来历
 *
 * 原本是后端的 `app/text_clean.py`。搬到插件这一侧是因为它纯粹是
 * 字符串处理，不需要数据库也不需要鉴权 —— 放在老师电脑上跑更合适，
 * 老师也不用为了它装 Python。
 */

/**
 * 「看不见但会捣乱」的空白字符。
 *
 * JS 的 `\s` 已经覆盖普通空格、制表符、换行、U+00A0 等；
 * U+3000（全角空格）和另外几个零宽字符 `\s` 不一定包含，单独列出来。
 */
const INVISIBLE = '\u3000\u200b\u200c\u200d\u2060\ufeff'

/**
 * 匹配「一个或多个」空白/不可见字符。
 *
 * 用 `\s` 加上上面那几个零宽字符。注意 `u` 标志 —— 处理 U+FEFF、
 * U+200B 这类字符时不用 `u` 也能跑，但加上更稳妥。
 */
const STRIP_RE = new RegExp(`[\\s${INVISIBLE}]+`, 'gu')

/**
 * **完全不动**的字段。
 *
 * 备注是自由文本，可能有换行和缩进 —— 清理会把格式毁掉。
 */
export const PRESERVE_FIELDS: ReadonlySet<string> = new Set(['note'])

/**
 * 去掉字符串里**所有**空白和不可见字符。
 *
 * @param value 任意值；非字符串会被转成字符串再清理
 * @returns 清理后的字符串
 *
 * @example
 * cleanText('张 梦想')     // '张梦翔'
 * cleanText('  张梦翔  ')  // '张梦翔'
 * cleanText('张\u3000梦翔') // '张梦翔'
 */
export function cleanText(value: unknown): string {
  if (value === null || value === undefined) return ''
  const text = typeof value === 'string' ? value : String(value)
  return text.replace(STRIP_RE, '')
}

/**
 * 清理一整份字段字典，返回新对象（不改原对象）。
 *
 * 只清理字符串值；`null` / 数字 / 数组等原样保留 —— 由各自的校验负责。
 *
 * @param payload  字段名 → 值
 * @param preserve 额外要跳过的字段（和 {@link PRESERVE_FIELDS} 合并）
 */
export function cleanPayload<T extends Record<string, unknown>>(
  payload: T,
  preserve?: Iterable<string>,
): T {
  const skip = new Set<string>(PRESERVE_FIELDS)
  if (preserve !== undefined) {
    for (const key of preserve) skip.add(key)
  }

  const result: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(payload)) {
    if (skip.has(key)) {
      result[key] = value
    } else if (typeof value === 'string') {
      result[key] = cleanText(value)
    } else {
      result[key] = value
    }
  }
  return result as T
}

/**
 * 只去掉**首尾**空白和不可见字符，中间保留。
 *
 * 给少数「中间空格有意义」的场景用（目前没有字段用到，
 * 留着给以后可能需要的地方，比如自由文本的标题）。
 */
export function stripOuter(value: unknown): string {
  if (value === null || value === undefined) return ''
  const text = typeof value === 'string' ? value : String(value)
  // 手写首尾裁剪：`String.prototype.trim` 只认标准空白，
  // 不认全角空格和零宽字符，所以自己用正则匹配
  return text.replace(new RegExp(`^[\\s${INVISIBLE}]+`, 'gu'), '')
    .replace(new RegExp(`[\\s${INVISIBLE}]+$`, 'gu'), '')
}
