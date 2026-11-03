/**
 * 宿舍字典：宿舍楼 → 宿舍号 两级联动（需求）。
 *
 * ## 数据来源
 *
 * 学校的《学校宿舍信息.xlsx》：每张工作表一栋楼，每个非空单元格一个房间。
 * 已转成 `src/data/dorm.json`（7 栋楼 / 911 间），随首次建库灌入。
 *
 * ## 两个刻意的决定
 *
 * 1. **非住宿房间全部保留**（需求选 A）
 *    值班室、阅览室、浴室、设备间这些不是住人的，但删掉会让人
 *    怀疑数据不全 —— 它们是真实存在的房间。
 *
 * 2. **复用 node 表，不新建表**
 *    宿舍楼/宿舍号 与 学院/专业 结构完全同构（名字 + 上级 + 外部 id），
 *    共用一张表意味着界面联动逻辑、幂等导入、删除保护全都直接复用。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const t = (m: string): void => { console.log(`✓ ${m}`) }
const read = (p: string): string =>
  readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8')
const readJson = (p: string): unknown =>
  JSON.parse(readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8')) as unknown

// ① 数据文件本身
const dorm = readJson('data/dorm.json') as { buildings: { name: string; rooms: string[] }[] }
assert.ok(Array.isArray(dorm.buildings), 'dorm.json 要有 buildings')
assert.equal(dorm.buildings.length, 7, '7 栋楼')
const roomTotal = dorm.buildings.reduce((n, b) => n + b.rooms.length, 0)
assert.equal(roomTotal, 911, '911 间房')
assert.ok(dorm.buildings.some(b => b.name === '教师发展中心'), '教师发展中心也算宿舍楼（需求）')
t(`数据：${dorm.buildings.length} 栋楼、${roomTotal} 间房，含教师发展中心`)

// ② 非住宿房间保留
const allRooms = dorm.buildings.flatMap(b => b.rooms)
assert.ok(allRooms.some(r => r.includes('值班室')), '值班室要保留')
assert.ok(allRooms.some(r => r.includes('阅览室')), '阅览室要保留')
assert.ok(allRooms.some(r => r.includes('浴室')), '已改浴室要保留')
assert.ok(allRooms.some(r => r.includes('设备间')), '设备间要保留')
t('完整性：非住宿房间全部保留（需求选 A）')

// ③ 层级挂在 node 表上
const nodes = read('local-nodes.ts')
assert.match(nodes, /\| 'dormBuilding' \| 'dormRoom'/, '宿舍两种 kind 并入 NodeKind')
assert.match(nodes, /if \(kind === 'dormRoom'\) return 'dormBuilding'/, '宿舍号挂在宿舍楼下')
assert.match(nodes, /kind === 'dormRoom'/, '宿舍号需要上级')
t('层级模型：宿舍楼 → 宿舍号，复用 node 表（与学院树同构）')

// ④ 幂等导入
assert.match(nodes, /export function importDorms/, '要有宿舍导入函数')
assert.match(nodes, /externalId: `\$\{buildingName\}\/\$\{roomName\}`/, '房间外部 id 拼上楼名（房间号只在楼内唯一）')
assert.match(nodes, /upsertNode/, '用 upsert 保证幂等')
t('导入：按外部 id 幂等，房间号拼楼名避免跨楼冲突')

/*
 * ⑤ 宿舍的内置位置变过：字典从数据库搬到 data/dict.json 之后，
 * 宿舍楼/宿舍号是在 local-dict-store.ts 的 buildSeed 里生成的
 *（从 src/data/dorm.json 读），不再由 local-db.ts 灌进 node 表。
 */
const dictStore = read('local-dict-store.ts')
const manager = read('client/DictManager.tsx')
assert.match(dictStore, /DORM_DATA/, '要引入宿舍数据')
assert.match(dictStore, /kind: 'dormBuilding'/, '要生成宿舍楼节点')
assert.match(dictStore, /kind: 'dormRoom'/, '要生成宿舍号节点')
assert.match(dictStore, /sortRooms\(/, '房间要按编号排序')
t('初始化：从内置 dorm.json 生成宿舍楼/宿舍号（按房间号排序）')

// ⑥ 来源标记要准，不能靠 externalId 猜
assert.match(manager, /node\.source === 'jw'/, '教务来源标「教务」')
assert.match(manager, /node\.source === 'excel'/, 'Excel 来源标「Excel」')
assert.doesNotMatch(manager, /node\.externalId !== '' && <span className="dcu-dict-ext" title="来自教务系统">/,
  '不能再用 externalId 非空来判教务 —— 宿舍也有 externalId 但来自 Excel')
t('来源：教务标「教务」、宿舍标「Excel」，不再混淆')

// ⑦ 表单字段接 node 源
const schema = read('local-student-schema.ts')
assert.match(schema, /key: 'dormBuilding'.*nodeKind: 'dormBuilding'/, '宿舍楼字段用 node 源')
assert.match(schema, /key: 'dormRoom'.*nodeKind: 'dormRoom'.*dependsOn: 'dormBuilding'/, '宿舍号依赖宿舍楼')
assert.match(schema, /key: 'college'.*nodeKind: 'college'/, '学院也改成 node 源')
assert.match(schema, /key: 'className'.*nodeKind: 'class'.*dependsOn: 'major'/, '班级依赖专业')
t('表单：宿舍楼/宿舍号、学院/专业/班级都走 node 层级源')

// ⑦ 界面联动
const form = read('client/StudentFormPanel.tsx')
assert.match(form, /const fieldOptions = \(field: StudentFieldDef\): string\[\]/, '要有选项计算')
assert.match(form, /node\.parentId === parent\.id/, '按上级 id 过滤下级')
assert.match(form, /const DEPENDENTS_OF = new Map/, '要有上级→下级索引')
assert.match(form, /for \(const child of DEPENDENTS_OF\.get\(field\.key\) \?\? \[\]\) onChange\(child, ''\)/,
  '换上级要清空下级，避免残留不匹配')
t('联动：选宿舍楼后只列该楼房间；换楼自动清空已选房间')

// ⑧ 字典管理界面把它当层级
assert.match(manager, /\{ type: 'node', key: 'dormBuilding', label: '宿舍楼' \}/, '宿舍楼在层级导航里')
assert.match(manager, /\{ type: 'node', key: 'dormRoom', label: '宿舍号' \}/, '宿舍号在层级导航里')
assert.match(manager, /dormRoom: 'dormBuilding'/, '宿舍号的上级是宿舍楼')
t('字典管理：宿舍楼/宿舍号 按层级展示，加房间要先选楼')

// ⑨ 房间按编号数字排序（需求）
assert.match(nodes, /export function sortRooms/, '要有排序函数')
assert.match(nodes, /if \(ka\[1\] !== kb\[1\]\) return ka\[1\] - kb\[1\]/, '按编号数字比较，不是按楼层')
assert.match(nodes, /唯一放该楼最后|放该楼最后|组 1 = 无编号的/, '无编号的房间放最后')
assert.match(nodes, /const ordered = sortRooms/, '导入时按排好的顺序写 sortOrder')
t('排序：按房间号数字排（101→102→103…），无编号的放最后')

console.log('\n✓ 宿舍字典：7 栋楼 911 间，楼→号 联动正确')
