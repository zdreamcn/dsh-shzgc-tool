/**
 * 教师课表查询（kbdy 模块，gnmkdm=N214510）。
 *
 * 与「教师个人课表」(kbcx/N2151) 的区别：这个模块能按任意老师查，
 * 所以既能看自己的，也能看别的老师；默认查当前登录账号本人。
 *
 * 两个接口：
 *   1. jskbdy_cxJskbdyList  —— 教师名册（jqGrid 分页）
 *   2. jskbdy_cxJsKb        —— 指定老师的课表
 *
 * 关键约束（实测）：
 *   - cxJsKb 的 jgh_id 是名册里那串哈希，不是工号；工号要单独传 jgh。
 *     jgh_id / jgh / xm / jgmc 四者必须来自名册同一行，否则查不到数据。
 *   - 学年学期必传，xnmc / xqmmc 这两个显示名也必须一起传。
 */
import type { JwClient } from './jw-client.ts'

export const TEACHER_PAGE_REF = '/jwglxt/kbdy/jskbdy_cxJskbdyIndex.html?gnmkdm=N214510&layout=default'

/**
 * 名册每页条数。
 *
 * 实测 277 人：showCount=400 一次取全约 0.43 秒；再大没必要、
 * 且教务在 500 附近会卡死（班级列表踩过），所以 400 是上限内的安全值。
 * 人数超过 400 时下面的翻页逻辑仍会补齐，不会漏人。
 */
export const TEACHER_PAGE_SIZE = 400

/** 页数上限：防止服务端 totalResult 异常时无限翻页。 */
export const MAX_TEACHER_PAGES = 10

export type TeacherRow = {
  /** 工号，登录账号就是它。 */
  jgh: string
  /** 名册里的哈希 id，查课表必须用它。 */
  jghId: string
  name: string
  college: string
  collegeId: string
}

/** 查询课表要的学年学期，四个值都要显式传。 */
export type TeacherTerm = {
  xnm: string
  xqm: string
  /** 学年显示名，如「2026-2027」。 */
  xnmc: string
  /** 学期显示名，如「1」。 */
  xqmmc: string
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : typeof value === 'number' ? String(value) : ''
}

function toRow(item: Record<string, unknown>): TeacherRow {
  return {
    jgh: str(item.jgh).trim(),
    jghId: str(item.jgh_id).trim(),
    name: str(item.xm).trim(),
    college: str(item.jgmc).trim(),
    collegeId: str(item.jg_id).trim(),
  }
}

/**
 * 教师名册。按 totalResult 翻页拉全，不截断：
 * 少返回老师会让「查不到某位老师」，比慢一点更糟。
 */
export async function fetchTeacherRows(
  client: JwClient,
  term: { xnm: string; xqm: string },
): Promise<TeacherRow[]> {
  const fetchPage = async (page: number): Promise<{ rows: TeacherRow[]; total: number }> => {
    const raw = await client.request('/jwglxt/kbdy/jskbdy_cxJskbdyList.html?gnmkdm=N214510', {
      method: 'POST',
      ajax: true,
      referer: TEACHER_PAGE_REF,
      data: {
        jgh: '', xnm: term.xnm, xqm: term.xqm, zcm: '', jsxb_id: '', jg_id: '', xqh_id: '',
        kkxb_id: '', kkbm_id: '', xzzw: '', tsxxkcxbj: '', xsdm: '', sfwp: '', zxsypkjs: 'false',
        kclxdm: '', kclbdm: '', zs: '', yf: '', jsdm_query: '', kbsjlyqz: '', xb_id: '', xsxy: '',
        ccdm: '', rkxy_id: '', drcx_id: '', jzglbm: '',
        // 这几项缺了服务端会按默认 15 条返回，翻页就没意义
        _search: 'false',
        nd: String(Date.now()),
        time: '0',
        'queryModel.showCount': String(TEACHER_PAGE_SIZE),
        'queryModel.currentPage': String(page),
        'queryModel.sortName': ' ',
        'queryModel.sortOrder': 'asc',
      },
    })
    const parsed = JSON.parse(raw) as { items?: Record<string, unknown>[]; totalResult?: unknown }
    const rows = (parsed.items ?? []).map(toRow).filter(row => row.jgh !== '' && row.jghId !== '')
    return { rows, total: Number.parseInt(str(parsed.totalResult), 10) || 0 }
  }

  const first = await fetchPage(1)
  const total = first.total
  const pages = Math.max(1, Math.ceil(total / TEACHER_PAGE_SIZE))
  if (pages > MAX_TEACHER_PAGES) {
    throw new Error(`教师人数异常（${total} 人），已停止加载以免名册不完整，请稍后重试`)
  }
  const rest: TeacherRow[] = []
  for (let page = 2; page <= pages; page += 1) {
    const next = await fetchPage(page)
    if (next.rows.length === 0) break
    rest.push(...next.rows)
  }

  // 同一工号只留一行（名册偶尔重复），保持稳定顺序。
  const seen = new Set<string>()
  const out: TeacherRow[] = []
  for (const row of [...first.rows, ...rest]) {
    if (seen.has(row.jgh)) continue
    seen.add(row.jgh)
    out.push(row)
  }
  return out
}

