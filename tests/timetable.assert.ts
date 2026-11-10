import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  COURSE_PALETTE, TIMETABLE_DAYS, TIMETABLE_SLOTS, assignCourseColors, buildTimetable, cellKey, cellMeta,
  collectCourseNames, countCourses, courseColorAt, courseColorIndex, dayLabel, emptyTimetable, periodOf,
} from '../src/client/timetable-data.ts'
import { clampPosition, defaultPosition, isDragMove, keyboardStep, parseStoredPosition } from '../src/client/timetable-geometry.ts'
import { displayNameFrom, parseLocalDate, weekOfTerm } from '../src/client/timetable-header.ts'
import { matchClassName } from '../src/client/class-search.ts'
import { outOfRangeCells } from '../src/client/timetable-data.ts'
import { parseWeekQuery } from '../src/client/week-filter.ts'
import { matchTeacher } from '../src/client/teacher-search.ts'

/** 造一个最小课程格，供超范围检测断言用。 */
const mkCell = () => ({ course: 'X', room: 'A', weeks: '1-18周', classes: '1班' })
import { expandCourses, termLabelFromOptions } from '../src/jw-session.ts'
import { zh, en } from '../src/client/locales.ts'

// ---- 数据结构：周一至周日 × 10 节 ----
assert.deepEqual([...TIMETABLE_DAYS], [1, 2, 3, 4, 5, 6, 7], '横轴必须是周一到周日')
assert.deepEqual([...TIMETABLE_SLOTS], [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], '纵轴上午1-4、下午5-8、晚上9-10')
assert.equal(periodOf(4), 'morning', '第 4 节属于上午')
assert.equal(periodOf(5), 'afternoon', '第 5 节进入下午')
assert.equal(periodOf(8), 'afternoon', '第 8 节仍属下午')
assert.equal(periodOf(9), 'evening', '第 9 节进入晚上')
assert.equal(periodOf(10), 'evening', '第 10 节仍属晚上')
assert.equal(dayLabel(1), '周一')
assert.equal(dayLabel(7), '周日')

// ---- 教务数据展开：跨节课程每一节都要出现 ----
const expanded = expandCourses([
  { kcmc: '计算机网络基础', jcs: '3-6', xqj: '1', zcd: '2-18周', cdmc: '教学楼A', jxbzc: '网络1班', xm: '张老师' },
])
assert.equal(expanded.length, 4, '3-6 节必须展开成 4 个格子')
assert.deepEqual(expanded.map(c => c.section), [3, 4, 5, 6], '节次必须连续且顺序正确')
assert.ok(expanded.every(c => c.course === '计算机网络基础' && c.weekday === 1), '每格都带完整课程信息')
assert.ok(expanded.every(c => c.room === '教学楼A' && c.weeks === '2-18周' && c.classes === '网络1班'), '四项信息不得丢失')
assert.ok(expanded.every(c => c.teacher === '张老师'), '任课老师必须带在每一格上')
// 单节（无区间）也要正确
const single = expandCourses([{ kcmc: '班会', jcs: '9', xqj: '7', zcd: '1-18周', cdmc: 'A101', jxbzc: '1班' }])
assert.equal(single.length, 1)
assert.equal(single[0]!.section, 9)
// 脏数据必须被丢弃，不能产生越界格子
assert.deepEqual(expandCourses([{ kcmc: '', jcs: '1-2', xqj: '1' }]), [], '空课程名必须丢弃')
assert.deepEqual(expandCourses([{ kcmc: 'X', jcs: '1-2', xqj: '9' }]), [], '越界星期必须丢弃')

// ---- 扁平格子 → 星期×节次索引 ----
const table = buildTimetable(expanded)
assert.equal(table[1]?.[3]?.course, '计算机网络基础')
assert.equal(countCourses(table), 1, '同一门课只算一门')
assert.equal(countCourses(emptyTimetable()), 0, '空课表课程数为 0')
for (const day of TIMETABLE_DAYS) {
  for (const slot of TIMETABLE_SLOTS) {
    const cell = table[day]?.[slot]
    if (cell === undefined) continue
    assert.ok(cell.course.length > 0, `${cellKey(day, slot)} 必须有课程名`)
  }
}

// ---- 课表内容四项：课程名称、地点、周次、班级 ----
assert.equal(
  cellMeta({ course: 'X', room: 'A301', weeks: '2-18周', classes: '1班' }),
  'A301 · 2-18周 · 1班',
  '元信息必须按 地点·周次·班级 拼接',
)
assert.equal(cellMeta({ course: 'X', room: '', weeks: '', classes: '' }), '', '缺失字段不得产生多余分隔符')

// ---- 当前学年学期：完全由接口决定，不再用本机时钟推算 ----
assert.equal(
  termLabelFromOptions(
    [{ value: '2026', label: '2026-2027', selected: true }, { value: '2025', label: '2025-2026', selected: false }],
    [{ value: '3', label: '1', selected: true }, { value: '12', label: '2', selected: false }],
    '2026', '3',
  ),
  '2026-2027 第1学期',
  '学期名必须由服务端 label 拼出',
)
assert.equal(
  termLabelFromOptions([{ value: '2025', label: '2025-2026', selected: true }], [{ value: '12', label: '2', selected: false }], '2025', '12'),
  '2025-2026 第2学期',
)
// 服务端学年文字优先于本地推算：即使标签不是「年-年+1」也照用
assert.equal(
  termLabelFromOptions([{ value: '2026', label: '自定义学年', selected: true }], [{ value: '3', label: '1', selected: false }], '2026', '3'),
  '自定义学年 第1学期',
  '不得自己拼「2026-2027」，必须用服务端文字',
)

// ---- 课程配色：同表内不同课程名必须不同色 ----
assert.equal(courseColorIndex('Linux操作系统'), courseColorIndex('Linux操作系统'), '同一课程必须得到同一色号')
for (const name of ['Linux操作系统', '计算机网络基础', '劳动教育（班会）Ⅰ']) {
  const index = courseColorIndex(name)
  assert.ok(index >= 0 && index < COURSE_PALETTE.length, `${name} 的色号必须落在调色板范围内`)
  const color = courseColorAt(index)
  assert.ok(color.bg.startsWith('#'), '浅色背景必须是具体色值')
  assert.ok(color.bgDark.length > 0, '深色背景必须存在')
  assert.ok(color.bar.length > 0, '左侧色条颜色必须存在')
}

