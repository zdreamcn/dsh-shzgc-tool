/**
 * 字典仓库：**JSON 文件是唯一真相**，数据库不再存字典。
 *
 * ## 为什么从数据库改成文件
 *
 * 需求：字典要跟插件走（重装插件、换电脑都能带过去）。
 * 数据库在 `C:\shzgczyjsxy_tool\`，换机器就丢了；文件在插件目录里，
 * 拷走插件就带走了字典。
 *
 * 学生数据仍在数据库（会不断增长、还带照片，不适合塞进插件包）。
 *
 * ## 数据从哪来
 *
 * 首次启动（没有 dict.json）时用**内置数据**生成：
 *   - 专业代码四层（`src/data/major-codes.json`）
 *   - 宿舍楼/宿舍号（`src/data/dorm.json`）
 *   - 民族/入学年级（`SEED_DICTS`）
 *
 * 学院/专业/班级/校区**一开始是空的** —— 那要靠「从教务采集」。
 *
 * ## 老库迁移
 *
 * 之前字典存在 `node`/`dict` 表里。首次启动时如果文件不存在、
 * 而数据库里有字典，就把数据库那份搬过来（不丢用户已经采集的数据）。
 */
import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import {
  DICT_FILE_VERSION, dictFilePath, readDictFile, writeDictFile,
  type DictFile, type DictNodeRow, type DictLocation,
} from './local-dict-file.ts'
import { SEED_DICTS } from './local-student-schema.ts'
import DORM_DATA from './data/dorm.json' with { type: 'json' }
import MAJOR_CATALOG from './data/major-codes.json' with { type: 'json' }
import SCHOOL_TREE from './data/school-tree.json' with { type: 'json' }

/** 学校树（校区/学院/专业/班级）的结构。 */
type SchoolTree = {
  campuses: string[]
  colleges: { name: string; majors: { name: string; classes: string[] }[] }[]
}

/** 专业目录的原始结构。 */
type Catalog = {
  sections: {
    name: string
    categories: {
      name: string
      classes: { name: string; majors: { code: string; name: string }[] }[]
    }[]
  }[]
}

/** 内存里的字典（一次加载、改完整体回写）。 */
export type DictStore = {
  location: DictLocation
  data: DictFile
  /** 这份数据是从哪来的，界面可以显示。 */
  origin: 'file' | 'seeded' | 'migrated'
}

function newNode(
  kind: string, name: string, parentId: string,
  externalId: string, sortOrder: number, source: string,
): DictNodeRow {
  return { id: randomUUID(), kind, name, parentId, externalId, sortOrder, source }
}

/**
 * 用内置数据生成初始字典。
 *
 * ## 内置了什么
 *
 * | 数据 | 来源 | 为什么内置 |
 * |---|---|---|
 * | 校区/学院/专业/班级 | `school-tree.json` | 别人装插件后**直接就有**，不用自己采集 |
 * | 专业代码四层 | `major-codes.json` | 国标目录，全体一样 |
 * | 宿舍楼/宿舍号 | `dorm.json` | 学校实际宿舍，全体一样 |
 * | 民族/入学年级 | `SEED_DICTS` | 固定清单 |
 *
 * ## 为什么学院/专业/班级也内置
 *
 * 原来这几项要靠「从教务采集」才有，别人装了插件一片空白。
 * 同一学校的基础数据是相同的，做成「出厂快照」更合理 ——
 * 之后教务有变化，用户再点采集更新。
 */
