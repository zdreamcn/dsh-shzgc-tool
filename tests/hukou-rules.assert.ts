/**
 * 户籍三项自动判断 —— 判定结果 + 前后端口径一致。
 *
 * ## 这里锁住的是两个真实事故
 *
 * ① **前端把「自治区直辖县级行政区划」的完整名字写死。**
 *    这一层显示名曾经带上级前缀（`新疆维吾尔自治区-自治区直辖县级行政区划`），
 *    后来为了简洁去掉了前缀。代码里比的是完整名字 —— 对不上就恒为 false，
 *    「是否兵团户籍」「是否南疆」从此永远显示「否」，**且没有任何报错**。
 *    用户看到的是：明明选了草湖市，两个判断还是「否」。
 *
 * ② **后端自己写了另一套规则。**
 *    `parse_hukou_flags` 当时是「地址里含『兵团』二字则判兵团」——
 *    可户口本地址是 `省/市/区/详细地址`，里面根本不会出现「兵团」两个字，
 *    所以凡是通过 Excel 导入的兵团市学生，判断**从来没对过**。
 *    南疆那一半也漏了：只看市级名，阿拉尔/图木舒克/昆玉/草湖挂在直辖县级下，判不出来。
 *
 * ## 修法的三条，逐条断言
 *
 *   A. 那一层用 **includes 片段匹配**，不写完整名 —— 改名不再失效；
 *   B. 名单只有一份 `hukou-rules.json`，前后端读同一个文件；
 *   C. 表单**一次 patch 写四个字段**，不连发 onChange（批处理下会互相覆盖）。
 */
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { computeHukouFlags, isDirectCountyLevel } from '../src/client/hukou-rules.ts'

const t = (m: string): void => { console.log(`✓ ${m}`) }
const read = (p: string): string =>
  readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8')

const schema = read('local-student-schema.ts')
const form = read('client/StudentFormPanel.tsx')

// ---- 0. 姓名字段（原有用例，保留）----
for (const [key, label] of [['fatherName', '父亲姓名'], ['motherName', '母亲姓名'], ['villageName', '村干部（社区）姓名']]) {
  assert.match(
    schema,
    new RegExp(`key: '${key}', label: '${label}', kind: 'name', pattern:`),
    `${label} 要有姓名规则`,
  )
}

/*
 * 姓名规则：**只允许汉字和「·」**，「·」只能当分隔符。
 *
 * 用户需求：「班主任、辅导员姓名、父亲、母亲、监护人、村干部姓名，
 * 允许少数民族的名字的呀」——『必须中文和「·」』。
 *
 * 规则里同时要求**至少 2 个汉字**（前瞻 `(?=(?:.*[\u4e00-\u9fa5]){2})`）。
 * 第一版改的时候把长度限制弄丢了，单字也能过，被这条用例逮到。
 */
const NAME_RULE = /\\u4e00-\\u9fa5\]\+\(\?:·\[\\u4e00-\\u9fa5\]\+\)\*/g
assert.ok(
  (schema.match(NAME_RULE) ?? []).length >= 6,
  '「汉字+·分隔」这条规则要被多处复用（姓名/曾用名/辅导员/班主任/父母/监护人/村干部）',
)
assert.match(schema, /\(\?=\(\?:\.\*\[\\u4e00-\\u9fa5\]\)\{2\}\)/,
  '姓名规则要保留「至少 2 个汉字」的限制（单字不该通过）')
// 监护人之前完全没有规则，现在也得有
assert.match(schema,
  /key: 'guardianName', label: '监护人姓名', kind: 'name', pattern:/,
  '监护人姓名也要有规则')
t('姓名：只允许汉字和「·」（「·」只作分隔符），至少 2 个汉字，7 个字段统一')

// ---- 1. 判定结果：逐个真实地址验证 ----
type Case = { address: string; xj: '是' | '否'; south: '是' | '否'; bingtuan: '是' | '否'; why: string }

const CASES: readonly Case[] = [
  // 用户截图里的那条：草湖市挂在直辖县级下 → 南疆 + 兵团都该是「是」
  { address: '新疆维吾尔自治区/自治区直辖县级行政区划/草湖市/放到', xj: '是', south: '是', bingtuan: '是', why: '草湖市既是南疆四个直辖县级市之一，也在 13 个兵团市名单里' },
  { address: '新疆维吾尔自治区/自治区直辖县级行政区划/阿拉尔市', xj: '是', south: '是', bingtuan: '是', why: '阿拉尔同时属于南疆与兵团' },
  { address: '新疆维吾尔自治区/自治区直辖县级行政区划/石河子市', xj: '是', south: '否', bingtuan: '是', why: '石河子是兵团市，但地理上不算南疆' },
  { address: '新疆维吾尔自治区/喀什地区/喀什市', xj: '是', south: '是', bingtuan: '否', why: '地级是南疆四地州之一' },
  { address: '新疆维吾尔自治区/乌鲁木齐市/天山区', xj: '是', south: '否', bingtuan: '否', why: '新疆，但既不属南疆也不属兵团' },
  { address: '北京市/北京市/朝阳区', xj: '否', south: '否', bingtuan: '否', why: '非新疆' },
  { address: '', xj: '否', south: '否', bingtuan: '否', why: '空地址不能抛错，全判否' },
  // 旧格式（带上级前缀）也必须认得出 —— 事故①的回归用例
  { address: '新疆维吾尔自治区/新疆维吾尔自治区-自治区直辖县级行政区划/昆玉市', xj: '是', south: '是', bingtuan: '是', why: '节点名带上级前缀时同样判得出（事故①的回归）' },
]

