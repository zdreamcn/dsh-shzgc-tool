/**
 * 学生工作子菜单断言。
 *
 * 需求：侧栏「学生工作」下要有六个入口——学生资料、学生成绩、请假审批、
 * 在校证明、宿舍管理、带班课表。
 *
 * （「重点学生」「实习就业」2026-11-13 按用户要求删除 ——
 *   原来只是占位，点开显示「功能建设中」，留着会让人以为坏了。）
 *
 * 本轮只建入口，内容未实现，因此同时锁死两件事：
 *   1. 六个入口齐全、顺序正确、各自有独立图标；
 *   2. 点开后有明确的「功能建设中」提示，不能是空白页。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { zh, en } from '../src/client/locales.ts'

const sidebar = readFileSync(new URL('../src/client/CodexSidebar.tsx', import.meta.url), 'utf8')
const panel = readFileSync(new URL('../src/client/WorkspacePanel.tsx', import.meta.url), 'utf8')

/** 需求里列出的六个入口，顺序即展示顺序。 */
const EXPECTED = [
  { key: 'student-profile', label: 'sidebar.studentProfile', zh: '学生资料' },
  { key: 'student-grade', label: 'sidebar.studentGrade', zh: '学生成绩' },
  { key: 'leave-approval', label: 'sidebar.leaveApproval', zh: '请假审批' },
  { key: 'school-certificate', label: 'sidebar.schoolCertificate', zh: '在校证明' },
  { key: 'dormitory', label: 'sidebar.dormitory', zh: '宿舍管理' },
  { key: 'class-timetable', label: 'sidebar.classTimetable', zh: '带班课表' },
] as const

// ---- 分组接线 ----
assert.match(sidebar, /id: 'students', label: 'sidebar\.studentWork', Icon: StudentWorkIcon, items: 'students'/, '学生工作分组必须指向 students 子菜单，不能还是 empty')
assert.match(sidebar, /students: STUDENT_MENU_ENTRIES/, 'GROUP_ENTRIES 必须登记 students')
assert.match(sidebar, /const STUDENT_MENU_ENTRIES: readonly MenuEntry\[\]/, '必须定义 STUDENT_MENU_ENTRIES')

// ---- 六个入口齐全且顺序正确 ----
const positions = EXPECTED.map(item => {
  const index = sidebar.indexOf(`key: '${item.key}'`)
  assert.ok(index >= 0, `缺少入口：${item.key}`)
  return index
})
for (let i = 1; i < positions.length; i += 1) {
  assert.ok(positions[i]! > positions[i - 1]!, `入口顺序不对：${EXPECTED[i]!.key} 应在 ${EXPECTED[i - 1]!.key} 之后`)
}

// ---- 每个入口都要有文案、图标与打开动作 ----
for (const item of EXPECTED) {
  assert.equal(zh[item.label as keyof typeof zh], item.zh, `${item.key} 的中文文案必须是「${item.zh}」`)
  assert.ok(typeof en[item.label as keyof typeof en] === 'string' && en[item.label as keyof typeof en] !== '', `${item.key} 必须有英文文案`)
  // 该入口的整行定义里必须带 icon 与 run
  const line = sidebar.split('\n').find(text => text.includes(`key: '${item.key}'`)) ?? ''
  assert.match(line, /icon: <\w+Icon size=\{16\} \/>/, `${item.key} 必须有图标`)
  assert.match(line, /run: \(\) =>/, `${item.key} 必须有打开动作`)
  assert.match(line, new RegExp(`openStudentTab\\('${item.key}'`), `${item.key} 必须打开对应标签页`)
}

// ---- 图标必须各不相同 ----
const iconNames = [...sidebar.matchAll(/icon: <(\w+Icon) size=\{16\} \/>/g)].map(match => match[1]!)
const studentIcons = iconNames.filter(name => !['TimetableIcon', 'LessonDesignIcon'].includes(name))
assert.equal(new Set(studentIcons).size, studentIcons.length, `学生工作入口不得复用同一个图标：${studentIcons.join(', ')}`)

/*
 * 学生工作的「带班课表」与教师工作的「班级课表」是两个不同的键。
 * 学生工作那个强调「我带的班」，教师工作那个是全校班级课表，
 * 改名时不能互相影响 —— 这里锁死两者文案各自独立。
 */
