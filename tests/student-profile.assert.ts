/**
 * 学生资料：两个选项卡的实现约定。
 *
 *   「易班采集数据」—— 转发学校易班学工系统的 teacherfindstu 系列接口，
 *                      三级级联后再拉名单；鉴权复用请假的易班会话。
 *   「本地自建数据」—— 完全存在本机，可增删改、批量导入。
 *
 * 这里既查源码里的关键约定，也把本地存储真正跑一遍
 *（文件读写、CSV 导入、增删改），因为那块是纯逻辑，能在 Node 里测。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const t = (message: string): void => { console.log(`✓ ${message}`) }

const yibanSrc = readFileSync(new URL('../src/yiban-student.ts', import.meta.url), 'utf8')
const localSrc = readFileSync(new URL('../src/local-student.ts', import.meta.url), 'utf8')
const viewSrc = readFileSync(new URL('../src/client/StudentProfileView.tsx', import.meta.url), 'utf8')
const sourceSrc = readFileSync(new URL('../src/client/student-source.ts', import.meta.url), 'utf8')
const panelSrc = readFileSync(new URL('../src/client/WorkspacePanel.tsx', import.meta.url), 'utf8')
const apiSrc = readFileSync(new URL('../src/business-api.ts', import.meta.url), 'utf8')
const indexSrc = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8')

// ---- 一、易班采集数据：接口与鉴权 ----

/*
 * 四个列表接口的路径必须与学校前端一致。它们挂在根路径 `/xj/` 下，
 * 不在 `gxqtxiaoyingyong` 里 —— 写错就会 404。
 */
for (const path of [
  'teacherfindstu/listTeacherFindStudentForYX.do',
  'teacherfindstu/listTeacherFindStudentForZY.do',
  'teacherfindstu/listTeacherFindStudentForBJ.do',
  'teacherfindstu/listTeacherFindStudent.do',
]) {
  assert.ok(yibanSrc.includes(path), `缺少列表接口 ${path}`)
}
assert.ok(yibanSrc.includes("const BASE = 'https://yiban.shzvce.cn'"), '学生接口挂在根路径，不能带应用前缀')
/*
 * 详情：主档 + 家庭是两个必需接口；借阅/考试/资助/惩处/消费在实测里
 * 经常是空数组，且每个都要多一次往返，所以**不默认调用**。
 */
assert.ok(yibanSrc.includes('findStudentByIdDetails.do'), '必须取学生主档')
assert.ok(yibanSrc.includes('findStudentFamilyDetails.do'), '必须取家庭情况')
assert.doesNotMatch(
  yibanSrc,
  /Promise\.all\(\[[\s\S]*findStudentBorrowBookList[\s\S]*\]\)/,
  '四个空列表接口不应并进详情主流程',
)
/*
 * 鉴权复用请假的易班会话：直接读 readYibanSession 的 cookie。
 * 不能自己再存一份，否则两处登录状态会打架。
 */
assert.match(yibanSrc, /readYibanSession/, '必须复用现有易班会话')
assert.match(yibanSrc, /YibanFindStudentSessionExpiredError/, '会话过期要有专门的错误类型')
assert.match(yibanSrc, /Cookie: cookie/, '请求要带 Cookie')
// 返回体是 JSONP 包裹，必须剥壳
assert.match(yibanSrc, /function unwrapJsonp/, '必须剥掉 jQuery(...) 外壳')
t('易班采集：四个列表接口 + 主档/家庭详情，复用易班会话，JSONP 剥壳')

// ---- 二、Host 路由与客户端约定 ----

assert.ok(indexSrc.includes('studentYibanEndpoint'), 'Host 必须注册易班学生路由')
assert.ok(indexSrc.includes('studentLocalEndpoint'), 'Host 必须注册本地学生路由')
for (const mode of ['colleges', 'majors', 'classes', 'students', 'detail']) {
  assert.ok(indexSrc.includes(`mode === '${mode}'`), `易班路由缺少 mode=${mode}`)
}
for (const mode of ['add', 'update', 'remove', 'import']) {
  assert.ok(indexSrc.includes(`mode === '${mode}'`), `本地路由缺少写操作 mode=${mode}`)
}
assert.ok(apiSrc.includes('studentYiban'), 'business-api 要有 studentYiban')
assert.ok(apiSrc.includes('studentLocal'), 'business-api 要有 studentLocal')
// 客户端：428 要转成「需要登录易班」，而不是当成普通错误
assert.match(sourceSrc, /status === 428/, '客户端要识别 428 并提示登录易班')
t('路由：易班只读五个 mode，本地可读写四个 mode，428 映射为需要登录')