/*
 * 核心回归：老师/班级/场地课表里「课程名不同、底色却相同」。
 * 根因是逐格用散列对 8 档调色板取模 —— 一门课有超过 8 门课时必然撞色（鸽笼原理）。
 * 下面用真实的课程规模锁死：同表内所有课程必须拿到互不相同的底色。
 */
const REAL_COURSES = [
  'Linux操作系统', '计算机网络基础', '劳动教育（班会）Ⅰ', '高等数学', '大学英语', '体育',
  '思想道德与法治', '职业生涯规划', '信息技术基础', '程序设计基础', '数据库原理', 'Web前端开发',
  'Python程序设计', '心理健康教育', '军事理论', '安全教育', '形势与政策', '就业指导',
  '创新创业教育', '专业导论',
]
const assigned = assignCourseColors(REAL_COURSES)
assert.equal(assigned.size, REAL_COURSES.length, '每门课都必须被分配颜色')
const bgOf = (name: string): string => assigned.get(name)!.bg
const distinctBg = new Set([...assigned.values()].map(color => color.bg))
assert.equal(distinctBg.size, REAL_COURSES.length, `20 门课必须得到 20 种不同底色，实际只有 ${distinctBg.size} 种`)
for (let i = 0; i < REAL_COURSES.length; i += 1) {
  for (let j = i + 1; j < REAL_COURSES.length; j += 1) {
    const a = REAL_COURSES[i]!
    const b = REAL_COURSES[j]!
    assert.notEqual(bgOf(a), bgOf(b), `「${a}」与「${b}」不得同色`)
    assert.notEqual(assigned.get(a)!.bar, assigned.get(b)!.bar, `「${a}」与「${b}」的色条也不得同色`)
  }
}

// 超过调色板档数（8）时也要保证唯一：这是原实现必然出错的地方
for (const total of [9, 12, 20, 40, 60]) {
  const many = Array.from({ length: total }, (_, index) => `课程${index}`)
  const map = assignCourseColors(many)
  const unique = new Set([...map.values()].map(color => color.bg))
  assert.equal(unique.size, total, `${total} 门课必须得到 ${total} 种不同底色，实际 ${unique.size} 种`)
}

// 分配必须稳定：同样一组课程，无论传入顺序如何，结果一致
const shuffled = [...REAL_COURSES].reverse()
assert.deepEqual([...assignCourseColors(shuffled).entries()].sort(), [...assigned.entries()].sort(), '同一组课程必须得到同一套颜色，不受传入顺序影响')

// 首选色号没被占用时保持不变：单独一门课的颜色与它在整表中的颜色一致，避免颜色无谓漂移
for (const course of REAL_COURSES) {
  const solo = assignCourseColors([course])
  if (solo.get(course)!.bg === courseColorAt(courseColorIndex(course)).bg) continue
  assert.fail(`单独出现时「${course}」必须使用其首选色号`)
}

// 单张课表里收集课程名，用于整表分配
const sampleTable = buildTimetable([
  { weekday: 1, section: 1, course: 'A课', room: 'R1', weeks: '1-8周', classes: 'C1' },
  { weekday: 2, section: 3, course: 'B课', room: 'R2', weeks: '1-8周', classes: 'C2' },
  { weekday: 2, section: 4, course: 'A课', room: 'R1', weeks: '1-8周', classes: 'C1' },
])
assert.deepEqual([...new Set(collectCourseNames(sampleTable))].sort(), ['A课', 'B课'], '必须收集到表内全部课程名，重复格也算在内（去重由 assignCourseColors 负责）')
assert.equal(new Set([...assignCourseColors(collectCourseNames(sampleTable)).values()].map(c => c.bg)).size, 2, '两门课必须两色')

