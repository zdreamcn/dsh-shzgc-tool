/**
 * 层级节点：学院 → 专业 → 班级（校区不参与层级）。
 *
 * ## 为什么单独一张表
 *
 * 原来的 `dict(category, value)` 是扁平列表，表达不了「这个专业属于哪个学院」。
 * 层级需要 parentId，还得记住教务的原始 id 用于采集去重，所以单独建表。
 *
 * ## 层级规则（与需求对齐）
 *
 * | kind | 中文 | parentId |
 * |---|---|---|
 * | `campus` | 校区 | 空（只有一个校区，不做层级） |
 * | `college` | 学院 | 空（**不绑校区**） |
 * | `major` | 专业 | 必填 → 所属学院 |
 * | `class` | 班级 | 必填 → 所属专业 |
 *
 * ## 唯一性
 *
 * 同一父级下不允许同名（数据库唯一索引兜底）。
 * 不同学院可以有同名专业 —— 这是真实的（比如两个学院都有「大数据技术」）。
 */
import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'

/**
 * 节点种类。
 *
 * 三棵树共用一张表：
 *   学院树：college → major → class
 *   宿舍树：dormBuilding → dormRoom
 *   专业代码树：majorSection → majorCategory → majorClass → majorCode
 *
 * 复用同一张表而不是各建一张：它们的结构完全一样（名字 + 上级 + 外部 id），
 * 界面联动逻辑也能直接共用。
 *
 * 专业代码树来自《职业教育专业目录（2021年）》：
 *   区块（中职 / 高职专科 / 职业本科）
 *     └─ 大类（61 农林牧渔大类）
 *          └─ 类（6101 农业类）
 *               └─ 专业（610101 种子生产技术）
 * 共 1469 个专业。
 */
export type NodeKind =
  | 'campus' | 'college' | 'major' | 'class'
  | 'dormBuilding' | 'dormRoom'
  | 'majorSection' | 'majorCategory' | 'majorClass' | 'majorCode'

/** 数据来源。 */
export type NodeSource = 'manual' | 'jw' | 'excel' | 'catalog'

/** 一个层级节点。 */
export type Node = {
  id: string
  kind: NodeKind
  name: string
  /** 上级节点 id；campus / college / dormBuilding 为空串。 */
  parentId: string
  /** 外部原始 id（教务的 bhId、Excel 的「楼/房间」），手工录入的为空。 */
  externalId: string
  sortOrder: number
  /** 数据来源，界面据此显示「教务」「Excel」标记。 */
  source: NodeSource
}

/** 每种节点是否需要上级。 */
export function needsParent(kind: NodeKind): boolean {
  return kind === 'major' || kind === 'class' || kind === 'dormRoom'
    || kind === 'majorCategory' || kind === 'majorClass' || kind === 'majorCode'
}

/**
 * 上级节点应该是什么种类（校区/学院/宿舍楼/专业区块为空，表示没有上级）。
 *
 * 专业代码树是四层：
 *   majorSection（区块）→ majorCategory（大类）→ majorClass（类）→ majorCode（专业）
 * 所以 majorCode 的上级是 majorClass，不是 majorCategory。
 */
export function parentKindOf(kind: NodeKind): NodeKind | undefined {
  if (kind === 'major') return 'college'
  if (kind === 'class') return 'major'
  /* 宿舍号挂在宿舍楼下（与「专业挂学院」同构） */
  if (kind === 'dormRoom') return 'dormBuilding'
  if (kind === 'majorCategory') return 'majorSection'
  if (kind === 'majorClass') return 'majorCategory'
  if (kind === 'majorCode') return 'majorClass'
  return undefined
}

function toNode(row: Record<string, unknown>): Node {
  return {
    id: String(row.id ?? ''),
    kind: String(row.kind ?? '') as NodeKind,
    name: String(row.name ?? ''),
    parentId: String(row.parentId ?? ''),
    externalId: String(row.externalId ?? ''),
    sortOrder: Number(row.sortOrder ?? 0),
    source: String(row.source ?? 'manual') as NodeSource,
  }
}

