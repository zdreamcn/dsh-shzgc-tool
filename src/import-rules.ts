/**
 * 学生导入的字段校验规则。
 *
 * ## 这段代码的来历
 *
 * 原本是后端 `app/import_students.py` 的 `PATTERNS` / `REQUIRED_FIELDS`。
 * 搬到插件这一侧是因为：老师在本地选好 Excel、先在本地校验一遍，
 * 有错当场就能改 —— 不用上传到服务器再等报错。
 *
 * ## 规则必须和后端**一模一样**
 *
 * 后端导入时还会再校验一次（防止有人绕过插件直接调接口），
 * 两边规则不一致会出现「插件说没问题、提交却报错」的情况。
 * 所以这里的正则逐条对应 Python 版，注释也照抄了当年的理由。
 */

/** 必填字段（和 schema 一致）。 */
export const REQUIRED_FIELDS: ReadonlySet<string> = new Set([
  'studentNo', 'name', 'idCard', 'gender', 'nation', 'phone',
  'enrollMonth', 'enrollYear', 'currentGrade', 'college', 'major',
  'majorCode', 'className', 'campus', 'dormBuilding', 'dormRoom',
  'counselor', 'headTeacher', 'schoolLength', 'eduLevel', 'enrollStatus',
])

/** 自动算出来的字段（不用填）。 */
export const COMPUTED_KEYS: readonly string[] = Object.freeze([
  'gender', 'birthday',
  'xinjiangHukou', 'southXinjiang', 'bingtuanHukou',
  'majorCode',   // 按专业名匹配，匹配不到留空
])

/** 永远不从 Excel 读的字段（照片走独立入口）。 */
export const NEVER_FROM_EXCEL: ReadonlySet<string> = new Set(['photo'])

/**
 * 姓名类字段的共用正则。
 *
 * ## 为什么这么写
 *
 * · 旧写法 `^[\u4e00-\u9fa5·]{2,}$` 把「·」当普通字符，
 *   「·王小明」「王·小明·」这类明显不对的值也能通过
 * · 少数民族名字是「阿卜杜外力·麦麦提敏」这种，必须让「·」能出现在中间
 * · 长度要求**至少 2 个汉字**（单字不像姓名）
 *
 * 前瞻 `(?=(?:.*[\u4e00-\u9fa5]){2})` 就是「至少有 2 个汉字」。
 * 前后端必须用同一条规则，否则老师填完看着没问题、提交才报错。
 */
const NAME_PATTERN = /^(?=(?:.*[\u4e00-\u9fa5]){2})[\u4e00-\u9fa5]+(?:·[\u4e00-\u9fa5]+)*$/

const NAME_MESSAGE = '至少 2 个汉字，中间可用「·」分隔'

/** 一个字段的校验规则。 */
export type Pattern = {
  /** 正则（不带 `g` 标志，避免 `lastIndex` 状态串扰）。 */
  pattern: RegExp
  /** 校验失败时的中文提示。 */
  message: string
}

/**
 * 格式校验表。
 *
 * ⚠️ 正则**不要**加 `g` 或 `y` 标志 —— 带状态的 `test()` 会在多次调用
 * 之间残留 `lastIndex`，导致偶发误判。
 */
