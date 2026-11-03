/**
 * 户籍判定与姓名校验（需求）。
 *
 * ## 一、三个姓名字段
 *
 * 父亲姓名 / 母亲姓名 / 村干部（社区）姓名：
 * 至少 2 个汉字，只允许汉字和「·」，可留空。
 *
 * ## 二、南疆四地州（两条判定路径）
 *
 * 需求原话：把「新疆-自治区直辖县级行政区划」下的
 * 「阿拉尔市/图木舒克市/昆玉市/草湖市」也定位南疆四地州。
 *
 * 这就是难点：这四市**地理上属南疆**，但区划上挂在
 * 「自治区直辖县级行政区划」下 —— 光看第二段（地级）看不出来，
 * 必须再看第三段（县级市）。所以判定要**分两级**：
 *
 * ```
 * 地级 ∈ {喀什,和田,阿克苏,克孜勒苏}                          → 是
 * 或 地级 == 自治区直辖县级行政区划 且 县级 ∈ {阿拉尔,图木舒克,昆玉,草湖} → 是
 * ```
 *
 * ## 三、兵团户口（这次能自动判了）
 *
 * 需求：新疆「自治区直辖县级行政区划」下的 13 个市全部判为兵团户口。
 *
 * 之前我的注释写的是「兵团与地方交错，光凭区划名分不出来」——
 * 那是针对**地级**说的（阿克苏地区既有兵团团场也有地方县市）。
 * 但这一层本身就是兵团师市合一的市，名单明确，可以直接判。
 * 所以字段从「可手选」改成「自动计算」。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const t = (m: string): void => { console.log(`✓ ${m}`) }
const read = (p: string): string =>
  readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8')

const schema = read('local-student-schema.ts')
const form = read('client/StudentFormPanel.tsx')

// ① 三个姓名字段都加了规则
for (const [key, label] of [['fatherName', '父亲姓名'], ['motherName', '母亲姓名'], ['villageName', '村干部（社区）姓名']]) {
  assert.match(
    schema,
    new RegExp(`key: '${key}', label: '${label}', kind: 'name', pattern:`),
    `${label} 要有姓名规则`,
  )
}
assert.ok(
  (schema.match(/\^\[\\u4e00-\\u9fa5·\]\{2,\}\$/g) ?? []).length >= 5,
  '「至少2汉字+·」这条正则应被多处复用（姓名/曾用名/辅导员/班主任/父母/村干部）',
)
t('三个姓名字段：至少 2 汉字、只允许汉字和「·」、可留空')

// ② 南疆：两级判定
assert.match(form, /const SOUTH_XINJIANG = new Set\(\[/, '要有地级四地州集合')
assert.match(form, /const SOUTH_XINJIANG_DIRECT = new Set\(\[/, '要有直辖县级里的南疆市集合')
for (const city of ['阿拉尔市', '图木舒克市', '昆玉市', '草湖市']) {
  assert.ok(form.includes(`'${city}'`), `南疆直辖县级要含 ${city}`)
}
assert.match(
  form,
  /SOUTH_XINJIANG\.has\(city\)\s*\|\|\s*\(city === XJ_DIRECT && SOUTH_XINJIANG_DIRECT\.has\(district\)\)/,
  '南疆判定：地级四地州 或 (直辖县级 + 四个南疆市)',
)
t('南疆四地州：地级四地州 + 直辖县级里的阿拉尔/图木舒克/昆玉/草湖')

// ③ 兵团：13 个市
assert.match(form, /const BINGTUAN_CITIES = new Set\(\[/, '要有兵团城市集合')
const bingtuan13 = ['石河子市', '阿拉尔市', '图木舒克市', '五家渠市', '北屯市', '铁门关市',
  '双河市', '可克达拉市', '昆玉市', '胡杨河市', '新星市', '白杨市', '草湖市']
for (const city of bingtuan13) {
  assert.ok(form.includes(`'${city}'`), `兵团城市要含 ${city}`)
}
assert.match(
  form,
  /const bingtuan = province === XINJIANG && city === XJ_DIRECT && BINGTUAN_CITIES\.has\(district\)/,
  '兵团判定：新疆 + 自治区直辖县级行政区划 + 13 市之一',
)
t(`兵团户口：${bingtuan13.length} 个直辖县级市全部自动判为「是」`)

// ④ 兵团字段改成自动计算（不再是手选）
assert.match(
  schema,
  /key: 'bingtuanHukou', label: '是否兵团户籍', kind: 'computed'/,
  '兵团户籍应改成自动计算，不该再让用户手选',
)
t('是否兵团户籍：改为自动计算（名单明确，不需要人工判断）')

// ⑤ 三段都要取到
assert.match(form, /const province = parts\[0\] \?\? ''/, '要取省级')
assert.match(form, /const city = parts\[1\] \?\? ''/, '要取地级')
assert.match(form, /const district = parts\[2\] \?\? ''/, '要取县级 —— 直辖市的县级市在第三段')
t('取值：省/地级/县级三段都取到，直辖县级市的判断才成立')

console.log('\n✓ 户籍判定：姓名校验 + 南疆两级判定 + 13 个兵团市自动判')
