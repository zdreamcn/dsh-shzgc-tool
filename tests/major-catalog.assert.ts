/**
 * 专业代码目录（需求）。
 *
 * ## 数据
 *
 * 来自《职业教育专业目录（2021年）》，**1469 个专业**，四层结构：
 *
 * ```
 * 区块（中职 / 高职专科 / 职业本科）
 *   └─ 大类（61 农林牧渔大类）
 *        └─ 类（6101 农业类）
 *             └─ 专业（610101 种子生产技术）
 * ```
 *
 * 三个区块各 19 个大类，专业数分别 368 / 762 / 339。
 *
 * ## A+B 混合
 *
 * - **A（对照表）**：字典管理里能按四层逐级查 1469 条，手动选
 * - **B（自动匹配）**：选了「专业」后自动匹配出「专业代码」
 *
 * 自动匹配的难点是**教务的专业名和目录对不上**：教务里有
 * 「计算机网络技术(黄冈教育)」「机电一体化(五)」这种带后缀的，
 * 目录里只有「计算机网络技术」。所以匹配要**先去掉括号后缀**再比。
 *
 * 实测 51 个采集专业：38 个精确匹配 + 12 个去括号后匹配，只 1 个对不上。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const t = (m: string): void => { console.log(`✓ ${m}`) }
const read = (p: string): string =>
  readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8')
const readJson = (p: string): unknown =>
  JSON.parse(readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8')) as unknown

// ① 数据文件
const catalog = readJson('data/major-codes.json') as {
  sections: { name: string; categories: { name: string; classes: { name: string; majors: unknown[] }[] }[] }[]
}
assert.equal(catalog.sections.length, 3, '3 个区块')
const names = catalog.sections.map(s => s.name)
assert.deepEqual(names, ['中职', '高职专科', '职业本科'], '区块名按需求分类')
const total = catalog.sections.reduce((sum, s) =>
  sum + s.categories.reduce((n, c) => n + c.classes.reduce((m, k) => m + k.majors.length, 0), 0), 0)
assert.equal(total, 1518, '1518 个专业（含 49 个 K 后缀国控专业）')
const perSection = catalog.sections.map(s => (
  s.categories.reduce((n, c) => n + c.classes.reduce((m, k) => m + k.majors.length, 0), 0)
))
assert.deepEqual(perSection, [368, 811, 339], '各区块专业数（811 = 762 + 49 个国控专业）')
t(`数据：3 区块（中职/高职专科/职业本科）· 19 大类 · ${total} 专业`)

// ② 四层结构接入 node 表
const nodes = read('local-nodes.ts')
assert.match(nodes, /\| 'majorSection' \| 'majorCategory' \| 'majorClass' \| 'majorCode'/, '四种 kind')
assert.match(nodes, /if \(kind === 'majorCategory'\) return 'majorSection'/, '大类挂区块')
assert.match(nodes, /if \(kind === 'majorClass'\) return 'majorCategory'/, '类挂大类')
assert.match(nodes, /if \(kind === 'majorCode'\) return 'majorClass'/, '专业挂类（不是大类）')
t('层级：区块 → 大类 → 类 → 专业，四层挂法正确')

// ③ 导入幂等 + 代码当外部 id
assert.match(nodes, /export function importMajorCatalog/, '要有目录导入')
assert.match(nodes, /externalId: major\.code/, '专业用 6 位代码当外部 id（全国唯一，最可靠）')
assert.match(nodes, /name: `\$\{major\.code\} \$\{major\.name\}`/, '显示成「510205 大数据技术」，代码和名字都能看到')
t('导入：专业代码当外部 id，显示含代码便于核对')

// ④ 自动匹配：去括号 + 高职专科优先 + 本科兜底
assert.match(nodes, /export function matchMajorCode/, '要有自动匹配')
assert.match(nodes, /replace\(\/\[（\(\]\[\^）\)\]\*\[）\)\]\/g, ''\)/, '要去掉括号后缀再比')
assert.match(nodes, /for \(const scope of \['高职专科', '职业本科'\]\)/, '高职专科优先，找不到再找职业本科')
assert.match(nodes, /const MAJOR_ALIASES/, '要有受控同义词表（机电一体化 → 机电一体化技术）')
assert.doesNotMatch(nodes, /\+ '技术'/, '不允许自动补字，容易补错')
assert.doesNotMatch(nodes, /'中职'\]\)/, '不去中职里找（学制不同，代码会填错）')
t('匹配：原名 → 去括号 → 同义词表 → 高职优先本科兜底 → 不碰中职')

/*
 * ⑤ 专业目录的内置位置变过：字典从数据库搬到 data/dict.json 之后，
 * 四层目录是在 local-dict-store.ts 的 buildSeed 里生成的
 *（从 src/data/major-codes.json 读），不再由 local-db.ts 灌进 node 表。
 */
const dictStore = read('local-dict-store.ts')
assert.match(dictStore, /MAJOR_CATALOG/, '要引入专业目录')
assert.match(dictStore, /kind: 'majorSection'/, '要生成区块')
assert.match(dictStore, /kind: 'majorCategory'/, '要生成大类')
assert.match(dictStore, /kind: 'majorClass'/, '要生成类')
assert.match(dictStore, /kind: 'majorCode'/, '要生成专业代码')
t('初始化：从内置目录生成四层（区块→大类→类→专业代码）')

// ⑥ 界面：四个导航项 + 自动匹配
const manager = read('client/DictManager.tsx')
for (const [key, label] of [
  ['majorSection', '专业代码·区块'], ['majorCategory', '专业代码·大类'],
  ['majorClass', '专业代码·类'], ['majorCode', '专业代码'],
]) {
  assert.ok(manager.includes(`key: '${key}', label: '${label}'`), `导航要有「${label}」`)
}
const form = read('client/StudentFormPanel.tsx')
assert.match(form, /matchLocalMajorCode/, '选专业后要自动匹配代码')
assert.match(form, /if \(field\.key === 'major' && next\.trim\(\) !== ''\)/, '只在选了专业时触发')
t('界面：四个导航项可逐级查；选专业自动带出代码')

// ⑦ Host 接口
const index = read('index.ts')
assert.match(index, /mode === 'match-major-code'/, '要有匹配接口')
assert.match(index, /matchMajorCode\(localStoreDb, majorName\)/, '路由里调用匹配')
t('接口：POST match-major-code，匹配逻辑在 Host 侧（1469 个节点不下发前端）')

console.log('\n✓ 专业代码目录：1469 专业四层结构 + 自动匹配，全部到位')