/**
 * 名册缓存：**固定用当前学期**取一次，会话内复用。
 *
 * 实测名册随学期变化（2026 有 277 人、2025 有 239 人、2024 及以后为 0），
 * 若按用户选中的学期取名册，查往年课表时名册会变空、连老师都选不出来。
 * 名册只用来认人，学期只作用于课表查询本身。
 */
const rosterCache = new Map<string, { rows: TeacherRow[]; at: number }>()
const ROSTER_TTL_MS = 10 * 60_000

export async function fetchTeacherRoster(
  client: JwClient,
  currentTerm: { xnm: string; xqm: string },
): Promise<TeacherRow[]> {
  const key = `${currentTerm.xnm}\u0000${currentTerm.xqm}`
  const hit = rosterCache.get(key)
  if (hit !== undefined && Date.now() - hit.at < ROSTER_TTL_MS) return hit.rows
  const rows = await fetchTeacherRows(client, currentTerm)
  if (rows.length > 0) rosterCache.set(key, { rows, at: Date.now() })
  return rows
}

/** 清掉名册缓存（重新登录或换学期时用）。 */
export function clearTeacherRosterCache(): void {
  rosterCache.clear()
}

/** 指定老师的课表（原始 kbList）。学期显示名由调用方按所选学期给出。 */
export async function fetchTeacherTimetableRaw(
  client: JwClient,
  teacher: TeacherRow,
  term: TeacherTerm,
): Promise<{ kbList?: Record<string, unknown>[] }> {
  return client.requestJson<{ kbList?: Record<string, unknown>[] }>(
    '/jwglxt/kbdy/jskbdy_cxJsKb.html?gnmkdm=N214510',
    {
      method: 'POST',
      referer: TEACHER_PAGE_REF,
      data: {
        xqh_id: '101',
        xnm: term.xnm,
        xqm: term.xqm,
        // jgh_id / jgh / xm / jgmc 必须同源，全部取自名册同一行
        jgh_id: teacher.jghId,
        xnmc: term.xnmc,
        xqmmc: term.xqmmc,
        jgmc: teacher.college,
        xm: teacher.name,
        jgh: teacher.jgh,
        rkxy: '', zs: '', xsdm: '', kclxdm: '', kclbdm: '', kbsjlyqz: '', kkbm_id: '',
        zxszjjs: 'false', djsktkb: '0', bxscxkc: '0', xsewkbnr: '0', sfwp: '', zxsypkjs: 'false',
        yf: '', ccdm: '', rkxy_id: '', kzlx: 'ck',
        // 显示字段开关：时间、地点、教学班组成 开；其余关（名称本来就随主数据返回）
        'xszd[kch]': 'false', 'xszd[sj]': 'true', 'xszd[cd]': 'true', 'xszd[fx]': 'false',
        'xszd[jxb]': 'false', 'xszd[jxbzc]': 'true', 'xszd[kcxzjc]': 'false',
        'xszd[jxbrs]': 'false', 'xszd[xkrs]': 'false', 'xszd[khfs]': 'false',
        'xszd[xkbz]': 'false', 'xszd[zxxx]': 'false', 'xszd[kcxszc]': 'false',
        'xszd[zxs]': 'false', 'xszd[cxbj]': 'false', 'xszd[zzrl]': 'false',
        'xszd[bkmc]': 'false', 'xszd[xq]': 'false', 'xszd[kczxs]': 'false',
        'xszd[ksfs]': 'false',
      },
    },
  )
}