function buildSeed(): DictFile {
  const nodes: DictNodeRow[] = []

  /*
   * ① 校区 / 学院 / 专业 / 班级：来自内置的学校树。
   *
   * 这是**出厂快照**，不是实时数据。教务后续调整（新增班级、撤销专业）
   * 由用户点「从教务采集」来更新 —— 采集会以教务为准覆盖这几项。
   */
  const tree = SCHOOL_TREE as SchoolTree
  for (const [ci, campusName] of tree.campuses.entries()) {
    nodes.push(newNode('campus', campusName, '', campusName, ci, 'manual'))
  }
  for (const [gi, college] of tree.colleges.entries()) {
    const collegeId = randomUUID()
    nodes.push({
      id: collegeId, kind: 'college', name: college.name,
      parentId: '', externalId: college.name, sortOrder: gi, source: 'jw',
    })
    for (const [mi, major] of college.majors.entries()) {
      const majorId = randomUUID()
      const majorKey = `${college.name}/${major.name}`
      nodes.push({
        id: majorId, kind: 'major', name: major.name,
        parentId: collegeId, externalId: majorKey, sortOrder: mi, source: 'jw',
      })
      for (const [ki, className] of major.classes.entries()) {
        nodes.push({
          id: randomUUID(), kind: 'class', name: className,
          parentId: majorId, externalId: `${majorKey}/${className}`, sortOrder: ki, source: 'jw',
        })
      }
    }
  }

  /* ② 专业代码四层：区块 → 大类 → 类 → 专业 */
  const catalog = MAJOR_CATALOG as Catalog
  for (const [si, section] of catalog.sections.entries()) {
    const sectionId = newNode('majorSection', section.name, '', section.name, si, 'catalog').id
    nodes.push({ id: sectionId, kind: 'majorSection', name: section.name, parentId: '', externalId: section.name, sortOrder: si, source: 'catalog' })
    for (const [ci, category] of section.categories.entries()) {
      const categoryId = newNode('majorCategory', category.name, sectionId, `${section.name}/${category.name}`, ci, 'catalog').id
      nodes.push({ id: categoryId, kind: 'majorCategory', name: category.name, parentId: sectionId, externalId: `${section.name}/${category.name}`, sortOrder: ci, source: 'catalog' })
      for (const [ki, subClass] of category.classes.entries()) {
        const classId = newNode('majorClass', subClass.name, categoryId, `${category.name}/${subClass.name}`, ki, 'catalog').id
        nodes.push({ id: classId, kind: 'majorClass', name: subClass.name, parentId: categoryId, externalId: `${category.name}/${subClass.name}`, sortOrder: ki, source: 'catalog' })
        for (const [mi, major] of subClass.majors.entries()) {
          nodes.push({
            id: randomUUID(), kind: 'majorCode',
            name: `${major.code} ${major.name}`,
            parentId: classId, externalId: major.code, sortOrder: mi, source: 'catalog',
          })
        }
      }
    }
  }

  /* ③ 宿舍楼 → 宿舍号（房间按编号排序，需求） */
  for (const [bi, building] of DORM_DATA.buildings.entries()) {
    const buildingId = randomUUID()
    nodes.push({ id: buildingId, kind: 'dormBuilding', name: building.name, parentId: '', externalId: building.name, sortOrder: bi, source: 'excel' })
    for (const [ri, room] of sortRooms(building.rooms).entries()) {
      nodes.push({
        id: randomUUID(), kind: 'dormRoom', name: room,
        parentId: buildingId, externalId: `${building.name}/${room}`, sortOrder: ri, source: 'excel',
      })
    }
  }

  /*
   * ④ 扁平字典：民族、入学年级。
   *
   * `SEED_DICTS` 里还留着 campus/college/major/class 等空数组 ——
   * 那些是层级字典，已经走 node 表了，写进文件只会留下一堆空分类。
   */
  const dicts: Record<string, string[]> = {}
  for (const [category, values] of Object.entries(SEED_DICTS)) {
    if (values.length === 0) continue
    dicts[category] = [...values]
  }

  const now = new Date().toISOString()
  return { version: DICT_FILE_VERSION, updatedAt: now, seededAt: now, nodes, dicts }
}

/**
 * 房间号排序（与 local-nodes.ts 的规则一致）。
 *
 * 编号+说明的（`102室（已改浴室）`）提取编号排在原位；
 * 没有编号的（`1楼设备间`）放该楼最后。
 */
