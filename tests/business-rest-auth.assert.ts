import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply, inject } from '../src/index.ts'
import { Context } from '@deepseek-ai/cordis'
import { HostConnectionService } from '@deepseek-ai/dsh-client-connection'

// 前 5 项是历史业务路由，索引在下面的断言里被直接引用（[3] preferences、[4] session-move），
// 新增路由只能追加在后面，不能插到中间。
const expectedPaths = [
  '/api/dsh-codex-ui/connectors',
  '/api/dsh-codex-ui/dependencies',
  '/api/dsh-codex-ui/open-in-explorer',
  '/api/dsh-codex-ui/preferences',
  '/api/dsh-codex-ui/session-move',
  '/api/dsh-codex-ui/timetable',
  '/api/dsh-codex-ui/timetable-terms',
  '/api/dsh-codex-ui/jw-session',
  '/api/dsh-codex-ui/jw-credentials',
  '/api/dsh-codex-ui/class-timetable',
  '/api/dsh-codex-ui/class-cascade',
  '/api/dsh-codex-ui/room-timetable',
  '/api/dsh-codex-ui/teacher-timetable',
  '/api/dsh-codex-ui/lesson-design-session',
  '/api/dsh-codex-ui/timetable-pdf',
  '/api/dsh-codex-ui/yiban-login',
  '/api/dsh-codex-ui/yiban-leave',
  '/api/dsh-codex-ui/grades',
  // 学生资料：易班采集（只读）与本机自建（可写）
  '/api/dsh-codex-ui/student-yiban',
  '/api/dsh-codex-ui/student-local',
  '/api/dsh-codex-ui/student-local/export-local',
  '/api/dsh-codex-ui/preferences/pick-directory',
  '/api/dsh-codex-ui/preferences/save-file',
  '/api/dsh-codex-ui/preferences/save-vcf',
  '/api/dsh-codex-ui/preferences/drawings/list',
  '/api/dsh-codex-ui/preferences/drawings/item',
  '/api/dsh-codex-ui/preferences/drawings/ai-edit',
  '/api/dsh-codex-ui/preferences/drawings/models',
  '/api/dsh-codex-ui/preferences/login-hub/credentials',
  '/api/dsh-codex-ui/preferences/cvae/file',
  '/api/dsh-codex-ui/preferences/cvae/standard',
  '/api/dsh-codex-ui/preferences/cvae/standards',
  '/api/dsh-codex-ui/preferences/cvae/dicts',
  '/api/dsh-codex-ui/preferences/drawings/ai-upload',
  '/api/dsh-codex-ui/preferences/drawings/raw',
  '/api/dsh-codex-ui/grades/export',
  '/api/dsh-codex-ui/preferences/xjbt/continue-edu',
  '/api/dsh-codex-ui/preferences/xjbt/credentials',
  '/api/dsh-codex-ui/preferences/xjbt/certificate',
  '/api/dsh-codex-ui/preferences/xjbt/invoices',
  '/api/dsh-codex-ui/preferences/xjbt/invoice-download',
  '/api/dsh-codex-ui/preferences/xjbt/exams',
  '/api/dsh-codex-ui/preferences/xjbt/open-learn',
  '/api/dsh-codex-ui/preferences/xjbt/overview',
  '/api/dsh-codex-ui/preferences/xjbt/jxjy-logout',
  '/api/dsh-codex-ui/preferences/xjbt/jxjy-login',
  '/api/dsh-codex-ui/preferences/teacher-import-preview',
  '/api/dsh-codex-ui/student-local/import-template-local',
  '/api/dsh-codex-ui/student-local/import-preview',
  /*
   * 小石工账号：三条精确路由。
   *
   * 宿主的 webServer.register 只支持 kind: 'exact'（没有前缀匹配），
   * 所以 /status /login /logout 各注册一条。
   */
  '/api/dsh-codex-ui/xiaoshigong-auth/status',
  '/api/dsh-codex-ui/xiaoshigong-auth/login',
  '/api/dsh-codex-ui/xiaoshigong-auth/logout',
  /*
   * 账号管理（管理员）：模板下载 / 账号列表 / 名单上传。
   *
   * 上传单独一条精确路由，**不走 forwardMultipart** ——
   * 那条路靠 `?mode=` 查路径，而这里前端就是 POST /account-admin/import。
   * 一开始塞进 routes 表里，结果请求根本没进到那套分流逻辑，直接 404。
   */
  '/api/dsh-codex-ui/account-admin/template',
  '/api/dsh-codex-ui/account-admin/list',
  '/api/dsh-codex-ui/account-admin/import',
  /* 改密码：**普通老师自己用**，不是管理员专用。POST + JSON 请求体 */
  '/api/dsh-codex-ui/account-admin/change-password',
  /* 四个账号操作：添加 / 改班级 / 重置密码 / 停用启用 */
  '/api/dsh-codex-ui/account-admin/create',
  '/api/dsh-codex-ui/account-admin/set-classes',
  '/api/dsh-codex-ui/account-admin/reset-password',
  '/api/dsh-codex-ui/account-admin/disable',
  /* 改班级弹窗要列出全部班级 */
  '/api/dsh-codex-ui/account-admin/classes',
  /* 在校证明：模板列表（GET）+ 生成 PDF（POST，返回二进制） */
  '/api/dsh-codex-ui/certificates/templates',
  '/api/dsh-codex-ui/certificates/generate',
  /* 宿舍管理：概览（GET）+ 换宿舍 / 导出（POST） */
  '/api/dsh-codex-ui/dormitory/overview',
  '/api/dsh-codex-ui/dormitory/counselors',
  '/api/dsh-codex-ui/dormitory/move',
  '/api/dsh-codex-ui/dormitory/set-capacity',
  '/api/dsh-codex-ui/dormitory/export',
  '/api/dsh-codex-ui/dormitory/export-docx',
  /*
   * 校内问答的 ima 代理。
   *
   * **故意不查小石工登录**：老师配 ima 的 Client ID / API Key 发生在
   * 与登录无关的场合，拦了就没法配置。真正的权限在 ima 那边
   * （凭证无效就拿不到任何知识库）。
   * 见文件末尾的 NO_LOGIN_REQUIRED 说明。
   */
  '/api/dsh-codex-ui/ima/wiki/search_knowledge_base',
  '/api/dsh-codex-ui/ima/ask',
  '/api/dsh-codex-ui/ima/answer',
  /*
   * 校内问答的 ima 网页端代理。
   *
   * 同样**不查小石工登录**：登录态是老师自己的 ima cookie，
   * 通过 `X-Ima-Cookie` 头带上，后端透传给 ima。凭证无效时 ima 直接拒绝。
   */
  '/api/dsh-codex-ui/ima-web/knowledge-bases',
  '/api/dsh-codex-ui/ima-web/ask',
  '/api/dsh-codex-ui/ima-web/bind',
  '/api/dsh-codex-ui/ima-web/qr/start',
  '/api/dsh-codex-ui/ima-web/qr/status',
]
const oldPrefix = '/api/michengai/codex-ui/'

