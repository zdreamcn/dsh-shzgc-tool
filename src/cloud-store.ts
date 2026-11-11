/**
 * 学生数据存储层 —— **云端版**。
 *
 * ## 和 local-store.ts 的关系
 *
 * 两者**函数名和返回结构尽量一致**，差别只有：
 *   • 这里的函数都是 **async**（网络请求）
 *   • 不需要 `db` 参数（连接信息在 CloudConfig 里）
 *
 * 目的：`index.ts` 的路由只需加 `await`、去掉 `localStoreDb` 参数，
 * 其余逻辑（返回什么给前端）一行不改。
 *
 * ## 为什么不直接删掉 local-store.ts
 *
 * 本机的 SQLite 代码保留，将来如果要支持离线版能快速切回。
 * 但现在**所有读写都走云端**（需求：只用云端）。
 *
 * ## 字段名转换
 *
 * 前端/本机用 camelCase（`studentNo`），云端 API 也用 camelCase（Pydantic alias）。
 * 所以**不需要转换**，直接透传。
 */
import type { LocalStudentRecord } from './local-store.ts'
import * as cloud from './cloud-api.ts'
import { CloudError, readCloudConfig, type CloudConfig } from './cloud-api.ts'
import { createHash } from 'node:crypto'
import { readXsgSession } from './xsg-session.ts'

/** 校验错误（和 local-store 的返回形状一致）。 */
export type StoreError = { error: string; fieldErrors?: Record<string, string> }

/** 取当前云端配置。每次调用都读一次 —— 配置可能在运行中改了。 */
function config(): CloudConfig {
  return readCloudConfig()
}

/**
 * 云端返回的学生对象 → 本机 LocalStudentRecord 的形状。
 *
 * 主要差别：云端多了 `id`/`createdAt`/`updatedAt` 之外的字段（如 `updatedBy`），
 * 以及可能返回数字/空值。这里统一转成字符串，避免前端类型错乱。
 */
function toRecord(raw: Record<string, unknown>): LocalStudentRecord {
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(raw)) {
    if (value === null || value === undefined) {
      out[key] = ''
    } else if (typeof value === 'string') {
      out[key] = value
    } else if (typeof value === 'number' || typeof value === 'boolean') {
      out[key] = String(value)
    } else {
      /* 嵌套对象（理论上不会有）跳过 */
      out[key] = ''
    }
  }
  return out as LocalStudentRecord
}

/**
 * 云端错误 → StoreError。
 *
 * 后端已经把「哪个字段重复」这类信息写进 detail，直接用。
 * 但**字段级错误**（422 的 detail 数组）要拆成 fieldErrors，
 * 前端才能在对应输入框下逐个标红。
 */
function toStoreError(cause: unknown): StoreError {
  if (cause instanceof CloudError) {
    return { error: cause.message }
  }
  return { error: cause instanceof Error ? cause.message : '云端操作失败' }
}

/* ------------------------------------------------------------------ */
/* 读                                                                  */
/* ------------------------------------------------------------------ */

/**
 * 列出学生。
 *
 * `keyword` 是**模糊搜索**（学号/姓名/班级任一命中）。
 * 云端 API 的支持是按字段筛选，所以这里把 keyword 同时传给三个字段 ——
 * 后端是 OR 关系（任一命中即返回）。
 */
/**
 * 拉学生列表。
 *
 * ## 参数从「一个关键词」改成「筛选条件对象」
 *
 * 旧签名是 `listStudents(keyword = '')`，而且**无关键词时会把全部学生
 * 一页页拉完**（几千条）。这在全校规模下是很实在的服务器压力，
 * 也正是用户反馈"进页面就加载全部学生"的根源。
 *
 * 另外旧实现的"有词就三个字段各查一次再合并"是绕法 ——
 * 后端本来就有 className / name / studentNo / idCard 四个参数，
 * 直接透传即可，还省掉两次多余请求。
 *
 * ## 现在的约定
 *
 * 调用方**必须**带至少一个条件（界面上已经拦住）。
 * 这里不再提供"无条件 = 拉全部"的分支 —— 那是要避免的负载。
 */