for (const item of CASES) {
  const flags = computeHukouFlags(item.address)
  assert.equal(flags.xinjiangHukou, item.xj, `是否新疆户籍 判错：${item.address}`)
  assert.equal(flags.southXinjiang, item.south, `是否南疆四地州 判错：${item.address}（${item.why}）`)
  assert.equal(flags.bingtuanHukou, item.bingtuan, `是否兵团户籍 判错：${item.address}（${item.why}）`)
}
t(`判定结果：${CASES.length} 个真实地址全部正确（含旧格式节点名的回归用例）`)

// ---- 2. 直辖县级用片段匹配 ----
assert.equal(isDirectCountyLevel('自治区直辖县级行政区划'), true, '新格式（无前缀）要认得')
assert.equal(isDirectCountyLevel('新疆维吾尔自治区-自治区直辖县级行政区划'), true, '旧格式（带前缀）也要认得')
assert.equal(isDirectCountyLevel('喀什地区'), false, '普通地级不能误判')
t('直辖县级：片段匹配，前缀有无都认得出（写死完整名就是事故①的成因）')

const rulesSrc = read('client/hukou-rules.ts')
assert.match(rulesSrc, /includes\(XJ_DIRECT_FRAGMENT\)/, '必须用 includes 片段匹配')
assert.doesNotMatch(rulesSrc, /=== ['"]新疆维吾尔自治区-自治区直辖/, '不得写死带前缀的完整名')
assert.doesNotMatch(rulesSrc, /=== ['"]自治区直辖县级行政区划['"]/, '也不能写死无前缀完整名，再改名会再坏一次')
t('规则实现：那一层的名字没有写死在任何地方')

// ---- 3. 名单只有一份 ----
type Rules = {
  province: string
  directCounty: string
  southPrefectures: string[]
  southDirectCities: string[]
  bingtuanCities: string[]
}
const rules = JSON.parse(readFileSync(new URL('../src/data/hukou-rules.json', import.meta.url), 'utf8')) as Rules
assert.equal(rules.bingtuanCities.length, 13, '兵团市必须是这 13 个')
assert.equal(rules.southPrefectures.length, 4, '南疆四地州必须是 4 个')
for (const city of ['阿拉尔市', '图木舒克市', '昆玉市', '草湖市']) {
  assert.ok(rules.southDirectCities.includes(city), `南疆直辖县级市要含 ${city}`)
}
assert.ok(rules.directCounty.includes('自治区直辖县级'), '直辖县级识别片段要够稳定')

const backendRulesPath = new URL('../../shzgc-server/data/hukou-rules.json', import.meta.url)
assert.ok(existsSync(backendRulesPath), '后端必须也有一份 hukou-rules.json')
const backendRules = JSON.parse(readFileSync(backendRulesPath, 'utf8')) as Rules
assert.deepEqual(backendRules.bingtuanCities, rules.bingtuanCities, '前后端兵团市名单必须完全一致')
assert.deepEqual(backendRules.southPrefectures, rules.southPrefectures, '前后端南疆地州名单必须完全一致')
assert.deepEqual(backendRules.southDirectCities, rules.southDirectCities, '前后端南疆直辖县级市名单必须完全一致')
assert.equal(backendRules.directCounty, rules.directCounty, '前后端直辖县级识别片段必须一致')
t('名单唯一：前端与后端读同一份 hukou-rules.json，逐项一致')

// ---- 4. 后端不得退回旧规则 ----
const backendSrc = readFileSync(new URL('../../shzgc-server/app/import_students.py', import.meta.url), 'utf8')
assert.doesNotMatch(backendSrc, /['"]兵团['"] in whole/, '不得再用「地址里含兵团二字」判断（事故②）')
assert.doesNotMatch(backendSrc, /'生产建设' in whole/, '不得再靠「生产建设」字样判断')
assert.match(backendSrc, /XJ_DIRECT_FRAGMENT in city/, '后端也要片段匹配直辖县级')
assert.match(backendSrc, /HUKOU_RULES_FILE/, '后端名单必须从共享 JSON 读，不能写字面量')
assert.match(backendSrc, /BINGTUAN_CITIES/, '后端用共享名单判兵团')
assert.match(backendSrc, /SOUTH_DIRECT_CITIES/, '后端要按县级判南疆直辖县级市（事故②漏的那一半）')
t('后端逻辑：读共享名单、片段匹配；「找兵团二字」的旧规则已根除')

// ---- 5. 表单一次性写回 ----
assert.match(form, /import \{ computeHukouFlags \} from '\.\/hukou-rules\.ts'/, '表单复用共享判定，不再本地实现')
assert.match(form, /const flags = computeHukouFlags\(next\)/, '改户口本地址时算一次')
assert.match(form, /onChangeMany\(\{ hukouAddress: next, \.\.\.flags \}\)/, '四个字段一次写入')
assert.doesNotMatch(form, /onChange\('xinjiangHukou', province ===/, '不能再逐个 onChange 写户籍三项')
t('表单写回：一次 patch 落四个字段，不存在互相覆盖的窗口')

// ---- 6. 字段仍是自动计算 ----
assert.match(
  schema,
  /key: 'bingtuanHukou', label: '是否兵团户籍', kind: 'computed'/,
  '兵团户籍应保持自动计算，不该退回手选',
)
t('是否兵团户籍：仍是自动计算（名单明确，不需要人工判断）')

console.log('\n✓ 户籍三项：判定正确、节点名容错、名单唯一、前后端不再各写一套')
