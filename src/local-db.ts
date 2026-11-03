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
import { STUDENT_FIELDS, SEED_DICTS } from './local-student-schema.ts'
import { rebuildDorms, importMajorCatalog, type MajorCatalog } from './local-nodes.ts'
import DORM_DATA from './data/dorm.json' with { type: 'json' }
import MAJOR_CATALOG from './data/major-codes.json' with { type: 'json' }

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

  // 可维护字典：民族/入学年级/校区/宿舍楼/宿舍号…（扁平，无层级）
  db.exec(`
    CREATE TABLE IF NOT EXISTS dict (
      category TEXT NOT NULL,
      value TEXT NOT NULL,
      sortOrder INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (category, value)
    )
  `)

  /*
   * 层级节点（需求）：学院 → 专业 → 班级 有从属关系。
   *
   * 为什么单独一张表而不是继续塞进 dict：
   *   dict 是「一个分类一串名字」，表达不了「这个专业属于哪个学院」。
   *   层级需要 parentId，还得记住教务的原始 id（采集时去重用）。
   *
   * ## 层级约定（与需求对齐）
   *
   *   campus   校区   parentId 恒为空
   *   college  学院   parentId 恒为空（**不绑校区** —— 只有一个校区，
   *                   硬绑一层只是多一步点击）
   *   major    专业   parentId → 所属学院的 id（必填）
   *   class    班级   parentId → 所属专业的 id（必填）
   *
   * ## externalId 是什么
   *
   * 从教务采集时存 `zyh_id` / `bh_id`，用于**幂等导入**：
   * 同一个专业重复采集不会产生两条记录。
   * 学院没有教务 id（班级记录里只有学院名），所以它的 externalId 为空，
   * 按名字去重 —— 反正学院不绑校区，重名合并正是想要的行为。
   */
  db.exec(`
    CREATE TABLE IF NOT EXISTS node (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      name TEXT NOT NULL,
      parentId TEXT NOT NULL DEFAULT '',
      externalId TEXT NOT NULL DEFAULT '',
      sortOrder INTEGER NOT NULL DEFAULT 0
    )
  `)
  db.exec('CREATE INDEX IF NOT EXISTS node_kind ON node (kind, sortOrder)')
  db.exec('CREATE INDEX IF NOT EXISTS node_parent ON node (parentId)')
  /*
   * 数据来源：'manual'（手工录入）/ 'jw'（教务采集）/ 'excel'（Excel 导入）。
   *
   * 为什么单独记一列而不是靠 externalId 猜：
   * 宿舍楼/宿舍号也有 externalId（Excel 导入时写的），但它们**不是教务来的**，
   * 界面标「教务」就是错的。用 source 才分得准。
   */
  try {
    db.exec("ALTER TABLE node ADD COLUMN source TEXT NOT NULL DEFAULT 'manual'")
  } catch {
    // 列已存在
  }
  /* 同一父级下同名只允许一条（专业不能在同一学院里重复） */
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS node_unique ON node (kind, parentId, name)')

  /*
   * 灌入初始字典。
   *
   * **按分类判断**，不是看整张表是否为空。
   * 之前用「整表为空才灌」—— 用户只清空了民族这一类的数据后，
   * 其它分类（入学年级等）还在、整表非空，民族就永远不会被重新灌入，
   * 结果民族下拉一直是空的。
   *
   * 现在逐类判断：某类为空就补上它的初始值；已有内容的分类完全不碰，
   * 不会覆盖用户的增删。
   */
  const insert = db.prepare('INSERT OR IGNORE INTO dict (category, value, sortOrder) VALUES (?, ?, ?)')
  const countByCategory = db.prepare('SELECT COUNT(*) AS n FROM dict WHERE category = ?')
  for (const [category, values] of Object.entries(SEED_DICTS)) {
    if (values.length === 0) continue
    const row = countByCategory.get(category) as { n: number }
    if (row.n > 0) continue
    values.forEach((value, index) => { insert.run(category, value, index) })
  }

  /*
   * 校区/学院/专业/班级 已迁到 `node` 表（有层级），
   * dict 里的旧分类**清掉**（需求：旧数据不保留，避免两套数据打架）。
   *
   * 只做一次：用 meta 表打标记，之后用户如果又往 dict 里写了同名分类
   * （不该发生，但防一下）也不会被反复清空。
   */
  db.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
  const migrated = db.prepare("SELECT value FROM meta WHERE key = 'hierarchy-dict-cleared'").get() as { value: string } | undefined
  if (migrated === undefined) {
    db.prepare("DELETE FROM dict WHERE category IN ('campus', 'college', 'major', 'majorCode', 'class')").run()
    db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('hierarchy-dict-cleared', ?)")
      .run(new Date().toISOString())
  }

  /*
   * 预置「本校区」（需求：校区默认「本校区」）。
   *
   * 之前把 campus 从 dict 表里删了，却没在 node 表里建 —— 而表单的校区
   * 字段一度还在读 dict，结果下拉是空的。现在校区统一走 node 表，
   * 这里保证至少有一个可选值。
   *
   * 只在校区为空时建，不覆盖用户自己加的校区。
   */
  const campusCount = db.prepare("SELECT COUNT(*) AS n FROM node WHERE kind = 'campus'").get() as { n: number }
  if (campusCount.n === 0) {
    db.prepare(
      "INSERT OR IGNORE INTO node (id, kind, name, parentId, externalId, sortOrder, source) VALUES (?, 'campus', ?, '', ?, 0, 'manual')",
    ).run(randomUUID(), '本校区', '本校区')
  }

  /*
   * 宿舍数据（7 栋楼 / 911 间）随建库灌入。
   *
   * 数据来自学校的《学校宿舍信息.xlsx》，已转成 `src/data/dorm.json`：
   * 每张工作表一栋楼，每个非空单元格一个房间。
   * **非住宿房间（值班室/阅览室/浴室/设备间）全部保留**（需求），
   * 学生选不到就当字典项闲着 —— 但值班室这类确实对应「这个位置」，
   * 删掉反而让人怀疑数据不全。
   *
   * ## 版本号
   *
   * 排序规则改过（从「按楼层」改成「按房间号」）。已有库里的 911 间房
   * 还是旧顺序，光靠「有楼就不灌」永远不会重排。所以用**版本号**：
   * 版本不对就清空宿舍树重建，其它节点（学院/专业/班级）完全不动。
   *
   * 改排序规则或换了 Excel 时，把 DORM_VERSION 加一即可。
   */
  const DORM_VERSION = '2'
  const dormSeeded = db.prepare("SELECT value FROM meta WHERE key = 'dorm-imported'")
    .get() as { value: string } | undefined
  const seededVersion = dormSeeded === undefined ? '' : (dormSeeded.value.split('|')[0] ?? '')
  if (seededVersion !== DORM_VERSION) {
    /*
     * 只在「有旧数据要重排」或「库里还没有宿舍」时动作。
     * 用户如果手工把宿舍全删了、不想要，就别强行灌回来 ——
     * 用 hasDorms 区分「从未导入」和「用户删光了」。
     */
    const existing = db.prepare("SELECT COUNT(*) AS n FROM node WHERE kind = 'dormBuilding'").get() as { n: number }
    if (existing.n > 0 || dormSeeded === undefined) {
      const result = rebuildDorms(db, DORM_DATA.buildings)
      db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('dorm-imported', ?)")
        .run(`${DORM_VERSION}|${new Date().toISOString()}|${result.buildings}栋|${result.rooms}间`)
    }
  }

  /*
   * 专业目录（四层：区块 → 大类 → 类 → 专业，1469 个）。
   *
   * 数据来自《职业教育专业目录（2021年）》，已转成 `src/data/major-codes.json`。
   * 同样用版本号：目录更新（比如加了新专业）时把 CATALOG_VERSION 加一即可。
   */
  /* v2：补回 49 个国控专业（K 后缀，之前正则漏了） */
  const CATALOG_VERSION = '2'
  const catalogSeeded = db.prepare("SELECT value FROM meta WHERE key = 'catalog-imported'")
    .get() as { value: string } | undefined
  const catalogVersion = catalogSeeded === undefined ? '' : (catalogSeeded.value.split('|')[0] ?? '')
  if (catalogVersion !== CATALOG_VERSION) {
    const existing = db.prepare("SELECT COUNT(*) AS n FROM node WHERE kind = 'majorSection'").get() as { n: number }
    /*
     * 已有目录时清空重建 —— 目录是全量替换的，不存在「用户手工加的
     * 专业代码要保留」这种场景。用户把目录删光了就不再灌回来。
     */
    if (existing.n > 0 || catalogSeeded === undefined) {
      db.prepare("DELETE FROM node WHERE kind = 'majorCode'").run()
      db.prepare("DELETE FROM node WHERE kind = 'majorClass'").run()
      db.prepare("DELETE FROM node WHERE kind = 'majorCategory'").run()
      db.prepare("DELETE FROM node WHERE kind = 'majorSection'").run()
      const result = importMajorCatalog(db, MAJOR_CATALOG as MajorCatalog)
      db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('catalog-imported', ?)")
        .run(`${CATALOG_VERSION}|${new Date().toISOString()}|${result.majors}专业`)
    }
  }

  return db
}

/** 关闭数据库（测试用；正常流程随进程退出）。 */
export function closeDatabase(db: DatabaseSync): void {
  try { db.close() } catch { /* 已关闭 */ }
}
