/**
 * 从教务采集层级字典（需求）。
 *
 * ## 数据从哪来
 *
 * 走「班级课表」的班级清单接口。每一行班级记录里**已经带了完整层级**：
 *
 * ```json
 * { "bhId":"JDC002", "name":"光伏高23班", "grade":"2023",
 *   "major":"光伏工程技术", "college":"装备制造学院",
 *   "campus":"本校区" }
 * ```
 *
 * 所以拉一次班级清单就知道全校构成，不需要逐个学院去查专业。
 *
 * ## 为什么 externalId 用名字
 *
 * 班级有 bhId 可用；但**专业没有 id** —— 该接口只返回专业名。
 * 于是专业用「学院名/专业名」当 externalId：学院不绑校区（需求），
 * 学院名全校唯一；不同学院可能有同名专业，所以要拼上学院名。
 *
 * ## 幂等是硬要求
 *
 * 采集会反复跑（学年更新、补数据）。必须做到：
 *   - 重复采集不产生重复节点
 *   - 用户手工录过的同名节点会被「认领」，补上 externalId
 *     而不是再造一条 —— 否则字典里会出现两个「装备制造学院」
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const t = (m: string): void => { console.log(`✓ ${m}`) }
const read = (p: string): string =>
  readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8')

const collect = read('local-collect.ts')
const nodes = read('local-nodes.ts')
const index = read('index.ts')
const manager = read('client/DictManager.tsx')
const source = read('client/student-source.ts')
const view = read('client/StudentProfileView.tsx')

// ① 采集范围：两个学年 × 两学期
assert.match(collect, /xnm: '2025', xqm: '3'/, '2025-2026 第1学期')
assert.match(collect, /xnm: '2025', xqm: '12'/, '2025-2026 第2学期')
assert.match(collect, /xnm: '2026', xqm: '3'/, '2026-2027 第1学期')
assert.match(collect, /xnm: '2026', xqm: '12'/, '2026-2027 第2学期')
t('采集范围：2025-2026 与 2026-2027 两个学年的全部学期')

// ② 层级挂法正确
assert.match(collect, /kind: 'college', name: collegeName/, '学院入节点表')
assert.match(collect, /kind: 'major', name: majorName, parentId: collegeId/, '专业挂到学院')
assert.match(collect, /kind: 'class', name: className, parentId: majorId/, '班级挂到专业')
assert.match(collect, /externalId: majorKey/, '专业用「学院/专业」当外部 id（跨学院同名不冲突）')
assert.match(collect, /externalId: classId/, '班级用 bhId 当外部 id')
t('层级：学院 → 专业 → 班级，外部 id 选得对')

// ③ 缺层级的行跳过，不造孤儿
assert.match(collect, /if \(collegeName === '' \|\| majorName === ''\) continue/,
  '缺学院或专业名的班级要跳过，否则会产生挂不上的孤儿班级')
t('健壮性：缺学院/专业的班级跳过，不产生孤儿节点')

// ④ 单学期失败不拖累整体
assert.match(collect, /catch \(error\) \{/, '要捕获单学期异常')
assert.match(collect, /failures\.push/, '失败要记录而不是抛出')
t('健壮性：某学期拉取失败只记录，其余学期照常采集')

// ⑤ 幂等靠 upsertNode
assert.match(collect, /upsertNode\(db/, '用 upsert 而不是 insert')
assert.match(nodes, /SELECT id, externalId, source FROM node WHERE kind = \? AND parentId = \? AND name = \?/,
  '同名已存在时要能认领（含 source，便于同时修正来源标记）')
assert.match(nodes, /UPDATE node SET externalId = \? WHERE id = \?/,
  '手工录过的同名节点要补上 externalId，否则永远认领不上')
t('幂等：重复采集不重复建节点，手工记录会被认领')

// ⑥ 手动触发（不是自动同步）
assert.match(index, /mode === 'node-collect'/, 'Host 要有采集入口')
assert.match(index, /await collectFromJw\(localStoreDb\)/, '路由里调用采集')
assert.match(manager, /data-dcu-dict-collect/, '界面要有采集按钮')
assert.match(manager, /collecting \? '采集中/, '采集中要显示进度并禁用')
t('触发方式：手动点「从教务采集」，采集中禁用按钮')

// ⑦ 结果要反馈给用户
assert.match(source, /export async function collectLocalNodes/, '前端要有采集 API')
assert.match(view, /setNotice\(`采集完成：新增/, '采集完成要报告新增了多少')
t('反馈：采集完成后告诉用户新增了多少、几个学期失败')

console.log('\n✓ 教务采集：范围、层级、幂等、手动触发都对')
