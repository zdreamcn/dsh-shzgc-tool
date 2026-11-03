/**
 * 从教务采集「校区 / 学院 / 专业 / 班级」到本地层级字典。
 *
 * ## 数据来源
 *
 * 走「班级课表」的班级清单接口（`jwSession.classTimetable`）。
 * 每一行班级记录里已经带了完整层级：
 *
 * ```json
 * { "bhId":"JDC002", "name":"光伏高23班", "grade":"2023",
 *   "major":"光伏工程技术", "college":"装备制造学院",
 *   "campus":"本校区", "students":"39" }
 * ```
 *
 * 所以**不需要逐个学院去拉专业列表** —— 一个学期拉一次班级清单，
 * 就知道全校的校区/学院/专业/班级构成了。
 *
 * ## 为什么 externalId 用名字而不是 id
 *
 * 班级有 `bhId`（可用）。但**专业没有 id** —— 班级清单里只有专业名。
 * 之前以为能拿到 `zyh_id`，实测该接口不返回。
 *
 * 于是专业用 `学院名/专业名` 当 externalId：
 *   - 学院不绑校区（需求），学院名在全校范围内唯一
 *   - 专业名在不同学院可能重复（比如两个学院都有「大数据技术」），
 *     所以要和学院名拼起来才唯一
 *
 * 代价：教务改专业名时会被当成新专业。考虑到改专业名很少见，
 * 而且旧的会留下（可以手工删），这个代价可以接受。
 *
 * ## 幂等
 *
 * 重复采集不会产生重复节点（`upsertNode` 按 externalId 匹配）。
 * 已经手工录过的同名节点会被**认领**并补上 externalId。
 */
import type { DatabaseSync } from 'node:sqlite'
import { jwSession } from './jw-session.ts'
import { upsertNode, type NodeKind } from './local-nodes.ts'

/** 采集范围：两个学年的所有学期（需求）。 */
const TERM_COMBOS = [
  { xnm: '2025', xqm: '3', label: '2025-2026 第1学期' },
  { xnm: '2025', xqm: '12', label: '2025-2026 第2学期' },
  { xnm: '2026', xqm: '3', label: '2026-2027 第1学期' },
  { xnm: '2026', xqm: '12', label: '2026-2027 第2学期' },
] as const

/** 采集结果。 */
export type CollectResult = {
  /** 每个学期的班级数，便于用户核对采集范围。 */
  terms: { label: string; classes: number }[]
  created: Record<NodeKind, number>
  /** 已存在、只更新了名字或补了 externalId 的条数。 */
  updated: number
  /** 采集失败的学期（不影响其它学期）。 */
  failures: string[]
}

/**
 * 采集并写入。
 *
 * 逐学期独立：某个学期拉取失败只记录、不中断 ——
 * 教务偶发超时很常见，不该让整次采集白做。
 */
export async function collectFromJw(db: DatabaseSync): Promise<CollectResult> {
  /* 教务采集只管学院树，宿舍树不在这里动，所以宿舍两项恒为 0 */
  const created: Record<NodeKind, number> = {
    campus: 0, college: 0, major: 0, class: 0,
    dormBuilding: 0, dormRoom: 0,
    majorSection: 0, majorCategory: 0, majorClass: 0, majorCode: 0,
  }
  let updated = 0
  const failures: string[] = []
  const terms: { label: string; classes: number }[] = []

  /* 班级按 bhId 去重：同一班级会出现在多个学期里 */
  const seenClass = new Set<string>()
  /* 已处理过的 学院/专业，避免每行都去 upsert 一次 */
  const seenCollege = new Map<string, string>()   // 学院名 → 节点 id
  const seenMajor = new Map<string, string>()     // 学院名/专业名 → 节点 id

  for (const combo of TERM_COMBOS) {
    let rows: Awaited<ReturnType<typeof jwSession.classTimetable>>['classes'] = []
    try {
      const result = await jwSession.classTimetable(undefined, { xnm: combo.xnm, xqm: combo.xqm })
      rows = result.classes
      terms.push({ label: combo.label, classes: rows.length })
    } catch (error) {
      failures.push(`${combo.label}：${error instanceof Error ? error.message : '拉取失败'}`)
      continue
    }

    for (const row of rows) {
      const campusName = row.campus.trim()
      const collegeName = row.college.trim()
      const majorName = row.major.trim()
      const className = row.name.trim()
      const classId = row.bhId.trim()

      // 校区：只有一个，且不参与层级
      if (campusName !== '') {
        const r = upsertNode(db, { kind: 'campus', name: campusName, externalId: campusName, source: 'jw' })
        if ('id' in r) r.created ? (created.campus += 1) : (updated += 1)
      }

      /*
       * 缺学院或专业名的班级直接跳过：
       * 挂不上层级就没法在「先选学院、再选专业」的界面里定位，
       * 硬塞会让字典里出现一串没有归属的孤儿班级。
       */
      if (collegeName === '' || majorName === '') continue

      // 学院
      let collegeId = seenCollege.get(collegeName)
      if (collegeId === undefined) {
        const r = upsertNode(db, { kind: 'college', name: collegeName, externalId: collegeName, source: 'jw' })
        if ('error' in r) { failures.push(`学院「${collegeName}」写入失败：${r.error}`); continue }
        collegeId = r.id
        seenCollege.set(collegeName, collegeId)
        r.created ? (created.college += 1) : (updated += 1)
      }

      // 专业：externalId 用「学院/专业」保证跨学院同名不冲突
      const majorKey = `${collegeName}/${majorName}`
      let majorId = seenMajor.get(majorKey)
      if (majorId === undefined) {
        const r = upsertNode(db, {
          kind: 'major', name: majorName, parentId: collegeId, externalId: majorKey, source: 'jw',
        })
        if ('error' in r) { failures.push(`专业「${majorKey}」写入失败：${r.error}`); continue }
        majorId = r.id
        seenMajor.set(majorKey, majorId)
        r.created ? (created.major += 1) : (updated += 1)
      }

      // 班级：按 bhId 去重
      if (classId === '' || className === '') continue
      if (seenClass.has(classId)) continue
      seenClass.add(classId)
      const r = upsertNode(db, {
        kind: 'class', name: className, parentId: majorId, externalId: classId, source: 'jw',
      })
      if ('error' in r) { failures.push(`班级「${className}」写入失败：${r.error}`); continue }
      r.created ? (created.class += 1) : (updated += 1)
    }
  }

  return { terms, created, updated, failures }
}
