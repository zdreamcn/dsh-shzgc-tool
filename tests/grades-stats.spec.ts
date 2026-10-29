/**
 * 学生成绩：字段映射、参数拼装、统计口径。
 *
 * 重点锁住几个容易错的地方：
 *   - 性别直接用 `xb`，只在缺失时才回落到 `xbm` 编码；都没有就不猜
 *   - 等级制成绩（「优秀」「合格」）不能当 0 分算进不及格
 *   - 及格线是 60，59 分算不及格、60 分算及格
 *   - 及格率的分母是「有数字成绩的条数」，不是全部条数
 *   - 「只看挂科」开启时必须带 0 ≤ 成绩 < 60 的区间参数
 */
import { expect, test } from 'vitest'
import { EMPTY_GRADE_FILTER, gradeQueryParams, toGradeRow, FAILING_RANGE } from '../src/jw-grades.ts'
import {
  collectTerms, collectYears, formatRate, inScope, PASS_SCORE, passed, scoreValue,
  summarizeByClass, summarizeByStudent,
} from '../src/client/grades-stats.ts'
import type { GradeFilter, GradeRow } from '../src/jw-grades.ts'

function row(over: Partial<GradeRow> = {}): GradeRow {
  return {
    studentNo: '2026001', name: '张三', gender: '男', idCard: '650105200308011916',
    className: '电商高23班', major: '电子商务', college: '人工智能学院、经济管理学院',
    grade: '2023', course: '数学', credit: '2', finalScore: '80', gpa: '3',
    makeupScore: '', retakeScore: '', examType: '正常考试', teacher: '李老师', voided: '否',
    year: '2021-2022', term: '2', courseType: '专业选修', degreeCourse: '否',
    ...over,
  }
}

// ---- 字段映射 ----

test('字段映射：按真实响应字段取到每一项', () => {
  const mapped = toGradeRow({
    xh: 'XX20210273', xm: '孙卫泽', xb: '男', zjhm: '652301200207184014',
    bj: '大数据高23-2班', zymc: '大数据技术', jgmc: '人工智能学院、经济管理学院',
    njmc: '2023', kcmc: '大学英语Ⅰ', xf: '1', zgcj: '60', jd: '0',
    bkcj: '60', cjxzm: '正常考试', jsxm: '刘璐璐', zfztmc: '否',
    xnmmc: '2021-2022', xqmmc: '2', kcxzmc: '专业选修', sfxwkc: '否',
  })
  expect(mapped.studentNo).toBe('XX20210273')
  expect(mapped.name).toBe('孙卫泽')
  expect(mapped.gender).toBe('男')
  expect(mapped.idCard).toBe('652301200207184014')
  expect(mapped.className).toBe('大数据高23-2班')
  expect(mapped.major).toBe('大数据技术')
  expect(mapped.college).toBe('人工智能学院、经济管理学院')
  expect(mapped.grade).toBe('2023')
  expect(mapped.course).toBe('大学英语Ⅰ')
  expect(mapped.credit).toBe('1')
  expect(mapped.finalScore).toBe('60')
  expect(mapped.gpa).toBe('0')
  expect(mapped.makeupScore).toBe('60')
  expect(mapped.examType).toBe('正常考试')
  expect(mapped.teacher).toBe('刘璐璐')
  expect(mapped.voided).toBe('否')
})

test('性别：优先 xb，缺失时回落 xbm，都没有就空串', () => {
  expect(toGradeRow({ xb: '女' }).gender).toBe('女')
  // 只有编码时按 1=男 2=女 映射
  expect(toGradeRow({ xbm: '1' }).gender).toBe('男')
  expect(toGradeRow({ xbm: '2' }).gender).toBe('女')
  // 两个都没有：不猜
  expect(toGradeRow({}).gender).toBe('')
  // xb 为空串时也走回落
  expect(toGradeRow({ xb: '', xbm: '2' }).gender).toBe('女')
})

test('最终成绩：优先 zgcj，缺失回落 zgbfzcj，都缺为空串', () => {
  expect(toGradeRow({ zgcj: '60' }).finalScore).toBe('60')
  expect(toGradeRow({ zgbfzcj: 76 }).finalScore).toBe('76')
  expect(toGradeRow({}).finalScore).toBe('')
})

