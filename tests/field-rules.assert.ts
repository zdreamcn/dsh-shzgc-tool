/**
 * 71 字段规则：21 个必填 + 10 个唯一（需求清单逐条对齐）。
 *
 * ## 背景
 *
 * 之前对需求理解有偏差，一度把唯一字段从 10 个砍到 3 个。
 * 这份断言把需求清单钉死，防止再改错。
 *
 * 需求原文里 72 个字段中：
 *   • 标「必填」的 21 个
 *   • 标「数据库唯一」的 10 个
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const t = (m: string): void => { console.log(`✓ ${m}`) }

const schema = readFileSync(
  new URL('../src/local-student-schema.ts', import.meta.url), 'utf8')
const block = schema.slice(
  schema.indexOf('export const STUDENT_FIELDS'),
  schema.indexOf('] as const', schema.indexOf('export const STUDENT_FIELDS')),
)

/** 从 schema 源码里提取每个字段的 required / unique。 */
function parse(): Map<string, { required: boolean; unique: boolean }> {
  const out = new Map<string, { required: boolean; unique: boolean }>()
  for (const m of block.matchAll(/\{\s*key:\s*'(\w+)',\s*label:\s*'([^']*)'([^}]*)\}/g)) {
    out.set(m[1], {
      required: m[3].includes('required: true'),
      unique: m[3].includes('unique: true'),
    })
  }
  return out
}

const fields = parse()

// ── 必填：需求清单里的 21 个 ──────────────────────────────
const REQUIRED = [
  'studentNo', 'name', 'idCard', 'gender', 'nation', 'phone',
  'enrollMonth', 'enrollYear', 'currentGrade',
  'college', 'major', 'majorCode', 'className', 'campus',
  'dormBuilding', 'dormRoom', 'counselor', 'headTeacher',
  'schoolLength', 'eduLevel', 'enrollStatus',
]

for (const key of REQUIRED) {
  assert.equal(fields.get(key)?.required, true, `${key} 应为必填`)
}

/* 反过来：不在清单里的不能是必填 */
const requiredNow = [...fields.entries()].filter(([, v]) => v.required).map(([k]) => k)
const extraRequired = requiredNow.filter(k => !REQUIRED.includes(k))
assert.deepEqual(extraRequired, [], `多余的必填字段：${extraRequired.join(', ')}`)
assert.equal(requiredNow.length, 21, `必填应正好 21 个，实际 ${requiredNow.length}`)
t('必填：21 个，和需求清单一致')

// ── 唯一：需求清单里的 10 个 ──────────────────────────────
const UNIQUE = [
  'studentNo', 'idCard', 'phone',
  'wechat', 'qq', 'douyin', 'xiaohongshu',
  'examNo', 'noticeNo', 'bankCard',
]

for (const key of UNIQUE) {
  assert.equal(fields.get(key)?.unique, true, `${key} 应为唯一`)
}

const uniqueNow = [...fields.entries()].filter(([, v]) => v.unique).map(([k]) => k)
const extraUnique = uniqueNow.filter(k => !UNIQUE.includes(k))
assert.deepEqual(extraUnique, [], `多余的唯一字段：${extraUnique.join(', ')}`)
assert.equal(uniqueNow.length, 10, `唯一应正好 10 个，实际 ${uniqueNow.length}`)
t('唯一：10 个，和需求清单一致')

// ── 后端也要有这 10 个 ────────────────────────────────────
const backend = readFileSync(
  new URL('../../shzgc-server/app/api/students.py', import.meta.url), 'utf8')
for (const col of [
  'student_no', 'id_card', 'phone', 'wechat', 'qq',
  'douyin', 'xiaohongshu', 'exam_no', 'notice_no', 'bank_card',
]) {
  assert.match(backend, new RegExp(`\\('${col}', '`), `后端 UNIQUE_FIELDS 缺 ${col}`)
}
t('后端：UNIQUE_FIELDS 也是这 10 个')

// ── 后端 Pydantic 的必填也要对齐 ─────────────────────────
//
// 踩过的坑：只在**前端**加了 required，后端 Field 默认值仍是 ''，
// 直接调 API 能存进空性别、空班级。这里逐字段核对。
const schemas = readFileSync(
  new URL('../../shzgc-server/app/schemas.py', import.meta.url), 'utf8')
const baseBlock = schemas.slice(
  schemas.indexOf('class StudentBaseSchema'),
  schemas.indexOf('class StudentCreateSchema'),
)

const BACKEND_REQUIRED = [
  'student_no', 'name', 'id_card', 'gender', 'nation', 'phone',
  'enroll_month', 'enroll_year', 'current_grade',
  'college', 'major', 'major_code', 'class_name', 'campus',
  'dorm_building', 'dorm_room', 'counselor', 'head_teacher',
  'school_length', 'edu_level', 'enroll_status',
]
for (const field of BACKEND_REQUIRED) {
  const line = baseBlock.split('\n').find(l => l.trim().startsWith(`${field}:`))
  assert.ok(line !== undefined, `后端缺字段 ${field}`)
  assert.match(line, /Field\(\.\.\./, `后端 ${field} 应为必填（Field(...)）`)
}
t('后端：21 个必填字段在 Pydantic 里也是必填')

/* 51 个选填的不能反过来被设成必填 */
const BACKEND_OPTIONAL = [
  'former_name', 'birthday', 'political', 'photo', 'class_duty',
  'league_at', 'party_at', 'exam_province', 'source_kind', 'admit_kind',
  'middle_school', 'enroll_score', 'exam_no', 'notice_no',
  'id_card_address', 'hukou_address', 'home_address', 'birthplace',
  'hukou_kind', 'police_station', 'xinjiang_hukou', 'south_xinjiang',
  'bingtuan_hukou', 'family_kind', 'father_name', 'father_phone',
  'father_work', 'mother_name', 'mother_phone', 'mother_work',
  'guardian_name', 'guardian_phone', 'village_name', 'village_phone',
  'wechat', 'qq', 'douyin', 'xiaohongshu', 'bank_card', 'bank_no',
  'bank_name', 'tuition_fee', 'dorm_fee', 'book_fee', 'disabled',
  'dibao', 'poverty_monitor', 'veteran', 'difficulty_level',
  'grant_level', 'note',
]
for (const field of BACKEND_OPTIONAL) {
  const line = baseBlock.split('\n').find(l => l.trim().startsWith(`${field}:`))
  assert.ok(line !== undefined, `后端缺字段 ${field}`)
  assert.doesNotMatch(line, /Field\(\.\.\./, `后端 ${field} 不该是必填`)
}
t('后端：51 个选填字段保持选填')

// ── 数据库索引也要有这 10 个 ──────────────────────────────
const sql = readFileSync(
  new URL('../../shzgc-server/schema.sql', import.meta.url), 'utf8')
for (const name of [
  'uniq_student_no', 'uniq_student_idcard', 'uniq_student_phone',
  'uniq_student_wechat', 'uniq_student_qq', 'uniq_student_douyin',
  'uniq_student_xhs', 'uniq_student_exam', 'uniq_student_notice',
  'uniq_student_bank',
]) {
  assert.match(sql, new RegExp(`CREATE UNIQUE INDEX ${name}\\b`), `schema.sql 缺 ${name}`)
}
t('数据库：10 个部分唯一索引齐全（空值不算重复）')

// ── 字段总数 ──────────────────────────────────────────────
assert.equal(fields.size, 72, `字段总数应为 72，实际 ${fields.size}`)
t('字段：共 72 个（含个人照片）')

console.log('\n✓ 字段规则：21 个必填 + 10 个唯一，前端/后端/数据库三处一致')
