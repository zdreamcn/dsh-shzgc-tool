/**
 * 「本地自建数据」的读写操作。
 *
 * 建立在 `local-db.ts` 之上：所有字段都在 `student` 表里（TEXT），
 * 可维护字典在 `dict` 表里。这里只做数据操作，不碰 HTTP。
 *
 * ## 校验放在这一层
 *
 * 需求给了不少校验规则（学号仅字母数字、身份证 18/15 位、手机号…）。
 * 放在数据层而不是界面层，是因为**导入 Excel 也要走同一套规则** ——
 * 界面拦住了但导进来的脏数据照样入库，那校验就形同虚设。
 */
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { openDatabase, photoDir } from './local-db.ts'
/* 扁平字典也存在 dict.json 里，与层级节点同源（见 local-nodes.ts 的 dictStore） */
import { getDictStore } from './local-nodes.ts'
import { saveDictStore } from './local-dict-store.ts'
import {
  STUDENT_FIELDS, STUDENT_FIELD_BY_KEY, STUDENT_FIELD_BY_LABEL, type StudentFieldKey,
} from './local-student-schema.ts'

/** 一条学生记录：71 个字段都是字符串（照片是相对路径）。 */
export type LocalStudentRecord = { id: string; createdAt: string; updatedAt: string }
  & Record<StudentFieldKey, string>

/** 单字段最大长度，避免异常输入把库撑爆。 */
const MAX_FIELD_LENGTH = 2000

/** 校验结果：第一个错误足以提示用户，不必一次性列全。 */
export type ValidateResult = { ok: true } | { ok: false; error: string }

/**
 * 校验一个字段（不判必填，只看「填了的话格式对不对」）。
 *
 * 规则优先级：
 *   1. schema 里显式写的 `pattern`（需求逐条给定）
 *   2. schema 里显式写的 `extraCheck`（正则表达不了的，如「必须含某个词」）
 *   3. 按 `kind` 的默认规则（没写 pattern 的字段用）
 *
 * 空值一律放行 —— 是否允许为空由 `required` 决定，由 requiredError 负责。
 */
export function validateField(key: string, raw: string): ValidateResult {
  const value = raw.trim()
  if (value === '') return { ok: true }
  const field = STUDENT_FIELD_BY_KEY.get(key)
  if (field === undefined) return { ok: true }

  if (value.length > MAX_FIELD_LENGTH) return { ok: false, error: `${field.label}过长（上限 ${MAX_FIELD_LENGTH} 字）` }

  /* ① 显式正则（需求逐条给定的那批） */
  if (field.pattern !== undefined) {
    if (!field.pattern.test(value)) {
      return { ok: false, error: field.patternHint ?? `${field.label}格式不正确` }
    }
    /* 正则过了还要过 extraCheck（两者可以同时存在） */
    const extra = field.extraCheck?.(value)
    return extra === undefined ? { ok: true } : { ok: false, error: extra }
  }

  /* ② 额外检查（没有正则时也可能单独存在） */
  if (field.extraCheck !== undefined) {
    const extra = field.extraCheck(value)
    if (extra !== undefined) return { ok: false, error: extra }
    return { ok: true }
  }

  /* ③ 按 kind 的默认规则 */
  switch (field.kind) {
    case 'idCard':
      if (!/^\d{17}[\dXx]$/.test(value)) return { ok: false, error: '身份证号应为 18 位（末位可为 X）' }
      return { ok: true }
    case 'date':
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return { ok: false, error: `${field.label}格式应为 yyyy-MM-dd` }
      return { ok: true }
    case 'yearMonth':
      if (!/^\d{4}年\d{1,2}月$/.test(value) && !/^\d{4}-\d{1,2}$/.test(value)) {
        return { ok: false, error: `${field.label}格式应为 yyyy年MM月` }
      }
      return { ok: true }
    case 'decimal':
      if (!/^\d+(\.\d+)?$/.test(value)) return { ok: false, error: `${field.label}应为整数或浮点数` }
      return { ok: true }
    case 'digits':
      if (!/^\d+$/.test(value)) return { ok: false, error: `${field.label}只能是数字` }
      return { ok: true }
    case 'phone':
      /* 没写 pattern 的电话字段（如留空的电话）：只放宽校验，不改必填 */
      if (!/^1[3-9]\d{9}$/.test(value) && !/^0\d{2,3}-?\d{7,8}$/.test(value)) {
        return { ok: false, error: `${field.label}应为 11 位手机号或座机号` }
      }
      return { ok: true }
    case 'select': {
      const options = field.options ?? []
      if (options.length > 0 && !options.includes(value)) {
        return { ok: false, error: `${field.label}只能是：${options.join('、')}` }
      }
      return { ok: true }
    }
    default:
      return { ok: true }
  }
}

