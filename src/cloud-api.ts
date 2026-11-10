/**
 * 云端 API 客户端（Host 端用）。
 *
 * ## 职责
 *
 * 封装对 `https://shzgczyjsxy-dsh.nobody.icu/api` 的所有请求。
 * 上层（cloud-store.ts）只调这里的函数，不关心 HTTP 细节。
 *
 * ## 为什么放在 Host 端
 *
 * 前端（浏览器）直接调云端有两个问题：
 *   ① 跨域 —— 需要云端配 CORS
 *   ② 令牌暴露 —— 认证信息会出现在浏览器里
 *
 * 由 Host 中转：Node 进程没有跨域限制，密钥也只存在服务器/本机，不进浏览器。
 * 代价是多一跳，但都在本机/内网，可忽略。
 *
 * ## 错误处理
 *
 * 统一抛 `CloudError`，带 HTTP 状态码和后端返回的 `detail`。
 * 上层据此决定提示什么。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { resolveProfileDir } from './jw-credentials.ts'
import { readXsgSession } from './xsg-session.ts'

/** 云端请求失败。 */
export class CloudError extends Error {
  constructor(
    message: string,
    /** HTTP 状态码；网络层失败时为 0。 */
    public readonly status: number,
  ) {
    super(message)
    this.name = 'CloudError'
  }
}

/** 云端配置。 */
export type CloudConfig = {
  /** 后端根地址，不含 /api。 */
  baseUrl: string
  /** 认证令牌（认证做完后才有）。现在恒为空串。 */
  token: string
}

/**
 * 默认地址 —— **本地开发后端**。
 *
 * 开发阶段所有读写都打本机 `start-api.bat` 起的服务，数据库是本地的
 * `shzgczyjsxy_dev`，不碰线上那台。这样改代码→构建→重开 DSH 就能看到效果，
 * 不用每次都打包上传、重启服务器。
 *
 * 要连线上时**不用改这里**，在界面上改地址即可
 * （学生资料 → 小石工云端数据 → 顶部连接条「查看」→「改地址」），
 * 配置写在 `<Profile>/cloud-config.json`，比代码优先。
 *
 * 上线发行时把这一行换回线上地址即可 —— 这是全项目唯一写死地址的地方。
 */
export const DEFAULT_CLOUD_BASE_URL = 'http://127.0.0.1:8000'

/** 线上正式环境地址。切回去时把上面那行换成这个。 */
export const PRODUCTION_CLOUD_BASE_URL = 'https://shzgczyjsxy-dsh.nobody.icu'

const CONFIG_FILE = 'cloud-config.json'
/** 请求超时：云端在国内，正常几十毫秒；超过 15 秒肯定有问题。 */
const TIMEOUT_MS = 15_000

/** 配置文件路径（跟随当前 Profile）。 */
export function cloudConfigPath(profileDir?: string): string {
  return join(profileDir ?? resolveProfileDir(), CONFIG_FILE)
}

/**
 * 读云端配置。
 *
 * 文件不存在或读不出来就用默认值 —— 让插件开箱即用，
 * 用户不用先去设置里填地址。
 *
 * ## token 从哪来
 *
 * 这个函数的 `token` 字段**不再从配置文件读**（那是早期占位）。
 * 真正的 token 由小石工账号登录产生，存在 `.dsh-xiaoshigong-session.json`
 * （见 `xsg-session.ts`），由 `request()` 在读配置之后叠加进来。
 *
 * 为什么不在这里合并？因为 `readCloudConfig` 是**同步**的，
 * 而读会话文件是异步的。保持它同步（很多调用方依赖同步语义），
 * 把异步的 token 叠加放在真正发请求的地方。
 */
export function readCloudConfig(path = cloudConfigPath()): CloudConfig {
  try {
    const raw = readFileSync(path, 'utf8')
    const parsed = JSON.parse(raw) as unknown
    if (parsed !== null && typeof parsed === 'object') {
      const record = parsed as Record<string, unknown>
      const baseUrl = typeof record.baseUrl === 'string' ? record.baseUrl.trim() : ''
      const token = typeof record.token === 'string' ? record.token : ''
      return {
        baseUrl: baseUrl === '' ? DEFAULT_CLOUD_BASE_URL : baseUrl.replace(/\/+$/, ''),
        token,
      }
    }
  } catch {
    /* 文件不存在或损坏：走默认 */
  }
  return { baseUrl: DEFAULT_CLOUD_BASE_URL, token: '' }
}