// 生成的扩展色必须与基础色同样可读（浅底 + 深色文字，对比度充足）
for (let index = 0; index < 40; index += 1) {
  const color = courseColorAt(index)
  assert.match(color.bg, /^#[0-9a-f]{6}$/, `第 ${index} 号底色必须是合法十六进制`)
  assert.match(color.bar, /^#[0-9a-f]{6}$/, `第 ${index} 号色条必须是合法十六进制`)
  assert.match(color.bgDark, /^rgba?\(|^hsla?\(/, `第 ${index} 号深色态必须是合法颜色`)
  const value = Number.parseInt(color.bg.slice(1), 16)
  const channel = (shift: number): number => (value >> shift) & 0xff
  // 浅色底：三通道都要足够亮，否则深色文字会读不清
  for (const shift of [16, 8, 0]) {
    assert.ok(channel(shift) >= 200, `第 ${index} 号底色 ${color.bg} 过暗，深色文字将不可读`)
  }
}

// ---- 表头 ----
// 侧栏与页头统一叫「学校课表」
assert.equal(zh['sidebar.timetable'], '学校课表', '侧栏入口必须叫「学校课表」')
assert.equal(zh['timetable.windowTitle'], '学校课表', '页头标题必须叫「学校课表」')
assert.doesNotMatch(zh['sidebar.timetable'], /我的/, '侧栏入口不得再叫「我的课表」')
assert.equal(zh['timetable.titleOf'], '{name}的课表', '中文表头必须是「{name}的课表」')
assert.match(en['timetable.titleOf'], /\{name\}/, '英文表头必须保留 name 占位符')
assert.match(zh['timetable.subtitle'], /\{term\}/, '副标题必须包含学期占位符')
assert.match(zh['timetable.subtitle'], /\{count\}/, '副标题必须包含课程数占位符')
assert.match(zh['timetable.emptyHint'], /\{term\}/, '空课表提示必须说明是哪个学期')
assert.equal(displayNameFrom({ status: 'ready', value: { id: 'u1', name: '张梦翔', contact: 'x@y.z' } }), '张梦翔')
assert.equal(displayNameFrom({ status: 'ready', value: { id: 'u1', name: null, contact: 'x@y.z' } }), 'x@y.z', '无昵称时退回联系方式')
assert.equal(displayNameFrom(null), undefined, '未登录时无名称')

// 周次计算：开学当周为第 1 周，跨周递增，且钳制在 1..20
const start = new Date(2026, 8, 1)
assert.equal(weekOfTerm(start, '2026-09-01'), 1, '开学当天是第 1 周')
assert.equal(weekOfTerm(new Date(2026, 8, 7), '2026-09-01'), 1, '第 6 天仍属第 1 周')
assert.equal(weekOfTerm(new Date(2026, 8, 8), '2026-09-01'), 2, '第 8 天进入第 2 周')
assert.equal(weekOfTerm(new Date(2026, 7, 1), '2026-09-01'), 1, '开学前钳制为第 1 周')
assert.equal(weekOfTerm(new Date(2028, 0, 1), '2026-09-01'), 20, '超出学期钳制为最后一周')
assert.equal(parseLocalDate('2026-13-01'), undefined, '非法日期不得解析')
assert.equal(parseLocalDate(''), undefined)

// ---- 几何：边界钳制与持久化 ----
const viewport = { width: 1440, height: 900 }
const size = { width: 760, height: 520 }
assert.deepEqual(clampPosition({ x: -100, y: -100 }, size, viewport), { x: 8, y: 8 }, '左上不得越界')
assert.deepEqual(clampPosition({ x: 99999, y: 99999 }, size, viewport), { x: 1440 - 760 - 8, y: 900 - 520 - 8 }, '右下不得越界')
assert.deepEqual(clampPosition({ x: 300, y: 200 }, size, viewport), { x: 300, y: 200 }, '界内坐标不得被改动')
const small = { width: 500, height: 400 }
const fallback = clampPosition({ x: 900, y: 700 }, size, small)
assert.ok(fallback.x >= 8 && fallback.y >= 8, '窗口大于视口时也要保持在左上方可见')
const centered = defaultPosition(size, viewport)
assert.ok(centered.x > 0 && centered.y > 0, '默认位置必须在视口内')
assert.equal(isDragMove({ x: 0, y: 0 }, { x: 2, y: 2 }), false, '2px 位移不算拖动')
assert.equal(isDragMove({ x: 0, y: 0 }, { x: 10, y: 0 }), true, '超过阈值才算拖动')
assert.equal(keyboardStep(false), 10)
assert.equal(keyboardStep(true), 1, 'Shift 精调 1px')
assert.deepEqual(parseStoredPosition('{"x":10,"y":20}'), { x: 10, y: 20 })
assert.equal(parseStoredPosition(null), undefined)
assert.equal(parseStoredPosition('not json'), undefined, '损坏数据必须被忽略')
assert.equal(parseStoredPosition('{"x":"10","y":20}'), undefined, '类型错误必须被忽略')

// ---- 结构契约 ----
const sidebar = readFileSync(new URL('../src/client/CodexSidebar.tsx', import.meta.url), 'utf8')
assert.match(sidebar, /items: 'teacher'/, '教师工作分组必须指向 teacher 子菜单')
assert.match(sidebar, /key: 'timetable'/, '必须注册「学校课表」入口')
// 课表已改为进入「教师工作」工作台，不再弹浮动窗口。
assert.match(sidebar, /id: 'timetable'[^}]*kind: 'builtin'/, '点击学校课表必须打开统一工作台的选项卡')
assert.doesNotMatch(sidebar, /<TimetableWindow/, '侧栏不得再直接渲染浮动课表窗口')
assert.doesNotMatch(sidebar, /IconCalendarOutlineMedium/, '不得引用不存在的宿主日历图标')
// 网格样式必须跟着组件走，否则换容器（工作台内嵌）会丢样式退化成纯文本。
const grid = readFileSync(new URL('../src/client/TimetableGrid.tsx', import.meta.url), 'utf8')
assert.match(grid, /const GRID_STYLE/, '课表网格必须自带样式')
assert.match(grid, /<style>\{GRID_STYLE\}<\/style>/, '网格必须把自己的样式渲染进 DOM')
assert.match(grid, /\.dcu-ttw-grid\{[^}]*display:grid/, '网格必须用 CSS Grid 布局')
assert.match(grid, /\.dcu-ttw-cell\[data-empty=false\]\{background:var\(--kt-bg/, '有课格子必须使用课程底色')
assert.match(grid, /grid-template-columns:64px repeat\(7,/, '横轴必须是 7 天')
// 节次列只显示「第N节」，不显示具体时间（时间只留在 title 提示里）
assert.doesNotMatch(grid, /<span>\{SLOT_TIMES\[slot\]/, '节次列不得渲染时间文本')
assert.doesNotMatch(grid, /\.dcu-ttw-slot span\{/, '不得保留节次时间的小字样式')
assert.match(grid, /title=\{SLOT_TIMES\[slot\]\}/, '时间应保留在 title 提示里，便于悬停查看')
// 视图必须提供学年学期切换与三种状态区分
const view = readFileSync(new URL('../src/client/TimetableView.tsx', import.meta.url), 'utf8')
assert.match(view, /data-dcu-timetable-year/, '必须提供学年切换')
assert.match(view, /data-dcu-timetable-term/, '必须提供学期切换')
assert.match(view, /data-dcu-timetable-error/, '教务失败必须有独立提示，不能显示成没课')
assert.match(view, /data-dcu-timetable-empty/, '空课表必须有独立提示')
// 「学校课表」左侧垂直菜单：教师课表 / 班级课表 / 场地课表
assert.match(view, /data-dcu-timetable-nav/, '必须有左侧课表分类菜单')
assert.match(view, /data-dcu-timetable-tab=/, '菜单项必须可点击切换')
assert.match(view, /aria-orientation="vertical"/, '菜单必须是垂直方向')
for (const key of ['teacher', 'class', 'room'] as const) {
  assert.match(view, new RegExp(`id: '${key}' as const`), `必须包含 ${key} 分类`)
}
// 原来的课表内容封装进「教师课表」
assert.match(view, /TeacherTimetableView/, '教师课表必须是独立组件')
assert.match(view, /tab === 'teacher' && <TeacherTimetableView/, '默认渲染教师课表')
// 三个子视图现在都已接入真实接口，不再有占位页
assert.match(view, /tab === 'class' && <ClassTimetableView/, '班级课表已接入')
assert.match(view, /tab === 'room' && <RoomTimetableView/, '场地课表已接入')
assert.doesNotMatch(view, /data-dcu-timetable-placeholder/, '三个视图都已接入，不应再有占位页')
for (const name of ['school.timetable.teacher', 'school.timetable.class', 'school.timetable.room'] as const) {
  assert.ok((zh[name] as string).length > 0, `${name} 必须有中文文案`)
}
assert.equal(zh['school.timetable.teacher'], '教师课表')
assert.equal(zh['school.timetable.class'], '班级课表')
assert.equal(zh['school.timetable.room'], '场地课表')

// ---- 导出 PDF：三个视图都要有「导出」与「批量」两个入口 ----
// 注意：classView / roomView 在本文件后段已有声明，这里复用，避免重复声明。
const classViewSrc = readFileSync(new URL('../src/client/ClassTimetableView.tsx', import.meta.url), 'utf8')
const roomViewSrcExport = readFileSync(new URL('../src/client/RoomTimetableView.tsx', import.meta.url), 'utf8')
for (const [name, source] of [['教师课表', view], ['班级课表', classViewSrc], ['场地课表', roomViewSrcExport]] as const) {
  assert.match(source, /data-dcu-export-one=/, `${name}必须有「导出 PDF」按钮`)
  assert.match(source, /data-dcu-export-batch=/, `${name}必须有「批量 PDF」按钮`)
  assert.match(source, /BatchExportDialog/, `${name}必须接入批量导出弹窗`)
  assert.match(source, /EXPORT_STYLE/, `${name}必须带上导出按钮样式`)
  assert.match(source, /pickDirectory/, `${name}必须支持选择导出目录`)
}
// 教师课表的学院筛选来自名册的 college 字段，不额外请求接口
assert.match(view, /group: teacher\.college/, '教师批量导出必须按学院分组')
// 班级按学院分组
assert.match(classViewSrc, /group: row\.college/, '班级批量导出必须按学院分组')
// 场地按校区分组、楼宇作二级筛选（需求明确场地不分学院）
assert.match(roomViewSrcExport, /group: row\.campus/, '场地批量导出必须按校区分组')
assert.match(roomViewSrcExport, /subgroup: row\.building/, '场地批量导出必须以楼宇作二级筛选')
// 批量导出必须逐个取数，不能复用页面当前那一份
assert.match(view, /fetchTeacherSheet/, '教师批量导出必须逐人取课表')
assert.match(classViewSrc, /fetchClassSheet/, '班级批量导出必须逐班取课表')
assert.match(roomViewSrcExport, /fetchRoomSheet/, '场地批量导出必须逐场地取课表')
// 班级课表：必须走真实接口，且不能把班级行字段写死
const classApi = readFileSync(new URL('../src/jw-class-timetable.ts', import.meta.url), 'utf8')
assert.match(classApi, /bjkbdy_cxBjkbdyTjkbList/, '班级列表必须走 N214505 列表接口')
assert.match(classApi, /bjkbdy_cxBjKb/, '班级课表必须走 bjkbdy_cxBjKb 接口')
assert.match(classApi, /row\.njdm/, '课表查询必须透传年级码（错配会静默返回 0 条）')
assert.match(classApi, /row\.zyh_id/, '课表查询必须透传专业 id')
assert.match(classApi, /row\.bh/, '课表查询必须透传班级号')
const classView = readFileSync(new URL('../src/client/ClassTimetableView.tsx', import.meta.url), 'utf8')
assert.match(classView, /data-dcu-class-list/, '必须有班级列表')
assert.match(classView, /data-dcu-class-filter=/, '必须有筛选下拉')
assert.match(classView, /data-dcu-class-back/, '必须能从课表返回列表')
assert.match(view, /tab === 'class' && <ClassTimetableView/, '班级课表页签必须渲染真实视图')
// 筛选项顺序：校区 → 学院 → 专业 → 年级 → 学年 → 学期
const orderIdx = ['campuses', 'colleges', 'majors', 'grades', 'xnm', 'xqm']
  .map(key => classView.indexOf(`key: '${key}'`))
assert.ok(orderIdx.every(i => i >= 0), '六个筛选必须都在')
assert.deepEqual([...orderIdx].sort((a, b) => a - b), orderIdx, '筛选顺序必须是 校区→学院→专业→年级→学年→学期')
/*
 * 学年/学期**不能有「全部」选项**。
 *
 * 这两个字段是必需的：传空串教务直接返回 0 条，用户会以为「这个班没课」。
 * 校区/学院/专业/年级是可选过滤，留空才是有意义的「不限」。
 */
assert.match(classView, /allowAll: false/, '学年/学期必须标记为不给「全部」选项')
assert.match(classView, /pick\.allowAll \?.*<option value="">/, '「全部」选项必须按 allowAll 条件渲染')
assert.doesNotMatch(classView, /^\s*<option value="">\{t\('school\.timetable\.all'\)\}<\/option>$/m, '不得无条件渲染「全部」选项')
assert.match(classView, /const fallback = pick\.allowAll \? '' : \(pick\.options\[0\]\?\.value \?\? ''\)/, '无「全部」时回落到第一个真实选项，避免空串查出 0 条')
// 级联必须走接口，不能拿旧列表在前端过滤
assert.match(classApi, /comm_cxZydmList/, '专业必须走 comm_cxZydmList 按学院过滤')
assert.match(classApi, /comm_cxBjdmList/, '年级必须从班级接口反推')
assert.match(classApi, /fetchMajors/, '必须有专业级联函数')
assert.match(classApi, /fetchGrades/, '必须有年级级联函数')
// 分页：绝不能设超大 showCount（实测 showCount=500 会让教务卡 60 秒）
assert.match(classApi, /CLASS_PAGE_SIZE/, '班级分页必须有固定页大小常量')
assert.doesNotMatch(classApi, /showCount':\s*'500'/, '不得再使用 showCount=500')
assert.match(classApi, /page <= pages/, '超过一页时必须按页补齐')
// 分页不得有「最多几页」的静默截断：班级涨到几千个也不能漏
assert.doesNotMatch(classApi, /Math\.min\(Math\.ceil/, '不得用 Math.min 截断页数')
assert.match(classApi, /班级数量异常/, '页数超限必须报错而不是静默少返回')
// 超出网格范围的数据必须被识别并提示，不能静默丢弃
assert.equal(outOfRangeCells({ 1: { 1: mkCell() } } as never).slots.length, 0, '正常数据不应误报')
assert.deepEqual(outOfRangeCells({ 1: { 11: mkCell() } } as never).slots, [11], '第 11 节必须被识别')
assert.deepEqual(outOfRangeCells({ 8: { 1: mkCell() } } as never).days, [8], '星期 8 必须被识别')
assert.match(view, /data-dcu-timetable-overflow/, '超出范围的课必须有提示')
assert.match(classView, /data-dcu-timetable-overflow/, '班级课表也要有同样提示')
/*
 * 课程格内容必须完整可见：
 * 列宽不能被压到 0，四行文字不能强制单行省略，否则课程名会变成「数控车削编程与…」。
 */
const gridSrc = readFileSync(new URL('../src/client/TimetableGrid.tsx', import.meta.url), 'utf8')
assert.doesNotMatch(gridSrc, /repeat\(7,minmax\(0,/, '天列不能允许压到 0 宽')
assert.match(gridSrc, /repeat\(7,minmax\(104px,/, '天列必须有最小宽度')
assert.match(gridSrc, /dcu-ttw-scroll/, '窄容器必须能横向滚动')
assert.doesNotMatch(gridSrc, /\.dcu-ttw-course\{[^}]*white-space:nowrap/, '课程名不能强制单行')
assert.doesNotMatch(gridSrc, /\.dcu-ttw-course\{[^}]*text-overflow:ellipsis/, '课程名不能用省略号截断')
assert.doesNotMatch(gridSrc, /\.dcu-ttw-meta\{[^}]*white-space:nowrap/, '元信息不能强制单行')
assert.doesNotMatch(gridSrc, /\.dcu-ttw-cell\{[^}]*overflow:hidden/, '格子不能裁切超出内容')
// 任课老师必须直接显示在格子里，不能只藏在 title 提示里
assert.match(gridSrc, /dcu-ttw-teacher/, '课程格必须渲染老师这一行')
assert.match(gridSrc, /cell\.teacher/, '老师必须来自 cell.teacher')
assert.match(gridSrc, /\(cell\.teacher \?\? ''\) !== ''/, '没有老师时不能渲染空行')
// ---- 教师课表（按老师查，默认本人）----
const teacherApi = readFileSync(new URL('../src/jw-teacher-timetable.ts', import.meta.url), 'utf8')
assert.match(teacherApi, /jskbdy_cxJskbdyList/, '教师名册必须走 N214510 名册接口')
assert.match(teacherApi, /jskbdy_cxJsKb/, '教师课表必须走 jskbdy_cxJsKb 接口')
assert.match(teacherApi, /N214510/, '必须带 gnmkdm=N214510')
// jgh_id 是哈希，jgh 是工号，两者必须分开传
assert.match(teacherApi, /jgh_id: teacher\.jghId/, '课表必须传名册里的 jgh_id')
assert.match(teacherApi, /jgh: teacher\.jgh\b/, '课表必须同时传工号 jgh')
// 名册必须翻页拉全，不能静默少返回
assert.match(teacherApi, /totalResult/, '名册必须按 totalResult 翻页')
assert.match(teacherApi, /MAX_TEACHER_PAGES/, '翻页必须有上限保护')
assert.match(teacherApi, /教师人数异常/, '超限必须报错而不是悄悄截断')
const sessionSrc = readFileSync(new URL('../src/jw-session.ts', import.meta.url), 'utf8')
// 默认本人：登录账号就是工号
assert.match(sessionSrc, /roster\.find\(row => row\.jgh === config\.username\)/, '默认必须按登录账号匹配本人')
// 名册跟随所选学期（先选学期 → 列出该学期老师），不能跨学期合并
assert.match(sessionSrc, /fetchTeacherRoster\(client, \{ xnm, xqm \}\)/, '名册必须跟随所选学年学期取')
assert.match(sessionSrc, /labelOf\(termOptions\.years, xnm\)/, 'xnmc 必须跟随所选学期')
assert.match(sessionSrc, /labelOf\(termOptions\.terms, xqm\)/, 'xqmmc 必须跟随所选学期')
// 切学期后原老师不在新名册里，要回退而不是报错
assert.match(sessionSrc, /selfRow \?\? roster\[0\]/, '切学期后老师不在名单里要回退到本人/第一位')
assert.match(sessionSrc, /selectedJgh: target\.jgh/, '回退后必须把实际选中的工号回传给前端')
const teacherSrcForSel = readFileSync(new URL('../src/client/teacher-timetable-source.ts', import.meta.url), 'utf8')
assert.match(teacherSrcForSel, /data\.selectedJgh/, '前端必须用服务端回传的工号同步选择')
const hostSrcForTeacher = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8')
assert.match(hostSrcForTeacher, /teacherTimetableEndpoint/, 'Host 必须注册教师课表接口')
assert.match(hostSrcForTeacher, /jwSession\.teacherTimetable/, '教师课表必须走教务会话')
const teacherView = readFileSync(new URL('../src/client/TimetableView.tsx', import.meta.url), 'utf8')
assert.match(teacherView, /<TeacherPicker/, '教师选择必须用可搜索的选择器')
assert.doesNotMatch(teacherView, /data-dcu-teacher-picker=""/, '277 人不得再退化成原生 select')
assert.match(teacherView, /data-dcu-teacher-apply/, '必须有「查看」按钮')
assert.match(teacherView, /onClick=\{view\}/, '按钮必须触发查看课表')
assert.match(teacherView, /data-dcu-teacher-self/, '查看他人时必须能一键回到本人')
assert.match(teacherView, /school\.timetable\.view/, '教师课表按钮文字必须是「查看」而不是「筛选」')
const teacherPicker = readFileSync(new URL('../src/client/TeacherPicker.tsx', import.meta.url), 'utf8')
assert.match(teacherPicker, /data-dcu-teacher-search/, '必须有教师搜索输入框')
assert.match(teacherPicker, /data-dcu-teacher-list/, '搜索必须弹出结果列表')
assert.match(teacherPicker, /matchTeacher/, '列表必须按模糊匹配过滤')
assert.match(teacherPicker, /teacher => teacher\.jgh === self\.jgh/, '本人必须固定在结果最前')
assert.match(teacherPicker, /data-dcu-teacher-scope/, '名单必须带「只显示某学期有课老师」的范围提示')
assert.match(teacherPicker, /scopeHint/, '范围提示必须由外部传入学期名')
// 学年、学期必须排在教师搜索框之前（先选学期再列名单）
const yearIdx = teacherView.indexOf('data-dcu-timetable-year')
const termIdx = teacherView.indexOf('data-dcu-timetable-term')
const teacherIdx = teacherView.indexOf('<TeacherPicker')
assert.ok(yearIdx < teacherIdx && termIdx < teacherIdx, '学年学期必须排在教师选择器之前')
// 教师模糊搜索：名字 / 工号 / 学院都能搜
assert.equal(matchTeacher({ jgh: '1996003', name: '李翔', college: '人工智能学院' }, '李'), true, '按名字前缀必须命中')
assert.equal(matchTeacher({ jgh: '1996003', name: '李翔', college: '人工智能学院' }, '1996'), true, '按工号前缀必须命中')
assert.equal(matchTeacher({ jgh: '1996003', name: '李翔', college: '人工智能学院' }, '人工智能'), true, '按学院必须命中')
assert.equal(matchTeacher({ jgh: '1996003', name: '李翔', college: '人工智能学院' }, '王'), false, '不相关不能命中')
assert.equal(matchTeacher({ jgh: '1996003', name: '李翔', college: '人工智能学院' }, ' 李翔 1996 '), true, '多关键字必须全部命中')
assert.equal(matchTeacher({ jgh: '1996003', name: '李翔', college: '人工智能学院' }, ''), true, '空搜索等于全量')
const teacherSrc = readFileSync(new URL('../src/client/teacher-timetable-source.ts', import.meta.url), 'utf8')
// 三级联动：学年学期变化自动重拉名册（不点按钮），点「查看」才查课表
assert.match(teacherSrc, /term\.xnm, term\.xqm\]/, '学年学期变化必须自动重拉名册')
assert.match(teacherSrc, /const view = useCallback/, '必须有点「查看」的入口')
assert.match(teacherSrc, /setViewing\(\{ \.\.\.term, jgh \}\)/, '查看必须锁定当前学年学期和老师')
assert.match(teacherSrc, /firstJgh = self\?\.jgh \?\? teachers\[0\]\?\.jgh/, '首屏必须默认选中本人')
// 名册刷新后，选中的老师不在新名单要自动回退
assert.match(teacherSrc, /teachers\.some\(t => t\.jgh === previous\)/, '切学期后选中老师不在新名单要回退')
// 场地课表：必须走真实接口，且不能丢关键参数
const roomApi = readFileSync(new URL('../src/jw-room-timetable.ts', import.meta.url), 'utf8')
assert.match(roomApi, /cdkbdy_cxCdkbdyList/, '场地列表必须走 N214515 列表接口')
assert.match(roomApi, /cdkbdy_cxCdKb/, '场地课表必须走 cdkbdy_cxCdKb 接口')
// xqh_id 留空时教务返回 0 条，必须兜底到第一个校区
assert.match(roomApi, /campus === ''/, '校区为空时必须兜底')
assert.match(roomApi, /options\.campuses\[0\]/, '兜底取第一个可选校区')
// 教学楼必须传楼栋代码（传中文名教务返回 0 条，这是实测踩过的坑）
assert.match(roomApi, /query_cxJxlList/, '楼栋选项必须来自 query_cxJxlList 接口')
assert.match(roomApi, /JXLDM/, '必须使用楼栋代码 JXLDM 作为提交值')
assert.match(roomApi, /fetchBuildingList/, '必须有楼栋列表函数')
// jqGrid 参数不能丢
for (const key of ['_search', 'time', 'sortName', 'sortOrder']) {
  assert.ok(roomApi.includes(key), `场地列表必须带 ${key} 参数`)
}
const roomView = readFileSync(new URL('../src/client/RoomTimetableView.tsx', import.meta.url), 'utf8')
assert.match(roomView, /data-dcu-room-list/, '必须有场地列表')
assert.match(roomView, /data-dcu-room-filter=/, '必须有筛选下拉')
assert.match(roomView, /data-dcu-room-back/, '必须能从课表返回列表')
assert.match(roomView, /data-dcu-room-search/, '必须有场地名搜索框')
// 与班级课表同一条规则：学年/学期不给「全部」（必需字段，空串会查出 0 条）
assert.match(roomView, /allowAll: false/, '场地课表的学年/学期也不得给「全部」选项')
assert.match(roomView, /pick\.allowAll \?.*<option value="">/, '「全部」选项必须按 allowAll 条件渲染')
// 周次：教务只认 "3" / "1-3"，逗号等非法值会让服务端抛异常，必须前端先挡
assert.match(roomApi, /zcd: filter\.zcd/, '场地列表必须把周次传给接口')
assert.match(
  readFileSync(new URL('../src/jw-session.ts', import.meta.url), 'utf8'),
  /fetchRoomTimetableRaw\(client, target, effective\.zcd\)/,
  '课表请求必须带周次',
)
assert.match(roomView, /data-dcu-room-week/, '场地课表必须有周次输入框')
assert.match(roomView, /data-dcu-room-week-error/, '周次非法时必须就地提示')
assert.match(roomView, /weekLabel/, '按周次筛选时标题必须显示第几周')
assert.equal(parseWeekQuery('').ok, true, '空周次表示整学期')
assert.deepEqual(parseWeekQuery('3'), { ok: true, value: '3' }, '单周合法')
assert.deepEqual(parseWeekQuery(' 1 - 3 '), { ok: true, value: '1-3' }, '区间应被规范化')
for (const bad of ['2,4', 'abc', '-1', '3-']) {
  assert.equal(parseWeekQuery(bad).ok, false, `非法周次必须被挡住：${bad}`)
}
assert.equal(parseWeekQuery('0').ok, false, '周次 0 越界')
assert.equal(parseWeekQuery('99').ok, false, '超出最大周次')
assert.equal(parseWeekQuery('3-1').ok, false, '区间颠倒')
assert.match(view, /tab === 'room' && <RoomTimetableView/, '场地课表页签必须渲染真实视图')
assert.equal(zh['school.timetable.room'], '场地课表')
// 超时：默认值要给足，且错误信息要能指导用户
const jwClientSrc = readFileSync(new URL('../src/jw-client.ts', import.meta.url), 'utf8')
assert.match(jwClientSrc, /DEFAULT_TIMEOUT_MS\s*=\s*60_000/, '默认超时必须给足 60 秒')
assert.match(jwClientSrc, /可再选上「学院」或「专业」/, '超时提示必须给出可操作建议')
// 上级变更要清空下级
assert.match(readFileSync(new URL('../src/client/class-timetable-source.ts', import.meta.url), 'utf8'),
  /merged\.grades = ''/, '改上级必须清空下级选择')
// 默认学年学期来自接口而不是本地时钟
assert.match(readFileSync(new URL('../src/jw-session.ts', import.meta.url), 'utf8'),
  /filters\.current\.xnm/, '默认学年必须来自接口')
// 前端必须把接口给的当前学期填进筛选状态（下拉框默认选中）
const classSrc = readFileSync(new URL('../src/client/class-timetable-source.ts', import.meta.url), 'utf8')
// 首屏两阶段：先只取选项拿到当前学期，再按当前学期查一次列表
assert.match(classSrc, /const \[ready, setReady\]/, '必须有初始化完成标记')
assert.match(classSrc, /if \(!ready\) return/, '初始化完成前不得发列表请求')
assert.match(classSrc, /setFilterState\(previous => \(\{ \.\.\.previous, xnm: current\.xnm/, '必须用接口的当前学年初始化筛选')
assert.match(classSrc, /setApplied\(previous => \(\{ \.\.\.previous, xnm: current\.xnm/, '初始化必须同时写入已应用条件')
// 下拉框的值不在选项里时浏览器会回落，必须显式兜底。
// 注意：学年/学期没有「全部」选项，所以兜底值不能一律是空串 ——
// 空串会让查询直接返回 0 条，要回落到第一个真实选项。
assert.match(classView, /const valid = pick\.options\.some/, '必须校验下拉值是否存在于选项')
assert.match(
  classView,
  /const fallback = pick\.allowAll \? '' : \(pick\.options\[0\]\?\.value \?\? ''\)/,
  '无效值要显式回落：有「全部」的回落空串，没有的回落第一个真实选项',
)
// 下拉框切换不立即查询，点「筛选」才查
assert.match(classSrc, /const \[applied, setApplied\]/, '必须有独立的已应用条件')
assert.match(classSrc, /query\(applied, selectedId\)/, '查询必须用已应用条件，不能用表单值')
assert.match(classSrc, /const applyFilter/, '必须有筛选提交函数')
assert.match(classSrc, /const dirty =/, '必须能判断条件是否改动未生效')
assert.doesNotMatch(
  classSrc,
  /\}, \[filter\.xnm/,
  '数据请求不得依赖表单值，否则改下拉框就会自动刷新',
)
assert.match(classView, /data-dcu-class-apply/, '必须有「筛选」按钮')
assert.match(classView, /applyFilter/, '按钮必须调用筛选提交')
assert.equal(zh['school.timetable.apply'], '筛选')
/*
 * 「条件已改，点筛选生效」这类提示必须一眼可见：
 * 按钮自身高亮 + 提示与按钮同行，不能退回灰色小字。
 */
const roomViewSrc = readFileSync(new URL('../src/client/RoomTimetableView.tsx', import.meta.url), 'utf8')
for (const [label, src] of [['班级课表', classView], ['场地课表', roomViewSrc]] as const) {
  assert.match(src, /className="dcu-ttv-apply"/, `${label}「筛选」按钮必须用高亮类`)
  assert.match(src, /data-dirty=\{dirty\}/, `${label}按钮必须有 data-dirty 驱动高亮`)
  assert.match(src, /className="dcu-ttv-dirty"/, `${label}改动提示必须是醒目胶囊`)
  assert.doesNotMatch(
    src,
    /dcu-ttv-foot"[^>]*>\{t\('school\.timetable\.dirty'\)\}/,
    `${label}改动提示不得再用灰色小字`,
  )
  /*
   * 加载提示统一成 <LoadingBar>（进度条 + 阶段文字）。
   * 原来各处各写一套（.dcu-ttv-loading 转圈行内块 / 学生成绩另写一条），
   * 现在共用同一个组件，风格才一致。
   */
  assert.match(src, /<LoadingBar/, `${label}加载提示必须用统一进度条`)
  assert.match(src, /LOADING_STYLE/, `${label}必须引入进度条样式`)
}
// 样式侧：高亮态与胶囊必须真的定义了两套主题
assert.match(view, /\.dcu-ttv-apply\[data-dirty=true\]\{[^}]*background:#15a93c/, '按钮高亮态必须有实心底色')
assert.match(view, /\.dcu-ttv-dirty\{[^}]*border-radius:999px/, '提示必须是胶囊样式')
assert.match(view, /prefers-reduced-motion/, '动画必须尊重减少动效偏好')
// 班级名搜索：本地模糊过滤，边输边变
assert.match(classView, /data-dcu-class-search/, '必须有班级名搜索框')
assert.match(classView, /searchPlaceholder/, '搜索框必须有 placeholder')
assert.equal(zh['school.timetable.searchPlaceholder'], '请输入班级名字')
assert.match(classView, /data-dcu-class-search-empty/, '搜不到时必须有提示，不能只是空白')
// 匹配逻辑单测
assert.equal(matchClassName('光伏高25班', ''), true, '空查询匹配全部')
assert.equal(matchClassName('光伏高25班', '光伏'), true, '包含即匹配')
assert.equal(matchClassName('光伏高25班', '护理'), false, '不包含不匹配')
assert.equal(matchClassName('光伏高25班', '  光伏  '), true, '忽略首尾空白')
assert.equal(matchClassName('大数据高25（黄冈教育）班', '黄冈'), true, '支持括号内文字')
assert.equal(matchClassName('护理高25-1班', '护理 25'), true, '多关键词须全部命中')
assert.equal(matchClassName('护理高25-1班', '护理 26'), false, '任一关键词不命中即排除')
assert.equal(matchClassName('ABC班', 'abc'), true, '忽略大小写')
// 浮动窗口组件保留（可复用），但其样式里不应再重复网格规则。
const win = readFileSync(new URL('../src/client/TimetableWindow.tsx', import.meta.url), 'utf8')
assert.match(win, /createPortal/, '浮动窗口必须 portal 到 body，避免被侧栏裁剪')
assert.doesNotMatch(win, /\.dcu-ttw-grid\{display:grid/, '网格样式不得在窗口组件里重复定义')

// Host 侧接口：必须注册课表路由，且账号密码来自配置而非硬编码在客户端
const host = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8')
assert.match(host, /timetableEndpoint/, 'Host 必须注册课表接口')
assert.match(host, /jwSession\.timetable/, '课表必须走教务会话')
const clientSource = readFileSync(new URL('../src/client/teacher-timetable-source.ts', import.meta.url), 'utf8')
assert.doesNotMatch(clientSource, /Zmx6\.28621/, '客户端代码不得包含教务密码')

// ---- 登录守卫与凭据管理 ----
// 教师工作每个子项必须先过守卫
/*
 * 守卫已从「侧栏自带一个 ensureJwLogin + JwCredentialDialog」迁到**登录中心**：
 * 侧栏只声明依赖（requireLogin('jw')），弹什么由 login-hub 统一决定，
 * 全局只挂一份 LoginHubDialog。这样教务和易班共用同一个弹窗，不会同时冒出两个框。
 */
assert.match(sidebar, /guardedRun/, '教师工作子项必须经过登录守卫')
assert.match(sidebar, /requireLogin\(service\)/, '守卫必须走登录中心判断登录态')
assert.match(sidebar, /<LoginHubDialog/, '侧栏必须挂载统一登录弹窗')
assert.doesNotMatch(sidebar, /<JwCredentialDialog/, '侧栏不再单独挂教务弹窗（已并入统一登录）')
const guard = readFileSync(new URL('../src/client/jw-guard.ts', import.meta.url), 'utf8')
/*
 * jw-guard.ts 现在只剩「把账号密码交给 Host」这一件事，登录态检查整个搬到
 * login-hub.ts 了。所以「需要输入账号密码」的识别放在 login-hub 上断言，
 * 这里只保证提交路径仍然认得出 Host 的失败原因与「后端未加载」。
 */
assert.match(guard, /jwSession/, '凭据提交必须走教务登录态接口')
assert.match(guard, /response\.status === 404/, '后端未加载必须与教务失败区分')
const hub = readFileSync(new URL('../src/client/login-hub.ts', import.meta.url), 'utf8')
assert.match(hub, /needsCredentials/, '登录中心必须能识别「需要输入账号密码」')
assert.match(hub, /jwSession/, '登录中心必须走登录态接口')
assert.match(hub, /status === 404/, '登录中心也要把「后端未加载」和「教务失败」区分开')
const dialog = readFileSync(new URL('../src/client/LoginHubDialog.tsx', import.meta.url), 'utf8')
assert.match(dialog, /data-dcu-lh-jw-username/, '弹窗必须有教务账号输入')
assert.match(dialog, /type="password"/, '弹窗密码必须遮蔽')
const account = readFileSync(new URL('../src/client/JwAccountSection.tsx', import.meta.url), 'utf8')
assert.match(account, /jwCredentials/, '设置页必须走凭据接口')
assert.doesNotMatch(account, /localStorage/, '不得把密码存进浏览器存储')
// 设置分区必须注册
const clientIndex = readFileSync(new URL('../src/client/index.ts', import.meta.url), 'utf8')
assert.match(clientIndex, /id: 'jw-account'/, '必须注册「本校账号」设置分区')
assert.match(clientIndex, /JwAccountSection/, '设置分区必须渲染账号管理组件')
// ---- 重启后保持登录（会话 Cookie 持久化）----
const storeSrc = readFileSync(new URL('../src/jw-session-store.ts', import.meta.url), 'utf8')
assert.match(storeSrc, /JW_SESSION_FILE = '\.dsh-jw-session\.json'/, '会话必须落盘到固定文件')
assert.match(storeSrc, /0o600/, '会话文件权限必须收紧')
assert.doesNotMatch(storeSrc, /password/i, '会话文件不得包含账号密码')
const clientSrc = readFileSync(new URL('../src/jw-client.ts', import.meta.url), 'utf8')
assert.match(clientSrc, /isSessionValid/, '必须能探测已有 Cookie 是否仍有效')
assert.match(clientSrc, /exportCookies/, '必须能导出 Cookie')
assert.match(clientSrc, /restoreCookies/, '必须能恢复 Cookie')
// 复用优先于登录：先试磁盘会话，无效才登录
assert.match(sessionSrc, /const stored = await readJwSession\(\)/, 'ensure 必须先读磁盘会话')
assert.match(sessionSrc, /await reuse\.isSessionValid\(\)/, '必须先验证磁盘会话')
assert.match(sessionSrc, /stored\.username === config\.username/, '账号不匹配时不得复用他人会话')
assert.match(sessionSrc, /await clearJwSession\(\)/, '失效会话必须清掉')
assert.match(sessionSrc, /await this\.persistSession\(config\.username, client\)/, '登录成功后必须落盘会话')
assert.match(sessionSrc, /onCookiesChanged/, 'Cookie 变化必须回写磁盘')

/*
 * 会话过期后必须能自动恢复（2026-10 线上问题）。
 *
 * 症状：用户明明保存了账号密码，点「教师课表」却一直提示
 * 「教务会话已失效，请重新登录」，而且点多少次「刷新」都没用。
 *
 * 根因：ensure() 里 `if (this.client !== undefined) return this.client`
 * 无条件复用内存里的客户端。会话过期后那个客户端已经是死的，
 * 但一直躺在内存里被反复返回 —— 刷新只是再失败一次。
 *
 * 三条断言守住修复：
 *   1. 久未使用的内存会话要先探测，不能无脑复用
 *   2. 取数途中遇到会话过期要能自动重登并重试
 *   3. 只有「会话过期」才重试；密码错/网络故障不重试（否则会锁号）
 */
assert.match(sessionSrc, /PROBE_AFTER_MS/, '内存会话久未使用必须先探测，不能无条件复用')
assert.match(sessionSrc, /lastSuccessAt/, '探测要基于「上次成功时间」判断空闲多久')
assert.match(sessionSrc, /withRelogin/, '必须有「会话过期→自动重登→重试一次」的封装')
assert.match(sessionSrc, /error instanceof JwSessionExpiredError/, '只对会话过期重试，密码错/网络故障不重试')
// 会话过期必须是独立错误类型，否则上层没法区分「该重登」和「重登也没用」
assert.match(clientSrc, /export class JwSessionExpiredError/, '会话过期必须是独立错误类型')
assert.match(clientSrc, /throw new JwSessionExpiredError\(\)/, '被踢回登录页时必须抛会话过期')
// 三个课表入口都要走 withRelogin（漏一个就还会复现）
const reloginUses = (sessionSrc.match(/this\.withRelogin\(/g) ?? []).length
assert.ok(reloginUses >= 6, `至少 6 处取数要走 withRelogin，实际 ${reloginUses} 处`)

console.log('✓ 课表与教务账号：7×10 结构、跨节展开、五项信息（含老师）、同课同色、学期切换、错误与空态区分、登录守卫、凭据管理、重启保持登录全部通过')
