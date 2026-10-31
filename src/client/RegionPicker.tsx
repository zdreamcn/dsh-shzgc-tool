/**
 * 省 / 市 / 区县 三级联动。
 *
 * ## 数据来源
 *
 * `src/data/region-3.json` 来自 `china-division`，它抓取的是
 * **国家统计局「统计用区划代码」** —— 官方标准，民政部、公安户籍系统
 * 用的都是这套编码。裁剪掉乡镇街道后 131 KB。
 *
 * ## 为什么不含港澳台
 *
 * 统计用区划代码只覆盖大陆 31 个省级行政区，港澳台不在这个体系里。
 * 不手工编造它们的下级区县 —— 那样数据就不权威了。
 * 真遇到港澳台学生，在「详细地址」里写清楚即可。
 *
 * ## 值怎么存
 *
 * 存**全名拼接**（`新疆维吾尔自治区/乌鲁木齐市/天山区`），
 * 不存编码。理由：导出给人看时直接可读，将来区划调整也不会
 * 因为编码对不上而显示成空白。代价是改区划名后历史数据不会跟着变 ——
 * 但学生户籍本来就是一个历史快照，不该随行政区划变动而变。
 */
import { useMemo } from 'react'
import REGION_DATA from '../data/region-3.json' with { type: 'json' }

/** 一个区划节点。 */
type RegionNode = { code: string; name: string; children?: RegionNode[] }

/** 三级数据（省 → 市/州 → 区县）。 */
const REGIONS = REGION_DATA as RegionNode[]

/** 分隔符：用 / 而不是顿号，避免和地名里的「、」混淆。 */
const SEP = '/'

/** 拆出三级名称。 */
function parse(value: string): { province: string; city: string; district: string } {
  const parts = value.split(SEP)
  return { province: parts[0] ?? '', city: parts[1] ?? '', district: parts[2] ?? '' }
}

/** 拼回三级字符串（跳过空段）。 */
function join(province: string, city: string, district: string): string {
  return [province, city, district].filter(part => part !== '').join(SEP)
}

export function RegionPicker({ value, onChange, levels = 3 }: {
  /** 当前值（省/市/区 或 省/市）。 */
  value: string
  onChange: (next: string) => void
  /** 2 = 只要省/市；3 = 省/市/区。 */
  levels?: 2 | 3
}) {
  const { province, city, district } = parse(value)

  const provinceNode = useMemo(
    () => REGIONS.find(node => node.name === province),
    [province],
  )
  const cities = provinceNode?.children ?? []
  const cityNode = useMemo(
    () => cities.find(node => node.name === city),
    [cities, city],
  )
  const districts = cityNode?.children ?? []

  return <div className="dcu-region" data-dcu-region="" data-levels={levels}>
    <select value={province} data-dcu-region-province=""
      onChange={event => onChange(join(event.target.value, '', ''))}>
      <option value="">省/自治区/直辖市</option>
      {REGIONS.map(node => <option key={node.code} value={node.name}>{node.name}</option>)}
    </select>
    <select value={city} data-dcu-region-city="" disabled={province === ''}
      onChange={event => onChange(join(province, event.target.value, ''))}>
      <option value="">{province === '' ? '请先选省' : '市/州/地区'}</option>
      {cities.map(node => <option key={node.code} value={node.name}>{node.name}</option>)}
    </select>
    {levels === 3 && <select value={district} data-dcu-region-district=""
      disabled={city === ''}
      onChange={event => onChange(join(province, city, event.target.value))}>
      <option value="">{city === '' ? '请先选市' : '区/县'}</option>
      {districts.map(node => <option key={node.code} value={node.name}>{node.name}</option>)}
    </select>}
  </div>
}

/**
 * 把三级值拆成「省市区」和「详细地址」两部分。
 *
 * 需求里这几个地址字段都是「省市区联动 + 详细地址」，
 * 但存储只有一个字段。约定：前三级用 `/` 拼在一起放在开头，
 * 之后是详细地址，中间也用 `/` 分隔：
 *
 *   `新疆维吾尔自治区/乌鲁木齐市/天山区/幸福路 1 号`
 *
 * 这样既能被 RegionPicker 正确解析前三级，详细地址也保留完整。
 */
export function splitRegion(value: string): { region: string; detail: string } {
  const parts = value.split(SEP)
  // 前三级是区划，其余全部算详细地址（详细地址里也可能有 /）
  const head = parts.slice(0, 3)
  const rest = parts.slice(3)
  return { region: head.join(SEP), detail: rest.join(SEP) }
}

/** 拼回「区划 + 详细地址」。 */
export function joinRegion(region: string, detail: string): string {
  const cleanDetail = detail.trim()
  if (cleanDetail === '') return region
  return region === '' ? cleanDetail : `${region}${SEP}${cleanDetail}`
}
