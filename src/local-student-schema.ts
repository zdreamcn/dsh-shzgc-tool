/**
 * 「本地自建数据」的字段定义与校验规则。
 *
 * ## 数据从哪来
 *
 * 按学校给的 71 项字段表逐条落地（序号 0~70）。这里只放**元数据**
 *（中文名、键名、类型、是否必填、字典），实际存取在 local-db.ts。
 *
 * ## 设计取舍
 *
 * 1. **键名用英文**：中文当列名在 SQL 里要处处引号，且导出/迁移容易踩编码。
 * 2. **字典分两类**：
 *    - `定长`：需求里写死的枚举（性别、政治面貌…），直接放在本文件
 *    - `可维护`：学院/专业/班级/校区/宿舍楼…，由用户在界面里增删，落库
 * 3. **省级联动**（籍贯、户籍、现居住地、高考报名地）只存**最终文本**，
 *    不建省市区三张表 —— 它们是标准行政区划，随需求变化少，
 *    存全名比存三列编码更好读，导出也更直接。
 * 4. **年度子表**：需求里注明「困难生等级 / 助学金等级」建议放年度资助子表。
 *    这次先落在主表（用户没要求分表），但在字段注释里标出，
 *    以后要拆时数据已在，不必回填。
 */

/** 字段类型，决定界面控件与校验。 */
export type StudentFieldKind =
  | 'photo'        // 个人照片：存相对路径
  | 'text'         // 普通文本框
  | 'name'         // 中文姓名（支持 · 分隔符，提供【插入·】）
  | 'idCard'       // 身份证号（18/15 位校验，可推性别与生日）
  | 'date'         // yyyy-MM-dd
  | 'yearMonth'    // yyyy年MM月
  | 'decimal'      // 保留 2 位小数
  | 'digits'       // 纯数字
  | 'phone'        // 手机号优先，兼容座机
  | 'select'       // 定长下拉（本文件 given）
  | 'dict'         // 可维护字典（落库，能增删）
  | 'region'       // 省/市/区联动 + 详细地址
  | 'regionOnly'   // 只要省/市/区三级，**不带详细地址**（籍贯、高考报名地）
  | 'computed'     // 由其它字段算出，界面只读（性别、出生日期、三个户籍判断）
  | 'textarea'     // 多行文本

/** 一个字段的完整定义。 */
export type StudentFieldDef = {
  /** 英文键名，也是数据库列名。 */
  key: string
  /** 中文名，界面标签与导入表头都用它。 */
  label: string
  kind: StudentFieldKind
  /** 必填。清单里只标了学号为「不可为空」。 */
  required?: boolean
  /** 定长枚举（kind='select' 时给）。 */
  options?: readonly string[]
  /** 可维护字典的分类键（kind='dict' 时给），对应 dict 表的 category。 */
  dictCategory?: string
  /**
   * 该字段的选项来自**层级节点表**（而不是扁平字典）。
   *
   * 学院/专业/班级/宿舍楼/宿舍号 是层级关系，选项要从 `node` 表按
   * kind 过滤，不能走 dict —— dict 里没有上下级信息。
   */
  nodeKind?:
    | 'campus' | 'college' | 'major' | 'class'
    | 'dormBuilding' | 'dormRoom'
    | 'majorSection' | 'majorCategory' | 'majorClass' | 'majorCode'
  /** 关联上级字典（如「宿舍号」依赖「宿舍楼」），用于界面联动提示。 */
  dependsOn?: string
  /**
   * 正则校验规则（需求逐条给定）。
   *
   * 放在 schema 里而不是散在 store 的 switch 里：71 个字段的规则一眼能对完，
   * 也不会出现「界面提示一套、后端校验另一套」。
   *
   * 只对**非空值**生效 —— 空值是否允许由 `required` 决定。
   */
  pattern?: RegExp
  /** 正则不匹配时显示的话（要能指导用户怎么改）。 */
  patternHint?: string
  /** 额外校验函数，用于正则表达不了的规则（如「必须包含某个词」）。 */
  extraCheck?: (value: string) => string | undefined
  /**
   * 唯一约束（需求）：同一个值不能出现在两条记录里。
   *
   * **只对非空值生效** —— 空字符串不参与唯一性，
   * 否则「多个学生都没填微信号」会互相冲突，全都存不进去。
   *
   * 数据库层面也建了唯一索引（见 local-db.ts 的 uniqueNonEmpty），
   * 这里标记是为了让界面能提前提示、也让校验能给出可读的字段名。
   */
  unique?: boolean
  /** 字段说明（界面上作为提示文字）。 */
  hint?: string
}

