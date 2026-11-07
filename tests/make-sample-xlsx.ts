/**
 * 生成一份真实的 xlsx 文件，用来人眼确认能否用 Excel 打开。
 */
import { writeFileSync } from 'node:fs'
import { buildXlsx } from '../src/local-export.ts'
import { STUDENT_FIELDS } from '../src/local-student-schema.ts'
import type { LocalStudentRecord } from '../src/local-store.ts'

/* 造两条完整的学生记录（按字段定义填空，形状和本地存储一致） */
function makeRecord(overrides: Record<string, string>): Record<string, string> {
  const record: Record<string, string> = { id: '', createdAt: '', updatedAt: '' }
  for (const field of STUDENT_FIELDS) record[field.key] = ''
  return { ...record, ...overrides }
}

const rows = [
  makeRecord({
    id: '1',
    studentNo: '0123',                 // 前导 0 —— 验证不会丢
    name: '张三',
    idCard: '650102200501011234',      // 18 位 —— 验证不会变科学计数
    gender: '男', nation: '汉族',
    phone: '13800138001',
    enrollScore: '85.5',
    note: '正常',
  }),
  makeRecord({
    id: '2',
    studentNo: '2025002',
    name: '李四',
    idCard: '650102200501015678',
    gender: '女', nation: '维吾尔族',
    phone: '13800138002',
    note: '带"双引号"和<尖括号>还有 & 符号',
  }),
]

const full = buildXlsx(rows as unknown as readonly LocalStudentRecord[])
writeFileSync('C:/Users/55185/Desktop/导出测试-全字段.xlsx', full)

/* 只导 5 个字段（验证字段筛选） */
const partial = buildXlsx(rows as unknown as readonly LocalStudentRecord[], ['studentNo', 'name', 'idCard', 'phone', 'note'])
writeFileSync('C:/Users/55185/Desktop/导出测试-5字段.xlsx', partial)

console.log(`全字段（${STUDENT_FIELDS.length} 列）：${Math.round(full.length / 1024)} KB`)
console.log(`5 字段：${Math.round(partial.length / 1024)} KB`)
console.log('文件已生成到桌面')
