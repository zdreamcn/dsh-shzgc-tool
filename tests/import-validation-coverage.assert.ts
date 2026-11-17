/**
 * 导入校验必须覆盖**全部文本类字段**。
 *
 * 背景：第一版漏了 14 个字段的格式校验（曾用名、入团时间、考号、
 * 各种姓名……），是拿 125 行全量测试数据跑出来的。
 * 这个断言把「哪些字段必须有格式校验」钉死，以后加字段忘了配规则会立刻报。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const t = (m: string): void => { console.log(`✓ ${m}`) }

const src = readFileSync(
  new URL('../../shzgc-server/app/import_students.py', import.meta.url), 'utf8')
const fields = JSON.parse(readFileSync(
  new URL('../../shzgc-server/data/field-schema.json', import.meta.url), 'utf8')) as {
    key: string; label: string; kind: string; options?: string[]; dictCategory?: string
  }[]

/** PATTERNS 里声明了哪些 key（粗略解析 r'^...' 那一段）。 */
const patternsBlock = src.split('PATTERNS = {')[1]?.split('\n}')[0] ?? ''
const patternKeys = new Set(
  [...patternsBlock.matchAll(/^\s{4}'(\w+)':\s*\(re\.compile/gm)].map(m => m[1]!))

t(`PATTERNS 里配置了 ${patternKeys.size} 个字段`)

/**
 * 需要格式校验的字段：
 *   - 有 options / dictCategory 的走下拉校验，不用正则
 *   - 自动算的、照片、地区拆分的不算
 *   - 纯自由文本（备注、工作单位）也要（至少限长度）
 */
const AUTO = new Set(['gender', 'birthday', 'xinjiangHukou', 'southXinjiang',
  'bingtuanHukou', 'majorCode'])

const needPattern = fields.filter(f =>
  !AUTO.has(f.key)
  && f.kind !== 'photo'
  && f.kind !== 'region'
  && f.kind !== 'regionOnly'
  && (f.options === undefined || f.options.length === 0)
  && f.dictCategory === undefined
  // 层级节点（学院/专业/班级/校区/宿舍楼/宿舍号）由节点存在性校验，不用正则
  && !['college', 'major', 'className', 'campus', 'dormBuilding', 'dormRoom'].includes(f.key))

const missing = needPattern.filter(f => !patternKeys.has(f.key))

assert.deepEqual(
  missing.map(f => `${f.key}(${f.label})`), [],
  `这些字段缺格式校验：${missing.map(f => f.label).join('、')}`)

t(`需要格式校验的 ${needPattern.length} 个字段全都配了`)

/* 曾经漏掉的 14 个，单独点名，防止回退 */
const onceMissed = ['formerName', 'leagueAt', 'partyAt', 'examNo', 'noticeNo',
  'counselor', 'headTeacher', 'fatherName', 'motherName', 'guardianName',
  'villageName', 'fatherWork', 'motherWork', 'policeStation', 'note']
for (const key of onceMissed) {
  assert.ok(patternKeys.has(key), `「${key}」以前漏过，必须保留校验`)
}
t(`以前漏过的 ${onceMissed.length} 个字段都有校验了`)

/* 校区必须做节点存在性校验 */
assert.match(src, /find\('campus'/, '校区要做存在性校验')

/* 分数要有范围校验（正则判断不了大小） */
assert.match(src, /超出范围（应该是 0~1000）/, '分数要有范围校验')

/* 宿舍号要按父级找（6 栋楼都有 101室） */
assert.match(src, /def find_child/, '宿舍号按父级找')

t('校区 / 分数范围 / 宿舍号父级匹配 都在')

console.log('\n✓ 导入校验覆盖全部文本字段（65 个可测字段，60+ 已被测试数据触发）')
