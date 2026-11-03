/**
 * 从教务采集（两段式）。
 *
 * ## 采集范围
 *
 * **只有四项**：校区、学院、专业、班级。
 * 其它字典（专业代码四层、入学年级、民族、宿舍楼、宿舍号）是内置写死的，
 * 采集永远不碰。
 *
 * ## 两段式（需求）
 *
 * > 「采集到数据后，让用户浏览采集到的数据，点击确认后再清空，
 * >  别数据没采集到，原来的数据也丢了」
 *
 * ```
 * previewCollect()   拉数据 + 算差异，**不写库**
 *        ↓ 用户看过预览、点确认
 * applyCollect()     备份 → 清空四项 → 写入
 * ```
 *
 * 中间失败（网络、解析）时库里的旧数据完好无损。
 *
 * ## 有学生在用的班级必须保住
 *
 * 清空前分两类：
 *   - 新数据里没有、但**有学生在用** → kept，保留下来
 *   - 新数据里没有、**也没学生用** → dropped，清掉（字典保持干净）
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const t = (m: string): void => { console.log(`✓ ${m}`) }
const read = (p: string): string =>
  readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8')

const collect = read('local-collect.ts')
const index = read('index.ts')
const dialog = read('client/CollectPreviewDialog.tsx')
const manager = read('client/DictManager.tsx')

// ① 两段式：预览不写库，确认后才写
assert.match(collect, /export async function previewCollect/, '要有预览函数')
assert.match(collect, /export function applyCollect/, '要有写入函数')
assert.match(collect, /第一步：拉数据 \+ 算差异，\*\*不写库\*\*/, '预览必须不写库')
/* previewCollect 里不能有 DELETE / INSERT */
const previewStart = collect.indexOf('export async function previewCollect')
const previewEnd = collect.indexOf('function backupDir')
assert.ok(previewStart > 0 && previewEnd > previewStart, '能定位预览函数体')
const previewFn = collect.slice(previewStart, previewEnd)
assert.doesNotMatch(previewFn, /DELETE FROM|INSERT INTO/, '预览函数里不能有写库操作')
t('两段式：预览不写库，确认后才写')

// ② 写入前先备份
assert.match(collect, /function backupDictionary/, '要能备份字典')
assert.match(collect, /files\.length - 10/, '备份只留 10 份')
/* 备份必须在清空之前 */
const applyStart = collect.indexOf('export function applyCollect')
const applyBody = collect.slice(applyStart)
const backupCall = applyBody.indexOf('backupDictionary(db)')
const firstClear = applyBody.indexOf('store.data.nodes = store.data.nodes.filter')
assert.ok(backupCall > 0 && firstClear > 0 && backupCall < firstClear, '备份必须在清空之前')
t('安全：清空前自动备份到 backup 目录，保留最近 10 份')

// ③ 只清四项（现在是在内存数组里过滤，不是 DELETE）
assert.match(collect, /const cleared = new Set\(\['class', 'major', 'college', 'campus'\]\)/, '清理范围正好四项')
assert.match(collect, /store\.data\.nodes = store\.data\.nodes\.filter\(node => !cleared\.has\(node\.kind\)\)/, '用过滤实现清空')
assert.doesNotMatch(applyBody, /DELETE FROM node/, '不该再直接 DELETE 数据库表')
assert.doesNotMatch(applyBody, /DELETE FROM student/, '绝不能动学生表')
t('范围：只清校区/学院/专业/班级（内存过滤 + 落盘），宿舍和专业代码不动')

// ③b 写入目标是 dict.json，不是数据库
assert.match(applyBody, /saveDictStore\(store\)/, '结果要写回 dict.json')
assert.doesNotMatch(applyBody, /INSERT INTO node/, '不该再写数据库的 node 表')
t('写入：采集结果落到 dict.json（跟插件走）')

// ④ 有学生用的班级保留
assert.match(collect, /SELECT COUNT\(\*\) AS n FROM student WHERE className = \?/, '要查学生在用情况')
assert.match(collect, /if \(usage\.n > 0\)/, '有学生的归入 kept')
assert.match(collect, /kept\.push/, '要收集保留列表')
assert.match(collect, /dropped\.push/, '没学生的归入 dropped')
t('保护：新数据里没有的班级，有学生的保留、没学生的清掉')

// ⑤ Host 路由两段
assert.match(index, /mode === 'node-collect-preview'/, '要有预览路由')
assert.match(index, /mode === 'node-collect-apply'/, '要有写入路由')
assert.match(index, /applyCollect\(localStoreDb, preview\)/, '确认后才调写入')
t('路由：preview / apply 分开，前端传回预览数据（不重拉）')

// ⑥ 预览弹框要让用户看清影响
assert.match(dialog, /采集预览/, '要有预览弹框')
assert.match(dialog, /将替换现有/, '要显示会替换什么')
assert.match(dialog, /有学生在用，将/, '要列出保留的班级')
assert.match(dialog, /也没有学生使用，将被/, '要列出会清掉的班级')
assert.match(dialog, /学生数据/, '要说明学生数据不受影响')
assert.match(dialog, /取消（不改动）/, '取消按钮要明确「不改动」')
t('预览框：采到什么、替换什么、保留什么、清掉什么都列出来')

