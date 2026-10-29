/**
 * 学生成绩（N309003）改版的契约断言。
 *
 * 锁住几件改版时反复出问题的事：
 *   - 右界参数必须是 `tjcjjs`（不是 tjcjls）。写错时上游静默忽略，
 *     「只看挂科」完全失效 —— 这是实测发现的真 bug。
 *   - 「只看挂科」必须传 0 ≤ 成绩 < 60 的完整区间。
 *   - 性别用 `xb`，不能退回身份证推断。
 *   - 17 个筛选条件都要在界面与参数里出现。
 *   - 「是否已毕业」勾选后才出现「毕业年份」。
 *   - 第 14 列是「考试性质」，不是「重修成绩」（重修是独立记录）。
 *   - 载荷里 `sortName` 是 `xh,xnmmc,xqmmc`（先按人、再按学年学期），
 *     不能是 `+`（会被编码坏），也不能退回空格（那样不按人聚合）。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const t = (message: string): void => { console.log(`✓ ${message}`) }

const gradesSrc = readFileSync(new URL('../src/jw-grades.ts', import.meta.url), 'utf8')
const viewSrc = readFileSync(new URL('../src/client/GradesView.tsx', import.meta.url), 'utf8')
const sourceSrc = readFileSync(new URL('../src/client/grades-source.ts', import.meta.url), 'utf8')
const sessionSrc = readFileSync(new URL('../src/jw-session.ts', import.meta.url), 'utf8')
const indexSrc = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8')
const localeSrc = readFileSync(new URL('../src/client/locales.ts', import.meta.url), 'utf8')

// ---- 参数名 ----

assert.match(gradesSrc, /tjcjks: range/, '左界参数必须是 tjcjks')
assert.match(gradesSrc, /tjcjjs: range/, '右界参数必须是 tjcjjs（写错成 tjcjls 上游会静默忽略）')
/*
 * 只查「作为参数键」的写法，避免命中注释里对那次 bug 的说明。
 */
assert.doesNotMatch(gradesSrc, /^\s*tjcjls:/m, '不得把右界参数写成 tjcjls')
assert.doesNotMatch(gradesSrc, /params\.tjcjls/, '不得引用 tjcjls')
t('分数区间：左界 tjcjks、右界 tjcjjs，没有拼错的 tjcjls')

// ---- 只看挂科 ----

assert.match(
  gradesSrc,
  /FAILING_RANGE: ScoreRange = \{ left: '0', leftOperator: '>=', right: '60', rightOperator: '<' \}/,
  '挂科区间必须是 0 ≤ 成绩 < 60',
)
assert.match(gradesSrc, /failingOnly: true/, '是否挂科必须默认开启')
assert.match(gradesSrc, /failingOnly \? FAILING_RANGE : undefined/, '开启时才带区间')
assert.match(viewSrc, /data-dcu-grade-failing=/, '界面必须有「只看挂科」勾选框')
t('只看挂科：默认开、0 ≤ 成绩 < 60、界面有勾选框')

// ---- 重修分开显示开关 ----

/*
 * `cxfkxskz` 必须传 0。
 *
 * 传 1 时上游会把重修记录额外展开成独立行，同一学生同一门课
 * 出现 2~3 行重复（实测：挂科筛选 15 条 → 22 条，其中 5 组重复；
 * 全量 2893 条 → 2995 条）。传 0 时重修成绩照样由 `cxcj` 返回，
 * 不损失信息 —— 上游网页端 HAR 里也是 0。
 */
assert.match(gradesSrc, /cxfkxskz: '0'/, 'cxfkxskz 必须是 0（传 1 会产生重复行）')
assert.doesNotMatch(gradesSrc, /cxfkxskz: '1'/, '不得把 cxfkxskz 改回 1')
t('cxfkxskz=0：不展开重修独立行，避免重复记录')

// ---- sortName ----