export async function listStudents(
  filter: {
    college?: string
    major?: string
    className?: string
    studentNo?: string
    name?: string
    idCard?: string
    page?: number
    pageSize?: number
  } = {},
): Promise<LocalStudentRecord[]> {
  const cfg = config()

  // 只留非空条件：后端对空串是「不筛」，少传更干净
  const query: Record<string, string | number> = {}
  for (const [key, value] of Object.entries(filter)) {
    if (typeof value === 'string') {
      if (value.trim() !== '') query[key] = value.trim()
    } else if (typeof value === 'number') {
      query[key] = value
    }
  }

  // 一次最多 200 条：够一个班用，单个响应也不会太大
  if (query.pageSize === undefined) query.pageSize = 200

  const res = await cloud.listStudents(cfg, query)
  return res.items.map(toRecord)
}

/** 查单条。 */
export async function getStudent(id: string): Promise<LocalStudentRecord | undefined> {
  try {
    const raw = await cloud.getStudent(config(), id)
    return toRecord(raw)
  } catch (cause) {
    if (cause instanceof CloudError && cause.status === 404) return undefined
    throw cause
  }
}

/* ------------------------------------------------------------------ */
/* 写                                                                  */
/* ------------------------------------------------------------------ */

/**
 * 新增学生。
 *
 * 返回形状和 local-store 的 addStudent 一致：
 *   { id } 或 { error }
 * 这样 index.ts 的路由不用改。
 */
export async function addStudent(input: Record<string, unknown>): Promise<{ id: string } | StoreError> {
  try {
    const raw = await cloud.createStudent(config(), input)
    const id = typeof raw.id === 'string' ? raw.id : ''
    if (id === '') return { error: '云端没有返回学生 ID' }
    return { id }
  } catch (cause) {
    return toStoreError(cause)
  }
}

/**
 * 修改学生。
 *
 * 云端用 PATCH（只传改动字段），但本机版传的是完整表单 ——
 * 这里原样传，后端 `exclude_unset` 会忽略没变的字段（虽然都传了也不算错）。
 */
export async function updateStudent(
  id: string, input: Record<string, unknown>,
): Promise<{ ok: true } | StoreError> {
  try {
    await cloud.patchStudent(config(), id, input)
    return { ok: true }
  } catch (cause) {
    return toStoreError(cause)
  }
}

/** 删除学生。返回是否真的删掉了。 */
export async function removeStudent(id: string): Promise<boolean> {
  try {
    const res = await cloud.deleteStudent(config(), id)
    return res.ok === true
  } catch (cause) {
    if (cause instanceof CloudError && cause.status === 404) return false
    throw cause
  }
}

/* ------------------------------------------------------------------ */
/* 字典                                                                */
/* ------------------------------------------------------------------ */

/** 云端字典节点（简化成前端用的形状）。 */
export type CloudNode = {
  id: string
  kind: string
  name: string
  parentId: string
  externalId: string
  sortOrder: number
  capacity?: number
  genderLimit?: string
}

/**
 * 字典缓存。
 *
 * 字典不常变（一个学期几次），但每次打开界面都要读 ——
 * 缓存在内存里，进程重启才失效。加一个短 TTL 兜底，
 * 采集后能较快看到新数据。
 *
 * ## ⚠️ **缓存必须按用户区分**
 *
 * 字典是**按人裁剪过的**：管理员的树里有全校 200+ 个班，
 * 老师的树里只有他自己管的几个班。
 *
 * 原来缓存不区分用户，进程里只存一份 —— 管理员登录一次之后，
 * 老师再登录就直接命中管理员那份缓存，**班级下拉里出现全校所有班**
 * （用户实测发现：「登录普通老师账号，依旧能显示筛选所有班级」）。
 *
 * 这不只是显示问题：界面上能选到别人的班，虽然最终查询会被后端的
 * 班级条件拦下，但老师会以为系统坏了。
 *
 * 现在把「登录 token 的指纹」作为缓存键 —— 换个人就是另一份缓存。
 */
let dictCache: { key: string; nodes: CloudNode[]; versionId: number; at: number } | undefined
const DICT_CACHE_MS = 60_000   // 1 分钟

/**
 * 缓存键：用当前登录 token 的指纹。
 *
 * 不直接存 token（那是凭据，不该散落在缓存键里），
 * 只取它的哈希前缀 —— 不同用户/不同登录一定是不同的串。
 * 没登录时返回空串，等于不缓存（匿名请求本来就该现查）。
 */