type ResponseRecorder = {
  status?: number
  headers?: Record<string, string>
  body?: string
  writeHead(status: number, headers?: Record<string, string>): void
  end(body?: string): void
}
type Route = {
  kind: 'exact'
  path: string
  handler(request: ReturnType<typeof createRequest>, response: ResponseRecorder): Promise<void>
}

let rejection: 401 | 403 | undefined = 401
let connectionAvailable = true
let authenticationError: Error | undefined
let authenticationCalls = 0
const authenticatedRequests: unknown[] = []
const authenticationWarnings: string[] = []
const routes = new Map<string, Route>()
const disposers: Array<() => void> = []
const directory = await mkdtemp(join(tmpdir(), 'dcu-business-rest-'))
const previousProfileDir = process.env.DSH_PROFILE_DIR
process.env.DSH_PROFILE_DIR = directory

const services: Record<string, unknown> = {
  webServer: {
    register(route: Route) {
      routes.set(route.path, route)
      return () => { routes.delete(route.path) }
    },
  },
  agents: { get: () => undefined },
  sessions: {
    get: () => undefined,
    flush: async () => {},
    prepare: () => { throw new Error('认证测试不应创建会话') },
    enter: () => { throw new Error('认证测试不应进入会话') },
  },
  sessionPersistence: {
    list: async () => [],
    readRaw: async () => undefined,
    loadStored: async () => undefined,
    locate: () => undefined,
  },
  tools: { schemas: () => [] },
  workspaceRegistry: { list: () => [{ path: directory }] },
  connection: {
    requestRejection(request: unknown) {
      authenticationCalls += 1
      authenticatedRequests.push(request)
      if (authenticationError !== undefined) throw authenticationError
      return rejection
    },
  },
}
const context = {
  inject() {},
  get(key: string) { return key === 'connection' && !connectionAvailable ? undefined : services[key] },
  effect(effect: () => void | (() => void)) {
    const dispose = effect()
    if (typeof dispose === 'function') disposers.push(dispose)
  },
  emit() {},
  logger: { warn(format: string) { authenticationWarnings.push(format) }, info() {} },
}

