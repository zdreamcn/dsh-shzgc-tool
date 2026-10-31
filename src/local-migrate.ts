/**
 * 旧数据迁移：`.dsh-student-local.json`（7 字段）→ SQLite（71 字段）。
 *
 * ## 为什么单独一个文件
 *
 * 迁移是**一次性**动作，写进主流程会让 local-store 多背一层历史包袱。
 * 这里只做三件事：读旧文件 → 字段改名 → 逐条入库，做完就打个标记，
 * 以后启动不再重复迁移。
 *
 * ## 字段名怎么对
 *
 * 旧版是 7 个字段，多数同名；只有几处要映射：
 *   `address`  → `hukouAddress`（旧版这一个字段既存户籍也存现住址，
 *                 迁移时按户籍处理，用户可再改）
 *   `parentPhone` → 不直接对应，写进 `note` 保留原文，避免丢信息
 *
 * ## 幂等
 *
 * 迁移完在库里写标记表 `meta`。重复调用直接返回「已迁移」，
 * 不会产生重复记录；旧 JSON 文件**保留不删**（用户可能还要看）。
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import type { DatabaseSync } from 'node:sqlite'
import { localStudentPath } from './local-student.ts'
import { addStudent } from './local-store.ts'

/** 旧版记录的形态（字段都可空）。 */
type LegacyStudent = Record<string, string>

/** 迁移结果。 */
export type MigrateResult = {
  /** 已迁移过 / 没有旧文件时都是 'skipped'。 */
  status: 'migrated' | 'skipped' | 'failed'
  /** 实际写入条数。 */
  imported: number
  /** 跳过的条数（缺学号或姓名）。 */
  skipped: number
  /** 出错原因。 */
  error?: string
}

/** 旧字段 → 新字段的映射；未列出的同名直接用。 */
const FIELD_MAP: Record<string, string> = {
  name: 'name',
  studentNo: 'studentNo',
  gender: 'gender',
  idCard: 'idCard',
  className: 'className',
  major: 'major',
  phone: 'phone',
  address: 'hukouAddress',
}

/** 建标记表（幂等）。 */
function ensureMetaTable(db: DatabaseSync): void {
  db.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
}

/** 读标记。 */
function readMeta(db: DatabaseSync, key: string): string | undefined {
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as { value: string } | undefined
  return row?.value
}

/** 写标记。 */
function writeMeta(db: DatabaseSync, key: string, value: string): void {
  db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(key, value)
}

/** 解析旧 JSON，损坏就当空。 */
function parseLegacy(raw: string): LegacyStudent[] {
  try {
    const parsed = JSON.parse(raw) as unknown
    if (parsed === null || typeof parsed !== 'object') return []
    const record = parsed as { students?: unknown }
    if (!Array.isArray(record.students)) return []
    return record.students.filter(item => item !== null && typeof item === 'object') as LegacyStudent[]
  } catch {
    return []
  }
}

/**
 * 执行迁移。
 *
 * @param db 目标数据库
 * @param path 旧 JSON 路径（测试用；默认按 profile 解析）
 */
export function migrateLegacyStudents(db: DatabaseSync, path = localStudentPath()): MigrateResult {
  ensureMetaTable(db)

  // 已经迁过就不重复
  if (readMeta(db, 'legacy-migrated-at') !== undefined) {
    return { status: 'skipped', imported: 0, skipped: 0 }
  }

  if (!existsSync(path)) {
    // 没有旧数据也要打标记，免得每次启动都去 stat 一次
    writeMeta(db, 'legacy-migrated-at', new Date().toISOString())
    writeMeta(db, 'legacy-migrated-count', '0')
    return { status: 'skipped', imported: 0, skipped: 0 }
  }

  let raw: string
  try {
    raw = readFileSync(path, 'utf8')
  } catch (error) {
    return { status: 'failed', imported: 0, skipped: 0, error: `读取旧数据失败：${error instanceof Error ? error.message : String(error)}` }
  }

  const legacy = parseLegacy(raw)
  let imported = 0
  let skipped = 0
  const problems: string[] = []

  for (const item of legacy) {
    // 学号和姓名是必要条件（学号必填，姓名用于识别）
    const studentNo = (item.studentNo ?? '').trim()
    const name = (item.name ?? '').trim()
    if (studentNo === '' || name === '') {
      skipped += 1
      continue
    }

    const target: Record<string, string> = {}
    for (const [oldKey, newKey] of Object.entries(FIELD_MAP)) {
      const value = item[oldKey]
      if (typeof value === 'string' && value.trim() !== '') target[newKey] = value.trim()
    }
    /*
     * 旧版的「家长电话」在新版没有对应字段（新版拆成父/母/监护人三个）。
     * 硬塞进任一个都不准确，写进备注保留原文，用户能自己搬。
     */
    const parentPhone = (item.parentPhone ?? '').trim()
    const oldNote = (item.note ?? '').trim()
    const noteParts: string[] = []
    if (oldNote !== '') noteParts.push(oldNote)
    if (parentPhone !== '') noteParts.push(`（迁移）家长电话：${parentPhone}`)
    if (noteParts.length > 0) target.note = noteParts.join(' ')

    const result = addStudent(db, target)
    if ('error' in result) {
      skipped += 1
      problems.push(`${studentNo} ${name}：${result.error}`)
    } else {
      imported += 1
    }
  }

  writeMeta(db, 'legacy-migrated-at', new Date().toISOString())
  writeMeta(db, 'legacy-migrated-count', String(imported))

  // 迁移报告落到旧文件旁边，用户能核对哪些没进来
  try {
    writeFileSync(`${path}.migrate-report.json`, JSON.stringify({
      at: new Date().toISOString(),
      total: legacy.length,
      imported,
      skipped,
      problems,
    }, null, 2), 'utf8')
  } catch {
    // 报告写不了不影响迁移本身
  }

  return { status: 'migrated', imported, skipped }
}