/** 写云端配置。 */
export function writeCloudConfig(config: Partial<CloudConfig>, path = cloudConfigPath()): CloudConfig {
  const current = readCloudConfig(path)
  const next: CloudConfig = {
    baseUrl: (config.baseUrl ?? current.baseUrl).trim().replace(/\/+$/, '') || DEFAULT_CLOUD_BASE_URL,
    token: config.token ?? current.token,
  }
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, JSON.stringify({ ...next, updatedAt: new Date().toISOString() }, null, 1), 'utf8')
  return next
}

/** 文件是否存在（给界面判断要不要提示配置）。 */
export function cloudConfigExists(path = cloudConfigPath()): boolean {
  return existsSync(path)
}

/* ------------------------------------------------------------------ */
/* HTTP                                                                */
/* ------------------------------------------------------------------ */

/**
 * 取这次请求该用的 token。
 *
 * 顺序：小石工会话文件 → 配置里的 token（早期占位，现在恒空）。
 *
 * 为什么要异步读文件而不是缓存：token 在登录/退出时会变，
 * 缓存住就会出现「刚退出还能读数据」。会话文件几百字节，读一次可忽略。
 */
async function resolveAuthToken(config: CloudConfig): Promise<string> {
  const session = await readXsgSession().catch(() => undefined)
  if (session !== undefined && session.token !== '') return session.token
  return config.token
}

/** 拼完整 URL。 */
function url(base: string, path: string, query?: Record<string, string | number>): string {  const full = `${base}/api${path}`
  if (query === undefined) return full
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(query)) {
    if (value !== '' && value !== undefined) params.set(key, String(value))
  }
  const qs = params.toString()
  return qs === '' ? full : `${full}?${qs}`
}

/**
 * 发一个请求并解析 JSON。
 *
 * 统一处理：
 *   • 超时（AbortController）
 *   • 非 2xx → 抛 CloudError，带上后端的 detail
 *   • 网络失败 → 抛 CloudError，status 为 0
 */
async function request<T>(
  config: CloudConfig,
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  path: string,
  options: { query?: Record<string, string | number>; body?: unknown } = {},
): Promise<T> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  try {
    const headers: Record<string, string> = { accept: 'application/json' }
    if (options.body !== undefined) headers['content-type'] = 'application/json'
    /*
     * 认证头：优先用**小石工账号**的 token（存在 Host 的会话文件里），
     * 没有再退回配置里的 token（早期占位，现在恒为空）。
     *
     * 每次请求都读一次文件而不是缓存：token 会在登录/退出时变，
     * 缓存住就会出现「刚退出还能读数据」。会话文件很小，
     * 读一次几微秒，完全不是瓶颈。
     */
    const authToken = await resolveAuthToken(config)
    if (authToken !== '') headers.authorization = `Bearer ${authToken}`

    const response = await fetch(url(config.baseUrl, path, options.query), {
      method,
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal: controller.signal,
    })

    if (!response.ok) {
      /*
       * 后端错误格式是 FastAPI 的 {"detail": "..."}。
       * 422 时 detail 是数组（字段校验），取第一条的 msg 更友好。
       */
      let message = `云端返回 ${response.status}`
      try {
        const payload = await response.json() as { detail?: unknown }
        const detail = payload.detail
        if (typeof detail === 'string') {
          message = detail
        } else if (Array.isArray(detail) && detail.length > 0) {
          const first = detail[0] as { msg?: unknown; loc?: unknown }
          const field = Array.isArray(first.loc) ? first.loc.slice(1).join('.') : ''
          const text = typeof first.msg === 'string' ? first.msg : '校验失败'
          message = field === '' ? text : `${field}: ${text}`
        }
      } catch {
        /* 响应不是 JSON，保留默认消息 */
      }
      throw new CloudError(message, response.status)
    }

    /* 204 没有 body */
    if (response.status === 204) return undefined as T
    return await response.json() as T
  } catch (cause) {
    if (cause instanceof CloudError) throw cause
    if ((cause as Error).name === 'AbortError') {
      throw new CloudError('云端请求超时（15 秒），请检查网络', 0)
    }
    throw new CloudError(`连不上云端：${(cause as Error).message}`, 0)
  } finally {
    clearTimeout(timer)
  }
}

/** 健康检查。 */
export async function health(config: CloudConfig): Promise<{
  ok: boolean
  database: string
  dictVersion: number | null
}> {
  return await request(config, 'GET', '/health')
}

/* ------------------------------------------------------------------ */
/* 学生                                                                */
/* ------------------------------------------------------------------ */

export type CloudStudentList = {
  total: number
  page: number
  pageSize: number
  items: Record<string, unknown>[]
}