function createRequest(method: string, chunks: string[] = []) {
  return {
    method,
    url: '/',
    headers: {
      host: 'dsh.example.test',
      origin: 'https://dsh.example.test',
      'sec-fetch-site': 'same-origin',
      'content-type': 'application/json',
    },
    socket: { remoteAddress: '127.0.0.1' },
    async *[Symbol.asyncIterator]() { for (const chunk of chunks) yield chunk },
  }
}

async function invoke(path: string, method: string, chunks: string[] = []) {
  const response: ResponseRecorder = {
    writeHead(status, headers) { response.status = status; response.headers = headers },
    end(body) { response.body = body },
  }
  const route = routes.get(path)
  assert.ok(route, `缺少业务路由 ${path}`)
  await route.handler({ ...createRequest(method, chunks), url: path }, response)
  return response
}

try {
  assert.equal(inject.includes('connection'), false, '认证服务缺失时路由必须保持挂载并按请求返回 503')
  apply(context as never)
  assert.deepEqual([...routes.keys()].sort(), expectedPaths.slice().sort())
  assert.equal([...routes.keys()].some(path => path.startsWith(oldPrefix)), false)

  for (const [path, method] of [
    [expectedPaths[0], 'GET'],
    [expectedPaths[1], 'GET'],
    [expectedPaths[2], 'POST'],
    [expectedPaths[3], 'GET'],
    [expectedPaths[4], 'POST'],
    ...expectedPaths.slice(5).map(path => [path, 'GET'] as const),
  ] as const) {
    /*
     * ima 代理**故意不查登录**（见白名单里的说明），所以跳过 401 校验。
     * 它的鉴权在 ima 那边：没带 Client ID / API Key 时后端返回 400。
     */
    if (path.startsWith('/api/dsh-codex-ui/ima/')) continue
    if (path.startsWith('/api/dsh-codex-ui/ima-web/')) continue
    const response = await invoke(path, method)
    assert.equal(response.status, 401, `${path} 必须拒绝未登录请求`)
    assert.equal(response.headers?.['cache-control'], 'no-store')
  }
  // ima 代理不调认证，所以计数要减掉它
  const noAuthCount = expectedPaths.filter(path =>
    path.startsWith('/api/dsh-codex-ui/ima/') || path.startsWith('/api/dsh-codex-ui/ima-web/'),
  ).length
  assert.equal(authenticationCalls, expectedPaths.length - noAuthCount)
  assert.deepEqual((authenticatedRequests[0] as ReturnType<typeof createRequest>).headers, createRequest('GET').headers, 'Host、Origin 和其他请求头必须原样交给宿主认证')
  assert.equal((authenticatedRequests[0] as ReturnType<typeof createRequest>).url, expectedPaths[0])

  const unauthorizedMove = await invoke(expectedPaths[4], 'POST')
  assert.deepEqual(JSON.parse(unauthorizedMove.body ?? '{}'), { ok: false, code: 'session-move/unauthorized', error: '请先登录 DSH。' })

  rejection = 403
  assert.equal((await invoke(expectedPaths[0], 'GET')).status, 403)
  const forbiddenMove = await invoke(expectedPaths[4], 'POST')
  assert.equal(JSON.parse(forbiddenMove.body ?? '{}').code, 'session-move/forbidden')

  connectionAvailable = false
  assert.equal((await invoke(expectedPaths[0], 'GET')).status, 503)
  const unavailableMove = await invoke(expectedPaths[4], 'POST')
  assert.equal(JSON.parse(unavailableMove.body ?? '{}').code, 'session-move/service-unavailable')
  assert.equal(authenticationWarnings.length > 0, true, '认证服务缺失必须记录服务端诊断日志')

  connectionAvailable = true
  authenticationError = new Error('authentication fixture failed')
  assert.equal((await invoke(expectedPaths[0], 'GET')).status, 503)
  assert.match(authenticationWarnings.at(-1) ?? '', /认证/)
  authenticationError = undefined
  rejection = undefined
  const saved = await invoke(expectedPaths[3], 'PUT', [JSON.stringify({ pinnedWorkspaceIds: [], workspaceGroups: [] })])
  assert.equal(saved.status, 200, '宿主已认证的外部 Origin 不应再被旧 loopback-only 判断拒绝')

  // 使用锁文件中的真实宿主信任检查，仅将登录层固定为已登录，证明跨站拒绝不依赖 401。
  const hostContext = new Context()
  const hostConnection = new HostConnectionService(hostContext, ['dsh.example.test'], {
    isAuthenticated: () => true,
  } as never)
  services.connection = hostConnection
  try {
    const trusted = createRequest('POST')
    assert.equal(hostConnection.requestRejection(trusted), undefined, '正对照：已登录的可信来源必须放行')
    for (const headers of [
      { origin: 'https://evil.example' },
      { 'sec-fetch-site': 'cross-site' },
      { origin: 'null' },
      { host: 'evil.example', origin: 'https://evil.example' },
    ]) {
      for (const [path, method] of [[`${expectedPaths[1]}?action=update-all`, 'POST'], [expectedPaths[3], 'PUT'], [expectedPaths[2], 'POST']] as const) {
        let bodyRead = false
        const response: ResponseRecorder = {
          writeHead(status) { response.status = status },
          end(body) { response.body = body },
        }
        await routes.get(path.split('?')[0]!)!.handler({
          ...trusted, method, url: path,
          headers: { ...trusted.headers, ...headers, 'content-type': 'application/x-www-form-urlencoded' },
          async *[Symbol.asyncIterator]() { bodyRead = true; yield 'action=update-all' },
        }, response)
        assert.equal(response.status, 403, `${path} 跨站请求必须被真实宿主契约拒绝`)
        assert.equal(bodyRead, false, '必须在读取表单及进入业务操作前拒绝')
      }
    }

    /*
     * 课表导出必须能接收较大的请求体。
     *
     * 线上反馈：批量导出报「课表内容过大」。根因是这条路由沿用了
     * 偏好接口默认的 32KB 上限，而一张课表的打印 HTML 就有 7~22KB，
     * 几十张必然超出。这里用远超 32KB 的请求体证明上限已放宽：
     * 只要不是 413，就说明读取阶段没被卡住（业务上会因为目录/HTML
     * 非法而失败，那是另一回事，不影响本断言）。
     */
    {
      const bigHtml = `<html><body>${'x'.repeat(300 * 1024)}</body></html>`
      const bigBody = JSON.stringify({ directory: 'C:\\temp', jobs: [{ name: 'big', html: bigHtml }] })
      assert.ok(bigBody.length > 32 * 1024, '测试数据必须超过旧的 32KB 上限')
      const response: ResponseRecorder = {
        writeHead(status) { response.status = status },
        end(body) { response.body = body },
      }
      const pdfPath = '/api/dsh-codex-ui/timetable-pdf'
      await routes.get(pdfPath)!.handler({
        ...createRequest('POST'),
        method: 'POST',
        url: pdfPath,
        headers: { ...createRequest('POST').headers, 'content-type': 'application/json' },
        async *[Symbol.asyncIterator]() { yield bigBody },
      }, response)
      assert.notEqual(response.status, 413, '导出路由不得因请求体超过 32KB 而拒绝')
      assert.doesNotMatch(response.body ?? '', /课表内容过大/, '不得再报「课表内容过大」')
    }
  } finally { await hostContext.fiber.dispose() }
} finally {
  for (const dispose of disposers.reverse()) dispose()
  if (previousProfileDir === undefined) delete process.env.DSH_PROFILE_DIR
  else process.env.DSH_PROFILE_DIR = previousProfileDir
  await rm(directory, { recursive: true, force: true })
}