/** 必填但为空时的提示。 */
export function requiredError(key: string): string | undefined {
  const field = STUDENT_FIELD_BY_KEY.get(key)
  /* computed 字段由别处算出，不该报「未填写」 */
  if (field === undefined || field.required !== true) return undefined
  return `${field.label}未填写`
}

/**
 * 逐字段校验，返回**所有**错误（不只第一个）。
 *
 * 返回值：字段键 → 错误文案。空对象表示全部通过。
 */
export function validateFields(input: Record<string, string>): Record<string, string> {
  const errors: Record<string, string> = {}
  // 先查必填，再查格式；同一字段只留第一条，避免两条提示叠在一起
  for (const field of STUDENT_FIELDS) {
    const missing = requiredError(field.key)
    if (missing !== undefined && (input[field.key] ?? '').trim() === '') errors[field.key] = missing
  }
  for (const [key, raw] of Object.entries(input)) {
    if (errors[key] !== undefined) continue
    const result = validateField(key, raw)
    if (!result.ok) errors[key] = result.error
  }
  return errors
}

/** 校验整条记录，返回第一个错误（保留给不关心字段定位的调用方）。 */
export function validateRecord(input: Record<string, string>): ValidateResult {
  const errors = validateFields(input)
  const [first] = Object.values(errors)
  return first === undefined ? { ok: true } : { ok: false, error: `${first}。` }
}

/** 把数据库行整理成记录（列都是 TEXT，缺失补空串）。 */
function toRecord(row: Record<string, unknown>): LocalStudentRecord {
  const base = {
    id: String(row.id ?? ''),
    createdAt: String(row.createdAt ?? ''),
    updatedAt: String(row.updatedAt ?? ''),
  } as LocalStudentRecord
  for (const field of STUDENT_FIELDS) {
    base[field.key] = String(row[field.key] ?? '')
  }
  return base
}

/** 只保留已知字段，其余丢弃（防止前端多传导致 SQL 拼错）。 */
function pickFields(input: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const field of STUDENT_FIELDS) {
    const value = input[field.key]
    if (typeof value === 'string') out[field.key] = value.trim()
  }
  return out
}

/** 查列表。`keyword` 匹配学号/姓名/班级（本地筛选，数据量不大）。 */
export function listStudents(
  db: DatabaseSync,
  keyword = '',
): LocalStudentRecord[] {
  const rows = db.prepare('SELECT * FROM student ORDER BY studentNo, name').all() as Record<string, unknown>[]
  const records = rows.map(toRecord)
  const needle = keyword.trim()
  if (needle === '') return records
  return records.filter(row =>
    row.studentNo.includes(needle) || row.name.includes(needle) || row.className.includes(needle))
}

/** 查单条。 */
export function getStudent(db: DatabaseSync, id: string): LocalStudentRecord | undefined {
  const row = db.prepare('SELECT * FROM student WHERE id = ?').get(id) as Record<string, unknown> | undefined
  return row === undefined ? undefined : toRecord(row)
}

/**
 * 新增。返回新 id。
 *
 * 学号**不强制唯一**：学校的学号在历史数据里偶有重复（转专业、留级），
 * 强制唯一会让用户无法录入。真要查重交给界面提示。
 */