/** 性别（需求：由身份证自动截取，支持人工更正）。 */
const GENDER = ['男', '女'] as const

/** 政治面貌。 */
const POLITICAL = [
  '中共党员', '中共预备党员', '共青团员', '无党派人士', '其他民主党派', '群众',
] as const

/** 生源类型。 */
const SOURCE_KIND = ['普通高中生', '三校生', '其他'] as const

/** 高考录取方式。 */
const ADMIT_KIND = ['基于高考直接招生', '单独考试招生', '其他'] as const

/** 学制。 */
const SCHOOL_LENGTH = ['2年', '3年', '4年', '5年'] as const

/** 学历层次。 */
const EDU_LEVEL = [
  '高职专科', '职业本科', '五年一贯制专科', '三二分段专科', '3+2联合培养本科',
] as const

/** 学籍状态。 */
const ENROLL_STATUS = [
  '在校', '退学', '开除', '休学', '毕业', '结业', '保留学籍',
  '保留入学资格', '肄业', '暂缓注册', '未报到',
] as const

/** 班级职务。 */
const CLASS_DUTY = ['无', '班长', '团支书', '学委', '二级班委', '宿舍长'] as const

/*
 * 原「户籍与身份证地址是否一致」的枚举已删除（需求）：
 * 现在用「同身份证地址」勾选框表达，留着是两套说法。
 */

/** 户口性质。 */
const HUKOU_KIND = ['农户', '城镇', '非农户'] as const

/** 家庭类别。 */
const FAMILY_KIND = [
  '正常家庭', '离异家庭', '单亲（丧偶）', '孤儿', '重组家庭（继父/继母）',
  '事实无人抚养', '寄养/隔代监护', '未婚单亲家庭', '其他',
] as const

/** 是/否 通用。 */
const YES_NO = ['是', '否'] as const

/** 困难生等级。 */
const DIFFICULTY = ['特别困难', '困难', '一般困难', '不困难'] as const

/** 助学金等级。 */
const GRANT = [
  '一等助学金', '二等助学金', '三等助学金', '退役士兵国家助学金', '不享受',
] as const

/** 学费缴纳情况。 */
const FEE_TUITION = ['未缴纳', '已缴清', '助学贷款', '学费减免', '其他'] as const

/** 住宿费缴纳情况。 */
const FEE_DORM = ['未缴纳', '已缴清', '助学贷款', '住宿费减免', '其他'] as const

/** 书本费缴纳情况（需求：移除助学贷款选项）。 */
const FEE_BOOK = ['未缴纳', '已缴清', '书费减免', '其他'] as const

/**
 * 71 项字段，顺序即界面顺序（与学校给的序号 0~70 一致）。
 *
 * 序号 0「个人照片」也在列表里，但它的编辑走单独的上传控件。
 */
