/**
 * 「本地自建数据」的 SQLite 存储层。
 *
 * ## 位置
 *
 * 数据库与照片都在 **`C:\shzgczyjsxy_tool\`**（需求指定，固定路径）：
 *
 * ```
 * C:\shzgczyjsxy_tool\
 *   students.db            SQLite 数据库
 *   photos\                学生照片（文件名 = 学号.扩展名）
 * ```
 *
 * 为什么放固定路径而不是 profile 目录：这是**学校的业务数据**，
 * 重装 DSH、换 profile 都不该丢；备份时直接拷这个文件夹就行。
 * 路径可用环境变量 `SHZGC_TOOL_HOME` 覆盖（测试用）。
 *
 * ## 为什么用 node:sqlite
 *
 * Node 24 内置 `node:sqlite`（`DatabaseSync`），**不需要任何原生依赖**。
 * better-sqlite3 要编译、要匹配 ABI，在 DSH 这种宿主里很容易装坏。
 *
 * ## 同步 API
 *
 * `DatabaseSync` 是同步的。这里所有操作都是小数据量（一个班几十条），
 * 同步反而简单可靠 —— 不会出现并发写同一行的竞态。
 */
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { STUDENT_FIELDS, SEED_DICTS } from './local-student-schema.ts'

/** 数据根目录：需求指定 C:\shzgczyjsxy_tool\；测试可用环境变量覆盖。 */
export function toolHome(): string {
  const override = process.env.SHZGC_TOOL_HOME
  if (override !== undefined && override.trim() !== '') return resolve(override.trim())
  // Windows 上需求明确是 C 盘根目录；其它平台退回用户目录，避免写不进去
  if (process.platform === 'win32') return 'C:\\shzgczyjsxy_tool'
  return join(homedir(), 'shzgczyjsxy_tool')
}

/** 数据库文件路径。 */
export function dbPath(): string {
  return join(toolHome(), 'students.db')
}

/** 照片目录。 */
export function photoDir(): string {
  return join(toolHome(), 'photos')
}

/**
 * 建库并建表（幂等）。
 *
 * 用 `CREATE TABLE IF NOT EXISTS` + 逐列 `ALTER TABLE ADD COLUMN` 兜底：
 * 以后加字段时，老库能自动补列，不用写迁移脚本。
 */
export function openDatabase(): DatabaseSync {
  const home = toolHome()
  mkdirSync(home, { recursive: true })
  mkdirSync(photoDir(), { recursive: true })

  const db = new DatabaseSync(dbPath())
  db.exec('PRAGMA journal_mode = WAL')
  db.exec('PRAGMA foreign_keys = ON')

  // 主表：除照片路径外，所有字段都用 TEXT 存。
  // 不细分类型的原因：这些字段绝大多数是自由文本，SQLite 的动态类型
  // 不会因为声明差异而更安全；统一 TEXT 反而让导出和迁移更简单。
  db.exec(`
    CREATE TABLE IF NOT EXISTS student (
      id TEXT PRIMARY KEY,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    )
  `)

  // 逐字段补列：已存在的列会报错，忽略即可（幂等）
  for (const field of STUDENT_FIELDS) {
    try {
      db.exec(`ALTER TABLE student ADD COLUMN ${field.key} TEXT NOT NULL DEFAULT ''`)
    } catch {
      // 列已存在
    }
  }

  // 可维护字典：学院/专业/班级/校区/宿舍楼/宿舍号…
  db.exec(`
    CREATE TABLE IF NOT EXISTS dict (
      category TEXT NOT NULL,
      value TEXT NOT NULL,
      sortOrder INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (category, value)
    )
  `)

  // 首次建库时灌入初始民族等字典（只在空表时写，避免覆盖用户增删）
  const count = db.prepare('SELECT COUNT(*) AS n FROM dict').get() as { n: number }
  if (count.n === 0) {
    const insert = db.prepare('INSERT OR IGNORE INTO dict (category, value, sortOrder) VALUES (?, ?, ?)')
    for (const [category, values] of Object.entries(SEED_DICTS)) {
      values.forEach((value, index) => { insert.run(category, value, index) })
    }
  }

  return db
}

/** 关闭数据库（测试用；正常流程随进程退出）。 */
export function closeDatabase(db: DatabaseSync): void {
  try { db.close() } catch { /* 已关闭 */ }
}
