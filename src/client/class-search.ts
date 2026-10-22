/**
 * 班级名模糊匹配（纯函数，便于单测）。
 *
 * 只做「包含」判断：班级名以中文为主，拼音首字母匹配需要额外词表，
 * 这里不臆造规则。输入按空格拆成多个关键词，要求全部命中，
 * 于是「护理 25」可以匹配「护理高25-1班」，「光伏 26」不会命中「光伏高25班」。
 *
 * 忽略大小写与首尾空白；空查询视为全部命中。
 */
export function matchClassName(name: string, query: string): boolean {
  const trimmed = query.trim().toLowerCase()
  if (trimmed === '') return true
  const target = name.toLowerCase()
  return trimmed.split(/\s+/).every(part => part === '' || target.includes(part))
}
