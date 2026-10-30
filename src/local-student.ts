/**
 * 学生资料 —— 本地自建数据（Host 端）。
 *
 * 学校的学工系统不好用，所以这里另起一套：老师自己录入、批量导入学生资料，
 * 存在本机 Profile 目录下，不依赖任何上游接口。
 *
 * 存储：`<profile>/.dsh-student-local.json`
 *   {
 *     version: 1,
 *     updatedAt: "...",
 *     students: [ { id, 姓名, 学号, ... } ]
 *   }
 *
 * 为什么字段用中文键而不是英文：
 *   这份数据是给老师自己维护的，导入的 Excel 表头就是中文。用中文键省掉
 *   一层映射，也避免「表头改了映射对不上」这类问题。字段集合由界面里的
 *   列定义决定（`LOCAL_STUDENT_FIELDS`），存的数据允许只有部分字段。
 *
 * 写入沿用教务凭据那套「临时文件 + 原子落位」的做法，
 * 并且在 rename 失败时降级为直接覆盖（Windows 上文件被占用时会 EPERM）。
 */
import { chmod, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { dirname, join, resolve } from 'node:path'
import { resolveProfileDir } from './jw-credentials.ts'

export const LOCAL_STUDENT_FILE = '.dsh-student-local.json'
export const LOCAL_STUDENT_VERSION = 1

/**
 * 本地学生的字段定义（顺序即界面列顺序）。
 *
 * 只放老师真会用的：身份、班级、联系方式、家庭住址、备注。
 * 想加字段就改这里，读写两边都跟着走，不用改存储格式。
 */
export const LOCAL_STUDENT_FIELDS = [
  { key: 'name', label: '姓名', required: true },
  { key: 'studentNo', label: '学号', required: false },
  { key: 'gender', label: '性别', required: false },
  { key: 'idCard', label: '身份证号', required: false },
  { key: 'className', label: '班级', required: false },
  { key: 'major', label: '专业', required: false },
  { key: 'phone', label: '本人电话', required: false },
  { key: 'parentPhone', label: '家长电话', required: false },
  { key: 'address', label: '家庭住址', required: false },
  { key: 'note', label: '备注', required: false },
] as const

export type LocalStudentFieldKey = typeof LOCAL_STUDENT_FIELDS[number]['key']

/** 一条本地学生记录：字段都可空，但一定有 id 和 name。 */
export type LocalStudent = { id: string } & Partial<Record<LocalStudentFieldKey, string>> & { name: string }

type StoredLocalStudents = {
  version: number
  updatedAt: string
  students: LocalStudent[]
}

/** 本地学生数据文件路径：跟随当前运行的 Profile。 */
export function localStudentPath(profileDir?: string): string {
  return resolve(profileDir ?? resolveProfileDir(), LOCAL_STUDENT_FILE)
}

/** 单个字段的最大长度，避免异常输入把文件撑爆。 */
const MAX_FIELD_LENGTH = 500

function clean(value: unknown): string {
  if (typeof value !== 'string') {
    if (typeof value === 'number') return String(value)
    return ''
  }
  const text = value.trim()
  return text.length > MAX_FIELD_LENGTH ? text.slice(0, MAX_FIELD_LENGTH) : text
}

/** 把任意输入规整成一条合法记录；姓名是必填，没有就丢弃。 */
export function normalizeStudent(raw: unknown, id?: string): LocalStudent | undefined {
  if (raw === null || typeof raw !== 'object') return undefined
  const record = raw as Record<string, unknown>
  const student: Record<string, string> = {}
  for (const field of LOCAL_STUDENT_FIELDS) {
    /*
     * 允许上游用中文标签当键（导入 Excel 时常见），也允许用英文 key。
     * 先试 key、再试中文标签 —— 注意用「非空」判断而不是 `??`，
     * 因为空串不是 null，`??` 不会回落到标签，会导致导入时读不到值。
     */
    const byKey = clean(record[field.key])
    const value = byKey !== '' ? byKey : clean(record[field.label])
    if (value !== '') student[field.key] = value
  }
  const name = clean(student.name)
  if (name === '') return undefined
  const generated = id ?? clean(record.id) ?? ''
  return {
    id: generated !== '' ? generated : randomUUID(),
    ...student,
    name,
  } as LocalStudent
}

function parseStored(text: string): LocalStudent[] {
  let payload: unknown
  try {
    payload = JSON.parse(text) as unknown
  } catch {
    return []
  }
  if (payload === null || typeof payload !== 'object') return []
  const students = (payload as Record<string, unknown>).students
  if (!Array.isArray(students)) return []
  const result: LocalStudent[] = []
  const seen = new Set<string>()
  for (const item of students) {
    const student = normalizeStudent(item)
    if (student === undefined || seen.has(student.id)) continue
    seen.add(student.id)
    result.push(student)
  }
  return result
}

/** 读全部本地学生；文件不存在或损坏时返回空数组（不抛错，界面照常可用）。 */
export async function readLocalStudents(path = localStudentPath()): Promise<LocalStudent[]> {
  try {
    return parseStored(await readFile(path, 'utf8'))
  } catch {
    return []
  }
}

/** 原子落盘：先写临时文件再 rename，失败则降级为直接覆盖。 */
async function persist(path: string, students: LocalStudent[]): Promise<void> {
  const stored: StoredLocalStudents = {
    version: LOCAL_STUDENT_VERSION,
    updatedAt: new Date().toISOString(),
    students,
  }
  const content = `${JSON.stringify(stored, null, 2)}\n`
  await mkdir(dirname(path), { recursive: true })
  // 注意：不要用 `.${basename}` 那种写法 —— 目标名本身以点开头，
  // 会得到 `..xxx` 前缀，Windows 的 rename 会直接 EPERM。
  const temporary = join(dirname(path), `.dsh-tmp-${process.pid}-${randomUUID()}.json`)
  await writeFile(temporary, content, 'utf8')
  try { await chmod(temporary, 0o600) } catch { /* Windows 上无意义 */ }
  try {
    await rename(temporary, path)
    return
  } catch {
    // 落位失败（文件被占用等）：清掉临时文件，直接覆盖目标
  }
  await unlink(temporary).catch(() => { /* 可能已不存在 */ })
  await writeFile(path, content, 'utf8')
}

/** 串行化写入，避免并发保存互相覆盖。 */
let writeQueue: Promise<void> = Promise.resolve()

/** 用给定列表整体覆盖（导入、批量编辑都走它）。 */
export async function writeLocalStudents(students: LocalStudent[], path = localStudentPath()): Promise<LocalStudent[]> {
  const clean: LocalStudent[] = []
  const seen = new Set<string>()
  for (const item of students) {
    const student = normalizeStudent(item, item.id)
    if (student === undefined || seen.has(student.id)) continue
    seen.add(student.id)
    clean.push(student)
  }
  writeQueue = writeQueue.then(async () => { await persist(path, clean) })
  await writeQueue
  return clean
}

/** 新增一条；返回写入后的完整列表。 */
export async function addLocalStudent(input: unknown, path = localStudentPath()): Promise<LocalStudent[]> {
  const student = normalizeStudent(input)
  if (student === undefined) throw new Error('「姓名」不能为空。')
  const current = await readLocalStudents(path)
  return await writeLocalStudents([...current, student], path)
}

/** 按 id 更新一条；找不到就抛错，避免静默什么都没改。 */
export async function updateLocalStudent(
  id: string,
  patch: unknown,
  path = localStudentPath(),
): Promise<LocalStudent[]> {
  const current = await readLocalStudents(path)
  const index = current.findIndex(item => item.id === id)
  if (index < 0) throw new Error('找不到这条学生记录，可能已被删除。')
  const merged = { ...current[index], ...(patch !== null && typeof patch === 'object' ? patch : {}) }
  const next = normalizeStudent(merged, id)
  if (next === undefined) throw new Error('「姓名」不能为空。')
  const list = [...current]
  list[index] = next
  return await writeLocalStudents(list, path)
}

/** 按 id 删除；幂等，删不存在的也不报错。 */
export async function removeLocalStudent(id: string, path = localStudentPath()): Promise<LocalStudent[]> {
  const current = await readLocalStudents(path)
  return await writeLocalStudents(current.filter(item => item.id !== id), path)
}

/**
 * 批量导入。
 *
 * 接受两种输入：已经解析好的对象数组，或者一段 CSV 文本。
 * CSV 优先按表头中文名匹配字段（老师从 Excel 导出来的就是中文表头），
 * 认不出来的列直接忽略，不会因为多一列就整批失败。
 */
export async function importLocalStudents(
  input: { rows?: unknown[]; csv?: string },
  path = localStudentPath(),
): Promise<{ added: number; skipped: number; students: LocalStudent[] }> {
  const rows: unknown[] = []
  if (Array.isArray(input.rows)) {
    rows.push(...input.rows)
  } else if (typeof input.csv === 'string' && input.csv.trim() !== '') {
    const lines = input.csv.split(/\r?\n/).filter(line => line.trim() !== '')
    if (lines.length >= 2) {
      const headers = splitCsvLine(lines[0]!)
      for (const line of lines.slice(1)) {
        const cells = splitCsvLine(line)
        const record: Record<string, string> = {}
        headers.forEach((header, index) => {
          record[header] = cells[index] ?? ''
        })
        rows.push(record)
      }
    }
  }

  const current = await readLocalStudents(path)
  const merged = [...current]
  let added = 0
  let skipped = 0
  for (const row of rows) {
    const student = normalizeStudent(row)
    if (student === undefined) {
      skipped += 1
      continue
    }
    merged.push(student)
    added += 1
  }
  const students = await writeLocalStudents(merged, path)
  return { added, skipped, students }
}

/** 极简 CSV 行拆分：支持双引号包裹与转义引号。 */
function splitCsvLine(line: string): string[] {
  const cells: string[] = []
  let current = ''
  let quoted = false
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index]!
    if (quoted) {
      if (char === '"') {
        if (line[index + 1] === '"') {
          current += '"'
          index += 1
        } else {
          quoted = false
        }
      } else {
        current += char
      }
      continue
    }
    if (char === '"') {
      quoted = true
    } else if (char === ',' || char === '\t') {
      cells.push(current.trim())
      current = ''
    } else {
      current += char
    }
  }
  cells.push(current.trim())
  return cells
}