test('补考成绩：没有补考时为空串，不是 0', () => {
  expect(toGradeRow({}).makeupScore).toBe('')
  expect(toGradeRow({ bkcj: '60' }).makeupScore).toBe('60')
})

// ---- 查询参数 ----

test('参数：只看挂科时带 0 ≤ 成绩 < 60 的区间', () => {
  expect(FAILING_RANGE).toEqual({ left: '0', leftOperator: '>=', right: '60', rightOperator: '<' })
  const params = gradeQueryParams({ ...EMPTY_GRADE_FILTER, failingOnly: true }, 1)
  expect(params.tjcjks).toBe('0')
  expect(params.tjcjjs).toBe('60')
  // 01 = >= 、02 = <
  expect(params.lbj).toBe('01')
  expect(params.rbj).toBe('02')
})

test('参数：关掉挂科时区间留空', () => {
  const params = gradeQueryParams({ ...EMPTY_GRADE_FILTER, failingOnly: false }, 1)
  expect(params.tjcjks).toBe('')
  expect(params.tjcjjs).toBe('')
})

test('参数：17 个筛选条件都映射到正确的上游参数名', () => {
  const filter: GradeFilter = {
    ...EMPTY_GRADE_FILTER,
    termFrom: '202112', termTo: '202522',
    campus: '101', college: '2007', grade: '2023', major: 'XXG001', classNames: ['2023510205009'],
    statusKind: '01', atSchool: '1', studentKind: '1',
    studentNo: 'XX20210273', name: '孙卫泽',
    graduated: true, graduationYear: '2026',
    course: '大学英语Ⅰ', teacher: '刘璐璐',
    failingOnly: false,
  }
  const params = gradeQueryParams(filter, 2, 500)
  expect(params.xnxq_s).toBe('202112')
  expect(params.xnxq_e).toBe('202522')
  expect(params.xqh_id).toBe('101')
  expect(params.jg_id).toBe('2007')
  expect(params.njdm_id).toBe('2023')
  expect(params.zyh_id).toBe('XXG001')
  expect(params.bh_id).toBe('2023510205009')
  expect(params.xjztdm).toBe('01')
  expect(params.sfzx).toBe('1')
  expect(params.xslbdm).toBe('1')
  expect(params.xh).toBe('XX20210273')
  expect(params.xm).toBe('孙卫泽')
  expect(params.sfbys).toBe('bys')
  expect(params.bynf).toBe('2026')
  expect(params.kcmc).toBe('大学英语Ⅰ')
  expect(params.jsxm).toBe('刘璐璐')
  // 分页
  expect(params['queryModel.currentPage']).toBe('2')
  expect(params['queryModel.showCount']).toBe('500')
  /*
   * 排序：先按人、再按学年学期。
   * 用 xnmmc（"2021-2022"）而不是 xnm（"2021"）—— 后者实测会乱序。
   */
  expect(params['queryModel.sortName']).toBe('xh,xnmmc,xqmmc')
})

test('参数：没勾毕业时不传 bynf', () => {
  const params = gradeQueryParams({ ...EMPTY_GRADE_FILTER, graduated: false, graduationYear: '2026' }, 1)
  expect(params.sfbys).toBe('')
  expect(params.bynf).toBe('')
})

// ---- 分数解析 ----

test('分数：数字能解析，等级制/空值返回 undefined', () => {
  expect(scoreValue('80')).toBe(80)
  expect(scoreValue(' 59.5 ')).toBe(59.5)
  expect(scoreValue('')).toBeUndefined()
  // 等级制成绩不能当 0 分，否则会被算成不及格
  expect(scoreValue('优秀')).toBeUndefined()
  expect(scoreValue('合格')).toBeUndefined()
})

test('及格判定：60 分及格，59 分不及格，等级制不算', () => {
  expect(PASS_SCORE).toBe(60)
  expect(passed('60')).toBe(true)
  expect(passed('59')).toBe(false)
  expect(passed('100')).toBe(true)
  expect(passed('')).toBeUndefined()
  expect(passed('优秀')).toBeUndefined()
})

// ---- 按学生统计 ----

