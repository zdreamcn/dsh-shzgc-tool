/**
 * 学生工作子菜单断言。
 *
 * 需求：侧栏「学生工作」下要有八个入口——学生资料、学生成绩、请假审批、
 * 在校证明、宿舍管理、班级课表、重点学生、实习就业。
 *
 * 本轮只建入口，内容未实现，因此同时锁死两件事：
 *   1. 八个入口齐全、顺序正确、各自有独立图标；
 *   2. 点开后有明确的「功能建设中」提示，不能是空白页。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { zh, en } from '../src/client/locales.ts'

const sidebar = readFileSync(new URL('../src/client/CodexSidebar.tsx', import.meta.url), 'utf8')
const panel = readFileSync(new URL('../src/client/WorkspacePanel.tsx', import.meta.url), 'utf8')

/** 需求里列出的八个入口，顺序即展示顺序。 */
const EXPECTED = [
  { key: 'student-profile', label: 'sidebar.studentProfile', zh: '学生资料' },
  { key: 'student-grade', label: 'sidebar.studentGrade', zh: '学生成绩' },
  { key: 'leave-approval', label: 'sidebar.leaveApproval', zh: '请假审批' },
  { key: 'school-certificate', label: 'sidebar.schoolCertificate', zh: '在校证明' },
  { key: 'dormitory', label: 'sidebar.dormitory', zh: '宿舍管理' },
  { key: 'class-timetable', label: 'sidebar.classTimetable', zh: '班级课表' },
  { key: 'key-student', label: 'sidebar.keyStudent', zh: '重点学生' },
  { key: 'internship', label: 'sidebar.internship', zh: '实习就业' },
] as const

// ---- 分组接线 ----
assert.match(sidebar, /id: 'students', label: 'sidebar\.studentWork', Icon: StudentWorkIcon, items: 'students'/, '学生工作分组必须指向 students 子菜单，不能还是 empty')
assert.match(sidebar, /students: STUDENT_MENU_ENTRIES/, 'GROUP_ENTRIES 必须登记 students')
assert.match(sidebar, /const STUDENT_MENU_ENTRIES: readonly MenuEntry\[\]/, '必须定义 STUDENT_MENU_ENTRIES')

// ---- 八个入口齐全且顺序正确 ----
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

// ---- 点开必须有「建设中」提示，不能空白 ----
assert.match(panel, /const STUDENT_WORK_TAB_IDS: ReadonlySet<string> = new Set\(\[/, '必须在工作台登记学生工作标签页 id')
for (const item of EXPECTED) {
  assert.ok(panel.includes(`'${item.key}'`), `工作台必须认识 ${item.key}，否则点开是空白`)
}
assert.match(panel, /UnderConstructionView/, '必须有「功能建设中」的说明页')
assert.match(panel, /data-dcu-under-construction=/, '说明页必须有可测试的标记')
assert.match(zh['studentWork.building' as keyof typeof zh] ?? '', /建设中/, '必须有「建设中」文案')
assert.ok((en['studentWork.building' as keyof typeof en] ?? '').length > 0, '必须有英文「建设中」文案')

// ---- 侧栏与工作台的 id 必须一致（防「点了打不开」）----
for (const item of EXPECTED) {
  const inSidebar = sidebar.includes(`openStudentTab('${item.key}'`)
  const inPanel = panel.includes(`'${item.key}'`)
  assert.equal(inSidebar, inPanel, `${item.key} 在侧栏与工作台的登记必须一致`)
}

// ---- 不得误加教务登录守卫：这些页面不读教务数据 ----
const studentBlock = sidebar.slice(
  sidebar.indexOf('const STUDENT_MENU_ENTRIES'),
  sidebar.indexOf('const GROUP_ENTRIES'),
)
assert.doesNotMatch(studentBlock, /guardedTeacherRun/, '学生工作入口不得套用教师课表的教务登录守卫')

console.log('✓ 学生工作：八个入口齐全、顺序正确、图标各异、点开有「功能建设中」提示')
