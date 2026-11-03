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
import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { STUDENT_FIELDS } from './local-student-schema.ts'
/* 字典已经搬到插件目录的 data/dict.json；数据库这边只负责清理旧表 */
import { readDictFile as readDict, resolveDictLocation as dictFileLocation } from './local-dict-file.ts'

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

  /*
   * 唯一约束（需求）：学号/身份证/电话/微信/QQ/抖音/小红书/考生号/通知书/银行卡
   * 不许重复。
   *
   * **用部分索引（WHERE 列 <> ''）而不是普通唯一索引** ——
   * 普通唯一索引会把空字符串也算作一个值，导致「第二个没填微信的学生」
   * 存不进去。空值必须允许多条共存。
   *
   * 索引名带 `uniq_` 前缀便于识别；已存在时 CREATE INDEX IF NOT EXISTS 会跳过。
   *
   * 注意：如果历史数据里已有重复值，建索引会失败。这种情况要先把重复清掉，
   * 所以这里 catch 住并记一条警告，不让整个启动崩掉。
   */
  for (const field of STUDENT_FIELDS) {
    if (field.unique !== true) continue
    try {
      db.exec(
        `CREATE UNIQUE INDEX IF NOT EXISTS uniq_${field.key} ON student (${field.key}) WHERE ${field.key} <> ''`,
      )
    } catch {
      /*
       * 历史数据里已有重复值 —— 建不了索引。
       * 不去自动删数据（那是破坏性的），只跳过；
       * 应用层的唯一性检查仍然生效（见 local-store 的 checkUnique）。
       */
    }
  }

  /*
   * ============================================================
   * 字典（校区/学院/专业/班级/专业代码/宿舍/民族/入学年级）
   * **不在数据库里** —— 它们是插件目录下的 `data/dict.json`。
   *
   * 需求：字典要跟插件走（重装、换机都能带过去），所以搬到了文件里。
   * 数据库这边只保留学生数据和 meta（版本标记）。
   *
   * 如果数据库里还留着旧版本的 node/dict 表，**启动时清掉** ——
   * 两份数据并存只会让人搞不清哪份是真的（而且会出现
   * 「删了 dict.json 它又从数据库长回来」这种怪事）。
   *
   * 清之前会先确认 dict.json 已经有数据，否则宁可留着不删。
   * ============================================================
   */
  db.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
  purgeLegacyDictTables(db)

  return db
}

/**
 * 清掉旧版本留在数据库里的字典表。
 *
 * ## 为什么删
 *
 * 字典已经搬到 `data/dict.json`（跟插件走）。数据库里那份是历史遗留：
 *
 *   - 两份并存 → 用户不知道哪份是真的
 *   - `loadDictStore` 有「文件没了就从数据库迁移」的兜底 →
 *     用户删了 dict.json 它又从数据库长回来，像变魔术
 *
 * ## 为什么先检查 dict.json
 *
 * 万一 dict.json 还没生成（首次装新版但还没启动过），
 * 这时候删数据库就等于**把唯一的字典删了**。所以：
 *
 *   dict.json 有数据 → 删数据库里的字典表
 *   dict.json 没数据 → 留着，让迁移逻辑先把数据搬过去
 */
function purgeLegacyDictTables(db: DatabaseSync): void {
  const done = db.prepare("SELECT value FROM meta WHERE key = 'dict-moved-to-file'").get() as
    { value: string } | undefined
  if (done !== undefined) return

  /* 先确认文件那边已经有东西，不然不能删 */
  const fileHasData = (): boolean => {
    try {
      const location = dictFileLocation()
      const data = readDict(location.file)
      return data !== undefined && data.nodes.length > 0
    } catch {
      return false
    }
  }

  const hasNodeTable = db.prepare(
    "SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name='node'",
  ).get() as { n: number }
  const hasDictTable = db.prepare(
    "SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name='dict'",
  ).get() as { n: number }
  if (hasNodeTable.n === 0 && hasDictTable.n === 0) {
    /* 本来就没有，打个标记省得以后反复检查 */
    db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('dict-moved-to-file', ?)")
      .run(new Date().toISOString())
    return
  }

  if (!fileHasData()) {
    /*
     * 文件还没有/是空的 —— 千万不能删。
     * 留给 loadDictStore 的迁移分支把数据搬过去，下次启动再清理。
     */
    return
  }

  /* 文件有数据了，安全删除数据库里的旧字典表 */
  if (hasNodeTable.n > 0) db.exec('DROP TABLE IF EXISTS node')
  if (hasDictTable.n > 0) db.exec('DROP TABLE IF EXISTS dict')
  db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('dict-moved-to-file', ?)")
    .run(new Date().toISOString())
}

/** 关闭数据库（测试用；正常流程随进程退出）。 */
export function closeDatabase(db: DatabaseSync): void {
  try { db.close() } catch { /* 已关闭 */ }
}
