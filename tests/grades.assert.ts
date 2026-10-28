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
  ['filterCampus', 'xqh_id'],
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
assert.match(sessionSrc, /switchRole\(client, 'bzr'\)/, '成绩接口必须切到辅导员角色')
t('session：元数据/级联/角色切换都在')

// ---- 辅助降级 ----

assert.match(sourceSrc, /catch \{\s*\/\/ 级联只是辅助/, '级联失败必须降级为空，不冒泡')
t('级联失败降级为空列表，不抛未捕获异常')

console.log('\n✓ 学生成绩改版：参数名、挂科区间、性别来源、17 项筛选、14 列、性别符号、路由与降级全部通过')