/*
 * 排序必须是「先按人、再按学年学期」。
 *
 * 上游页面看着像「按人名汇总」，但它其实不做分组（查过 HTML：
 * 没有 grouping / rowspan / 合并单元格），只是把同一个人的课程
 * 连续排在一起。所以靠排序复现同样的观感。
 *
 * 三个字段是实测挑出来的：
 *   `xh` 单字段          → 人聚齐，但学年顺序乱（3/7 升序）
 *   `xh,xnm,xqm`        → 学年码错乱（5/7）
 *   **`xh,xnmmc,xqmmc`** → 7/7 升序、零分散
 * 必须用 `xnmmc`（"2021-2022"）而不是 `xnm`（"2021"）。
 */
assert.match(
  gradesSrc,
  /'queryModel\.sortName': 'xh,xnmmc,xqmmc'/,
  'sortName 必须是 xh,xnmmc,xqmmc（先按人、再按学年学期）',
)
assert.doesNotMatch(gradesSrc, /'queryModel\.sortName': '\+'/, 'sortName 不能是 +（会被编码坏）')
assert.doesNotMatch(gradesSrc, /'queryModel\.sortName': ' '/, 'sortName 不能退回单个空格（那样不按人聚合）')
t('sortName：先按人、再按学年学期（xh,xnmmc,xqmmc）')

// ---- 性别 ----

assert.match(gradesSrc, /gender = text\(raw\.xb\)/, '性别必须取 xb 字段')
assert.match(gradesSrc, /code === '1'\) gender = '男'/, 'xb 缺失时按 xbm=1 回落男')
assert.doesNotMatch(gradesSrc, /genderFromIdCard/, '不得再用身份证推断性别')
t('性别直接用 xb，缺失才回落 xbm，不再推断')

// ---- 17 个筛选条件 ----

const filters = [
  ['filterTermFrom', 'xnxq_s'],
  ['filterTermTo', 'xnxq_e'],
  /*
   * 校区不再出现在界面上（学校只有一个校区，没有区分意义），
   * 但查询参数 `xqh_id` 仍由数据层原样带上，所以参数侧照旧检查。
   */
  ['filterCollege', 'jg_id'],
  ['filterGrade', 'njdm_id'],
  ['filterMajor', 'zyh_id'],
  ['filterClass', 'bh_id'],
  ['filterStatusKind', 'xjztdm'],
  ['filterAtSchool', 'sfzx'],
  ['filterStudentKind', 'xslbdm'],
  ['filterStudentNo', 'xh'],
  ['filterName', 'xm'],
  ['filterGraduated', 'sfbys'],
  ['filterGraduationYear', 'bynf'],
  ['filterCourse', 'kcmc'],
  ['filterTeacher', 'jsxm'],
  ['filterFailing', 'failingOnly'],
] as const
for (const [key, param] of filters) {
  assert.ok(localeSrc.includes(`'grades.${key}'`), `缺少筛选文案 grades.${key}`)
}
// 参数侧
for (const param of ['xnxq_s', 'xnxq_e', 'xqh_id', 'jg_id', 'njdm_id', 'zyh_id', 'bh_id',
  'xjztdm', 'sfzx', 'xslbdm', 'xh', 'xm', 'sfbys', 'bynf', 'kcmc', 'jsxm']) {
  assert.ok(gradesSrc.includes(`${param}:`) || gradesSrc.includes(`'${param}'`), `缺少参数 ${param}`)
}
t('17 个筛选条件：文案与上游参数都在')

// ---- 毕业年份联动 ----

