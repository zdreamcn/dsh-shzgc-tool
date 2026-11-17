/**
 * 导入模板的格式校验 + 「填写说明」sheet 的内容。
 *
 * ## 这段代码的来历
 *
 * 原本是后端 `app/import_template.py` 的后半部分。和 `import-template.ts`
 * 拆开是因为这几段是纯文案/公式表，改的时候好找。
 */

import type { ColumnPlan, FieldDef } from './import-columns.ts'

/**
 * 单元格格式校验公式（Excel 数据验证用）。
 *
 * ## 为什么有些字段在这里、有些在后端
 *
 * Excel 公式没有正则，能表达的校验很有限。所以这里只拦**最明显**的问题
 *（长度、位数、开头字符），真正的格式校验（比如学号只能字母数字）
 * 留在导入时做 —— 那一层能看到完整上下文，报错也清楚。
 *
 * @param key    字段名
 * @param letter Excel 列字母
 * @returns 公式（不带 `=`）或 `undefined`（该字段不校验）
 */
export function formatFormula(key: string, letter: string): string | undefined {
  const cell = `$${letter}$2`

  switch (key) {
    case 'idCard':
      return `OR(${cell}="",AND(LEN(${cell})=18,ISNUMBER(--LEFT(${cell},17)),`
        + `OR(ISNUMBER(--RIGHT(${cell},1)),UPPER(RIGHT(${cell},1))="X")))`
    case 'phone':
      return `OR(${cell}="",AND(LEN(${cell})=11,LEFT(${cell},1)="1",ISNUMBER(--${cell})))`
    case 'fatherPhone':
    case 'motherPhone':
    case 'guardianPhone':
    case 'villagePhone':
      return `OR(${cell}="",AND(LEN(${cell})=11,ISNUMBER(--${cell})))`
    case 'bankCard':
      return `OR(${cell}="",AND(LEN(${cell})>=16,LEN(${cell})<=19,ISNUMBER(--${cell})))`
    case 'studentNo':
      // Excel 公式没有正则，没法校验「只能字母数字」。
      // 这里只拦最明显的问题（空、太长），真正的格式校验放在导入时做。
      return `OR(${cell}="",AND(LEN(${cell})>=1,LEN(${cell})<=32))`
    case 'enrollMonth':
      return `OR(${cell}="",AND(LEN(${cell})=7,MID(${cell},5,1)="-",`
        + `ISNUMBER(--LEFT(${cell},4)),ISNUMBER(--RIGHT(${cell},2))))`
    case 'enrollScore':
      return `OR(${cell}="",AND(ISNUMBER(--${cell}),--${cell}>=0,--${cell}<=1000))`
    case 'name':
    case 'formerName':
    case 'counselor':
    case 'headTeacher':
    case 'fatherName':
    case 'motherName':
    case 'guardianName':
    case 'villageName':
      // 姓名类：至少 2 个字（LEN 对中文按字符算）
      return `OR(${cell}="",LEN(${cell})>=2)`
    case 'bankNo':
      return `OR(${cell}="",AND(LEN(${cell})=12,ISNUMBER(--${cell})))`
    default:
      return undefined
  }
}

/** 格式校验的填写提示。 */
export function formatHint(key: string, label: string): string {
  const hints: Record<string, string> = {
    idCard: '18 位身份证号，最后一位可以是字母 X。\n例：650102200501011234',
    phone: '11 位手机号，1 开头。\n例：13800138001',
    fatherPhone: '11 位手机号。留空表示没填。',
    motherPhone: '11 位手机号。留空表示没填。',
    guardianPhone: '11 位手机号。留空表示没填。',
    villagePhone: '11 位手机号。留空表示没填。',
    bankCard: '16~19 位纯数字。',
    studentNo: '字母或数字。\n例：2025001',
    enrollMonth: '必须是 xxxx-xx 格式。\n例：2025-09',
    enrollScore: '数字，0~1000 之间。\n例：485.5',
    name: '至少 2 个汉字，可以有「·」。',
    bankNo: '12 位纯数字。',
  }
  return hints[key] ?? `按实际填写${label}。`
}

