/**
 * 「我带的班级」清单。
 *
 * 教务接口只返回全校班级，没有「这个班是不是我带的」字段，
 * 所以这件事只能由老师自己勾选一次，之后按勾选结果显示。
 *
 * 存在本机浏览器（与课表草稿、侧栏展开状态一致），键带版本号，
 * 将来结构变化时旧数据会被识别为不兼容而忽略，而不是解析出错。
 */
import { browserStorage } from './tree-expansion.ts'
import type { ClassRow } from './class-timetable-source.ts'

/** 存储键：带 v1，结构不兼容时直接换版本，避免读旧数据出错。 */
export const MY_CLASSES_STORAGE_KEY = 'dsh-codex-ui.my-classes.v1'

/**
 * 读取已保存的班级 id 列表。
 *
 * 返回 undefined 表示「还没设置过」（需要弹勾选框），
 * 返回空数组表示「设置过，但一个都没勾」——两者语义不同，
 * 不能混为一谈，否则用户取消全部勾选后每次进来都会再弹一次。
 */
export function readMyClassIds(): string[] | undefined {
  const storage = browserStorage()
  if (storage === undefined) return undefined
  const raw = storage.getItem(MY_CLASSES_STORAGE_KEY)
  if (raw === null) return undefined
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return undefined
    return parsed.filter((item): item is string => typeof item === 'string' && item !== '')
  } catch {
    // 数据损坏时当作没设置过，让用户重选一次，而不是白屏
    return undefined
  }
}

/** 保存勾选结果。写失败（如隐私模式禁用存储）只影响下次是否要重选。 */
export function writeMyClassIds(ids: readonly string[]): void {
  try {
    browserStorage()?.setItem(MY_CLASSES_STORAGE_KEY, JSON.stringify([...new Set(ids)]))
  } catch {
    // 存不下时功能仍可用，只是下次进入要重选
  }
}

/** 清空清单，让下次进入重新勾选。 */
export function clearMyClassIds(): void {
  try {
    browserStorage()?.removeItem(MY_CLASSES_STORAGE_KEY)
  } catch {
    /* 忽略：清不掉时下次仍按旧清单显示 */
  }
}

/**
 * 按勾选结果过滤班级列表。
 *
 * 用 bhId 匹配而不是班级名：同名班（不同年级/学院）必须区分开，
 * 否则勾了一个会连带显示另一个。
 * 已勾选但本次结果里不存在的班级会被自然忽略（如换了学期）。
 */
export function filterMyClasses(classes: readonly ClassRow[], ids: readonly string[]): ClassRow[] {
  if (ids.length === 0) return []
  const wanted = new Set(ids)
  return classes.filter(row => wanted.has(row.bhId))
}

/** 已勾选但当前学期列表里找不到的班级数量，用于提示「部分班级不在本学期」。 */
export function missingClassCount(classes: readonly ClassRow[], ids: readonly string[]): number {
  const present = new Set(classes.map(row => row.bhId))
  return ids.filter(id => !present.has(id)).length
}
