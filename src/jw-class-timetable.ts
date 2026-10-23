/**
 * 班级课表查询（N214505）—— Host 端。
 *
 * 两个真接口，来自实际抓包（HAR）确认：
 *   1. POST /jwglxt/kbdy/bjkbdy_cxBjkbdyTjkbList.html   班级列表（含筛选选项）
 *   2. POST /jwglxt/kbdy/bjkbdy_cxBjKb.html             指定班级的课表
 *
 * 关键坑：第 2 个接口除 xnm/xqm/bh_id 外，还必须带该班的
 * njdm_id / zyh_id / xnmc / xqmmc / zymc / jgmc / njmc / bj / xkrs / bh，
 * 任何一个错配就返回 0 条（不是报错，是静默空）。
 * 所以这些字段必须从第 1 个接口的行数据里原样透传，不能自己拼。
 */
import { JwClient } from './jw-client.ts'

const PAGE_REF = '/jwglxt/kbdy/bjkbdy_cxBjkbdyIndex.html?gnmkdm=N214505&layout=default'

/** 班级列表里的一行。 */
export type ClassRow = {
  /** 班级 id，用于查询课表。 */
  bh_id: string
  /** 班级名称。 */
  name: string
  /** 班级号（如 2025304701），课表接口要回传。 */
  bh: string
  /** 年级码，如 2025。 */
  njdm: string
  /** 年级名。 */
  njmc: string
  /** 专业 id。 */
  zyh_id: string
  /** 专业名。 */
  zymc: string
  /** 学院名。 */
  jgmc: string
  /** 校区 id。 */
  xqh_id: string
  /** 校区名。 */
  xqmc: string
  /** 学年、学期（该行所属）。 */
  xnm: string
  xqm: string
  xnmc: string
  xqmmc: string
  /** 在册人数。 */
  xkrs: string
  /** 课表名称。 */
  tjkbmc: string
}

export type ClassOption = { value: string; label: string }

/** 筛选下拉选项，全部来自教务页面，前端不写死。 */
export type ClassFilterOptions = {
  years: ClassOption[]
  terms: ClassOption[]
  grades: ClassOption[]
  colleges: ClassOption[]
  majors: ClassOption[]
  campuses: ClassOption[]
  /** 服务端标记的当前项，没有则为空串。 */
  current: { xnm: string; xqm: string }
}

function text(html: string, id: string): string {
  const m = new RegExp(`<select[^>]*id="${id}"[^>]*>([\\s\\S]*?)</select>`).exec(html)
  if (m === null) return ''
  return m[1]
}

/** 从页面 select 里解析选项（含 selected）。 */
function pickOptions(html: string, id: string): { values: ClassOption[]; selected: string } {
  const block = text(html, id)
  if (block === '') return { values: [], selected: '' }
  const values: ClassOption[] = []
  let selected = ''
  for (const m of block.matchAll(/<option([^>]*)>([\s\S]*?)<\/option>/g)) {
    const attrs = m[1]
    const value = /value="([^"]*)"/.exec(attrs)?.[1] ?? ''
    const label = m[2].replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').trim()
    if (value !== '') values.push({ value, label })
    if (/selected/.test(attrs) && value !== '') selected = value
  }
  return { values, selected }
}

const str = (v: unknown): string =>
  typeof v === 'string' ? v.trim() : v === undefined || v === null ? '' : String(v)

/**
 * 级联选项：校区 → 学院 → 专业 → 年级。
 *
 * 实测结论（都有接口依据，前端不自己过滤）：
 *   - 校区 / 学院：页面 select#xqh_id、select#jg_id
 *   - 专业：POST comm_cxZydmList.html 按 jg_id 过滤
 *   - 年级：教务没有独立接口，由班级记录里的 njdm_id 去重反推
 *
 * 所以改学院必须重新拉专业；改学院/专业必须重新拉年级和班级。
 */