export const STUDENT_FIELDS: readonly StudentFieldDef[] = [
  { key: 'photo', label: '个人照片', kind: 'photo', hint: '可留空' },
  /* 学号：只允许字母数字，不可留空 */
  { key: 'studentNo', label: '学号', kind: 'text', required: true, unique: true, pattern: /^[A-Za-z0-9]+$/, patternHint: '只能输入字母、数字' },
  /* 姓名：至少两个汉字，只允许汉字和间隔符 ·，不可留空 */
  { key: 'name', label: '姓名', kind: 'name', required: true, pattern: /^(?=(?:.*[\u4e00-\u9fa5]){2})[\u4e00-\u9fa5]+(?:·[\u4e00-\u9fa5]+)*$/, patternHint: '至少 2 个汉字，中间可用「·」分隔（如 阿卜杜外力·麦麦提敏）' },
  /* 曾用名：规则同姓名，但可留空 */
  { key: 'formerName', label: '曾用名', kind: 'name', pattern: /^(?=(?:.*[\u4e00-\u9fa5]){2})[\u4e00-\u9fa5]+(?:·[\u4e00-\u9fa5]+)*$/, patternHint: '至少 2 个汉字，中间可用「·」分隔（如 阿卜杜外力·麦麦提敏）' },
  /* 身份证：18 位，数字 + 末位可为 X，不可留空 */
  { key: 'idCard', label: '身份证号', kind: 'idCard', required: true, unique: true, pattern: /^\d{17}[\dXx]$/, patternHint: '应为 18 位，最后一位可为字母 X' },
  /* 需求：性别/出生日期由身份证算出，**不可人工修改**；性别必填 */
  { key: 'gender', label: '性别', kind: 'computed', required: true, hint: '由身份证号计算' },
  { key: 'nation', label: '民族', kind: 'dict', dictCategory: 'nation', required: true },
  { key: 'birthday', label: '出生日期', kind: 'computed', hint: '由身份证号计算' },
  /* 需求：政治面貌可留空（原先是必填） */
  { key: 'political', label: '政治面貌', kind: 'select', options: POLITICAL },
  { key: 'leagueAt', label: '入团时间', kind: 'date' },
  { key: 'partyAt', label: '入党时间', kind: 'date' },
  { key: 'birthplace', label: '籍贯', kind: 'regionOnly' },
  { key: 'examProvince', label: '高考报名省市区', kind: 'regionOnly' },
  { key: 'sourceKind', label: '生源类型', kind: 'select', options: SOURCE_KIND },
  { key: 'admitKind', label: '高考录取方式', kind: 'select', options: ADMIT_KIND },
  /* 中学校名：长度不少于 4 个中文字符 */
  { key: 'middleSchool', label: '中学校名', kind: 'text', pattern: /^[\u4e00-\u9fa5]{4,}$/, patternHint: '不少于 4 个中文字符' },
  /* 入学分数：必须是整数或浮点数 */
  { key: 'enrollScore', label: '入学分数', kind: 'decimal', pattern: /^\d+(\.\d+)?$/, patternHint: '只能是整数或浮点数' },
  /* 考生号 / 通知书编号：只能字母数字 */
  { key: 'examNo', label: '考生号', kind: 'text', unique: true, pattern: /^[A-Za-z0-9]+$/, patternHint: '只能输入字母、数字' },
  { key: 'noticeNo', label: '通知书编号', kind: 'text', unique: true, pattern: /^[A-Za-z0-9]+$/, patternHint: '只能输入字母、数字' },
  { key: 'enrollMonth', label: '入学年月', kind: 'yearMonth', required: true },
  { key: 'enrollYear', label: '入学年级', kind: 'dict', dictCategory: 'enrollYear', required: true, hint: '新年级到「字典管理」里加' },
  /*
   * 当前年级（需求）：和入学年级用同一个字典。
   *
   * 选入学年级时会自动带过来（省得再选一次），但**允许手动改** ——
   * 留级、跳级、休学复学的人当前年级和入学年级不一致，这是真实情况。
   *
   * 自动填充**只在用户主动选入学年级那一刻**发生，之后不再覆盖，
   * 否则用户改过的值会被冲掉。
   */
  { key: 'currentGrade', label: '当前年级', kind: 'dict', dictCategory: 'enrollYear', required: true, hint: '默认跟随入学年级，可手动更正' },
  { key: 'schoolLength', label: '学制', kind: 'select', options: SCHOOL_LENGTH, required: true },
  { key: 'eduLevel', label: '学历层次', kind: 'select', options: EDU_LEVEL, required: true },
  { key: 'enrollStatus', label: '学籍状态', kind: 'select', options: ENROLL_STATUS, required: true },
  { key: 'college', label: '学院', kind: 'dict', nodeKind: 'college', required: true },
  { key: 'major', label: '专业', kind: 'dict', nodeKind: 'major', dependsOn: 'college', required: true },
  { key: 'majorCode', label: '专业代码', kind: 'dict', nodeKind: 'majorCode', required: true, hint: '选专业后自动带出，可手动更正' },
  { key: 'className', label: '班级', kind: 'dict', nodeKind: 'class', dependsOn: 'major', required: true },
  { key: 'counselor', label: '辅导员姓名', kind: 'name', required: true, pattern: /^(?=(?:.*[\u4e00-\u9fa5]){2})[\u4e00-\u9fa5]+(?:·[\u4e00-\u9fa5]+)*$/, patternHint: '至少 2 个汉字，中间可用「·」分隔（如 阿卜杜外力·麦麦提敏）' },
  { key: 'headTeacher', label: '班主任姓名', kind: 'name', required: true, pattern: /^(?=(?:.*[\u4e00-\u9fa5]){2})[\u4e00-\u9fa5]+(?:·[\u4e00-\u9fa5]+)*$/, patternHint: '至少 2 个汉字，中间可用「·」分隔（如 阿卜杜外力·麦麦提敏）' },
  /* 班级职务：默认「无」，可留空 */
  { key: 'classDuty', label: '班级职务', kind: 'select', options: CLASS_DUTY, hint: '默认「无」' },
  /*
   * 校区：走层级节点表（不是扁平字典）。
   *
   * 之前写的是 dictCategory: 'campus'，但字典管理界面里校区已经改成
   * 层级节点了（{ type: 'node', key: 'campus' }）—— 用户在 node 表里加，
   * 表单却去 dict 表里读，所以下拉永远是空的。
   */
  { key: 'campus', label: '校区', kind: 'dict', nodeKind: 'campus', required: true, hint: '默认「本校区」' },
  { key: 'dormBuilding', label: '宿舍楼', kind: 'dict', nodeKind: 'dormBuilding', required: true },
  { key: 'dormRoom', label: '宿舍号', kind: 'dict', nodeKind: 'dormRoom', dependsOn: 'dormBuilding', required: true },
  { key: 'idCardAddress', label: '身份证地址', kind: 'region', hint: '身份证印刷地址' },
  { key: 'hukouAddress', label: '户口本地址', kind: 'region', hint: '下面三个户籍判断的依据' },
  { key: 'homeAddress', label: '现居住家庭地址', kind: 'region', hint: '走访地址' },
  { key: 'hukouKind', label: '户口性质', kind: 'select', options: HUKOU_KIND },
  { key: 'familyKind', label: '家庭类别', kind: 'select', options: FAMILY_KIND },
  { key: 'fatherName', label: '父亲姓名', kind: 'name', pattern: /^(?=(?:.*[\u4e00-\u9fa5]){2})[\u4e00-\u9fa5]+(?:·[\u4e00-\u9fa5]+)*$/, patternHint: '至少 2 个汉字，中间可用「·」分隔（如 阿卜杜外力·麦麦提敏）' },
  { key: 'fatherPhone', label: '父亲电话', kind: 'phone', pattern: /^1\d{10}$/, patternHint: '应为 11 位手机号' },
  { key: 'fatherWork', label: '父亲工作单位', kind: 'text' },
  { key: 'motherName', label: '母亲姓名', kind: 'name', pattern: /^(?=(?:.*[\u4e00-\u9fa5]){2})[\u4e00-\u9fa5]+(?:·[\u4e00-\u9fa5]+)*$/, patternHint: '至少 2 个汉字，中间可用「·」分隔（如 阿卜杜外力·麦麦提敏）' },
  { key: 'motherPhone', label: '母亲电话', kind: 'phone', pattern: /^1\d{10}$/, patternHint: '应为 11 位手机号' },
  { key: 'motherWork', label: '母亲工作单位', kind: 'text' },
  { key: 'guardianName', label: '监护人姓名', kind: 'name', pattern: /^(?=(?:.*[\u4e00-\u9fa5]){2})[\u4e00-\u9fa5]+(?:·[\u4e00-\u9fa5]+)*$/, patternHint: '至少 2 个汉字，中间可用「·」分隔（如 阿卜杜外力·麦麦提敏）' },
  { key: 'guardianPhone', label: '监护人电话', kind: 'phone', pattern: /^1\d{10}$/, patternHint: '应为 11 位手机号' },
  { key: 'villageName', label: '村干部（社区）姓名', kind: 'name', pattern: /^(?=(?:.*[\u4e00-\u9fa5]){2})[\u4e00-\u9fa5]+(?:·[\u4e00-\u9fa5]+)*$/, patternHint: '至少 2 个汉字，中间可用「·」分隔（如 阿卜杜外力·麦麦提敏）' },
  { key: 'villagePhone', label: '村干部（社区）联系电话', kind: 'phone', pattern: /^1\d{10}$/, patternHint: '应为 11 位手机号' },
  { key: 'xinjiangHukou', label: '是否新疆户籍', kind: 'computed', hint: '户口本地址在新疆则为「是」' },
  { key: 'southXinjiang', label: '是否南疆四地州户籍', kind: 'computed', hint: '喀什/和田/阿克苏/克孜勒苏 → 是' },
  { key: 'bingtuanHukou', label: '是否兵团户籍', kind: 'computed', hint: '自治区直辖县级行政区划下的13个兵团市 → 是' },
  { key: 'disabled', label: '是否残疾学生', kind: 'select', options: YES_NO },
  { key: 'dibao', label: '是否低保学生', kind: 'select', options: YES_NO },
  { key: 'povertyMonitor', label: '本人是否原建档立卡户', kind: 'select', options: YES_NO, hint: '原「防止返贫监测对象」，改名不改含义' },
  { key: 'veteran', label: '是否退役士兵', kind: 'select', options: YES_NO },
  { key: 'difficultyLevel', label: '困难生等级', kind: 'select', options: DIFFICULTY },
  { key: 'grantLevel', label: '助学金等级', kind: 'select', options: GRANT },
  { key: 'tuitionFee', label: '学费缴纳情况', kind: 'select', options: FEE_TUITION },
  { key: 'dormFee', label: '住宿费缴纳情况', kind: 'select', options: FEE_DORM },
  { key: 'bookFee', label: '书本费缴纳情况', kind: 'select', options: FEE_BOOK },
  /* 银行卡 16~19 位数字；行号 12 位数字 */
  { key: 'bankCard', label: '本人社保卡/银行卡号', kind: 'digits', unique: true, pattern: /^\d{16,19}$/, patternHint: '应为 16~19 位数字' },
  { key: 'bankNo', label: '开户行行号', kind: 'digits', pattern: /^\d{12}$/, patternHint: '应为 12 位数字' },
  /* 开户行名称：不少于 6 个中文字符 */
  { key: 'bankName', label: '开户行名称', kind: 'text', pattern: /^[\u4e00-\u9fa5]{6,}$/, patternHint: '不少于 6 个中文字符' },
  /* 本人联系方式：11 位手机号，符合最新号段规则 */
  { key: 'phone', label: '本人联系电话', kind: 'phone', required: true, unique: true, pattern: /^1[3-9]\d{9}$/, patternHint: '应为 11 位手机号（1 开头，第二位 3~9）' },
  /* 社媒账号：规则由需求给定 */
  { key: 'wechat', label: '微信号', kind: 'text', unique: true, pattern: /^[a-zA-Z][a-zA-Z0-9_-]{5,19}$/, patternHint: '以字母开头，6~20 位字母/数字/下划线/减号' },
  { key: 'qq', label: 'QQ号', kind: 'text', unique: true, pattern: /^[1-9]\d{4,10}$/, patternHint: '5~11 位数字，且不以 0 开头' },
  { key: 'douyin', label: '抖音号', kind: 'text', unique: true, pattern: /^[a-z0-9_]{4,20}$/, patternHint: '4~20 位小写字母/数字/下划线' },
  { key: 'xiaohongshu', label: '小红书账号', kind: 'text', unique: true, pattern: /^[a-zA-Z0-9_]{6,15}$/, patternHint: '6~15 位字母/数字/下划线' },
  /* 派出所名称：必须包含「公安局」或「派出所」或「分局」 */
  {
    key: 'policeStation', label: '户口所在地派出所名称', kind: 'text',
    extraCheck: value => (/公安局|派出所|分局/.test(value) ? undefined : '名称需包含「公安局」「派出所」或「分局」'),
  },
  { key: 'note', label: '备注', kind: 'textarea' },
] as const

