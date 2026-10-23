/**
 * 场地课表查询（N214515）—— Host 端。
 *
 * 两个真接口（参数取自实际抓包，少一个都返回 0 条）：
 *   1. POST /jwglxt/kbdy/cdkbdy_cxCdkbdyList.html   场地列表
 *   2. POST /jwglxt/kbdy/cdkbdy_cxCdKb.html         指定场地的课表
 *
 * 列表接口的坑：除了筛选条件，还必须带 jqGrid 的分页/排序参数
 * （_search、nd、time、queryModel.sortName=lh,cdbh），
 * 少了这些服务端返回 0 条而不是报错。
 *
 * 课表接口的坑：除 cd_id 外还要回传该场地的 xnmc/xqmmc/cdmc/cdbh/lh/xqmc/zws/cdlbmc，
 * 以及一组 xszd[...] 显示字段开关，否则拿不到完整课程信息。
 */
import { JwClient } from './jw-client.ts'

const PAGE_REF = '/jwglxt/kbdy/cdkbdy_cxCdkbdyIndex.html?gnmkdm=N214515&layout=default'

/** 场地列表里的一行。 */
export type RoomRow = {
  cd_id: string
  /** 场地名称，如「烹饪实训室」。 */
  name: string
  /** 场地编号，如 101103L012。 */
  cdbh: string
  /** 楼号/楼栋名。 */
  building: string
  /** 场地类别，如 教室 / 实训。 */
  category: string
  /** 座位数。 */
  seats: string
  /** 校区 id 与名称。 */
  xqh_id: string
  campus: string
  /** 所属院系。 */
  college: string
  xnm: string
  xqm: string
  xnmc: string
  xqmmc: string
}

export type RoomOption = { value: string; label: string }

export type RoomFilterOptions = {
  years: RoomOption[]
  terms: RoomOption[]
  campuses: RoomOption[]
  /** 教学楼：value 是楼栋代码（如 10108），不是名称。 */
  buildings: RoomOption[]
  current: { xnm: string; xqm: string; campus: string }
}

const str = (v: unknown): string =>
  typeof v === 'string' ? v.trim() : v === undefined || v === null ? '' : String(v)

/** 从页面 select 里解析选项。 */
function pickOptions(html: string, id: string): { values: RoomOption[]; selected: string } {
  const block = new RegExp(`<select[^>]*id="${id}"[^>]*>([\\s\\S]*?)</select>`).exec(html)
  if (block === null) return { values: [], selected: '' }
  const values: RoomOption[] = []
  let selected = ''
  for (const m of block[1].matchAll(/<option([^>]*)>([\s\S]*?)<\/option>/g)) {
    const attrs = m[1]
    const value = /value="([^"]*)"/.exec(attrs)?.[1] ?? ''
    const label = m[2].replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').trim()
    // 场地页的第一项是「---请选择---」，不是「全部」，同样按空值处理。
    if (value !== '' && !/^[-—]+.*选择.*[-—]+$/.test(label)) values.push({ value, label })
    if (/selected/.test(attrs) && value !== '') selected = value
  }
  return { values, selected }
}

/**
 * 教学楼选项：来自 query_cxJxlList（真实接口）。
 *
 * 关键：lh 参数要传**楼栋代码**（如 10108），不是楼栋名「图书馆」。
 * 传中文名时服务端静默返回 0 条 —— 这就是「一选教学楼就查不到」的原因。
 */
export async function fetchBuildingList(client: JwClient, campusId: string): Promise<RoomOption[]> {
  const raw = await client.request(
    `/jwglxt/query/query_cxJxlList.html?xqh_id=${encodeURIComponent(campusId)}&_=${Date.now()}`,
    { referer: PAGE_REF },
  )
  const list = JSON.parse(raw) as Record<string, unknown>[]
  if (!Array.isArray(list)) return []
  return list
    .filter(it => str(it.JXLDM) !== '')
    .map(it => ({ value: str(it.JXLDM), label: str(it.JXLMC) || str(it.JXLDM) }))
}

/** 场地页的筛选选项与当前学年学期。 */
export async function fetchRoomOptions(client: JwClient): Promise<RoomFilterOptions> {
  const html = await client.request(PAGE_REF)
  const years = pickOptions(html, 'xnm')
  const terms = pickOptions(html, 'xqm')
  const campuses = pickOptions(html, 'xqh_id')
  const campus = campuses.selected !== '' ? campuses.selected : (campuses.values[0]?.value ?? '')
  // 楼栋按校区从真实接口取；取不到就留空，不阻断场地列表本身。
  let buildings: RoomOption[] = []
  try {
    buildings = await fetchBuildingList(client, campus)
  } catch { /* 楼栋接口不可用时留空 */ }
  return {
    years: years.values,
    terms: terms.values,
    campuses: campuses.values,
    buildings,
    current: {
      xnm: years.selected !== '' ? years.selected : (years.values[0]?.value ?? ''),
      xqm: terms.selected !== '' ? terms.selected : (terms.values[0]?.value ?? ''),
      campus,
    },
  }
}

/** 单页上限：与班级课表一致，200 是本接口的稳定区间（500 会卡死）。 */
const ROOM_PAGE_SIZE = 200

/**
 * 查场地列表。
 *
 * 注意：xqh_id（校区）**必须有值**，留空时服务端返回 0 条而不是「全部校区」。
 * 这是场地接口特有的行为（班级接口留空是全部），所以：
 *   - 用户没选校区时，默认用页面里的第一个校区
 *   - 单校区学校等效于「全部」，多校区时需要用户自己切换
 */
