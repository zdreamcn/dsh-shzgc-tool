/** 浏览器客户端插件的 Host 入口；客户端逻辑由 dsh.client 加载。 */
import type { Context } from '@deepseek-ai/cordis'
import {
  buildCertificates, checkStudents, studentFromRow,
} from './certificate.ts'
import {
  defaultOutputDir, makeTemplateReader, pluginRoot, readRegionTree, writeGeneratedFile,
} from './local-files.ts'
import { buildDoorplates } from './doorplate.ts'
import { readRows, validateRows } from './import-students.ts'
import { buildTemplate } from './import-template.ts'
import { buildStudentsXlsx, buildExportZip } from './export-students.ts'
import { exportStudents, type PhotoFetcher } from './export-with-photos.ts'
import { pickDirectory } from './pick-directory.ts'
import { buildGradesWorkbook } from './grades-export.ts'
import os from 'node:os'
import path from 'node:path'
import { launchContinueEdu } from './xjbt-continue-edu.ts'
import {
  clearXjbtCredentials, readXjbtCredentials, writeXjbtCredentials,
} from './xjbt-credentials.ts'
import { buildLoginHelperScript } from './xjbt-login-helper.ts'
import {
  ensureSvgSizeForImage, escapeBareAmpersand, extractPrompt, listDrawings, readDrawing,
  stripPromptTail,
} from './drawings.ts'
import { runAiEdit } from './drawings-ai.ts'
import { extractFileText } from './file-extract.ts'
import {
  guessMajorNames, parseReviewResult, runPlanReview,
} from './talent-plan.ts'
import { openLearnSite } from './xjbt-learn-site.ts'
import { buildAuthorizeUrl, buildExamEntryUrls } from './jxjy-exam-entry.ts'
import {
  GXK_EXAM_URL, parseExamStats, type ExamStats, ZYK_EXAM_URL,
} from './jxjy-exam.ts'
import {
  downloadInvoicePdf, fetchBillInfo, parseInvoiceList,
} from './jxjy-invoice.ts'
import { DIGIT_TEMPLATES } from './vcode-recognize.ts'
import { loginJxjy, type JxjySession } from './jxjy-client.ts'
import {
  authorizeYx, downloadCertificate, fetchAnnualRecords, fetchIdCard, fetchStaffId,
  GXK_HOST, ZYK_HOST, type YxSession,
} from './jxjy-annual.ts'

/**
 * 继续教育会话（内存里，进程重启就清）。
 *
 * 重启后访问接口时用本机存的账号密码自动重登 —— 见 overview 路由。
 */
let jxjySession: JxjySession | null = null

/** gxk（公需课）站点的 OAuth 会话缓存。 */
let gxkSession: YxSession | null = null

/** 继续教育接口用的 UA。 */
const JXJY_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
  + '(KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36'

/**
 * 确保拿到 gxk（公需课）站点的会话。
 *
 * ## 为什么缓存
 *
 * OAuth 走一次要三个 HTTP 往返（authorize → callback），
 * 而发票列表、发票下载可能连着点好几次。缓存住，第一次换完就一直用。
 *
 * ## 什么时候失效
 *
 * gxk 那边的会话过期后，请求会 302 到 /login —— 调用方看到这个
 * 错误就把缓存清掉（见下面的 catch 分支）。
 */
async function ensureGxkSession(ctx: { logger: { warn(...args: unknown[]): void } }): Promise<YxSession> {
  if (gxkSession !== null) return gxkSession
  gxkSession = await refreshGxkSession()
  ctx.logger.warn('gxk session created')
  return gxkSession
}

/**
 * 「需要先登录继续教育平台」。
 *
 * ## 为什么要一个专门的类型
 *
 * 原来用字符串匹配判断是否未登录：
 *
 *     if (message.includes('过期') || message.includes('失效')) → need-login
 *
 * 但「没有凭据」抛的是「请先登录继续教育平台。」—— 不含这两个词，
 * 于是被当成普通错误，前端显示红框 + 重试按钮，点了还是同样结果，
 * **死循环进不到登录表单**（用户实测）。
 *
 * 用类型判断就不会因为改措辞而失效。
 */
class JxjyLoginRequiredError extends Error {
  constructor(message = '请先登录继续教育平台。') {
    super(message)
    this.name = 'JxjyLoginRequiredError'
  }
}

/**
 * 用本机存的账号密码重新登录 jxjy。
 *
 * 没有凭据就抛错（前端会退回登录表单）。
 */
async function reloginJxjy(): Promise<JxjySession> {
  const profileDir = path.join(os.homedir(), '.dsh', 'profiles', 'desktop')
  const saved = await readXjbtCredentials(profileDir)
  if (saved === undefined) throw new JxjyLoginRequiredError()

  const session = await loginJxjy(saved.account, saved.password)
  jxjySession = session
  /* jxjy 换了，靠它换来的所有站点授权都失效了 */
  gxkSession = null
  yxSessions.clear()
  return session
}

/**
 * 用 jxjy 会话做一个请求，**会话过期时自动重登并重试一次**。
 *
 * ## 为什么
 *
 * apiToken 有有效期。原来过期就直接让前端退回登录表单，
 * 可账号密码明明存在本机 —— 老师还得重新输一遍，莫名其妙。
 *
 * 现在：过期 → 用存的凭据重登 → 重放请求。
 * 只有密码真的改了才需要老师动手。
 */
async function withJxjySession<T>(
  ctx: { logger: { warn(...args: unknown[]): void } },
  run: (session: JxjySession) => Promise<T>,
): Promise<T> {
  /*
   * 用局部变量接住会话。
   *
   * 直接写 `run(jxjySession)` 的话，TypeScript 不认识
   * 「reloginJxjy() 内部给模块变量赋过值」，会报
   * `JxjySession | null` 不能赋给 `JxjySession`。
   */
  let session = jxjySession
  if (session === null) {
    try {
      session = await reloginJxjy()
    } catch (error) {
      /*
       * 没有凭据 → 明确告诉调用方「需要登录」。
       * 其它原因（网络、密码错）原样往上抛 —— 那些要显示具体错误。
       */
      if (error instanceof JxjyLoginRequiredError) throw error
      throw new JxjyLoginRequiredError(
        error instanceof Error ? error.message : undefined,
      )
    }
  }

  try {
    return await run(session)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (!message.includes('过期') && !message.includes('失效')) throw error

    ctx.logger.warn('jxjy session expired, re-logging in')
    jxjySession = null
    session = await reloginJxjy()
    return await run(session)
  }
}

/**
 * 每个站点的 OAuth 会话缓存。
 *
 * 公需课（gxk）和专业课（zyk）是**两套会话** —— OAuth 的
 * projectId 不同（005 / 002），cookie 不通用。
 */
const yxSessions = new Map<string, YxSession>()

/**
 * 拿某个站点的会话（先看缓存，没有就 OAuth 换一个）。
 *
 * @param host 站点域名
 */
async function ensureYxSession(
  ctx: { logger: { warn(...args: unknown[]): void } },
  host: string,
): Promise<YxSession> {
  const cached = yxSessions.get(host)
  if (cached !== undefined) return cached

  if (jxjySession === null) {
    await reloginJxjy()
  }
  const session = jxjySession
  if (session === null) throw new Error('请先登录继续教育平台。')

  const idCard = await fetchIdCard(session)
  const created = await authorizeYx(session, idCard, host)
  yxSessions.set(host, created)
  ctx.logger.warn('yx session created for %s', host)
  return created
}

/** 丢掉某个站点的会话缓存。 */
function dropYxSession(host: string): void {
  yxSessions.delete(host)
}

/**
 * 拉某个站点的考试统计，**会话失效时自动重授权并重试一次**。
 *
 * @param host 站点域名
 */
async function fetchExamForHost(
  ctx: { logger: { warn(...args: unknown[]): void } },
  host: string,
): Promise<ExamStats> {
  const makeRequest = async (cookie: string): Promise<{ status: number; read(): Promise<ExamStats> }> => {
    const url = 'http://' + host + '/train/cms/paper/find-paper-list.gson'
      + '?pageNo=1&pageSize=9999&cmsType=9&mathRandom=' + String(Math.random())

    const r = await fetch(url, {
      headers: {
        'user-agent': JXJY_USER_AGENT,
        cookie,
        referer: 'http://' + host + '/my/exam',
        'x-requested-with': 'XMLHttpRequest',
        accept: 'application/json, text/javascript, */*; q=0.01',
      },
      redirect: 'manual',
    })

    return {
      status: r.status,
      read: async () => await r.json().then(parseExamStats),
    }
  }

  const session = await ensureYxSession(ctx, host)
  let response = await makeRequest(session.cookie)
  if (response.status === 200) return await response.read()

  /* 401/402/403 = 会话失效 → 重授权再来一次 */
  if (response.status !== 401 && response.status !== 402 && response.status !== 403) {
    throw new Error('拉考试信息失败（HTTP ' + String(response.status) + '）')
  }

  ctx.logger.warn('exam session expired for %s (HTTP %s)', host, response.status)
  dropYxSession(host)
  const fresh = await ensureYxSession(ctx, host)

  response = await makeRequest(fresh.cookie)
  if (response.status !== 200) {
    dropYxSession(host)
    throw new Error('拉考试信息失败（HTTP ' + String(response.status) + '）')
  }
  return await response.read()
}

/** 重新走一遍 OAuth（不看缓存）。 */
async function refreshGxkSession(): Promise<YxSession> {
  if (jxjySession === null) throw new Error('请先登录继续教育平台。')
  const idCard = await fetchIdCard(jxjySession)
  return await authorizeYx(jxjySession, idCard, GXK_HOST)
}

/**
 * 用 gxk 会话发一个请求，**会话失效时自动重授权并重试一次**。
 *
 * ## 为什么需要这个
 *
 * OAuth 换来的 JSESSIONID 会过期。如果只用缓存，
 * 老师隔一会儿再点「下载发票」就会看到
 * 「拉发票列表失败（HTTP 402）」—— 而 402 这个码
 * 看起来像「没付钱」，根本想不到是会话过期。
 *
 * ## 哪些状态码算「会话失效」
 *
 *   401  缺 Referer 或未登录
 *   402  这个站点用它表示 JSESSIONID 无效（实测）
 *   403  无权限
 *
 * 拿到这三个就清缓存、重新 OAuth、重放一次请求。
 * 第二次还失败就抛出去 —— 那时多半是真出问题了。
 *
 * @param makeRequest 用 cookie 构造请求的函数
 */
async function withGxkSession<T>(
  ctx: { logger: { warn(...args: unknown[]): void } },
  makeRequest: (cookie: string) => Promise<{ status: number; read(): Promise<T> }>,
): Promise<T> {
  let session = await ensureGxkSession(ctx)

  let response = await makeRequest(session.cookie)
  if (response.status !== 401 && response.status !== 402 && response.status !== 403) {
    return await response.read()
  }

  /*
   * 会话过期 —— 丢掉缓存重来。
   *
   * 注意要把 `jxjySession` 也考虑进去：gxk 的会话是靠 jxjy 的
   * apiToken 换来的，如果 jxjy 那次也过期了，光重授权 gxk 没用。
   */
  ctx.logger.warn('gxk session expired (HTTP %s), refreshing', response.status)
  gxkSession = null
  session = await refreshGxkSession()

  response = await makeRequest(session.cookie)
  if (response.status === 401 || response.status === 402 || response.status === 403) {
    gxkSession = null
    throw new Error('继续教育学习平台的登录已过期，请重新登录。')
  }
  return await response.read()
}
import { parseTeacherRows } from './import-teachers.ts'
import {
  askStream, ensureFresh, initSession, ImaWebError, listKnowledgeBases,
  parseCookieString, sessionCookie,
  type ImaWebSession,
} from './ima-web-client.ts'
import { QrSession } from './ima-qr-session.ts'
import { bindByBrowser } from './ima-bind-browser.ts'
import { answerQuestion } from './campus-qa-answer.ts'
import type { DefaultModelLike, LlmLike } from './campus-qa-answer.ts'
import { CODEX_UI_API_ENDPOINTS } from './business-api.ts'
import { inheritIcons, readCachedCatalog, scrapeNavCatalog, writeCachedCatalog } from './nav-links.ts'
import { canRequestParentReload, dependencyStatuses, disposeDependencyInstaller, installDependency, installProgressSnapshot, resolveDependencyRuntime, runtimeSupportsOfficialTurnNavigator, scheduleParentPluginReload, updateAllDependencies } from './dependency-manager.ts'
import { authorizedExplorerWorkspacePath } from './explorer-path-policy.ts'
import { hostServices } from './host-services.ts'
import { ForegroundExplorer } from './native-explorer.ts'
import { moveSessionToWorkspace, SessionMoveError } from './session-migration.ts'
import { registerOnboardingSettings } from './onboarding-settings.ts'
import { JwCredentialsMissingError, jwSession } from './jw-session.ts'
import { clearJwCredentials, parseJwCredentials, readJwCredentials, writeJwCredentials } from './jw-credentials.ts'
import { clearXsgSession, readXsgSession, writeXsgSession } from './xsg-session.ts'
import { readXsgCredentials, writeXsgCredentials } from './xsg-credentials.ts'
import { parsePinnedWorkspaceIds, parseStoredWorkspaceGroups, readWorkspacePreferences, WORKSPACE_PREFERENCES_VERSION, writeWorkspacePreferences } from './workspace-preferences.ts'
import { registerTeachingPlanSkill } from './teaching-plan-skill.ts'
import { markLessonDesignSession } from './lesson-design-sessions.ts'
import { PdfBrowserMissingError, exportTimetablePdfs, normalizeTargetDirectory, type PdfJob } from './timetable-pdf.ts'
import { TimetableCache, cacheKeyFrom } from './timetable-cache.ts'
import { scheduleTimetablePreload } from './timetable-preload.ts'
import { refreshCaptcha, startLogin, submitLogin } from './yiban-login.ts'
import { EMPTY_GRADE_FILTER, type GradeFilter } from './jw-grades.ts'
import {
  allStatusValue, EMPTY_LEAVE_FILTER, fetchAttachmentsByIds, fetchDeptOptions,
  fetchLeaveDetail, fetchLeaveList, fetchOutOfCampus, fetchStatusOptions, submitLeaveApproval,
  YibanEmptyResultError, YibanSessionExpiredError, type LeaveApprovalVerdict, type LeaveFilter,
} from './yiban-leave.ts'
import {
  clearYibanCredentials, clearYibanSession, invalidateYibanProbe, probeYibanSessionAlive,
  readYibanCredentials, readYibanSession,
  writeYibanCredentials, writeYibanSession,
} from './yiban-credentials.ts'
import {
  YibanFindStudentSessionExpiredError, fetchStudentClasses, fetchStudentColleges,
  fetchStudentDetail, fetchStudentList, fetchStudentListRows, fetchStudentMajors,
  type StudentFieldGroup,
} from './yiban-student.ts'
/*
 * 本地自建数据：SQLite（`C:\shzgczyjsxy_tool\students.db`）。
 * 旧的 7 字段 JSON 实现（local-student.ts）保留给迁移用，不再直接读写。
 */
import { openDatabase, photoDir, toolHome } from './local-db.ts'
import { migrateLegacyStudents } from './local-migrate.ts'
import { matchMajorCode, setDictStore } from './local-nodes.ts'
import { loadDictStore } from './local-dict-store.ts'
/*
 * 云端存储层（需求：学生和字典都走云端，只用云端不可切换）。
 *
 * 用 cloud* 前缀的别名，和原来的本机函数区分开：
 *   listStudents(localStoreDb, kw)  → cloudListStudents(kw)
 *   addStudent(localStoreDb, body)  → cloudAddStudent(body)
 *
 * 本机 SQLite 的实现保留（localStoreDb 还在），是为了：
 *   • 采集功能暂时还用本机（后续再迁）
 *   • 将来要离线版能快速切回
 */
import {
  addStudent as cloudAddStudent,
  checkHealth as cloudCheckHealth,
  clearDictCache,
  listAllNodes as cloudListAllNodes,
  listDictValues as cloudListDictValues,
  listStudents as cloudListStudents,
  photoUrl as cloudPhotoUrl,
  removeStudent as cloudRemoveStudent,
  savePhoto as cloudSavePhoto,
  updateStudent as cloudUpdateStudent,
} from './cloud-store.ts'
import { readCloudConfig, writeCloudConfig } from './cloud-api.ts'
import {
  addStudent, getStudent, importStudents, listStudents,
  readPhoto, removeStudent, savePhoto, updateStudent,
} from './local-store.ts'
import { STUDENT_FIELDS } from './local-student-schema.ts'
import {
  fetchCategories, fetchFile, fetchLevels, fetchMajorCategories,
  buildDownloadName, fetchPdfText, fetchPolicies, fetchPolicyDetail,
  fetchStandardDetail, fetchStandards, sanitizePolicyHtml,
} from './cvae-client.ts'

const connectorsEndpoint = CODEX_UI_API_ENDPOINTS.connectors
const navLinksEndpoint = CODEX_UI_API_ENDPOINTS.navLinks
const dependenciesEndpoint = CODEX_UI_API_ENDPOINTS.dependencies
const explorerEndpoint = CODEX_UI_API_ENDPOINTS.openInExplorer
const preferencesEndpoint = CODEX_UI_API_ENDPOINTS.preferences
const sessionMoveEndpoint = CODEX_UI_API_ENDPOINTS.sessionMove
const timetableEndpoint = CODEX_UI_API_ENDPOINTS.timetable
const timetableTermsEndpoint = CODEX_UI_API_ENDPOINTS.timetableTerms
const jwSessionEndpoint = CODEX_UI_API_ENDPOINTS.jwSession
const jwCredentialsEndpoint = CODEX_UI_API_ENDPOINTS.jwCredentials
const gradesEndpoint = CODEX_UI_API_ENDPOINTS.grades
const studentYibanEndpoint = CODEX_UI_API_ENDPOINTS.studentYiban
const studentLocalEndpoint = CODEX_UI_API_ENDPOINTS.studentCloud
const classTimetableEndpoint = CODEX_UI_API_ENDPOINTS.classTimetable
const classCascadeEndpoint = CODEX_UI_API_ENDPOINTS.classCascade
const roomTimetableEndpoint = CODEX_UI_API_ENDPOINTS.roomTimetable
const teacherTimetableEndpoint = CODEX_UI_API_ENDPOINTS.teacherTimetable
const lessonDesignSessionEndpoint = CODEX_UI_API_ENDPOINTS.lessonDesignSession
const timetablePdfEndpoint = CODEX_UI_API_ENDPOINTS.timetablePdf
const yibanLoginEndpoint = CODEX_UI_API_ENDPOINTS.yibanLogin
const yibanLeaveEndpoint = CODEX_UI_API_ENDPOINTS.yibanLeave
const xsgAuthEndpoint = CODEX_UI_API_ENDPOINTS.xiaoshigongAuth
const maxPreferencesBodyBytes = 32 * 1024
/**
 * 课表导出请求体上限。
 *
 * 每张课表的打印 HTML 约 8~22KB（满课时更大），一次批量导出几十张
 * 很容易超过偏好接口的 32KB 上限，从而被误报成「课表内容过大」。
 * 这里单独给一个更宽的上限：16MB 足够放上百张课表，又不至于让
 * 恶意请求撑爆内存。
 */
const maxTimetablePdfBodyBytes = 16 * 1024 * 1024

type HostRequest = {
  method?: string
  url?: string
  headers?: Record<string, string | string[] | undefined>
  [Symbol.asyncIterator]?: () => AsyncIterator<Uint8Array | string>
}

function headerValue(headers: Record<string, string | string[] | undefined>, name: string): string | undefined {
  const value = headers[name]
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value[0]
  return undefined
}

/** 把安装错误收成可给浏览器看的文案：我们自己的中文说明保留，带本地路径的底层错误脱敏。 */
export function publicDependencyError(error: unknown): string {
  const message = error instanceof Error ? error.message : '依赖管理暂不可用。'
  if (/[A-Za-z]:[\\/]|\/(?:home|root|Users|var|tmp)\//.test(message)) return '依赖管理暂不可用，请查看服务端日志。'
  return message
}

export class RequestBodyTooLargeError extends Error {}

/** 有界读取 Node HTTP body；偏好接口只接受很小的 JSON。 */
export async function readRequestBody(request: HostRequest, maxBytes = maxPreferencesBodyBytes): Promise<string> {
  const buffer = await readRawBody(request, maxBytes)
  return buffer.toString('utf8')
}

/**
 * 读原始字节（不转 UTF-8）。
 *
 * 用于转发 multipart 上传（Excel 导入、照片批量上传）——
 * 那些请求体是二进制，`toString('utf8')` 会把图片数据毁掉。
 */
export async function readRawBody(request: HostRequest, maxBytes = maxPreferencesBodyBytes): Promise<Buffer> {
  const declared = Number(headerValue(request.headers ?? {}, 'content-length'))
  if (Number.isFinite(declared) && declared > maxBytes) throw new RequestBodyTooLargeError('请求体过大。')
  if (request[Symbol.asyncIterator] === undefined) return Buffer.alloc(0)
  const chunks: Buffer[] = []
  let length = 0
  for await (const chunk of request as AsyncIterable<Uint8Array | string>) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    length += buffer.length
    if (length > maxBytes) throw new RequestBodyTooLargeError('请求体过大。')
    chunks.push(buffer)
  }
  return Buffer.concat(chunks)
}

/**
 * 把 JSON 请求转发给云端，**原样返回二进制响应**。
 *
 * 和 `forwardJsonUpload` 的区别：那个要把 base64 转成 multipart 再发；
 * 这个直接发 JSON（云端的 `/import/export` 就是这么定义的），
 * 拿到 zip 字节后原样回给前端。
 *
 * **必须读 arrayBuffer 不能读 text** —— zip 是二进制，
 * 按 UTF-8 解码会把文件毁掉（Excel 报「文件已损坏」，踩过）。
 */