/**
 * 按**导入模板的列顺序**排好的字段（不含个人照片）。
 *
 * ## 为什么不直接用 STUDENT_FIELDS 的顺序
 *
 * 前端录入表单沿用历史顺序（联系电话、社媒都靠后），
 * 而教务处要求的 Excel 列顺序不一样（联系电话紧跟政治面貌、
 * 6 个自动算字段放最后，见后端 \COLUMN_ORDER\ / \AUTO_TAIL\）。
 *
 * 下载的模板和「导入失败明细」**必须是同一个顺序**，
 * 否则老师拿着两份表对不上，没法照着改。
 *
 * 顺序来源：\ackend/data/field-schema.json\ 里的 \	emplateOrder\。
 */
export const TEMPLATE_COLUMN_ORDER: readonly string[] = [
  'studentNo', 'name', 'formerName', 'idCard', 'nation', 'political', 'phone',
  'enrollMonth', 'enrollYear', 'currentGrade', 'college', 'major', 'className',
  'campus', 'dormBuilding', 'dormRoom', 'counselor', 'headTeacher', 'classDuty',
  'schoolLength', 'eduLevel', 'enrollStatus', 'leagueAt', 'partyAt', 'wechat',
  'qq', 'douyin', 'xiaohongshu', 'examProvince', 'sourceKind', 'admitKind',
  'middleSchool', 'enrollScore', 'examNo', 'noticeNo', 'idCardAddress',
  'hukouAddress', 'homeAddress', 'birthplace', 'hukouKind', 'policeStation',
  'familyKind', 'fatherName', 'fatherPhone', 'fatherWork', 'motherName',
  'motherPhone', 'motherWork', 'guardianName', 'guardianPhone', 'villageName',
  'villagePhone', 'bankCard', 'bankNo', 'bankName', 'tuitionFee', 'dormFee',
  'bookFee', 'disabled', 'dibao', 'povertyMonitor', 'veteran',
  'difficultyLevel', 'grantLevel', 'note',
  /* 以下 6 个是自动算的，模板里放在最末尾 */
  'gender', 'birthday', 'majorCode', 'xinjiangHukou', 'southXinjiang',
  'bingtuanHukou',
]