export async function fetchRoomRows(
  client: JwClient,
  filter: { xnm?: string; xqm?: string; campuses?: string; buildings?: string; zcd?: string } = {},
): Promise<RoomRow[]> {
  // 校区为空时退回第一个可选校区，否则接口返回 0 条。
  let campus = filter.campuses ?? ''
  if (campus === '') {
    const options = await fetchRoomOptions(client)
    campus = options.campuses[0]?.value ?? ''
  }
  const base: Record<string, string> = {
    xnm: filter.xnm ?? '', xqm: filter.xqm ?? '',
    xqh_id: campus, lh: filter.buildings ?? '',
    cdbh: '', cdlbid: '', cdejlbid: '', kkbm_id: '', xb_id: '', kkxb_id: '', jg_id: '',
    // zcd 传周次（"3" 或 "1-3"）时，只返回该周有课的场地；空表示全部周次。
    cdzt: '1', zcd: filter.zcd ?? '', kbsjlyqz: '', cdkyzt: '', sydx_id: '', ccdm: '', kclbdm: '', sjly: '',
    // 这四项缺一不可，缺了服务端静默返回 0 条
    _search: 'false',
    time: '0',
    'queryModel.sortName': 'lh,cdbh',
    'queryModel.sortOrder': 'asc',
  }

  const fetchPage = async (page: number): Promise<{ items: Record<string, unknown>[]; total: number }> => {
    const raw = await client.request('/jwglxt/kbdy/cdkbdy_cxCdkbdyList.html', {
      method: 'POST',
      data: {
        ...base,
        nd: String(Date.now()),
        'queryModel.showCount': String(ROOM_PAGE_SIZE),
        'queryModel.currentPage': String(page),
      },
      ajax: true, referer: PAGE_REF,
    })
    const parsed = JSON.parse(raw) as { items?: Record<string, unknown>[]; totalResult?: unknown }
    return { items: parsed.items ?? [], total: Number.parseInt(str(parsed.totalResult), 10) || 0 }
  }

  const first = await fetchPage(1)
  const collected = [...first.items]
  const MAX_PAGES = 50
  if (first.total > collected.length) {
    const pages = Math.ceil(first.total / ROOM_PAGE_SIZE)
    if (pages > MAX_PAGES) {
      throw new Error(`场地数量异常（${first.total} 个），已停止加载以免数据不完整，请缩小筛选范围`)
    }
    for (let page = 2; page <= pages; page += 1) {
      const next = await fetchPage(page)
      if (next.items.length === 0) break
      collected.push(...next.items)
      if (collected.length >= first.total) break
    }
  }

  const rows: RoomRow[] = []
  for (const it of collected) {
    const cdId = str(it.cd_id)
    if (cdId === '') continue
    rows.push({
      cd_id: cdId,
      name: str(it.cdmc),
      cdbh: str(it.cdbh),
      building: str(it.lh),
      category: str(it.cdlbmc),
      seats: str(it.zws) || str(it.kszws),
      xqh_id: str(it.xqh_id),
      campus: str(it.xqmc),
      college: str(it.jgmc),
      xnm: str(it.xnm),
      xqm: str(it.xqm),
      xnmc: str(it.xnmc),
      xqmmc: str(it.xqmmc),
    })
  }
  return rows
}

/**
 * 场地课表（原始 kbList）。
 *
 * 传 zcd 时只返回该周（或该区间）实际发生的课，且每门课的 zcd
 * 会被服务端改写成「N周」；不传则返回整学期课程与完整周次（如「3-17周(单)」）。
 */
export async function fetchRoomTimetableRaw(
  client: JwClient,
  row: RoomRow,
  zcd = '',
): Promise<{ kbList?: Record<string, unknown>[] }> {
  // 除 cd_id 外的这些字段必须与场地严格对应，全部原样来自列表行。
  const data: Record<string, string> = {
    xnm: row.xnm, xqm: row.xqm, xnmc: row.xnmc, xqmmc: row.xqmmc,
    cd_id: row.cd_id, cdlbmc: row.category, cdmc: row.name, bz: '',
    xqh_id: row.xqh_id, zws: row.seats,
    zcd, kbsjlyqz: '', ccdm: '', cdbh: row.cdbh,
    zxszjjs: 'false', kzlx: 'ck', lh: row.building, xqmc: row.campus,
    kclbdm: '', sjly: '',
    // 显示字段开关：课程号/时间/课程/教师/教学班组成 开，其余关
    'xszd[kch]': 'true', 'xszd[sj]': 'true', 'xszd[kc]': 'true', 'xszd[js]': 'true',
    'xszd[fx]': 'false', 'xszd[jszc]': 'false', 'xszd[jxb]': 'false', 'xszd[jxbzc]': 'true',
    'xszd[kcxzjc]': 'false', 'xszd[jxbrs]': 'false', 'xszd[xkrs]': 'false',
    'xszd[khfs]': 'false', 'xszd[cdjyxx]': 'false', 'xszd[zxxx]': 'false',
    'xszd[xkbz]': 'false', 'xszd[kcxszc]': 'false', 'xszd[zxs]': 'false',
    'xszd[zzrl]': 'false', 'xszd[kczxs]': 'false', 'xszd[ksfs]': 'false',
  }
  return client.requestJson<{ kbList?: Record<string, unknown>[] }>(
    '/jwglxt/kbdy/cdkbdy_cxCdKb.html',
    { method: 'POST', data, referer: PAGE_REF },
  )
}

/**
 * 从场地行反查楼栋**代码**。
 *
 * 列表行只有楼栋名（lh），没有代码，而查询要的是代码。
 * 所以用名称去楼栋列表里匹配，得到可提交的 value。
 * 这是「显示 name、提交 code」的唯一换算点。
 */
export function buildingNameToCode(buildings: readonly RoomOption[], name: string): string {
  return buildings.find(option => option.label === name)?.value ?? name
}