/**
 * 字典的当前数据源（**JSON 文件**，不是数据库）。
 *
 * ## 为什么改成模块级单例
 *
 * 需求：字典数据要跟插件走（重装、换机都能带过去），所以从数据库
 * 搬到了插件目录的 `data/dict.json`。
 *
 * 原来的函数都带 `db: DatabaseSync` 参数。为了不改几十个调用点，
 * 这里保留签名但**忽略 db 参数**，统一从 `dictStore` 读 ——
 * 这样 `index.ts` 里那 5 个调用点一行都不用动。
 *
 * 代价是「隐式依赖全局状态」，对这个规模的插件可以接受；
 * 真正的写入（采集）仍由显式传参的 `applyCollect` 负责。
 */
let dictStore: import('./local-dict-store.ts').DictStore | undefined

/** 设置/替换当前字典数据（启动时调一次；采集后也要更新）。 */
export function setDictStore(store: import('./local-dict-store.ts').DictStore): void {
  dictStore = store
}

/** 取当前字典数据（没设置过就是空）。 */
export function getDictStore(): import('./local-dict-store.ts').DictStore | undefined {
  return dictStore
}

/** 内部用：从 store 里取全部节点行，转成 Node。 */
function storeNodes(): Node[] {
  const data = dictStore?.data
  if (data === undefined) return []
  return data.nodes.map(row => ({
    id: row.id,
    kind: row.kind as NodeKind,
    name: row.name,
    parentId: row.parentId,
    externalId: row.externalId,
    sortOrder: row.sortOrder,
    source: row.source as NodeSource,
  }))
}

/**
 * 列出节点。
 *
 * `_db` 参数保留只是为了不改调用点（见 `dictStore` 的说明），实际不使用。
 *
 * @param kind 限定种类
 * @param parentId 限定上级；`undefined` 表示不限，空串表示「只列没有上级的」
 */
export function listNodes(_db: DatabaseSync, kind?: NodeKind, parentId?: string): Node[] {
  let pool = storeNodes()
  if (kind !== undefined) pool = pool.filter(node => node.kind === kind)
  if (parentId !== undefined) pool = pool.filter(node => node.parentId === parentId)
  return pool.sort((a, b) => (a.sortOrder - b.sortOrder) || a.name.localeCompare(b.name, 'zh-CN'))
}

/** 一次取全部节点，界面初始化用（一次请求拿到整棵树）。 */
export function listAllNodes(_db: DatabaseSync): Node[] {
  return storeNodes().sort((a, b) =>
    (a.kind.localeCompare(b.kind)) || (a.sortOrder - b.sortOrder) || a.name.localeCompare(b.name, 'zh-CN'))
}

/** 按 id 取一个节点。 */
export function getNode(_db: DatabaseSync, id: string): Node | undefined {
  return storeNodes().find(node => node.id === id)
}

/**
 * 新增节点。
 *
 * 校验：
 *   - 名字不能为空
 *   - 需要上级的（专业/班级/宿舍号）必须选上级，且上级种类要对
 *   - 同一父级下不重名（靠唯一索引，这里给出友好错误）
 *
 * `sortOrder` 不传时排到同级最后。
 */