/** 字段键名集合，供类型推导与校验。 */
export type StudentFieldKey = typeof STUDENT_FIELDS[number]['key']

/** 按中文名查字段定义（导入 Excel 时用表头匹配）。 */
export const STUDENT_FIELD_BY_LABEL = new Map(STUDENT_FIELDS.map(field => [field.label, field]))

/** 按英文键查字段定义。 */
export const STUDENT_FIELD_BY_KEY = new Map(STUDENT_FIELDS.map(field => [field.key, field]))

/** 按模板列顺序排好的字段定义（不含个人照片）。 */
export const TEMPLATE_FIELDS: readonly StudentFieldDef[] = TEMPLATE_COLUMN_ORDER
  .map(key => STUDENT_FIELD_BY_KEY.get(key))
  .filter((field): field is StudentFieldDef => field !== undefined)

/**
 * 可维护字典的初始值。
 *
 * 这些是「学校说可以自由增删」的码表。首次建库时写入，
 * 之后用户在界面上增删都落库，不再回看这里。
 * 给了初始值是为了让界面一打开就有东西可选，而不是空下拉框。
 */
export const SEED_DICTS: Record<string, readonly string[]> = {
  /*
   * 民族：**常用 7 个放最前**（需求）。
   *
   * 新疆的学校里这 7 个占绝大多数，放前面能少翻很多。
   * 其余按人口数量递减（与官方列表习惯一致），后 7 项顺序按需求给定。
   */
  nation: [
    '汉族', '维吾尔族', '回族', '哈萨克族', '蒙古族', '柯尔克孜族', '塔吉克族',
    // —— 以下为其余民族（按人口递减）——
    '藏族', '苗族', '彝族', '壮族', '布依族', '朝鲜族', '满族', '侗族', '瑶族',
    '白族', '土家族', '哈尼族', '傣族', '黎族', '傈僳族', '佤族', '畲族', '高山族',
    '拉祜族', '水族', '东乡族', '纳西族', '景颇族', '土族', '达斡尔族', '仫佬族',
    '羌族', '布朗族', '撒拉族', '毛南族', '仡佬族', '锡伯族', '阿昌族', '普米族',
    '怒族', '乌孜别克族', '俄罗斯族', '鄂温克族', '德昂族', '保安族', '裕固族',
    '京族', '塔塔尔族', '独龙族', '鄂伦春族', '赫哲族', '门巴族', '珞巴族', '基诺族',
  ],
  /*
   * 入学年级（需求：下拉 2022级~2033级，新年级在字典管理里加）。
   * 灌入一份起始区间，之后用户在字典里增删。
   */
  enrollYear: [
    '2022级', '2023级', '2024级', '2025级', '2026级', '2027级',
    '2028级', '2029级', '2030级', '2031级', '2032级', '2033级',
  ],
  college: [],
  major: [],
  majorCode: [],
  class: [],
  campus: [],
  dormBuilding: [],
  dormRoom: [],
}