export async function fetchMajors(client: JwClient, collegeId: string): Promise<ClassOption[]> {
  const raw = await client.request('/jwglxt/xtgl/comm_cxZydmList.html', {
    method: 'POST', data: { jg_id: collegeId }, ajax: true, referer: PAGE_REF,
  })
  const list = JSON.parse(raw) as Record<string, unknown>[]
  if (!Array.isArray(list)) return []
  const out: ClassOption[] = []
  const seen = new Set<string>()
  for (const it of list) {
    const value = str(it.zyh_id)
    if (value === '' || seen.has(value)) continue
    seen.add(value)
    out.push({ value, label: str(it.zymc) || value })
  }
  return out
}

/** 年级：从班级记录反推（按当前学院/专业过滤）。 */
export async function fetchGrades(
  client: JwClient,
  filter: { colleges?: string; majors?: string },
): Promise<ClassOption[]> {
  const raw = await client.request('/jwglxt/xtgl/comm_cxBjdmList.html', {
    method: 'POST',
    data: { jg_id: filter.colleges ?? '', zyh_id: filter.majors ?? '' },
    ajax: true, referer: PAGE_REF,
  })
  const list = JSON.parse(raw) as Record<string, unknown>[]
  if (!Array.isArray(list)) return []
  const seen = new Map<string, string>()
  for (const it of list) {
    const value = str(it.njdm_id) || str(it.njmc)
    if (value === '' || seen.has(value)) continue
    seen.set(value, str(it.njmc) || value)
  }
  // 年级倒序，新年级在前，符合教务习惯
  return [...seen].sort((a, b) => b[0].localeCompare(a[0])).map(([value, label]) => ({ value, label }))
}

/** 读班级课表页的页面骨架，取出筛选选项。 */
export async function fetchClassOptions(client: JwClient): Promise<ClassFilterOptions> {
  const html = await client.request(PAGE_REF)
  const years = pickOptions(html, 'xnm')
  const terms = pickOptions(html, 'xqm')
  return {
    years: years.values,
    terms: terms.values,
    grades: pickOptions(html, 'njdm_id').values,
    colleges: pickOptions(html, 'jg_id').values,
    majors: pickOptions(html, 'zyh_id').values,
    campuses: pickOptions(html, 'xqh_id').values,
    current: {
      xnm: years.selected !== '' ? years.selected : (years.values[0]?.value ?? ''),
      xqm: terms.selected !== '' ? terms.selected : (terms.values[0]?.value ?? ''),
    },
  }
}

/**
 * 查班级列表（N214505 的主列表）。
 *
 * 分页策略（有实测依据，别随手改大）：
 * 教务这个接口对 showCount 有硬阈值 —— 实测 450 正常（0.6 秒），
 * 500 会卡死 60 秒以上。这不是「数据量大就慢」，是 500 这个值本身踩到服务端限制。
 * 所以单页固定取一个安全值，再按 totalResult 逐页补齐：
 * 班级涨到 500、1000 也不会漏，只是多翻几页，不需要改代码。
 */
const CLASS_PAGE_SIZE = 200