assert.equal(zh['sidebar.classTimetable' as keyof typeof zh], '带班课表', '学生工作入口必须叫「带班课表」')
assert.equal(zh['school.timetable.class' as keyof typeof zh], '班级课表', '教师工作的班级课表仍叫「班级课表」，不得被改名波及')
assert.notEqual(
  zh['sidebar.classTimetable' as keyof typeof zh],
  zh['school.timetable.class' as keyof typeof zh],
  '两个入口名称必须不同，避免用户分不清是全校班级还是我带的班',
)

// ---- 点开必须有内容：已实现的接真组件，未实现的显示「建设中」 ----
assert.match(panel, /const STUDENT_WORK_TAB_IDS: ReadonlySet<string> = new Set\(\[/, '必须在工作台登记学生工作标签页 id')
for (const item of EXPECTED) {
  assert.ok(panel.includes(`'${item.key}'`), `工作台必须认识 ${item.key}，否则点开是空白`)
}
assert.match(panel, /UnderConstructionView/, '未实现的入口必须有「功能建设中」的说明页')
assert.match(panel, /data-dcu-under-construction=/, '说明页必须有可测试的标记')
assert.match(zh['studentWork.building' as keyof typeof zh] ?? '', /建设中/, '必须有「建设中」文案')
assert.ok((en['studentWork.building' as keyof typeof en] ?? '').length > 0, '必须有英文「建设中」文案')

/*
 * 「带班课表」已实现：独立视图，按「星期 × 班级」展示自己带的班。
 * 它不能再落到「建设中」的兜底分支上，也不再复用班级课表列表。
 */
assert.match(
  panel,
  /tab\.id === 'class-timetable'[\s\S]{0,200}<MyClassesTimetableView/,
  '学生工作的带班课表必须渲染 MyClassesTimetableView',
)
// 教师工作里的班级课表不受影响：仍是原来的整周单班视图
assert.doesNotMatch(
  panel,
  /tab\.id === 'timetable'[\s\S]{0,160}MyClassesTimetableView/,
  '教师工作下的学校课表不得换成带班课表视图',
)

// ---- 带班课表：按天展示 + 首次勾选 + 可左右切换 ----
const myView = readFileSync(new URL('../src/client/MyClassesTimetableView.tsx', import.meta.url), 'utf8')
assert.match(myView, /todayWeekday/, '默认必须停在今天，不能总是周一')
assert.match(myView, /shiftWeekday/, '必须支持左右切换星期')
assert.match(myView, /data-dcu-my-prev/, '必须有「前一天」按钮')
assert.match(myView, /data-dcu-my-next/, '必须有「后一天」按钮')
assert.match(myView, /data-dcu-my-day=/, '必须显示当前星期')
assert.match(myView, /data-dcu-my-grid/, '必须渲染「节次 × 班级」网格')
assert.match(myView, /data-dcu-my-col=/, '每个勾选的班级必须占一列')
assert.match(myView, /readMyClassIds/, '必须读取已保存的班级清单')
assert.match(myView, /writeMyClassIds/, '勾选后必须保存到本机')
assert.match(myView, /filterMyClasses/, '必须按勾选结果决定展示哪些班')
assert.match(myView, /data-dcu-my-manage/, '页头必须提供「管理我的班级」入口')
assert.match(myView, /data-dcu-my-open/, '首次进入必须能打开勾选弹窗')
assert.match(myView, /required/, '首次进入的勾选必须是必填')
assert.match(myView, /data-dcu-my-empty/, '勾选的班不在本学期时必须有说明')
assert.match(myView, /data-dcu-my-failed/, '部分班级取数失败必须明确列出')

/*
 * 样式一致性：带班课表必须与教师课表用同一套配色与深色态。
 * 早先这里自己写了一版浅色变量（--my-bg 等），没有深色态，
 * 与教师课表观感割裂，用户一眼看出「不是同一套东西」。
 */
assert.match(myView, /--kt-bg/, '必须使用与教师课表相同的 --kt-bg 配色变量')
assert.match(myView, /--kt-bg-dark/, '必须带深色态底色，否则深色主题下不可读')
assert.match(myView, /--kt-bar/, '必须使用与教师课表相同的 --kt-bar 色条变量')
assert.match(myView, /assignCourseColors/, '必须复用教师课表的配色分配，不能另写一套')
assert.doesNotMatch(myView, /--my-bg/, '不得再保留自造的配色变量')
assert.match(myView, /data-period-start/, '必须有与教师课表一致的时段分隔绿条')
/*
 * 滚动容器：带班课表要双向滚动 + 冻结表头/节次列 + 拖拽平移，
 * 因此用自己那套 dcu-my-scroll，而不是教师课表只横向滚的 dcu-ttw-scroll。
 */
assert.match(myView, /dcu-my-scroll/, '必须有自己的双向滚动容器')
assert.doesNotMatch(myView, /className="dcu-ttw-scroll"/, '不得再沿用只横向滚动的教师课表容器')
assert.match(myView, /position:sticky/, '表头与节次列必须冻结')
assert.match(myView, /useDragScroll/, '必须支持拖拽平移')

/*
 * 按钮样式：带班课表用了 dcu-ttv-reload / dcu-ttv-apply / dcu-ttv-notice 等 class，
 * 这些样式原本只定义在 TimetableView 的 VIEW_STYLE 里。
 * 不引入就退化成浏览器默认按钮 —— 又粗又丑（线上反馈）。
 * 现已抽成独立的 TIMETABLE_SHARED_STYLE，谁用谁引入。
 */
assert.match(myView, /TIMETABLE_SHARED_STYLE/, '必须引入共用按钮样式，否则按钮退化成默认样式')
const sharedStyle = readFileSync(new URL('../src/client/timetable-shared-style.ts', import.meta.url), 'utf8')
for (const cls of ['.dcu-ttv-reload', '.dcu-ttv-apply', '.dcu-ttv-notice', '.dcu-ttv-loading', '.dcu-ttv-spacer']) {
  assert.ok(sharedStyle.includes(`${cls}{`), `共用样式必须定义 ${cls}`)
}
// 每个渲染分支都要带上它，不能只在某一个分支引入
const styleTags = (myView.match(/<style>\{[\w{}\s]*\}<\/style>/g) ?? [])
assert.ok(styleTags.length >= 3, `三个渲染分支都要注入样式，实际 ${styleTags.length} 处`)
for (const tag of styleTags) {
  assert.ok(tag.includes('TIMETABLE_SHARED_STYLE'), `每个分支都必须带共用按钮样式：${tag}`)
}
assert.match(sharedStyle, /border-radius:6px/, '按钮必须有圆角')
assert.match(sharedStyle, /:hover/, '按钮必须有悬停反馈')
assert.match(sharedStyle, /body\[data-ds-dark-theme\]/, '按钮必须有深色态')

/*
 * 勾选弹窗依赖 dcu-exp-* 那套模态框样式，定义在 EXPORT_STYLE 里。
 * 不引入就只剩裸文字，看着不像弹窗 —— 这里锁死必须引入。
 */
assert.match(myView, /EXPORT_STYLE/, '必须引入弹窗样式，否则勾选框没有遮罩与面板')
assert.match(myView, /\{EXPORT_STYLE\}/, '必须把弹窗样式渲染进 DOM')

/*
 * 请假审批已实现：必须接真组件，不能再落到「建设中」兜底。
 * 现在是「列表 + 筛选 + 详情 + 单条审核」，断言覆盖这四块，
 * 并反查不能再留「待对接」的占位说明。
 */
assert.match(panel, /tab\.id === 'leave-approval'[\s\S]{0,200}<LeaveApprovalView/, '请假审批必须渲染 LeaveApprovalView')
const leaveView = readFileSync(new URL('../src/client/LeaveApprovalView.tsx', import.meta.url), 'utf8')
/*
 * 页面内的「登录状态卡片」已整块删除（需求）：
 * 登录状态由统一入口负责，页面里不再重复报状态。
 * 现在只保留：
 *   - 未登录时一行空状态 + 「登录易班」（走统一弹窗）
 *   - 筛选栏里的「刷新」——删卡片后这是唯一的手动刷新入口
 *   - 退出登录在统一弹窗里，页面内不再有
 */
assert.match(leaveView, /data-dcu-yiban-open/, '未登录时必须能打开统一登录弹窗')
assert.match(leaveView, /data-dcu-yiban-guest/, '未登录时必须给一行空状态，不能是纯空白页')
assert.doesNotMatch(leaveView, /data-dcu-yiban-card/, '页面内的登录状态卡片必须整块删除')
assert.doesNotMatch(leaveView, /data-dcu-yiban-logout/, '退出登录已并入统一弹窗，页面内不再有')
assert.match(leaveView, /data-dcu-leave-reload/, '删掉卡片后，刷新必须留在筛选栏里')
assert.match(leaveView, /data-dcu-leave-table/, '必须渲染请假列表表格')
assert.match(leaveView, /data-dcu-leave-view/, '必须能打开请假详情')
assert.doesNotMatch(leaveView, /data-dcu-yiban-readonly/, '已有单条审核，不能再标注「只读」')
assert.doesNotMatch(leaveView, /data-dcu-yiban-pending/, '业务已接上，不能再留「待对接」占位说明')

/*
 * 「同意请假」必须是**黄橙色**，不能用绿色。
 *
 * 绿色（#15a93c）在这个页面被大量复用：侧栏主色、表头、状态徽章、
 * 滚动条都是绿的，动作按钮混在里面完全不突出。
 * 黄橙（#e8912d）和「退回」的橙红（#e4572e）同属暖色但色相拉开，
 * 一个是通过、一个是否决，不会看错；深色主题下同步提亮。
 *
 * 列表按钮和审核弹框里的确认按钮要**用同一个颜色**，
 * 否则点完「同意」进到弹框里又变一个色，看着像换了功能。
 */
assert.match(leaveView, /\.dcu-leave-action-pass\{background:#e8912d;border-color:#e8912d\}/, '列表里的通过按钮要黄橙色')
assert.match(leaveView, /\.dcu-leave-review-pass\{background:#e8912d;border-color:#e8912d\}/, '弹框确认按钮要同一颜色')
assert.match(
  leaveView,
  /body\[data-ds-dark-theme\] \.dcu-leave-action-pass\{background:#f0a03e/,
  '深色主题下要同步提亮',
)
assert.match(leaveView, /\.dcu-leave-action-reject\{background:#e4572e/, '否决按钮保持橙红，与通过区分')
/*
 * 「教师撤销」必须保持原来的绿色。
 *
 * 它和「同意请假」都提交 verdict=Y，但语义完全不同：
 * 一个是批准新申请，一个是撤回已批的假。共用一个 class 会被一起改色，
 * 所以单独给 dcu-leave-action-revoke / dcu-leave-review-revoke，
 * 颜色仍是原来的 #15a93c。
 */
assert.match(leaveView, /\.dcu-leave-action-revoke\{background:#15a93c/, '列表里的教师撤销要保持绿色')
assert.match(leaveView, /\.dcu-leave-review-revoke\{background:#15a93c/, '弹框里的撤销确认也要绿色')
assert.match(
  leaveView,
  /className="dcu-leave-action-revoke"/,
  '撤销按钮不能再复用 dcu-leave-action-pass（否则会被染成黄橙）',
)
console.log('✓ 请假审批：通过改黄橙，教师撤销保持绿色，否决橙红')
/*
 * 写操作约束（需求明确：只做**单条**审核，且不做附件上传）。
 *
 * 允许的：`mode=approve` 这一个入口，它最终调用 saveapproveGxqtQingJia.do。
 * 禁止的：批量审核、删除、修改、撤销端点，以及 approveFlag 详情页 ——
 *   审核走「自己的备注模态框」，不需要去拉带 approveFlag 的服务端表单页
 *   （那页面上就有审核按钮，容易变成第二条写路径）。
 *
 * 注意：先剥掉注释再查。源码注释里会解释「为什么不用 approveFlag」，
 * 那是要保留的文档，不能当成违规。
 */
const leaveCode = leaveView
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, '')
/*
 * 仍然禁止的危险操作。
 *
 * 批量审批**已经做了**（用户要求），但走的是 `saveapproveGxqtQingJia.do`
 * 的多 id 形式（`dataids=id1,id2`），不是 `batchApproveGxqtQingJia.do`
 * （那个是打开弹窗页的 GET，不直接改数据）。
 *
 * 所以 `batchApprove` 从黑名单里去掉，其它照旧禁止。
 */
for (const forbidden of [
  'delGxqtQingJia', 'chexiaoGxqtQingJia', 'editGxqtQingJia',
  'approveFlag', '上传文件',
]) {
  assert.doesNotMatch(leaveCode, new RegExp(forbidden), `不得出现 ${forbidden}（删除/修改/撤销/上传都不做）`)
}

/*
 * 批量必须走 saveapprove 多 id，不能去调 batchApprove 那个弹窗页。
 * 这是安全约束：batchApprove.do 是给服务端弹窗用的，直接 POST 语义不明。
 */
assert.doesNotMatch(leaveCode, /batchApproveGxqtQingJia/,
  '批量审批要走 saveapprove 的多 id 形式，不调 batchApprove 弹窗页')
// 单条审核必须真的接上，否则界面上那些按钮就是假的
assert.match(leaveCode, /submitLeaveVerdict/, '单条审核必须走 submitLeaveVerdict')
/*
 * 动作按钮必须**直接摆在操作列**（需求：不要藏进详情弹窗），
 * 点按钮才弹「审核备注」模态框。
 */
assert.match(leaveCode, /data-dcu-leave-action="pass"/, '操作列必须有「同意请假」按钮')
assert.match(leaveCode, /data-dcu-leave-action="reject"/, '操作列必须有「退回」按钮')
assert.match(leaveCode, /data-dcu-leave-action="revoke"/, '操作列必须有「教师撤销」按钮')
assert.match(leaveCode, /data-dcu-leave-review-dialog/, '点动作按钮要弹审核备注模态框')
assert.match(leaveCode, /data-dcu-leave-review-memo/, '审核备注模态框必须有备注输入框')
assert.match(leaveCode, /data-dcu-leave-review-confirm/, '审核备注模态框必须有确认按钮')

/*
 * 易班账号必须挂在「设置 → 本校账号」下，作为独立分区：
 * 请假审批系统的凭据与教务账号是两套，不能混在一起。
 */
const clientIndex = readFileSync(new URL('../src/client/index.ts', import.meta.url), 'utf8')
assert.match(clientIndex, /id: 'yiban-account'/, '设置里必须有「易班账号」分区')
assert.match(clientIndex, /YibanAccountSection/, '该分区必须渲染 YibanAccountSection')
assert.match(clientIndex, /id: 'jw-account'/, '原「本校账号」分区必须保留')
// 分区顺序：易班账号紧跟在本校账号之后
const jwPos = clientIndex.indexOf("id: 'jw-account'")
const yibanPos = clientIndex.indexOf("id: 'yiban-account'")
assert.ok(yibanPos > jwPos, '易班账号分区应排在本校账号之后')

const myClasses = readFileSync(new URL('../src/client/my-classes.ts', import.meta.url), 'utf8')
assert.match(myClasses, /MY_CLASSES_STORAGE_KEY = 'dsh-codex-ui\.my-classes\.v1'/, '存储键必须带版本号')
assert.match(myClasses, /return undefined/, '未设置过必须返回 undefined，与「设置过但为空」区分')
assert.match(myClasses, /wanted\.has\(row\.bhId\)/, '必须按 bhId 匹配，同名班不能混淆')

const dialog = readFileSync(new URL('../src/client/MyClassesDialog.tsx', import.meta.url), 'utf8')
assert.match(dialog, /data-dcu-my-item=/, '勾选弹窗必须逐项可勾')
assert.match(dialog, /data-dcu-my-all/, '勾选弹窗必须有全选')
assert.match(dialog, /data-dcu-my-college/, '勾选弹窗必须能按学院筛')
assert.match(dialog, /data-dcu-my-search/, '勾选弹窗必须能搜索')

// ---- 侧栏与工作台的 id 必须一致（防「点了打不开」）----
for (const item of EXPECTED) {
  const inSidebar = sidebar.includes(`openStudentTab('${item.key}'`)
  const inPanel = panel.includes(`'${item.key}'`)
  assert.equal(inSidebar, inPanel, `${item.key} 在侧栏与工作台的登记必须一致`)
}

// ---- 不得误加登录守卫：六个入口依赖的系统各不相同 ----
// 学生成绩/带班课表要教务，请假审批/学生资料要易班，其余不读上游 ——
// 在菜单层一刀切会挡住本来能用的功能，依赖必须由**页面自己**声明。
const studentBlock = sidebar.slice(
  sidebar.indexOf('const STUDENT_MENU_ENTRIES'),
  sidebar.indexOf('const GROUP_ENTRIES'),
)
assert.doesNotMatch(studentBlock, /guardedRun|requireLogin/, '学生工作入口不得在菜单层统一加登录守卫')

console.log('✓ 学生工作：六个入口齐全、顺序正确、图标各异、点开有「功能建设中」提示')
