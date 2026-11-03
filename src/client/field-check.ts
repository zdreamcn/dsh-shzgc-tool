/**
 * 前端单字段校验（失焦即校验，需求）。
 *
 * ## 为什么放前端
 *
 * 规则全在 `local-student-schema.ts` 的 `pattern` / `patternHint` / `extraCheck`
 * 里，纯字符串判断，**不需要请求 Host**。失焦时发一次请求会让输入明显发顿，
 * 而且断网就废了。
 *
 * ## 与后端的关系
 *
 * 这里**复用同一份 schema**，所以前端提示和后端保存时的错误一定一致 ——
 * 不会出现「界面说没问题、点保存又报错」。
 *
 * 后端仍然要校验（前端可绕过），这里是「提前告知」，不是「替代校验」。
 */
import { STUDENT_FIELD_BY_KEY, type StudentFieldDef } from '../local-student-schema.ts'

/** 校验结果：空串表示没问题。 */
export type FieldIssue = {
  /** 该字段的提示文字。 */
  message: string
  /** true = 必填缺失；false = 格式不对。用于决定提示颜色。 */
  missing: boolean
}

/**
 * 校验单个字段（含必填判断）。
 *
 * 返回 `undefined` 表示通过。
 */
export function checkField(key: string, raw: string): FieldIssue | undefined {
  const field = STUDENT_FIELD_BY_KEY.get(key)
  if (field === undefined) return undefined
  const value = raw.trim()

  /* ① 必填缺失 */
  if (value === '') {
    if (field.required === true) return { message: `${field.label}未填写`, missing: true }
    return undefined
  }

  /* ② 显式正则（需求逐条给定的） */
  if (field.pattern !== undefined && !field.pattern.test(value)) {
    return { message: field.patternHint ?? `${field.label}格式不正确`, missing: false }
  }

  /* ③ 额外检查（如派出所名称必须含某个词） */
  if (field.extraCheck !== undefined) {
    const extra = field.extraCheck(value)
    if (extra !== undefined) return { message: extra, missing: false }
  }

  /* ④ 没有显式正则的，按 kind 的默认规则兜一下 */
  if (field.pattern === undefined) {
    const byKind = checkByKind(field, value)
    if (byKind !== undefined) return { message: byKind, missing: false }
  }

  return undefined
}

/** 按字段类型做默认校验（对应 Host 端 validateField 的 switch）。 */
function checkByKind(field: StudentFieldDef, value: string): string | undefined {
  switch (field.kind) {
    case 'idCard':
      return /^\d{17}[\dXx]$/.test(value) ? undefined : '身份证号应为 18 位（末位可为 X）'
    case 'date':
      return /^\d{4}-\d{2}-\d{2}$/.test(value) ? undefined : `${field.label}格式应为 yyyy-MM-dd`
    case 'yearMonth':
      return /^\d{4}年\d{1,2}月$/.test(value) || /^\d{4}-\d{1,2}$/.test(value)
        ? undefined
        : `${field.label}格式应为 yyyy年MM月`
    case 'decimal':
      return /^\d+(\.\d+)?$/.test(value) ? undefined : `${field.label}应为整数或浮点数`
    case 'digits':
      return /^\d+$/.test(value) ? undefined : `${field.label}只能是数字`
    case 'phone':
      return /^1[3-9]\d{9}$/.test(value) || /^0\d{2,3}-?\d{7,8}$/.test(value)
        ? undefined
        : `${field.label}应为 11 位手机号或座机号`
    case 'select': {
      const options = field.options ?? []
      if (options.length > 0 && !options.includes(value)) {
        return `${field.label}只能是：${options.join('、')}`
      }
      return undefined
    }
    default:
      return undefined
  }
}