export async function fetchClassRows(
  client: JwClient,
  filter: { xnm?: string; xqm?: string; grades?: string; colleges?: string; majors?: string; campuses?: string } = {},
): Promise<ClassRow[]> {
  const base: Record<string, string> = {
    xnm: filter.xnm ?? '', xqm: filter.xqm ?? '',
    xqh_id: filter.campuses ?? '', njdm_id: filter.grades ?? '',
    xb_id: '', jg_id: filter.colleges ?? '', zyh_id: filter.majors ?? '',
    zyfx_id: '', bh_id: '', xsdm: '', pyccdm: '', kclxdm: '', kclbdm: '',
    sfzhsjk: '', kbsjlyqz: '', zs: '', yf: '',
    sfcxxqh: (filter.campuses ?? '') !== '' ? '1' : '0',
    'queryModel.sortName': '', 'queryModel.sortOrder': 'asc',
  }
  const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : v === undefined || v === null ? '' : String(v))

  const fetchPage = async (page: number): Promise<{
    items: Record<string, unknown>[]
    total: number
  }> => {
    const raw = await client.request('/jwglxt/kbdy/bjkbdy_cxBjkbdyTjkbList.html', {
      method: 'POST',
      data: {
        ...base,
        'queryModel.showCount': String(CLASS_PAGE_SIZE),
        'queryModel.currentPage': String(page),
      },
      ajax: true, referer: PAGE_REF,
    })
    const parsed = JSON.parse(raw) as { items?: Record<string, unknown>[]; totalResult?: unknown }
    return {
      items: parsed.items ?? [],
      total: Number.parseInt(str(parsed.totalResult), 10) || 0,
    }
  }

  const first = await fetchPage(1)
  const collected = [...first.items]
  /*
   * 按真实总数翻页，不设「最多几页」这种静默上限。
   *
   * 只设一个防跑飞的硬护栏：页数超过这个数说明 totalResult 异常
   * （比如服务端返回了天文数字），此时宁可报错让人知道，
   * 也不能悄悄截断返回「看起来正常但少了班级」的列表。
   */
  const MAX_PAGES = 50
  if (first.total > collected.length) {
    const pages = Math.ceil(first.total / CLASS_PAGE_SIZE)
    if (pages > MAX_PAGES) {
      throw new Error(`班级数量异常（${first.total} 个），已停止加载以免数据不完整，请缩小筛选范围`)
    }
    for (let page = 2; page <= pages; page += 1) {
      const next = await fetchPage(page)
      if (next.items.length === 0) break
      collected.push(...next.items)
      if (collected.length >= first.total) break
    }
  }

  const rows: ClassRow[] = []
  for (const it of collected) {
    const bhId = str(it.bh_id)
    if (bhId === '') continue
    rows.push({
      bh_id: bhId,
      name: str(it.bjmc) || str(it.bj),
      bh: str(it.bh),
      njdm: str(it.njdm_id) || str(it.njdm),
      njmc: str(it.njmc) || str(it.njdm_id) || str(it.njdm),
      zyh_id: str(it.zyh_id),
      zymc: str(it.zymc),
      jgmc: str(it.jgmc),
      xqh_id: str(it.xqh_id),
      xqmc: str(it.xqmc),
      xnm: str(it.xnm),
      xqm: str(it.xqm),
      xnmc: str(it.xnmc),
      xqmmc: str(it.xqmmc),
      xkrs: str(it.xkrs),
      tjkbmc: str(it.tjkbmc),
    })
  }
  return rows
}

/** 某班的课表（原始 kbList）。 */
export async function fetchClassTimetableRaw(
  client: JwClient,
  row: ClassRow,
): Promise<{ kbList?: Record<string, unknown>[] }> {
  // 这些字段必须与班级严格对应，全部原样来自列表行。
  const data: Record<string, string> = {
    xnm: row.xnm, xqm: row.xqm,
    xnmc: row.xnmc, xqmmc: row.xqmmc,
    xqh_id: row.xqh_id, njdm_id: row.njdm, zyh_id: row.zyh_id,
    bh_id: row.bh_id,
    tjkbzdm: '1', tjkbzxsdm: '0',
    zymc: row.zymc, jgmc: row.jgmc, njmc: row.njmc, bj: row.name,
    xkrs: row.xkrs, jsxm: '', lxdh: '', bh: row.bh,
    zs: '', zxszjjs: 'false', akcxqjchb: 'false',
    xsdm: '', kclxdm: '', kclbdm: '', kbsjlyqz: '', yf: '',
    kzlx: 'ck', sfcxxqh: row.xqh_id !== '' ? '1' : '0',
  }
  return client.requestJson<{ kbList?: Record<string, unknown>[] }>(
    '/jwglxt/kbdy/bjkbdy_cxBjKb.html',
    { method: 'POST', data, referer: PAGE_REF },
  )
}
