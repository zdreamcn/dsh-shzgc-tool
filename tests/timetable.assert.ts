import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  COURSE_PALETTE, TIMETABLE_DAYS, TIMETABLE_SLOTS, cellKey, cellMeta, countCourses, courseColorIndex,
  currentTimetable, dayLabel, isMorning,
} from '../src/client/timetable-data.ts'
import { clampPosition, defaultPosition, isDragMove, keyboardStep, parseStoredPosition } from '../src/client/timetable-geometry.ts'
import { displayNameFrom, parseLocalDate, weekOfTerm } from '../src/client/timetable-header.ts'
import { zh, en } from '../src/client/locales.ts'

// ---- 数据结构：周一至周五 × 8 节 ----
assert.deepEqual([...TIMETABLE_DAYS], [1, 2, 3, 4, 5], '只展示周一至周五')
assert.deepEqual([...TIMETABLE_SLOTS], [1, 2, 3, 4, 5, 6, 7, 8], '上午 1-4、下午 5-8 共 8 节')
assert.equal(isMorning(4), true, '第 4 节属于上午')
assert.equal(isMorning(5), false, '第 5 节属于下午')
assert.equal(dayLabel(1), '周一')
assert.equal(dayLabel(5), '周五')

const table = currentTimetable()
// 每格必须同时具备课程名、授课人、地点、班级
for (const day of TIMETABLE_DAYS) {
  for (const slot of TIMETABLE_SLOTS) {
    const cell = table[day][slot]
    if (cell === undefined) continue
    assert.ok(cell.course.length > 0, `${cellKey(day, slot)} 必须有课程名`)
    assert.ok((cell.teacher ?? '').length > 0, `${cellKey(day, slot)} 必须有授课人`)
    assert.ok((cell.room ?? '').length > 0, `${cellKey(day, slot)} 必须有地点`)
    assert.ok((cell.classes ?? []).length > 0, `${cellKey(day, slot)} 必须有班级`)
  }
}
assert.ok(countCourses(table) > 1, '示例课表应包含多门课程')

// ---- 课程配色：同名同色、异名尽量分散 ----
assert.equal(courseColorIndex('高等数学'), courseColorIndex('高等数学'), '同一课程必须得到同一色号')
assert.notEqual(courseColorIndex('高等数学'), courseColorIndex('大学英语'), '不同课程应得到不同色号（示例数据下）')
for (const name of ['高等数学', '大学英语', '体育', '班会']) {
  const index = courseColorIndex(name)
  assert.ok(index >= 0 && index < COURSE_PALETTE.length, `${name} 的色号必须落在调色板范围内`)
  const color = COURSE_PALETTE[index]!
  assert.ok(color.bg.startsWith('#'), '浅色背景必须是具体色值')
  assert.ok(color.bgDark.length > 0, '深色背景必须存在')
  assert.ok(color.bar.length > 0, '左侧色条颜色必须存在')
}
// 元信息拼接顺序：授课人 · 地点 · 班级
assert.equal(
  cellMeta({ course: 'X', teacher: '张老师', room: 'A301', classes: ['1班', '2班'] }),
  '张老师 · A301 · 1班、2班',
  '元信息必须按 授课人·地点·班级 拼接',
)
assert.equal(cellMeta({ course: 'X' }), '', '缺失字段不得产生多余分隔符')

// ---- 表头：用户名与周次 ----
assert.equal(zh['timetable.titleOf'], '{name}的课表', '中文表头必须是「{name}的课表」')
assert.match(en['timetable.titleOf'], /\{name\}/, '英文表头必须保留 name 占位符')
assert.match(zh['timetable.subtitle'], /\{week\}/, '副标题必须包含周次占位符')
assert.equal(displayNameFrom({ status: 'ready', value: { id: 'u1', name: '张梦翔', contact: 'x@y.z' } }), '张梦翔')
assert.equal(displayNameFrom({ status: 'ready', value: { id: 'u1', name: null, contact: 'x@y.z' } }), 'x@y.z', '无昵称时退回联系方式')
assert.equal(displayNameFrom({ status: 'ready', value: { id: 'u1', name: '  ', contact: '  ' } }), undefined, '空白名不得作为标题')
assert.equal(displayNameFrom(null), undefined, '未登录时无名称')
assert.equal(displayNameFrom({ status: 'failed' }), undefined)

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
assert.match(sidebar, /key: 'timetable'/, '必须注册「我的课表」入口')
// 课表已改为进入「教师工作」工作台，不再弹浮动窗口。
assert.match(sidebar, /id: 'timetable'[^}]*kind: 'builtin'/, '点击我的课表必须打开统一工作台的选项卡')
assert.doesNotMatch(sidebar, /<TimetableWindow/, '侧栏不得再直接渲染浮动课表窗口')
assert.doesNotMatch(sidebar, /IconCalendarOutlineMedium/, '不得引用不存在的宿主日历图标')
// 网格样式必须跟着组件走，否则换容器（工作台内嵌）会丢样式退化成纯文本。
const grid = readFileSync(new URL('../src/client/TimetableGrid.tsx', import.meta.url), 'utf8')
assert.match(grid, /const GRID_STYLE/, '课表网格必须自带样式')
assert.match(grid, /<style>\{GRID_STYLE\}<\/style>/, '网格必须把自己的样式渲染进 DOM')
assert.match(grid, /\.dcu-ttw-grid\{display:grid/, '网格必须用 CSS Grid 布局')
assert.match(grid, /\.dcu-ttw-cell\[data-empty=false\]\{background:var\(--kt-bg/, '有课格子必须使用课程底色')
// 浮动窗口组件保留（可复用），但其样式里不应再重复网格规则。
const win = readFileSync(new URL('../src/client/TimetableWindow.tsx', import.meta.url), 'utf8')
assert.match(win, /createPortal/, '浮动窗口必须 portal 到 body，避免被侧栏裁剪')
assert.doesNotMatch(win, /\.dcu-ttw-grid\{display:grid/, '网格样式不得在窗口组件里重复定义')

console.log('✓ 课表：5×8 结构、四项信息、课程配色、表头名称与周次、工作台接入与样式归属全部通过')