// ⑦ 字典只读
assert.match(manager, /data-dcu-dict-readonly/, '字典管理要有只读提示')
assert.doesNotMatch(manager, /data-dcu-dict-add/, '不能有添加按钮')
assert.doesNotMatch(manager, /className="dcu-dict-del"/, '不能有删除按钮')
assert.match(manager, /请点右上角「从教务采集」/, '要告诉用户去哪儿更新')
t('只读：字典管理只能浏览，更新走「从教务采集」')

// ⑧ 采集范围按当前日期动态算（需求）
//
// 「上半年 2-7 月，下半年 8 月-第二年 1 月」→ 8 月是新学年的开始。
// 范围从固定的 2025-2026 一直到**当前学年**，每年两个学期。
assert.match(collect, /const START_YEAR = 2025/, '起始学年固定 2025')
assert.match(collect, /function currentAcademicStartYear/, '要有当前学年推算')
assert.match(collect, /return month >= 8 \? year : year - 1/, '8 月为新学年起点')
assert.match(collect, /export function buildTermCombos/, '范围要动态生成')
assert.match(collect, /Math\.max\(START_YEAR, currentAcademicStartYear\(now\)\)/, '结束学年取当前，且不早于起始')
assert.match(collect, /for \(const combo of buildTermCombos\(clock\.now\)\)/, '采集时用网络时间算动态范围')
assert.doesNotMatch(collect, /'2026', xqm: '3'/, '不能写死 2026 年（那样明年就废了）')
t('采集范围：从 2025-2026 到当前学年（8 月为新学年起点），动态计算')

// ⑨ 时间取国家授时中心（需求：不要商业 API）
assert.match(collect, /const TIME_HOST = 'https:\/\/www\.ntsc\.ac\.cn\/'/, '时间源要用国家授时中心')
assert.match(collect, /export async function resolveNow/, '要有取时间函数')
assert.match(collect, /headers\.get\('date'\)/, '取响应头的 Date（服务器时间）')
assert.doesNotMatch(collect, /suning/, '不能用苏宁的接口')
assert.doesNotMatch(collect, /taobao/, '不能用淘宝的接口')
t('时间源：中国科学院国家授时中心（ntsc.ac.cn），不依赖商业 API')

// ⑩ 时区处理：GMT → 北京时间，且用 UTC 方法读，避免二次偏移
assert.match(collect, /parsed \+ 8 \* 3600 \* 1000/, 'GMT 要 +8 小时转北京时间')
assert.match(collect, /const year = now\.getUTCFullYear\(\)/, '学年判断用 UTC 方法读（避免本地时区再加 8 小时）')
assert.match(collect, /const month = now\.getUTCMonth\(\) \+ 1/, '月份同理用 UTC')
t('时区：GMT +8h 转北京时间；取值用 UTC 方法，避免二次偏移（月末差一天会差一个学年）')

// ⑪ 取不到时降级 + 界面提示
assert.match(collect, /function localFallback/, '要有降级')
assert.match(collect, /source: 'local'/, '降级要标记来源')
assert.match(dialog, /data-dcu-cpv-clock/, '界面要显示时间来源')
assert.match(dialog, /未能连接国家授时中心/, '降级时要提醒用户')
t('降级：联网失败用本机时间，并在预览框里明确提示')

console.log('\n✓ 采集：两段式预览确认、自动备份、保护有学生的班级、字典只读、国家授时中心取时')

// ⑫ 内置学校树：别人装完就有学院/专业/班级（需求）
const store = read('local-dict-store.ts')
assert.match(store, /import SCHOOL_TREE from '\.\/data\/school-tree\.json'/, '要引入内置学校树')
assert.match(store, /for \(const \[gi, college\] of tree\.colleges\.entries\(\)\)/, '内置学院/专业/班级要生成节点')
assert.match(store, /kind: 'class', name: className/, '班级要生成')
t('内置学校树：装完就有校区/学院/专业/班级，不用自己采集')

// ⑬ 归属变化只提示，用户决定要不要改学生（需求 C）
assert.match(collect, /export type MovedClass/, '要有「归属变化」类型')
assert.match(collect, /const moved: MovedClass\[\] = \[\]/, '要收集归属变化')
assert.match(collect, /next\.collegeName !== row\.collegeName/, '要能检测出归属变了')
assert.match(collect, /studentCount: usage\.n/, '要统计涉及多少学生')
assert.doesNotMatch(applyBody, /UPDATE student/, '采集时绝不能改学生记录')
assert.match(index, /mode === 'student-sync-owner'/, '要有单独的同步接口')
assert.match(index, /UPDATE student SET college = \?, major = \?/, '同步才改学生学院/专业')
assert.match(dialog, /data-dcu-cpv-sync/, '预览框要有同步按钮')
t('归属变化：采集只换字典，改学生要用户单独点「同步」')

console.log('\n✓ 全部通过：两段式采集 + 备份 + 保护学生 + 只读 + 国家授时 + 内置学校树 + 归属只提示')