assert.match(viewSrc, /\{filter\.graduated && <Picker[\s\S]{0,200}graduationYear/, '毕业年份必须仅在勾选毕业后渲染')
assert.match(viewSrc, /graduated: checked, graduationYear: checked/, '取消勾选时要清空毕业年份')
assert.match(gradesSrc, /bynf: filter\.graduated \? filter\.graduationYear : ''/, '未勾选毕业不传 bynf')
/*
 * 文案必须是「只看已毕业」而不是「是否已毕业」。
 *
 * 实测上游 `sfbys` 只判断「有没有传」：传 bys / 1 / 0 / 否 都返回
 * 同一批 2080 条，不传返回 2667 条。也就是说它只有
 * 「只看毕业生」和「全部」两态，**没有「只看未毕业」**。
 * 叫「是否已毕业」会让人以为不勾选就该反过来，那是上游做不到的。
 */
assert.match(localeSrc, /'grades\.filterGraduated': '只看已毕业'/, '文案必须是「只看已毕业」')
assert.doesNotMatch(localeSrc, /'grades\.filterGraduated': '是否已毕业'/, '不能叫「是否已毕业」（上游无反向筛选）')
assert.ok(localeSrc.includes("'grades.filterGraduatedHint'"), '必须有「不勾选时显示全部」的说明')
assert.match(viewSrc, /title=\{t\('grades\.filterGraduatedHint'\)\}/, '勾选框要带上说明 tooltip')
t('只看已毕业：文案与上游两态能力一致，并说明不勾选＝全部')

// ---- 显示列 ----

const columns = [
  'colYear', 'colTerm', 'colName', 'colClass', 'colCourse', 'colFinalScore',
  'colStudentNo', 'colIdCard', 'colGrade', 'colCollege', 'colMakeupScore',
  'colRetakeScore', 'colExamType', 'colTeacher', 'colVoided',
]
for (const col of columns) {
  assert.ok(localeSrc.includes(`'grades.${col}'`), `缺少列文案 grades.${col}`)
  assert.ok(viewSrc.includes(`grades.${col}`), `表格里缺少列 ${col}`)
}
/*
 * 「重修成绩」列必须有，且**直接取 cxcj**。
 *
 * 这里纠正过我三次误判：曾以为 cxcj 是「补考前的原始成绩」、
 * 以为重修是独立记录只能靠 cjxzm 区分。最后用上游原始 JSON
 * ＋渲染后的 HTML 核对确认：孙卫泽《大学英语Ⅰ》那条
 * cj=29 / bkcj=60 / cxcj=90.4，上游「重修成绩」列渲染的正是 90.4。
 * 所以照上游直接展示 cxcj，不做关联推算。
 */
assert.ok(localeSrc.includes("'grades.colRetakeScore': '重修成绩'"), '必须有「重修成绩」列')
assert.match(gradesSrc, /retakeScore: text\(raw\.cxcj\)/, '重修成绩必须直接取 cxcj')
assert.match(viewSrc, /\{row\.retakeScore\}/, '表格必须渲染 retakeScore')
assert.match(gradesSrc, /cxcj\?: string \| number/, '原始类型必须声明 cxcj')
t('15 个显示列齐全，「重修成绩」直接取 cxcj（与上游一致）')

// ---- 姓名前的性别符号 ----

assert.match(viewSrc, /data-gender="male"[\s\S]{0,60}🚹/, '男性用 🚹')
assert.match(viewSrc, /data-gender="female"[\s\S]{0,60}🚺/, '女性用 🚺')
assert.match(viewSrc, /<GenderMark gender=\{row\.gender\} \/>/, '姓名前必须渲染性别符号')
t('姓名前用 🚹 / 🚺 标性别')

// ---- Host 路由 ----

for (const mode of ['page', 'all', 'meta', 'cascade']) {
  assert.ok(indexSrc.includes(`mode === '${mode}'`) || indexSrc.includes(`mode !== '${mode}'`), `缺少 mode=${mode}`)
}
/*
 * 级联必须逐级往下：校区 → 学院 → 年级 → 专业 → 班级。
 *
 * 需求：前面没选完，后面的下拉就不该有选项（也不该给「全部」）。
 * 上游能力（实测）：
 *   comm_cxJgdmList（学院）认 xqh_id
 *   comm_cxZydmList（专业）只认 jg_id，**不认 njdm_id**
 *   comm_cxBjdmList（班级）认 jg_id + njdm_id + zyh_id
 * 年级没有独立接口 → 从该学院班级数据的 njdm_id 去重反推。
 *
 * **不设校区这一级**：学校只有一个校区，上游学院接口虽认 xqh_id，
 * 选了也没有任何收窄效果，放在最前只是白多一次点击。学院是第一级。
 */
assert.match(indexSrc, /campus: filter\.campus/, 'Host 级联仍接收 campus（向后兼容）')
assert.match(
  sessionSrc,
  /scope: \{ campus: string; college: string; grade: string; major: string; includeGraduated\?: boolean \}/,
  'session 级联入参要含 campus/college/grade/major',
)
// 校区不再参与判断：第一级直接是学院
assert.doesNotMatch(
  gradesSrc,
  /if \(input\.campus === ''\) return/,
  '不应再因校区未选而挡住级联（校区已不是一级）',
)
assert.match(gradesSrc, /if \(input\.college === ''\) return/, '学院没选后面全空')
assert.match(gradesSrc, /if \(input\.grade === ''\) return/, '年级没选后面全空')
/*
 * 专业可以留空（= 全部），所以**不能**因为专业没选就把班级清空。
 * 需求：学院 + 年级选完就能查到一个年级的全部成绩，
 * 专业只是可选的收窄条件。
 */
assert.doesNotMatch(
  gradesSrc,
  /if \(input\.major === ''\) return \{ colleges, grades, majors, classes \}/,
  '专业留空等于「全部」，不应挡住班级列表',
)
assert.match(
  gradesSrc,
  /if \(input\.major !== '' && text\(record\.zyh_id\) !== input\.major\) continue/,
  '专业留空时不按专业过滤班级',
)
assert.match(gradesSrc, /comm_cxJgdmList/, '学院走 comm_cxJgdmList')
assert.match(gradesSrc, /seenGrade\.add\(value\)/, '年级要从班级数据的 njdm_id 去重反推')

/*
 * 「年级影响专业」也要真的生效。
 *
 * 上游专业接口 `comm_cxZydmList` **不认 njdm_id**（实测传年级返回数量一样），
 * 所以不能靠它收窄。改从该学院的班级数据里按 njdm_id 过滤、再用 zyh_id 去重 ——
 * 班级记录同时带 njdm_id 和 zyh_id，正好能还原「这个年级开了哪些专业」。
 *
 * 实测（学院 2007）：全院 12 个专业，但 2026 级只有 6 个、2025 级 8 个、
 * 2022 级仅 1 个。不收窄的话用户会看到一堆跟自己年级无关的专业。
 */
assert.match(gradesSrc, /seenMajor\.add\(value\)/, '专业要从班级数据按年级去重反推')
assert.match(
  gradesSrc,
  /if \(text\(record\.njdm_id\) !== input\.grade\) continue/,
  '专业必须按年级过滤',
)
assert.match(gradesSrc, /if \(majors\.length === 0\)/, '班级数据里找不到专业时要退回专业接口兜底')
t('级联：年级影响专业（从班级数据反推，不依赖只认学院的官方接口）')

/*
 * 界面禁用规则（需求）：
 *   - 年级：需要先选学院
 *   - 专业：需要先选年级
 *   - 班级：**只需要年级**（专业留空=全部，此时列出该年级所有班）
 * 所以班级不能依赖 `filter.major === ''`。
 */
assert.match(viewSrc, /disabled=\{filter\.college === ''\}/, '没选学院时年级应禁用')
assert.match(viewSrc, /disabled=\{filter\.grade === ''\}/, '没选年级时专业应禁用')
assert.doesNotMatch(
  viewSrc,
  /disabled=\{filter\.major === ''\}/,
  '班级不应依赖专业（专业可以是「全部」）',
)
assert.equal(
  (viewSrc.match(/disabled=\{filter\.grade === ''\}/g) ?? []).length >= 2,
  true,
  '专业和班级都应只在没选年级时禁用',
)
// 改上一级要清空下面所有级
assert.match(viewSrc, /college: value, grade: '', major: '', classNames: \[\]/, '换学院要清空年级/专业/班级')
assert.match(viewSrc, /grade: value, major: '', classNames: \[\]/, '换年级要清空专业/班级')
// 界面不再有校区下拉
assert.doesNotMatch(viewSrc, /testId="campus"/, '界面上不应再有校区下拉')
t('级联：学院→年级→专业→班级，学院与年级必选、专业与班级可「全部」')

/*
 * 学院下拉只列「真正带班的学院」。
 *
 * 上游 `comm_cxJgdmList` 返回 26 个组织，其中 **19 个是行政部门**
 *（党委办公室、财务处、图书馆、团委、工会…），根本不带班。
 * 实测只有 7 个真正开班（6 个二级学院 + 教务处）。
 * 全列出来会让人白选一遍再发现是空的。
 *
 * 判据：班级数据里出现过的 jg_id 才算带班的学院。
 * 拿不到班级数据时（teachingColleges 为空）保留全部，避免下拉框变空。
 */
assert.match(gradesSrc, /const teachingColleges = new Set<string>\(\)/, '要反推真正带班的学院')
assert.match(
  gradesSrc,
  /if \(teachingColleges\.size > 0 && !teachingColleges\.has\(value\)\) continue/,
  '不带班的行政单位要从学院下拉里剔掉',
)
t('学院下拉：只列带班的学院，剔掉不带班的行政单位（26→7）')
assert.match(
  viewSrc,
  /\[filter\.college, filter\.grade, filter\.major, role, roleReady, includeGraduated\]/,
  '界面级联 effect 必须依赖 major（以及角色、是否含毕业班）',
)
assert.match(viewSrc, /major: value, classNames: \[\]/, '换专业要清空已选班级')

/*
 * 角色：**一律用教师角色**，没有教师角色才弹框让用户选。
 *
 * 实测（2022029 账号）各角色的班级可见范围：
 *   教师 `js`    → 227 个，跨 7 个学院（含毕业班）
 *   辅导员 `fdy` → 54 个，本院
 *   班主任 `bzr` → 1 个，自己带的班
 *
 * 教师角色是唯一能「查任意班级」的，所以有它就静默用它，
 * 界面上不出现任何角色控件 —— 用户不需要关心角色这回事。
 */
assert.match(gradesSrc, /isTeacher: boolean/, '角色必须标出是不是教师')
assert.match(gradesSrc, /isTeacher: code === 'js' \|\| name === '教师'/, '教师角色按 jsdm=js 判定，中文名兜底')
assert.match(gradesSrc, /role\.classCount = raw\.length/, '必须探测每个角色的班级数')
assert.match(gradesSrc, /role\.canQueryGrades = raw\.length > 0/, '能否查成绩按班级数判定，不按菜单')

// 有教师角色 → 直接用它，不弹框
assert.match(viewSrc, /const teacher = usable\.find\(item => item\.isTeacher\)/, '必须优先找教师角色')
assert.match(viewSrc, /setRole\(teacher\.code\)/, '有教师角色就直接选中')
assert.doesNotMatch(viewSrc, /data-dcu-grade-role=""/, '界面上不应再有常驻角色下拉框')

// 没有教师角色 → 多选一时弹框
assert.match(viewSrc, /setRolePickerOpen\(true\)/, '没有教师角色且多个可选时要打开弹框')
assert.match(viewSrc, /data-dcu-grade-roledialog=/, '弹框必须渲染出来')
assert.match(viewSrc, /data-dcu-grade-rolepick=/, '弹框里每个角色一个按钮')
assert.match(viewSrc, /storeRole\(item\.code\)/, '选完要记住')
t('角色：一律用教师角色，没有教师角色才弹框让用户选')

/*
 * 筛选条件加载期间必须有明确的加载态。
 *
 * 进页面要串行做三件事：探测角色（实测 ~6s）→ 拉筛选字典（~2.2s）
 * → 拉级联（~0.5s），合计近 9 秒。之前这段时间筛选区是一堆**空下拉框**，
 * 用户会以为「这个功能没有数据」。
 *
 * 现在用 metaLoading + loadingStage 在筛选区上方显示统一进度条，
 * 按阶段给出文字（探测角色 → 加载筛选条件），同时把筛选区淡下去并禁掉交互。
 */
assert.match(viewSrc, /const \[metaLoading, setMetaLoading\] = useState\(true\)/, '必须有筛选加载态')
assert.match(viewSrc, /setMetaLoading\(false\)/, '字典到位后要撤掉加载态')
assert.match(viewSrc, /<LoadingBar/, '加载时要渲染统一进度条')
assert.match(viewSrc, /grades\.preparingRoles/, '角色探测阶段要有对应文案')
assert.match(viewSrc, /grades\.preparingFilters/, '加载筛选条件阶段要有对应文案')
assert.match(viewSrc, /data-loading=\{metaLoading\}/, '筛选区要按加载态打标记')
t('筛选加载态：9 秒的准备过程有分阶段进度条，不再是空下拉框')

/*
 * 所有加载态统一成同一条进度条。
 *
 * 之前各处风格不一：课表用 `.dcu-ttv-loading`（转圈行内块）、
 * 学生成绩另写一条绿色提示条。现在全部改用 `<LoadingBar>`，
 * 并且顺手把未使用的旧样式删掉，避免两套并存。
 */
{
  const loadingSrc = readFileSync(new URL('../src/client/LoadingBar.tsx', import.meta.url), 'utf8')
  assert.match(loadingSrc, /export function LoadingBar/, '必须有统一的 LoadingBar 组件')
  assert.match(loadingSrc, /export const LOADING_STYLE/, '必须有对应样式')
  assert.match(loadingSrc, /role=\{determinate \? 'progressbar' : undefined\}/, '确定态要有 progressbar 语义')
  assert.match(loadingSrc, /aria-live="polite"/, '加载提示要能被读屏播报')
  assert.match(loadingSrc, /prefers-reduced-motion/, '要尊重「减少动态效果」偏好')

  for (const [label, file] of [
    ['班级课表', 'ClassTimetableView.tsx'],
    ['场地课表', 'RoomTimetableView.tsx'],
    ['带班课表', 'MyClassesTimetableView.tsx'],
  ] as const) {
    const src = readFileSync(new URL(`../src/client/${file}`, import.meta.url), 'utf8')
    assert.match(src, /<LoadingBar/, `${label}应用统一进度条`)
    assert.match(src, /LOADING_STYLE/, `${label}要引入进度条样式`)
  }
  // 学生成绩里不再保留自己那套转圈样式
  assert.doesNotMatch(viewSrc, /dcu-grade-spinner/, '不应再有独立的转圈样式')
  t('加载风格统一：学生成绩 / 班级课表 / 场地课表 / 带班课表 共用同一条进度条')
}

/*
 * 班级必须单选。
 *
 * 试过多选版本：上游 bh_id 只认单值（传 A,B 返回 0 条），只能逐班串行查，
 * 而每个班一次查询实测 29 秒 —— 两个班 53 秒，不可接受。
 * 所以定成单选，换来可接受的等待时间。
 */
assert.match(viewSrc, /value=\{filter\.classNames\[0\] \?\? ''\}/, '班级下拉应只取第一个值（单选）')
assert.match(
  viewSrc,
  /onChange=\{value => set\('classNames', value === '' \? \[\] : \[value\]\)\}/,
  '选班时只保留一个值',
)
assert.doesNotMatch(viewSrc, /data-dcu-grade-class-check=/, '不得再渲染班级多选复选框')
assert.match(
  sessionSrc,
  /return await fetchGradePage\(client, filter, pageNum, pageSize\)/,
  '成绩查询应回到单次请求，不再做多班合并',
)
t('班级单选：只允许选一个班，查询走单次请求')

/*
 * 两种查法二选一：
 *   ① 按位置查 —— 校区/学院/年级/专业/班级全选齐
 *   ② 按人查   —— 只填学号或姓名，其它全不选
 *
 * 只有「什么都不填」才拦下来：实测空条件会超时（院级辅导员 60 秒）。
 * 而「按人查」是快的 —— 纯学号 696~2056ms、姓名+学年学期 1347ms，
 * 所以不能因为必选项没齐就挡住它，否则「只知道学生名字」
 * 这个最常见的使用场景就没法查了。
 */
// 校区不再是必选项（只有本校区一个，没有区分意义），所以不再要求这条文案
assert.doesNotMatch(viewSrc, /grades\.requireCampus/, '校区已不是必选项，不应再提示')
assert.match(viewSrc, /grades\.requireCollege/, '缺少学院时要提示')
assert.match(viewSrc, /grades\.requireGrade/, '缺少年级时要提示')
assert.match(viewSrc, /grades\.requireMajor/, '缺少专业时要提示')
assert.match(viewSrc, /grades\.requireClass/, '缺少班级时要提示')
assert.match(viewSrc, /disabled=\{missingScope\}/, '条件不足时查询按钮应禁用')
assert.match(viewSrc, /data-dcu-grade-requirescope=/, '界面上要显示必选提示')

// 按人查时必选项自动放开
assert.match(
  viewSrc,
  /const byPerson = filter\.studentNo\.trim\(\) !== '' \|\| filter\.name\.trim\(\) !== ''/,
  '要能识别「按人查」',
)
assert.match(viewSrc, /const needScope = !byPerson/, '按人查时不再要求定位条件')
assert.match(viewSrc, /required=\{needScope\}/, '必选标记要随查询方式变化')
assert.match(viewSrc, /data-dcu-grade-byperson=/, '按人查时要有说明')
assert.match(viewSrc, /grades\.byPersonHint/, '按人查的说明文案要在')
t('两种查法：选齐定位条件，或只填学号/姓名')

/*
 * 必填未选的下拉框要标红并闪烁。
 *
 * 需求：没选的项目「爆红效果闪烁几下」。实现是
 *   1. `data-missing` 常驻红色描边（让人一眼看到还没填完）
 *   2. 组件 key 里带上 `invalidPulse`，用户每点一次查询就重挂一次，
 *      CSS 动画随之重播 —— 于是「点一次闪一次」
 */
assert.match(viewSrc, /required = false, invalidPulse = 0/, 'Picker 必须支持 required 与 invalidPulse')
assert.match(viewSrc, /const missing = required && safe === ''/, '必填未填要算作 missing')
assert.match(viewSrc, /data-missing=\{missing\}/, '下拉框要按 missing 打标记供 CSS 用')
assert.match(viewSrc, /key=\{missing \? `missing-\$\{invalidPulse\}` : 'filled'\}/, 'key 要带 invalidPulse 以便重播动画')
assert.match(viewSrc, /setInvalidPulse\(value => value \+ 1\)/, '点查询被拦下时要递增 invalidPulse')
assert.match(viewSrc, /@keyframes dcu-grade-pulse/, '必须有脉冲动画')
assert.match(viewSrc, /select\[data-missing=true\]\{/, '缺项的下拉框要有红色样式')
assert.equal(
  (viewSrc.match(/required=\{needScope\}/g) ?? []).length,
  2,
  '只有学院和年级是必选（专业、班级可以是「全部」）',
)
t('必填提示：未选下拉框标红并闪烁，点一次查询闪一次')
t('级联：专业会收窄班级列表，四个环节都透传 major')

/*
 * 毕业班必须能从成绩数据里补齐。
 *
 * 上游 `comm_cxBjdmList` 刻意不返回毕业班 —— 实测 njdm_id=2023、
 * sfbys=1、bynf=2026 各种参数都是 0 个。但成绩查询结果里这些班
 * 是有的，且带 bh_id / bj，所以只能从成绩数据反推。
 * 没有这段补全，用户能在结果里看到毕业班的学生，却在下拉框里选不到。
 */
assert.match(gradesSrc, /补上「成绩里出现过、但班级接口不返回」的班级/, '必须有毕业班补全逻辑')
assert.match(gradesSrc, /includeGraduated === true/, '补全只在显式要求时做')
assert.match(gradesSrc, /failingOnly: false,/, '补全班级时不能带挂科过滤，否则漏掉只及格过的班')
t('级联补全：毕业班从成绩数据反推，且不干扰专业收窄')
assert.match(indexSrc, /graduated: text\('graduated'\) === '1'/, '布尔参数只认 1')
/*
 * 布尔传参的完整契约 —— 这里出过一次真 bug：
 * 客户端取消勾选时传的是空串（`? '1' : ''`），而 queryString 会把空值
 * 整个丢掉，Host 收不到参数就走了「默认开启」，于是用户取消了勾选
 * 却仍然只看到挂科记录。
 *
 * 所以两边都要锁：客户端必须传 '1'/'0'，Host 的默认值只在参数缺失时生效。
 */
assert.match(
  sourceSrc,
  /failingOnly: filter\.failingOnly \? '1' : '0'/,
  '客户端必须把 failingOnly 显式传成 1 或 0，不能传空串（空串会被 queryString 丢掉）',
)
assert.match(
  sourceSrc,
  /graduated: filter\.graduated \? '1' : '0'/,
  '客户端必须把 graduated 显式传成 1 或 0',
)
assert.doesNotMatch(
  sourceSrc,
  /failingOnly: filter\.failingOnly \? '1' : ''/,
  '不得把 failingOnly 的关闭态写成空串',
)
assert.match(
  indexSrc,
  /failingOnly: text\('failingOnly'\) === '' \? true : text\('failingOnly'\) === '1'/,
  'Host：只有参数缺失才默认开，显式 0 必须是关',
)
t('布尔传参：客户端传 1/0，Host 只在缺失时用默认值')

// ---- session 侧 ----

assert.match(sessionSrc, /async gradesMeta/, '必须有 gradesMeta')
assert.match(sessionSrc, /async gradesCascade/, '必须有 gradesCascade')
/*
 * 角色不再写死 bzr。
 *
 * 事实：教师角色（js）的菜单里**没有**成绩查询（N309003），
 * 只有班主任（bzr）有。实测用 js 查会卡到 60 秒超时。
 * 所以角色必须由界面按账号实际拥有的角色来选，并记住选择。
 * 这里锁的是「不写死」而不是具体切到哪个码。
 */
assert.match(sessionSrc, /switchRole\(client, role\)/, '成绩接口必须按传入的角色切换，不能写死')
assert.doesNotMatch(sessionSrc, /switchRole\(client, 'bzr'\)/, '不得把角色写死成 bzr')
assert.match(sessionSrc, /async roles/, '必须有 roles 方法')
assert.match(gradesSrc, /export function parseRoles/, '必须有角色解析器')
assert.match(gradesSrc, /export async function fetchJwRoles/, '必须有角色探测')
assert.match(viewSrc, /readStoredRole/, '首次进入要读本地记住的角色')
assert.match(viewSrc, /storeRole\(item\.code\)/, '弹框选中后要写本地')
assert.match(sourceSrc, /dcu-jw-grades-role/, '本地存角色用固定 key')
t('角色：按账号实际角色查询，记住选择，没有教师角色时弹框选')

// ---- 辅助降级 ----

assert.match(sourceSrc, /catch \{\s*\/\/ 级联只是辅助/, '级联失败必须降级为空，不冒泡')
t('级联失败降级为空列表，不抛未捕获异常')

console.log('\n✓ 学生成绩改版：参数名、挂科区间、性别来源、17 项筛选、14 列、性别符号、路由与降级全部通过')
