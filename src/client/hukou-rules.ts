/**
 * 户籍三项判定 —— **唯一实现**。
 *
 * ## 为什么抽成单独一个文件
 *
 * 这三项（是否新疆户籍 / 是否南疆四地州 / 是否兵团户籍）以前散在两处：
 *   - 界面录入：`StudentFormPanel` 里一串内联常量
 *   - Excel 导入：后端 `parse_hukou_flags` 自己又写了一套**完全不同的规则**
 *
 * 结果两边给出不同答案：同样是阿拉尔市的学生，界面录进去是「兵团=是」，
 * 导入进来是「兵团=否」。而且界面那份把「自治区直辖县级行政区划」的**完整名字**
 * 写死在常量里，节点显示名一带前缀（`新疆维吾尔自治区-自治区直辖县级行政区划`）
 * 就永远判不出来。
 *
 * 现在这样分工：
 *   - **名单**（13 个兵团市、4 个地州…）放在 `src/data/hukou-rules.json`，
 *     前端和后端读同一份，不再各存一套；
 *   - **判定逻辑**本身很短（几个 `includes`），前端和后端各写一遍，
 *     但都严格照这里的口径，并且用单元测试锁住。
 *
 * ## 判定口径
 *
 * 户口本地址存的是 `省/市/区/详细地址`，前三段分别是省 / 地级 / 县级。
 *
 * | 判断 | 规则 |
 * |---|---|
 * | 是否新疆户籍 | 省级 == 新疆维吾尔自治区 |
 * | 是否南疆四地州 | 地级 ∈ 南疆四地州，**或** 地级是「自治区直辖县级行政区划」且县级 ∈ 4 个南疆市 |
 * | 是否兵团户籍 | 省级 == 新疆，**且** 地级是「自治区直辖县级行政区划」，**且** 县级 ∈ 13 个兵团市 |
 *
 * ## 为什么直辖县级要按「片段」匹配
 *
 * 这一层的显示名改过：「新疆维吾尔自治区-自治区直辖县级行政区划」→「自治区直辖县级行政区划」。
 * 写死完整名的话，改一次就全线失效。改用 `includes('自治区直辖县级')`，
 * 前缀怎么变都认得出。
 */
import RULES from '../data/hukou-rules.json' with { type: 'json' }

/** 新疆维吾尔自治区（省级，与 region-3.json 一致）。 */
export const XINJIANG_PROVINCE: string = RULES.province

/**
 * 「自治区直辖县级行政区划」这一层的识别片段。
 *
 * **不要改成完整名比较** —— 这一层显示名曾带上级前缀，
 * 完整名比较会静默失效（判出「兵团=否」且没有任何报错）。
 */
export const XJ_DIRECT_FRAGMENT: string = RULES.directCounty

/** 南疆四地州（地级层）。 */
export const SOUTH_XINJIANG_PREFECTURES: ReadonlySet<string> = new Set(RULES.southPrefectures)

/** 挂在直辖县级下、地理上属南疆的县级市（县级层）。 */
export const SOUTH_XINJIANG_DIRECT: ReadonlySet<string> = new Set(RULES.southDirectCities)

/** 13 个兵团市（县级层）。 */
export const BINGTUAN_CITIES: ReadonlySet<string> = new Set(RULES.bingtuanCities)

/** 三项判定结果，值域固定是「是」/「否」（与字段字典一致）。 */
export type HukouFlags = {
  xinjiangHukou: '是' | '否'
  southXinjiang: '是' | '否'
  bingtuanHukou: '是' | '否'
}

/** 地级是不是「自治区直辖县级行政区划」这一层（对前缀容错）。 */
export function isDirectCountyLevel(city: string): boolean {
  return city.includes(XJ_DIRECT_FRAGMENT)
}

/**
 * 由户口本地址算出三项判断。
 *
 * 地址可以为空、只有一两段、或带详细地址 —— 都按「缺的段视为空」处理，
 * 不抛错。这样表单里用户刚点开下拉时也能安全调用。
 *
 * @param hukouAddress 形如 `新疆维吾尔自治区/自治区直辖县级行政区划/草湖市/放到`
 */
export function computeHukouFlags(hukouAddress: string): HukouFlags {
  const parts = hukouAddress.split('/')
  const province = (parts[0] ?? '').trim()
  const city = (parts[1] ?? '').trim()
  const district = (parts[2] ?? '').trim()

  const isXinjiang = province === XINJIANG_PROVINCE
  const direct = isDirectCountyLevel(city)

  /*
   * 南疆要分两级判：地级四地州，或者直辖县级下的四个南疆市。
   * 阿拉尔/图木舒克/昆玉/草湖地理上属南疆，但区划上挂在那层长名字下面，
   * 第二段看不出来，必须看第三段。
   */
  const south = SOUTH_XINJIANG_PREFECTURES.has(city)
    || (direct && SOUTH_XINJIANG_DIRECT.has(district))

  /* 兵团市全部挂在直辖县级下面，所以省级和地级都必须先对上。 */
  const bingtuan = isXinjiang && direct && BINGTUAN_CITIES.has(district)

  return {
    xinjiangHukou: isXinjiang ? '是' : '否',
    southXinjiang: south ? '是' : '否',
    bingtuanHukou: bingtuan ? '是' : '否',
  }
}