test('按学生：不及格门数与总分，等级制成绩不计入', () => {
  const stats = summarizeByStudent([
    row({ studentNo: 'a', name: '甲', finalScore: '80' }),
    row({ studentNo: 'a', name: '甲', finalScore: '59' }),
    row({ studentNo: 'a', name: '甲', finalScore: '优秀' }), // 不计入
    row({ studentNo: 'b', name: '乙', finalScore: '90' }),
  ])
  const a = stats.find(stat => stat.studentNo === 'a')!
  expect(a.courseCount).toBe(2)  // 优秀那条不算
  expect(a.failedCount).toBe(1)  // 只有 59
  expect(a.totalScore).toBe(139) // 80 + 59
  const b = stats.find(stat => stat.studentNo === 'b')!
  expect(b.failedCount).toBe(0)
  expect(b.totalScore).toBe(90)
})

test('按学生：排序为「不及格多的在前，其次总分高的在前」', () => {
  const stats = summarizeByStudent([
    row({ studentNo: 'a', name: '甲', finalScore: '90' }),
    row({ studentNo: 'b', name: '乙', finalScore: '50' }),
    row({ studentNo: 'c', name: '丙', finalScore: '40' }),
  ])
  expect(stats.map(s => s.studentNo)).toEqual(['b', 'c', 'a'])
})

// ---- 按班级统计 ----

test('按班级：及格率分母是「有数字成绩的条数」，不是全部', () => {
  const stats = summarizeByClass([
    row({ studentNo: 'a', className: '一班', finalScore: '80' }),
    row({ studentNo: 'b', className: '一班', finalScore: '50' }),
    row({ studentNo: 'c', className: '一班', finalScore: '优秀' }), // 不进分母
  ])
  const one = stats[0]!
  expect(one.recordCount).toBe(2)
  expect(one.passCount).toBe(1)
  expect(one.passRate).toBe(0.5) // 1/2，不是 1/3
})

test('按班级：不及格人数按学号去重（挂多门只算一人）', () => {
  const stats = summarizeByClass([
    row({ studentNo: 'a', className: '一班', finalScore: '50' }),
    row({ studentNo: 'a', className: '一班', finalScore: '55' }),
    row({ studentNo: 'b', className: '一班', finalScore: '90' }),
  ])
  const one = stats[0]!
  expect(one.failCount).toBe(2)
  expect(one.failedStudents).toBe(1)
  expect(one.studentCount).toBe(2)
})

test('按班级：没有可统计成绩时及格率是 undefined，不是 0%', () => {
  const stats = summarizeByClass([row({ className: '一班', finalScore: '优秀' })])
  expect(stats[0]!.passRate).toBeUndefined()
  expect(formatRate(stats[0]!.passRate)).toBe('—')
})

test('按班级：及格率低的排前面', () => {
  const stats = summarizeByClass([
    row({ studentNo: 'a', className: '好班', finalScore: '90' }),
    row({ studentNo: 'b', className: '差班', finalScore: '40' }),
  ])
  expect(stats[0]!.className).toBe('差班')
})

// ---- 范围过滤 ----

test('范围：按学期要学年+学期都匹配，按学年只比学年', () => {
  const r = row({ year: '2021-2022', term: '2' })
  expect(inScope(r, 'all', '', '')).toBe(true)
  expect(inScope(r, 'year', '2021-2022', '')).toBe(true)
  expect(inScope(r, 'year', '2022-2023', '')).toBe(false)
  expect(inScope(r, 'term', '2021-2022', '2')).toBe(true)
  expect(inScope(r, 'term', '2021-2022', '1')).toBe(false)
  // 空条件在 term 范围下视为不匹配
  expect(inScope(r, 'term', '', '')).toBe(false)
})

test('范围：学年学期选项去重并倒序', () => {
  const rows = [
    row({ year: '2021-2022', term: '2' }),
    row({ year: '2021-2022', term: '1' }),
    row({ year: '2022-2023', term: '1' }),
    row({ year: '2021-2022', term: '2' }),
  ]
  const terms = collectTerms(rows)
  expect(terms).toHaveLength(3)
  expect(terms[0]!.label).toBe('2022-2023 第1学期')
  expect(collectYears(rows)).toEqual(['2022-2023', '2021-2022'])
})

test('及格率格式化', () => {
  expect(formatRate(0.889)).toBe('88.9%')
  expect(formatRate(1)).toBe('100.0%')
  expect(formatRate(undefined)).toBe('—')
})