/** 格式校验失败时的报错文案。 */
export function formatError(key: string, label: string): string {
  const errors: Record<string, string> = {
    idCard: '身份证号应该是 18 位（最后一位可以是 X）。',
    phone: '手机号应该是 11 位、以 1 开头。',
    fatherPhone: '手机号应该是 11 位。',
    motherPhone: '手机号应该是 11 位。',
    guardianPhone: '手机号应该是 11 位。',
    villagePhone: '手机号应该是 11 位。',
    bankCard: '银行卡号应该是 16~19 位数字。',
    studentNo: '学号不能为空。',
    enrollMonth: '请填成 2025-09 这样的年月格式。',
    enrollScore: '分数应该是 0~1000 之间的数字。',
    name: '姓名至少 2 个字。',
    bankNo: '开户行行号应该是 12 位数字。',
  }
  return errors[key] ?? `${label}格式可能不对。`
}

/** 按字段类型给的通用提示。 */
export function buildHint(field: FieldDef): string | undefined {
  if (field.kind === 'textarea') return '随便填，最长 2000 字。'
  if (field.kind === 'text') return `按实际填写${field.label}。`
  return undefined
}

/** 「填写说明」sheet 里的「填写要求」列。 */
export function describeColumn(column: ColumnPlan): string {
  if (column.computed) return '不用填 —— 保存后系统自动计算'

  const key = column.key
  const part = column.regionPart
  if (part === 'province') return '从下拉列表选择省份'
  if (part === 'city') return '选完省后从下拉列表选择市'
  if (part === 'district') return '选完省、市后从下拉列表选择区县'
  if (part === 'detail') return '街道/村/门牌号等，手填'

  if (key === 'college' || key === 'campus' || key === 'dormBuilding') {
    return '从下拉列表选择，不能手打'
  }
  if (key === 'major') return '先选学院，再从下拉列表选专业'
  if (key === 'className') return '先选专业，再从下拉列表选班级'
  if (key === 'dormRoom') return '先选宿舍楼，再从下拉列表选房间'
  if (key === 'majorCode') return '先选专业，再从下拉列表选代码'
  if (column.options !== undefined && column.options.length > 0) {
    return '从下拉列表选择，不能手打'
  }
  if (column.dictCategory !== undefined) return '从下拉列表选择，不能手打'

  return formatHint(key, column.label).replace(/\n/g, ' ')
}

/** 「填写说明」sheet 里的「示例」列。 */
export function sampleFor(column: ColumnPlan): string {
  if (column.computed) return '（自动）'

  const key = column.key
  const part = column.regionPart
  if (part === 'province') return '新疆维吾尔自治区'
  if (part === 'city') return '石河子市'
  if (part === 'district') return '东城街道'
  if (part === 'detail') return '1 号'

  const samples: Record<string, string> = {
    studentNo: '2025001', name: '张三', formerName: '张三丰',
    idCard: '650102200501011234', nation: '汉族',
    political: '共青团员', phone: '13800138001',
    enrollMonth: '2025-09', enrollYear: '2025级', currentGrade: '2025级',
    college: '交通工程学院', major: '汽车造型与改装技术',
    majorCode: '500210 汽车造型与改装技术', className: '汽车改装高23班',
    campus: '本校区', dormBuilding: '1号公寓', dormRoom: '101室',
    counselor: '李老师', headTeacher: '王老师',
    schoolLength: '3年', eduLevel: '高职专科', enrollStatus: '在校',
    leagueAt: '2020-05-04', partyAt: '2024-06-30',
    sourceKind: '普通高中生', admitKind: '基于高考直接招生',
    middleSchool: '乌鲁木齐第一中学', enrollScore: '485.5',
    examNo: '24650001123456', noticeNo: 'T2025001',
    hukouKind: '城镇', policeStation: '东城派出所',
    familyKind: '正常家庭', fatherName: '张大明',
    fatherPhone: '13900139001', fatherWork: '石河子市某公司',
    motherName: '李小华', motherPhone: '13900139002',
    motherWork: '石河子市某学校', guardianName: '张大明',
    guardianPhone: '13900139001', villageName: '张大明',
    villagePhone: '13900139001', wechat: 'zhangsan_2025',
    qq: '55185294', douyin: 'zhangsan2025',
    xiaohongshu: 'zhangsan2025', bankCard: '6222021234567890123',
    bankNo: '123456789012', bankName: '中国工商银行石河子分行',
    tuitionFee: '已缴清', dormFee: '已缴清', bookFee: '已缴清',
    difficultyLevel: '不困难', grantLevel: '一等助学金',
    classDuty: '班长', note: '班级干部',
  }

  if (column.options !== undefined && column.options.length > 0) {
    return column.options[0] ?? ''
  }
  return samples[key] ?? ''
}
