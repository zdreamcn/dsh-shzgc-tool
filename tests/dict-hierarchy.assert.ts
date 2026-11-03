/**
 * 字典管理的层级联动（需求）。
 *
 * ## 需求
 *
 *   - 添加学院：不需要上级
 *   - 添加专业：**必须选学院**
 *   - 添加班级：**先选学院，再选专业**
 *
 * ## 一个容易搞错的点
 *
 * 班级的上级链是 `[学院, 专业]` 两级，但**数据里班级只挂专业**
 * （`parentId` 指向专业）。学院那一级纯粹是**界面筛选器** ——
 * 专业一多，直接从几十个里找会很痛苦；先选学院把范围缩小，
 * 专业下拉里就只剩这个学院的。
 *
 * 所以：`parentChain`（界面要选几级）≠ `parentId`（实际挂哪一级）。
 * 这条断言就是钉住这个区别，免得以后有人「顺手」把班级的 parentId
 * 改成学院 id。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const t = (m: string): void => { console.log(`✓ ${m}`) }
const read = (p: string): string =>
  readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8')

const nodes = read('local-nodes.ts')
const manager = read('client/DictManager.tsx')

// ① 数据模型：上级关系
assert.match(nodes, /if \(kind === 'major'\) return 'college'/, '专业的上级是学院')
assert.match(nodes, /if \(kind === 'class'\) return 'major'/, '班级的上级是专业')
assert.match(nodes, /return kind === 'major' \|\| kind === 'class'/, '只有专业和班级需要上级')
t('数据模型：专业挂学院、班级挂专业，校区和学院无上级')

// ② 服务端强校验：不能跳过上级
assert.match(nodes, /请选择所属学院/, '专业缺学院要被拒')
assert.match(nodes, /请选择所属专业/, '班级缺专业要被拒')
assert.match(nodes, /所属学院不正确/, '专业挂错上级要被拒')
assert.match(nodes, /所属专业不正确/, '班级挂错上级要被拒')
t('服务端校验：缺上级、挂错上级都会被拒（不只靠界面拦）')

// ③ 界面：逐级选上级
assert.match(manager, /const parentChain = useMemo\(\(\): NodeKind\[\]/, '要有逐级链条')
assert.match(manager, /chain\.unshift\(cursor\)/, '链条要一路往上推')
assert.match(manager, /const parentLevels = useMemo/, '每一级要有候选列表')
assert.match(manager, /node\.parentId === previous/, '下一级要按上一级过滤')
assert.match(manager, /data-dcu-dict-parent=\{level\.kind\}/, '每级都要渲染一个下拉')
t('界面：逐级下拉，下一级按上一级过滤')

// ④ 选学院后清空后面几级的选择
assert.match(manager, /const next = previous\.slice\(0, index\)/, '改上级要清掉它后面的选择')
t('交互：换学院后专业选择自动清空，不会残留旧值')

// ⑤ 关键：班级最终挂的是**专业 id**，不是学院 id
assert.match(manager, /const finalParentId = parentChain\.length === 0 \? '' : \(parentIdOf\[parentChain\.length - 1\] \?\? ''\)/,
  '挂的是链条最后一级（专业），不是第一级（学院）')
assert.match(manager, /onAddNode\(active\.key, draft\.trim\(\), finalParentId\)/, '提交时传最终上级')
t('提交：班级挂到专业，学院那一级只用来筛选')

// ⑥ 字典现在是只读的（需求：所有字典只能看、不能改）
assert.match(manager, /data-dcu-dict-readonly/, '字典管理要标出「只读」')
assert.doesNotMatch(manager, /data-dcu-dict-add/, '不能有添加按钮')
assert.doesNotMatch(manager, /className="dcu-dict-del"/, '不能有删除按钮')
t('只读：字典只能浏览，不能增删（层级联动仍用于筛选查看）')

console.log('\n✓ 字典层级：学院 → 专业 → 班级，逐级联动正确（只读查看）')