/**
 * 唯一性检查（需求）：某字段的值是否已被**其它记录**占用。
 *
 * 为什么不能只靠数据库唯一索引：
 *   索引报的是「UNIQUE constraint failed: student.studentNo」这种底层错误，
 *   用户看不懂是哪一列、跟谁重复了。这里先查一次，给出
 *    「学号「2025001」已被「张三」使用」这种可读提示。
 *
 * 数据库索引仍然保留 —— 它是最后一道防线（防并发、防绕过应用的写入）。
 *
 * @param excludeId 编辑时要排除自己，否则「什么都没改」也会报重复
 */
function checkUnique(
  db: DatabaseSync,
  fieldKey: string,
  value: string,
  excludeId: string,
): string | undefined {
  const field = STUDENT_FIELD_BY_KEY.get(fieldKey)
  if (field?.unique !== true) return undefined
  /* 空值不参与唯一性 —— 多个学生都可以不填微信 */
  if (value.trim() === '') return undefined

  const row = db.prepare(`SELECT name, studentNo FROM student WHERE ${fieldKey} = ? AND id <> ? LIMIT 1`)
    .get(value.trim(), excludeId) as { name: string; studentNo: string } | undefined
  if (row === undefined) return undefined

  /* 说明跟谁撞了，便于用户核对（只显示姓名和学号，不泄露其它信息） */
  const who = row.name !== '' ? row.name : '（未填姓名）'
  const no = row.studentNo !== '' ? `（学号 ${row.studentNo}）` : ''
  return `${field.label}「${value.trim()}」已被 ${who}${no} 使用`
}

/** 检查所有唯一字段，返回「字段 → 错误」。 */
export function checkUniqueFields(
  db: DatabaseSync,
  fields: Record<string, string>,
  excludeId = '',
): Record<string, string> {
  const errors: Record<string, string> = {}
  for (const field of STUDENT_FIELDS) {
    if (field.unique !== true) continue
    const problem = checkUnique(db, field.key, fields[field.key] ?? '', excludeId)
    if (problem !== undefined) errors[field.key] = problem
  }
  return errors
}

export function addStudent(db: DatabaseSync, input: Record<string, unknown>): { id: string } | { error: string; fieldErrors?: Record<string, string> } {
  const fields = pickFields(input)
  /*
   * 用 validateFields 而不是 validateRecord：前者能给出**每个**出错字段，
   * 界面才能在对应输入框下逐个标红，而不是一次只报一条、
   * 让用户改一处点一次保存。
   */
  const fieldErrors = validateFields(fields)
  const firstError = Object.values(fieldErrors)[0]
  if (firstError !== undefined) return { error: `${firstError}。`, fieldErrors }

  /* 格式都对了，再查唯一性（重复值也是「保存失败」，要一起报给用户） */
  const uniqueErrors = checkUniqueFields(db, fields)
  const firstUnique = Object.values(uniqueErrors)[0]
  if (firstUnique !== undefined) return { error: `${firstUnique}。`, fieldErrors: uniqueErrors }
  const id = randomUUID()
  const now = new Date().toISOString()
  const keys = Object.keys(fields)
  const columns = ['id', 'createdAt', 'updatedAt', ...keys].join(', ')
  const placeholders = ['?', '?', '?', ...keys.map(() => '?')].join(', ')
  db.prepare(`INSERT INTO student (${columns}) VALUES (${placeholders})`)
    .run(id, now, now, ...keys.map(key => fields[key] ?? ''))
  return { id }
}

