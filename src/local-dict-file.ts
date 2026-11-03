/**
 * 字典数据的存储层：**插件目录下的 JSON 文件**。
 *
 * ## 为什么不放数据库
 *
 * 需求：字典（学院/专业/班级/专业代码/宿舍/民族/入学年级）要
 * **跟插件走** —— 重装插件、换电脑都能带过去。
 *
 * 学生数据仍在 `C:\shzgczyjsxy_tool\students.db`（会不断增长、还带照片，
 * 不适合放进插件包）。两份数据分开存，各管各的。
 *
 * ## 位置与降级
 *
 * 优先写 **插件目录** `data/dict.json`：
 *
 * ```
 * shzgczyjsxy-tool/data/dict.json
 * ```
 *
 * 但如果插件被打包成 `.asar`（只读归档）或安装在受保护目录，
 * 写就会失败。那种情况**降级**到：
 *
 * ```
 * C:\shzgczyjsxy_tool\dict.json
 * ```
 *
 * 界面上会显示当前用的是哪个路径，用户可以自己判断
 * 「这份数据跟不跟插件走」。
 *
 * ## 写入安全
 *
 * 沿用教务凭据那套「临时文件 + 原子落位」：先写 `.tmp` 再 rename，
 * 中途崩掉也不会留下半个坏文件。rename 失败（Windows 上文件被占用）
 * 时降级为直接覆盖。
 */
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { toolHome } from './local-db.ts'

/** 字典文件的版本号，将来改结构时用。 */
export const DICT_FILE_VERSION = 1

/** 字典里存的所有分区。 */
export type DictFile = {
  version: number
  /** 最后更新时间。 */
  updatedAt: string
  /** 这份数据是自己生成的吗（首次从内置数据初始化）。 */
  seededAt?: string
  /** 层级节点（校区/学院/专业/班级/宿舍楼/宿舍号/专业代码四层）。 */
  nodes: DictNodeRow[]
  /** 扁平字典（民族/入学年级）。 */
  dicts: Record<string, string[]>
}

/** 存进 JSON 的节点行（字段与原来 node 表一致，便于平滑迁移）。 */
export type DictNodeRow = {
  id: string
  kind: string
  name: string
  parentId: string
  externalId: string
  sortOrder: number
  source: string
}

/** 数据放哪。 */
export type DictLocation = {
  /** 文件完整路径。 */
  file: string
  /** 'plugin' = 插件目录（跟插件走）；'fallback' = C 盘（不跟插件走）。 */
  where: 'plugin' | 'fallback'
  /** 是不是只读（插件目录不可写时会指向降级位置，这里为 false）。 */
  writable: boolean
}

/**
 * 插件目录。
 *
 * Host 侧是 ESM（`format: ['esm']`），所以 `import.meta.dirname` 可用。
 * 产物在 `lib/` 下，插件根目录是它的上一级。
 */
function pluginRoot(): string {
  try {
    /* lib/index.mjs → 插件根目录 */
    const here = import.meta.dirname
    if (typeof here === 'string' && here !== '') return resolve(here, '..')
  } catch {
    /* 拿不到就往后走降级逻辑 */
  }
  return ''
}

/** 插件目录里的字典文件路径（空串表示定位不到插件目录）。 */
function pluginDictFile(): string {
  const root = pluginRoot()
  return root === '' ? '' : join(root, 'data', 'dict.json')
}

/** 降级位置：C 盘的工具目录。 */
function fallbackDictFile(): string {
  return join(toolHome(), 'dict.json')
}

/** 探测某个目录能不能写（真写一个临时文件试，比查权限位可靠）。 */
function canWriteIn(dir: string): boolean {
  try {
    mkdirSync(dir, { recursive: true })
    const probe = join(dir, `.write-probe-${process.pid}`)
    writeFileSync(probe, 'ok', 'utf8')
    unlinkSync(probe)
    return true
  } catch {
    return false
  }
}

/**
 * 决定当前用哪个位置。
 *
 * 规则：
 *   1. 插件目录能写 → 用它（数据跟插件走）
 *   2. 插件目录已经有 dict.json（即使现在不可写）→ 仍然读它，
 *      但写入会失败 → 这里返回 fallback 并标 writable:false
 *   3. 插件目录不可写且没文件 → 用降级位置
 */
export function resolveDictLocation(): DictLocation {
  const pluginFile = pluginDictFile()
  if (pluginFile !== '') {
    const pluginDir = dirname(pluginFile)
    if (canWriteIn(pluginDir)) {
      return { file: pluginFile, where: 'plugin', writable: true }
    }
    /*
     * 插件目录不可写：如果里面已有数据，读它只会读到旧数据、
     * 又写不进去，会造成「采集了但没保存」的假象 ——
     * 所以直接走降级位置，并在界面提示用户。
     */
  }
  const fallback = fallbackDictFile()
  const ok = canWriteIn(dirname(fallback))
  return { file: fallback, where: 'fallback', writable: ok }
}

/** 读字典文件；不存在返回 undefined。 */
export function readDictFile(file: string): DictFile | undefined {
  if (!existsSync(file)) return undefined
  try {
    const raw = readFileSync(file, 'utf8')
    const parsed = JSON.parse(raw) as Partial<DictFile>
    if (!Array.isArray(parsed.nodes)) return undefined
    return {
      version: typeof parsed.version === 'number' ? parsed.version : DICT_FILE_VERSION,
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : '',
      seededAt: typeof parsed.seededAt === 'string' ? parsed.seededAt : undefined,
      nodes: parsed.nodes,
      dicts: (parsed.dicts ?? {}) as Record<string, string[]>,
    }
  } catch {
    /* 文件坏了当成没有 —— 上层会用内置数据重建 */
    return undefined
  }
}

/**
 * 原子写入字典文件。
 *
 * 先写 `.tmp` 再 rename：中途崩掉不会留下半个坏文件。
 * rename 在 Windows 上可能因文件被占用失败，那时降级为直接覆盖。
 */
export function writeDictFile(file: string, data: DictFile): void {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.tmp`
  const text = JSON.stringify(data, null, 1)
  writeFileSync(tmp, text, 'utf8')
  try {
    renameSync(tmp, file)
  } catch {
    /* Windows 上目标被占用时 rename 会失败，退一步直接写 */
    writeFileSync(file, text, 'utf8')
    try { unlinkSync(tmp) } catch { /* 忽略 */ }
  }
}

/** 当前字典文件的路径（给界面显示用）。 */
export function dictFilePath(): DictLocation {
  return resolveDictLocation()
}