async function cacheKey(): Promise<string> {
  const session = await readXsgSession().catch(() => undefined)
  const token = session?.token ?? ''
  if (token === '') return ''
  return createHash('sha256').update(token).digest('hex').slice(0, 16)
}

/** 取整棵字典树（带缓存，**按用户区分**）。 */
export async function listAllNodes(): Promise<CloudNode[]> {
  const now = Date.now()
  const key = await cacheKey()
  if (key !== '' && dictCache !== undefined && dictCache.key === key
    && now - dictCache.at < DICT_CACHE_MS) {
    return dictCache.nodes
  }
  const tree = await cloud.getDictTree(config())
  const nodes: CloudNode[] = tree.nodes.map(node => ({
    id: node.id,
    kind: node.kind,
    name: node.name,
    parentId: node.parentId ?? '',
    externalId: '',
    sortOrder: node.sortOrder,
    capacity: node.capacity ?? undefined,
    genderLimit: node.genderLimit ?? undefined,
  }))
  // 未登录时不缓存 —— 匿名拿到的树可能是被拒的，留着重用会误导
  dictCache = key === '' ? undefined : { key, nodes, versionId: tree.versionId, at: now }
  return nodes
}

/**
 * 清掉字典缓存。
 *
 * 登录 / 退出时调 —— 换个人必须重新拉树，否则还是上一个人的班级。
 */
export function clearDictCache(): void {
  dictCache = undefined
}

/** 按种类筛节点。 */
export async function listNodes(kind?: string, parentId?: string): Promise<CloudNode[]> {
  let pool = await listAllNodes()
  if (kind !== undefined) pool = pool.filter(node => node.kind === kind)
  if (parentId !== undefined) pool = pool.filter(node => node.parentId === parentId)
  return pool
}

/**
 * 扁平字典（民族 / 入学年级 / 当前年级）。
 *
 * 和层级节点一样带缓存 —— 这几项几乎不变，但每次打开表单都要读。
 */
let valueCache: { values: Record<string, string[]>; at: number } | undefined
const VALUE_CACHE_MS = 60_000

export async function listDictValues(): Promise<Record<string, string[]>> {
  const now = Date.now()
  if (valueCache !== undefined && now - valueCache.at < VALUE_CACHE_MS) {
    return valueCache.values
  }
  const values = await cloud.getDictValues(config())
  valueCache = { values, at: now }
  return values
}

/** 清扁平字典缓存。 */
export function clearValueCache(): void {
  valueCache = undefined
}

/* ------------------------------------------------------------------ */
/* 照片                                                                */
/* ------------------------------------------------------------------ */

/**
 * 上传照片。
 *
 * 按需求：**照片要先选、保存时才落盘**（那个逻辑在前端）。
 * 所以这个函数由「保存学生」时调用，传的是 base64。
 */
export async function savePhoto(
  studentId: string, base64: string, ext: string,
): Promise<string | StoreError> {
  try {
    const data = Buffer.from(base64, 'base64')
    const mime = ext === 'png' ? 'image/png' : 'image/jpeg'
    const res = await cloud.uploadPhoto(config(), studentId, data, `photo.${ext}`, mime)
    return res.photo
  } catch (cause) {
    return toStoreError(cause)
  }
}

/**
 * 照片的完整 URL（给前端 `<img src>` 用）。
 *
 * 走 Nginx 直接发文件，不经过 Python —— 快很多。
 */
export function photoUrl(relative: string): string {
  const cfg = config()
  return cloud.photoUrl(cfg, relative)
}

/** 云端健康检查（设置界面用「测试连接」）。 */
export async function checkHealth(): Promise<{ ok: boolean; message: string }> {
  try {
    const res = await cloud.health(config())
    if (res.database !== 'connected') {
      return { ok: false, message: `数据库未连接（${res.database}）` }
    }
    if (res.dictVersion === null) {
      return { ok: true, message: '连接正常，但字典还没导入' }
    }
    return { ok: true, message: `连接正常（字典版本 ${res.dictVersion}）` }
  } catch (cause) {
    return { ok: false, message: cause instanceof Error ? cause.message : '连接失败' }
  }
}
