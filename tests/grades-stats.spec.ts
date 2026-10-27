/**
 * 学生成绩：性别推断、字段映射、统计口径。
 *
 * 这些是纯函数，重点锁住几个容易错的地方：
 *   - 等级制成绩（「优秀」「合格」）不能当 0 分算进不及格
 *   - 及格线是 60，59 分算不及格、60 分算及格
 *   - 及格率的分母是「有数字成绩的条数」，不是全部条数
 *   - 性别只看 18 位身份证第 17 位，非法输入返回空串而不是猜一个
 */
import { expect, test } from 'vitest'
import { genderFromIdCard, toGradeRow } from '../src/jw-grades.ts'
import {
  collectTerms, collectYears, formatRate, inScope, PASS_SCORE, passed, scoreValue,
  summarizeByClass, summarizeByStudent,
} from '../src/client/grades-stats.ts'
import type { GradeRow } from '../src/jw-grades.ts'

function row(over: Partial<GradeRow> = {}): GradeRow {
  return {
    studentNo: '2026001', name: '张三', gender: '男', className: '电商高23班',
    major: '电子商务', grade: '2023', course: '数学', credit: '2',
    bestScore: '80', gpa: '3', voided: '否', year: '2021-2022', term: '2',
    courseType: '专业选修', examType: '正常考试', degreeCourse: '否',
    ...over,
  }
}

// ---- 性别推断 ----

test('性别：18 位身份证第 17 位奇数=男、偶数=女', () => {
  // 第 17 位是 1（奇）→ 男
  expect(genderFromIdCard('650105200308011916')).toBe('男')
  // 第 17 位是 2（偶）→ 女
  expect(genderFromIdCard('650105200308011926')).toBe('女')
})

test('性别：非法输入返回空串，不猜', () => {
  expect(genderFromIdCard('')).toBe('')
  expect(genderFromIdCard('123')).toBe('')
  // 15 位老身份证不处理（返回空）
  expect(genderFromIdCard('650105200308011')).toBe('')
  // 长度够但第 17 位不是数字
  expect(genderFromIdCard('65010520030801191X')).toBe('男')
  expect(genderFromIdCard('6501052003080119X6')).toBe('')
})

// ---- 字段映射 ----

test('字段映射：11 个展示字段都取到正确来源', () => {
  const mapped = toGradeRow({
    xh: '650105200308011916', xm: '魏皓彤', zjhm: '650105200308011916',
    bj: '电商高23班', zymc: '电子商务', njmc: '2023', kcmc: '毛泽东思想和中国特色社会主义理论体系概论',
    xf: '1', zgcj: '80', jd: '3', zfztmc: '否', xnmmc: '2021-2022', xqmmc: '2',
    kcxzmc: '专业选修', cjxzm: '正常考试', sfxwkc: '否',
  })
  expect(mapped.studentNo).toBe('650105200308011916')
  expect(mapped.name).toBe('魏皓彤')
  expect(mapped.gender).toBe('男')
  expect(mapped.className).toBe('电商高23班')
  expect(mapped.major).toBe('电子商务')
  expect(mapped.grade).toBe('2023')
  expect(mapped.course).toContain('毛泽东')
  expect(mapped.credit).toBe('1')
  expect(mapped.bestScore).toBe('80')
  expect(mapped.gpa).toBe('3')
  expect(mapped.voided).toBe('否')
})

test('字段映射：最高成绩缺失时回落到百分制，都缺则为空串', () => {
  expect(toGradeRow({ zgbfzcj: 76 }).bestScore).toBe('76')
  expect(toGradeRow({}).bestScore).toBe('')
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
    row({ studentNo: 'a', name: '甲', bestScore: '80' }),
    row({ studentNo: 'a', name: '甲', bestScore: '59' }),
    row({ studentNo: 'a', name: '甲', bestScore: '优秀' }), // 不计入
    row({ studentNo: 'b', name: '乙', bestScore: '90' }),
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
    row({ studentNo: 'a', name: '甲', bestScore: '90' }),
    row({ studentNo: 'b', name: '乙', bestScore: '50' }),
    row({ studentNo: 'c', name: '丙', bestScore: '40' }),
  ])
  // b、c 都不及格 1 门，b 总分高 → b 在前；a 无不及格 → 最后
  expect(stats.map(s => s.studentNo)).toEqual(['b', 'c', 'a'])
})

// ---- 按班级统计 ----

test('按班级：及格率分母是「有数字成绩的条数」，不是全部', () => {
  const stats = summarizeByClass([
    row({ studentNo: 'a', className: '一班', bestScore: '80' }),
    row({ studentNo: 'b', className: '一班', bestScore: '50' }),
    row({ studentNo: 'c', className: '一班', bestScore: '优秀' }), // 不进分母
  ])
  const one = stats[0]!
  expect(one.recordCount).toBe(2)   // 只算两条数字成绩
  expect(one.passCount).toBe(1)
  expect(one.passRate).toBe(0.5)    // 1/2，不是 1/3
})

test('按班级：不及格人数按学号去重（挂多门只算一人）', () => {
  const stats = summarizeByClass([
    row({ studentNo: 'a', className: '一班', bestScore: '50' }),
    row({ studentNo: 'a', className: '一班', bestScore: '55' }), // 同一人第二门
    row({ studentNo: 'b', className: '一班', bestScore: '90' }),
  ])
  const one = stats[0]!
  expect(one.failCount).toBe(2)        // 两条不及格记录
  expect(one.failedStudents).toBe(1)   // 但只有 1 个人
  expect(one.studentCount).toBe(2)
})

test('按班级：没有可统计成绩时及格率是 undefined，不是 0%', () => {
  const stats = summarizeByClass([row({ className: '一班', bestScore: '优秀' })])
  expect(stats[0]!.passRate).toBeUndefined()
  expect(formatRate(stats[0]!.passRate)).toBe('—')
})

test('按班级：及格率低的排前面（更需要关注）', () => {
  const stats = summarizeByClass([
    row({ studentNo: 'a', className: '好班', bestScore: '90' }),
    row({ studentNo: 'b', className: '差班', bestScore: '40' }),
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
  // 空条件在 term 范围下视为不匹配，避免把空学年当成同一学期
  expect(inScope(r, 'term', '', '')).toBe(false)
})

test('范围：学年学期选项去重并倒序', () => {
  const rows = [
    row({ year: '2021-2022', term: '2' }),
    row({ year: '2021-2022', term: '1' }),
    row({ year: '2022-2023', term: '1' }),
    row({ year: '2021-2022', term: '2' }), // 重复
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