export function addNode(
  db: DatabaseSync,
  input: {
    kind: NodeKind; name: string; parentId?: string; externalId?: string
    sortOrder?: number; source?: NodeSource
  },
): { id: string } | { error: string } {
  const name = input.name.trim()
  if (name === '') return { error: '名称不能为空。' }

  const parentId = (input.parentId ?? '').trim()
  const expected = parentKindOf(input.kind)
  if (expected === undefined) {
    // 校区/学院不挂上级
    if (parentId !== '') return { error: '校区和学院不需要上级。' }
  } else {
    if (parentId === '') {
      return { error: input.kind === 'major' ? '请选择所属学院。' : '请选择所属专业。' }
    }
    const parent = getNode(db, parentId)
    if (parent === undefined) return { error: '上级节点不存在。' }
    if (parent.kind !== expected) {
      return { error: input.kind === 'major' ? '所属学院不正确。' : '所属专业不正确。' }
    }
  }

  // 同一父级下重名直接拒绝（不要等数据库唯一索引抛底层错误）
  const existing = db.prepare('SELECT id FROM node WHERE kind = ? AND parentId = ? AND name = ?')
    .get(input.kind, parentId, name) as { id: string } | undefined
  if (existing !== undefined) return { error: `「${name}」已存在。` }

  const max = db.prepare('SELECT COALESCE(MAX(sortOrder), -1) AS m FROM node WHERE kind = ? AND parentId = ?')
    .get(input.kind, parentId) as { m: number }
  const id = randomUUID()
  /* 传了 sortOrder 就用它（批量导入时按排好的顺序），否则排到最后 */
  const sortOrder = input.sortOrder ?? (max.m + 1)
  db.prepare('INSERT INTO node (id, kind, name, parentId, externalId, sortOrder, source) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(id, input.kind, name, parentId, input.externalId ?? '', sortOrder, input.source ?? 'manual')
  return { id }
}

/**
 * 删除节点。
 *
 * **有下级时拒绝删除** —— 删掉一个学院会连带十几个专业、几十个班级失去归属。
 * 与其级联删除（危险）或留孤儿（更乱），不如让用户先把下级处理掉。
 */
export function removeNode(db: DatabaseSync, id: string): { ok: true } | { error: string } {
  const node = getNode(db, id)
  if (node === undefined) return { error: '节点不存在。' }
  const child = db.prepare('SELECT name FROM node WHERE parentId = ? LIMIT 1').get(id) as { name: string } | undefined
  if (child !== undefined) {
    return { error: `「${node.name}」下还有「${child.name}」等下级，请先删除它们。` }
  }
  db.prepare('DELETE FROM node WHERE id = ?').run(id)
  return { ok: true }
}

/**
 * 采集导入：按 externalId 幂等写入。
 *
 * - 有 externalId 且已存在 → 更新名字（教务改名时能跟上）
 * - 没有 → 新增
 *
 * `sortOrder` 只在**新增**时用；已存在的记录不覆盖顺序，
 * 免得重复导入把用户手工调整过的顺序打乱。
 */
export function upsertNode(
  db: DatabaseSync,
  input: {
    kind: NodeKind; name: string; parentId?: string; externalId?: string
    sortOrder?: number; source?: NodeSource
  },
): { id: string; created: boolean } | { error: string } {
  const name = input.name.trim()
  if (name === '') return { error: '名称不能为空。' }
  const externalId = (input.externalId ?? '').trim()
  const parentId = (input.parentId ?? '').trim()

  if (externalId !== '') {
    const hit = db.prepare('SELECT id FROM node WHERE kind = ? AND externalId = ?')
      .get(input.kind, externalId) as { id: string } | undefined
    if (hit !== undefined) {
      /*
       * 已存在：只更新名字和上级，**不动 sortOrder** ——
       * 用户可能手工调整过顺序，重复导入不该把它打乱。
       */
      db.prepare('UPDATE node SET name = ?, parentId = ? WHERE id = ?').run(name, parentId, hit.id)
      return { id: hit.id, created: false }
    }
  }

  const added = addNode(db, {
    kind: input.kind, name, parentId, externalId,
    sortOrder: input.sortOrder, source: input.source,
  })
  if ('error' in added) {
    /*
     * 同名已存在时不算失败 —— 采集时同一个学院会被多个班级反复提到。
     *
     * **要补上 externalId 和 source**：那条记录可能是用户手工录入的
     *（没有外部 id、来源是 manual），这次采集/导入刚好拿到了它的
     * 外部标识，应该挂上去；否则下次还会走这条分支，永远认领不上，
     * 界面也一直显示「手工录入」。
     */
    const existing = db.prepare('SELECT id, externalId, source FROM node WHERE kind = ? AND parentId = ? AND name = ?')
      .get(input.kind, parentId, name) as { id: string; externalId: string; source: string } | undefined
    if (existing !== undefined) {
      if (externalId !== '' && existing.externalId === '') {
        db.prepare('UPDATE node SET externalId = ? WHERE id = ?').run(externalId, existing.id)
      }
      /*
       * 来源只在原记录是 manual 时改写 —— 不覆盖已经标了 jw/excel 的记录，
       * 免得「教务采集」把 Excel 导入的宿舍改标成教务。
       */
      if (input.source !== undefined && input.source !== 'manual' && existing.source === 'manual') {
        db.prepare('UPDATE node SET source = ? WHERE id = ?').run(input.source, existing.id)
      }
      return { id: existing.id, created: false }
    }
    return added
  }
  return { id: added.id, created: true }
}

/** 统计各层级节点数，界面显示用。 */
export function nodeCounts(_db: DatabaseSync): Record<NodeKind, number> {
  const out: Record<NodeKind, number> = {
    campus: 0, college: 0, major: 0, class: 0,
    dormBuilding: 0, dormRoom: 0,
    majorSection: 0, majorCategory: 0, majorClass: 0, majorCode: 0,
  }
  for (const node of storeNodes()) {
    if (node.kind in out) out[node.kind] += 1
  }
  return out
}

/**
 * 房间号排序键（需求：按数字排，`101 102 103…` 而不是按楼层 `101 201 301…`）。
 *
 * 房间名有三种形态：
 *
 * | 形态 | 例子 | 排序 |
 * |---|---|---|
 * | 纯编号 | `101室` / `101` | 按数字 |
 * | 编号 + 说明 | `102室（已改浴室）` `109室（套间8人）` | **提取编号**，排在原位 |
 * | 只有楼层 + 用途 | `1楼设备间` `2楼阅览室` | 无编号，**统一放该楼最后**（需求选 A） |
 *
 * 返回 `[组, 编号, 楼层, 名字]`：组 0 = 有编号的，组 1 = 无编号的。
 * 用一个比较函数统一处理，避免两段排序拼起来出错。
 */
function roomSortKey(name: string): [number, number, number, string] {
  // 编号 + 说明：102室（已改浴室） / 109室(辅导员值班室) / 101（浴室）
  const matched = /^(\d+)(?:室)?\s*[（(]/.exec(name)
  let numberText: string | undefined
  if (matched !== null) numberText = matched[1]
  // 纯编号：101室 / 101
  if (numberText === undefined) {
    const plain = /^(\d+)(?:室)?$/.exec(name)
    if (plain !== null) numberText = plain[1]
  }
  if (numberText !== undefined && numberText !== '') {
    return [0, Number.parseInt(numberText, 10), 0, name]
  }
  /*
   * 无编号的「N楼xx」：按楼层号排，但整组排在有编号房间之后
   *（需求：放在该楼最后）。
   */
  const floor = /^(\d+)楼/.exec(name)
  const floorNumber = floor === null ? 0 : Number.parseInt(floor[1]!, 10)
  return [1, 0, floorNumber, name]
}

/** 按上面的规则给房间排序（不改原数组）。 */
export function sortRooms(rooms: readonly string[]): string[] {
  return [...rooms].sort((a, b) => {
    const ka = roomSortKey(a)
    const kb = roomSortKey(b)
    if (ka[0] !== kb[0]) return ka[0] - kb[0]      // 有编号的在前
    if (ka[1] !== kb[1]) return ka[1] - kb[1]      // 编号
    if (ka[2] !== kb[2]) return ka[2] - kb[2]      // 楼层（无编号时才有意义）
    return ka[3].localeCompare(kb[3], 'zh-CN')     // 兜底：按名字
  })
}

/**
 * 导入宿舍数据（宿舍楼 → 宿舍号）。
 *
 * 数据来自学校的《学校宿舍信息.xlsx》：每张工作表是一栋楼，
 * 每个非空单元格是一个房间（含值班室、阅览室这类非住宿房间 ——
 * 需求要求全部保留，学生选不到就当字典项闲着）。
 *
 * **房间按编号数字排序**（需求）：Excel 里按楼层分列
 *（101/201/301/401），直接导入会变成 `101 201 301 401 102 202…`，
 * 找房间很别扭。这里重排成 `101 102 103 … 201 202 …`。
 *
 * 幂等：按 externalId 匹配。宿舍楼用楼名，房间用「楼名/房间号」。
 * 重复导入不会产生重复节点。
 */
export function importDorms(
  db: DatabaseSync,
  buildings: { name: string; rooms: string[] }[],
): { buildings: number; rooms: number } {
  let buildingCount = 0
  let roomCount = 0
  for (const building of buildings) {
    const buildingName = building.name.trim()
    if (buildingName === '') continue
    const parent = upsertNode(db, {
      kind: 'dormBuilding', name: buildingName, externalId: buildingName, source: 'excel',
    })
    if ('error' in parent) continue
    buildingCount += 1
    /* 按编号数字排序后写入，sortOrder 即排序后的下标 */
    const ordered = sortRooms(building.rooms.filter(room => room.trim() !== ''))
    for (const [index, room] of ordered.entries()) {
      const roomName = room.trim()
      const result = upsertNode(db, {
        kind: 'dormRoom',
        name: roomName,
        parentId: parent.id,
        /* 房间号只在楼内唯一，所以要拼上楼名 */
        externalId: `${buildingName}/${roomName}`,
        sortOrder: index,
        source: 'excel',
      })
      if ('error' in result) continue
      roomCount += 1
    }
  }
  return { buildings: buildingCount, rooms: roomCount }
}

/** 宿舍数据是否已导入过。 */
export function hasDorms(db: DatabaseSync): boolean {
  const row = db.prepare("SELECT COUNT(*) AS n FROM node WHERE kind = 'dormBuilding'").get() as { n: number }
  return row.n > 0
}

/**
 * 清空并重建宿舍树（按最新排序规则）。
 *
 * 用途：排序规则变了、或 Excel 数据更新了，需要整体重来。
 * 只动宿舍两种 kind，**不碰学院树**。
 */
export function rebuildDorms(
  db: DatabaseSync,
  buildings: { name: string; rooms: string[] }[],
): { buildings: number; rooms: number } {
  /* 先删房间再删楼（有下级时 removeNode 会拒绝，所以直接删表更稳妥） */
  db.prepare("DELETE FROM node WHERE kind = 'dormRoom'").run()
  db.prepare("DELETE FROM node WHERE kind = 'dormBuilding'").run()
  return importDorms(db, buildings)
}

/** 专业目录的数据形状（与 `src/data/major-codes.json` 对应）。 */
export type MajorCatalog = {
  sections: {
    name: string
    categories: {
      name: string
      classes: { name: string; majors: { code: string; name: string }[] }[]
    }[]
  }[]
}

/**
 * 导入专业目录（四层：区块 → 大类 → 类 → 专业）。
 *
 * 数据来自《职业教育专业目录（2021年）》：3 个区块 / 19 大类 / 1469 个专业。
 *
 * externalId 的取法：
 *   - 区块：区块名（中职 / 高职专科 / 职业本科）
 *   - 大类：`区块名/大类名`（同一大类在三个区块里都出现，要拼区块名才唯一）
 *   - 类：`大类名/类名`
 *   - 专业：**专业代码**（6 位数字，全国唯一，最可靠）
 *
 * 幂等：重复导入不会重复建节点。
 */
export function importMajorCatalog(
  db: DatabaseSync,
  catalog: MajorCatalog,
): { sections: number; categories: number; classes: number; majors: number } {
  const counts = { sections: 0, categories: 0, classes: 0, majors: 0 }

  for (const section of catalog.sections) {
    const sectionResult = upsertNode(db, {
      kind: 'majorSection', name: section.name, externalId: section.name, source: 'catalog',
    })
    if ('error' in sectionResult) continue
    counts.sections += 1

    for (const category of section.categories) {
      const categoryResult = upsertNode(db, {
        kind: 'majorCategory',
        name: category.name,
        parentId: sectionResult.id,
        externalId: `${section.name}/${category.name}`,
        source: 'catalog',
      })
      if ('error' in categoryResult) continue
      counts.categories += 1

      for (const subClass of category.classes) {
        const classResult = upsertNode(db, {
          kind: 'majorClass',
          name: subClass.name,
          parentId: categoryResult.id,
          externalId: `${category.name}/${subClass.name}`,
          source: 'catalog',
        })
        if ('error' in classResult) continue
        counts.classes += 1

        for (const major of subClass.majors) {
          const majorResult = upsertNode(db, {
            kind: 'majorCode',
            /* 显示成「610101 种子生产技术」，代码和名字都要看到 */
            name: `${major.code} ${major.name}`,
            parentId: classResult.id,
            externalId: major.code,
            source: 'catalog',
          })
          if ('error' in majorResult) continue
          counts.majors += 1
        }
      }
    }
  }

  return counts
}

/** 专业目录是否已导入过。 */
export function hasMajorCatalog(db: DatabaseSync): boolean {
  const row = db.prepare("SELECT COUNT(*) AS n FROM node WHERE kind = 'majorSection'").get() as { n: number }
  return row.n > 0
}

/**
 * 教务专业名 → 目录专业名的**受控同义词表**。
 *
 * 只放经确认的、一对一的差异，**不做任何模糊猜测**。
 *
 * 为什么不搞「自动补『技术』」这类规则：
 *   补字很容易补错 ——「机电一体化」补「技术」对了，
 *   但「电子商务」补「技术」就成了「电子商务技术」，那是另一个专业。
 *   宁可漏，不可错：匹配不上就让用户手动选，一眼能看出来。
 *
 * 目前只有一条（实测 51 个采集专业里唯一对不上的）：
 *   教务「机电一体化(五)」 → 目录「机电一体化技术」
 *   五年制的机电一体化，目录里对应的就是「机电一体化技术」。
 */
const MAJOR_ALIASES: Record<string, string> = {
  机电一体化: '机电一体化技术',
}

/**
 * 按专业名查专业代码（A+B 混合里的「B：自动匹配」）。
 *
 * ## 匹配顺序
 *
 * 1. 在**高职专科**里找完全同名的
 * 2. 高职专科里找**去掉括号后缀**后同名的
 * 3. 都没中 → 查**同义词表**，把教务的叫法换成目录的叫法再试一遍
 * 4. 仍然没有 → 到**职业本科**里按同样的步骤再找一遍
 *
 * ## 为什么是这个顺序
 *
 * 学校是高职，高职专科的代码最准，所以优先。
 * 但有些专业只在职业本科目录里（实测「学前教育」就是 ——
 * 高职专科有 570102K，职业本科有 370101，2021 版目录两者都有；
 * 若某一版只收了本科，也能兜住），不兜底会白白匹配不上。
 *
 * **不去中职找**：中职是另一个学制，把中职代码填给高职学生是错的。
 *
 * 返回「610101 种子生产技术」这种串（与下拉选项的显示一致），
 * 匹配不上返回空串，让用户手动选。
 */
export function matchMajorCode(_db: DatabaseSync, majorName: string): string {
  const target = majorName.trim()
  if (target === '') return ''

  /**
   * 取某个区块下所有专业节点名。
   *
   * 四层的父子关系现在在内存里（`dictStore`），不用递归 SQL ——
   * 直接按 parentId 往下走一层，比查库快也更简单。
   */
  const codesIn = (sectionName: string): string[] => {
    const all = storeNodes()
    const section = all.find(node => node.kind === 'majorSection' && node.name === sectionName)
    if (section === undefined) return []
    /* 区块 → 大类 → 类 → 专业 */
    const categoryIds = new Set(all.filter(n => n.kind === 'majorCategory' && n.parentId === section.id).map(n => n.id))
    const classIds = new Set(all.filter(n => n.kind === 'majorClass' && categoryIds.has(n.parentId)).map(n => n.id))
    return all.filter(n => n.kind === 'majorCode' && classIds.has(n.parentId)).map(n => n.name)
  }

  const strip = (text: string): string => text.replace(/[（(][^）)]*[）)]/g, '').trim()
  /* 专业节点名是「610101 种子生产技术」或「570102K 学前教育」，比对时只看名字 */
  const nameOf = (nodeName: string): string => nodeName.replace(/^\d{6}[A-Z]*\s+/, '')

  const stripped = strip(target)
  /* 同义词表按「去括号后的名字」查，所以「机电一体化(五)」和「机电一体化」都能命中 */
  const alias = MAJOR_ALIASES[stripped] ?? MAJOR_ALIASES[target]
  /* 依次尝试的候选名：原名 → 去括号 → 同义词 */
  const candidates = [target, stripped, alias].filter((v): v is string => v !== undefined && v !== '')

  /* 高职专科优先，职业本科兜底 */
  for (const scope of ['高职专科', '职业本科']) {
    const pool = codesIn(scope)
    for (const candidate of candidates) {
      const hit = pool.find(name => nameOf(name) === candidate)
      if (hit !== undefined) return hit
    }
  }

  return ''
}