// ---- 三、两个选项卡都在 ----

assert.match(panelSrc, /tab\.id === 'student-profile'/, '工作台要渲染学生资料')
assert.match(panelSrc, /<StudentProfileView/, '必须用 StudentProfileView')
assert.match(viewSrc, /data-dcu-sp-tab="yiban"/, '必须有「易班采集数据」选项卡')
assert.match(viewSrc, /data-dcu-sp-tab="local"/, '必须有「本地自建数据」选项卡')
/*
 * 两个面板都常驻挂载（只切 hidden）。
 * 这和主工作台的做法一致：切回来不该重新拉数据。
 */
assert.match(viewSrc, /hidden=\{tab !== 'yiban'\}/, '易班面板要常驻，仅切换可见性')
assert.match(viewSrc, /hidden=\{tab !== 'local'\}/, '本地面板要常驻，仅切换可见性')
t('界面：两个选项卡齐全，且都常驻不卸载')

// ---- 四、列表行为（需求：一次拉完一个班，可搜姓名）----

assert.match(viewSrc, /fetchStudentList\(/, '选班级后要拉该班学生')
assert.match(
  viewSrc,
  /if \(className === ''\) \{ setStudents\(\[\]\); setListState\('idle'\); return \}/,
  '没选班级时不发请求',
)
assert.match(viewSrc, /item\.name\.includes\(keyword\)/, '要能按姓名做本页筛选')
assert.match(viewSrc, /data-dcu-sp-search/, '界面上要有本页筛选框')
// 三级级联：没选上一级时下拉禁用
assert.match(viewSrc, /disabled=\{college === ''\}/, '没选学院时专业要禁用')
assert.match(viewSrc, /disabled=\{major === ''\}/, '没选专业时班级要禁用')

/*
 * 名单接口必须把上游前端那**七个参数一次传全**。
 *
 * 实测：只传 xy/zy/bj 三项会返回 200 + 0 字节，看起来像「这个班没人」；
 * 把空的 xnj/xm/xh/sfzh 也带上就正常返回 38 人。
 * 学校前端 yz() 就是这么发的，服务端靠参数存在与否判断请求合法性。
 */
for (const key of ['xnj', 'xm', 'xh', 'sfzh']) {
  assert.ok(
    new RegExp(`(^|\\s)${key}:`).test(yibanSrc),
    `名单接口必须带上 ${key} 参数（哪怕为空），否则上游返回空`,
  )
}
/*
 * 姓名要 encodeURI 两次：学校前端写的是 encodeURI(encodeURI(xm))，
 * 少一层就查不到人。
 */
assert.match(yibanSrc, /encodeURI\(encodeURI\(/, '姓名参数要双重 encodeURI')
t('名单接口：七个参数全传（缺 xnj/xm/xh/sfzh 会被上游当成非法请求返回空）')

/*
 * 三种精确查人：学号 / 姓名 / 身份证。
 * 上游同一个接口接受这三个条件，任填其一即可跨班级命中。
 */
assert.match(yibanSrc, /studentNo\?: string/, '要支持按学号查')
assert.match(yibanSrc, /name\?: string/, '要支持按姓名查')
assert.match(yibanSrc, /idCard\?: string/, '要支持按身份证查')
assert.match(sourceSrc, /studentNo: input\.studentNo/, '客户端要透传学号')
assert.match(sourceSrc, /idCard: input\.idCard/, '客户端要透传身份证')
assert.match(indexSrc, /studentNo: text\('studentNo'\)/, 'Host 路由要解析学号')
assert.match(indexSrc, /idCard: text\('idCard'\)/, 'Host 路由要解析身份证')
assert.match(viewSrc, /data-dcu-sp-studentno=/, '界面上要有学号输入框')
assert.match(viewSrc, /data-dcu-sp-name=/, '界面上要有姓名输入框')
assert.match(viewSrc, /data-dcu-sp-idcard=/, '界面上要有身份证输入框')
t('精确查人：学号/姓名/身份证三个条件都通到上游')

/*
 * 详情字段必须与学校手机端详情页对齐。
 *
 * 之前漏了 6 个老师常用的字段：政治面貌、学院名称、专业名称、籍贯、
 * 邮政编码、宿舍。这些在接口里一直有值，只是没进白名单。
 * 另外「干部姓名 / 干部联系电话」的中文名之前写错了
 *（`shequganbu` 被标成「社区干部」、`ganbuphone` 被标成「干部电话」），
 * 按手机端页面 HTML 里的实际标签改正。
 */
for (const [field, label] of [
  ['dzxj_studentinfo_zzmm', '政治面貌'],
  ['dzxj_studentinfo_xymc', '学院名称'],
  ['dzxj_studentinfo_zymc', '专业名称'],
  ['dzxj_studentinfo_jg', '籍贯'],
  ['dzxj_studentinfo_yzbm', '邮政编码'],
  ['dzxj_studentinfo_shequganbu', '干部姓名'],
  ['dzxj_studentinfo_ganbuphone', '干部联系电话'],
] as const) {
  assert.ok(
    new RegExp(`\\['${field}', '${label}'\\]`).test(yibanSrc),
    `详情要显示「${label}」（${field}）`,
  )
}
// 宿舍：四个子字段拼成一行
assert.match(yibanSrc, /const DORM_FIELDS/, '要有宿舍字段定义')
for (const field of ['xq', 'ssl', 'ssdy', 'ssh']) {
  assert.ok(yibanSrc.includes(`dzxj_studentinfo_${field}`), `宿舍要包含 ${field}`)
}
assert.match(yibanSrc, /label: '宿舍'/, '宿舍要合成一行显示')
t('详情字段：补齐政治面貌/学院/专业/籍贯/邮编/宿舍，干部姓名与电话标签对齐手机端')

/*
 * 人员照片。
 *
 * 上游 `findStudentByIdDetails` 顶层有个 `xjimg`，值是相对路径，
 * 学校页面写的是 `BASE_URL + "/" + data.xjimg`；为空就显示默认头像。
 *
 * 实测当前账号能看到的 2026 级学生这个字段全是空的（学校还没采集），
 * 但其它年级有，所以界面必须按「有就显示、没有就占位」处理，
 * 不能因为空就整个不渲染。
 */
assert.match(yibanSrc, /photoUrl: string/, '详情要带照片地址')
assert.match(yibanSrc, /const photoPath = str\(main\.xjimg\)/, '要从顶层 xjimg 取照片路径')
/*
 * 照片基址是 `/xj`，不是站点根。
 *
 * `config.js` 里写的是 `var BASE_URL = "https://yiban.shzvce.cn/xj"`，
 * 页面用 `BASE_URL + "/" + data.xjimg` 拼地址。之前漏了 `/xj`，
 * 拼成 `https://yiban.shzvce.cn/uploadsrinfodir/...` -> 404，
 * 照片明明存在却显示不出来。
 */
assert.match(
  yibanSrc,
  /`\$\{BASE\}\/xj\/\$\{photoPath/,
  '照片基址必须是 /xj（漏了就是 404）',
)
assert.doesNotMatch(yibanSrc, /`\$\{BASE\}\/\$\{photoPath/, '不能拼到站点根')
assert.match(
  yibanSrc,
  /photoPath === ''\s*\n?\s*\? ''/,
  '没有照片时返回空串，交给界面显示占位',
)
assert.match(viewSrc, /data-dcu-sp-photo=\{photoBroken \? 'failed' : 'none'\}/, '占位要区分「无照片」与「加载失败」')
assert.match(viewSrc, /data-dcu-sp-photo="url"/, '有照片要渲染 img')
/*
 * 实测有些学生的照片文件是**空的（200 但 0 字节）**，浏览器会触发 onError。
 * 那时要切回「暂无照片」占位，而不是留一个空白破图。
 */
assert.match(viewSrc, /photoBroken/, '要记录照片加载失败')
assert.match(viewSrc, /onError=\{\(\) => setPhotoBroken\(true\)\}/, '失败时切到占位')
assert.match(viewSrc, /data-dcu-sp-photo=\{photoBroken \? 'failed' : 'none'\}/, '失败与无照片要有可区分的标记')
t('学生照片：基址 /xj 拼正确，无照片与空文件都回落占位')

/*
 * 「有专业、没班级」时补一个「毕业班」选项。
 *
 * 上游班级接口不返回毕业班，所以有些专业一个班都列不出来。
 * 实测（电子商务专业）：班级接口回 0 个，但只传专业能查到 45 人，
 * 里面是「电商高23班」这种已经毕业的班。
 *
 * 所以班级下拉为空时补一个哨兵选项，选它就把 className 置空再查 ——
 * 否则这些学生在界面上根本看不到。
 */
assert.match(viewSrc, /const GRADUATED_CLASS = '__graduated__'/, '要有「毕业班」哨兵值')
assert.match(
  viewSrc,
  /setClasses\(next\.length > 0 \? next : \[\{ value: GRADUATED_CLASS/,
  '班级为空时才补「毕业班」',
)
assert.match(
  viewSrc,
  /className: nextClass === GRADUATED_CLASS \? '' : nextClass/,
  '选「毕业班」时要把 className 置空再查（上游只认专业）',
)
assert.match(viewSrc, /student\.graduatedClass/, '「毕业班」文案要走 i18n')
t('毕业班：专业无班级时补「毕业班」选项，按专业查全部学生')

t('列表：一次拉完一个班、按姓名本地筛选、三级级联放行')

// ---- 五、本地存储真正跑一遍 ----

{
  const { mkdtempSync, rmSync, readFileSync: read, writeFileSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const {
    addLocalStudent, importLocalStudents, readLocalStudents,
    removeLocalStudent, updateLocalStudent, writeLocalStudents,
  } = await import('../src/local-student.ts')

  const dir = mkdtempSync(join(tmpdir(), 'student-local-'))
  try {
    // 文件名和真实环境一样是点开头的隐藏文件
    const path = join(dir, '.dsh-student-local.json')

    // 1. 空文件读出空数组，不抛错
    assert.deepEqual(await readLocalStudents(path), [], '文件不存在时应返回空数组')

    // 2. 新增
    let list = await addLocalStudent({ 姓名: '张三', 学号: '2026001', 班级: '大数据高26班' }, path)
    assert.equal(list.length, 1, '新增一条')
    assert.equal(list[0]!.name, '张三', '中文表头能映射到 name')
    assert.equal(list[0]!.studentNo, '2026001', '中文表头能映射到 studentNo')
    t('本地存储：中文表头能正确映射到字段')

    // 3. 姓名是必填
    await assert.rejects(() => addLocalStudent({ 学号: '2026002' }, path), /姓名/, '姓名不能为空')

    // 4. 修改
    list = await updateLocalStudent(list[0]!.id, { phone: '13800000000' }, path)
    assert.equal(list[0]!.phone, '13800000000', '修改要生效')
    assert.equal(list[0]!.name, '张三', '修改不应丢掉其它字段')

    // 5. CSV 导入（中文表头 + 一条缺姓名的要被跳过）
    const csv = ['姓名,学号,班级', '李四,2026002,大数据高26班', ',2026003,大数据高26班'].join('\n')
    const imported = await importLocalStudents({ csv }, path)
    assert.equal(imported.added, 1, 'CSV 应导入 1 条')
    assert.equal(imported.skipped, 1, '缺姓名的那条应被跳过')
    assert.equal(imported.students.length, 2, '总计应为 2 条')
    t('本地存储：CSV 导入按中文表头解析，缺姓名的条目跳过')

    // 6. 删除
    list = await removeLocalStudent(imported.students[0]!.id, path)
    assert.equal(list.length, 1, '删除后剩 1 条')

    // 7. 落盘格式：版本号 + students 数组
    const stored = JSON.parse(read(path, 'utf8')) as { version?: number; students?: unknown[] }
    assert.equal(stored.version, 1, '要有版本号，便于以后迁移')
    assert.ok(Array.isArray(stored.students), 'students 必须是数组')

    // 8. 损坏的文件不炸，退化为空
    writeFileSync(path, '{ 这不是 JSON', 'utf8')
    assert.deepEqual(await readLocalStudents(path), [], '文件损坏时应退化为空数组')
    t('本地存储：增删改、CSV 导入、损坏文件降级都正确')

    /*
     * 9. 源码约定：临时文件名不能是 `..` 前缀（Windows rename 会 EPERM）。
     * 只看 persist 的函数体，避免命中注释里对这次教训的说明。
     */
    const bodyStart = localSrc.indexOf('async function persist')
    assert.ok(bodyStart >= 0, '必须有 persist 函数')
    const body = localSrc.slice(bodyStart, localSrc.indexOf('\n}', bodyStart) + 2)
    assert.match(body, /dsh-tmp-/, '临时文件要固定前缀')
    assert.doesNotMatch(body, /basename\(/, '不能用点前缀拼临时文件名')
    // 10. 串行化写入，避免并发覆盖
    assert.match(localSrc, /let writeQueue/, '写入要串行化')
    t('本地存储：临时文件前缀安全，写入串行化')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

console.log('\n✓ 学生资料：易班采集（三级级联+详情）与本地自建（增删改+导入）都就绪')