/** 更新。只更新传进来的字段。 */
export function updateStudent(
  db: DatabaseSync,
  id: string,
  input: Record<string, unknown>,
): { ok: true } | { error: string; fieldErrors?: Record<string, string> } {
  const existing = getStudent(db, id)
  if (existing === undefined) return { error: '记录不存在。' }
  const fields = pickFields(input)
  // 校验时按「合并后的结果」判，避免只传部分字段导致必填被误判
  const merged: Record<string, string> = { ...existing, ...fields }
  const fieldErrors = validateFields(merged)
  const firstError = Object.values(fieldErrors)[0]
  if (firstError !== undefined) return { error: `${firstError}。`, fieldErrors }

  /*
   * 唯一性检查要**排除自己** —— 编辑一条记录时它的学号本来就在库里，
   * 不排除的话「什么都没改」也会报「学号已被 xxx 使用」。
   */
  const uniqueErrors = checkUniqueFields(db, merged, id)
  const firstUnique = Object.values(uniqueErrors)[0]
  if (firstUnique !== undefined) return { error: `${firstUnique}。`, fieldErrors: uniqueErrors }

  const keys = Object.keys(fields)
  if (keys.length === 0) return { ok: true }
  const assignments = keys.map(key => `${key} = ?`).join(', ')
  db.prepare(`UPDATE student SET ${assignments}, updatedAt = ? WHERE id = ?`)
    .run(...keys.map(key => fields[key] ?? ''), new Date().toISOString(), id)
  return { ok: true }
}

/** 删除（连同照片文件）。 */
export function removeStudent(db: DatabaseSync, id: string): boolean {
  const existing = getStudent(db, id)
  if (existing === undefined) return false
  deletePhotoFile(existing.photo)
  db.prepare('DELETE FROM student WHERE id = ?').run(id)
  return true
}

/** 照片相对路径形如 `photos/2025001.jpg`；取不到就跳过。 */
function deletePhotoFile(relative: string): void {
  if (relative.trim() === '') return
  const name = relative.replace(/^photos[\\/]/, '')
  const full = join(photoDir(), name)
  try {
    if (existsSync(full)) unlinkSync(full)
  } catch {
    // 文件被占用 / 已删除：不影响记录删除
  }
}

/**
 * 保存照片：写入 `photos\` 并返回**相对路径**。
 *
 * 存相对路径而不是绝对路径（需求）：换机器、换盘符后依然能找到，
 * 导出时也不用改写路径。
 */
export function savePhoto(studentNo: string, data: Uint8Array, ext: string): string {
  mkdirSync(photoDir(), { recursive: true })
  // 文件名用学号，非法字符替换掉（学号本身只允许字母数字，兜底一下）
  const safe = studentNo.replace(/[^\w.-]/g, '_') || randomUUID()
  const normalized = ext.toLowerCase() === 'jpeg' ? 'jpg' : ext.toLowerCase()
  const name = `${safe}.${normalized}`
  writeFileSync(join(photoDir(), name), data)
  return `photos/${name}`
}

/** 读照片文件内容；没有就返回 undefined。 */
export function readPhoto(relative: string): Uint8Array | undefined {
  if (relative.trim() === '') return undefined
  const name = relative.replace(/^photos[\\/]/, '')
  const full = join(photoDir(), name)
  try {
    if (!existsSync(full)) return undefined
    return readFileSync(full)
  } catch {
    return undefined
  }
}

// ---------------------------------------------------------------- 批量导入

/**
 * 批量导入。
 *
 * 支持两种输入：
 *   - `{ rows: [...] }`：每行是「中文表头 → 值」的对象（Excel/CSV 转来的）
 *   - `{ csv: '...' }`：原始 CSV 文本，第一行是表头
 *
 * **表头用中文名匹配**（需求里给的就是中文清单），也接受英文键，
 * 两者混用都行。匹配不到的列直接忽略，避免多一列就整批失败。
 *
 * 逐行独立校验：某条不合格就跳过并记原因，不影响其它行 ——
 * 批量导入最怕「一条脏数据导致整批白做」。
 */