/* ------------------------------------------------------------------ */
/* 空格清理                                                            */
/* ------------------------------------------------------------------ */

/**
 * 「看不见但会捣乱」的空白字符。
 *
 * `\s` 覆盖不了的部分单独列：
 *   U+3000 全角空格（中文输入法、从 Excel 复制常带）
 *   U+200B~U+200D 零宽空格/连接符
 *   U+2060 词连接符
 *   U+FEFF BOM（CSV/Excel 导出会带）
 */
const INVISIBLE = '\u3000\u200b\u200c\u200d\u2060\ufeff'
const INVISIBLE_RE = new RegExp(`[\\s${INVISIBLE}]+`, 'g')

/**
 * 去掉字符串里**所有**空白和不可见字符。
 *
 * 需求（用户）：录入数据里常带空格，`"张 梦想"` / `"  张梦翔"` / `"张梦翔  "`
 * 都要变成 `"张梦翔"`。这些空格肉眼难发现，但会让「张三」和「张 三」
 * 变成两个人，搜索匹配不上、唯一性校验也失效。
 *
 * **备注字段例外** —— 它可能有多行格式，清理会把内容毁掉。
 * 调用方负责跳过 `note`。
 */
export function cleanText(value: string): string {
  return value.replace(INVISIBLE_RE, '')
}

/**
 * 按字段清理：**备注原样保留**，其余全部去空白。
 *
 * 前后端必须用同一条规则，否则老师填完看着没问题、保存后被改掉。
 */
export function cleanFieldValue(key: string, value: string): string {
  if (key === 'note') return value
  return cleanText(value)
}

/** 清理一整份表单（提交前兜底）。`note` 不动。 */
export function cleanStudentForm(form: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(form)) {
    out[key] = typeof value === 'string' ? cleanFieldValue(key, value) : value
  }
  return out
}
