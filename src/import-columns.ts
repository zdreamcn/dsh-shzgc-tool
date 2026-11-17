/**
 * 导入模板的列规划。
 *
 * ## 这段代码的来历
 *
 * 原本是后端 `app/import_template.py` 的一部分。搬到这里是因为
 * 「生成 Excel 模板」是纯本地文件操作 —— 不需要数据库，也不需要鉴权，
 * 放在老师电脑上跑最合适，老师也不用装 Python。
 *
 * ## 列是怎么定的
 *
 * 顺序**按教务处给的纸质清单**（`COLUMN_ORDER`），不是 field-schema.json
 * 的顺序 —— 前端录入表单沿用历史顺序，和纸质表不一样。
 *
 * 6 个「自动算」字段（性别/出生日期/专业代码/是否新疆户籍/是否南疆/
 * 是否兵团）追加在最后，表头带「（自动算）」后缀。
 *
 * 地址类字段（籍贯、身份证地址等）在 Excel 里拆成「省/市/区（/详细）」
 * 四列，数据库里存的是一列 `省/市/区/详细`。
 */

import fieldSchema from './data/field-schema.json' with { type: 'json' }

/** 一个字段的定义（来自 `field-schema.json`）。 */
export type FieldDef = {
  key: string
  label: string
  kind: string
  required?: boolean
  unique?: boolean
  hint?: string
  options?: readonly string[]
  dictCategory?: string
}

/**
 * 地址类字段：`[字段 key, 中文名, 是否需要「详细」列]`。
 *
 * 这三项在 Excel 里会展开成多列（省/市/区 + 详细），
 * 数据库里只存一列用 `/` 连接的完整地址。
 */
export const REGION_FIELDS: readonly (readonly [string, string, boolean])[] = Object.freeze([
  ['birthplace', '籍贯', false],
  ['examProvince', '高考报名省市区', false],
  ['idCardAddress', '身份证地址', true],
  ['hukouAddress', '户口本地址', true],
  ['homeAddress', '现居住家庭地址', true],
])

/** 自动算出来的字段 —— 模板里不让老师填。 */
export const COMPUTED_KEYS: ReadonlySet<string> = new Set([
  'gender', 'birthday', 'xinjiangHukou', 'southXinjiang', 'bingtuanHukou', 'majorCode',
])

/**
 * 列顺序 = 教务处纸质清单的顺序。
 *
 * 逐条注释说明这是个什么字段（和 Python 版保持一致，改的时候好对照）。
 */
export const COLUMN_ORDER: readonly string[] = Object.freeze([
  'studentNo',      // 学号
  'name',           // 姓名
  'formerName',     // 曾用名
  'idCard',         // 身份证号
  'nation',         // 民族
  'political',      // 政治面貌
  'phone',          // 本人联系电话
  'enrollMonth',    // 入学年月
  'enrollYear',     // 入学年级
  'currentGrade',   // 当前年级
  'college',        // 学院
  'major',          // 专业
  'className',      // 班级
  'campus',         // 校区
  'dormBuilding',   // 宿舍楼
  'dormRoom',       // 宿舍号
  'counselor',      // 辅导员姓名
  'headTeacher',    // 班主任姓名
  'classDuty',      // 班级职务
  'schoolLength',   // 学制
  'eduLevel',       // 学历层次
  'enrollStatus',   // 学籍状态
  'leagueAt',       // 入团时间
  'partyAt',        // 入党时间
  'wechat',         // 微信号
  'qq',             // QQ号
  'douyin',         // 抖音号
  'xiaohongshu',    // 小红书账号
  'examProvince',   // 高考报名省市区
  'sourceKind',     // 生源类型
  'admitKind',      // 高考录取方式
  'middleSchool',   // 中学校名
  'enrollScore',    // 入学分数
  'examNo',         // 考生号
  'noticeNo',       // 通知书编号
  'idCardAddress',  // 身份证地址
  'hukouAddress',   // 户口本地址
  'homeAddress',    // 现居住家庭地址
  'birthplace',     // 籍贯
  'hukouKind',      // 户口性质
  'policeStation',  // 户口所在地派出所名称
  'familyKind',     // 家庭类别
  'fatherName',     // 父亲姓名
  'fatherPhone',    // 父亲电话
  'fatherWork',     // 父亲工作单位
  'motherName',     // 母亲姓名
  'motherPhone',    // 母亲电话
  'motherWork',     // 母亲工作单位
  'guardianName',   // 监护人姓名
  'guardianPhone',  // 监护人电话
  'villageName',    // 村干部（社区）姓名
  'villagePhone',   // 村干部（社区）联系电话
  'bankCard',       // 本人社保卡/银行卡号
  'bankNo',         // 开户行行号
  'bankName',       // 开户行名称
  'tuitionFee',     // 学费缴纳情况
  'dormFee',        // 住宿费缴纳情况
  'bookFee',        // 书本费缴纳情况
  'disabled',       // 是否残疾学生
  'dibao',          // 是否低保学生
  'povertyMonitor', // 本人是否原建档立卡户
  'veteran',        // 是否退役士兵
  'difficultyLevel',// 困难生等级
  'grantLevel',     // 助学金等级
  'note',           // 备注
])