async function forwardCloudJson(
  path: string,
  body: Record<string, unknown>,
): Promise<{ status: number; headers: Record<string, string>; body: Buffer }> {
  const config = readCloudConfig()
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  /*
   * 认证头：token 在**会话文件**里，不在 config.token。
   *
   * `config.token` 是早期占位字段，恒为空。只读它的话，Host 替用户发给
   * 云端的请求全都没有身份 —— 云端一律 401，界面显示「请先登录」，
   * 而用户明明已经登录了。
   *
   * 这个坑在 `forwardMultipart`、`/status`、`forwardJsonUpload` 出现三次了。
   * **凡是 Host 替用户请求云端的地方，都从这里取 token。**
   */
  const authToken = await resolveHostAuthToken(config)
  if (authToken !== '') headers.authorization = `Bearer ${authToken}`

  try {
    const upstream = await fetch(`${config.baseUrl}/api${path}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(180_000),
    })
    const bytes = Buffer.from(await upstream.arrayBuffer())
    const outHeaders: Record<string, string> = {
      'content-type': upstream.headers.get('content-type') ?? 'application/json; charset=utf-8',
      'content-length': String(bytes.byteLength),
      'cache-control': 'no-store',
    }
    const disposition = upstream.headers.get('content-disposition')
    if (disposition !== null) outHeaders['content-disposition'] = disposition
    /* 让前端知道几张照片带上了、几张缺 */
    for (const name of ['x-photo-count', 'x-photo-missing']) {
      const value = upstream.headers.get(name)
      if (value !== null) outHeaders[name] = value
    }
    return { status: upstream.status, headers: outHeaders, body: bytes }
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause)
    return {
      status: 502,
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: Buffer.from(JSON.stringify({ error: `连不上云端：${message}` })),
    }
  }
}

/**
 * 把 base64 上传（JSON 体）转成 multipart 发给云端。
 *
 * ## 为什么是这条路径
 *
 * 前端 → Host 走 JSON（`{filename, data: base64}`），
 * Host → 云端 走 multipart（云端接口就是这么定义的，python-multipart 解析）。
 *
 * 反过来（前端直接发 multipart）实测在 Host 这层会挂住，
 * 所以中间做一次转换。
 *
 * 照片批量上传时 `files` 是数组，每个元素 `{filename, data}`。
 */

/**
 * 取 Host 请求云端时该用的 token。
 *
 * ## 为什么要有这个函数
 *
 * 小石工账号的 token 存在**会话文件**（`.dsh-xiaoshigong-session.json`），
 * 而 `cloud-config.json` 里那个 `token` 字段是早期占位，**恒为空**。
 *
 * 只读 `config.token` 的地方，请求发到云端就没有身份，一律 401，
 * 界面上表现为用户「明明登录了却说请先登录」。
 *
 * 这个坑已经出现过三次（`forwardMultipart`、`/status`、`forwardJsonUpload`），
 * 所以把取 token 的逻辑收成一个函数 ——
 * **凡是 Host 替用户请求云端，都必须经过这里。**
 */
async function resolveHostAuthToken(config: { token: string }): Promise<string> {
  const session = await readXsgSession().catch(() => undefined)
  if (session !== undefined && session.token !== '') return session.token
  return config.token
}

async function forwardJsonUpload(
  path: string,
  body: Record<string, unknown>,
): Promise<{ status: number; headers: Record<string, string>; body: Buffer }> {
  const config = readCloudConfig()

  /* 单文件（Excel）还是多文件（照片） */
  const entries: { filename: string; data: string }[] = []
  if (typeof body.data === 'string') {
    entries.push({
      filename: typeof body.filename === 'string' ? body.filename : 'upload.xlsx',
      data: body.data,
    })
  }
  if (Array.isArray(body.files)) {
    for (const item of body.files as unknown[]) {
      if (item !== null && typeof item === 'object') {
        const record = item as Record<string, unknown>
        if (typeof record.data === 'string') {
          entries.push({
            filename: typeof record.filename === 'string' ? record.filename : 'file',
            data: record.data,
          })
        }
      }
    }
  }

  if (entries.length === 0) {
    return {
      status: 400,
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: Buffer.from(JSON.stringify({ ok: false, error: '没有收到文件内容。' })),
    }
  }

  /* 云端 Excel 接口字段名是 file，照片接口是 files（多值） */
  const fieldName = path === '/import/photos' ? 'files' : 'file'
  const form = new FormData()
  for (const entry of entries) {
    const buffer = Buffer.from(entry.data, 'base64')
    const name = entry.filename
    const type = name.toLowerCase().endsWith('.png') ? 'image/png'
      : name.toLowerCase().endsWith('.webp') ? 'image/webp'
        : name.toLowerCase().endsWith('.bmp') ? 'image/bmp'
          : name.toLowerCase().endsWith('.jpg') || name.toLowerCase().endsWith('.jpeg')
            ? 'image/jpeg'
            : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    form.append(fieldName, new Blob([new Uint8Array(buffer)], { type }), name)
  }

  /*
   * 「失败明细」要按**这一次导入的失败行号**生成，不能靠云端重新校验 ——
   * 刚导入成功的那批已经进库，重算会立刻被判「重复」，明细行数就对不上
   *（用户反馈：界面显示失败 132 条，下载的明细却有 200 行）。
   *
   * 前端 → Host 是 JSON（failedRows 是数组），Host → 云端是 multipart，
   * 所以这里序列化成 JSON 字符串放进一个表单字段（FormData 只收字符串/Blob）。
   */
  if (Array.isArray(body.failedRows)) {
    form.append('failed_rows', JSON.stringify(body.failedRows))
  }

  /*
   * 导入方式与预演标记也要带过去。
   *
   * `mode=upsert` 是「新增并更新」（按身份证号匹配、整行覆盖）；
   * `dryRun` 是预演，云端跑完整体回滚、只回统计。
   *
   * 这两个是**纯字符串/布尔**，云端用 Form 参数接收。
   * 漏了任何一个，界面就会「选了新增并更新、实际只做了新增」，
   * 或者「预演结果是真的已经写库了」—— 后者尤其危险。
   */
  if (typeof body.mode === 'string' && body.mode !== '') {
    form.append('mode', body.mode)
  }
  if (body.dryRun === true) {
    form.append('dry_run', '1')
  }

  const headers: Record<string, string> = {}
  const uploadToken = await resolveHostAuthToken(config)
  if (uploadToken !== '') headers.authorization = `Bearer ${uploadToken}`

  try {
    const upstream = await fetch(`${config.baseUrl}/api${path}`, {
      method: 'POST',
      headers,
      body: form,
      signal: AbortSignal.timeout(180_000),
    })
    /*
     * **必须读 bytes，不能读 text**。
     *
     * `/import/error-report` 返回的是 xlsx（zip 压缩包），
     * `await upstream.text()` 会按 UTF-8 解码 —— 二进制数据被替换成乱码，
     * 前端拿到的文件打不开（Excel 报「文件已损坏」）。
     */
    const bytes = Buffer.from(await upstream.arrayBuffer())
    const outHeaders: Record<string, string> = {
      'content-type': upstream.headers.get('content-type') ?? 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    }
    const disposition = upstream.headers.get('content-disposition')
    if (disposition !== null) outHeaders['content-disposition'] = disposition
    return { status: upstream.status, headers: outHeaders, body: bytes }
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause)
    return {
      status: 502,
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: Buffer.from(JSON.stringify({ ok: false, error: `连不上云端：${message}` })),
    }
  }
}

/**
 * 把 multipart 上传原样转发给云端。
 *
 * **注意**：这条路径实测在 DSH 的 Host 层会挂住（请求根本到不了这里），
 * 现在前端改成 base64 + JSON，走 forwardJsonUpload。
 * 这里保留着，万一以后 Host 支持了 multipart 可以直接切回来。
 *
 * ## 做什么
 *
 *   1. 读原始字节（上限 200 MB）
 *   2. 原样 POST 到云端的对应路径，**带上原来的 content-type**
 *      （boundary 在 content-type 里，必须一起转发）
 *   3. 把云端的响应（状态码 + 头 + 体）原样回给前端
 *
 * 转发而不是让前端直连云端，是为了让云端地址只在 Host 一处配置。
 */
async function forwardMultipart(
  request: HostRequest,
  response: HostResponse,
  mode: string,
  contentType: string,
): Promise<void> {
  const routes: Record<string, string> = {
    'import-apply': '/import/apply',
    'import-error-report': '/import/error-report',
    'import-photos': '/import/photos',
  }
  const path = routes[mode]
  if (path === undefined) {
    response.writeHead(400, { 'content-type': 'application/json; charset=utf-8' })
    response.end(JSON.stringify({ ok: false, error: `未知的上传类型：${mode}` }))
    return
  }

  const config = readCloudConfig()
  let body: Buffer
  try {
    body = await readRawBody(request, 200 * 1024 * 1024)
  } catch {
    response.writeHead(413, { 'content-type': 'application/json; charset=utf-8' })
    response.end(JSON.stringify({ ok: false, error: '上传内容太大（上限 200 MB）' }))
    return
  }

  const headers: Record<string, string> = { 'content-type': contentType }
  /*
   * 认证头：小石工账号的 token 存在会话文件里（**不在 config.token**）。
   * 不读它的话，云端会以 401 拒绝 —— 学生导入和老师导入都是这样。
   */
  const authToken = await resolveHostAuthToken(config)
  if (authToken !== '') headers.authorization = `Bearer ${authToken}`

  try {
    const upstream = await fetch(`${config.baseUrl}/api${path}`, {
      method: 'POST',
      headers,
      /*
       * Buffer 不能直接当 fetch 的 body（Node 的 fetch 只认 BodyInit）。
       * 复制到独立 ArrayBuffer 再传 —— 和 cloud-api.ts 上传照片同样处理。
       */
      body: new Uint8Array(body).buffer as ArrayBuffer,
      signal: AbortSignal.timeout(180_000),   // 300 张照片要留足时间
    })
    const buffer = Buffer.from(await upstream.arrayBuffer())
    const outHeaders: Record<string, string> = {
      'content-type': upstream.headers.get('content-type') ?? 'application/json; charset=utf-8',
      'content-length': String(buffer.byteLength),
      'cache-control': 'no-store',
    }
    /* 错误明细要让浏览器知道是下载文件 */
    const disposition = upstream.headers.get('content-disposition')
    if (disposition !== null) outHeaders['content-disposition'] = disposition

    response.writeHead(upstream.status, outHeaders)
    ;(response as unknown as { end(chunk: Buffer): void }).end(buffer)
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause)
    response.writeHead(502, { 'content-type': 'application/json; charset=utf-8' })
    response.end(JSON.stringify({
      ok: false,
      error: `连不上云端：${message}`,
    }))
  }
}

type HostResponse = {
  writeHead(status: number, headers?: Record<string, string>): void
  end(body?: string): void
}

type AuthenticationStatus = 401 | 403 | 503
type AuthenticationErrorBody = (status: AuthenticationStatus, message: string) => Record<string, unknown>

/**
 * 所有业务 REST 依赖 connection >=0.1.2-rc.1 的 Host/Origin/Fetch Metadata 与登录检查。
 * 必须在读取请求体及执行副作用前调用；不得将 undefined 以外的拒绝结果当作放行。
 * 发布包信任边界由 tests/business-rest-auth.assert.ts 的真实宿主契约用例验证。
 */
function authenticateBusinessRequest(
  ctx: Context,
  request: HostRequest,
  response: HostResponse,
  errorBody: AuthenticationErrorBody = (_status, message) => ({ error: message }),
): boolean {
  const reject = (status: AuthenticationStatus, message: string): false => {
    response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    response.end(JSON.stringify(errorBody(status, message)))
    return false
  }
  try {
    const connection = ctx.get('connection') as {
      requestRejection?: (request: { headers?: HostRequest['headers'] }) => 401 | 403 | undefined
    } | undefined
    if (typeof connection?.requestRejection !== 'function') {
      ctx.logger.warn('Codex UI 业务 REST 认证不可用：缺少 connection.requestRejection。')
      return reject(503, '宿主认证服务暂不可用。')
    }
    const rejection = connection.requestRejection(request)
    if (rejection !== undefined) {
      return reject(rejection, rejection === 401 ? '请先登录 DSH。' : '已拒绝不可信或跨站请求。')
    }
    return true
  } catch (error) {
    const reason = error instanceof Error ? `${error.name}: ${error.message}` : typeof error
    ctx.logger.warn('Codex UI 业务 REST 认证调用失败：%s', reason)
    return reject(503, '宿主认证服务暂不可用。')
  }
}

/*
 * `llm` / `agentDefaultModel` 是**校内问答**要用的：
 * 后者拿到用户在 DSH 里选的默认模型，前者用它生成答案。
 * 拿不到时降级成「只给原文片段」，不影响别的功能。
 */
export const inject = [
  'webServer', 'agents', 'tools', 'workspaceRegistry', 'sessions', 'sessionPersistence',
  'llm', 'agentDefaultModel',
  /*
   * 附件库：科研绘图的 AI 改图要传图片和文档给模型。
   *
   * DSH 的 `llm` 内容块里图片和文件都要求是**附件引用**
   * （`{ type: 'image', attachment: ImageAttachmentRef }`），
   * 不能直接塞 base64。所以先把文件存进附件库拿 id。
   */
  'attachments',
]

function sessionMoveStatus(error: unknown): number {
  if (!(error instanceof SessionMoveError)) return 500
  if (error.code === 'session-move/invalid-request') return 400
  if (error.code === 'session-move/session-not-found' || error.code === 'session-move/workspace-not-found') return 404
  if (error.code === 'session-move/service-unavailable') return 503
  if (error.code === 'session-move/zstd-unavailable') return 501
  if (error.code === 'session-move/busy' || error.code === 'session-move/subagent-unsupported' || error.code === 'session-move/accounting-invalid' || error.code === 'session-move/destination-occupied') return 409
  return 500
}

function publicSessionMoveError(error: unknown): { code: string; error: string } {
  const code = error instanceof SessionMoveError ? error.code : 'session-move/failed'
  const messages: Record<string, string> = {
    'session-move/invalid-request': '会话或目标项目标识无效。',
    'session-move/session-not-found': '该会话没有可迁移的持久化记录。',
    'session-move/workspace-not-found': '目标项目不存在。',
    'session-move/service-unavailable': '宿主暂时无法安全移动活跃会话。',
    'session-move/subagent-unsupported': '子代理会话不能移动到其他项目。',
    'session-move/busy': '该会话正在移动，请稍后重试。',
    'session-move/accounting-invalid': '会话当前的项目归属不一致，无法安全移动。',
    'session-move/destination-occupied': '目标项目已经存在同名会话工件。',
    'session-move/zstd-unavailable': '当前运行环境不支持该会话的存储格式。',
    'session-move/rollback-failed': '移动失败，自动恢复未完整完成，请查看服务端日志。',
  }
  return { code, error: messages[code] ?? '暂时无法移动该会话，请稍后重试。' }
}

function sessionMoveAuthenticationError(status: AuthenticationStatus, error: string): Record<string, unknown> {
  const code = status === 401
    ? 'session-move/unauthorized'
    : status === 403 ? 'session-move/forbidden' : 'session-move/service-unavailable'
  return { ok: false, code, error }
}

/**
 * 课表数据缓存：四个课表视图共用。
 *
 * 进程内、5 分钟 TTL、LRU 上限 400 条。用户点「刷新」时带 bypass=1 绕过。
 */
const timetableCache = new TimetableCache()

/**
 * 带缓存地读取课表并写响应。
 *
 * 抽出来是因为教师/班级/场地三条路由的取数、缓存、错误处理完全同构，
 * 复制三遍容易改漏一处。
 *
 * 只缓存成功结果：失败若也缓存，一次网络抖动会让错误停留 5 分钟。
 */
async function respondWithCachedTimetable(
  ctx: Context,
  request: HostRequest,
  response: HostResponse,
  scope: string,
  url: URL,
  load: () => Promise<unknown>,
  label: string,
): Promise<void> {
  const bypass = url.searchParams.get('bypass') === '1'
  // bypass 本身不参与键：否则每次刷新都会产生新键，缓存白存
  const key = cacheKeyFrom(scope, url.searchParams, ['bypass', 't'])
  if (!bypass) {
    const cached = timetableCache.get(key)
    if (cached !== undefined) {
      response.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
        'x-dcu-cache': 'hit',
      })
      response.end(request.method === 'HEAD' ? undefined : JSON.stringify(cached))
      return
    }
  }
  try {
    const payload = await load()
    // 只缓存成功的
    timetableCache.set(key, payload)
    response.writeHead(200, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-dcu-cache': bypass ? 'bypass' : 'miss',
    })
    response.end(request.method === 'HEAD' ? undefined : JSON.stringify(payload))
  } catch (error) {
    const missing = error instanceof JwCredentialsMissingError
    const message = error instanceof Error ? error.message : `${label}暂不可用。`
    if (!missing) ctx.logger.warn(`${label} endpoint failed: %s`, message)
    response.writeHead(missing ? 428 : 503, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    response.end(JSON.stringify({ ok: false, needsCredentials: missing, error: message }))
  }
}

/**
 * 注册一条业务路由，失败时只记日志、不抛错。 *
 * 为什么需要：路由注册发生在插件 apply() 阶段，一旦这里抛出，
 * 会连带影响宿主启动。曾经出现过一次「启动失败、卸载重装才恢复」，
 * 虽然最终判断与插件无关（报错是 Web authentication failed，
 * 且同一份代码随后能正常启动），但启动失败的代价太大，
 * 因此给新增路由加一层保险：注册失败时插件其余部分照常工作，
 * 只是这条接口返回 503，界面上能看到「服务不可用」而不是整个应用起不来。
 */
/**
 * 往响应里写 JSON。
 *
 * 很多路由都要干这件事（算 content-length、设 header、写 body），
 * 重复十几遍容易漏 `content-length`（会让浏览器等满才渲染）。
 */
function sendJsonBody(
  response: unknown,
  status: number,
  body: unknown,
): void {
  const payload = Buffer.from(JSON.stringify(body), 'utf8')
  ;(response as { writeHead(s: number, h: Record<string, string>): void })
    .writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'content-length': String(payload.byteLength),
      'cache-control': 'no-store',
    })
  ;(response as { end(chunk: Buffer): void }).end(payload)
}

function registerRouteSafely(
  ctx: Context,
  host: ReturnType<typeof hostServices>,
  label: string,
  route: Parameters<ReturnType<typeof hostServices>['webServer']['register']>[0],
): () => void {
  try {
    return host.webServer.register(route)
  } catch (error) {
    ctx.logger.warn(`业务路由注册失败（${label}），该接口将不可用：%s`, error)
    return () => { /* 没注册成功，无需释放 */ }
  }
}

/**
 * 首页导航接口：读缓存 / 手动刷新。
 *
 * 抓取放在 Host 而不是浏览器：导航站没有 CORS 头，页面里直接抓会被拦；
 * 而且抓 60 条链接要十几秒，放在 Host 才不会卡住界面。
 *
 * 「刷新」是**老师主动点**才跑（首页默认读内置快照），
 * 失败时保留上次数据并返回 503，界面只会把时间戳标红，不会变空白。
 */
function registerNavLinksRoute(ctx: Context, host: ReturnType<typeof hostServices>): void {
  ctx.effect(() => registerRouteSafely(ctx, host, 'nav-links', {
    kind: 'exact',
    path: navLinksEndpoint,
    handler: async (request, response) => {
      if (!authenticateBusinessRequest(ctx, request, response)) return
      const send = (status: number, body: unknown): void => {
        const payload = JSON.stringify(body)
        response.writeHead(status, {
          'content-type': 'application/json; charset=utf-8',
          'content-length': String(Buffer.byteLength(payload)),
          'cache-control': 'no-store',
        })
        response.end(payload)
      }
      try {
        if (request.method === 'GET' || request.method === 'HEAD') {
          send(200, { catalog: await readCachedCatalog() })
          return
        }
        if (request.method === 'POST') {
          const previous = await readCachedCatalog()
          /* 刷新只抓链接，图标从上一份目录里继承（见 inheritIcons 的注释）。 */
          const fresh = inheritIcons(await scrapeNavCatalog(), previous)
          await writeCachedCatalog(fresh).catch((error: unknown) => {
            ctx.logger.warn('导航缓存写入失败（本次结果仍会返回）：%s', error)
          })
          send(200, { catalog: fresh })
          return
        }
        response.writeHead(405, { allow: 'GET, HEAD, POST' })
        response.end()
      } catch (error) {
        ctx.logger.warn('首页导航刷新失败：%s', error)
        send(503, { error: '导航站点暂时抓不到，已保留上次数据。' })
      }
    },
  }))
}

/** 提供不泄露地址、命令和凭证的连接器目录。 */
export function apply(ctx: Context): void {
  // 原设置壳停用后，继续登记引导设置，但不加载可能被向上解析到的旧版 settings 包。
  registerOnboardingSettings(ctx)
  // 随包内置本校教案技能：注册技能目录、写系统提示，并用工具守卫保证必须走技能生成。
  registerTeachingPlanSkill(ctx)
  const host = hostServices(ctx)
  registerNavLinksRoute(ctx, host)
  ctx.effect(() => {
    const foregroundExplorer = new ForegroundExplorer()
    void foregroundExplorer.warmup().catch(error => ctx.logger.warn('foreground explorer warmup failed: %s', error))
    const disposeConnectors = host.webServer.register({
      kind: 'exact',
      path: connectorsEndpoint,
      handler: async (request, response) => {
        if (!authenticateBusinessRequest(ctx, request, response)) return
        if (request.method !== 'GET' && request.method !== 'HEAD') { response.writeHead(405); response.end(); return }
        try {
          const sessionId = new URL(request.url ?? '/', 'http://localhost').searchParams.get('sessionId')
          const scope = sessionId === null ? undefined : host.agents.get(sessionId)
          const connectors = new Map<string, { name: string; description: string }[]>()
          for (const tool of host.tools.schemas(scope)) {
            const match = /^mcp__([A-Za-z0-9_-]+?)__(.+)$/.exec(tool.name)
            if (match === null) continue
            const [, serverName, toolName] = match
            const tools = connectors.get(serverName) ?? []
            tools.push({ name: toolName, description: tool.description ?? '' })
            connectors.set(serverName, tools)
          }
          const payload = [...connectors].sort(([a], [b]) => a.localeCompare(b)).map(([name, tools]) => ({ name, tools }))
          response.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          response.end(request.method === 'HEAD' ? undefined : JSON.stringify({ connectors: payload }))
        } catch {
          response.writeHead(503, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          response.end(JSON.stringify({ error: '连接器目录暂不可用。' }))
        }
      },
    })
    const disposeDependencies = host.webServer.register({
      kind: 'exact',
      path: dependenciesEndpoint,
      handler: async (request, response) => {
        if (!authenticateBusinessRequest(ctx, request, response)) return
        const url = new URL(request.url ?? '/', 'http://localhost')
        try {
          if (request.method === 'GET') {
            if (url.searchParams.get('action') === 'capabilities') {
              const capabilities = {
                officialTurnNavigator: await runtimeSupportsOfficialTurnNavigator(resolveDependencyRuntime(ctx)),
              }
              response.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
              response.end(JSON.stringify({ capabilities }))
              return
            }
            if (url.searchParams.get('action') === 'progress') {
              response.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
              response.end(JSON.stringify({ progress: installProgressSnapshot() }))
              return
            }
            const dependencies = await dependencyStatuses(resolveDependencyRuntime(ctx))
            response.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
            response.end(JSON.stringify({ dependencies }))
            return
          }
          if (request.method === 'POST') {
            if (url.searchParams.get('action') === 'update-all') {
              const runtime = resolveDependencyRuntime(ctx)
              const notifyParent = canRequestParentReload(runtime)
              const autoReload = runtime.environmentKind === 'desktop' || notifyParent
              let restartAfterResponse = false
              const { dependencies, updatedCount } = await updateAllDependencies(() => {
                restartAfterResponse = notifyParent
                return restartAfterResponse
              }, runtime)
              response.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
              response.end(JSON.stringify({ dependencies, restartRequired: updatedCount > 0, autoReload }))
              if (restartAfterResponse) scheduleParentPluginReload()
              return
            }
            const runtime = resolveDependencyRuntime(ctx)
            const notifyParent = canRequestParentReload(runtime)
            const autoReload = runtime.environmentKind === 'desktop' || notifyParent
            let restartAfterResponse = false
            const dependencies = await installDependency(url.searchParams.get('dependency'), () => {
              restartAfterResponse = notifyParent
              return restartAfterResponse
            }, runtime)
            response.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
            response.end(JSON.stringify({ dependencies, restartRequired: true, autoReload }))
            if (restartAfterResponse) scheduleParentPluginReload()
            return
          }
          response.writeHead(405)
          response.end()
        } catch (error) {
          ctx.logger.warn('dependencies endpoint failed: %s', error)
          response.writeHead(503, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          response.end(JSON.stringify({ error: publicDependencyError(error) }))
        }
      },
    })
    const disposePreferences = host.webServer.register({
      kind: 'exact',
      path: preferencesEndpoint,
      handler: async (request, response) => {
        if (!authenticateBusinessRequest(ctx, request, response)) return
        try {
          if (request.method === 'GET' || request.method === 'HEAD') {
            const preferences = await readWorkspacePreferences()
            response.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
            response.end(request.method === 'HEAD' ? undefined : JSON.stringify(preferences))
            return
          }
          if (request.method === 'PUT') {
            const body = JSON.parse(await readRequestBody(request)) as unknown
            const record = body !== null && typeof body === 'object' ? body as Record<string, unknown> : undefined
            const pinnedWorkspaceIds = record === undefined ? undefined : parsePinnedWorkspaceIds(record.pinnedWorkspaceIds)
            const existing = await readWorkspacePreferences()
            const workspaceGroups = record === undefined
              ? undefined
              : 'workspaceGroups' in record
                ? parseStoredWorkspaceGroups(record.workspaceGroups)
                : existing.workspaceGroups
            // 仅保留同一 ID 的既有名称冲突；新增或改名不能绕过固定大小写判重。
            const introducesTitleConflict = workspaceGroups?.some(group =>
              !existing.workspaceGroups.some(previous => previous.id === group.id && previous.title === group.title)
              && workspaceGroups.some(other => other.id !== group.id && other.title.toLowerCase() === group.title.toLowerCase())) === true
            if (pinnedWorkspaceIds === undefined || workspaceGroups === undefined || introducesTitleConflict) {
              response.writeHead(400, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
              response.end(JSON.stringify({ error: '工作区偏好格式无效。' }))
              return
            }
            await writeWorkspacePreferences(pinnedWorkspaceIds, workspaceGroups)
            response.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
            response.end(JSON.stringify({ version: WORKSPACE_PREFERENCES_VERSION, pinnedWorkspaceIds, workspaceGroups, exists: true }))
            return
          }
          response.writeHead(405, { allow: 'GET, HEAD, PUT' })
          response.end()
        } catch (error) {
          if (error instanceof RequestBodyTooLargeError) {
            response.writeHead(413, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
            response.end(JSON.stringify({ error: '请求体过大。' }))
            return
          }
          if (error instanceof SyntaxError) {
            response.writeHead(400, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
            response.end(JSON.stringify({ error: '置顶偏好格式无效。' }))
            return
          }
          ctx.logger.warn('preferences endpoint failed: %s', error)
          response.writeHead(503, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          response.end(JSON.stringify({ error: '置顶偏好暂不可用。' }))
        }
      },
    })
    const disposeSessionMove = host.webServer.register({
      kind: 'exact',
      path: sessionMoveEndpoint,
      handler: async (request, response) => {
        if (!authenticateBusinessRequest(ctx, request, response, sessionMoveAuthenticationError)) return
        if (request.method !== 'POST') { response.writeHead(405, { allow: 'POST' }); response.end(); return }
        try {
          const body = JSON.parse(await readRequestBody(request)) as unknown
          const record = body !== null && typeof body === 'object' ? body as Record<string, unknown> : undefined
          const sessionId = typeof record?.sessionId === 'string' ? record.sessionId.trim() : ''
          const targetWorkspaceId = typeof record?.targetWorkspaceId === 'string' ? record.targetWorkspaceId.trim() : ''
          const result = await moveSessionToWorkspace(host, sessionId, targetWorkspaceId)
          response.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          response.end(JSON.stringify({ ok: true, result }))
        } catch (error) {
          if (error instanceof RequestBodyTooLargeError) {
            response.writeHead(413, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
            response.end(JSON.stringify({ ok: false, code: 'session-move/invalid-request', error: '请求体过大。' }))
            return
          }
          if (error instanceof SyntaxError) {
            response.writeHead(400, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
            response.end(JSON.stringify({ ok: false, code: 'session-move/invalid-request', error: '请求格式无效。' }))
            return
          }
          ctx.logger.warn('session move failed: %s', error)
          const payload = publicSessionMoveError(error)
          response.writeHead(sessionMoveStatus(error), { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          response.end(JSON.stringify({ ok: false, ...payload }))
        }
      },
    })
    const disposeExplorer = host.webServer.register({
      kind: 'exact',
      path: explorerEndpoint,
      handler: async (request, response) => {
        if (!authenticateBusinessRequest(ctx, request, response)) return
        if (request.method !== 'POST') { response.writeHead(405, { allow: 'POST' }); response.end(); return }
        if (process.platform !== 'win32') {
          response.writeHead(501, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          response.end(JSON.stringify({ error: '当前平台使用系统默认打开方式。' }))
          return
        }
        try {
          const body = JSON.parse(await readRequestBody(request)) as { path?: unknown }
          if (typeof body.path !== 'string' || body.path.trim() === '') {
            response.writeHead(400, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
            response.end(JSON.stringify({ error: '目录路径无效。' }))
            return
          }
          const authorizedPath = authorizedExplorerWorkspacePath(body.path, host.workspaceRegistry.list().map(workspace => workspace.path))
          if (authorizedPath === undefined) {
            response.writeHead(403, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
            response.end(JSON.stringify({ error: '仅允许打开已注册的工作区目录。' }))
            return
          }
          await foregroundExplorer.open(authorizedPath)
          response.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          response.end(JSON.stringify({ opened: true, foreground: true }))
        } catch (error) {
          ctx.logger.warn('foreground explorer open failed: %s', error)
          response.writeHead(error instanceof SyntaxError ? 400 : 503, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          response.end(JSON.stringify({ error: error instanceof SyntaxError ? '目录路径格式无效。' : '无法在前台打开资源管理器。' }))
        }
      },
    })
    const disposeTimetable = host.webServer.register({
      kind: 'exact',
      path: timetableEndpoint,
      handler: async (request, response) => {
        if (!authenticateBusinessRequest(ctx, request, response)) return
        if (request.method !== 'GET' && request.method !== 'HEAD') {
          response.writeHead(405, { allow: 'GET, HEAD' })
          response.end()
          return
        }
        const url = new URL(request.url ?? '/', 'http://localhost')
        try {
          const payload = await jwSession.timetable(
            undefined,
            url.searchParams.get('xnm') ?? undefined,
            url.searchParams.get('xqm') ?? undefined,
          )
          response.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          response.end(request.method === 'HEAD' ? undefined : JSON.stringify(payload))
        } catch (error) {
          /*
           * 未配置凭据 → 428（需要用户补输入），前端据此弹账号密码框；
           * 其它教务故障 → 503。两者不能混成一个错误，否则用户不知道要不要填密码。
           */
          const missing = error instanceof JwCredentialsMissingError
          const message = error instanceof Error ? error.message : '教务系统暂不可用。'
          if (!missing) ctx.logger.warn('timetable endpoint failed: %s', message)
          response.writeHead(missing ? 428 : 503, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          response.end(JSON.stringify({ ok: false, needsCredentials: missing, error: message }))
        }
      },
    })
    const disposeTimetableTerms = host.webServer.register({
      kind: 'exact',
      path: timetableTermsEndpoint,
      handler: async (request, response) => {
        if (!authenticateBusinessRequest(ctx, request, response)) return
        if (request.method !== 'GET' && request.method !== 'HEAD') {
          response.writeHead(405, { allow: 'GET, HEAD' })
          response.end()
          return
        }
        try {
          const options = await jwSession.terms(undefined)
          response.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          response.end(request.method === 'HEAD' ? undefined : JSON.stringify({ ok: true, ...options }))
        } catch (error) {
          const missing = error instanceof JwCredentialsMissingError
          const message = error instanceof Error ? error.message : '教务系统暂不可用。'
          if (!missing) ctx.logger.warn('timetable terms endpoint failed: %s', message)
          response.writeHead(missing ? 428 : 503, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          response.end(JSON.stringify({ ok: false, needsCredentials: missing, error: message }))
        }
      },
    })
    /*
     * 教务登录态：教师工作的每个子项在打开前都先打这里。
     * GET  检查（已登录直接返回，未登录用已存凭据自动登录）
     * POST 用提交的账号密码登录（弹窗提交）
     */
    const disposeJwSession = host.webServer.register({
      kind: 'exact',
      path: jwSessionEndpoint,
      handler: async (request, response) => {
        if (!authenticateBusinessRequest(ctx, request, response)) return
        try {
          if (request.method === 'GET' || request.method === 'HEAD') {
            const status = await jwSession.status()
            response.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
            response.end(request.method === 'HEAD' ? undefined : JSON.stringify({ ok: true, ...status }))
            return
          }
          if (request.method === 'POST') {
            const body = JSON.parse(await readRequestBody(request)) as unknown
            const record = body !== null && typeof body === 'object' ? body as Record<string, unknown> : {}

            /*
             * 密码留空 → 用本机保存的那份。
             *
             * 登录中心里账号密码都是预填的：账号是明文，密码框显示
             * 掩码（••••••••）但真实值是空的 —— 用户点登录时前端传
             * 空串，由 Host 取本机那份。和易班、小石工的做法一致。
             *
             * ⚠️ 这个路由是**登录中心实际调用的那个**（`/jw-session`）。
             * 另一个 `/jw-auth` 是设置页用的，两处都要处理，别只改一处
             *（踩过 —— 改完没生效，因为改的是另一个）。
             */
            if (typeof record['password'] !== 'string' || record['password'] === '') {
              const saved = await readJwCredentials()
              if (saved !== undefined) {
                record['password'] = saved.password
                if (typeof record['username'] !== 'string' || record['username'].trim() === '') {
                  record['username'] = saved.username
                }
              }
            }

            const credentials = parseJwCredentials(record)
            if (credentials === undefined) {
              response.writeHead(400, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
              response.end(JSON.stringify({
                ok: false,
                error: '账号或密码格式无效。',
                /* 带上诊断信息，F12 里一看就知道哪个字段不合格 */
                detail: {
                  username: String(record['username'] ?? ''),
                  passwordLength: String(record['password'] ?? '').length,
                },
              }))
              return
            }
            const result = await jwSession.loginWith(credentials)
            // 登录成功后默认记住：后续其它教务功能不用再问。
            if (result.loggedIn) await writeJwCredentials(credentials)
            response.writeHead(result.loggedIn ? 200 : 401, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
            response.end(JSON.stringify({ ok: result.loggedIn, ...result }))
            return
          }
          response.writeHead(405, { allow: 'GET, HEAD, POST' })
          response.end()
        } catch (error) {
          const message = error instanceof Error ? error.message : '教务系统暂不可用。'
          ctx.logger.warn('jw-session endpoint failed: %s', message)
          response.writeHead(error instanceof SyntaxError ? 400 : 503, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          response.end(JSON.stringify({ ok: false, error: message }))
        }
      },
    })
    /*
     * 学生成绩（正方教务 N309003「查询学生成绩」）。
     *
     *   GET ?mode=page&pageNum=&pageSize=&筛选…   查一页
     *   GET ?mode=all&筛选…                       拉全量供统计用（有页数上限，会标 truncated）
     *   GET ?mode=meta                            筛选项字典（学年学期/学院/年级…）
     *   GET ?mode=cascade&college=&grade=         专业/班级级联
     *
     * **只读。** 数据范围就是「当前账号自己带的班」—— 这是接口本身的限制，
     * 不是我们加的过滤：即使学院/专业选「全部」，返回的也只有本人带的班级。
     *
     * 会话过期交给 jwSession.grades 内部的 withRelogin 自动重登，
     * 走不到下面的错误分支。
     */
    const disposeGrades = registerRouteSafely(ctx, host, 'grades', {
      kind: 'exact',
      path: gradesEndpoint,
      handler: async (request, response) => {
        if (!authenticateBusinessRequest(ctx, request, response)) return
        const send = (status: number, body: unknown): void => {
          response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          response.end(JSON.stringify(body))
        }
        if (request.method !== 'GET' && request.method !== 'HEAD') {
          response.writeHead(405, { allow: 'GET, HEAD' })
          response.end()
          return
        }
        const url = new URL(request.url ?? '/', 'http://localhost')
        const mode = url.searchParams.get('mode') ?? 'page'
        /*
         * 从查询串解析筛选条件。
         *
         * 两个布尔参数前端会**显式**传 '1' 或 '0'，所以这里只认 '1'：
         * 其余（'0'、空、'false'）一律 false —— 不能把字符串直接当布尔，
         * 'false' 是真值。
         *
         * `failingOnly` 的「默认开启」只在参数**完全缺失**时生效
         *（比如外部直接调接口不传这个参数），正常界面操作一定带值。
         * 早先前端取消勾选时传的是空串，被 queryString 丢掉，
         * 结果命中这里的默认值 —— 表现为「取消了勾选还在筛挂科」。
         */
        const text = (key: string): string => url.searchParams.get(key) ?? ''
        const filter: GradeFilter = {
          termFrom: text('termFrom'),
          termTo: text('termTo'),
          campus: text('campus'),
          college: text('college'),
          grade: text('grade'),
          major: text('major'),
          /*
           * 班级多选：前端用逗号拼成一个参数传过来，这里拆成数组。
           * 多班级的合并查询在 jwSession.grades / gradesAll 里做，
           * 因为上游 bh_id 只认单值。
           */
          classNames: text('className').split(',').map(item => item.trim()).filter(item => item !== ''),
          statusKind: text('statusKind'),
          atSchool: text('atSchool'),
          studentKind: text('studentKind'),
          studentNo: text('studentNo'),
          name: text('name'),
          course: text('course'),
          teacher: text('teacher'),
          graduated: text('graduated') === '1',
          graduationYear: text('graduationYear'),
          // 只有参数缺失才默认开；显式传 '0' 就是关
          failingOnly: text('failingOnly') === '' ? true : text('failingOnly') === '1',
        }
        try {
          /*
           * 角色：界面上选的那个。教师角色没有成绩查询菜单，
           * 所以前端会传一个能查成绩的角色（通常是 bzr）。
           */
          const role = text('role') === '' ? 'bzr' : text('role')
          if (mode === 'roles') {
            const roles = await jwSession.roles()
            send(200, { ok: true, roles })
            return
          }
          if (mode === 'meta') {
            const meta = await jwSession.gradesMeta(undefined, role)
            send(200, { ok: true, meta })
            return
          }
          if (mode === 'cascade') {
            const cascade = await jwSession.gradesCascade(undefined, {
              // 逐级级联：校区 → 学院 → 年级 → 专业 → 班级
              campus: filter.campus,
              college: filter.college,
              grade: filter.grade,
              major: filter.major,
              // 补毕业班很慢（12~16 秒），只有前端明确要才做
              includeGraduated: text('includeGraduated') === '1',
            }, role)
            send(200, { ok: true, ...cascade })
            return
          }
          if (mode === 'all') {
            const result = await jwSession.gradesAll(undefined, filter, 3, role)
            send(200, { ok: true, ...result })
            return
          }
          if (mode !== 'page') {
            send(400, { ok: false, error: '未知的查询类型。' })
            return
          }
          const pageNum = Number(url.searchParams.get('pageNum') ?? '1')
          const pageSize = Number(url.searchParams.get('pageSize') ?? '200')
          const result = await jwSession.grades(
            undefined,
            filter,
            Number.isFinite(pageNum) ? pageNum : 1,
            Number.isFinite(pageSize) && pageSize > 0 ? pageSize : 200,
            role,
          )
          send(200, { ok: true, ...result })
        } catch (error) {
          const missing = error instanceof JwCredentialsMissingError
          const message = error instanceof Error ? error.message : '成绩查询失败。'
          /*
           * 超时单独给 504 并带上可操作的提示。
           *
           * 成绩查询在数据量大的角色下（如院级辅导员，一次要扫全校）
           * 60 秒都出不来。原来一律回 503，界面只能显示一句
           * 「服务不可用」，用户完全不知道该怎么办 —— 实际只要加上
           * 学院/年级/专业任一条件就能快几十倍。
           */
          const timedOut = /超时/.test(message)
          if (!missing) ctx.logger.warn('grades endpoint failed: %s', message)
          send(missing ? 428 : timedOut ? 504 : 503, {
            ok: false,
            needsCredentials: missing,
            timedOut,
            error: message,
          })
        }
      },
    })
    /*
     * 学生资料 —— 「易班采集数据」。
     *
     * 只读，转发到学校易班学工系统的 teacherfindstu 系列接口。
     * 鉴权复用请假模块那份易班会话（同一个账号同一份 Cookie），
     * 所以未登录易班时这里会回 428，界面提示「先去请假审批登录」。
     *
     * 各级都做了空参守卫：没选学院就不打专业接口，避免上游返回全量
     * 或直接报错。
     */
    const disposeStudentYiban = registerRouteSafely(ctx, host, 'student-yiban', {
      kind: 'exact',
      path: studentYibanEndpoint,
      handler: async (request, response) => {
        if (!authenticateBusinessRequest(ctx, request, response)) return
        const send = (status: number, body: unknown): void => {
          response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          response.end(JSON.stringify(body))
        }
        /*
         * 绝大多数 mode 是只读 GET；只有 `detail` 允许 POST ——
         * 列表已经补过主档时，前端把分组一起带过来，省掉一次主档请求。
         */
        if (request.method !== 'GET' && request.method !== 'HEAD' && request.method !== 'POST') {
          response.writeHead(405, { allow: 'GET, HEAD, POST' })
          response.end()
          return
        }
        const url = new URL(request.url ?? '/', 'http://localhost')
        const mode = url.searchParams.get('mode') ?? 'colleges'
        const text = (name: string): string => (url.searchParams.get(name) ?? '').trim()
        /*
         * 图片代理（`mode=image`）：把易班站点上的照片以**同源**方式回给前端。
         *
         * ## 为什么需要
         *
         * 易班图片服务器**不下发 CORS 头**（实测：`content-type: image/jpeg`，
         * 没有任何 `access-control-*`）。所以浏览器里：
         *   - `<img src>` 能正常显示（渲染不受限）
         *   - 但 `fetch()` 会被拦截、`canvas.toDataURL()` 会抛 SecurityError
         * 结果就是「照片看得见，却存不下来」。
         *
         * Host 是 Node 进程，**没有 CORS 限制**，它本来就用易班 Cookie 拉图。
         * 这里让 Host 代取一次、原样回给前端，前端拿到的就是同源响应。
         *
         * ## 为什么只给「保存」用，不给渲染用
         *
         * 渲染直连更快（46 个缩略图就是 46 次额外请求）；
         * 保存是低频操作，多一跳值得。
         *
         * 注意这条分支**直接写二进制**，不能用上面那个 `send`（它会 JSON 序列化）。
         */
        if (mode === 'image') {
          const target = text('url')
          if (target === '') {
            send(400, { ok: false, error: '缺少图片地址。' })
            return
          }
          /*
           * 只允许易班站点：这是个把 URL 原样取回来的接口，
           * 不限定目标就等于给页面开了个任意请求通道。
           */
          let parsed: URL
          try {
            parsed = new URL(target)
          } catch {
            send(400, { ok: false, error: '图片地址无效。' })
            return
          }
          if (parsed.hostname !== 'yiban.shzvce.cn') {
            send(400, { ok: false, error: '只允许取易班站点的图片。' })
            return
          }
          const session = await readYibanSession()
          const imageResponse = await fetch(parsed.toString(), {
            headers: session === undefined ? {} : { Cookie: session.cookie },
          })
          if (!imageResponse.ok) {
            send(imageResponse.status, { ok: false, error: `图片返回 ${imageResponse.status}。` })
            return
          }
          const body = Buffer.from(await imageResponse.arrayBuffer())
          response.writeHead(200, {
            /*
             * 类型以**上游给的内容为准**：前端据此定扩展名。
             * 之前前端从 URL 里抠扩展名，遇上 `...jpg?sign=xx.gnd`
             * 会取到 `.gnd` —— 那正是「保存成 .gnd 文件」的原因。
             */
            'content-type': imageResponse.headers.get('content-type') ?? 'image/jpeg',
            'content-length': String(body.byteLength),
            'cache-control': 'no-store',
          })
          // 写二进制：这个 res 的类型声明只接 string，但运行时接受 Buffer
          ;(response as unknown as { end(chunk: Buffer): void }).end(body)
          return
        }
        try {
          if (mode === 'colleges') {
            send(200, { ok: true, options: await fetchStudentColleges() })
            return
          }
          if (mode === 'majors') {
            send(200, { ok: true, options: await fetchStudentMajors(text('college')) })
            return
          }
          if (mode === 'classes') {
            send(200, { ok: true, options: await fetchStudentClasses(text('major')) })
            return
          }
          if (mode === 'students') {
            const students = await fetchStudentList({
              college: text('college'),
              major: text('major'),
              className: text('className'),
              // 三个精确条件，任填其一即可跨班级查人
              studentNo: text('studentNo'),
              name: text('name'),
              idCard: text('idCard'),
            })
            send(200, { ok: true, students })
            return
          }
          /*
           * 单人主档（列表逐条补字段用）。
           *
           * 上游没有批量接口、而且是**串行处理**：实测并发从 6 提到 24，
           * 一个班 46 人的总耗时都是 22 秒，几乎不变。所以前端按人分批请求、
           * 每回来一批就先填上，用户能看着表格一行行长出来，
           * 而不是对着空白等 20 多秒。
           */
          if (mode === 'row') {
            const id = text('id')
            if (id === '') {
              send(400, { ok: false, error: '缺少学生 id。' })
              return
            }
            const [row] = await fetchStudentListRows([{ id, name: '' }])
            send(200, { ok: true, row })
            return
          }
          /*
           * 一次拿全（保留给需要整体结果的场合，目前界面走上面的逐条模式）。
           */
          if (mode === 'rows') {
            const students = await fetchStudentList({
              college: text('college'),
              major: text('major'),
              className: text('className'),
              studentNo: text('studentNo'),
              name: text('name'),
              idCard: text('idCard'),
            })
            const rows = await fetchStudentListRows(students)
            send(200, { ok: true, rows })
            return
          }
          if (mode === 'detail') {
            const id = text('id')
            if (id === '') {
              send(400, { ok: false, error: '缺少学生 id。' })
              return
            }
            /*
             * 列表已经补过主档时，前端会把整理好的分组一起传过来，
             * 这里就不再请求主档，只剩「家庭情况」那一个接口。
             *
             * 走 POST 是因为分组数据不小（十几个字段），塞 query 会很长。
             */
            let knownGroups: StudentFieldGroup[] | undefined
            /** 列表里算好的照片地址：复用分支不请求主档，照片只能从这里来。 */
            let knownPhotoUrl = ''
            if (request.method === 'POST') {
              const raw = await readRequestBody(request, 256 * 1024)
              if (raw.trim() !== '') {
                try {
                  const parsed = JSON.parse(raw) as { groups?: unknown; photoUrl?: unknown }
                  if (Array.isArray(parsed.groups)) {
                    knownGroups = parsed.groups as StudentFieldGroup[]
                  }
                  if (typeof parsed.photoUrl === 'string') {
                    knownPhotoUrl = parsed.photoUrl
                  }
                } catch {
                  // 解析失败就当没传，回退到完整请求
                }
              }
            }
            send(200, { ok: true, detail: await fetchStudentDetail(id, knownGroups, knownPhotoUrl) })
            return
          }
          send(400, { ok: false, error: `未知的 mode：${mode}` })
        } catch (error) {
          const expired = error instanceof YibanFindStudentSessionExpiredError
          const message = error instanceof Error ? error.message : '易班学生数据获取失败。'
          if (!expired) ctx.logger.warn('student-yiban endpoint failed: %s', message)
          send(expired ? 428 : 503, { ok: false, needsYibanLogin: expired, error: message })
        }
      },
    })
    /*
     * 学生资料 —— 「本地自建数据」。
     *
     * 完全存在本机 Profile 目录下，不碰任何上游接口。
     * GET 读，POST 写（add / update / remove / import）。
     *
     * 写入的鉴权沿用统一的一套（与其它业务接口一致），
     * 数据本身不含密码之类的敏感信息，但仍然是本机私有文件（0600）。
     */
    /*
     * 本地自建数据：**SQLite**（`C:\shzgczyjsxy_tool\students.db`）。
     *
     * 从原来的「7 字段 JSON 文件」升级到「71 字段 SQLite + 照片目录」：
     *   - 数据库和照片都放在固定路径，重装 DSH / 换 profile 都不丢
     *   - 用 Node 24 内置的 `node:sqlite`，不引入原生依赖
     *   - 首次启动自动迁移旧 JSON（迁移完打标记，不重复）
     *
     * 连接在路由注册时建一次并复用 —— `DatabaseSync` 是同步的，
     * 每次请求都开关库既慢又容易在并发下抢锁。
     */
    const localStoreDb = openDatabase()
    const migrateReport = migrateLegacyStudents(localStoreDb)
    if (migrateReport.status === 'migrated') {
      ctx.logger.info('本地学生数据已迁移：导入 %d 条，跳过 %d 条', migrateReport.imported, migrateReport.skipped)
    }

    /*
     * 字典数据源：**插件目录下的 dict.json**（需求：跟插件走）。
     *
     * 首次启动会用内置数据（专业代码/宿舍/民族/入学年级）生成文件；
     * 老版本升级时会把数据库里已有的字典搬过来。
     * 插件目录不可写时自动降级到 C 盘，并记一条日志。
     */
    const dictStore = loadDictStore(localStoreDb)
    setDictStore(dictStore)
    /*
     * 日志要做防御：测试环境的 ctx.logger 不一定有 info/warn
     *（断言脚本会直接跑 plugin()），不能因为打日志把整个启动搞崩。
     */
    try {
      ctx.logger?.info?.(
        '字典数据：%s（来源 %s，%d 个节点）',
        dictStore.location.file,
        dictStore.origin,
        dictStore.data.nodes.length,
      )
      if (dictStore.location.where === 'fallback') {
        ctx.logger?.warn?.('插件目录不可写，字典数据已降级到 %s（不跟插件走）', dictStore.location.file)
      }
    } catch {
      /* 日志失败不影响功能 */
    }
    const disposeStudentLocal = registerRouteSafely(ctx, host, 'student-local', {
      kind: 'exact',
      path: studentLocalEndpoint,
      handler: async (request, response) => {
        if (!authenticateBusinessRequest(ctx, request, response)) return
        const send = (status: number, body: unknown): void => {
          response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          response.end(JSON.stringify(body))
        }
        const url = new URL(request.url ?? '/', 'http://localhost')
        const mode = url.searchParams.get('mode') ?? 'list'
        const id = (url.searchParams.get('id') ?? '').trim()
        try {
          if (request.method === 'GET' || request.method === 'HEAD') {
            if (mode === 'fields') {
              send(200, { ok: true, fields: STUDENT_FIELDS })
              return
            }
            /*
             * 云端连接状态（设置界面用）。
             *
             * 返回当前配置的地址和一次健康检查的结果 ——
             * 让用户能确认「我的插件连的是哪台服务器、通不通」。
             */
            if (mode === 'cloud-status') {
              const config = readCloudConfig()
              const health = await cloudCheckHealth()
              send(200, {
                ok: true,
                baseUrl: config.baseUrl,
                reachable: health.ok,
                message: health.message,
              })
              return
            }
            /*
             * 下载导入模板：**原样转发**云端的 xlsx 字节。
             *
             * 模板里有几百个命名区域和联动公式，Host 自己生成不了
             *（要用 openpyxl），所以这里只做流式转发。
             */
            if (mode === 'import-template') {
              const config = readCloudConfig()
              const templateToken = await resolveHostAuthToken(config)
              try {
                const upstream = await fetch(`${config.baseUrl}/api/import/template`, {
                  headers: templateToken === '' ? {} : { authorization: `Bearer ${templateToken}` },
                  signal: AbortSignal.timeout(60_000),
                })
                if (!upstream.ok) {
                  response.writeHead(upstream.status,
                    { 'content-type': 'application/json; charset=utf-8' })
                  response.end(await upstream.text())
                  return
                }
                const buffer = Buffer.from(await upstream.arrayBuffer())
                response.writeHead(200, {
                  'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                  'content-length': String(buffer.byteLength),
                  'content-disposition': upstream.headers.get('content-disposition')
                    ?? 'attachment; filename="template.xlsx"',
                  'cache-control': 'no-store',
                })
                ;(response as unknown as { end(chunk: Buffer): void }).end(buffer)
              } catch (cause) {
                const message = cause instanceof Error ? cause.message : String(cause)
                send(502, { ok: false, error: `连不上云端：${message}` })
              }
              return
            }
            if (mode === 'dicts') {
              /*
               * 一次返回下拉框需要的全部数据。
               *
               * 需求：字典管理功能已删除，**所有下拉框数据都来自云端**。
               * 所以这里不再读本机 dict.json，两份都从云端拉：
               *   • 层级节点（学院/专业/班级/宿舍楼/宿舍号/专业代码）
               *   • 扁平字典（民族/入学年级/当前年级）
               *
               * **两份各自独立失败**（不用 Promise.all）：
               * 一份挂了另一份还能用，而且能看到具体哪个失败了。
               * 之前用 Promise.all，任一失败就整体失败，界面表现为
               * 「所有下拉框都空」——分不清是没数据还是网络挂了。
               */
              const [nodesResult, valuesResult] = await Promise.allSettled([
                cloudListAllNodes(),
                cloudListDictValues(),
              ])

              if (nodesResult.status === 'rejected') {
                const reason = nodesResult.reason instanceof Error
                  ? nodesResult.reason.message
                  : String(nodesResult.reason)
                ctx.logger.warn('cloud dict nodes failed: %s', reason)
                send(400, { ok: false, error: `读取层级字典失败：${reason}` })
                return
              }
              if (valuesResult.status === 'rejected') {
                const reason = valuesResult.reason instanceof Error
                  ? valuesResult.reason.message
                  : String(valuesResult.reason)
                ctx.logger.warn('cloud dict values failed: %s', reason)
                send(400, { ok: false, error: `读取民族/年级失败：${reason}` })
                return
              }

              send(200, {
                ok: true,
                dicts: valuesResult.value,
                nodes: nodesResult.value,
              })
              return
            }
            if (mode === 'list') {
              /*
               * 6 项筛选条件全部透传给云端。
               *
               * ⚠️ 原来这里只读了一个 `keyword`（早期遗留），
               * 别的条件一个都没传 —— 老师在界面上选了班级，
               * 请求打到云端时却是"无筛选"，于是查出全校学生。
               * 用户实测发现过：「筛选了班级，列表还是全部班级的」。
               *
               * 参数名要和后端 `StudentQuerySchema` 的别名一致
               *（className / studentNo / idCard 是 camelCase）。
               */
              const pick = (name: string): string => (url.searchParams.get(name) ?? '').trim()
              const query: Record<string, string | number> = {}
              for (const key of ['college', 'major', 'className', 'studentNo', 'name', 'idCard']) {
                const value = pick(key)
                if (value !== '') query[key] = value
              }
              /*
               * 分页：前端传 pageSize 就跟着传，不传则用后端的默认值。
               * 一次性把全校拉回来正是我们要避免的负载。
               */
              const pageSize = pick('pageSize')
              if (pageSize !== '') query.pageSize = Number(pageSize)
              const page = pick('page')
              if (page !== '') query.page = Number(page)

              /*
               * 单独 try/catch，把云端的真实错误暴露出来。
               *
               * 之前直接让异常冒到最外层，错误信息被当成通用
               * 「学生数据操作失败」，看不出是网络还是数据问题。
               */
              try {
                const students = await cloudListStudents(query)
                send(200, { ok: true, students, home: toolHome() })
              } catch (cause) {
                const reason = cause instanceof Error ? cause.message : String(cause)
                ctx.logger.warn('cloud list students failed: %s', reason)
                /*
                 * 状态码要**原样透传**，不能一律 400。
                 *
                 * 云端用状态码区分原因：
                 *   401 没登录 / 403 没权限或必须先改密码 / 5xx 服务故障
                 * 一律 400 的话前端分不清"该去登录"还是"系统坏了"
                 *（用户实测就看到了「请先修改初始密码 …（HTTP 400）」）。
                 */
                const code = cause instanceof Error && 'status' in cause
                  ? Number((cause as { status?: number }).status ?? 0)
                  : 0
                send(code >= 400 && code < 600 ? code : 502, {
                  ok: false,
                  error: `读取学生列表失败：${reason}`,
                })
              }
              return
            }
            if (mode === 'export') {
              /*
               * 导出 zip：Excel（.xlsx，84 列和导入模板一致）+ photos/ 照片。
               *
               * **交给云端生成**，不在 Host 本地拼：
               * 照片在云端服务器磁盘上，Host 读本机目录一张都读不到 ——
               * 以前就是这样，导出的 zip 里只有 xlsx、没有 photos/
               *（用户实测发现）。
               *
               * `fields` 参数（逗号分隔的字段 key）：只导那几列。
               * 不传 = 导出全部字段。
               */
              const rawFields = (url.searchParams.get('fields') ?? '').trim()
              const keys = rawFields === ''
                ? []
                : rawFields.split(',').map(item => item.trim()).filter(item => item !== '')

              /*
               * 班级范围：逗号分隔的班级名。空 = 导出全部（当前用户能看到的）。
               *
               * 这只是**缩小范围**，不是权限 ——
               * 云端会把班级条件和权限条件同时拼进 WHERE，
               * 所以就算这里传了别人的班名也导不到。
               */
              const rawClasses = (url.searchParams.get('classes') ?? '').trim()
              const classes = rawClasses === ''
                ? []
                : rawClasses.split(',').map(item => item.trim()).filter(item => item !== '')

              const forwarded = await forwardCloudJson('/import/export', { fields: keys, classes })
              if (forwarded.status !== 200) {
                response.writeHead(forwarded.status, forwarded.headers)
                ;(response as unknown as { end(chunk: Buffer): void }).end(forwarded.body)
                return
              }
              response.writeHead(200, forwarded.headers)
              ;(response as unknown as { end(chunk: Buffer): void }).end(forwarded.body)
              return
            }
            if (mode === 'photo') {
              /*
               * 取照片。**两种环境都要能用**：
               *
               *   • 线上：照片在云服务器磁盘，Nginx 配了 /photos/ 直接发
               *   • 本地开发：没有 Nginx，那个地址是 404
               *
               * 做法：Host 自己去云端取，取到就转发给前端；取不到（本地开发）
               * 就回退读本地照片目录。这样前端 `<img src>` 一行都不用改，
               * 也不用为本地开发额外配 Nginx。
               */
              const relative = url.searchParams.get('path') ?? ''
              if (relative === '') {
                send(400, { ok: false, error: '缺少 path 参数。' })
                return
              }

              let upstream: Response | undefined
              try {
                upstream = await fetch(cloudPhotoUrl(relative), {
                  signal: AbortSignal.timeout(5000),
                })
              } catch {
                upstream = undefined
              }

              if (upstream !== undefined && upstream.ok) {
                /* 云端有：原样转发（不重定向，少一跳） */
                const buffer = Buffer.from(await upstream.arrayBuffer())
                response.writeHead(200, {
                  'content-type': upstream.headers.get('content-type') ?? 'image/jpeg',
                  'content-length': String(buffer.byteLength),
                  'cache-control': 'no-store',
                })
                ;(response as unknown as { end(chunk: Buffer): void }).end(buffer)
                return
              }

              /* 云端没有（本地开发）：读本机照片目录 */
              const bytes = readPhoto(relative)
              if (bytes === undefined) {
                send(404, { ok: false, error: '照片不存在。' })
                return
              }
              const mime = relative.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg'
              response.writeHead(200, {
                'content-type': mime,
                'content-length': String(bytes.byteLength),
                'cache-control': 'no-store',
              })
              ;(response as unknown as { end(chunk: Uint8Array): void }).end(bytes)
              return
            }
            send(400, { ok: false, error: `未知的 mode：${mode}` })
            return
          }
          if (request.method !== 'POST') {
            response.writeHead(405, { allow: 'GET, HEAD, POST' })
            response.end()
            return
          }

          /*
           * multipart 上传（Excel 导入、照片批量上传）**原样转发给云端**。
           *
           * 这些请求体是二进制，不能走下面的 JSON 解析 ——
           * `toString('utf8')` 会把图片数据毁掉。
           * 上限给 200 MB：300 张照片 × 几百 KB 也够。
           */
          const contentType = String(
            (request.headers as Record<string, string | undefined>)['content-type'] ?? '')
          if (contentType.includes('multipart/form-data')) {
            await forwardMultipart(request, response, mode, contentType)
            return
          }

          // 请求体上限：带照片 base64 的也能进来，给 12MB
          const raw = await readRequestBody(request, 12 * 1024 * 1024)
          let payload: unknown = undefined
          if (raw.trim() !== '') {
            try {
              payload = JSON.parse(raw) as unknown
            } catch {
              send(400, { ok: false, error: '请求体不是合法 JSON。' })
              return
            }
          }
          const body = (payload !== null && typeof payload === 'object')
            ? payload as Record<string, unknown>
            : {}
          if (mode === 'add') {
            const result = await cloudAddStudent(body)
            if ('error' in result) {
              /* fieldErrors 让界面能在每个输入框下分别标红，而不是只弹一条 */
              send(400, { ok: false, error: result.error, fieldErrors: result.fieldErrors })
              return
            }
            /*
             * ⚠️ **写库已经成功了**，后面这一步失败绝不能把整个响应当错误。
             *
             * 原来的写法是：
             *   send(200, { ok: true, id, students: await cloudListStudents() })
             * —— `await` 在参数位置先执行，一旦刷新列表抛异常（网络抖动、
             * 401、超时…），`send(200, …)` 根本不会执行，异常冒到外层 catch
             * 变成错误响应。用户看到「无法保存 · 请先登录」，
             * 但**数据其实已经进库了** —— 他会重复提交，然后撞唯一约束。
             *
             * 现在：先确保成功响应发出去，列表刷新失败就返回空数组，
             * 前端会自己再拉一次（它可以接受没有 students 字段）。
             */
            let students: unknown[] = []
            try {
              students = await cloudListStudents()
            } catch (refreshError) {
              ctx.logger.warn('新增成功但刷新列表失败（数据已入库）：%s',
                refreshError instanceof Error ? refreshError.message : refreshError)
            }
            send(200, { ok: true, id: result.id, students })
            return
          }
          if (mode === 'update') {
            if (id === '') {
              send(400, { ok: false, error: '缺少 id。' })
              return
            }
            const result = await cloudUpdateStudent(id, body)
            if ('error' in result) {
              send(400, { ok: false, error: result.error, fieldErrors: result.fieldErrors })
              return
            }
            // 同 add：写库已成功，刷新列表失败不能把整个响应当错误
            let updated: unknown[] = []
            try {
              updated = await cloudListStudents()
            } catch (refreshError) {
              ctx.logger.warn('修改成功但刷新列表失败（数据已入库）：%s',
                refreshError instanceof Error ? refreshError.message : refreshError)
            }
            send(200, { ok: true, students: updated })
            return
          }
          if (mode === 'remove') {
            if (id === '') {
              send(400, { ok: false, error: '缺少 id。' })
              return
            }
            const removed = await cloudRemoveStudent(id)
            // 同 add：删除已生效，刷新列表失败不能把整个响应当错误
            let remaining: unknown[] = []
            try {
              remaining = await cloudListStudents()
            } catch (refreshError) {
              ctx.logger.warn('删除成功但刷新列表失败（已删除）：%s',
                refreshError instanceof Error ? refreshError.message : refreshError)
            }
            send(200, { ok: true, removed, students: remaining })
            return
          }
          /*
           * 上传照片：前端把图片读成 base64 传过来，这里落盘并**返回相对路径**。
           * 存相对路径（需求）：换机器、换盘符都能找到，导出时不用改写。
           */
          /*
           * 上传照片：前端把图片读成 base64 传过来，这里转发到云端。
           *
           * 云端按**学生 id** 存（不是学号），所以前端要先保存学生拿到 id
           * 再传照片 —— 这个顺序由前端保证（保存时先建学生再传图）。
           */
          if (mode === 'photo') {
            const studentId = typeof body.studentId === 'string' ? body.studentId.trim() : ''
            const base64 = typeof body.data === 'string' ? body.data : ''
            const ext = typeof body.ext === 'string' ? body.ext : 'jpg'
            if (studentId === '' || base64 === '') {
              send(400, { ok: false, error: '缺少学生 id 或图片数据。' })
              return
            }
            if (!['jpg', 'jpeg', 'png'].includes(ext.toLowerCase())) {
              send(400, { ok: false, error: '照片只支持 jpg / png。' })
              return
            }
            if (Buffer.from(base64, 'base64').byteLength > 8 * 1024 * 1024) {
              send(400, { ok: false, error: '照片过大（上限 8MB）。' })
              return
            }
            const result = await cloudSavePhoto(studentId, base64, ext)
            if (typeof result !== 'string') {
              send(400, { ok: false, error: result.error })
              return
            }
            send(200, { ok: true, photo: result })
            return
          }
          /*
           * 改云端地址（设置界面用）。改完立即做一次健康检查，
           * 让用户当场知道新地址通不通。
           */
          if (mode === 'cloud-config') {
            const baseUrl = typeof body.baseUrl === 'string' ? body.baseUrl.trim() : ''
            if (baseUrl !== '' && !/^https?:\/\//i.test(baseUrl)) {
              send(400, { ok: false, error: '地址必须以 http:// 或 https:// 开头' })
              return
            }
            const saved = writeCloudConfig({ baseUrl })
            const health = await cloudCheckHealth()
            send(200, {
              ok: true,
              baseUrl: saved.baseUrl,
              reachable: health.ok,
              message: health.message,
            })
            return
          }
          /*
           * 按专业名查专业代码（A+B 混合里的「B：自动匹配」）。
           *
           * 界面选了专业后调这个接口自动带出代码。匹配逻辑放在 Host 侧：
           * 要遍历 1469 个节点，放前端得把整棵树传下去，不划算。
           */
          if (mode === 'match-major-code') {
            const majorName = typeof body.majorName === 'string' ? body.majorName : ''
            send(200, { ok: true, majorCode: matchMajorCode(localStoreDb, majorName) })
            return
          }
          /*
           * Excel 导入 / 照片批量上传：**base64 + JSON 转发给云端**。
           *
           * 为什么不用 multipart：实测在 Host 这一层会挂住不返回
           *（浏览器控制台里连请求都看不到），界面永远停在「正在校验…」。
           * 项目里所有其他 POST 都是 JSON，这条路验证过是通的。
           *
           * 代价是文件胖 33%（226 KB 的表格变 300 KB），完全可以接受。
           */
          if (mode === 'import-apply'
            || mode === 'import-error-report' || mode === 'import-photos') {
            const target = mode === 'import-apply' ? '/import/apply'
                : mode === 'import-error-report' ? '/import/error-report'
                  : '/import/photos'
            const forwarded = await forwardJsonUpload(target, body)
            response.writeHead(forwarded.status, forwarded.headers)
            ;(response as unknown as { end(chunk: Buffer): void }).end(forwarded.body)
            return
          }
          if (mode === 'import') {
            /* 旧版 CSV 导入：已被 Excel 导入取代 */
            send(400, {
              ok: false,
              error: 'CSV 导入已停用，请改用「通过 Excel 批量导入」。',
            })
            return
          }
          send(400, { ok: false, error: `未知的 mode：${mode}` })
        } catch (error) {
          const message = error instanceof Error ? error.message : '本地学生数据操作失败。'
          ctx.logger.warn('student-local endpoint failed: %s', message)
          send(400, { ok: false, error: message })
        }
      },
    })
    /*
     * 学生导入：**本地预演** + 模板生成 + 导出。
     *
     * ## 现在的导入流程
     *
     *     选 Excel → 预演（dryRun）→ 老师看结果 → 确认 → 真正写库
     *
     * 预演原来是传文件到后端跑一遍（跑完回滚）。现在改成**本地跑**：
     *
     *     选 Excel → 本地 50ms 出结果 → 确认 → 只上传一次
     *
     * 好处：
     *   · 老师立刻看到哪一行哪一格有问题，不用等网络
     *   · 再也不上传两次（原来预演和正式各传一遍）
     *   · 原始 Excel 不出本机（正式上传的是校验过的数据）
     *
     * ## ⚠️ 写库仍然在后端
     *
     * 唯一性校验（学号/身份证重复）、班级权限、事务保护 ——
     * 这些都需要全局视角，只能在服务端做。
     *
     * ## 字典数据从哪来
     *
     * 本地校验要判断「学院/专业/班级是否存在」。这些是共享数据，
     * 由前端从 `mode=dicts` 拉一次后随预演请求一起传上来。
     */
    const disposeStudentImportPreview = registerRouteSafely(
      ctx, host, 'student-import-preview', {
        kind: 'exact',
        path: `${CODEX_UI_API_ENDPOINTS.studentCloud}/import-preview`,
        handler: async (request, response) => {
          if (!authenticateBusinessRequest(ctx, request, response)) return
          if (request.method !== 'POST') {
            response.writeHead(405, { allow: 'POST' })
            response.end()
            return
          }

          let body: Record<string, unknown>
          try {
            body = JSON.parse(await readRequestBody(request, 32 * 1024 * 1024)) as Record<string, unknown>
          } catch {
            sendJsonBody(response, 400, { ok: false, error: '请求体格式错误。' })
            return
          }

          const base64 = typeof body.data === 'string' ? body.data : ''
          if (base64 === '') {
            sendJsonBody(response, 400, { ok: false, error: '没有收到文件内容。' })
            return
          }

          try {
            const data = Buffer.from(base64, 'base64')
            const rows = await readRows(data)

            // 字典：前端传上来（它刚从后端拉的），没传就空着 ——
            // 那样只会跳过「字典层级校验」，格式和必填照常查
            const nodes = (body.nodes ?? {}) as Record<string, { id: string; name: string; parentId?: string | null }[]>
            const result = validateRows(rows, nodes)

            sendJsonBody(response, 200, {
              ok: true,
              total: rows.length,
              passed: result.rows.length,
              failed: result.errorRows.length,
              errors: result.errors.map(item => ({
                row: item.row,
                field: item.field,
                message: item.message,
              })),
              // 通过的行只回行号（数据本身在老师的文件里，
              // 确认时前端会重新带上原文件）
              passedRows: result.rows.map(item => item.row),
            })
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error)
            ctx.logger.warn('student import preview failed: %s', message)
            sendJsonBody(response, 500, { ok: false, error: `读取失败：${message}` })
          }
        },
      })

    /*
     * 导入模板：**本地生成**。
     *
     * 原来走后端 `import_template.py`（701 行）。现在模板在插件里生成，
     * 老师点「下载模板」秒出，不用等网络。
     *
     * 需要字典数据（下拉选项、地区三级）—— 由前端传上来。
     */
    const disposeStudentTemplate = registerRouteSafely(
      ctx, host, 'student-import-template', {
        kind: 'exact',
        path: `${CODEX_UI_API_ENDPOINTS.studentCloud}/import-template-local`,
        handler: async (request, response) => {
          if (!authenticateBusinessRequest(ctx, request, response)) return
          if (request.method !== 'POST') {
            response.writeHead(405, { allow: 'POST' })
            response.end()
            return
          }

          let body: Record<string, unknown>
          try {
            body = JSON.parse(await readRequestBody(request, 16 * 1024 * 1024)) as Record<string, unknown>
          } catch {
            sendJsonBody(response, 400, { ok: false, error: '请求体格式错误。' })
            return
          }

          try {
            const nodes = (body.nodes ?? {}) as Record<string, { id: string; name: string; parentId?: string | null }[]>
            const values = (body.values ?? {}) as Record<string, string[]>
            /*
             * 地区三级数据**插件里有现成的**（`src/data/region-3.json`，
             * 124 KB），直接从插件目录读 —— 让前端来回传这么大一份没意义。
             */
            const regions = await readRegionTree(pluginRoot())

            const workbook = await buildTemplate({ nodes, values, regions })
            const base64 = Buffer.from(workbook).toString('base64')
            sendJsonBody(response, 200, {
              ok: true,
              fileName: '学生数据导入模板.xlsx',
              data: base64,
            })
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error)
            ctx.logger.warn('student template failed: %s', message)
            sendJsonBody(response, 500, { ok: false, error: `生成失败：${message}` })
          }
        },
      })

    /*
     * 继续教育：打开浏览器、注入油猴脚本、跳到指定网站。
     *
     * ## 流程
     *
     *   1. 找本机的 Edge（没有就 Chrome）
     *   2. 用独立用户数据目录启动，带 CDP 调试端口
     *   3. 给所有 page target 挂 `addScriptToEvaluateOnNewDocument`
     *      —— 等价于油猴的 `@run-at document-start`
     *   4. 脚本自己判断域名（我们额外包了一层 `*.yxlearning.com` 守卫）
     *
     * ## 为什么不用油猴
     *
     * 用户确认可以不装。油猴本身也是往页面注入代码 ——
     * 我们直接用 CDP 做同样的事，效果一致，还少一个分发包。
     */
    const disposeXjbtContinueEdu = registerRouteSafely(ctx, host, 'xjbt-continue-edu', {
      kind: 'exact',
      path: `${CODEX_UI_API_ENDPOINTS.preferences}/xjbt/continue-edu`,
      handler: async (request, response) => {
        if (!authenticateBusinessRequest(ctx, request, response)) return
        if (request.method !== 'POST') {
          response.writeHead(405, { allow: 'POST' })
          response.end()
          return
        }

        let body: Record<string, unknown> = {}
        try {
          const raw = await readRequestBody(request, 64 * 1024)
          if (raw !== '') body = JSON.parse(raw) as Record<string, unknown>
        } catch {
          sendJsonBody(response, 400, { ok: false, error: '请求体格式错误。' })
          return
        }

        const url = typeof body['url'] === 'string' && body['url'] !== ''
          ? body['url']
          : ''

        try {
          const profileDir = path.join(os.homedir(), '.dsh', 'profiles', 'desktop')

          /* 读已保存的账号密码（没有就传 undefined，让老师手输） */
          const saved = await readXjbtCredentials(profileDir)

          /* 生成登录辅助脚本（自动填表 + 识别验证码） */
          const loginHelper = await buildLoginHelperScript(
            pluginRoot(), DIGIT_TEMPLATES, saved,
          )

          const result = await launchContinueEdu({
            root: pluginRoot(),
            home: os.homedir(),
            url,
            loginHelper,
          })
          sendJsonBody(response, 200, {
            ok: true,
            ...result,
            hasSavedCredential: saved !== undefined,
          })
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          /*
           * 找不到浏览器是**预期内**的情况（极少数精简系统），
           * 给一句人话 + 下载链接，别让老师对着报错发呆。
           */
          if (message.includes('没有找到 Edge 或 Chrome')) {
            sendJsonBody(response, 200, {
              ok: false,
              code: 'no-browser',
              error: message,
              downloadUrl: 'https://www.microsoft.com/edge',
            })
            return
          }
          ctx.logger.warn('xjbt continue-edu failed: %s', message)
          sendJsonBody(response, 200, { ok: false, error: message })
        }
      },
    })

    /*
     * 继续教育凭据：读写。
     *
     *   GET    /preferences/xjbt/credentials   → 有没有存过（**不回传密码**）
     *   POST   /preferences/xjbt/credentials   → 保存
     *   DELETE /preferences/xjbt/credentials   → 清除
     *
     * 存在本机（`~/.dsh/profiles/desktop/.dsh-jxjy-credentials.json`），
     * 和教务凭据同一个做法。
     */
    const disposeXjbtCredentials = registerRouteSafely(ctx, host, 'xjbt-credentials', {
      kind: 'exact',
      path: `${CODEX_UI_API_ENDPOINTS.preferences}/xjbt/credentials`,
      handler: async (request, response) => {
        if (!authenticateBusinessRequest(ctx, request, response)) return

        const profileDir = path.join(os.homedir(), '.dsh', 'profiles', 'desktop')

        /* ---- 查询：只报有没有、账号是什么，不回密码 ---- */
        if (request.method === 'GET' || request.method === 'HEAD') {
          const saved = await readXjbtCredentials(profileDir)
          sendJsonBody(response, 200, {
            ok: true,
            hasCredential: saved !== undefined,
            account: saved?.account ?? '',
          })
          return
        }

        /* ---- 清除 ---- */
        if (request.method === 'DELETE') {
          await clearXjbtCredentials(profileDir)
          sendJsonBody(response, 200, { ok: true })
          return
        }

        /* ---- 保存 ---- */
        if (request.method !== 'POST') {
          response.writeHead(405, { allow: 'GET, HEAD, POST, DELETE' })
          response.end()
          return
        }

        let body: Record<string, unknown>
        try {
          body = JSON.parse(await readRequestBody(request, 16 * 1024)) as Record<string, unknown>
        } catch {
          sendJsonBody(response, 400, { ok: false, error: '请求体格式错误。' })
          return
        }

        const account = typeof body['account'] === 'string' ? body['account'].trim() : ''
        const password = typeof body['password'] === 'string' ? body['password'] : ''
        if (account === '' || password === '') {
          sendJsonBody(response, 400, { ok: false, error: '账号和密码都不能为空。' })
          return
        }

        try {
          await writeXjbtCredentials(profileDir, { account, password })
          sendJsonBody(response, 200, { ok: true })
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          ctx.logger.warn('xjbt credentials save failed: %s', message)
          sendJsonBody(response, 500, { ok: false, error: `保存失败：${message}` })
        }
      },
    })

    /*
     * 继续教育：登录 + 拉数据（不开浏览器）。
     *
     * ## 三个接口
     *
     *   POST /preferences/xjbt/jxjy-login   账号密码登录
     *   GET  /preferences/xjbt/overview     拉全部数据
     *   POST /preferences/xjbt/jxjy-logout  退出
     *
     * ## 会话存哪
     *
     * 内存里。进程重启就要重新登录 —— 但账号密码存在本机文件里，
     * 所以重启后会自动重新登录，用户无感。
     */
    const disposeJxjyData = registerRouteSafely(ctx, host, 'jxjy-data', {
      kind: 'exact',
      path: `${CODEX_UI_API_ENDPOINTS.preferences}/xjbt/jxjy-login`,
      handler: async (request, response) => {
        if (!authenticateBusinessRequest(ctx, request, response)) return
        if (request.method !== 'POST') {
          response.writeHead(405, { allow: 'POST' })
          response.end()
          return
        }

        let body: Record<string, unknown>
        try {
          body = JSON.parse(await readRequestBody(request, 16 * 1024)) as Record<string, unknown>
        } catch {
          sendJsonBody(response, 400, { ok: false, error: '请求体格式错误。' })
          return
        }

        const account = typeof body['account'] === 'string' ? body['account'].trim() : ''
        const password = typeof body['password'] === 'string' ? body['password'] : ''
        if (account === '' || password === '') {
          sendJsonBody(response, 400, { ok: false, error: '账号和密码都不能为空。' })
          return
        }

        try {
          const session = await loginJxjy(account, password)
          jxjySession = session

          /* 登录成功 → 存本机，下次自动用 */
          const profileDir = path.join(os.homedir(), '.dsh', 'profiles', 'desktop')
          await writeXjbtCredentials(profileDir, { account, password })

          sendJsonBody(response, 200, {
            ok: true,
            account,
            apiToken: session.apiToken.slice(0, 8),
          })
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          ctx.logger.warn('jxjy login failed: %s', message)
          sendJsonBody(response, 200, { ok: false, error: message })
        }
      },
    })

    const disposeJxjyOverview = registerRouteSafely(ctx, host, 'jxjy-overview', {
      kind: 'exact',
      path: `${CODEX_UI_API_ENDPOINTS.preferences}/xjbt/overview`,
      handler: async (request, response) => {
        if (!authenticateBusinessRequest(ctx, request, response)) return

        try {
          const annual = await withJxjySession(ctx, async session => {
            return await fetchAnnualRecords(session)
          })

          sendJsonBody(response, 200, {
            ok: true,
            account: jxjySession?.account ?? '',
            annual,
            /*
             * 公需课 / 专业课进度、证书、发票还没做 —— 先回空，
             * 前端显示「加载中」或者占位。
             */
            learning: null,
          })
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)

          /*
           * 需要登录（没凭据 / 会话失效）→ 返回 `need-login`，
           * 前端据此显示登录表单。
           *
           * ⚠️ 用 `instanceof` 而不是字符串匹配 —— 之前靠
           * `message.includes('过期')` 判断，「没有凭据」那条
           * 「请先登录继续教育平台。」匹配不上，被当成普通错误，
           * 前端就卡在红框 + 重试的死循环里（用户实测）。
           */
          if (error instanceof JxjyLoginRequiredError
            || message.includes('过期') || message.includes('失效')) {
            jxjySession = null
            sendJsonBody(response, 200, {
              ok: false,
              code: 'need-login',
              error: error instanceof JxjyLoginRequiredError ? '' : message,
            })
            return
          }
          ctx.logger.warn('jxjy overview failed: %s', message)
          sendJsonBody(response, 200, { ok: false, error: message })
        }
      },
    })

    /*
     * 科研绘图：列表（只有标题和搜索文字，不含 SVG 本身）。
     *
     *   GET /preferences/drawings/list
     *   → { ok, drawings: [{ id, title, text }] }
     *
     * 186 张合计 2.93 MB，一次性发全部 SVG 会白等 —— 所以列表
     * 只给元信息，点开某张时再走下面的 detail 接口。
     */
    const disposeDrawingsList = registerRouteSafely(ctx, host, 'drawings-list', {
      kind: 'exact',
      path: CODEX_UI_API_ENDPOINTS.preferences + '/drawings/list',
      handler: async (request, response) => {
        if (!authenticateBusinessRequest(ctx, request, response)) return

        try {
          const drawings = await listDrawings(pluginRoot())
          sendJsonBody(response, 200, { ok: true, drawings })
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          ctx.logger.warn('list drawings failed: %s', message)
          sendJsonBody(response, 200, { ok: false, error: message })
        }
      },
    })

    /*
     * 科研绘图：直接返回 SVG 原文（给 `<img src>` 用）。
     *
     *   GET /preferences/drawings/raw?id=142
     *   → Content-Type: image/svg+xml，body 是 SVG 原文
     *
     * ## 为什么单独开这个接口
     *
     * 前端先把 SVG 转成 base64 data URL 塞进 `<img src>`，实测**图片
     * 全是破图**（DOM 里有 `<img>`，src 也有值，但浏览器渲染不出来，
     * 控制台还不报错）。换成 Blob URL 同样不行。
     *
     * 那就不做任何转换 —— 让浏览器直接向这个地址发 HTTP 请求，
     * Host 原样把 SVG 吐回去。`<img>` 天生支持这种加载方式。
     *
     * ## 认证
     *
     * 和其他业务接口一样调 `authenticateBusinessRequest` ——
     * 它校验 `host`/`origin`/`sec-fetch-*` 这些**请求头**。
     *
     * `<img>` 发出的同源请求会自动带上这些头，所以加认证不影响加载。
     * （一开始我为了「让图片能显示」去掉了认证，被断言拦下来了 ——
     *  那是个不该开的后门。）
     */
    const disposeDrawingsRaw = registerRouteSafely(ctx, host, 'drawings-raw', {
      kind: 'exact',
      path: CODEX_UI_API_ENDPOINTS.preferences + '/drawings/raw',
      handler: async (request, response) => {
        /*
         * 和其他业务接口一样校验来源。
         *
         * `<img>` 发的同源请求会自动带上 host/origin/sec-fetch-* 这些头，
         * 所以加认证不影响图片加载。
         */
        if (!authenticateBusinessRequest(ctx, request, response)) return

        const url = new URL(request.url ?? '/', 'http://localhost')
        const id = (url.searchParams.get('id') ?? '').trim()

        /* id 会拼文件名，必须挡路径穿越 */
        if (id === '' || id.includes('..') || id.includes('/') || id.includes('\\')) {
          response.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' })
          response.end('bad id')
          return
        }

        try {
          const svg = await readDrawing(pluginRoot(), id)
          if (svg === undefined) {
            response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
            response.end('not found')
            return
          }

          /*
           * 两步处理，都会直接决定 `<img>` 能不能渲染出来：
           *
           * ① **补 width/height** —— 有些素材只有 viewBox，
           *    `<img>` 会按 0×0 渲染成破图。
           *
           * ② **转义裸 `&`** —— XML 里 `&` 是实体引用的开头，
           *    素材里有大量 `Metrics & Logs` 这种裸 `&`，
           *    会让整个文档解析失败。而 `<img>` 加载解析失败的 SVG
           *    是静默的（不报错、不显示）—— 这就是之前「DOM 里有 img
           *    但图片空白」的真正原因。
           */
          /*
           * 三步处理，顺序不能换：
           *
           *   ① 去掉末尾「给 AI 的提示词」段落 —— 按 `</svg>` 切
           *   ② 把 `<svg` 之前的东西剥掉 + 补 width/height
           *   ③ 转义裸 `&`
           *
           * ① 必须最先做：提示词里可能有裸 `&` 或类似 `<` 的字符，
           * 先转义会把提示词内容也改掉（虽然最后反正要丢掉，但净化
           * 过的文本更难排查）。
           */
          const ready = escapeBareAmpersand(
            ensureSvgSizeForImage(stripPromptTail(svg)),
          )

          response.writeHead(200, {
            'content-type': 'image/svg+xml; charset=utf-8',
            'cache-control': 'public, max-age=3600',
          })
          response.end(ready)
        } catch (error) {
          ctx.logger.warn('read drawing raw failed: %s', error instanceof Error ? error.message : String(error))
          response.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' })
          response.end('error')
        }
      },
    })

    /*
     * 专业教学标准（cvae.com.cn）：字典 + 列表 + 详情。
     *
     *   GET  /preferences/cvae/dicts?level=2
     *        → { ok, categories, levels, majorCategories }
     *
     *   POST /preferences/cvae/standards
     *        body: { page, pageSize, category?, level?, majorCategory?, keyword? }
     *        → { ok, total, list }
     *
     *   GET  /preferences/cvae/standard?id=xxx
     *        → { ok, standard }
     *
     * ## 为什么走 Host 而不是前端直连
     *
     *   · 接口要 AES 加密（密钥在服务端，前端不该知道）
     *   · 对方证书链不完整，要在 Host 侧处理 TLS
     *   · 跨域：对方没开 CORS
     */
    const disposeCvaeDicts = registerRouteSafely(ctx, host, 'cvae-dicts', {
      kind: 'exact',
      path: CODEX_UI_API_ENDPOINTS.preferences + '/cvae/dicts',
      handler: async (request, response) => {
        if (!authenticateBusinessRequest(ctx, request, response)) return

        const url = new URL(request.url ?? '/', 'http://localhost')
        const level = (url.searchParams.get('level') ?? '').trim()

        try {
          /*
           * 三个字典并行拉 —— 串行要 3 个来回，并行只要 1 个的时间。
           * `majorCategories` 依赖 level，但它自己的请求可以并行发。
           */
          const [categories, levels, majorCategories] = await Promise.all([
            fetchCategories(),
            fetchLevels(),
            fetchMajorCategories(level),
          ])
          sendJsonBody(response, 200, { ok: true, categories, levels, majorCategories })
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          ctx.logger.warn('cvae dicts failed: %s', message)
          sendJsonBody(response, 200, { ok: false, error: message })
        }
      },
    })

    const disposeCvaeStandards = registerRouteSafely(ctx, host, 'cvae-standards', {
      kind: 'exact',
      path: CODEX_UI_API_ENDPOINTS.preferences + '/cvae/standards',
      handler: async (request, response) => {
        if (!authenticateBusinessRequest(ctx, request, response)) return
        if (request.method !== 'POST') {
          response.writeHead(405, { allow: 'POST' })
          response.end()
          return
        }

        let body: Record<string, unknown>
        try {
          body = JSON.parse(await readRequestBody(request)) as Record<string, unknown>
        } catch {
          sendJsonBody(response, 400, { ok: false, error: '请求体格式错误。' })
          return
        }

        const num = (value: unknown, fallback: number): number =>
          (typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : fallback)
        const str = (value: unknown): string => (typeof value === 'string' ? value : '')

        try {
          const page = await fetchStandards(
            num(body['page'], 1),
            num(body['pageSize'], 20),
            {
              category: str(body['category']),
              level: str(body['level']),
              majorCategory: str(body['majorCategory']),
              keyword: str(body['keyword']),
            },
          )
          sendJsonBody(response, 200, { ok: true, total: page.total, list: page.list })
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          ctx.logger.warn('cvae standards failed: %s', message)
          sendJsonBody(response, 200, { ok: false, error: message })
        }
      },
    })

    const disposeCvaeStandard = registerRouteSafely(ctx, host, 'cvae-standard', {
      kind: 'exact',
      path: CODEX_UI_API_ENDPOINTS.preferences + '/cvae/standard',
      handler: async (request, response) => {
        if (!authenticateBusinessRequest(ctx, request, response)) return

        const url = new URL(request.url ?? '/', 'http://localhost')
        const id = (url.searchParams.get('id') ?? '').trim()
        if (id === '') {
          sendJsonBody(response, 400, { ok: false, error: '缺少 id。' })
          return
        }

        try {
          const standard = await fetchStandardDetail(id)
          sendJsonBody(response, 200, { ok: true, standard })
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          ctx.logger.warn('cvae standard failed: %s', message)
          sendJsonBody(response, 200, { ok: false, error: message })
        }
      },
    })

    /*
     * 专业教学标准：提取正文文字（在线阅读用）。
     *
     *   GET /preferences/cvae/standard-text?id=<标准 id>
     *        → { ok, pages: [{ page, text }], pageCount }
     *
     * ## 为什么不直接显示 PDF
     *
     * 渲染 PDF 要 `<canvas>`：
     *   · Host（Node）没有 canvas
     *   · 前端 bundle 只允许 require 4 个模块，引不进 pdfjs
     *
     * 而 `getTextContent()` 是纯 JS，Host 侧能跑（实测 9 页 1.6 秒）。
     *
     * ## 好处
     *
     *   · 文字可选中、可复制（引用条文时方便）
     *   · 能全文搜索
     *   · 体积小得多（334 KB PDF → 文字约 6 KB）
     *   · 能直接喂给 AI 分析
     *
     * 想看原版排版就走「下载附件」。
     */
    const disposeCvaeStandardText = registerRouteSafely(ctx, host, 'cvae-standard-text', {
      kind: 'exact',
      path: CODEX_UI_API_ENDPOINTS.preferences + '/cvae/standard-text',
      handler: async (request, response) => {
        if (!authenticateBusinessRequest(ctx, request, response)) return

        const url = new URL(request.url ?? '/', 'http://localhost')
        const id = (url.searchParams.get('id') ?? '').trim()
        if (id === '') {
          sendJsonBody(response, 400, { ok: false, error: '缺少 id。' })
          return
        }

        try {
          /* 先查详情拿到附件 id */
          const standard = await fetchStandardDetail(id)
          if (standard.fj === undefined || standard.fj === '') {
            sendJsonBody(response, 200, { ok: false, error: '这条标准没有附件。' })
            return
          }

          const result = await fetchPdfText(standard.fj)
          sendJsonBody(response, 200, {
            ok: true,
            pageCount: result.pageCount,
            pages: result.pages,
            /* 顺带把附件 id 带回去，前端做「下载原版」用 */
            attachmentId: standard.fj,
          })
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          ctx.logger.warn('cvae standard text failed: %s', message)
          sendJsonBody(response, 200, { ok: false, error: message })
        }
      },
    })

    /*
     * 政策文件（通知公告）。
     *
     *   POST /preferences/cvae/policies
     *        body: { page, pageSize }
     *        → { ok, total, list }   （list 里的 xwnr 是 200 字摘要）
     *
     *   GET  /preferences/cvae/policy?id=xxx
     *        → { ok, policy }        （xwnr 是全文 HTML，已净化）
     *
     * ## 数据来源
     *
     * 和「专业教学标准」是同一个接口（`queryListByPage` / `queryOne`），
     * 只是 sqlid 和栏目编码不同（`sslm: '02'` = 通知公告）。
     *
     * 列表里的 `xwnr` 只有 200 字（服务端截断），完整正文在
     * `queryOne` 里（实测 2016 字）。
     *
     * ## 为什么不抓 moe.gov.cn
     *
     * 试过：那个站对非浏览器请求返回**无限 302**（https → http → http…），
     * 反爬。而 cvae 自己就有全文，不用绕。
     */
    const disposeCvaePolicies = registerRouteSafely(ctx, host, 'cvae-policies', {
      kind: 'exact',
      path: CODEX_UI_API_ENDPOINTS.preferences + '/cvae/policies',
      handler: async (request, response) => {
        if (!authenticateBusinessRequest(ctx, request, response)) return
        if (request.method !== 'POST') {
          response.writeHead(405, { allow: 'POST' })
          response.end()
          return
        }

        let body: Record<string, unknown>
        try {
          body = JSON.parse(await readRequestBody(request)) as Record<string, unknown>
        } catch {
          sendJsonBody(response, 400, { ok: false, error: '请求体格式错误。' })
          return
        }

        const num = (value: unknown, fallback: number): number =>
          (typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : fallback)

        try {
          const page = await fetchPolicies(num(body['page'], 1), num(body['pageSize'], 20))
          /*
           * 摘要里的 HTML 也净化一下 —— 列表里虽然只显示纯文本，
           * 但前端可能拿它做高亮，带标签会出问题。
           */
          const list = page.list.map(item => ({
            ...item,
            xwnr: item.xwnr === undefined ? '' : sanitizePolicyHtml(item.xwnr),
          }))
          sendJsonBody(response, 200, { ok: true, total: page.total, list })
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          ctx.logger.warn('cvae policies failed: %s', message)
          sendJsonBody(response, 200, { ok: false, error: message })
        }
      },
    })

    const disposeCvaePolicy = registerRouteSafely(ctx, host, 'cvae-policy', {
      kind: 'exact',
      path: CODEX_UI_API_ENDPOINTS.preferences + '/cvae/policy',
      handler: async (request, response) => {
        if (!authenticateBusinessRequest(ctx, request, response)) return

        const url = new URL(request.url ?? '/', 'http://localhost')
        const id = (url.searchParams.get('id') ?? '').trim()
        if (id === '') {
          sendJsonBody(response, 400, { ok: false, error: '缺少 id。' })
          return
        }

        try {
          const policy = await fetchPolicyDetail(id)
          sendJsonBody(response, 200, {
            ok: true,
            policy: {
              ...policy,
              /* 全文 HTML 净化后再给前端 —— 去掉 style/class/on* */
              xwnr: policy.xwnr === undefined ? '' : sanitizePolicyHtml(policy.xwnr),
            },
          })
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          ctx.logger.warn('cvae policy failed: %s', message)
          sendJsonBody(response, 200, { ok: false, error: message })
        }
      },
    })

    /*
     * 人培修订：上传方案 → 提取文字 + 自动匹配对照标准。
     *
     *   POST /preferences/talent-plan/upload
     *   body: { name, data: base64 }
     *   → { ok, text, length, truncated, candidates }
     *
     * ## 为什么上传和对照标准匹配一起做
     *
     * 老师传完文件第一件事就是「对照哪个标准」。自动匹配掉这一步，
     * 能省掉「先选标准再上传」的来回。匹配不准可以手动改。
     *
     * ## 匹配逻辑
     *
     * 从方案正文里抓「XX专业」（`guessMajorNames`），拿前 5 个候选
     * 依次去 cvae 搜标准，把**能搜到的**返回给前端。
     *
     * 搜标准要网络，所以要限流 —— 一次最多 5 次请求。
     */
    const disposeTalentPlanUpload = registerRouteSafely(ctx, host, 'talent-plan-upload', {
      kind: 'exact',
      path: CODEX_UI_API_ENDPOINTS.preferences + '/talent-plan/upload',
      handler: async (request, response) => {
        if (!authenticateBusinessRequest(ctx, request, response)) return
        if (request.method !== 'POST') {
          response.writeHead(405, { allow: 'POST' })
          response.end()
          return
        }

        let body: Record<string, unknown>
        try {
          /* 方案文件通常几百 KB ~ 几 MB，base64 后膨胀 33%，给 40 MB */
          body = JSON.parse(await readRequestBody(request, 40 * 1024 * 1024)) as Record<string, unknown>
        } catch {
          sendJsonBody(response, 400, { ok: false, error: '请求体过大或格式错误。' })
          return
        }

        const name = typeof body['name'] === 'string' ? body['name'].trim() : ''
        const data = typeof body['data'] === 'string' ? body['data'] : ''
        if (data === '') {
          sendJsonBody(response, 400, { ok: false, error: '缺少文件内容。' })
          return
        }

        let bytes: Uint8Array
        try {
          const buffer = Buffer.from(data, 'base64')
          if (buffer.length === 0) throw new Error('empty')
          bytes = new Uint8Array(buffer)
        } catch {
          sendJsonBody(response, 400, { ok: false, error: '文件内容不是合法的 base64。' })
          return
        }
        if (bytes.byteLength > 30 * 1024 * 1024) {
          sendJsonBody(response, 400, { ok: false, error: '单个文件不能超过 30 MB。' })
          return
        }

        /*
         * ⚠️ 整段包 try/catch。
         *
         * `extractFileText` **会抛错**（不支持的格式、docx 解析失败、
         * 加密文档…）。之前没兜底，异常冒出 handler 后响应不写完，
         * 前端收到空 body → `JSON.parse('')` → 「Unexpected end of JSON input」
         *（用户实测）。
         */
        try {
          /* 提取文字（docx / pdf / txt / md…） */
          const extracted = await extractFileText({ name, data: bytes })
          if (extracted.text.trim() === '') {
            /*
             * `ExtractResult` 没有 `error` 字段 —— 提取失败时它返回空文本。
             * 用 `looksScanned` 区分「扫描件」和「其它读不出来」，
             * 给用户的提示才有指向性。
             */
            sendJsonBody(response, 200, {
              ok: false,
              error: extracted.looksScanned === true
                ? '这是扫描版 PDF（没有文字层），读不出内容。请上传 Word 版方案。'
                : '读不出文字内容（文件可能是空的，或内容都是图片）。',
              looksScanned: extracted.looksScanned === true,
            })
            return
          }

          /*
           * 自动匹配对照标准。
         *
         * 候选专业名最多 5 个，逐个搜 —— 每个都是一次网络往返，
         * 所以并行发，谁先回谁先算，最后统一过滤。
         *
         * 搜不到（total=0）的直接丢掉，不留空候选。
         */
          const names = guessMajorNames(extracted.text)
          const candidates: { id: string, bzmc: string, zymc: string, bzlb: string }[] = []

          await Promise.all(names.map(async keyword => {
            try {
              const page = await fetchStandards(1, 3, { keyword })
              for (const item of page.list) {
                /*
                 * 只留真正匹配的。服务端是模糊匹配，
                 * 搜「大数据技术专业」可能带出「健康大数据…」，
                 * 那种当候选也没坏处 —— 老师能自己确认。
                 */
                if (candidates.some(existing => existing.id === item.id)) continue
                candidates.push({
                  id: item.id,
                  bzmc: item.bzmc,
                  zymc: item.zymc ?? '',
                  bzlb: item.bzlb,
                })
              }
            } catch {
              /* 单个候选搜失败不影响其它候选 */
            }
          }))

          /*
           * 「专业教学标准」（bzlb=4）排最前。
           *
           * 模糊搜索会连「实训教学条件建设标准」（bzlb=8）、
           * 「岗位实习标准」（bzlb=7）一起带出来。老师要对照的是
           * 教学标准，把它排第一就不用改下拉。
           */
          candidates.sort((a, b) => {
            const rank = (value: string): number => (value === '4' ? 0 : 1)
            return rank(a.bzlb) - rank(b.bzlb)
          })

          sendJsonBody(response, 200, {
            ok: true,
            text: extracted.text,
            length: extracted.text.length,
            truncated: extracted.text.length >= 30_000,
            candidates: candidates.slice(0, 8),
            guessed: names,
          })
        } catch (error) {
          /*
           * 提取失败统一转成 JSON。
           *
           * 最常见的两种：
           *   · 旧版 .doc（OLE 二进制，不是 zip）—— 读不了
           *   · 加密的 docx
           *
           * 提示里写清该怎么做，别只说「失败」。
           */
          const message = error instanceof Error ? error.message : String(error)
          ctx.logger?.warn?.('talent plan upload failed: %s', message)
          sendJsonBody(response, 200, {
            ok: false,
            error: message.includes('不支持的文件类型')
              ? `${message}\n如果是 WPS 格式（.wps），请另存为 .docx 再上传。`
              : message.includes('读取 DOCX 失败') || message.includes('读取 ZIP')
                ? `${message}\n文件可能损坏或被加密。请在 Word 里打开后「另存为 .docx」再试。`
                : message,
          })
        }
      },
    })

    /*
     * 人培修订：对照标准查缺（SSE）。
     *
     *   POST /preferences/talent-plan/review
     *   body: { planText, planFileName, standardId, model? }
     *
     *   event: meta   data: { standardTitle, standardLength }
     *   event: delta  data: { text }
     *   event: done   data: { result }        ← 解析好的 JSON
     *   event: error  data: { message }
     *
     * ## 为什么用 SSE
     *
     * 对照分析要 30~90 秒。普通 JSON 全程转圈，用户不知道在跑还是卡了。
     *
     * ## 标准正文从哪来
     *
     * `standardId` → `fetchStandardDetail` 拿附件 id → `fetchPdfText`
     * 提取全文。这条链路专业教学标准那边已经验证过（9 页 1.6 秒）。
     */
    const disposeTalentPlanReview = registerRouteSafely(ctx, host, 'talent-plan-review', {
      kind: 'exact',
      path: CODEX_UI_API_ENDPOINTS.preferences + '/talent-plan/review',
      handler: async (request, response) => {
        if (!authenticateBusinessRequest(ctx, request, response)) return
        if (request.method !== 'POST') {
          response.writeHead(405, { allow: 'POST' })
          response.end()
          return
        }

        let body: Record<string, unknown>
        try {
          body = JSON.parse(await readRequestBody(request, 64 * 1024 * 1024)) as Record<string, unknown>
        } catch {
          sendJsonBody(response, 400, { ok: false, error: '请求体过大或格式错误。' })
          return
        }

        const planText = typeof body['planText'] === 'string' ? body['planText'] : ''
        const planFileName = typeof body['planFileName'] === 'string' ? body['planFileName'] : ''
        const standardId = typeof body['standardId'] === 'string' ? body['standardId'].trim() : ''

        if (planText.trim() === '') {
          sendJsonBody(response, 400, { ok: false, error: '方案正文为空，请重新上传。' })
          return
        }
        if (standardId === '') {
          sendJsonBody(response, 400, { ok: false, error: '请先选择对照的教学标准。' })
          return
        }

        response.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-store',
          connection: 'keep-alive',
          'x-accel-buffering': 'no',
        })

        /*
         * `HostResponse` 的本地类型只声明了 `writeHead` / `end`，
         * 但运行时它就是 Node 的标准 `ServerResponse`（DSH 直接透传的）。
         * SSE 需要 `write()`，这里断言一下 —— 和科研绘图那边同一套写法。
         */
        const stream = response as unknown as {
          write: (chunk: string) => void
          writableEnded?: boolean
        }

        const sendEvent = (event: string, payload: unknown): void => {
          if (stream.writableEnded === true) return
          stream.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`)
        }

        /*
         * 心跳：20 秒没数据就发一个注释行。
         *
         * 反代（nginx）和浏览器对「长时间静默」的连接会主动断，
         * 而这条流程要先生成 30~90 秒。不发心跳就会被切断
         *（科研绘图那边踩过这个坑）。
         */
        const heartbeat = setInterval(() => {
          if (stream.writableEnded === true) return
          stream.write(': ping\n\n')
        }, 15_000)

        const controller = new AbortController()

        /*
         * 客户端断开就取消生成。
         *
         * ⚠️ **必须监听 `response`，不能监听 `request`**。
         *
         * Node 16+ 里 `req.on('close')` 在**请求体读完后立即触发** ——
         * 它表示「请求流结束」，不是「客户端断开」。之前监听 request，
         * 结果读完 body 就 abort() → LLM 流被取消 → 一个字都没输出
         *（用户看到「模型没有按结构化格式返回」但原始内容是空的）。
         *
         * `res.on('close')` 才是连接关闭（正常 end 后也会触发，
         * 那时 abort 已经无所谓了）。
         */
        ;(response as unknown as { on?: (event: string, fn: () => void) => void })
          .on?.('close', () => { controller.abort() })

        try {
          /* ① 拿标准正文 */
          sendEvent('meta', { phase: 'standard' })
          const detail = await fetchStandardDetail(standardId)
          if (detail.fj === undefined || detail.fj === '') {
            sendEvent('error', { message: '这条标准没有附件正文，换一条试试。' })
            return
          }
          const pdf = await fetchPdfText(detail.fj)
          const standardText = pdf.pages.map(item => item.text).join('\n\n')
          if (standardText.trim() === '') {
            sendEvent('error', { message: '标准正文提取为空（可能是扫描版）。' })
            return
          }

          sendEvent('meta', {
            phase: 'review',
            standardTitle: detail.bzmc,
            standardLength: standardText.length,
          })

          /* ② 流式分析 */
          const llm = ctx.get('llm') as LlmLike | undefined
          const defaultModel = ctx.get('agentDefaultModel') as DefaultModelLike | undefined

          const raw = await runPlanReview(
            { planText, planFileName, standardTitle: detail.bzmc, standardText },
            llm,
            defaultModel,
            text => { sendEvent('delta', { text }) },
            controller.signal,
          )

          /*
           * ③ 模型一个字都没输出 → 明确报错。
           *
           * 不检查的话前端会显示「模型没有按结构化格式返回」+ 空内容，
           * 看不出到底是模型没回、还是回了但格式不对。
           */
          if (raw.trim() === '') {
            sendEvent('error', {
              message: `模型没有返回任何内容。输入共约 ${planText.length + standardText.length} 字，`
                + '可能超出了模型上下文；换一个上下文更大的模型再试。',
            })
            return
          }

          /* ④ 解析成结构化结果 */
          const result = parseReviewResult(raw)
          sendEvent('done', {
            result: result ?? undefined,
            raw: result === undefined ? raw : undefined,
          })
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          ctx.logger?.warn?.('talent plan review failed: %s', message)
          try {
            sendEvent('error', { message })
          } catch {
            /* 连接已断，发不出去就算了 */
          }
        } finally {
          clearInterval(heartbeat)
          if (stream.writableEnded !== true) response.end()
        }
      },
    })

    /*
     * 附件下载（PDF / Word 等）。    /*
     * 附件下载（PDF / Word 等）。
     *
     *   GET /preferences/cvae/file?fj=<附件 id>
     *
     * ## 为什么 Host 转发而不是给前端直链
     *
     * 对方没开 CORS，前端 `<a href>` 打开新标签可以，但无法：
     *   · 显示下载进度
     *   · 拿到文件名（Content-Disposition 跨域读不到）
     *   · 在插件里预览
     *
     * 转发一遍代价不大（文件通常几百 KB 到几 MB）。
     */
    const disposeCvaeFile = registerRouteSafely(ctx, host, 'cvae-file', {
      kind: 'exact',
      path: CODEX_UI_API_ENDPOINTS.preferences + '/cvae/file',
      handler: async (request, response) => {
        if (!authenticateBusinessRequest(ctx, request, response)) return

        const url = new URL(request.url ?? '/', 'http://localhost')
        const attachment = (url.searchParams.get('fj') ?? '').trim()
        if (attachment === '') {
          response.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' })
          response.end('缺少附件 id')
          return
        }

        /*
         * 标准名称：前端传过来（`title` 参数），用来当下载文件名。
         *
         * 为什么不从附件 id 反查标准名：要再打一次 queryOne，
         * 而调用方本来就有这条记录 —— 让它带上更省事。
         */
        const title = (url.searchParams.get('title') ?? '').trim()


        try {
          const result = await fetchFile(attachment)

          /*
           * ⚠️ **不能信服务器给的 MIME 和文件名**。
           *
           * cvae 的文件接口一律返回：
           *   content-type: text/plain; charset=utf-8   ← 错的，实际是 PDF
           *   content-disposition: 附件 id（没有扩展名）
           *
           * 结果是浏览器把 PDF 当纯文本打开，或者下载下来叫
           * `519dafb4-b2df-11f0-b912-fa163efaefc0` 且打不开。
           *
           * 所以按**文件头（魔数）**自己判断格式，再用标准名当文件名。
           */
          const built = buildDownloadName(title, result.data, `附件-${attachment.slice(0, 8)}`)

          response.writeHead(200, {
            'content-type': built.contentType,
            'content-length': String(result.data.byteLength),
            /*
             * `inline` —— 让浏览器**显示**而不是下载。
             *
             * 这个接口现在只服务 iframe 预览。想看 PDF 的话
             * Chromium 的阅读器右上角自带下载按钮，不需要我们再做。
             *
             * `filename*`（RFC 5987）优先 —— 中文名必须走这个；
             * `filename` 给不认 `filename*` 的老浏览器兜底。
             */
            'content-disposition': `inline; `
              + `filename="${encodeURIComponent(built.fileName)}"; `
              + `filename*=UTF-8''${encodeURIComponent(built.fileName)}`,
            'cache-control': 'no-store',
          })
          /*
           * `HostResponse.end()` 的类型只声明了 string。
           * 运行时是标准 ServerResponse，能收 Buffer —— 断言一下。
           */
          ;(response as unknown as { end: (chunk: Buffer) => void })
            .end(Buffer.from(result.data))
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          ctx.logger.warn('cvae file failed: %s', message)
          response.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' })
          response.end(`附件下载失败：${message}`)
        }
      },
    })

    /*
     * 登录中心：读已保存的账号（给输入框预填）。
     *
     *   GET /preferences/login-hub/credentials
     *   → { ok, yiban: {...}, jw: {...}, xsg: {...} }
     *
     * 每一项形如 `{ username: '138xxx', hasPassword: true }`。
     *
     * ## ⚠️ 密码绝不返回给前端
     *
     * 只返回 `hasPassword`（有没有保存过）。前端拿它当占位符显示
     * 「••••••••」，用户点登录时密码框是空的 —— 由 Host 用本机
     * 保存的那一份。
     *
     * 为什么不把密码读出来填进输入框：
     *   · 密码进了浏览器内存，开发者工具、内存 dump、XSS 都能拿到
     *   · 网页面板本来就有「留空沿用已保存」的语义
     *   · 从用户视角看两者一样：密码框里有点点，点登录就进去了
     *
     * ## 读不到就当没有
     *
     * 凭据文件不存在、损坏、权限不对 —— 都返回 `hasPassword: false`，
     * 让用户正常输入，而不是报错挡住流程。
     */
    const disposeLoginHubCredentials = registerRouteSafely(ctx, host, 'login-hub-credentials', {
      kind: 'exact',
      path: CODEX_UI_API_ENDPOINTS.preferences + '/login-hub/credentials',
      handler: async (request, response) => {
        if (!authenticateBusinessRequest(ctx, request, response)) return

        const result: Record<string, unknown> = { ok: true }

        /* ---- 易班 ---- */
        try {
          /* `readYibanCredentials` 返回 `{ credentials, updatedAt }` 包装 */
          const saved = await readYibanCredentials()
          const credentials = saved?.credentials
          const username = typeof credentials?.username === 'string' ? credentials.username : ''
          const password = typeof credentials?.password === 'string' ? credentials.password : ''
          result['yiban'] = username === ''
            ? { hasPassword: false }
            : { username, hasPassword: password !== '' }
        } catch {
          result['yiban'] = { hasPassword: false }
        }

        /* ---- 教务 ---- */
        try {
          const saved = await readJwCredentials()
          /*
           * `readJwCredentials` 返回的是 `{ credentials }` 包装还是
           * 直接的对象，取决于实现 —— 两种都兼容一下。
           */
          const inner = (saved as { credentials?: { username?: string, password?: string } } | undefined)
          const credentials = inner?.credentials ?? (saved as { username?: string, password?: string } | undefined)
          const username = typeof credentials?.username === 'string' ? credentials.username : ''
          const password = typeof credentials?.password === 'string' ? credentials.password : ''
          result['jw'] = username === ''
            ? { hasPassword: false }
            : { username, hasPassword: password !== '' }
        } catch {
          result['jw'] = { hasPassword: false }
        }

        /* ---- 小石工 ---- */
        try {
          /*
           * 优先读凭据文件（登录时存的）—— 它才有密码。
           * 会话里只有 username，没有 password。
           */
          const saved = await readXsgCredentials()
          const credentials = saved?.credentials
          const username = typeof credentials?.username === 'string' ? credentials.username : ''
          const password = typeof credentials?.password === 'string' ? credentials.password : ''
          result['xsg'] = username === ''
            ? { hasPassword: false }
            : { username, hasPassword: password !== '' }
        } catch {
          result['xsg'] = { hasPassword: false }
        }

        sendJsonBody(response, 200, result)
      },
    })

    /*
     * 科研绘图：列出可用的模型（给 AI 弹窗的模型下拉用）。    /*
     * 科研绘图：列出可用的模型（给 AI 弹窗的模型下拉用）。
     *
     *   GET /preferences/drawings/models
     *   → { ok, providers: [{ id, name, models: [{ id, name, description? }] }],
     *       current: { provider, model } | null }
     *
     * ## 数据从哪来
     *
     *     ctx.get('llm').listProviders()          → [{ id, name }]
     *     ctx.get('llm').listModels(provider.id)  → [{ id, name, description? }]
     *
     * 这是从 DSH 自己的实现里挖出来的（它构建模型下拉就是这么做的）。
     *
     * ## 为什么不用 `agentDefaultModel`
     *
     * 那个服务只有 `currentSelection()` / `saveSelection()`，
     * 不提供「有哪些模型可选」的信息。
     */
    const disposeDrawingsModels = registerRouteSafely(ctx, host, 'drawings-models', {
      kind: 'exact',
      path: CODEX_UI_API_ENDPOINTS.preferences + '/drawings/models',
      handler: async (request, response) => {
        if (!authenticateBusinessRequest(ctx, request, response)) return

        /*
         * ⚠️ `listModels` 返回的是 **Promise**，必须 await。
         *
         * `listProviders()` 是同步的（能直接 `.map`），但 `listModels(id)`
         * 不是 —— 从 DSH 自己的实现里看得很清楚：
         *
         *     const entries = (await this.llm.listModels(provider.id)).map(...)
         *
         * 写成同步调用会拿到一个 Promise 然后 `.map`，直接报
         * 「xxx.map is not a function」。
         *
         * 两个都套一层 `await Promise.resolve(...)`：万一某个 DSH 版本
         * 的实现不一样（同步变异步或反之），这里都能吃下。
         */
        const llm = ctx.get('llm') as unknown as {
          listProviders?: () => { id: string, name: string }[] | Promise<{ id: string, name: string }[]>
          listModels?: (providerId: string) =>
            | { id: string, name: string, description?: string }[]
            | Promise<{ id: string, name: string, description?: string }[]>
        } | undefined

        if (llm === undefined || typeof llm.listProviders !== 'function') {
          sendJsonBody(response, 200, { ok: false, error: '当前 DSH 版本不支持列出模型。' })
          return
        }

        try {
          const rawProviders = await Promise.resolve(llm.listProviders())

          const providers = await Promise.all(rawProviders.map(async provider => {
            let models: { id: string, name: string, description?: string }[] = []
            if (typeof llm.listModels === 'function') {
              try {
                /* ← 这里必须 await */
                models = await Promise.resolve(llm.listModels(provider.id))
              } catch (error) {
                /* 某个 provider 的模型列表拿不到，不影响别的 */
                ctx.logger.warn(
                  'list models for %s failed: %s',
                  provider.id,
                  error instanceof Error ? error.message : String(error),
                )
                models = []
              }
            }
            return {
              id: provider.id,
              name: provider.name,
              models: models.map(model => ({
                id: model.id,
                name: model.name,
                ...(model.description === undefined ? {} : { description: model.description }),
              })),
            }
          }))

          /* 当前 DSH 选中的模型，前端默认选中它 */
          const defaultModel = ctx.get('agentDefaultModel') as unknown as {
            currentSelection?: () => { provider?: string, model?: string } | undefined
          } | undefined
          const selection = defaultModel?.currentSelection?.()

          sendJsonBody(response, 200, {
            ok: true,
            providers,
            current: (
              typeof selection?.provider === 'string'
              && typeof selection?.model === 'string'
            )
              ? { provider: selection.provider, model: selection.model }
              : null,
          })
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          ctx.logger.warn('list models failed: %s', message)
          sendJsonBody(response, 200, { ok: false, error: message })
        }
      },
    })

    /*
     * 科研绘图：上传附件（给 AI 改图用）。    /*
     * 科研绘图：上传附件（给 AI 改图用）。
     *
     *   POST /preferences/drawings/ai-upload
     *   body: { kind: 'image'|'file', mediaType?, name?, data: base64 }
     *   → { ok, attachmentId, kind, name, bytes }
     *
     * ## 为什么先上传再发消息（照 DSH 的做法）
     *
     * 文件先进附件库拿到 id，发消息时只带 id：
     *
     *   · 一次上传可以多次使用
     *   · 消息体小（不带几 MB 的 base64）
     *   · 附件按内容哈希存储，同一个文件传两次只存一份
     *
     * ## 为什么图片和文件分开处理
     *
     * DSH 的附件库对两者要求不同：
     *
     *   图片 → `saveImage({ data, mediaType, name })`，会验证格式和尺寸
     *   文件 → `saveFile({ data, name })`，原样字节存储
     *
     * 图片的 `mediaType` 必须是 png/jpeg/webp/gif 之一。
     */
    const disposeDrawingsUpload = registerRouteSafely(ctx, host, 'drawings-ai-upload', {
      kind: 'exact',
      path: CODEX_UI_API_ENDPOINTS.preferences + '/drawings/ai-upload',
      handler: async (request, response) => {
        if (!authenticateBusinessRequest(ctx, request, response)) return
        if (request.method !== 'POST') {
          response.writeHead(405, { allow: 'POST' })
          response.end()
          return
        }

        let body: Record<string, unknown>
        try {
          /* 单文件上限 50 MB，base64 后约 67 MB，给到 80 MB */
          body = JSON.parse(await readRequestBody(request, 80 * 1024 * 1024)) as Record<string, unknown>
        } catch {
          sendJsonBody(response, 400, { ok: false, error: '请求体过大或格式错误。' })
          return
        }

        const kind = body['kind'] === 'image' ? 'image' : 'file'
        const data = typeof body['data'] === 'string' ? body['data'] : ''
        const name = typeof body['name'] === 'string' ? body['name'] : ''
        const mediaType = typeof body['mediaType'] === 'string' ? body['mediaType'] : ''

        if (data === '') {
          sendJsonBody(response, 400, { ok: false, error: '缺少文件内容。' })
          return
        }

        /* base64 → 字节 */
        let bytes: Uint8Array
        try {
          const buffer = Buffer.from(data, 'base64')
          if (buffer.length === 0) throw new Error('empty')
          bytes = new Uint8Array(buffer)
        } catch {
          sendJsonBody(response, 400, { ok: false, error: '文件内容不是合法的 base64。' })
          return
        }
        if (bytes.byteLength > 50 * 1024 * 1024) {
          sendJsonBody(response, 400, { ok: false, error: '单个文件不能超过 50 MB。' })
          return
        }

        /*
         * 附件库从 `ctx.get('attachments')` 拿。拿不到就说明当前 DSH
         * 版本没挂这个服务 —— 明确告诉用户，别静默失败。
         */
        const attachments = ctx.get('attachments') as unknown as {
          saveImage?: (input: { data: Uint8Array, mediaType: string, name?: string }) => Promise<{ attachmentId: string, bytes: number }>
          saveFile?: (input: { data: Uint8Array, name?: string }) => Promise<{ attachmentId: string, bytes: number }>
        } | undefined

        if (attachments === undefined) {
          sendJsonBody(response, 503, { ok: false, error: '当前 DSH 版本不支持附件，无法上传文件。' })
          return
        }

        try {
          if (kind === 'image') {
            if (typeof attachments.saveImage !== 'function') {
              sendJsonBody(response, 503, { ok: false, error: '附件服务不支持图片。' })
              return
            }
            /*
             * 图片格式必须是 png/jpeg/webp/gif 之一 —— 附件库会验证
             * 声明的 mediaType 和实际字节是否一致。
             */
            const allowed = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']
            const type = allowed.includes(mediaType) ? mediaType : 'image/png'
            const ref = await attachments.saveImage({ data: bytes, mediaType: type, name })
            sendJsonBody(response, 200, {
              ok: true,
              kind: 'image',
              attachmentId: ref.attachmentId,
              name,
              bytes: ref.bytes,
            })
            return
          }

          if (typeof attachments.saveFile !== 'function') {
            sendJsonBody(response, 503, { ok: false, error: '附件服务不支持文件。' })
            return
          }
          const ref = await attachments.saveFile({ data: bytes, name })

          /*
           * ## 顺便把文字提出来
           *
           * `type: 'file'` 的内容块**模型不会去读** —— 从 DSH 的
           * `toChatMessages` 实现看，只处理 `text` 和 `image`。
           * 所以之前上传 docx 后 AI 生成半天没反应，模型压根没看到内容。
           *
           * 提取失败（格式不支持、PDF 是扫描件）不算上传失败 ——
           * 文件本身存进去了，只是没文字可用。把原因带回给前端。
           */
          let text = ''
          let looksScanned = false
          let extractError = ''
          try {
            const extracted = await extractFileText({ name, data: bytes })
            text = extracted.text
            looksScanned = extracted.looksScanned === true
          } catch (error) {
            extractError = error instanceof Error ? error.message : String(error)
            ctx.logger.warn('extract text from %s failed: %s', name, extractError)
          }

          sendJsonBody(response, 200, {
            ok: true,
            kind: 'file',
            attachmentId: ref.attachmentId,
            name,
            bytes: ref.bytes,
            text,
            ...(text === '' && extractError !== '' ? { textError: extractError } : {}),
            ...(looksScanned ? { looksScanned: true } : {}),
          })
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          ctx.logger.warn('drawings ai upload failed: %s', message)
          sendJsonBody(response, 200, { ok: false, error: `附件保存失败：${message}` })
        }
      },
    })

    /*
     * 科研绘图：AI 改图（SSE 流式）。    /*
     * 科研绘图：AI 改图（SSE 流式）。
     *
     *   POST /preferences/drawings/ai-edit
     *   body: { svg, instruction, selected? }
     *   → text/event-stream：
     *        event: delta  data: {"text":"<svg …"}
     *        event: done   data: {"svg":"<svg>…</svg>"}
     *        event: error  data: {"message":"…"}
     *
     * ## 为什么用 SSE
     *
     * 生成一张 SVG 要几十秒。普通 JSON 要等全部生成完，界面上一直是
     * 转圈，用户不知道是在跑还是卡了。SSE 能边生成边推进度，还能取消
     * （前端 abort() → Host 的 signal 触发 → 停止生成）。
     */
    const disposeDrawingsAi = registerRouteSafely(ctx, host, 'drawings-ai-edit', {
      kind: 'exact',
      path: CODEX_UI_API_ENDPOINTS.preferences + '/drawings/ai-edit',
      handler: async (request, response) => {
        if (!authenticateBusinessRequest(ctx, request, response)) return
        if (request.method !== 'POST') {
          response.writeHead(405, { allow: 'POST' })
          response.end()
          return
        }

        let body: Record<string, unknown>
        try {
          /* 一张 SVG 十几万字符，给到 4 MB */
          body = JSON.parse(await readRequestBody(request, 4 * 1024 * 1024)) as Record<string, unknown>
        } catch {
          sendJsonBody(response, 400, { ok: false, error: '请求体格式错误。' })
          return
        }

        const svg = typeof body['svg'] === 'string' ? body['svg'] : ''
        const instruction = typeof body['instruction'] === 'string' ? body['instruction'] : ''
        if (svg.trim() === '') {
          sendJsonBody(response, 400, { ok: false, error: '缺少 SVG 内容。' })
          return
        }
        if (instruction.trim() === '') {
          sendJsonBody(response, 400, { ok: false, error: '请填写修改要求。' })
          return
        }

        const rawSelected = body['selected']
        const selected = (
          rawSelected !== null
          && typeof rawSelected === 'object'
          && !Array.isArray(rawSelected)
        )
          ? (rawSelected as { tag: string, attrs: Record<string, string>, text?: string })
          : undefined

        /*
         * 附件（已上传的）。
         *
         * 文件类附件带 `text` —— 那个才是给模型看的内容，
         * `attachmentId` 只是用来在界面上显示文件名/图标。
         * 图片附件没有 `text`，走附件引用让模型直接看图。
         */
        const rawAttachments = body['attachments']
        const attachments = Array.isArray(rawAttachments)
          ? rawAttachments
            .filter((item): item is {
              attachmentId: string
              kind: string
              name?: string
              text?: string
            } => item !== null
              && typeof item === 'object'
              && typeof (item as { attachmentId?: unknown }).attachmentId === 'string')
            .map(item => ({
              attachmentId: item.attachmentId,
              kind: item.kind === 'image' ? 'image' as const : 'file' as const,
              ...(typeof item.name === 'string' ? { name: item.name } : {}),
              ...(typeof item.text === 'string' && item.text !== '' ? { text: item.text } : {}),
            }))
          : []

        /* 模型：前端选了就用它，没选就走 DSH 默认 */
        const rawModel = body['model']
        const modelChoice = (
          rawModel !== null
          && typeof rawModel === 'object'
          && typeof (rawModel as { provider?: unknown }).provider === 'string'
          && typeof (rawModel as { model?: unknown }).model === 'string'
        )
          ? (rawModel as { provider: string, model: string })
          : undefined

        /* ---- 开 SSE ---- */
        response.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-store',
          connection: 'keep-alive',
          /* 关掉代理缓冲，否则流式变成一次性 */
          'x-accel-buffering': 'no',
        })

        /*
         * `HostResponse` 的本地类型只声明了 `writeHead` / `end`，
         * 但运行时它就是 Node 的标准 `ServerResponse`（DSH 直接透传的）。
         * SSE 需要 `write()`，这里断言一下。
         */
        const stream = response as unknown as {
          write: (chunk: string) => void
          writableEnded?: boolean
        }

        const send = (event: string, data: unknown): void => {
          if (stream.writableEnded === true) return
          stream.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
        }

        /*
         * 心跳：每 15 秒发一个注释行（SSE 规范里以 `:` 开头的就是注释，
         * 客户端会忽略内容，但连接不会因空闲被中间层断掉）。
         *
         * 生成大文档时要一两分钟才出第一个字符，没有心跳的话
         * 某些代理/浏览器会把空闲连接掐掉 —— 表现就是「生成好久
         * 然后窗口自己关了」。
         */
        const heartbeat = setInterval(() => {
          if (stream.writableEnded === true) return
          stream.write(': ping\n\n')
        }, 15_000)

        const abort = new AbortController()

        try {
          /*
           * 前端选了模型就临时套一层 `defaultModel` —— `runAiEdit` 里
           * 统一走 `currentSelection()`，不用为「手动选」和「默认」写两套。
           */
          const defaultModel = modelChoice === undefined
            ? (ctx.get('agentDefaultModel') as never)
            : ({ currentSelection: () => ({ provider: modelChoice.provider, model: modelChoice.model }) })

          const result = await runAiEdit(
            { svg, instruction, selected, attachments },
            ctx.get('llm') as never,
            defaultModel as never,
            (text: string) => { send('delta', { text }) },
            abort.signal,
          )
          send('done', { svg: result })
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          ctx.logger.warn('drawings ai edit failed: %s', message)
          send('error', { message })
        } finally {
          clearInterval(heartbeat)
          response.end()
        }
      },
    })

    /*
     * 科研绘图：读单张 SVG。    /*
     * 科研绘图：读单张 SVG。
     *
     *   GET /preferences/drawings/item?id=142
     *   → { ok, id, svg }
     */
    const disposeDrawingsItem = registerRouteSafely(ctx, host, 'drawings-item', {
      kind: 'exact',
      path: CODEX_UI_API_ENDPOINTS.preferences + '/drawings/item',
      handler: async (request, response) => {
        if (!authenticateBusinessRequest(ctx, request, response)) return

        const url = new URL(request.url ?? '/', 'http://localhost')
        const id = (url.searchParams.get('id') ?? '').trim()

        if (id === '') {
          sendJsonBody(response, 400, { ok: false, error: '缺少 id。' })
          return
        }
        /* id 直接拼文件名，挡一下路径穿越 */
        if (id.includes('..') || id.includes('/') || id.includes('\\')) {
          sendJsonBody(response, 400, { ok: false, error: 'id 不合法。' })
          return
        }

        try {
          const svg = await readDrawing(pluginRoot(), id)
          if (svg === undefined) {
            sendJsonBody(response, 404, { ok: false, error: '没有这张图。' })
            return
          }
          /*
           * 去掉末尾「给 AI 的提示词」段落。
           *
           * 这些 txt 的布局是 `<svg>...</svg>` 后面跟一段
           * 「请根据我给你的文字内容…」—— 那段是用户写给 AI 的，
           * 不是图形的一部分。编辑器直接把 svg 塞进 DOM，
           * 不去掉的话会显示在图片下面。
           */
          /*
           * `svg` 去掉末尾「给 AI 的提示词」段落（那是模板的使用说明，
           * 不是图形的一部分，塞进 DOM 会显示在图片下面）。
           *
           * `prompt` 把那段单独取出来返回 —— AI 弹窗要拿它**预填**
           * 输入框，让用户看到完整的提示词（所见即所发）。
           */
          sendJsonBody(response, 200, {
            ok: true,
            id,
            svg: stripPromptTail(svg),
            prompt: extractPrompt(svg),
          })
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          ctx.logger.warn('read drawing failed: %s', message)
          sendJsonBody(response, 200, { ok: false, error: message })
        }
      },
    })

    /*
     * 电信通讯：保存 .vcf 通讯录文件。    /*
     * 电信通讯：保存 .vcf 通讯录文件。    /*
     * 电信通讯：保存 .vcf 通讯录文件。
     *
     *   POST /preferences/save-vcf
     *   body: { filename, content }
     *   → { ok, path }
     *
     * 存到系统「下载」文件夹（和证书、发票一致）。
     *
     * ## 为什么内容由前端生成
     *
     * vCard 的格式细节（折行、转义、BOM）都是纯字符串处理，
     * 放在前端 `telecom-vcf.ts` 里能直接单测，也省一次往返。
     * Host 只负责「把这段文本写成文件」。
     *
     * ## 文件名要挡一下
     *
     * 前端传的 filename 会被路径拼接，必须校验不能带 `..` 和路径分隔符 ——
     * 否则构造一个 `../../xx` 就能写到任意位置。
     */
    const disposeSaveVcf = registerRouteSafely(ctx, host, 'save-vcf', {
      kind: 'exact',
      path: CODEX_UI_API_ENDPOINTS.preferences + '/save-vcf',
      handler: async (request, response) => {
        if (!authenticateBusinessRequest(ctx, request, response)) return
        if (request.method !== 'POST') {
          response.writeHead(405, { allow: 'POST' })
          response.end()
          return
        }

        let body: Record<string, unknown>
        try {
          body = JSON.parse(await readRequestBody(request, 8 * 1024 * 1024)) as Record<string, unknown>
        } catch {
          sendJsonBody(response, 400, { ok: false, error: '请求体格式错误。' })
          return
        }

        const rawName = typeof body['filename'] === 'string' ? body['filename'].trim() : ''
        const content = typeof body['content'] === 'string' ? body['content'] : ''

        if (content === '') {
          sendJsonBody(response, 400, { ok: false, error: '通讯录内容为空。' })
          return
        }

        /* 只允许 .vcf，且文件名里不能有路径分隔符 */
        const filename = rawName === '' ? '学生通讯录.vcf' : rawName
        if (!filename.toLowerCase().endsWith('.vcf')) {
          sendJsonBody(response, 400, { ok: false, error: '文件名必须以 .vcf 结尾。' })
          return
        }
        if (filename.includes('..') || filename.includes('/') || filename.includes('\\')) {
          sendJsonBody(response, 400, { ok: false, error: '文件名不合法。' })
          return
        }

        try {
          const directory = defaultOutputDir()
          const file = await writeGeneratedFile(
            directory,
            filename,
            Buffer.from(content, 'utf8'),
          )
          sendJsonBody(response, 200, { ok: true, path: file, directory })
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          ctx.logger.warn('save vcf failed: %s', message)
          sendJsonBody(response, 200, { ok: false, error: message })
        }
      },
    })

    /*
     * 继续教育：下载证书。    /*
     * 继续教育：下载证书。
     *
     * ## 服务端接口
     *
     *     GET /common/printPDFForXJBT.gson
     *         ?extraStr=<Base64({"y":<年份>,"s":"<staffId>"})>
     *
     * 响应 **直接就是 PDF 字节**（Content-Type 标的是 text/html，
     * 但内容以 `%PDF-1.4` 开头 —— 别被 header 骗了）。
     * 所以必须用 arrayBuffer() 读，用 text() 会把二进制搞坏。
     *
     * ## staffId 从哪来
     *
     * 年度完成情况页面的 HTML 里有个 `staffId=<uuid>` 的链接参数。
     * 每次下载现抓（不缓存 —— 换账号就变了）。
     */
    /*
     * 继续教育：发票列表。
     *
     *   GET /preferences/xjbt/invoices
     *   → { ok, invoices: [{ id, year, price, head, status, item, invoiceNo, downloadUrl }] }
     *
     * 需要先 OAuth 拿到 gxk 站点的会话 —— 所以这里把
     * 「jxjy 登录 → 抓身份证 → OAuth 进 gxk」串起来做一次。
     */
    /*
     * 继续教育：考试情况（待参加 / 已通过）。
     *
     *   GET /preferences/jxbt/exams
     *   → {
     *       ok: true,
     *       gxk: { joined, passed, examUrl },   // 公需课
     *       zyk: { joined, passed, examUrl },   // 专业课
     *     }
     *
     * ## 为什么两个站点分开处理
     *
     * 公需课和专业课是**两套会话**（OAuth 的 projectId 不同：
     * 005 和 002），一个站点的 cookie 在另一个站点不认。
     *
     * 所以每个站点都要独立走一遍：拿会话 → 请求 → 失败就重授权。
     * 用 `Promise.allSettled` 并发跑，任何一个挂了不影响另一个。
     */
    /*
     * 继续教育：打开学习页（带辅助脚本）。
     *
     *   POST /preferences/xjbt/open-learn
     *   body: { site: 'gxk' | 'zyk' }
     *
     * ## 为什么不能用系统默认浏览器
     *
     * 注入脚本必须走 CDP（Chrome DevTools Protocol），
     * 而 CDP 只有 Chromium 系（Edge / Chrome）支持，且启动时
     * 必须带 `--remote-debugging-port`。系统默认浏览器可能不是
     * Chromium，也不一定让我们加参数。
     *
     * 所以这里起一个**插件自己的 Edge 窗口**：
     *   · 独立用户数据目录 → 记住登录态，下次不用重登
     *   · 带调试端口 → 能注入
     *   · 连接常驻 → 浏览器里怎么跳转，脚本都在
     *
     * ## 和「考试入口」的区别
     *
     * 考试只是「免登录打开」，用系统浏览器就够；
     * 学习页要「一直有辅助脚本」，所以走这条。
     */
    const disposeJxbtOpenLearn = registerRouteSafely(ctx, host, 'jxbt-open-learn', {
      kind: 'exact',
      path: CODEX_UI_API_ENDPOINTS.preferences + '/xjbt/open-learn',
      handler: async (request, response) => {
        if (!authenticateBusinessRequest(ctx, request, response)) return
        if (request.method !== 'POST') {
          response.writeHead(405, { allow: 'POST' })
          response.end()
          return
        }

        let body: Record<string, unknown>
        try {
          body = JSON.parse(await readRequestBody(request, 8 * 1024)) as Record<string, unknown>
        } catch {
          sendJsonBody(response, 400, { ok: false, error: '请求体格式错误。' })
          return
        }

        const site = body['site'] === 'zyk' ? 'zyk' : 'gxk'

        try {
          /*
           * 先确保 jxjy 会话可用（没有就用本机凭据自动登）。
           *
           * 这一步是「打开就能用」的前提：拿不到 jxjy 会话就生成不了
           * OAuth 入口，浏览器打开学习页会落到登录页 —— 那正是用户
           * 抱怨的问题。所以宁可这里失败并报错，也不打开一个要登录的窗口。
           */
          const session = await withJxjySession(ctx, async current => current)

          /*
           * 生成这个站点的 OAuth 入口。
           *
           * 浏览器打开它会自己走一遍授权（authorize → callback → 首页），
           * cookie 由浏览器自己收下。落地后我们再导航到学习页。
           */
          const idCard = await fetchIdCard(session)
          const host = site === 'zyk' ? ZYK_HOST : GXK_HOST
          const authEntry = buildAuthorizeUrl(host, idCard)

          const result = await openLearnSite(site, pluginRoot(), authEntry)
          sendJsonBody(response, 200, { ok: true, ...result })
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          ctx.logger.warn('open learn site failed: %s', message)
          sendJsonBody(response, 200, { ok: false, error: message })
        }
      },
    })

    const disposeJxbtExams = registerRouteSafely(ctx, host, 'jxbt-exams', {
      kind: 'exact',
      path: CODEX_UI_API_ENDPOINTS.preferences + '/xjbt/exams',
      handler: async (request, response) => {
        if (!authenticateBusinessRequest(ctx, request, response)) return

        try {
          await withJxjySession(ctx, async () => undefined)
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          sendJsonBody(response, 200, { ok: false, code: 'need-login', error: message })
          return
        }

        const [gxkResult, zykResult] = await Promise.allSettled([
          fetchExamForHost(ctx, GXK_HOST),
          fetchExamForHost(ctx, ZYK_HOST),
        ])

        const pack = (result: PromiseSettledResult<ExamStats>): unknown =>
          result.status === 'fulfilled'
            ? result.value
            : { error: result.reason instanceof Error ? result.reason.message : String(result.reason) }

        /*
         * 给前端**免登录链接**，而不是裸的 /my/exam。
         *
         * 裸链接在浏览器里没有 cookie，会被踢到登录页 ——
         * 老师就得重新输账号密码。OAuth 授权链接会自己走一遍
         * 签发 code → 换 cookie 的流程，落地即是登录态。
         *
         * 生成失败（比如拿不到身份证号）就退回裸链接，
         * 至少还能点进去手动登录。
         */
        let entryUrls: { gxk: string; zyk: string } | undefined
        try {
          const session = jxjySession
          if (session !== null) {
            entryUrls = await buildExamEntryUrls(session)
          }
        } catch (error) {
          ctx.logger.warn(
            'build exam entry urls failed: %s',
            error instanceof Error ? error.message : String(error),
          )
        }

        sendJsonBody(response, 200, {
          ok: true,
          gxk: { ...(pack(gxkResult) as object), examUrl: entryUrls?.gxk ?? GXK_EXAM_URL },
          zyk: { ...(pack(zykResult) as object), examUrl: entryUrls?.zyk ?? ZYK_EXAM_URL },
        })
      },
    })

    const disposeJxbtInvoices = registerRouteSafely(ctx, host, 'jxbt-invoices', {
      kind: 'exact',
      path: CODEX_UI_API_ENDPOINTS.preferences + '/xjbt/invoices',
      handler: async (request, response) => {
        if (!authenticateBusinessRequest(ctx, request, response)) return

        try {
          /* 先确保 jxjy 会话可用（没有就自动用本机凭据登） */
          await withJxjySession(ctx, async () => undefined)

          const listUrl = 'http://' + GXK_HOST + '/train/cms/invoice/query-my-invoice.gson'
            + '?pageNo=1&pageSize=9999&random=' + String(Math.random())

          const body = await withGxkSession(ctx, async (cookie) => {
            const listResponse = await fetch(listUrl, {
              headers: {
                'user-agent': JXJY_USER_AGENT,
                cookie,
                referer: 'http://' + GXK_HOST + '/my/invoice',
                'x-requested-with': 'XMLHttpRequest',
                accept: 'application/json, text/javascript, */*; q=0.01',
              },
            })
            return {
              status: listResponse.status,
              read: async () => await listResponse.json(),
            }
          })

          const invoices = parseInvoiceList(body)
          sendJsonBody(response, 200, { ok: true, invoices })
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          ctx.logger.warn('jxbt invoices failed: %s', message)
          sendJsonBody(response, 200, { ok: false, error: message })
        }
      },
    })

    /*
     * 继续教育：下载发票。
     *
     *   POST /preferences/xjbt/invoice-download
     *   body: { downloadUrl, format: 'pdf' | 'png' }
     *   → { ok, directory, files: [{ path, bytes }] }
     */
    const disposeJxbtInvoiceDownload = registerRouteSafely(ctx, host, 'jxbt-invoice-download', {
      kind: 'exact',
      path: CODEX_UI_API_ENDPOINTS.preferences + '/xjbt/invoice-download',
      handler: async (request, response) => {
        if (!authenticateBusinessRequest(ctx, request, response)) return
        if (request.method !== 'POST') {
          response.writeHead(405, { allow: 'POST' })
          response.end()
          return
        }

        let body: Record<string, unknown>
        try {
          body = JSON.parse(await readRequestBody(request, 64 * 1024)) as Record<string, unknown>
        } catch {
          sendJsonBody(response, 400, { ok: false, error: '请求体格式错误。' })
          return
        }

        /*
         * 支持两种 body：
         *
         *   ① { items: [{ downloadUrl, year }] }   一次下多张（前端用这个）
         *   ② { downloadUrl, format }              单张（保留，方便手工调试）
         */
        const rawItems = Array.isArray(body['items']) ? body['items'] : []
        const items: { downloadUrl: string; year: string }[] = []

        for (const entry of rawItems) {
          if (typeof entry !== 'object' || entry === null) continue
          const record = entry as Record<string, unknown>
          const url = typeof record['downloadUrl'] === 'string' ? record['downloadUrl'] : ''
          if (url === '') continue
          items.push({
            downloadUrl: url,
            year: typeof record['year'] === 'string' ? record['year'] : '',
          })
        }

        /* 单张的旧格式 */
        if (items.length === 0 && typeof body['downloadUrl'] === 'string' && body['downloadUrl'] !== '') {
          items.push({ downloadUrl: body['downloadUrl'], year: '' })
        }

        if (items.length === 0) {
          sendJsonBody(response, 400, { ok: false, error: '请至少选择一张发票。' })
          return
        }
        if (items.length > 20) {
          sendJsonBody(response, 400, { ok: false, error: '一次最多下载 20 张发票。' })
          return
        }

        const directory = defaultOutputDir()
        const files: { path: string; bytes: number }[] = []
        const failures: string[] = []

        for (const item of items) {
          try {
            const bill = await fetchBillInfo(item.downloadUrl)

            /* 文件名优先用前端给的年份，其次开票日期 */
            const year = item.year !== ''
              ? item.year
              : (bill.issueDate.length >= 4 ? bill.issueDate.slice(0, 4) : '发票')

            const pdf = await downloadInvoicePdf(item.downloadUrl, bill)
            const file = await writeGeneratedFile(
              directory, '继续教育发票-' + year + '.pdf', pdf,
            )
            files.push({ path: file, bytes: pdf.length })
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error)
            ctx.logger.warn('jxbt invoice download failed: %s', message)
            failures.push((item.year === '' ? '发票' : item.year + ' 年') + '：' + message)
          }
        }

        if (files.length === 0) {
          sendJsonBody(response, 200, {
            ok: false,
            error: failures.length > 0 ? failures.join('；') : '下载失败。',
          })
          return
        }

        sendJsonBody(response, 200, {
          ok: true,
          directory,
          files,
          ...(failures.length > 0 ? { warnings: failures } : {}),
        })
      },
    })

    const disposeJxjyCertificate = registerRouteSafely(ctx, host, 'jxjy-certificate', {
      kind: 'exact',
      path: CODEX_UI_API_ENDPOINTS.preferences + '/xjbt/certificate',
      handler: async (request, response) => {
        if (!authenticateBusinessRequest(ctx, request, response)) return
        if (request.method !== 'POST') {
          response.writeHead(405, { allow: 'POST' })
          response.end()
          return
        }

        let body: Record<string, unknown>
        try {
          body = JSON.parse(await readRequestBody(request, 64 * 1024)) as Record<string, unknown>
        } catch {
          sendJsonBody(response, 400, { ok: false, error: '请求体格式错误。' })
          return
        }

        /* 解析年份 */
        const rawYears = Array.isArray(body['years']) ? body['years'] : []
        const years: number[] = []
        for (const item of rawYears) {
          const year = typeof item === 'number' ? item : Number(item)
          if (Number.isInteger(year) && year >= 2000 && year <= 2100) years.push(year)
        }
        if (years.length === 0) {
          sendJsonBody(response, 400, { ok: false, error: '请至少选择一个年度。' })
          return
        }
        if (years.length > 20) {
          sendJsonBody(response, 400, { ok: false, error: '一次最多下载 20 个年度。' })
          return
        }

        /*
         * 输出目录：**固定**用系统的「下载」文件夹，不接受前端指定。
         *
         * 用户要求「不可改」—— 老师下载的东西都在那儿，
         * 固定住反而更好找。所以这里**忽略** body 里的 directory，
         * 前端也不再提供选择入口。
         */
        const directory = defaultOutputDir()

        try {
          const files = await withJxjySession(ctx, async session => {
            const staffId = await fetchStaffId(session)
            const out: { year: number; path: string; bytes: number }[] = []

            for (const year of years) {
              const pdf = await downloadCertificate(session, staffId, year)
              const file = await writeGeneratedFile(
                directory,
                '继续教育证书-' + String(year) + '.pdf',
                pdf,
              )
              out.push({ year, path: file, bytes: pdf.length })
            }
            return out
          })

          sendJsonBody(response, 200, { ok: true, directory, files })
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          if (message.includes('过期') || message.includes('失效')) {
            jxjySession = null
            sendJsonBody(response, 200, { ok: false, code: 'need-login', error: message })
            return
          }
          ctx.logger.warn('jxjy certificate failed: %s', message)
          sendJsonBody(response, 200, { ok: false, error: message })
        }
      },
    })

    const disposeJxjyLogout = registerRouteSafely(ctx, host, 'jxjy-logout', {
      kind: 'exact',
      path: `${CODEX_UI_API_ENDPOINTS.preferences}/xjbt/jxjy-logout`,
      handler: async (request, response) => {
        if (!authenticateBusinessRequest(ctx, request, response)) return
        jxjySession = null
        sendJsonBody(response, 200, { ok: true })
      },
    })

    /*
     * 学生成绩导出：Host 生成 xlsx 并写盘。
     *
     * ## 为什么不在前端生成
     *
     * `exceljs` 是 Node 包，而 client bundle 只能 require 那 4 个允许的
     * 模块（react / react-dom / jsx-runtime / ui-primitives）。
     * 之前在前端 import 了它，DSH 直接起不来：
     *
     *     client-modules: require("exceljs") missed the module table
     *
     * ## 入参
     *
     *     { rows: [...], directory: 'D:\...', fileName: 'xxx.xlsx' }
     *
     * `rows` 是**当前筛选条件下的全部成绩**（前端已经拉好了）。
     */
    const disposeGradesExport = registerRouteSafely(ctx, host, 'grades-export', {
      kind: 'exact',
      path: `${CODEX_UI_API_ENDPOINTS.grades}/export`,
      handler: async (request, response) => {
        if (!authenticateBusinessRequest(ctx, request, response)) return
        if (request.method !== 'POST') {
          response.writeHead(405, { allow: 'POST' })
          response.end()
          return
        }

        let body: Record<string, unknown>
        try {
          body = JSON.parse(await readRequestBody(request, 128 * 1024 * 1024)) as Record<string, unknown>
        } catch {
          sendJsonBody(response, 400, { ok: false, error: '请求体格式错误。' })
          return
        }

        const rows = Array.isArray(body['rows']) ? body['rows'] : []
        const directory = typeof body['directory'] === 'string' ? body['directory'] : ''
        const fileName = typeof body['fileName'] === 'string' && body['fileName'] !== ''
          ? body['fileName']
          : `学生成绩-${new Date().toISOString().slice(0, 10)}.xlsx`

        if (rows.length === 0) {
          sendJsonBody(response, 400, { ok: false, error: '没有可导出的成绩记录。' })
          return
        }
        if (directory === '') {
          sendJsonBody(response, 400, { ok: false, error: '没有指定保存目录。' })
          return
        }

        try {
          const data = await buildGradesWorkbook(rows as Record<string, string>[])
          const full = await writeGeneratedFile(directory, fileName, data)
          sendJsonBody(response, 200, { ok: true, path: full, rows: rows.length })
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          ctx.logger.warn('grades export failed: %s', message)
          sendJsonBody(response, 500, { ok: false, error: `导出失败：${message}` })
        }
      },
    })

    /*
     * 通用「保存文件」：前端生成好字节，Host 只负责写盘。
     *
     * ## 什么时候用

     *    · 成绩导出（xlsx 用 exceljs 在浏览器里生成）
     *    · 以后任何「前端算完、只差落盘」的场景
     *
     * ## 和 export-local 的分工

     *    export-local：给**数据**，Host 生成并写盘（学生数据导出）
     *    save-file   ：给**字节**，Host 只写盘（成绩导出）
     *
     * ## 安全

     *    · 只接受 `directory` + `fileName`，写盘时 `path.basename` 防穿越
     *    · 大小上限 64 MB（成绩几万条也就几 MB）
     */
    const disposeSaveFile = registerRouteSafely(ctx, host, 'save-file', {
      kind: 'exact',
      path: `${CODEX_UI_API_ENDPOINTS.preferences}/save-file`,
      handler: async (request, response) => {
        if (!authenticateBusinessRequest(ctx, request, response)) return
        if (request.method !== 'POST') {
          response.writeHead(405, { allow: 'POST' })
          response.end()
          return
        }

        let body: Record<string, unknown>
        try {
          body = JSON.parse(await readRequestBody(request, 64 * 1024 * 1024)) as Record<string, unknown>
        } catch {
          sendJsonBody(response, 400, { ok: false, error: '请求体格式错误。' })
          return
        }

        const directory = typeof body['directory'] === 'string' ? body['directory'] : ''
        const fileName = typeof body['fileName'] === 'string' ? body['fileName'] : ''
        const base64 = typeof body['data'] === 'string' ? body['data'] : ''

        if (directory === '' || fileName === '' || base64 === '') {
          sendJsonBody(response, 400, {
            ok: false,
            error: '缺少 directory / fileName / data。',
          })
          return
        }

        try {
          const data = new Uint8Array(Buffer.from(base64, 'base64'))
          const full = await writeGeneratedFile(directory, fileName, data)
          sendJsonBody(response, 200, { ok: true, path: full })
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          ctx.logger.warn('save-file failed: %s', message)
          sendJsonBody(response, 500, { ok: false, error: `保存失败：${message}` })
        }
      },
    })

    /*
     * 教师账号导入：**本地解析**。
     *
     * 原来走后端 `account_admin.py` 的 `/template` 和 `/import`
     * （读 Excel 用 openpyxl）。现在解析搬到这里 ——
     * 老师选好文件当场就能看到哪一行有问题。
     *
     * **写库仍在后端**：账号创建、密码设置、班级授权都要服务端做。
     */
    const disposeTeacherImportPreview = registerRouteSafely(
      ctx, host, 'teacher-import-preview', {
        kind: 'exact',
        path: `${CODEX_UI_API_ENDPOINTS.preferences}/teacher-import-preview`,
        handler: async (request, response) => {
          if (!authenticateBusinessRequest(ctx, request, response)) return
          if (request.method !== 'POST') {
            response.writeHead(405, { allow: 'POST' })
            response.end()
            return
          }

          let body: Record<string, unknown>
          try {
            body = JSON.parse(await readRequestBody(request, 16 * 1024 * 1024)) as Record<string, unknown>
          } catch {
            sendJsonBody(response, 400, { ok: false, error: '请求体格式错误。' })
            return
          }

          const base64 = typeof body.data === 'string' ? body.data : ''
          if (base64 === '') {
            sendJsonBody(response, 400, { ok: false, error: '没有收到文件内容。' })
            return
          }
          const classNames = Array.isArray(body.classNames)
            ? body.classNames.filter((item): item is string => typeof item === 'string')
            : []
          const allowed = Array.isArray(body.allowedClasses)
            ? new Set(body.allowedClasses.filter((item): item is string => typeof item === 'string'))
            : undefined

          try {
            const data = new Uint8Array(Buffer.from(base64, 'base64'))
            const result = await parseTeacherRows(data, classNames, allowed)

            /*
             * Map 转成数组给前端 —— 对象字面量会丢顺序，
             * 数组能保证按工号出现顺序展示。
             */
            const teachers = [...result.teachers.entries()].map(([studentNo, entry]) => ({
              studentNo,
              name: entry.name,
              row: entry.row,
              classes: entry.classes,
            }))

            sendJsonBody(response, 200, {
              ok: true,
              total: teachers.length,
              teachers,
              errors: result.errors,
            })
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error)
            ctx.logger.warn('teacher import preview failed: %s', message)
            sendJsonBody(response, 500, { ok: false, error: `读取失败：${message}` })
          }
        },
      })

    /*
     * 弹出系统「选择文件夹」对话框。
     *
     * 导出前先让老师选存到哪儿 —— 默认「下载」目录不一定是老师想要的。
     * 对话框由 Host 侧用 PowerShell 调 `FolderBrowserDialog` 弹出，
     * 老师看到的是熟悉的 Windows 窗口。
     *
     * 取消返回 `{ ok: true, path: '' }` —— 不是错误，前端据此静默处理。
     */
    const disposePickDirectory = registerRouteSafely(ctx, host, 'pick-directory', {
      kind: 'exact',
      path: `${CODEX_UI_API_ENDPOINTS.preferences}/pick-directory`,
      handler: async (request, response) => {
        if (!authenticateBusinessRequest(ctx, request, response)) return
        if (request.method !== 'POST') {
          response.writeHead(405, { allow: 'POST' })
          response.end()
          return
        }

        let title = '选择导出位置'
        try {
          const raw = await readRequestBody(request, 4 * 1024)
          if (raw !== '') {
            const body = JSON.parse(raw) as { title?: unknown }
            if (typeof body.title === 'string' && body.title !== '') title = body.title
          }
        } catch {
          // 请求体不重要，用默认标题
        }

        const picked = await pickDirectory(title)
        sendJsonBody(response, 200, { ok: true, path: picked })
      },
    })

    /*
     * 学生导出：**本地生成 xlsx**，存到老师电脑。
     *
     * 原来走后端（xlsx + 照片打包成 zip 再下载）。现在本地生成，
     * 照片也直接读本机的 —— 不用先传上去再下载回来。
     */
    const disposeStudentExportLocal = registerRouteSafely(
      ctx, host, 'student-export-local', {
        kind: 'exact',
        path: `${CODEX_UI_API_ENDPOINTS.studentCloud}/export-local`,
        handler: async (request, response) => {
          if (!authenticateBusinessRequest(ctx, request, response)) return
          if (request.method !== 'POST') {
            response.writeHead(405, { allow: 'POST' })
            response.end()
            return
          }

          let body: Record<string, unknown>
          try {
            body = JSON.parse(await readRequestBody(request, 64 * 1024 * 1024)) as Record<string, unknown>
          } catch {
            sendJsonBody(response, 400, { ok: false, error: '请求体格式错误。' })
            return
          }

          const students = Array.isArray(body.students) ? body.students : []
          if (students.length === 0) {
            sendJsonBody(response, 400, { ok: false, error: '没有要导出的学生。' })
            return
          }

          const fields = Array.isArray(body.fields)
            ? body.fields.filter((item): item is string => typeof item === 'string')
            : undefined
          const outputDir = typeof body.outputDir === 'string' && body.outputDir !== ''
            ? body.outputDir
            : defaultOutputDir()
          const fileName = typeof body.fileName === 'string' && body.fileName !== ''
            ? body.fileName
            : '学生数据.xlsx'

          try {
            const records = students as Record<string, unknown>[]
            const withPhotos = body.includePhotos === true
            ctx.logger.info(
              'student export: %d records, includePhotos=%s',
              records.length, String(withPhotos),
            )

            /*
             * ## 照片怎么来
             *
             * 照片在**云端服务器磁盘**上，插件本机没有。要走后端拉。
             *
             * 先一次性把需要的照片都拉下来（批量接口，不是一张一张请求），
             * 再喂给 `exportStudents` 打包。
             */
            const fetchPhotos: PhotoFetcher | undefined = withPhotos
              ? async (ids) => {
                const config = readCloudConfig()
                const authToken = await resolveHostAuthToken(config)
                const headers: Record<string, string> = { 'content-type': 'application/json' }
                if (authToken !== '') headers.authorization = `Bearer ${authToken}`

                const upstream = await fetch(`${config.baseUrl}/api/students/photos-batch`, {
                  method: 'POST',
                  headers,
                  body: JSON.stringify({ ids }),
                  // 500 张 × 200 KB 的 base64，给足时间
                  signal: AbortSignal.timeout(180_000),
                })
                if (!upstream.ok) {
                  throw new Error(`取照片失败（HTTP ${upstream.status}）`)
                }
                const data = await upstream.json() as {
                  photos?: Record<string, { key: string; data: string }>
                }
                const out = new Map<string, { name: string; data: Uint8Array }>()
                for (const [id, item] of Object.entries(data.photos ?? {})) {
                  const binary = Buffer.from(item.data, 'base64')
                  out.set(id, { name: item.key, data: new Uint8Array(binary) })
                }
                return out
              }
              : undefined

            const baseName = fileName.replace(/\.(xlsx|zip)$/i, '')
            const result = await exportStudents(records, {
              fields,
              outputDir,
              fileName: baseName,
              includePhotos: withPhotos,
              fetchPhotos,
            })

            sendJsonBody(response, 200, {
              ok: true,
              directory: outputDir,
              path: result.path,
              photos: result.photos,
              missing: result.missing,
            })
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error)
            ctx.logger.warn('student export local failed: %s', message)
            sendJsonBody(response, 500, { ok: false, error: `导出失败：${message}` })
          }
        },
      })

    /* ---- 下面这个 `}` 是原 try/catch 之后的收尾，不要重复 ---- */

    /*
     * 本校账号密码管理（设置页用）。
     * GET 只回账号与是否已配置，**不回传密码**；
     * PUT 保存并立即验证能否登录；DELETE 清除。
     */
    const disposeJwCredentials = host.webServer.register({
      kind: 'exact',
      path: jwCredentialsEndpoint,
      handler: async (request, response) => {
        if (!authenticateBusinessRequest(ctx, request, response)) return
        const send = (status: number, body: unknown): void => {
          response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          response.end(JSON.stringify(body))
        }
        try {
          if (request.method === 'GET' || request.method === 'HEAD') {
            const stored = await readJwCredentials()
            // 只回账号与是否已配置，**永不回传密码**。
            send(200, {
              ok: true,
              configured: stored !== undefined,
              username: stored?.username ?? '',
              updatedAt: stored?.updatedAt ?? '',
            })
            return
          }
          if (request.method === 'PUT' || request.method === 'POST') {
            /*
             * `{ action: 'logout' }`：只清会话，**保留已存凭据**。
             *
             * 统一登录弹窗里的「退出」用它。不能用 DELETE —— 那是「删掉账号密码」，
             * 会让用户下次连静默重登都没有，和「退出登录」完全不是一回事。
             * 退出后下次进入教务功能，Host 仍会用存下来的凭据自动登录回来；
             * 真要换账号，走设置页的「清除」。
             */
            const raw = JSON.parse(await readRequestBody(request)) as unknown
            const record = raw !== null && typeof raw === 'object' ? raw as Record<string, unknown> : {}
            if (record.action === 'logout') {
              jwSession.reset()
              const stored = await readJwCredentials()
              send(200, { ok: true, configured: stored !== undefined, username: stored?.username ?? '' })
              return
            }
            /*
             * 密码留空 → 用本机保存的那份。
             *
             * 界面上的密码框显示掩码（••••••••），实际传过来的
             * `password` 是空串 —— 和易班、小石工的做法一致：
             * 密码不回前端，由 Host 取本机那份。
             *
             * 之前没有这一步 —— `parseJwCredentials` 直接拒绝空密码，
             * 用户看到「账号或密码格式无效」（明明密码框里有 •••）。
             */
            const body = raw !== null && typeof raw === 'object' ? raw as Record<string, unknown> : {}
            if (typeof body['password'] !== 'string' || body['password'] === '') {
              const saved = await readJwCredentials()
              /*
               * 用 console.error 而不是 ctx.logger.info ——
               * 后者在正式构建里可能被日志级别过滤掉（实测 DSH 的
               * 日志文件还停在 10 月，看不到新输出）。
               * console.error 输出到 stdout，一定能看到。
               */
              console.error('[jw-login] 密码为空，尝试回落：', saved === undefined
                ? '没有保存的凭据'
                : `读到 username=${saved.username} passwordLen=${saved.password?.length ?? 0}`)
              if (saved !== undefined) {
                body['password'] = saved.password
                /* 账号也空的话一起补上（用户可能刚打开就点登录） */
                if (typeof body['username'] !== 'string' || body['username'].trim() === '') {
                  body['username'] = saved.username
                }
              }
            } else {
              console.error('[jw-login] 收到密码，长度=', String(body['password']).length)
            }

            const credentials = parseJwCredentials(body)
            if (credentials === undefined) {
              /*
               * 带上诊断信息 —— 用户用 F12 看 Network 就能知道
               * 到底是哪个字段不合格，不用去翻日志。
               */
              const diag = {
                username: String(body['username'] ?? ''),
                passwordLength: String(body['password'] ?? '').length,
              }
              console.error('[jw-login] 校验失败', diag)
              send(400, {
                ok: false,
                error: '账号或密码格式无效。',
                detail: diag,
              })
              return
            }
            // 先验证能登录再落盘，避免存进一个错密码后处处报错。
            const result = await jwSession.loginWith(credentials)
            if (!result.loggedIn) {
              send(401, { ok: false, error: result.error === '' ? '账号或密码不正确。' : result.error })
              return
            }
            await writeJwCredentials(credentials)
            jwSession.reset()
            const stored = await readJwCredentials()
            send(200, { ok: true, configured: true, username: credentials.username, updatedAt: stored?.updatedAt ?? '' })
            return
          }
          if (request.method === 'DELETE') {
            await clearJwCredentials()
            jwSession.reset()
            send(200, { ok: true, configured: false, username: '' })
            return
          }
          response.writeHead(405, { allow: 'GET, HEAD, PUT, POST, DELETE' })
          response.end()
        } catch (error) {
          const message = error instanceof Error ? error.message : '账号管理暂不可用。'
          ctx.logger.warn('jw-credentials endpoint failed: %s', message)
          send(error instanceof SyntaxError ? 400 : 503, { ok: false, error: message })
        }
      },
    })
    /*
     * 班级课表（N214505）。
     * 不带 bhId → 班级列表 + 筛选选项；带 bhId → 该班课表。
     */
    const disposeClassTimetable = host.webServer.register({
      kind: 'exact',
      path: classTimetableEndpoint,
      handler: async (request, response) => {
        if (!authenticateBusinessRequest(ctx, request, response)) return
        if (request.method !== 'GET' && request.method !== 'HEAD') {
          response.writeHead(405, { allow: 'GET, HEAD' })
          response.end()
          return
        }
        const url = new URL(request.url ?? '/', 'http://localhost')
        const pick = (key: string): string | undefined => {
          const value = url.searchParams.get(key)
          return value === null || value === '' ? undefined : value
        }
        await respondWithCachedTimetable(
          ctx, request, response, 'class', url,
          () => jwSession.classTimetable(undefined, {
            xnm: pick('xnm'),
            xqm: pick('xqm'),
            grades: pick('grades'),
            colleges: pick('colleges'),
            majors: pick('majors'),
            campuses: pick('campuses'),
            bhId: pick('bhId'),
          }),
          '班级课表',
        )
      },    })
    /*
     * 级联选项：校区 → 学院 → 专业 → 年级。
     * 改学院或专业时前端重新调这里，选项由服务端按上级过滤得出。
     */
    const disposeClassCascade = host.webServer.register({
      kind: 'exact',
      path: classCascadeEndpoint,
      handler: async (request, response) => {
        if (!authenticateBusinessRequest(ctx, request, response)) return
        if (request.method !== 'GET' && request.method !== 'HEAD') {
          response.writeHead(405, { allow: 'GET, HEAD' })
          response.end()
          return
        }
        const url = new URL(request.url ?? '/', 'http://localhost')
        const pick = (key: string): string | undefined => {
          const value = url.searchParams.get(key)
          return value === null || value === '' ? undefined : value
        }
        try {
          const payload = await jwSession.classCascade(undefined, {
            colleges: pick('colleges'),
            majors: pick('majors'),
          })
          response.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          response.end(request.method === 'HEAD' ? undefined : JSON.stringify({ ok: true, ...payload }))
        } catch (error) {
          const missing = error instanceof JwCredentialsMissingError
          const message = error instanceof Error ? error.message : '级联选项暂不可用。'
          if (!missing) ctx.logger.warn('class cascade endpoint failed: %s', message)
          response.writeHead(missing ? 428 : 503, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          response.end(JSON.stringify({ ok: false, needsCredentials: missing, error: message }))
        }
      },
    })
    /*
     * 场地课表（N214515）。
     * 不带 cdId → 场地列表 + 筛选选项；带 cdId → 该场地课表。
     */
    const disposeRoomTimetable = host.webServer.register({
      kind: 'exact',
      path: roomTimetableEndpoint,
      handler: async (request, response) => {
        if (!authenticateBusinessRequest(ctx, request, response)) return
        if (request.method !== 'GET' && request.method !== 'HEAD') {
          response.writeHead(405, { allow: 'GET, HEAD' })
          response.end()
          return
        }
        const url = new URL(request.url ?? '/', 'http://localhost')
        const pick = (key: string): string | undefined => {
          const value = url.searchParams.get(key)
          return value === null || value === '' ? undefined : value
        }
        await respondWithCachedTimetable(
          ctx, request, response, 'room', url,
          () => jwSession.roomTimetable(undefined, {
            xnm: pick('xnm'),
            xqm: pick('xqm'),
            campuses: pick('campuses'),
            buildings: pick('buildings'),
            zcd: pick('zcd'),
            cdId: pick('cdId'),
          }),
          '场地课表',
        )
      },
    })
    /**
     * 教师课表（kbdy/N214510）。
     *
     * 不带 jgh → 教师名册 + 筛选选项 + 本人；带 jgh → 该老师课表。
     * 默认（两者都不带）前端会选中本人。
     */
    const disposeTeacherTimetable = host.webServer.register({
      kind: 'exact',
      path: teacherTimetableEndpoint,
      handler: async (request, response) => {
        if (!authenticateBusinessRequest(ctx, request, response)) return
        if (request.method !== 'GET' && request.method !== 'HEAD') {
          response.writeHead(405, { allow: 'GET, HEAD' })
          response.end()
          return
        }
        const url = new URL(request.url ?? '/', 'http://localhost')
        const pick = (key: string): string | undefined => {
          const value = url.searchParams.get(key)
          return value === null || value === '' ? undefined : value
        }
        await respondWithCachedTimetable(
          ctx, request, response, 'teacher', url,
          () => jwSession.teacherTimetable(undefined, {
            xnm: pick('xnm'),
            xqm: pick('xqm'),
            jgh: pick('jgh'),
          }),
          '教师课表',
        )
      },
    })
    /**
     * 教学设计会话登记：POST { sessionId }。
     *
     * 客户端把十五项提示词写进新会话后会调用它，Host 记下这个会话由「教学设计」
     * 发起，工具守卫随后只对这类会话强制走内置教案技能。
     * 只登记 id，不读会话内容，也不改变会话本身。
     */
    const disposeLessonDesignSession = host.webServer.register({
      kind: 'exact',
      path: lessonDesignSessionEndpoint,
      handler: async (request, response) => {
        if (!authenticateBusinessRequest(ctx, request, response)) return
        if (request.method !== 'POST') {
          response.writeHead(405, { allow: 'POST' })
          response.end()
          return
        }
        try {
          const body = JSON.parse(await readRequestBody(request)) as unknown
          const record = body !== null && typeof body === 'object' ? body as Record<string, unknown> : undefined
          const sessionId = typeof record?.sessionId === 'string' ? record.sessionId.trim() : ''
          if (sessionId === '') {
            response.writeHead(400, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
            response.end(JSON.stringify({ ok: false, error: '会话标识无效。' }))
            return
          }
          markLessonDesignSession(sessionId)
          response.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          response.end(JSON.stringify({ ok: true }))
        } catch (error) {
          if (error instanceof RequestBodyTooLargeError) {
            response.writeHead(413, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
            response.end(JSON.stringify({ ok: false, error: '请求体过大。' }))
            return
          }
          if (error instanceof SyntaxError) {
            response.writeHead(400, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
            response.end(JSON.stringify({ ok: false, error: '请求格式无效。' }))
            return
          }
          ctx.logger.warn('lesson design session endpoint failed: %s', error)
          response.writeHead(503, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          response.end(JSON.stringify({ ok: false, error: '教学设计会话登记暂不可用。' }))
        }
      },
    })
    /*
     * 课表导出 PDF。
     *
     * 客户端把「打印用 HTML」和用户选定的目录发过来，Host 调本机
     * Chrome/Edge 无头模式渲染成 PDF 落盘。之所以放在 Host 而不是
     * 浏览器端：浏览器下载无法弹出「另存为」并指定目录，也无法保证
     * 打印样式与配色。
     *
     * 安全边界：
     *   - 目录必须是绝对路径且已存在（normalizeTargetDirectory 校验）
     *   - 只写 .pdf，文件名由 Host 清洗，不接受客户端给完整路径
     *   - 单次请求体上限沿用 readRequestBody 的既有上限
     */
    const disposeTimetablePdf = host.webServer.register({
      kind: 'exact',
      path: timetablePdfEndpoint,
      handler: async (request, response) => {
        if (!authenticateBusinessRequest(ctx, request, response)) return
        if (request.method !== 'POST') {
          response.writeHead(405, { allow: 'POST' })
          response.end()
          return
        }
        const sendJson = (status: number, body: unknown): void => {
          response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          response.end(JSON.stringify(body))
        }
        try {
          const raw = JSON.parse(await readRequestBody(request, maxTimetablePdfBodyBytes)) as unknown
          const record = raw !== null && typeof raw === 'object' ? raw as Record<string, unknown> : {}
          const directory = normalizeTargetDirectory(record.directory)
          const jobsRaw = Array.isArray(record.jobs) ? record.jobs : []
          const jobs: PdfJob[] = []
          for (const item of jobsRaw) {
            if (item === null || typeof item !== 'object') continue
            const entry = item as Record<string, unknown>
            const name = typeof entry.name === 'string' ? entry.name : ''
            const html = typeof entry.html === 'string' ? entry.html : ''
            if (html === '') continue
            jobs.push({ name, html })
          }
          if (jobs.length === 0) {
            sendJson(400, { ok: false, error: '没有要导出的课表。' })
            return
          }
          const result = await exportTimetablePdfs(jobs, directory)
          sendJson(200, { ok: true, files: result.files, failures: result.failures })
        } catch (error) {
          if (error instanceof RequestBodyTooLargeError) {
            sendJson(413, { ok: false, error: '课表内容过大，请减少一次导出的数量。' })
            return
          }
          if (error instanceof SyntaxError) {
            sendJson(400, { ok: false, error: '请求格式无效。' })
            return
          }
          if (error instanceof PdfBrowserMissingError) {
            // 单独给一个码，界面据此提示「改用浏览器打印」
            sendJson(200, { ok: false, code: 'browser-missing', error: error.message })
            return
          }
          ctx.logger.warn('timetable pdf endpoint failed: %s', error)
          sendJson(503, { ok: false, error: error instanceof Error ? error.message : '导出 PDF 失败。' })
        }
      },
    })

    /*
     * 小石工账号登录。
     *
     * ## 职责
     *
     * 前端只和这里打交道；**token 由 Host 持有**，不回到浏览器：
     *
     *   POST /login  → 转发云端拿 token → 存进 Profile 文件 → 只回"登着谁"
     *   GET  /status → 读本地会话 → 带回账号和被授权的班级
     *   POST /logout → 删本地会话
     *
     * 之后所有云端请求（学生数据、导入导出等）由 `cloud-api.ts` 的
     * `resolveAuthToken()` 自动带上 `Authorization: Bearer`。
     *
     * ## 为什么前端不存 token
     *
     * 和教务/易班凭据同一个理由：浏览器里同源脚本可读 localStorage，
     * 而 Host 是独立的 Node 进程。凭据类东西一律留在 Host。
     *
     * ## 为什么拆成三条精确路由
     *
     * 宿主的 `webServer.register` 只支持 `kind: 'exact'`，没有前缀匹配。
     * 所以 `/login`、`/status`、`/logout` 各注册一条。
     */
    const registerXsgRoute = (
      label: string,
      suffix: string,
      handler: (request: Parameters<Parameters<ReturnType<typeof hostServices>['webServer']['register']>[0]['handler']>[0], response: Parameters<Parameters<ReturnType<typeof hostServices>['webServer']['register']>[0]['handler']>[1]) => Promise<void>,
    ): (() => void) => registerRouteSafely(ctx, host, label, {
      kind: 'exact',
      path: `${xsgAuthEndpoint}${suffix}`,
      handler,
    })

    /** 三条路由共用的响应工具。 */
    const xsgSend = (response: Parameters<Parameters<ReturnType<typeof hostServices>['webServer']['register']>[0]['handler']>[1], status: number, body: unknown): void => {
      response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      response.end(JSON.stringify(body))
    }

    const disposeXsgStatus = registerXsgRoute('xiaoshigong-auth-status', '/status', async (request, response) => {
      if (!authenticateBusinessRequest(ctx, request, response)) return
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        response.writeHead(405, { allow: 'GET, HEAD' })
        response.end()
        return
      }
      try {
        const session = await readXsgSession()
        if (session === undefined) {
          xsgSend(response, 200, { ok: true, loggedIn: false, username: '', displayName: '', role: '', classes: [] })
          return
        }
        /*
         * **优先问云端要最新状态**，而不是只从本地会话文件拼。
         *
         * 为什么：会话文件存的是**登录那一刻**的快照。
         * 老师改完密码后 `must_change_password` 变成 false，文件里还是旧值；
         * 只看文件的话前端会一直以为"还没改密码"，永远停在改密表单上。
         *
         * 本地会话文件只负责一件事：**存 token**。状态以云端为准。
         */
        const config = readCloudConfig()
        try {
          const upstream = await fetch(`${config.baseUrl}/api/xiaoshigong-auth/status`, {
            headers: { authorization: `Bearer ${session.token}` },
            signal: AbortSignal.timeout(8_000),
          })
          if (upstream.ok) {
            const live = await upstream.json() as Record<string, unknown>
            xsgSend(response, 200, {
              ok: true,
              loggedIn: true,
              username: typeof live.username === 'string' ? live.username : session.username,
              displayName: typeof live.displayName === 'string' ? live.displayName : session.displayName,
              role: typeof live.role === 'string' ? live.role : session.role,
              // 班级也以云端为准：管理员可能在别处刚给这个老师加了班
              classes: Array.isArray(live.classes) ? live.classes.map(String) : session.classes,
              mustChangePassword: live.mustChangePassword === true,
            })
            return
          }
          if (upstream.status === 401) {
            /*
             * token 失效或账号被停用：清掉本地会话，让前端回到"未登录"。
             * 保留会话只会让前端反复拿到 401 却以为还登着。
             */
            await clearXsgSession()
            xsgSend(response, 200, {
              ok: true, loggedIn: false, username: '', displayName: '', role: '', classes: [],
            })
            return
          }
          /* 其它错误（5xx）：云端暂时不可用，退回本地快照，别把用户踢下线 */
          ctx.logger.warn('xiaoshigong status upstream %d, falling back to local session', upstream.status)
        } catch (error) {
          ctx.logger.warn('xiaoshigong status upstream failed: %s',
            error instanceof Error ? error.message : error)
        }

        // ---- 兜底：云端没答上来，用本地快照（至少能显示"登着谁"）----
        xsgSend(response, 200, {
          ok: true,
          loggedIn: true,
          username: session.username,
          displayName: session.displayName,
          role: session.role,
          classes: session.classes,
          mustChangePassword: session.mustChangePassword === true,
        })
      } catch (error) {
        ctx.logger.warn('xiaoshigong status failed: %s', error instanceof Error ? error.message : error)
        xsgSend(response, 503, { ok: false, error: '账号服务暂不可用。' })
      }
    })

    const disposeXsgLogin = registerXsgRoute('xiaoshigong-auth-login', '/login', async (request, response) => {
      if (!authenticateBusinessRequest(ctx, request, response)) return
      if (request.method !== 'POST') {
        response.writeHead(405, { allow: 'POST' })
        response.end()
        return
      }
      try {
        const raw = await readRequestBody(request, maxPreferencesBodyBytes)
        const parsed = JSON.parse(raw) as unknown
        const record = parsed !== null && typeof parsed === 'object' ? parsed as Record<string, unknown> : {}
        let username = typeof record.username === 'string' ? record.username.trim() : ''
        let password = typeof record.password === 'string' ? record.password : ''

        /*
         * 密码留空 → 用本机保存的那份。
         *
         * 界面上的密码框显示掩码（••••••••），实际 `password` 是空的 ——
         * 和易班/教务的做法一致：密码不回到前端，由 Host 取本机那份。
         *
         * 只有「账号也是空的」才认定为真的没填 —— 这时从凭据文件里
         * 把账号也取出来（用户可能是刚打开页面就点登录）。
         */
        if (password === '') {
          try {
            const saved = await readXsgCredentials()
            if (saved !== undefined) {
              password = saved.credentials.password
              if (username === '') username = saved.credentials.username
            }
          } catch {
            /* 读不到就走下面的「请填写」分支 */
          }
        }

        if (username === '' || password === '') {
          xsgSend(response, 400, { ok: false, error: '请填写账号和密码。' })
          return
        }

        const config = readCloudConfig()
        const upstream = await fetch(`${config.baseUrl}/api/xiaoshigong-auth/login`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({ username, password }),
          signal: AbortSignal.timeout(30_000),
        })
        const text = await upstream.text()
        let payload: Record<string, unknown> = {}
        try {
          payload = JSON.parse(text) as Record<string, unknown>
        } catch {
          xsgSend(response, 502, { ok: false, error: `云端返回的不是 JSON：${text.slice(0, 120)}` })
          return
        }
        if (!upstream.ok || typeof payload.token !== 'string') {
          /*
           * 云端对「账号或密码不正确」回 401 + detail，「已停用」回 403 + detail。
           * 原样转给界面，只带 detail，不带其它字段。
           */
          const detail = typeof payload.detail === 'string' && payload.detail !== ''
            ? payload.detail
            : upstream.status === 401 ? '账号或密码不正确' : `登录失败（HTTP ${upstream.status}）`
          xsgSend(
            response,
            upstream.status === 401 || upstream.status === 403 ? upstream.status : 502,
            { ok: false, error: detail },
          )
          return
        }

        const session = {
          token: payload.token,
          username: typeof payload.username === 'string' ? payload.username : username,
          displayName: typeof payload.displayName === 'string' ? payload.displayName : '',
          role: typeof payload.role === 'string' ? payload.role : 'teacher',
          classes: Array.isArray(payload.classes) ? payload.classes.map(String) : [],
          // 存下来只做离线兜底；在线时以云端为准（见 status 路由）
          mustChangePassword: payload.mustChangePassword === true,
          loggedInAt: new Date().toISOString(),
        }
        await writeXsgSession(session)
        /*
         * **换人登录 → 清字典缓存**。
         *
         * 字典是按人裁剪过的：管理员的树里有全校班，老师的树里只有自己管的。
         * 不清的话，管理员登过之后老师再登，班级下拉还是全校的
         * （用户实测：「登录普通老师账号，依旧能显示筛选所有班级」）。
         */
        clearDictCache()

        /*
         * 顺手把账号密码存下来（**和会话分开存**）。
         *
         * 之前只存会话 —— 退出时 `clearXsgSession()` 把整个文件删掉，
         * 账号密码一起没了，下次得重新输。用户要求「像易班那样预填」。
         *
         * 存不下来不算登录失败（磁盘满、权限问题都可能），只打日志。
         */
        try {
          await writeXsgCredentials({ username, password })
        } catch (error) {
          ctx.logger.warn(
            'save xiaoshigong credentials failed: %s',
            error instanceof Error ? error.message : String(error),
          )
        }

        // **响应里不带 token** —— 它已经留在 Host 了
        xsgSend(response, 200, {
          ok: true,
          username: session.username,
          displayName: session.displayName,
          role: session.role,
          classes: session.classes,
        })
      } catch (error) {
        const message = error instanceof Error ? error.message : '登录失败。'
        ctx.logger.warn('xiaoshigong login failed: %s', message)
        xsgSend(response, 503, { ok: false, error: message })
      }
    })

    const disposeXsgLogout = registerXsgRoute('xiaoshigong-auth-logout', '/logout', async (request, response) => {
      if (!authenticateBusinessRequest(ctx, request, response)) return
      if (request.method !== 'POST') {
        response.writeHead(405, { allow: 'POST' })
        response.end()
        return
      }
      await clearXsgSession()
      // 退出也要清字典缓存 —— 下一个人登录不该看到上一个人的班级
      clearDictCache()
      xsgSend(response, 200, { ok: true })
    })

    /*
     * 账号管理（管理员）：模板下载 + 账号列表。
     *
     * 导入走 multipart，由 `forwardMultipart('account-import')` 那条路转发。
     * 这两个是 GET，走 JSON 转发即可。
     */
    const registerAccountAdminGet = (
      label: string,
      path: string,
    ): (() => void) => registerRouteSafely(ctx, host, label, {
      kind: 'exact',
      path,
      handler: async (request, response) => {
        if (!authenticateBusinessRequest(ctx, request, response)) return
        if (request.method !== 'GET' && request.method !== 'HEAD') {
          response.writeHead(405, { allow: 'GET, HEAD' })
          response.end()
          return
        }
        const config = readCloudConfig()
        const authToken = await resolveHostAuthToken(config)
        try {
          const upstream = await fetch(`${config.baseUrl}/api${path.slice('/api/dsh-codex-ui'.length)}`, {
            headers: authToken === '' ? {} : { authorization: `Bearer ${authToken}` },
            signal: AbortSignal.timeout(30_000),
          })
          const buffer = Buffer.from(await upstream.arrayBuffer())
          const outHeaders: Record<string, string> = {
            'content-type': upstream.headers.get('content-type') ?? 'application/json; charset=utf-8',
            'content-length': String(buffer.byteLength),
            'cache-control': 'no-store',
          }
          const disposition = upstream.headers.get('content-disposition')
          if (disposition !== null) outHeaders['content-disposition'] = disposition
          ;(response as unknown as { writeHead(s: number, h: Record<string, string>): void })
            .writeHead(upstream.status, outHeaders)
          ;(response as unknown as { end(chunk: Buffer): void }).end(buffer)
        } catch (error) {
          ctx.logger.warn(`${label} failed: %s`, error instanceof Error ? error.message : error)
          response.writeHead(502, { 'content-type': 'application/json; charset=utf-8' })
          response.end(JSON.stringify({ ok: false, error: '连不上云端服务。' }))
        }
      },
    })

    const disposeAccountTemplate = registerAccountAdminGet(
      'account-admin-template', `${CODEX_UI_API_ENDPOINTS.accountAdmin}/template`)
    const disposeAccountList = registerAccountAdminGet(
      'account-admin-list', `${CODEX_UI_API_ENDPOINTS.accountAdmin}/list`)
    /* 「改班级」弹窗要列出字典里全部班级（管理员不受班级限制） */
    const disposeAccountClasses = registerAccountAdminGet(
      'account-admin-classes', `${CODEX_UI_API_ENDPOINTS.accountAdmin}/classes`)

    /*
     * 在校证明：**本地生成 .docx**。
     *
     * ## 为什么不再走后端
     *
     * 原来是 POST 到云端 → 后端用 python-docx 填模板 → LibreOffice 转 PDF
     * → 传回来。三个问题：
     *   ① 老师电脑上没装 LibreOffice，转 PDF 必然失败
     *   ② 每生成一份都要传一次
     *   ③ 学生信息要从老师电脑传到服务器再传回来
     *
     * 现在：模板在插件里（`assets/templates/certificate/`），
     * 填模板的逻辑在 `certificate.ts`，直接在本机生成 .docx。
     *
     * ## 路由
     *
     *   GET  /certificates/templates   → 可用模板列表
     *   POST /certificates/generate    → 生成并写盘，返回文件路径
     */
    const disposeCertTemplates = registerRouteSafely(ctx, host, 'certificate-templates', {
      kind: 'exact',
      path: `${CODEX_UI_API_ENDPOINTS.certificates}/templates`,
      handler: async (request, response) => {
        if (!authenticateBusinessRequest(ctx, request, response)) return
        sendJsonBody(response, 200, {
          ok: true,
          /*
           * 字段名用 `id` / `label` —— 前端 `CertificateView` 的
           * `TemplateOption` 是这么定义的。原来我返回 `key` / `name`，
           * 结果界面上只显示两个空圆圈（标签取不到值）。
           */
          templates: [
            { id: 'freshman', label: '新生在学证明' },
            { id: 'senior', label: '在校证明（老生）' },
          ],
        })
      },
    })

    const disposeCertGenerate = registerRouteSafely(ctx, host, 'certificate-generate', {
      kind: 'exact',
      path: `${CODEX_UI_API_ENDPOINTS.certificates}/generate`,
      handler: async (request, response) => {
        if (!authenticateBusinessRequest(ctx, request, response)) return
        if (request.method !== 'POST') {
          response.writeHead(405, { allow: 'POST' })
          response.end()
          return
        }

        let body: Record<string, unknown>
        try {
          body = JSON.parse(await readRequestBody(request, 256 * 1024)) as Record<string, unknown>
        } catch {
          sendJsonBody(response, 400, { ok: false, error: '请求体格式错误。' })
          return
        }

        const students = Array.isArray(body.students) ? body.students : []
        const template: 'freshman' | 'senior' = body.template === 'freshman' ? 'freshman' : 'senior'
        const outputDir = typeof body.outputDir === 'string' && body.outputDir !== ''
          ? body.outputDir
          : defaultOutputDir()
        const certDate = typeof body.certDate === 'string' && body.certDate !== ''
          ? new Date(body.certDate)
          : new Date()

        if (students.length === 0) {
          sendJsonBody(response, 400, { ok: false, error: '请先选择学生。' })
          return
        }

        try {
          const reader = makeTemplateReader(pluginRoot())
          const jobs = students.map(item => ({
            student: studentFromRow(item as Record<string, unknown>),
            template,
          }))

          // 先校验，有问题直接报（不生成一堆残缺的证明）
          const problems = checkStudents(jobs, certDate)
          if (problems.length > 0) {
            sendJsonBody(response, 200, {
              ok: false,
              error: '有学生不能开证明',
              problems: problems.map(item => ({
                studentNo: item.student.studentNo,
                name: item.student.name,
                messages: item.messages,
              })),
            })
            return
          }

          const results = await buildCertificates(
            jobs,
            fileName => reader('certificate', fileName),
            certDate,
          )

          const written: { name: string; path: string }[] = []
          for (const item of results) {
            const full = await writeGeneratedFile(outputDir, item.name, item.data)
            written.push({ name: item.name, path: full })
          }

          sendJsonBody(response, 200, { ok: true, directory: outputDir, files: written })
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          ctx.logger.warn('certificate generate failed: %s', message)
          sendJsonBody(response, 500, { ok: false, error: `生成失败：${message}` })
        }
      },
    })

    /*
     * 宿舍管理：
     *   GET  /overview  按宿舍楼 → 房间分组（只看自己班的）
     *   POST /move      批量换宿舍
     *   POST /export    导出宿舍门牌（xlsx 二进制）
     */
    const disposeDormOverview = registerAccountAdminGet(
      'dormitory-overview', `${CODEX_UI_API_ENDPOINTS.dormitory}/overview`)

    /*
     * 辅导员班级清单（含辅导员姓名），给「填辅导员电话」弹窗用。
     *
     * **不能用 registerAccountAdminGet** —— 那个直接拼固定的上游 path，
     * 不会带上浏览器发来的 query。这里要按选中的宿舍过滤
     * （`?building=&room=`），所以自己写一个会转发 query 的。
     */
    const disposeDormCounselors = registerRouteSafely(
      ctx, host, 'dormitory-counselors', {
        kind: 'exact',
        path: `${CODEX_UI_API_ENDPOINTS.dormitory}/counselors`,
        handler: async (request, response) => {
          if (!authenticateBusinessRequest(ctx, request, response)) return
          const config = readCloudConfig()
          const authToken = await resolveHostAuthToken(config)
          const search = new URL(request.url ?? '/', 'http://localhost').search
          try {
            const upstream = await fetch(
              `${config.baseUrl}/api/dormitory/counselors${search}`, {
                headers: authToken === '' ? {} : { authorization: `Bearer ${authToken}` },
                signal: AbortSignal.timeout(30_000),
              })
            const buffer = Buffer.from(await upstream.arrayBuffer())
            ;(response as unknown as { writeHead(s: number, h: Record<string, string>): void })
              .writeHead(upstream.status, {
                'content-type': 'application/json; charset=utf-8',
                'content-length': String(buffer.byteLength),
                'cache-control': 'no-store',
              })
            ;(response as unknown as { end(chunk: Buffer): void }).end(buffer)
          } catch (error) {
            ctx.logger.warn('dormitory counselors failed: %s',
              error instanceof Error ? error.message : error)
            response.writeHead(502, { 'content-type': 'application/json; charset=utf-8' })
            response.end(JSON.stringify({ ok: false, error: '连不上云端服务。' }))
          }
        },
      })

    /*
     * 宿舍门牌：**本地生成 .docx**。
     *
     * 同一个道理 —— 填模板是纯文件操作，放本机做：模板在插件里、
     * 生成在本地、直接写盘。和在校证明共用 `local-files.ts` 那套。
     *
     * 请求体：
     *   { rooms: [{ building, room, students: [...], classes: [...] }],
     *     outputDir?, fileName? }
     *
     * 返回：{ ok, directory, path }
     */
    const disposeDormExportLocal = registerRouteSafely(ctx, host, 'dormitory-export-local', {
      kind: 'exact',
      path: `${CODEX_UI_API_ENDPOINTS.dormitory}/export-docx`,
      handler: async (request, response) => {
        if (!authenticateBusinessRequest(ctx, request, response)) return
        if (request.method !== 'POST') {
          response.writeHead(405, { allow: 'POST' })
          response.end()
          return
        }
        const sendJson = (status: number, body: unknown): void => {
          const payload = Buffer.from(JSON.stringify(body), 'utf8')
          ;(response as unknown as { writeHead(s: number, h: Record<string, string>): void })
            .writeHead(status, {
              'content-type': 'application/json; charset=utf-8',
              'content-length': String(payload.byteLength),
              'cache-control': 'no-store',
            })
          ;(response as unknown as { end(chunk: Buffer): void }).end(payload)
        }

        let body: Record<string, unknown>
        try {
          const raw = await readRequestBody(request, 2 * 1024 * 1024)
          body = JSON.parse(raw) as Record<string, unknown>
        } catch {
          sendJson(400, { ok: false, error: '请求体格式错误。' })
          return
        }

        const rooms = Array.isArray(body.rooms) ? body.rooms : []
        if (rooms.length === 0) {
          sendJson(400, { ok: false, error: '请先选择宿舍。' })
          return
        }
        const outputDir = typeof body.outputDir === 'string' && body.outputDir !== ''
          ? body.outputDir
          : defaultOutputDir()
        const fileName = typeof body.fileName === 'string' && body.fileName !== ''
          ? body.fileName
          : '宿舍门牌.docx'

        try {
          const reader = makeTemplateReader(pluginRoot())
          const data = await buildDoorplates(
            rooms as Parameters<typeof buildDoorplates>[0],
            fileName2 => reader('doorplate', fileName2),
          )
          const full = await writeGeneratedFile(outputDir, fileName, data)
          sendJson(200, { ok: true, directory: outputDir, path: full })
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          ctx.logger.warn('dormitory export local failed: %s', message)
          sendJson(500, { ok: false, error: `生成失败：${message}` })
        }
      },
    })

    /** 宿舍的两个 POST 接口：都只是转发 JSON，返回体按需是 JSON 或二进制。 */
    const registerDormPost = (label: string, action: string): (() => void) =>
      registerRouteSafely(ctx, host, label, {
        kind: 'exact',
        path: `${CODEX_UI_API_ENDPOINTS.dormitory}/${action}`,
        handler: async (request, response) => {
          if (!authenticateBusinessRequest(ctx, request, response)) return
          if (request.method !== 'POST') {
            response.writeHead(405, { allow: 'POST' })
            response.end()
            return
          }
          const config = readCloudConfig()
          let raw: string
          try {
            raw = await readRequestBody(request, 256 * 1024)
          } catch {
            response.writeHead(413, { 'content-type': 'application/json; charset=utf-8' })
            response.end(JSON.stringify({ ok: false, error: '请求体过大。' }))
            return
          }
          const authToken = await resolveHostAuthToken(config)
          const headers: Record<string, string> = { 'content-type': 'application/json' }
          if (authToken !== '') headers.authorization = `Bearer ${authToken}`
          try {
            const upstream = await fetch(
              `${config.baseUrl}/api/dormitory/${action}`, {
                method: 'POST',
                headers,
                body: raw,
                // 导出要写 xlsx，比普通接口慢一些
                signal: AbortSignal.timeout(120_000),
              })
            const buffer = Buffer.from(await upstream.arrayBuffer())
            const outHeaders: Record<string, string> = {
              'content-type': upstream.headers.get('content-type') ?? 'application/json; charset=utf-8',
              'content-length': String(buffer.byteLength),
              'cache-control': 'no-store',
            }
            const disposition = upstream.headers.get('content-disposition')
            if (disposition !== null) outHeaders['content-disposition'] = disposition
            ;(response as unknown as { writeHead(s: number, h: Record<string, string>): void })
              .writeHead(upstream.status, outHeaders)
            ;(response as unknown as { end(chunk: Buffer): void }).end(buffer)
          } catch (error) {
            ctx.logger.warn('dormitory %s failed: %s', action,
              error instanceof Error ? error.message : error)
            response.writeHead(502, { 'content-type': 'application/json; charset=utf-8' })
            response.end(JSON.stringify({ ok: false, error: '连不上云端服务。' }))
          }
        },
      })

    const disposeDormMove = registerDormPost('dormitory-move', 'move')
    const disposeDormCapacity = registerDormPost('dormitory-set-capacity', 'set-capacity')
    const disposeDormExport = registerDormPost('dormitory-export', 'export')

    /*
     * 校内问答的 ima 代理：`POST /api/ima/wiki/{action}` → 后端 `/api/ima/wiki/{action}`
     * → 腾讯 `ima.qq.com/openapi/wiki/v1/{action}`。
     *
     * ## 为什么单独写，不复用 registerDormPost
     *
     * ① action 是路径里的变量，不是固定值 —— `kind: 'exact'` 匹配不了。
     *    这里用 `kind: 'prefix'`（如果宿主支持）不行，所以改成读 URL 自己解析。
     * ② **不能查小石工登录** —— 老师配 Key 这一步发生在登录之前，
     *    拦了就没法配置。真正的权限在 ima 那边（Key 无效拿不到数据）。
     * ③ 要把浏览器带来的 `x-ima-client-id` / `x-ima-api-key` 头透传给后端，
     *    而后端再翻译成 ima 要求的 `ima-openapi-*` 头。
     */
    /*
     * ima 代理只在**已知的固定路径**上注册（不做通配）。
     *
     * 目前两条：
     *   /wiki/search_knowledge_base   列出知识库（配置页用）
     *   /ask                          搜索 + 抽片段（提问用）
     *
     * 新增后端接口时，这里要**同步加一条** —— 否则前端会 404。
     */
    const registerImaProxy = (label: string, upstreamPath: string): (() => void) =>
      registerRouteSafely(ctx, host, label, {
        kind: 'exact',
        path: `${CODEX_UI_API_ENDPOINTS.ima}${upstreamPath}`,
        handler: async (request, response) => {
          if (request.method !== 'POST') {
            response.writeHead(405, { allow: 'POST' })
            response.end()
            return
          }
          // request.headers 在类型上是可选的，先兜一下
          const reqHeaders = (request.headers ?? {}) as Record<string, string | string[] | undefined>
          const clientId = String(reqHeaders['x-ima-client-id'] ?? '')
          const apiKey = String(reqHeaders['x-ima-api-key'] ?? '')
          let raw: string
          try {
            raw = await readRequestBody(request, 64 * 1024)
          } catch {
            response.writeHead(413, { 'content-type': 'application/json; charset=utf-8' })
            response.end(JSON.stringify({ detail: '请求体过大。' }))
            return
          }
          try {
            const upstream = await fetch(
              `${readCloudConfig().baseUrl}/api/ima${upstreamPath}`, {
                method: 'POST',
                headers: {
                  'content-type': 'application/json',
                  'x-ima-client-id': clientId,
                  'x-ima-api-key': apiKey,
                },
                body: raw,
                // `/ask` 要下载并解析多个文档，给宽一点
                signal: AbortSignal.timeout(120_000),
              })
            const buffer = Buffer.from(await upstream.arrayBuffer())
            ;(response as unknown as { writeHead(s: number, h: Record<string, string>): void })
              .writeHead(upstream.status, {
                'content-type': 'application/json; charset=utf-8',
                'content-length': String(buffer.byteLength),
                'cache-control': 'no-store',
              })
            ;(response as unknown as { end(chunk: Buffer): void }).end(buffer)
          } catch (error) {
            ctx.logger.warn('%s failed: %s', label,
              error instanceof Error ? error.message : error)
            response.writeHead(502, { 'content-type': 'application/json; charset=utf-8' })
            response.end(JSON.stringify({ detail: '连不上云端服务。' }))
          }
        },
      })

    const disposeImaKbList = registerImaProxy(
      'ima-knowledge-base-list', '/wiki/search_knowledge_base')
    const disposeImaAsk = registerImaProxy('ima-ask', '/ask')

    /*
     * 知识库列表：**本地直连 ima**。
     *
     * 原来转发给后端 `/api/ima-web/knowledge-bases`。现在后端已经不再
     * 持有 ima 的协议细节（bkn 算法、cookie 格式、`/cgi-bin/*` 路径）——
     * 那些是网页端私有约定，随时可能变，跟着插件走更好维护。
     */
    const disposeImaWebKb = registerRouteSafely(ctx, host, 'ima-web-kb', {
      kind: 'exact',
      path: `${CODEX_UI_API_ENDPOINTS.imaWeb}/knowledge-bases`,
      handler: async (request, response) => {
        if (request.method !== 'POST') {
          response.writeHead(405, { allow: 'POST' })
          response.end()
          return
        }

        const reqHeaders = (request.headers ?? {}) as Record<string, string | string[] | undefined>
        const cookieRaw = String(reqHeaders['x-ima-cookie'] ?? '').trim()
        if (cookieRaw === '') {
          sendJsonBody(response, 401, {
            detail: { code: 'ima-not-bound', message: '还没有绑定 ima 账号，请先扫码绑定。' },
          })
          return
        }

        // 请求体里可能有别的参数，先读掉（不读会让连接挂住）
        try {
          await readRequestBody(request, 256 * 1024)
        } catch {
          // 内容不重要
        }

        const session = parseCookieString(cookieRaw)
        if (session.token === '') {
          sendJsonBody(response, 401, {
            detail: { code: 'ima-not-bound', message: 'ima 登录态不完整，请重新扫码绑定。' },
          })
          return
        }

        try {
          const fresh = await ensureFresh(session)
          const items = await listKnowledgeBases(fresh)
          /*
           * 续期后的新 cookie 要带回给前端 —— 但那要写在响应头上，
           * 而 sendJsonBody 自己会 writeHead。所以这里直接手写。
           */
          const payload = Buffer.from(JSON.stringify({ ok: true, items }), 'utf8')
          const headers: Record<string, string> = {
            'content-type': 'application/json; charset=utf-8',
            'content-length': String(payload.byteLength),
            'cache-control': 'no-store',
          }
          if (fresh.token !== session.token) {
            headers['x-ima-token-refresh'] = sessionCookie(fresh)
          }
          ;(response as unknown as { writeHead(s: number, h: Record<string, string>): void })
            .writeHead(200, headers)
          ;(response as unknown as { end(chunk: Buffer): void }).end(payload)
        } catch (error) {
          const imaError = error instanceof ImaWebError ? error : undefined
          const message = imaError?.message
            ?? (error instanceof Error ? error.message : '列知识库失败。')
          /*
           * 判断「要不要重新扫码」不能只看 error 的 code ——
           * 如果抛的是普通 Error（比如 fetch 异常），`code` 就不存在。
           *
           * 加一层消息兜底：ima 对无效凭证统一回「服务繁忙」，
           * 对老师来说「重新扫码」比「无限重试」更有用。
           */
          const expired = imaError?.code === 'login-expired'
            || /登录.*过期|重新扫码|凭证|服务繁忙|繁忙/i.test(message)
          ctx.logger.warn('ima knowledge-bases failed: %s', message)
          sendJsonBody(response, expired ? 401 : 502, {
            detail: {
              code: expired ? 'ima-login-expired' : 'ima-error',
              message: expired
                ? 'ima 登录已过期，请重新扫码绑定。'
                : message,
            },
          })
        }
      },
    })

    /*
     * 提问：**本地直连 ima**，不再转发给后端。
     *
     * ## 为什么搬
     *
     * 原来前端 → 插件 Host → 后端 → ima，三跳。问题：
     *   · 一次问答 17 秒，**全程占着服务器的连接**
     *   · token/cookie 是老师自己的，不该流经服务器
     *   · 服务器越忙，老师等得越久
     *
     * 现在前端 → 插件 Host → ima，少一跳、不占服务器。
     *
     * ## 和转发版的关键区别
     *
     * 转发是把后端的 SSE 原样搬过来；现在是**本地生成 SSE**，
     * 事件格式保持一致（前端不用改）。
     */
    const disposeImaWebAsk = registerRouteSafely(ctx, host, 'ima-web-ask', {
      kind: 'exact',
      path: `${CODEX_UI_API_ENDPOINTS.imaWeb}/ask`,
      handler: async (request, response) => {
        if (!authenticateBusinessRequest(ctx, request, response)) return
        if (request.method !== 'POST') {
          response.writeHead(405, { allow: 'POST' })
          response.end()
          return
        }

        /* ---- 解析入参 ---- */
        let body: Record<string, unknown>
        try {
          body = JSON.parse(await readRequestBody(request, 1024 * 1024)) as Record<string, unknown>
        } catch {
          sendJsonBody(response, 400, { detail: { code: 'ima-bad-request', message: '请求体格式错误。' } })
          return
        }

        const question = String(body['question'] ?? '').trim()
        const knowledgeIds = Array.isArray(body['knowledgeBaseIds'])
          ? body['knowledgeBaseIds'].filter((item): item is string => typeof item === 'string' && item.trim() !== '')
          : []
        /*
         * cookie 由前端带上来（存在浏览器 localStorage，用户要求只存本地）。
         *
         * 优先看请求头 —— 和后端版保持一致；没有再看请求体。
         */
        const headerCookie = request.headers === undefined
          ? undefined
          : request.headers['x-ima-cookie']
        const cookieRaw = String(headerCookie ?? body['cookie'] ?? '').trim()

        if (knowledgeIds.length === 0) {
          sendJsonBody(response, 400, {
            detail: { code: 'ima-no-knowledge-base', message: '请先选择一个知识库。' },
          })
          return
        }
        if (cookieRaw === '') {
          sendJsonBody(response, 401, {
            detail: { code: 'ima-not-bound', message: '还没有绑定 ima 账号。' },
          })
          return
        }

        const session = parseCookieString(cookieRaw)
        if (session.token === '') {
          sendJsonBody(response, 401, {
            detail: { code: 'ima-not-bound', message: '绑定信息不完整，请重新扫码绑定。' },
          })
          return
        }

        /*
         * 先确保 token 有效、建好会话 —— 这两步要在**开流之前**做完，
         * 失败才能返回 401（进了 SSE 就只能发 error 事件了）。
         */
        let fresh: ImaWebSession
        let sessionId: string
        try {
          fresh = await ensureFresh(session)
          sessionId = await initSession(fresh)
        } catch (error) {
          const imaError = error instanceof ImaWebError ? error : undefined
          const message = imaError?.message
            ?? (error instanceof Error ? error.message : 'ima 请求失败。')
          // 同 ima-web-kb：消息兜底，别让「服务繁忙」把老师困在原地
          const expired = imaError?.code === 'login-expired'
            || /登录.*过期|重新扫码|凭证|服务繁忙|繁忙/i.test(message)
          const code = expired ? 'ima-login-expired'
            : imaError?.code === 'not-bound' ? 'ima-not-bound'
              : 'ima-error'
          ctx.logger.warn('ima ask prep failed: %s', message)
          sendJsonBody(response, code === 'ima-error' ? 502 : 401, {
            detail: {
              code,
              message: expired ? 'ima 登录已过期，请重新扫码绑定。' : message,
            },
          })
          return
        }

        /* ---- 开 SSE 流 ---- */
        type Writable = {
          writeHead(s: number, h: Record<string, string>): void
          write(chunk: Buffer): boolean
          end(chunk?: Buffer): void
        }
        const out = response as unknown as Writable

        const headers: Record<string, string> = {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-store',
          // 让 nginx 之类的反代也别缓冲
          'x-accel-buffering': 'no',
        }
        // token 续期后要把新 cookie 带回去，前端据此更新 localStorage
        if (fresh.token !== session.token) {
          headers['x-ima-token-refresh'] = sessionCookie(fresh)
        }
        out.writeHead(200, headers)

        const emit = (event: Record<string, unknown>): void => {
          const name = String(event['type'] ?? 'message')
          out.write(Buffer.from(`event: ${name}
data: ${JSON.stringify(event)}

`, 'utf8'))
        }

        try {
          for await (const event of askStream(fresh, sessionId, question, knowledgeIds)) {
            emit(event as unknown as Record<string, unknown>)
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          ctx.logger.warn('ima ask stream failed: %s', message)
          emit({ type: 'error', message: `生成答案时出错：${message}` })
        } finally {
          out.end()
        }
      },
    })

    /*
     * 扫码绑定：`POST /api/ima-web/bind`
     *
     * ## 做什么
     *
     * 起一个**独立的** Chrome/Edge 窗口打开 ima 登录页，老师微信扫码，
     * 我们从 CDP 里把 cookie 读出来返回给浏览器端（前端存 localStorage）。
     *
     * ## 为什么不自己实现微信扫码
     *
     * 扫码换 `code` 需要把应用注册到微信开放平台，资质我们没有。
     * 让老师在真实浏览器里正常登录、我们再读 cookie，是唯一可行的路
     * （ikevss/dsh-ima 也是这么做的）。
     *
     * ## 为什么放在 Host 而不是后端
     *
     * 起浏览器进程、用 CDP 读 cookie 都是**本机操作**，后端（可能跑在服务器上）
     * 做不到。Host 就跑在老师电脑上。
     *
     * ## 超时
     *
     * 最多等 3 分钟。老师扫完码立刻返回，不用等满。
     */
    const disposeImaWebBind = registerRouteSafely(
      ctx, host, 'ima-web-bind', {
        kind: 'exact',
        path: `${CODEX_UI_API_ENDPOINTS.imaWeb}/bind`,
        handler: async (request, response) => {
          if (request.method !== 'POST') {
            response.writeHead(405, { allow: 'POST' })
            response.end()
            return
          }
          const send = (status: number, body: unknown): void => {
            const payload = Buffer.from(JSON.stringify(body), 'utf8')
            ;(response as unknown as { writeHead(s: number, h: Record<string, string>): void })
              .writeHead(status, {
                'content-type': 'application/json; charset=utf-8',
                'content-length': String(payload.byteLength),
                'cache-control': 'no-store',
              })
            ;(response as unknown as { end(chunk: Buffer): void }).end(payload)
          }

          try {
            /*
             * `bindByBrowser` 直接返回拼好的 `x-ima-cookie`。
             *
             * 它监听 `POST /cgi-bin/auth_login/login` 的响应拿 token ——
             * ima 网页端**不用 cookie 存登录态**（存在 localStorage，
             * 发请求时才拼成请求头），所以读 cookie 永远是空的（踩过）。
             */
            const cookie = await bindByBrowser({
              warn: message => { ctx.logger.warn(message) },
            })
            send(200, { ok: true, cookie })
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error)
            ctx.logger.warn('ima bind failed: %s', message)
            send(500, { detail: { code: 'ima-bind-failed', message } })
          }
        },
      })

    /*
     * 二维码绑定：`POST /api/ima-web/qr/start` + `POST /api/ima-web/qr/status`
     *
     * ## 和上面 `/bind` 的区别
     *
     * `/bind` 会**弹出一个浏览器窗口**让老师在里面扫码。
     * 用户要求「浏览器不显示」，所以改成：
     *
     *     ① 起 **headless** Chrome（老师看不到任何窗口）
     *     ② 从 ima 登录页把二维码**截图**出来
     *     ③ 返回给前端，直接显示在小石工页面上
     *     ④ 老师扫码，后台监听 auth_login 拿 token
     *
     * 实测 headless（`--headless=new`）能正常渲染 ima 登录页并出二维码。
     *
     * ## 为什么不能纯前端 iframe
     *
     * 微信的 `qrconnect` 能在页面里 iframe 显示二维码，postMessage 也会发
     * `wxQRcodeReady`，但扫码成功后的 `code` 走的是 `redirect_uri`
     *（ima.qq.com 自己的域名），父页面跨域拿不到。所以还是得有个受控
     * 浏览器旁听 `auth_login`。
     *
     * ## 会话
     *
     * 每个绑定流程一个 `QrSession`，各自独立的 headless 浏览器（端口不冲突）。
     * 5 分钟没扫自动回收。
     */
    const qrSessions = new Map<string, QrSession>()
    let qrPortSeed = 9350

    /** 回收过期会话。 */
    const sweepQrSessions = (): void => {
      for (const [id, session] of qrSessions) {
        if (session.isExpired()) {
          void session.dispose()
          qrSessions.delete(id)
        }
      }
    }

    const disposeImaQrStart = registerRouteSafely(
      ctx, host, 'ima-web-qr-start', {
        kind: 'exact',
        path: `${CODEX_UI_API_ENDPOINTS.imaWeb}/qr/start`,
        handler: async (request, response) => {
          if (request.method !== 'POST') {
            response.writeHead(405, { allow: 'POST' })
            response.end()
            return
          }
          const send = (status: number, body: unknown): void => {
            const payload = Buffer.from(JSON.stringify(body), 'utf8')
            ;(response as unknown as { writeHead(s: number, h: Record<string, string>): void })
              .writeHead(status, {
                'content-type': 'application/json; charset=utf-8',
                'content-length': String(payload.byteLength),
                'cache-control': 'no-store',
              })
            ;(response as unknown as { end(chunk: Buffer): void }).end(payload)
          }

          sweepQrSessions()
          const session = new QrSession()
          // 每个会话一个端口，避免多开时抢占
          qrPortSeed = qrPortSeed >= 9400 ? 9350 : qrPortSeed + 1
          try {
            await session.start(qrPortSeed, message => { ctx.logger.warn(message) })
            qrSessions.set(session.id, session)
            send(200, { ok: true, sessionId: session.id, qr: session.qrBase64 })
          } catch (error) {
            await session.dispose()
            const message = error instanceof Error ? error.message : String(error)
            ctx.logger.warn('ima qr start failed: %s', message)
            send(500, { detail: { code: 'ima-qr-failed', message } })
          }
        },
      })

    const disposeImaQrStatus = registerRouteSafely(
      ctx, host, 'ima-web-qr-status', {
        kind: 'exact',
        path: `${CODEX_UI_API_ENDPOINTS.imaWeb}/qr/status`,
        handler: async (request, response) => {
          const send = (status: number, body: unknown): void => {
            const payload = Buffer.from(JSON.stringify(body), 'utf8')
            ;(response as unknown as { writeHead(s: number, h: Record<string, string>): void })
              .writeHead(status, {
                'content-type': 'application/json; charset=utf-8',
                'content-length': String(payload.byteLength),
                'cache-control': 'no-store',
              })
            ;(response as unknown as { end(chunk: Buffer): void }).end(payload)
          }

          const id = new URL(request.url ?? '/', 'http://localhost').searchParams.get('id') ?? ''
          const session = qrSessions.get(id)
          if (session === undefined) {
            send(404, { detail: { code: 'ima-qr-not-found', message: '绑定会话已失效，请重新点击绑定。' } })
            return
          }
          const body: Record<string, unknown> = { ok: true, status: session.status }
          if (session.status === 'success') {
            body['cookie'] = session.cookie
            qrSessions.delete(id)
          }
          if (session.status === 'failed' || session.status === 'expired') {
            body['message'] = session.error
            qrSessions.delete(id)
          }
          send(200, body)
        },
      })

    /*
     * 校内问答（带答案版）：`POST /api/ima/answer`
     *
     * ## 和后端 `/api/ima/ask` 的区别
     *
     * 后端只会「检索」——它拿不到 DSH 的模型。真正生成答案要用
     * `ctx.llm.stream()`，那在 Host 侧，所以这一层做**两步**：
     *
     *     ① fetch 后端 /api/ima/ask        → 文档 + 原文片段
     *     ② ctx.llm.stream()              → 生成答案
     *
     * 模型用 `ctx.agentDefaultModel.currentSelection()`（用户在 DSH
     * 里选的），不写死。拿不到模型时降级：只返回原文片段。
     *
     * 消耗的是 **DSH 账号自己的额度**，老师端不用配任何 Key。
     */
    const disposeImaAnswer = registerRouteSafely(
      ctx, host, 'ima-answer', {
        kind: 'exact',
        path: `${CODEX_UI_API_ENDPOINTS.ima}/answer`,
        handler: async (request, response) => {
          if (request.method !== 'POST') {
            response.writeHead(405, { allow: 'POST' })
            response.end()
            return
          }
          const reqHeaders = (request.headers ?? {}) as Record<string, string | string[] | undefined>
          const clientId = String(reqHeaders['x-ima-client-id'] ?? '')
          const apiKey = String(reqHeaders['x-ima-api-key'] ?? '')
          let raw: string
          try {
            raw = await readRequestBody(request, 64 * 1024)
          } catch {
            response.writeHead(413, { 'content-type': 'application/json; charset=utf-8' })
            response.end(JSON.stringify({ detail: '请求体过大。' }))
            return
          }
          const body = JSON.parse(raw === '' ? '{}' : raw) as {
            knowledgeBaseId?: unknown
            question?: unknown
          }
          const knowledgeBaseId = typeof body.knowledgeBaseId === 'string' ? body.knowledgeBaseId : ''
          const question = typeof body.question === 'string' ? body.question : ''
          if (knowledgeBaseId === '' || question.trim() === '') {
            response.writeHead(400, { 'content-type': 'application/json; charset=utf-8' })
            response.end(JSON.stringify({ detail: '缺少知识库或问题。' }))
            return
          }

          try {
            const result = await answerQuestion({
              llm: ctx.get('llm') as LlmLike | undefined,
              defaultModel: ctx.get('agentDefaultModel') as DefaultModelLike | undefined,
              question: question.trim(),
              backendAsk: async () => {
                const upstream = await fetch(
                  `${readCloudConfig().baseUrl}/api/ima/ask`, {
                    method: 'POST',
                    headers: {
                      'content-type': 'application/json',
                      'x-ima-client-id': clientId,
                      'x-ima-api-key': apiKey,
                    },
                    body: JSON.stringify({ knowledgeBaseId, question }),
                    signal: AbortSignal.timeout(120_000),
                  })
                if (!upstream.ok) {
                  const text = await upstream.text()
                  let detail = `检索失败（HTTP ${upstream.status}）`
                  try {
                    const parsed = JSON.parse(text) as { detail?: unknown }
                    if (typeof parsed.detail === 'string') detail = parsed.detail
                  } catch { /* 保留默认文案 */ }
                  throw new Error(detail)
                }
                return await upstream.json() as { documents?: never[] }
              },
            })
            const payload = Buffer.from(JSON.stringify(result), 'utf8')
            ;(response as unknown as { writeHead(s: number, h: Record<string, string>): void })
              .writeHead(200, {
                'content-type': 'application/json; charset=utf-8',
                'content-length': String(payload.byteLength),
                'cache-control': 'no-store',
              })
            ;(response as unknown as { end(chunk: Buffer): void }).end(payload)
          } catch (error) {
            ctx.logger.warn('ima answer failed: %s',
              error instanceof Error ? error.message : error)
            response.writeHead(502, { 'content-type': 'application/json; charset=utf-8' })
            response.end(JSON.stringify({
              detail: error instanceof Error ? error.message : '生成答案失败。',
            }))
          }
        },
      })

    /*
     * 改密码：**普通用户自己用的**，不是管理员专用。
     *
     * 为什么不用上面的 registerAccountAdminGet：那个写死了只允许 GET，
     * 而改密是 POST + JSON 请求体。
     *
     * 也不能复用 `forwardJsonUpload`：它按 `?mode=` 查路径，
     * 这里前端就是 POST /account-admin/change-password。
     */
    const disposeAccountChangePassword = registerRouteSafely(
      ctx, host, 'account-admin-change-password', {
        kind: 'exact',
        path: `${CODEX_UI_API_ENDPOINTS.accountAdmin}/change-password`,
        handler: async (request, response) => {
          if (!authenticateBusinessRequest(ctx, request, response)) return
          if (request.method !== 'POST') {
            response.writeHead(405, { allow: 'POST' })
            response.end()
            return
          }
          const config = readCloudConfig()
          let raw: string
          try {
            raw = await readRequestBody(request, 16 * 1024)
          } catch {
            response.writeHead(413, { 'content-type': 'application/json; charset=utf-8' })
            response.end(JSON.stringify({ ok: false, error: '请求体过大。' }))
            return
          }
          const authToken = await resolveHostAuthToken(config)
          const headers: Record<string, string> = { 'content-type': 'application/json' }
          if (authToken !== '') headers.authorization = `Bearer ${authToken}`
          try {
            const upstream = await fetch(
              `${config.baseUrl}/api/account-admin/change-password`, {
                method: 'POST',
                headers,
                body: raw,
                signal: AbortSignal.timeout(30_000),
              })
            const buffer = Buffer.from(await upstream.arrayBuffer())
            ;(response as unknown as { writeHead(s: number, h: Record<string, string>): void })
              .writeHead(upstream.status, {
                'content-type': upstream.headers.get('content-type') ?? 'application/json; charset=utf-8',
                'content-length': String(buffer.byteLength),
                'cache-control': 'no-store',
              })
            ;(response as unknown as { end(chunk: Buffer): void }).end(buffer)
          } catch (error) {
            ctx.logger.warn('account-admin-change-password failed: %s',
              error instanceof Error ? error.message : error)
            response.writeHead(502, { 'content-type': 'application/json; charset=utf-8' })
            response.end(JSON.stringify({ ok: false, error: '连不上云端服务。' }))
          }
        },
      })

    /*
     * 账号管理的四个操作：添加 / 改班级 / 重置密码 / 停用启用。
     *
     * 全部是 `POST + JSON`，和 `change-password` 一模一样的转发方式，
     * 所以抽成一个工厂函数 —— 复制四遍迟早会漏掉一处
     *（这个项目里"Host 少一条路由"已经出过三次：import、change-password、
     *  以及 /status 丢字段）。
     */
    const registerAccountAdminPost = (
      label: string,
      suffix: string,
      maxBytes: number,
    ): (() => void) => registerRouteSafely(ctx, host, label, {
      kind: 'exact',
      path: `${CODEX_UI_API_ENDPOINTS.accountAdmin}${suffix}`,
      handler: async (request, response) => {
        if (!authenticateBusinessRequest(ctx, request, response)) return
        if (request.method !== 'POST') {
          response.writeHead(405, { allow: 'POST' })
          response.end()
          return
        }
        const config = readCloudConfig()
        let raw: string
        try {
          raw = await readRequestBody(request, maxBytes)
        } catch {
          response.writeHead(413, { 'content-type': 'application/json; charset=utf-8' })
          response.end(JSON.stringify({ ok: false, error: '请求体过大。' }))
          return
        }
        const authToken = await resolveHostAuthToken(config)
        const headers: Record<string, string> = { 'content-type': 'application/json' }
        if (authToken !== '') headers.authorization = `Bearer ${authToken}`
        try {
          const upstream = await fetch(`${config.baseUrl}/api/account-admin${suffix}`, {
            method: 'POST',
            headers,
            body: raw,
            signal: AbortSignal.timeout(30_000),
          })
          const buffer = Buffer.from(await upstream.arrayBuffer())
          ;(response as unknown as { writeHead(s: number, h: Record<string, string>): void })
            .writeHead(upstream.status, {
              'content-type': upstream.headers.get('content-type') ?? 'application/json; charset=utf-8',
              'content-length': String(buffer.byteLength),
              'cache-control': 'no-store',
            })
          ;(response as unknown as { end(chunk: Buffer): void }).end(buffer)
        } catch (error) {
          ctx.logger.warn(`${label} failed: %s`, error instanceof Error ? error.message : error)
          response.writeHead(502, { 'content-type': 'application/json; charset=utf-8' })
          response.end(JSON.stringify({ ok: false, error: '连不上云端服务。' }))
        }
      },
    })

    const disposeAccountCreate = registerAccountAdminPost(
      'account-admin-create', '/create', 8 * 1024)
    const disposeAccountSetClasses = registerAccountAdminPost(
      'account-admin-set-classes', '/set-classes', 256 * 1024)
    const disposeAccountResetPassword = registerAccountAdminPost(
      'account-admin-reset-password', '/reset-password', 8 * 1024)
    const disposeAccountDisable = registerAccountAdminPost(
      'account-admin-disable', '/disable', 8 * 1024)

    /*
     * 老师名单上传：**multipart 原样转发**。
     *
     * 为什么单独一条路由，而不是复用 `forwardJsonUpload`：
     *   · 那条路用的 `forwardMultipart` 靠 `?mode=` 查路径，
     *     而这里前端就是 `POST /account-admin/import`（没有 mode 参数）
     *   · 硬塞一个 mode 进去也行，但会让"路径"和"mode"的对应关系多一处，
     *     以后再加接口容易漏。独立一条更直白。
     *
     * 上限 8 MB：一份几百人的名单也就几十 KB，给足余量。
     */
    const disposeAccountImport = registerRouteSafely(ctx, host, 'account-admin-import', {
      kind: 'exact',
      path: `${CODEX_UI_API_ENDPOINTS.accountAdmin}/import`,
      handler: async (request, response) => {
        if (!authenticateBusinessRequest(ctx, request, response)) return
        if (request.method !== 'POST') {
          response.writeHead(405, { allow: 'POST' })
          response.end()
          return
        }
        const config = readCloudConfig()
        let body: Buffer
        try {
          body = await readRawBody(request, 8 * 1024 * 1024)
        } catch {
          response.writeHead(413, { 'content-type': 'application/json; charset=utf-8' })
          response.end(JSON.stringify({ ok: false, error: '文件太大（上限 8 MB）' }))
          return
        }
        const authToken = await resolveHostAuthToken(config)
        const headers: Record<string, string> = {
          'content-type': String(
            (request.headers as Record<string, string | undefined>)['content-type'] ?? '',
          ),
        }
        if (authToken !== '') headers.authorization = `Bearer ${authToken}`

        try {
          const upstream = await fetch(`${config.baseUrl}/api/account-admin/import`, {
            method: 'POST',
            headers,
            body: new Uint8Array(body).buffer as ArrayBuffer,
            signal: AbortSignal.timeout(60_000),
          })
          const buffer = Buffer.from(await upstream.arrayBuffer())
          ;(response as unknown as { writeHead(s: number, h: Record<string, string>): void })
            .writeHead(upstream.status, {
              'content-type': upstream.headers.get('content-type') ?? 'application/json; charset=utf-8',
              'content-length': String(buffer.byteLength),
              'cache-control': 'no-store',
            })
          ;(response as unknown as { end(chunk: Buffer): void }).end(buffer)
        } catch (error) {
          ctx.logger.warn('account-admin-import failed: %s',
            error instanceof Error ? error.message : error)
          response.writeHead(502, { 'content-type': 'application/json; charset=utf-8' })
          response.end(JSON.stringify({ ok: false, error: '连不上云端服务。' }))
        }
      },
    })

    /*
     * 请假审批系统（易班）登录。
     *
     * 验证码判定在服务端（实测：不带 captcha 字段也返回「验证码错误」），
     * 因此这里不做任何「自动识别」，而是把验证码图片交给界面，
     * 由用户亲眼看清后输入 —— 这是唯一可靠且不会误锁账号的做法。
     *
     * GET  ：查当前登录状态与已保存的用户名（不返回密码）
     * POST ：action = captcha | refresh | login | logout
     *
     * 用 registerRouteSafely：注册失败不能让宿主启动失败。
     */
    const disposeYibanLogin = registerRouteSafely(ctx, host, 'yiban-login', {
      kind: 'exact',
      path: yibanLoginEndpoint,
      handler: async (request, response) => {
        if (!authenticateBusinessRequest(ctx, request, response)) return
        const sendJson = (status: number, body: unknown): void => {
          response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          response.end(JSON.stringify(body))
        }
        if (request.method === 'GET' || request.method === 'HEAD') {
          const [session, saved] = await Promise.all([readYibanSession(), readYibanCredentials()])
          /*
           * **真的去服务器问一次会话还活着没**，而不是只看本地文件在不在。
           *
           * 之前 `loggedIn: session !== undefined` 只表示「本地存过会话」，
           * 于是出现过「上方显示已登录、下方列表报会话已过期」——
           * 用户不知道该信哪个。现在实测一次，两个地方说法一致。
           *
           * 易班登录要验证码，做不到正方那种静默重登，所以这里只负责
           * 诚实报告；界面拿到 false 会自动弹登录框让用户填一次。
           */
          const alive = session === undefined ? false : await probeYibanSessionAlive(session.cookie)
          sendJson(200, {
            ok: true,
            loggedIn: alive,
            username: session?.username ?? saved?.credentials.username ?? '',
            loggedInAt: session?.loggedInAt ?? '',
            hasSavedPassword: saved !== undefined,
          })
          return
        }
        if (request.method !== 'POST') {
          response.writeHead(405, { allow: 'GET, POST' })
          response.end()
          return
        }
        try {
          const raw = JSON.parse(await readRequestBody(request, maxPreferencesBodyBytes)) as unknown
          const record = raw !== null && typeof raw === 'object' ? raw as Record<string, unknown> : {}
          const action = typeof record.action === 'string' ? record.action : ''

          if (action === 'captcha' || action === 'refresh') {
            const sessionId = typeof record.sessionId === 'string' ? record.sessionId : ''
            const result = action === 'refresh' && sessionId !== ''
              ? await refreshCaptcha(sessionId)
              : await startLogin()
            sendJson(200, { ok: true, sessionId: result.sessionId, image: result.image })
            return
          }

          if (action === 'login') {
            const sessionId = typeof record.sessionId === 'string' ? record.sessionId : ''
            const username = typeof record.username === 'string' ? record.username : ''
            let password = typeof record.password === 'string' ? record.password : ''
            const captcha = typeof record.captcha === 'string' ? record.captcha : ''
            /*
             * 密码留空时回落到已保存的那份。
             *
             * 之前勾了「保存密码」也照样要手输：密码确实存下来了，
             * 但登录时**从来没用过它** —— 前端密码框是空的，Host 也只认
             * 请求体里的值。既然密码本来就在本地，会话过期后没必要再让
             * 用户敲一遍。
             *
             * 验证码仍然必须人工输入（易班的硬限制），所以这里省掉的只是
             * 密码这一个字段。
             *
             * 只在「用户没填」时回落：用户主动填了新密码，以他填的为准。
             */
            if (password === '') {
              const saved = await readYibanCredentials()
              if (saved !== undefined && (username === '' || saved.credentials.username === username.trim())) {
                password = saved.credentials.password
              }
            }
            if (password === '') {
              sendJson(200, { ok: false, error: '请输入密码。' })
              return
            }
            const result = await submitLogin(sessionId, username, password, captcha)
            if (!result.ok) {
              sendJson(200, { ok: false, error: result.error })
              return
            }
            await writeYibanSession({
              cookie: result.cookie,
              username: username.trim(),
              loggedInAt: new Date().toISOString(),
            })
            // 刚登录：清掉旧的探测结果，否则 60 秒内还按「已过期」显示
            invalidateYibanProbe()
            /*
             * **总是保存账号密码**（用户要求）。
             *
             * 之前是「勾了记住密码才存，否则清掉」—— 前端一直传
             * `remember: false`，所以每次登录完密码就被清掉，
             * 退出后密码框永远是空的（用户报的 bug）。
             *
             * 密码只落本机（`yiban-credentials.json`，0600 权限），
             * 不上传、不同步。登录中心拿它预填输入框。
             */
            await writeYibanCredentials({ username: username.trim(), password })
            sendJson(200, { ok: true, username: username.trim() })
            return
          }

          if (action === 'logout') {
            await clearYibanSession()
            // 退出后清掉探测缓存，否则状态可能还显示「已登录」
            invalidateYibanProbe()
            sendJson(200, { ok: true })
            return
          }

          sendJson(400, { ok: false, error: '未知操作。' })
        } catch (error) {
          if (error instanceof RequestBodyTooLargeError) {
            sendJson(413, { ok: false, error: '请求体过大。' })
            return
          }
          if (error instanceof SyntaxError) {
            sendJson(400, { ok: false, error: '请求格式无效。' })
            return
          }
          ctx.logger.warn('yiban login endpoint failed: %s', error)
          sendJson(503, { ok: false, error: error instanceof Error ? error.message : '请假审批登录服务暂不可用。' })
        }
      },
    })

    /*
     * 请假审批业务。
     *
     * 查询入口，全部 GET：
     *   ?mode=list&pageNum=&pageSize=&…筛选   请假列表
     *   ?mode=detail&id=                      请假详情（含审核历史）
     *   ?mode=dept&parent=                    学院/专业/班级级联
     *   ?mode=status                          审核状态字典
     *   ?mode=attachments&ids=                批量补附件
     *
     * **唯一的写入口**，POST：
     *   ?mode=approve   body: { id, verdict: 'Y'|'N', memo }
     *       单条审核通过 / 退回。「教师撤销」也走它（verdict 传 Y）。
     *
     * 刻意不提供的写操作：批量审核（batchApprove）、删除（delGxqtQingJia）、
     * 修改（editGxqtQingJia）、撤销（chexiaoGxqtQingJia）、附件上传/删除。
     * 它们既没有路由也没有取数函数，从代码层面保证不会被界面误用。
     *
     * 会话过期单独给 code=session-expired，界面据此弹重新登录，
     * 而不是显示成「没有数据」。
     */
    const disposeYibanLeave = registerRouteSafely(ctx, host, 'yiban-leave', {
      kind: 'exact',
      path: yibanLeaveEndpoint,
      handler: async (request, response) => {
        if (!authenticateBusinessRequest(ctx, request, response)) return
        const sendJson = (status: number, body: unknown): void => {
          response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          response.end(JSON.stringify(body))
        }
        const url = new URL(request.url ?? '/', 'http://localhost')
        const mode = url.searchParams.get('mode') ?? 'list'

        /*
         * 审核提交单独一个分支：它是唯一的 POST，body 是 JSON。
         * 必须放在方法校验之前 —— 否则 POST 会被下面的「只允许 GET」挡掉。
         */
        if (mode === 'approve') {
          if (request.method !== 'POST') {
            response.writeHead(405, { allow: 'POST' })
            response.end()
            return
          }
          try {
            let body: Record<string, unknown>
            try {
              body = JSON.parse(await readRequestBody(request)) as Record<string, unknown>
            } catch {
              sendJson(400, { ok: false, error: '审核请求体格式错误。' })
              return
            }
            if (body === null || typeof body !== 'object') {
              sendJson(400, { ok: false, error: '审核请求体格式错误。' })
              return
            }
            /*
             * 支持单条和批量：
             *   `ids: ["id1", "id2"]`  批量
             *   `id: "id1"`            单条（旧调用方兼容）
             *
             * 上游 `dataids` 支持逗号分隔的多条，所以前端勾多少条都行。
             */
            const rawIds = body.ids
            const idsFromArray = Array.isArray(rawIds)
              ? rawIds.filter((item): item is string => typeof item === 'string')
              : []
            const singleId = typeof body.id === 'string' ? body.id : ''
            const ids = (idsFromArray.length > 0 ? idsFromArray : [singleId])
              .map(item => item.trim())
              .filter(item => item !== '')
            const verdict = body.verdict === 'N' ? 'N' : (body.verdict === 'Y' ? 'Y' : '')
            const memo = typeof body.memo === 'string' ? body.memo : ''
            if (ids.length === 0) {
              sendJson(400, { ok: false, error: '缺少请假记录标识。' })
              return
            }
            if (verdict === '') {
              sendJson(400, { ok: false, error: '审核结论必须是 Y 或 N。' })
              return
            }
            // 退回必须写理由：前端已拦一次，这里兜底，避免「无理由退回」
            if (verdict === 'N' && memo.trim() === '') {
              sendJson(400, { ok: false, error: '退回必须填写审核备注。' })
              return
            }
            const result = await submitLeaveApproval({ ids, verdict: verdict as LeaveApprovalVerdict, memo })
            sendJson(200, { ok: true, message: result.message })
          } catch (error) {
            if (error instanceof YibanSessionExpiredError) {
              sendJson(200, { ok: false, code: 'session-expired', error: error.message })
              return
            }
            ctx.logger.warn('yiban leave approve failed: %s', error)
            sendJson(503, { ok: false, error: error instanceof Error ? error.message : '审核提交失败。' })
          }
          return
        }

        if (request.method !== 'GET' && request.method !== 'HEAD') {
          response.writeHead(405, { allow: 'GET' })
          response.end()
          return
        }
        try {
          if (mode === 'dept') {
            const parent = url.searchParams.get('parent') ?? ''
            const options = await fetchDeptOptions(parent === '' ? undefined : parent)
            sendJson(200, { ok: true, options })
            return
          }

          /*
           * 审核状态字典 + 「全部状态」的筛选值。
           *
           * 界面靠它渲染状态下拉、也靠它拼「全部」——
           * 这样学校以后加状态会自动跟上，不用改代码。
           */
          if (mode === 'status') {
            const options = await fetchStatusOptions()
            sendJson(200, { ok: true, options, allValue: allStatusValue(options) })
            return
          }

          /*
           * 「是否出校」映射。
           *
           * 列表接口里没有这个字段，只有学校的 GBI 报表「请假列表」有。
           * 这里返回 { [匹配键]: '校内' | '校外' }，界面拿它去填每一行。
           *
           * 失败给空对象而不是报错：这是附加信息，缺了列表照样能用。
           */
          if (mode === 'outofcampus') {
            const map = await fetchOutOfCampus()
            const values: Record<string, string> = {}
            for (const [key, value] of map) values[key] = value
            sendJson(200, { ok: true, values })
            return
          }

          /*
           * 批量补附件。
           *
           * 界面先拿列表（秒开），再单独请求这个接口把每行的附件数量补上。
           * 参数 ids 是逗号分隔的记录 id；返回 { [id]: LeaveAttachment[] }。
           * 这样翻页不再为附件多等 0.6~0.8s，附件标记稍后浮现。
           */
          if (mode === 'attachments') {
            const raw = url.searchParams.get('ids') ?? ''
            const ids = raw.split(',').map(text => text.trim()).filter(text => text !== '')
            if (ids.length === 0) {
              sendJson(200, { ok: true, attachments: {} })
              return
            }
            const map = await fetchAttachmentsByIds(ids)
            const attachments: Record<string, unknown> = {}
            for (const [id, list] of map) attachments[id] = list
            sendJson(200, { ok: true, attachments })
            return
          }

          if (mode === 'detail') {
            const id = url.searchParams.get('id') ?? ''
            if (id === '') {
              sendJson(400, { ok: false, error: '缺少请假记录标识。' })
              return
            }
            const detail = await fetchLeaveDetail(id)
            sendJson(200, { ok: true, detail })
            return
          }

          if (mode !== 'list') {
            sendJson(400, { ok: false, error: '未知的查询类型。' })
            return
          }

          const filter: LeaveFilter = { ...EMPTY_LEAVE_FILTER }
          for (const key of Object.keys(EMPTY_LEAVE_FILTER) as (keyof LeaveFilter)[]) {
            filter[key] = url.searchParams.get(key) ?? ''
          }
          /*
           * 状态「全部」= 显式列出字典里所有 key。
           *
           * 不能靠「不传 status」表达全部：实测上游不传等价于只查
           * status=5（终审通过），界面写「全部」实际只有一类。
           * 所以界面传空串时，这里补成完整列表。
           */
          if (filter.status === '') {
            filter.status = allStatusValue(await fetchStatusOptions())
          }
          /*
           * 时间窗口必须显式：不传 fifteenDays 上游默认按近 15 天过滤，
           * 空串等于把口径交给上游，行为不可控。
           * 空串时补 Y（只看 15 天内），与界面默认保持一致。
           */
          if (filter.fifteenDays === '') filter.fifteenDays = 'Y'
          const pageNum = Number(url.searchParams.get('pageNum') ?? '1')
          // 默认每页 20 条（与界面默认一致）
          const pageSize = Number(url.searchParams.get('pageSize') ?? '20')
          const result = await fetchLeaveList({
            pageNum: Number.isFinite(pageNum) ? pageNum : 1,
            pageSize: Number.isFinite(pageSize) ? pageSize : 20,
            filter,
          })
          sendJson(200, { ok: true, ...result })
        } catch (error) {
          if (error instanceof YibanSessionExpiredError) {
            sendJson(200, { ok: false, code: 'session-expired', error: error.message })
            return
          }
          if (error instanceof YibanEmptyResultError) {
            // 查询无结果不是错误：给空列表，界面显示空态
            sendJson(200, { ok: true, rows: [], total: 0, pageNum: 1, pageSize: 20, totalPage: 0 })
            return
          }
          ctx.logger.warn('yiban leave endpoint failed: %s', error)
          sendJson(503, { ok: false, error: error instanceof Error ? error.message : '请假审批服务暂不可用。' })
        }
      },
    })

    /*
     * 课表预加载：启动 8 秒后在后台把名册/班级列表/场地列表各预热一次，
     * 让用户点进课表时直接命中缓存。
     *
     * 直接在进程内调 jwSession（不走 HTTP 路由）：路由的认证依赖宿主请求头，
     * 进程内伪造既脆弱又可能被拒；而预热只是灌缓存，内部调用更直接。
     *
     * 失败静默（只记 debug）：用户没请求过这些数据，不该看到错误。
     */
    const disposePreload = scheduleTimetablePreload(ctx, timetableCache, {
      teacherRoster: () => jwSession.teacherTimetable(undefined, {}),
      classList: () => jwSession.classTimetable(undefined, {}),
      roomList: () => jwSession.roomTimetable(undefined, {}),
    })

    return () => {
      disposeDependencyInstaller()
      disposePreload()
      foregroundExplorer.dispose()
      disposeConnectors()
      disposeDependencies()
      disposeExplorer()
      disposePreferences()
      disposeSessionMove()
      disposeYibanLogin()
      disposeYibanLeave()
      disposeAccountTemplate()
      disposeAccountList()
      disposeAccountClasses()
      disposeCertTemplates()
      disposeStudentImportPreview()
      disposeStudentTemplate()
      disposeStudentExportLocal()
      disposePickDirectory()
      disposeSaveFile()
      disposeGradesExport()
      disposeXjbtContinueEdu()
      disposeXjbtCredentials()
      disposeJxjyData()
      disposeDrawingsList()
      disposeDrawingsRaw()
      disposeDrawingsAi()
      disposeDrawingsModels()
      disposeLoginHubCredentials()
      disposeCvaeDicts()
      disposeCvaeStandards()
      disposeCvaeStandard()
      disposeCvaeStandardText()
      disposeCvaeFile()
      disposeCvaePolicies()
      disposeCvaePolicy()
      disposeTalentPlanUpload()
      disposeTalentPlanReview()
      disposeDrawingsUpload()
      disposeDrawingsItem()
      disposeSaveVcf()
      disposeJxjyOverview()
      disposeJxjyLogout()
      disposeJxjyCertificate()
      disposeJxbtInvoices()
      disposeJxbtExams()
      disposeJxbtOpenLearn()
      disposeJxbtInvoiceDownload()
      disposeTeacherImportPreview()
      disposeCertGenerate()
      disposeDormOverview()
      disposeDormCounselors()
      disposeDormMove()
      disposeDormCapacity()
      disposeDormExport()
      disposeImaKbList()
      disposeImaAsk()
      disposeImaAnswer()
      disposeImaWebKb()
      disposeImaWebAsk()
      disposeImaWebBind()
      disposeImaQrStart()
      disposeImaQrStatus()
      for (const session of qrSessions.values()) void session.dispose()
      qrSessions.clear()
      disposeAccountImport()
      disposeAccountChangePassword()
      disposeAccountCreate()
      disposeAccountSetClasses()
      disposeAccountResetPassword()
      disposeAccountDisable()
      disposeXsgStatus()
      disposeXsgLogin()
      disposeXsgLogout()
      disposeTimetablePdf()
      disposeTimetable()
      disposeTimetableTerms()
      disposeJwSession()
      disposeJwCredentials()
      disposeGrades()
      disposeStudentYiban()
      disposeStudentLocal()
      disposeClassTimetable()
      disposeClassCascade()
      disposeRoomTimetable()
      disposeTeacherTimetable()
      disposeLessonDesignSession()
    }
  }, 'michengai-codex-ui: catalogs')
}