function sortRooms(rooms: readonly string[]): string[] {
  const key = (name: string): [number, number, number, string] => {
    const matched = /^(\d+)(?:室)?\s*[（(]/.exec(name)
    let numberText: string | undefined
    if (matched !== null) numberText = matched[1]
    if (numberText === undefined) {
      const plain = /^(\d+)(?:室)?$/.exec(name)
      if (plain !== null) numberText = plain[1]
    }
    if (numberText !== undefined && numberText !== '') {
      return [0, Number.parseInt(numberText, 10), 0, name]
    }
    const floor = /^(\d+)楼/.exec(name)
    return [1, 0, floor === null ? 0 : Number.parseInt(floor[1]!, 10), name]
  }
  return [...rooms].sort((a, b) => {
    const ka = key(a)
    const kb = key(b)
    if (ka[0] !== kb[0]) return ka[0] - kb[0]
    if (ka[1] !== kb[1]) return ka[1] - kb[1]
    if (ka[2] !== kb[2]) return ka[2] - kb[2]
    return ka[3].localeCompare(kb[3], 'zh-CN')
  })
}

/**
 * 从旧数据库搬迁字典（一次性）。
 *
 * 之前字典在 `node`/`dict` 表里。如果文件还没有、库里却有数据，
 * 说明是老版本升级上来的 —— 把库里那份搬过来，
 * 用户已经采集的学院/专业/班级不会白采。
 */
function migrateFromDb(db: DatabaseSync): DictFile | undefined {
  /*
   * 表可能已经被删了（字典搬到文件之后，openDatabase 会 DROP 掉旧的
   * node/dict 表）。先确认表存在，不然 prepare 会直接抛错。
   */
  const hasNode = db.prepare(
    "SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name='node'",
  ).get() as { n: number }
  if (hasNode.n === 0) return undefined

  const row = db.prepare('SELECT COUNT(*) AS n FROM node').get() as { n: number } | undefined
  if (row === undefined || row.n === 0) return undefined

  const rows = db.prepare(
    'SELECT id, kind, name, parentId, externalId, sortOrder, source FROM node ORDER BY kind, sortOrder',
  ).all() as DictNodeRow[]
  if (rows.length === 0) return undefined

  const dicts: Record<string, string[]> = {}
  /* dict 表也可能已被删掉，先确认存在 */
  const hasDict = db.prepare(
    "SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name='dict'",
  ).get() as { n: number }
  const dictRows = hasDict.n === 0 ? [] : db.prepare(
    'SELECT category, value FROM dict ORDER BY category, sortOrder',
  ).all() as { category: string; value: string }[]
  for (const item of dictRows) {
    (dicts[item.category] ??= []).push(item.value)
  }
  /* 库里的民族/入学年级可能是空的，用内置补齐 */
  for (const [category, values] of Object.entries(SEED_DICTS)) {
    if ((dicts[category] ?? []).length === 0 && values.length > 0) dicts[category] = [...values]
  }

  const now = new Date().toISOString()
  return { version: DICT_FILE_VERSION, updatedAt: now, nodes: rows, dicts }
}

/**
 * 加载字典。优先级：
 *   1. 已有的 dict.json（跟插件走的那份）
 *   2. 从旧数据库迁移（老版本升级）
 *   3. 用内置数据生成
 *
 * 2 和 3 都会立刻落盘，下次直接读文件。
 */
export function loadDictStore(db: DatabaseSync): DictStore {
  const location = dictFilePath()
  const existing = readDictFile(location.file)
  if (existing !== undefined) {
    return { location, data: existing, origin: 'file' }
  }

  const migrated = migrateFromDb(db)
  if (migrated !== undefined) {
    writeDictFile(location.file, migrated)
    return { location, data: migrated, origin: 'migrated' }
  }

  const seeded = buildSeed()
  writeDictFile(location.file, seeded)
  return { location, data: seeded, origin: 'seeded' }
}

/** 把改动写回文件。 */
export function saveDictStore(store: DictStore): void {
  store.data.updatedAt = new Date().toISOString()
  writeDictFile(store.location.file, store.data)
}