export const PATTERNS: Readonly<Record<string, Pattern>> = Object.freeze({
  idCard: {
    pattern: /^\d{17}[\dXx]$/,
    message: '应为 18 位，最后一位可为 X',
  },
  phone: {
    pattern: /^1[3-9]\d{9}$/,
    message: '应为 11 位手机号，1 开头',
  },
  fatherPhone: { pattern: /^1\d{10}$/, message: '应为 11 位手机号' },
  motherPhone: { pattern: /^1\d{10}$/, message: '应为 11 位手机号' },
  guardianPhone: { pattern: /^1\d{10}$/, message: '应为 11 位手机号' },
  villagePhone: { pattern: /^1\d{10}$/, message: '应为 11 位手机号' },
  wechat: {
    pattern: /^[A-Za-z][-_A-Za-z0-9]{5,19}$/,
    message: '应为字母开头，6~20 位',
  },
  qq: {
    pattern: /^[1-9]\d{4,10}$/,
    message: '应为 5~11 位数字，不以 0 开头',
  },
  douyin: {
    pattern: /^[a-z0-9_]{4,20}$/,
    message: '应为小写字母/数字/下划线，4~20 位',
  },
  xiaohongshu: {
    pattern: /^[A-Za-z0-9_]{6,15}$/,
    message: '应为字母/数字/下划线，6~15 位',
  },
  bankCard: { pattern: /^\d{16,19}$/, message: '应为 16~19 位数字' },
  bankNo: { pattern: /^\d{12}$/, message: '应为 12 位数字' },
  studentNo: { pattern: /^[A-Za-z0-9]+$/, message: '只能字母、数字' },
  enrollMonth: {
    pattern: /^\d{4}-\d{2}$/,
    message: '应为 2025-09 这样的年月',
  },
  /*
   * 入学分数：0~1000 的数字。
   *
   * Excel 里有同样的校验，但导入时也要再查一遍 ——
   * 别人可能绕过模板直接传文件（踩过：9999 被放过）。
   */
  enrollScore: { pattern: /^\d+(\.\d+)?$/, message: '应为数字' },
  bankName: {
    pattern: /^[\u4e00-\u9fa5]{6,}$/,
    message: '应为 6 个以上汉字',
  },
  middleSchool: {
    pattern: /^[\u4e00-\u9fa5]{4,}$/,
    message: '应为 4 个以上汉字',
  },

  /* 姓名类：十几个字段共用一套规则（之前漏了 6 个，实测才发现） */
  name: { pattern: NAME_PATTERN, message: NAME_MESSAGE },
  formerName: { pattern: NAME_PATTERN, message: NAME_MESSAGE },
  /*
   * 辅导员 / 班主任：原来写的是 `^[\u4e00-\u9fa5]+$`，**漏了「·」**。
   * 少数民族老师的名字是「阿依古丽·买买提」这种，批量导入会被拦下。
   * 用户反馈：「班主任、辅导员姓名……允许少数民族的名字的呀」。
   */
  counselor: { pattern: NAME_PATTERN, message: NAME_MESSAGE },
  headTeacher: { pattern: NAME_PATTERN, message: NAME_MESSAGE },
  fatherName: { pattern: NAME_PATTERN, message: NAME_MESSAGE },
  motherName: { pattern: NAME_PATTERN, message: NAME_MESSAGE },
  guardianName: { pattern: NAME_PATTERN, message: NAME_MESSAGE },
  villageName: { pattern: NAME_PATTERN, message: NAME_MESSAGE },

  /* 日期：只要是 2025-09-01 这种形状就放行（Excel 里也是这么校验的） */
  leagueAt: {
    pattern: /^\d{4}-\d{2}-\d{2}$/,
    message: '应为 2025-09-01 这样的日期',
  },
  partyAt: {
    pattern: /^\d{4}-\d{2}-\d{2}$/,
    message: '应为 2025-09-01 这样的日期',
  },

  /* 考号/通知书编号：字母数字，长度不限 */
  examNo: { pattern: /^[A-Za-z0-9]+$/, message: '只能字母、数字' },
  noticeNo: { pattern: /^[A-Za-z0-9]+$/, message: '只能字母、数字' },

  /* 单位/派出所：至少 2 个字（不限定必须是汉字，可能有括号） */
  fatherWork: { pattern: /^.{2,}$/, message: '至少 2 个字' },
  motherWork: { pattern: /^.{2,}$/, message: '至少 2 个字' },
  policeStation: { pattern: /^.{2,}$/, message: '至少 2 个字' },

  /* 备注：数据库是 VARCHAR(2000)，超了会插库失败，提前拦住 */
  note: { pattern: /^[\s\S]{0,2000}$/, message: '最多 2000 字' },
})

/**
 * 校验一个值。
 *
 * @returns `undefined` 表示通过；否则是中文错误说明
 */
export function checkValue(field: string, value: string): string | undefined {
  const rule = PATTERNS[field]
  if (rule === undefined) return undefined
  if (rule.pattern.test(value)) return undefined
  return rule.message
}