export async function listStudents(
  /*
   * `config` 默认自己读 —— 这样调用方可以**只传查询条件**：
   *     listStudents({ className: '学前高25-2班' })
   *
   * 之前没有默认值，Host 里写成 `cloudListStudents('')` 时，
   * 那个 `''` 被当成了 config（baseUrl 是 undefined）——
   * 因为都是位置参数，看不出错在哪。
   */
  config: CloudConfig = readCloudConfig(),
  query: {
    college?: string
    major?: string
    className?: string
    studentNo?: string
    name?: string
    idCard?: string
    page?: number
    pageSize?: number
  } = {},
): Promise<CloudStudentList> {
  const q: Record<string, string | number> = {}
  /* 只传非空值 —— 后端对空串是「不筛选」，但少传更干净 */
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== '') q[key] = value as string | number
  }
  return await request<CloudStudentList>(config, 'GET', '/students', { query: q })
}

export async function createStudent(config: CloudConfig, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  return await request(config, 'POST', '/students', { body: input })
}

export async function getStudent(config: CloudConfig, id: string): Promise<Record<string, unknown>> {
  return await request(config, 'GET', `/students/${id}`)
}

export async function patchStudent(
  config: CloudConfig, id: string, patch: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  return await request(config, 'PATCH', `/students/${id}`, { body: patch })
}

export async function deleteStudent(config: CloudConfig, id: string): Promise<{ ok: boolean; deleted: string }> {
  return await request(config, 'DELETE', `/students/${id}`)
}

/* ------------------------------------------------------------------ */
/* 字典                                                                */
/* ------------------------------------------------------------------ */

export type CloudDictNode = {
  id: string
  kind: string
  name: string
  parentId: string | null
  sortOrder: number
  capacity: number | null
  genderLimit: string | null
}

export type CloudDictTree = {
  versionId: number
  createdAt: string
  source: string
  nodes: CloudDictNode[]
}

export async function getDictTree(config: CloudConfig): Promise<CloudDictTree> {
  return await request<CloudDictTree>(config, 'GET', '/dict/nodes')
}

/**
 * 取扁平字典（民族 / 入学年级 / 当前年级）。
 *
 * 返回形如 `{"nation": ["汉族", ...], "enrollYear": ["2024级", ...]}`。
 * 一次拿全部 —— 数据量很小（几十条）。
 */
export async function getDictValues(config: CloudConfig): Promise<Record<string, string[]>> {
  return await request<Record<string, string[]>>(config, 'GET', '/dict/values')
}

export async function importDict(
  config: CloudConfig,
  payload: { source: string; note: string; nodes: Record<string, unknown>[] },
): Promise<Record<string, number>> {
  return await request(config, 'POST', '/dict/import', { body: payload })
}

/* ------------------------------------------------------------------ */
/* 照片                                                                */
/* ------------------------------------------------------------------ */

/**
 * 上传照片（multipart）。
 *
 * 不走 request() —— 那个发 JSON，照片要发二进制。
 */
export async function uploadPhoto(
  config: CloudConfig, studentId: string, data: Uint8Array, filename: string, mime: string,
): Promise<{ ok: boolean; photo: string; size: number }> {
  const form = new FormData()
  /*
   * 复制到独立的 ArrayBuffer 再包成 Blob。
   * 直接把 Uint8Array 传给 Blob 会报类型错（TS 5.7+ 的 Uint8Array 泛型
   * 允许 SharedArrayBuffer，而 BlobPart 不接受）。
   */
  const bytes = new Uint8Array(data.length)
  bytes.set(data)
  form.append('file', new Blob([bytes.buffer], { type: mime }), filename)

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 60_000)   // 照片大，给 60 秒
  try {
    const headers: Record<string, string> = {}
    /*
     * 和其它云端请求一样走 `resolveAuthToken` —— token 在会话文件里，
     * `config.token` 是早期占位（恒为空）。只读后者的话照片上传必然 401。
     */
    const photoToken = await resolveAuthToken(config)
    if (photoToken !== '') headers.authorization = `Bearer ${photoToken}`
    const response = await fetch(url(config.baseUrl, `/students/${studentId}/photo`), {
      method: 'POST', headers, body: form, signal: controller.signal,
    })
    if (!response.ok) {
      let message = `上传失败（${response.status}）`
      try {
        const payload = await response.json() as { detail?: unknown }
        if (typeof payload.detail === 'string') message = payload.detail
      } catch { /* 忽略 */ }
      throw new CloudError(message, response.status)
    }
    return await response.json() as { ok: boolean; photo: string; size: number }
  } catch (cause) {
    if (cause instanceof CloudError) throw cause
    throw new CloudError(`照片上传失败：${(cause as Error).message}`, 0)
  } finally {
    clearTimeout(timer)
  }
}

/** 拼照片的公网地址（Nginx 直接发，不走 Python）。 */
export function photoUrl(config: CloudConfig, key: string): string {
  return `${config.baseUrl}/photos/${encodeURIComponent(key)}`
}
