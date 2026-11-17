/**
 * 字典层级校验：校区 / 学院 / 专业 / 班级 / 专业代码 / 宿舍楼 / 宿舍号。
 *
 * ## 为什么要单独一个文件
 *
 * 这一段是导入校验里最容易被漏掉、又最容易写错的部分 ——
 * 漏了它，老师填个不存在的班级也能导进去，之后各种统计对不上；
 * 写错了（比如宿舍号只按名字找），6 栋楼的「101室」会互相串。
 *
 * ## 关键点
 *
 * · **专业必须属于所选学院**、**班级必须属于所选专业** —— 逐级核对父子关系
 * · **宿舍号必须按「楼 + 房间名」找** —— 6 栋楼都有「101室」这类重名
 *   （实测 178 个名字重复），只按名字会命中别的楼，误报「不属于」
 */

import type { DictNode } from './import-compute.ts'

/** 字典节点（按 kind 分组）。 */
export type DictNodes = Record<string, DictNode[]>

/** 一条字典校验错误。 */
export type DictError = {
  /** 字段的中文名（用于拼提示）。 */
  label: string
  /** 错误说明。 */
  message: string
}

/**
 * 校验一行数据里的字典字段。
 *
 * @param data  一行数据（字段名 → 值）
 * @param nodes 字典节点
 * @returns 错误列表（空 = 全部有效）
 */
export function validateDictNodes(
  data: Record<string, string>,
  nodes: DictNodes,
): DictError[] {
  const errors: DictError[] = []

  const names = (kind: string): DictNode[] => nodes[kind] ?? []
  const find = (kind: string, name: string): DictNode | undefined =>
    names(kind).find(node => node.name === name)

  /**
   * 按「名字 + 父级 id」找节点。
   *
   * 宿舍号必须这样找 —— 6 栋楼都有「101室」，只按名字会命中别的楼。
   */
  const findChild = (kind: string, name: string, parentId: string): DictNode | undefined =>
    names(kind).find(node => node.name === name
      && (node.parentId ?? '') === parentId)

  /* -------- 校区 -------- */
  const campus = (data['campus'] ?? '').trim()
  if (campus !== '' && find('campus', campus) === undefined) {
    errors.push({ label: '校区', message: `「${campus}」不是有效的校区` })
  }

  /* -------- 学院 → 专业 -------- */
  const collegeName = (data['college'] ?? '').trim()
  const majorName = (data['major'] ?? '').trim()
  const className = (data['className'] ?? '').trim()
  /*
   * 专业代码是**自动算**的（按专业名从字典里匹配），不是老师填的。
   *
   * 算出来的值是 `460705` 这种纯代码，而字典里的节点名是
   * `460705 汽车造型与改装技术` —— 拿纯代码去精确匹配必然失败。
   * 后端也是这么处理的：Excel 里这一格是空的，算出来的值不再回查字典。
   */
  const codeName = ''


  const college = collegeName === '' ? undefined : find('college', collegeName)
  if (collegeName !== '' && college === undefined) {
    errors.push({ label: '学院', message: `「${collegeName}」不是有效的学院` })
  }

  const major = majorName === '' ? undefined : find('major', majorName)
  if (majorName !== '' && major === undefined) {
    errors.push({ label: '专业', message: `「${majorName}」不是有效的专业` })
  } else if (major !== undefined && college !== undefined
    && (major.parentId ?? '') !== college.id) {
    errors.push({
      label: '专业',
      message: `「${majorName}」不属于学院「${collegeName}」，请重新选`,
    })
  }

  /* -------- 班级 -------- */
  if (className !== '') {
    const classNode = find('class', className)
    if (classNode === undefined) {
      errors.push({ label: '班级', message: `「${className}」不是有效的班级` })
    } else if (major !== undefined && (classNode.parentId ?? '') !== major.id) {
      errors.push({
        label: '班级',
        message: `「${className}」不属于专业「${majorName}」，请重新选`,
      })
    }
  }

  /* -------- 专业代码 -------- */
  if (codeName !== '') {
    const codeNode = find('majorCode', codeName)
    if (codeNode === undefined) {
      errors.push({ label: '专业代码', message: `「${codeName}」不是有效的专业代码` })
    } else if (major !== undefined && (codeNode.parentId ?? '') !== major.id) {
      errors.push({
        label: '专业代码',
        message: `「${codeName}」不属于专业「${majorName}」，请重新选`,
      })
    }
  }

  /* -------- 宿舍楼 → 宿舍号 -------- */
  const buildingName = (data['dormBuilding'] ?? '').trim()
  const roomName = (data['dormRoom'] ?? '').trim()
  if (buildingName !== '') {
    const building = find('dormBuilding', buildingName)
    if (building === undefined) {
      errors.push({ label: '宿舍楼', message: `「${buildingName}」不是有效的宿舍楼` })
    } else if (roomName !== '') {
      const room = findChild('dormRoom', roomName, building.id)
      if (room === undefined) {
        errors.push({
          label: '宿舍号',
          message: `「${roomName}」不是「${buildingName}」的房间`,
        })
      }
    }
  }

  return errors
}
