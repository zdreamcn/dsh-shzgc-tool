/**
 * 学生导入的计算字段：身份证解析 + 户籍判定 + 专业代码匹配。
 *
 * ## 这段代码的来历
 *
 * 原本是后端 `app/import_students.py` 的 `parse_id_card` /
 * `parse_hukou_flags` / `match_major_code` / `compute_fields`。
 *
 * 户籍判定的口径直接复用前端已有的 `hukou-rules.ts` —— 那边和后端
 * 以前各写一套、规则不一样，同一个学生在界面上录是「兵团=是」、
 * 导入进来是「兵团=否」。现在**只有一份规则**。
 */

import { computeHukouFlags } from './client/hukou-rules.ts'

/* ---------------- 身份证解析 ---------------- */

/** 从身份证号算出来的字段。 */
export type IdCardInfo = {
  gender: string
  birthday: string
}

/**
 * 从身份证号算出：性别、出生日期。
 *
 * 第 17 位奇数是男、偶数是女；第 7~14 位是出生日期。
 * 解析不出来就返回空串（不阻断导入 —— 可能是外籍学生）。
 *
 * @example
 * parseIdCard('650102200501011234')
 * // { gender: '男', birthday: '2005-01-01' }
 */
export function parseIdCard(idCard: string): IdCardInfo {
  const out: IdCardInfo = { gender: '', birthday: '' }
  const value = idCard.trim().toUpperCase()
  if (value.length !== 18) return out
  if (!/^\d{17}[\dX]$/.test(value)) return out

  const genderDigit = Number(value[16])
  out.gender = genderDigit % 2 === 1 ? '男' : '女'

  const year = Number(value.slice(6, 10))
  const month = Number(value.slice(10, 12))
  const day = Number(value.slice(12, 14))
  if (year >= 1900 && year <= 2100 && month >= 1 && month <= 12 && day >= 1 && day <= 31) {
    out.birthday = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
  }
  return out
}

/* ---------------- 户籍判定 ---------------- */

/**
 * 从户口本地址算三个户籍判断。
 *
 * 口径和前端录入表单**完全一致**（共用 `hukou-rules.ts`）。
 *
 * 旧实现的两个错误（都已在测试里锁住，防止改回去）：
 *   ① 兵团靠「地址里含兵团二字」判断 —— 户口本地址不含这俩字，恒为「否」；
 *   ② 南疆只看市级名 —— 阿拉尔/图木舒克/昆玉/草湖挂在直辖县级下，判不出来。
 */
export function parseHukouFlags(hukouAddress: string): {
  xinjiangHukou: string
  southXinjiang: string
  bingtuanHukou: string
} {
  return computeHukouFlags(hukouAddress)
}

/* ---------------- 专业代码匹配 ---------------- */

/** 字典里的一个节点。 */
export type DictNode = {
  id: string
  name: string
  parentId?: string | null
}

/**
 * 按专业名匹配专业代码。
 *
 * 字典里专业代码节点的名字形如 `500210 汽车造型与改装技术`，
 * 前面是代码、后面是专业名。这里拿专业名去 `includes` 匹配。
 *
 * @returns 匹配到的代码字符串（如 `500210`），匹配不到返回空串
 */
export function matchMajorCode(
  majorName: string,
  nodes: Record<string, DictNode[]>,
): string {
  const target = majorName.trim()
  if (target === '') return ''

  for (const node of nodes['majorCode'] ?? []) {
    const name = node.name.trim()
    // 字典里是「代码 专业名」，把专业名拿出来比
    const spaceIndex = name.indexOf(' ')
    const code = spaceIndex < 0 ? name : name.slice(0, spaceIndex)
    const major = spaceIndex < 0 ? name : name.slice(spaceIndex + 1)
    if (major === target) return code
    // 完全比不上的话再试「专业名出现在节点名里」
    if (major === '' && name.includes(target)) return code
  }
  return ''
}

/* ---------------- 计算字段 ---------------- */

/** 计算出来的字段。 */
export type ComputedFields = {
  gender: string
  birthday: string
  xinjiangHukou: string
  southXinjiang: string
  bingtuanHukou: string
  majorCode: string
}

/**
 * 算出所有「自动算」字段。
 *
 * @param row   已清理过的一行数据（字段名 → 值）
 * @param nodes 字典节点（用来匹配专业代码）
 */
export function computeFields(
  row: Record<string, string>,
  nodes: Record<string, DictNode[]>,
): ComputedFields {
  const idCard = parseIdCard(row['idCard'] ?? '')
  const hukou = parseHukouFlags(row['hukouAddress'] ?? '')
  const majorCode = matchMajorCode(row['major'] ?? '', nodes)

  return {
    gender: idCard.gender,
    birthday: idCard.birthday,
    xinjiangHukou: hukou.xinjiangHukou,
    southXinjiang: hukou.southXinjiang,
    bingtuanHukou: hukou.bingtuanHukou,
    majorCode,
  }
}