/** 追加在列尾的自动算字段。 */
export const AUTO_TAIL: readonly string[] = Object.freeze([
  'gender',          // 性别      ← 身份证第 17 位
  'birthday',        // 出生日期   ← 身份证第 7~14 位
  'majorCode',       // 专业代码   ← 专业名匹配
  'xinjiangHukou',   // 是否新疆户籍      ← 户口本地址
  'southXinjiang',   // 是否南疆四地州户籍  ← 户口本地址
  'bingtuanHukou',   // 是否兵团户籍      ← 户口本地址
])

/** 联动：后面的列依赖前面的列（Excel 里做二级下拉用）。 */
export const LINK_PARENT: Readonly<Record<string, string>> = Object.freeze({
  major: 'college',
  className: 'major',
  dormRoom: 'dormBuilding',
  majorCode: 'major',
})

/** 简单联动（不拆层级，直接一棵树）。 */
export const SIMPLE_NODE: Readonly<Record<string, string>> = Object.freeze({
  college: 'college',
  campus: 'campus',
  dormBuilding: 'dormBuilding',
})

/**
 * 一列在 Excel 里的完整描述。
 *
 * 地址字段拆开后会有 `regionPart` / `regionRoot`；
 * 其它字段这两项是 `undefined`。
 */
export type ColumnPlan = {
  /** Excel 列的 key（地址字段带 `__province` 这种后缀）。 */
  key: string
  /** 表头文字。 */
  label: string
  required: boolean
  kind: string
  /** 是否自动算（表头会加「（自动算）」）。 */
  computed: boolean
  /** 地址拆分时说明是哪一段。 */
  regionPart?: 'province' | 'city' | 'district' | 'detail'
  /** 地址拆分时的根字段。 */
  regionRoot?: string
  /** 联动时依赖哪个字段。 */
  parentKey?: string
  /** 下拉可选项。 */
  options?: readonly string[]
  /** 字典分类（字典表里查选项）。 */
  dictCategory?: string
  /** 原始字段定义。 */
  field: FieldDef
}

/** 读全部字段定义。 */
export function loadFields(): FieldDef[] {
  return fieldSchema as FieldDef[]
}

/**
 * 把字段清单（含地址拆分）折算成最终的列清单。
 *
 * ## 顺序
 *
 * 按 {@link COLUMN_ORDER} 走，然后 `COLUMN_ORDER` 里没写到的新字段
 * 补在自动算字段前面，最后是 {@link AUTO_TAIL}。
 *
 * ## 照片
 *
 * 不在模板里 —— Excel 塞图片既不可靠也不好校验，
 * 照片走「批量导入个人照片」那个独立入口。
 */
export function planColumns(fields: readonly FieldDef[]): ColumnPlan[] {
  const regionKeys = new Set(REGION_FIELDS.map(item => item[0]))
  const byKey = new Map(fields.map(field => [field.key, field]))

  const orderedKeys = new Set<string>([...COLUMN_ORDER, ...AUTO_TAIL])
  const leftover = fields
    .map(field => field.key)
    .filter(key => !orderedKeys.has(key) && key !== 'photo')

  const sequence = [...COLUMN_ORDER, ...leftover, ...AUTO_TAIL]

  const columns: ColumnPlan[] = []
  for (const key of sequence) {
    const field = byKey.get(key)
    // schema 里没有这个 key（清单写错了），跳过
    if (field === undefined) continue
    const required = field.required === true

    if (regionKeys.has(key)) {
      const meta = REGION_FIELDS.find(item => item[0] === key)
      if (meta === undefined) continue
      const [, title, needDetail] = meta
      const parts: readonly ['province' | 'city' | 'district', string][] = [
        ['province', '省'], ['city', '市'], ['district', '区'],
      ]
      for (const [part, suffix] of parts) {
        columns.push({
          key: `${key}__${part}`,
          label: `${title}${suffix}`,
          required,
          kind: 'region',
          computed: false,
          regionPart: part,
          regionRoot: key,
          field,
        })
      }
      if (needDetail) {
        columns.push({
          key: `${key}__detail`,
          label: `${title}（详细）`,
          required: false,
          kind: 'text',
          computed: false,
          regionPart: 'detail',
          regionRoot: key,
          field,
        })
      }
      continue
    }

    columns.push({
      key,
      label: field.label,
      required,
      kind: field.kind,
      computed: COMPUTED_KEYS.has(key),
      parentKey: LINK_PARENT[key],
      options: field.options,
      dictCategory: field.dictCategory,
      field,
    })
  }

  return columns
}

/** `birthplace__province` → `birthplace`。 */
export function rootKey(key: string): string {
  const index = key.indexOf('__')
  return index < 0 ? key : key.slice(0, index)
}

/** `camelCase` → `snake_case`（和数据库列名对上）。 */
export function toSnake(key: string): string {
  return key.replace(/[A-Z]/g, char => `_${char.toLowerCase()}`)
}