export function importStudents(db: DatabaseSync, input: { rows?: unknown[]; csv?: string }): {
  imported: number
  skipped: number
  problems: string[]
} {
  const rawRows = Array.isArray(input.rows)
    ? input.rows
    : typeof input.csv === 'string' ? parseCsvRows(input.csv) : []

  let imported = 0
  let skipped = 0
  const problems: string[] = []

  for (const item of rawRows) {
    if (item === null || typeof item !== 'object') { skipped += 1; continue }
    const source = item as Record<string, unknown>
    // 中文表头 → 英文键
    const mapped: Record<string, string> = {}
    for (const [key, value] of Object.entries(source)) {
      if (typeof value !== 'string' && typeof value !== 'number') continue
      const text = String(value).trim()
      if (text === '') continue
      const field = STUDENT_FIELD_BY_LABEL.get(key.trim()) ?? STUDENT_FIELD_BY_KEY.get(key.trim())
      if (field === undefined) continue
      mapped[field.key] = text
    }
    if (Object.keys(mapped).length === 0) { skipped += 1; continue }
    const result = addStudent(db, mapped)
    if ('error' in result) {
      skipped += 1
      if (problems.length < 20) {
        const who = `${mapped.studentNo ?? '?'} ${mapped.name ?? '?'}`
        problems.push(`${who}：${result.error}`)
      }
    } else {
      imported += 1
    }
  }

  return { imported, skipped, problems }
}

/** 最简 CSV 解析：支持双引号包裹与转义引号。 */
function parseCsvRows(csv: string): Record<string, string>[] {
  const lines = csv.split(/\r?\n/).filter(line => line.trim() !== '')
  if (lines.length < 2) return []
  const header = splitCsvLine(lines[0]!)
  const rows: Record<string, string>[] = []
  for (const line of lines.slice(1)) {
    const cells = splitCsvLine(line)
    const row: Record<string, string> = {}
    header.forEach((name, index) => { row[name] = cells[index] ?? '' })
    rows.push(row)
  }
  return rows
}

function splitCsvLine(line: string): string[] {
  const out: string[] = []
  let current = ''
  let quoted = false
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i]!
    if (quoted) {
      if (char === '"') {
        if (line[i + 1] === '"') { current += '"'; i += 1 } else { quoted = false }
      } else {
        current += char
      }
      continue
    }
    if (char === '"') { quoted = true; continue }
    if (char === ',') { out.push(current); current = ''; continue }
    current += char
  }
  out.push(current)
  return out.map(cell => cell.trim())
}

// ---------------------------------------------------------------- 字典

/**
 * 扁平字典（民族/入学年级）也搬到了 **dict.json**。
 *
 * 从 `getDictStore()` 读，不再查 `dict` 表 ——
 * 与层级节点（学院/专业/班级等）用同一个数据源，都在插件目录里。
 *
 * `_db` 参数保留只为不改调用点。
 */
export function listDict(_db: DatabaseSync, category: string): string[] {
  if (category.trim() === '') return []
  return getDictStore()?.data.dicts[category] ?? []
}

/** 一次读全部字典，界面初始化用（省得发十几次请求）。 */
export function listAllDicts(_db: DatabaseSync): Record<string, string[]> {
  const dicts = getDictStore()?.data.dicts ?? {}
  /* 深拷贝，避免调用方改到内部状态 */
  const out: Record<string, string[]> = {}
  for (const [category, values] of Object.entries(dicts)) out[category] = [...values]
  return out
}

/**
 * 加一个字典项，写文件。
 *
 * 需求已经把字典改成**只读**了（界面不再提供增删入口），
 * 保留函数只是为了初始化和迁移流程还能用。
 */
export function addDict(_db: DatabaseSync, category: string, value: string): { ok: true } | { error: string } {
  const trimmed = value.trim()
  if (category.trim() === '' || trimmed === '') return { error: '字典分类和值都不能为空。' }
  const store = getDictStore()
  if (store === undefined) return { error: '字典数据未加载。' }
  const list = store.data.dicts[category] ?? []
  if (list.includes(trimmed)) return { ok: true }
  store.data.dicts[category] = [...list, trimmed]
  saveDictStore(store)
  return { ok: true }
}

/** 删一个字典项，写文件。 */
export function removeDict(_db: DatabaseSync, category: string, value: string): boolean {
  const store = getDictStore()
  if (store === undefined) return false
  const list = store.data.dicts[category] ?? []
  if (!list.includes(value)) return false
  store.data.dicts[category] = list.filter(item => item !== value)
  saveDictStore(store)
  return true
}

/** 便捷：开库后直接返回操作句柄（供 Host 路由复用同一个连接）。 */
export function createLocalStore(): { db: DatabaseSync } {
  return { db: openDatabase() }
}
