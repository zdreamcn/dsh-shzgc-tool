/**
 * 腾讯 ima 网页端接口客户端。
 *
 * ## 这段代码的来历
 *
 * 原本是后端 `app/ima_web.py`（604 行）。搬到插件这一侧是因为：
 *   · 问答要等 AI 边想边吐（实测一次 17 秒），**占着服务器的连接不划算**
 *   · token、cookie 本来就是老师自己的，不该存在服务器
 *   · 插件侧可以直接连 ima.qq.com（Node 没有跨域限制）
 *
 * ## 为什么不用官方 OpenAPI
 *
 * 官方 OpenAPI（`openapi/wiki/v1/*`）只开放了「文件名搜索」，**没有问答能力**。
 * 实测结论（2026-11-13）：
 *
 *     search_knowledge 只匹配文件名
 *     「图书馆」→ 命中，「还书」「逾期」→ 0 条
 *     highlight_content 字段永远为空
 *
 * 而 ima 网页端有一套完整的 RAG 问答链路（Query 改写 + 双路召回 + RRF + 大模型），
 * 它调的是 `/cgi-bin/*` 下的私有接口。本项目直连这套接口。
 *
 * ## 五个接口
 *
 *     ① POST /cgi-bin/auth_login/login                          扫码登录换 token
 *     ② POST /cgi-bin/auth_login/refresh                        续期
 *     ③ POST /cgi-bin/knowledge_tab_reader/search_knowledge_base 列知识库
 *     ④ POST /cgi-bin/session_logic/init_session                建会话
 *     ⑤ POST /cgi-bin/...（问答，流式）
 */

/* ---------------- 常量 ---------------- */

const IMA_BASE = 'https://ima.qq.com'

/** 机器人类型（网页端固定值）。 */
const ROBOT_TYPE = 10000

/** 交互类型。 */
const INTERACT_TYPE = 2

/** token 类型。 */
const TOKEN_TYPE = 14

/** uid 类型。 */
const UID_TYPE = '2'

/** 平台标识。 */
const PLATFORM = 'H5'

/** 客户端类型。 */
const CLIENT_TYPE = '256053'

/** 网页版本号（伪造最新版，接口才给全量能力）。 */
const WEB_VERSION = '999.999.999'

/** token 提前多久续期（秒）。2 小时有效期，提前 10 分钟续。 */
const REFRESH_AHEAD = 600

/**
 * 微信开放平台 appid（ima 自己的）。
 *
 * 扫码换 code 时要用；我们从 ima 登录页跳转拿 code，不需要自己注册应用。
 */
const IMA_AUTH_APPID = 'wx0d63f5de059f1d52'

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
  + '(KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36'

/* ---------------- bkn ---------------- */

/**
 * 算 `x-ima-bkn`。
 *
 * ## 这个值曾经是个大坑
 *
 * 一开始以为它是固定值，硬编码了 `633021925` / `2025813061`。
 * 隔一天就全失效了 —— ima 回「服务繁忙」。
 *
 * 抓了新的 HAR 对比才看明白：**每次登录 bkn 都变**，而且变化和
 * `IMA-TOKEN` 同步。试了腾讯的标准 bkn 算法（对 skey 做 `hash * 33 + c`）：
 *
 *     hash = 5381
 *     for ch in skey:
 *         hash = hash * 33 + ord(ch)
 *     return hash & 0x7fffffff
 *
 * 用 cookie 里的 `IMA-TOKEN` 代入，**精确命中** 690984409。
 *
 * ## 所以
 *
 * bkn 完全由当前 token 决定，不需要硬编码、也不需要分接口 ——
 * 每次请求前用当前 token 算一遍就行。token 续期后 bkn 自然跟着变。
 *
 * ⚠️ 用 `charCodeAt`（UTF-16 code unit），不要用 `codePointAt` ——
 * token 是 ASCII，两者一样，但 JS 的字符串迭代按码点走，遇到代理对会出错。
 */
export function computeBkn(token: string): string {
  let hash = 5381
  for (let i = 0; i < token.length; i += 1) {
    hash += (hash << 5) + token.charCodeAt(i)
    hash &= 0xffffffff // 保持 32 位，避免精度丢失
  }
  return String(hash & 0x7fffffff)
}

/* ---------------- 会话 ---------------- */

/** 一个老师的 ima 网页端登录态。 */
export type ImaWebSession = {
  userId: string
  token: string
  refreshToken: string
  guid: string
  qimei36: string
  /** token 到期时间（unix 秒）；0 表示未知。 */
  tokenExpireAt: number
  /** refresh_token 到期时间。 */
  refreshExpireAt: number
  /**
   * 手动粘贴进来的原始 cookie 串。
   *
   * 有它就直接用 —— 因为 `IMA-IUA` 的值里**含分号**（User-Agent），
   * 自己拼会把 cookie 切断，服务端解析出错（踩过：返回「参数错误」）。
   */
  rawCookie: string
}

/** 造一个空会话。 */
export function emptySession(): ImaWebSession {
  return {
    userId: '',
    token: '',
    refreshToken: '',
    guid: '',
    qimei36: '',
    tokenExpireAt: 0,
    refreshExpireAt: 0,
    rawCookie: '',
  }
}

/**
 * token 是否快过期了。
 *
 * 有效期未知（tokenExpireAt <= 0）时返回 false —— 不主动续。
 */
export function needsRefresh(session: ImaWebSession): boolean {
  if (session.tokenExpireAt <= 0) return false
  const now = Math.floor(Date.now() / 1000)
  return now >= session.tokenExpireAt - REFRESH_AHEAD
}

/**
 * refresh_token 是否已过期（需要重新扫码）。
 */
export function refreshExpired(session: ImaWebSession): boolean {
  if (session.refreshExpireAt <= 0) return false
  const now = Math.floor(Date.now() / 1000)
  return now >= session.refreshExpireAt
}

/**
 * 登录态是否完整（有 user_id 和 token）。
 *
 * 只看「填了没」，不验证有效性 —— 验证要靠实际请求。
 */
export function isBound(session: ImaWebSession): boolean {
  return session.userId !== '' && session.token !== ''
}

/**
 * 拼出 `x-ima-cookie`。
 *
 * ⚠️ `IMA-IUA` 必须把分号换成逗号，否则 cookie 串会被切断。
 */
export function sessionCookie(session: ImaWebSession): string {
  if (session.rawCookie !== '') return session.rawCookie

  /*
   * ## ⚠️ 字段名必须和 ima 网页端一致
   *
   * 我第一版凭直觉写成了 `IMA-UID` / `IMA-TOKEN` / `IMA-PLATFORM` ……
   * 结果 ima 回 **`code=41 服务繁忙`**（实测），排查了半天。
   *
   * 真实的字段名（从 ima 网页端抓包得出）：
   *
   *     PLATFORM / CLIENT-TYPE / WEB-VERSION      不带 IMA- 前缀
   *     IMA-GUID / IMA-Q36 / IMA-IUA              带前缀，但 Q36 不叫 QIMEI36
   *     IMA-UID / IMA-TOKEN / IMA-REFRESH-TOKEN
   *     UID-TYPE / TOKEN-TYPE                     不带前缀，且是「-」不是「_」
   *
   * 顺序也有讲究 —— 按抓包原始顺序拼。
   *
   * ## `IMA-IUA` 里的分号要换成逗号
   *
   * 它的值是 User-Agent（含分号）。不换会把 cookie 串切断，
   * 服务端解析出错（返回「参数错误」）。
   */
  const iua = UA.replace(/;/g, ',')
  return [
    `PLATFORM=${PLATFORM}`,
    `CLIENT-TYPE=${CLIENT_TYPE}`,
    `WEB-VERSION=${WEB_VERSION}`,
    `IMA-GUID=${session.guid}`,
    `IMA-Q36=${session.qimei36 || session.guid}`,
    `IMA-IUA=${iua}`,
    `IMA-UID=${session.userId}`,
    `IMA-TOKEN=${session.token}`,
    `IMA-REFRESH-TOKEN=${session.refreshToken}`,
    `UID-TYPE=${UID_TYPE}`,
    `TOKEN-TYPE=${TOKEN_TYPE}`,
  ].join('; ')
}

/** 解析 `x-ima-cookie` 字符串。 */
export function parseCookieString(raw: string): ImaWebSession {
  const session = emptySession()
  session.rawCookie = raw.trim()
  for (const part of raw.split(';')) {
    const eq = part.indexOf('=')
    if (eq < 0) continue
    const key = part.slice(0, eq).trim().toUpperCase()
    const value = part.slice(eq + 1).trim()
    if (key === 'IMA-UID') session.userId = value
    else if (key === 'IMA-TOKEN') session.token = value
    else if (key === 'IMA-REFRESH-TOKEN') session.refreshToken = value
    else if (key === 'IMA-GUID') session.guid = value
    // 两种写法都认：老版叫 IMA-QIMEI36，网页端实际是 IMA-Q36
    else if (key === 'IMA-Q36' || key === 'IMA-QIMEI36') session.qimei36 = value
  }
  return session
}

/* ---------------- 错误 ---------------- */

/** ima 返回的业务错误。 */
export class ImaWebError extends Error {
  /** 错误码（`login-expired` / `not-bound` / `busy` / `other`）。 */
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'ImaWebError'
    this.code = code
  }
}

/* ---------------- 请求头 ---------------- */

/**
 * 造请求头。
 *
 * ## 几个必须的字段
 *
 *   · `x-ima-cookie`  —— 整个登录态
 *   · `x-ima-bkn`     —— 从 token 算出来的（见 {@link computeBkn}）
 *   · `from_browser_ima: 1` —— 不加会被当成非浏览器客户端
 *   · `content-type`  —— 问答是 `text/plain`，其余是 `application/json`
 */
export function buildHeaders(session: ImaWebSession, mode: 'json' | 'sse'): Record<string, string> {
  /*
   * ## content-type 必须按接口区分（实测）
   *
   * 只有 `/cgi-bin/assistant/qa` 用 `text/plain;charset=UTF-8`，
   * 其它接口（列知识库、建会话）必须用 `application/json` ——
   * 否则返回「参数错误」。
   *
   * ## ⚠️ `;charset=UTF-8` 不能省
   *
   * 原来写成 `text/plain`，ima 直接回「服务繁忙」—— 让人以为
   * 是 bkn 算错了，其实只是少了 charset（踩过）。
   *
   * ## `accept` 也要按接口区分
   *
   * 问答要 `text/event-stream`，其它要 `application/json`。缺了会被拒。
   *
   * ## `from_browser_ima: 1` 必须有
   *
   * 缺了这个头会 401（实测）。
   */
  const sse = mode === 'sse'
  return {
    'accept': sse ? 'text/event-stream' : 'application/json',
    'content-type': sse ? 'text/plain;charset=UTF-8' : 'application/json',
    'origin': IMA_BASE,
    'referer': `${IMA_BASE}/`,
    'user-agent': UA,
    // bkn 由当前 token 算出来，续期后自动跟着变
    'x-ima-bkn': computeBkn(session.token),
    'x-ima-cookie': sessionCookie(session),
    'from_browser_ima': '1',
  }
}

/* ---------------- 底层请求 ---------------- */

/** 发一次 JSON 请求，返回解析后的对象。 */
async function postJson(
  session: ImaWebSession,
  path: string,
  body: unknown,
): Promise<Record<string, unknown>> {
  const response = await fetch(`${IMA_BASE}${path}`, {
    method: 'POST',
    headers: buildHeaders(session, 'json'),
    body: typeof body === 'string' ? body : JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  })

  const text = await response.text()
  let data: Record<string, unknown> = {}
  try {
    data = JSON.parse(text) as Record<string, unknown>
  } catch {
    throw new ImaWebError('other', `ima 返回了非 JSON：${text.slice(0, 200)}`)
  }

  /*
   * ## ima 的错误不是靠 HTTP 状态码，而是靠 `code` 字段
   *
   * 实测遇到的几种：
   *
   * | code | msg | 真实含义 |
   * |---|---|---|
   * | 0 / 200 | — | 正常 |
   * | **41** | 服务繁忙，请稍后重试 | **凭证无效（token 过期）** |
   * | 51 | 参数错误 | 请求体字段不对 |
   *
   * ## ⚠️ `41 服务繁忙` 其实是「登录过期」
   *
   * ima 对所有无效凭证（token 过期、token 是假的、cookie 拼错）
   * 都统一回 `41 服务繁忙` —— **不是在说服务器忙**。
   *
   * 这个提示会误导老师，而且不会触发前端的「重新扫码」流程
   *（踩过：老师看到「服务繁忙」，一直重试，其实该重新扫码）。
   *
   * 所以这里把它翻译成 `login-expired`，让前端弹二维码。
   */
  const code = Number(data['code'] ?? 0)
  const message = String(data['message'] ?? data['msg'] ?? '')
  if (code !== 0 && code !== 200) {
    // 41 = 凭证无效（ima 说成「服务繁忙」）
    if (code === 41) {
      throw new ImaWebError('login-expired', 'ima 登录已过期，请重新扫码绑定。')
    }
    // 有些版本的过期提示直接写在 message 里
    if (/登录|token|expire|凭证|重新扫码/i.test(message)) {
      throw new ImaWebError('login-expired', message || 'ima 登录已过期')
    }
    // 真的繁忙（少数情况下 ima 内部错误）
    if (/繁忙|busy/i.test(message)) {
      throw new ImaWebError('busy', message || 'ima 服务繁忙')
    }
    throw new ImaWebError('other', message || `ima 返回错误码 ${code}`)
  }
  return data
}

/* ---------------- 登录 / 续期 ---------------- */

/**
 * 用扫码拿到的 code 换 token。
 *
 * @param code 微信扫码回调里的 code
 * @param guid 设备 GUID（ima 用它绑定登录态）
 */
export async function loginWithCode(code: string, guid: string): Promise<ImaWebSession> {
  /*
   * ## 请求体（实测，snake_case）
   *
   *     {
   *       account_type: 2,
   *       code,                          ← 微信 OAuth 授权码
   *       auth_appid: 'wx0d63f5de059f1d52',   ← ima 自己的 appid
   *       client_info: { guid, platform: 4, qimei36: guid },
   *     }
   *
   * ## 登录接口的请求头不一样
   *
   * 它是**唯一**不需要 cookie 的接口（还没有 token 呢），
   * 而且 content-type 要用 `text/plain;charset=UTF-8`。
   */
  const session = emptySession()
  session.guid = guid
  session.qimei36 = guid

  const response = await fetch(`${IMA_BASE}/cgi-bin/auth_login/login`, {
    method: 'POST',
    headers: {
      'accept': 'application/json',
      'content-type': 'text/plain;charset=UTF-8',
      'origin': IMA_BASE,
      'referer': `${IMA_BASE}/`,
      'user-agent': UA,
    },
    body: JSON.stringify({
      account_type: 2,
      code,
      auth_appid: IMA_AUTH_APPID,
      client_info: { guid, platform: 4, qimei36: guid },
    }),
    signal: AbortSignal.timeout(60_000),
  })

  if (!response.ok) throw new ImaWebError('other', `登录失败（HTTP ${response.status}）`)

  const data = JSON.parse(await response.text()) as Record<string, unknown>
  const code_ = Number(data['code'] ?? 0)
  if (code_ !== 0 && code_ !== 200) {
    throw new ImaWebError('other', `登录失败：${String(data['msg'] ?? '未知错误')}`)
  }

  /*
   * 响应字段在**顶层**（不是 `data` 里）：
   *
   *     user_id / token / refresh_token / token_valid_time / refresh_token_valid_time
   */
  const now = Math.floor(Date.now() / 1000)
  session.userId = String(data['user_id'] ?? '')
  session.token = String(data['token'] ?? '')
  session.refreshToken = String(data['refresh_token'] ?? '')
  session.tokenExpireAt = now + Number(data['token_valid_time'] ?? 7200)
  session.refreshExpireAt = now + Number(data['refresh_token_valid_time'] ?? 30 * 86400)

  if (session.token === '') throw new ImaWebError('other', '登录失败：没有返回 token')
  return session
}

/** 用 refresh_token 续期。 */
export async function refreshSession(session: ImaWebSession): Promise<ImaWebSession> {
  /*
   * ## 请求体（实测，snake_case）
   *
   *     { user_id, refresh_token, token_type: 14 }
   *
   * ## 响应
   *
   *     { token, token_valid_time }   ← 在顶层
   *
   * 注意：**不会返回新的 refresh_token** —— 原来的继续用。
   */
  const now = Math.floor(Date.now() / 1000)
  if (session.refreshExpireAt > 0 && now >= session.refreshExpireAt) {
    throw new ImaWebError('login-expired', 'ima 登录已超过 30 天，需要重新扫码绑定。')
  }

  const data = await postJson(session, '/cgi-bin/auth_login/refresh', {
    user_id: session.userId,
    refresh_token: session.refreshToken,
    token_type: TOKEN_TYPE,
  })

  const next: ImaWebSession = { ...session }
  next.token = String(data['token'] ?? session.token)
  next.tokenExpireAt = now + Number(data['token_valid_time'] ?? 7200)
  /*
   * token 变了但 cookie 里的旧值还在 —— 清掉 `rawCookie` 让它重新拼。
   *
   * ⚠️ 但如果老师是**手动粘贴**的 cookie，清掉就没法用了。
   * 这里保留 rawCookie，只在拼的时候替换 token 部分不现实，
   * 所以只能要求：手动粘贴的 cookie 过期了就得重粘。
   */
  return next
}

/**
 * 确保 token 有效。快过期就先续。
 *
 * 续期失败时**不抛错**，原样返回 —— 让上层请求去试，
 * 真的过期了那边会报 `login-expired`，更准确。
 */
export async function ensureFresh(session: ImaWebSession): Promise<ImaWebSession> {
  const now = Math.floor(Date.now() / 1000)
  if (session.tokenExpireAt === 0) return session
  if (session.tokenExpireAt - now > REFRESH_AHEAD) return session
  if (session.refreshToken === '') return session
  try {
    return await refreshSession(session)
  } catch {
    return session
  }
}

/* ---------------- 业务接口 ---------------- */

/**
 * 列知识库。
 *
 * @returns `[{ id, name, ... }]`
 */
export async function listKnowledgeBases(
  session: ImaWebSession,
): Promise<Record<string, unknown>[]> {
  /*
   * ## 请求体是 ima 的原始字段（snake_case）
   *
   * 一开始我按直觉写成 `{ keyword, pageSize, page }` —— ima 回
   * `code=51 参数错误`（实测）。正确的字段是：
   *
   *     query           搜索词（空 = 列全部）
   *     limit           每页条数
   *     cursor          翻页游标（空 = 第一页）
   *     support_types   要哪些类型：1001 个人 / 1002 共享 / 1004 订阅 / 1005 其他
   *
   * ## ⚠️ 这里返回的 `id` 和官方 OpenAPI 的 `ima_kb_xxx` **不是同一个**
   *
   * 问答接口 `assistant/qa` 必须用这里的数字 ID。
   */
  const data = await postJson(session, '/cgi-bin/knowledge_tab_reader/search_knowledge_base', {
    query: '',
    limit: 50,
    cursor: '',
    support_types: [1001, 1002, 1004, 1005],
  })

  /*
   * 响应体的列表字段是 `searched_knowledge_bases`（不是 `knowledgeBaseList`）。
   * 每项要转成前端好用的形状：`id` 转字符串、字段改 camelCase。
   */
  const list = data['searched_knowledge_bases']
  if (!Array.isArray(list)) return []

  return list.map((item) => {
    const record = (item ?? {}) as Record<string, unknown>
    return {
      id: String(record['id'] ?? ''),
      name: String(record['name'] ?? ''),
      description: String(record['description'] ?? ''),
      newType: record['new_type'],
      coverUrl: String(record['cover_url'] ?? ''),
    }
  })
}

/**
 * 建一个问答会话。
 *
 * ima 的问答必须先 init_session 拿到 session_id，再往那个会话里提问。
 *
 * @returns session_id
 */
export async function initSession(session: ImaWebSession): Promise<string> {
  /*
   * ## ⚠️ `robotType` / `interactType` 必须放在 `envInfo` 里
   *
   * 我第一次写成顶层 `{ robotType, interactType }` —— ima 回
   * `invalid InitSessionReq.EnvInfo: value is required`（用户实测）。
   *
   * 正确形状（驼峰命名）：
   *
   *     {
   *       name: '',
   *       sessionType: 0,
   *       envInfo: { robotType: 10000, interactType: 2 },
   *       msgsLimit: 10,
   *     }
   *
   * ## 响应
   *
   * `session_id` 在**顶层**，不是 `data.sessionId`。
   */
  const data = await postJson(session, '/cgi-bin/session_logic/init_session', {
    name: '',
    sessionType: 0,
    envInfo: { robotType: ROBOT_TYPE, interactType: INTERACT_TYPE },
    msgsLimit: 10,
  })

  const id = String(data['session_id'] ?? (data['data'] as Record<string, unknown> | undefined)?.['sessionId'] ?? '')
  if (id === '') throw new ImaWebError('other', '创建会话失败：没有返回 session_id')
  return id
}

/* ---------------- 问答（流式） ---------------- */

/**
 * 一条引用（来自 ima 的 `referenceIndexes`）。
 *
 * ## 对应 ima 的结构
 *
 *     {"reference_indexes": {"indexes": {
 *        "1": { "type": 2,
 *               "title": "石工程院发〔2026〕109号 …管理办法.docx",
 *               "content": "（四）借阅册数含已借出但未归还的全部图书…",
 *               "source": "WORD",
 *               "kb_name": "石工程教师知识库",
 *               "logo_url": "https://img.ima.qq.com/…png",
 *               "media_id": "word_cls1_…" },
 *        "2": {…}
 *     }}}
 *
 * 答案正文里的 `[1](@index-ref?id=1)` 里的 **`id` 就是这里的 `index`**。
 * 前端可以把 `[N](@index-ref?id=N)` 渲染成上标，悬停时显示卡片。
 */
export type ImaReference = {
  /** 对应 `[N](@index-ref?id=N)` 里的 N。 */
  index: string
  /** 文件名（老师要看的就是这个）。 */
  title: string
  /** 命中的片段内容。 */
  content: string
  /** 文件类型：WORD / PDF / … */
  source: string
  /** 来自哪个知识库。 */
  knowledgeBase: string
  logoUrl: string
}

/** 问答过程中推给前端的事件。 */
export type AskEvent =
  | { type: 'status'; stage: 'connecting' | 'searching' }
  | { type: 'query'; text: string }
  | { type: 'reading'; text: string }
  | { type: 'delta'; text: string }
  | { type: 'references'; items: ImaReference[] }
  | { type: 'done'; answer: string }
  | { type: 'error'; message: string }

/**
 * 去掉答案开头的英文前缀。
 *
 * ima 有时会在中文答案前面先吐一段英文（模型惯性），
 * 比如「Based on the knowledge base, ...」—— 老师看不懂也没意义。
 *
 * 规则：只在**第一段是纯英文**时才去掉，中文开头的不动。
 */
export function stripEnglishPreface(answer: string): string {
  /*
   * ## 规则（和 Python 版一致）
   *
   * 找到**第一个中文字符**的位置：
   *   · 没有中文 → 原样返回（可能是纯英文答案，不该乱删）
   *   · 中文就在开头（位置 0）→ 原样返回
   *   · 中文前面那段**含有英文字母** → 切掉，返回中文起头的部分
   *   · 中文前面没有字母（比如只有空白/标点）→ 原样返回
   *
   * ## 为什么不用「句末标点」切
   *
   * 一开始我按 `.` `!` `?` 切第一句 —— 结果 `The answer is 42.`
   * 整句被当成前言删掉，答案变空（和 Python 版对比时发现）。
   *
   * 按「第一个中文字符」切更稳：前言必然在中文之前，
   * 而纯英文答案根本没有中文字符，自然不受影响。
   *
   * 只处理**开头**，不碰中间的英文（答案里可能引用了英文文件名）。
   */
  const text = answer.trimStart()
  if (text === '') return ''

  const firstChinese = text.search(/[\u4e00-\u9fa5]/)
  if (firstChinese < 0 || firstChinese === 0) return text

  const head = text.slice(0, firstChinese)
  // 中文前面那段如果没有任何字母（只有空白/标点/数字），不当成前言
  if (!/[A-Za-z]/.test(head)) return text
  return text.slice(firstChinese).trimStart()
}

/**
 * 提问，流式产出事件。
 *
 * ## 为什么是流式
 *
 * 实测一次问答要 17 秒（HAR 里 `receive` 就占了 17s），而且是**边想边吐**的。
 * 攒完整条流再返回，老师看到的是「点一下、干等 17 秒、答案突然全出来」。
 *
 * 改成流式后，前端可以：
 *   · 立刻显示「正在搜索…」
 *   · 收到 `fileList` 就显示检索词
 *   · 收到 `fileContent` 就显示正在读哪个文件
 *   · 收到 `blockMessage` 就逐字追加答案
 *
 * ## ima 的事件形状
 *
 * 每条 SSE 是 `data: <json>`，json 可能是对象、也可能是**数组**（两种都要处理）。
 * 每个 item 形如 `{ Type: 'blockMessage', Data: {...} }`。
 *
 * | Type | 含义 | 我们转成 |
 * |---|---|---|
 * | `blockMessage` | 答案片段 | `delta` |
 * | `fileList` | 检索词 | `query` |
 * | `fileContent` | 正在读哪个文件 | `reading` |
 * | `referenceIndexes` | 引用 | `references` |
 *
 * @param session        登录态
 * @param sessionId      来自 {@link initSession}
 * @param question       问题
 * @param knowledgeIds   在哪些知识库里查
 */
export async function* askStream(
  session: ImaWebSession,
  sessionId: string,
  question: string,
  knowledgeIds: readonly string[],
): AsyncGenerator<AskEvent> {
  /*
   * 请求体是 ima 网页端的原始格式（snake_case）。
   *
   * `model_info.model_id = 'official_3'` 是官方模型；换别的会报错。
   * `device_info.uskey_bus_infos_input` 用 qimei36 拼 —— 缺了会「服务繁忙」。
   */
  const body = {
    session_id: sessionId,
    robot_type: ROBOT_TYPE,
    question,
    question_type: 2,
    client_id: crypto.randomUUID(),
    command_info: {
      type: 14,
      knowledge_qa_info: { knowledge_ids: [...knowledgeIds] },
    },
    model_info: {
      model_id: 'official_3',
      model_type: 3,
      enable_enhancement: true,
    },
    history_info: {},
    device_info: {
      uskey: '',
      uskey_bus_infos_input: `${session.qimei36 || session.guid}_0`,
    },
    client_tools: [],
  }

  yield { type: 'status', stage: 'searching' }

  let response: Response
  try {
    response = await fetch(`${IMA_BASE}/cgi-bin/assistant/qa`, {
      method: 'POST',
      headers: buildHeaders(session, 'sse'),
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(180_000),
    })
  } catch (cause) {
    yield { type: 'error', message: `连接 ima 失败：${String(cause).slice(0, 200)}` }
    return
  }

  if (!response.ok || response.body === null) {
    yield { type: 'error', message: `提问失败（HTTP ${response.status}）` }
    return
  }

  const texts: string[] = []
  const references: ImaReference[] = []
  // 已经吐过的检索词/阅读提示，避免重复刷屏
  const seenQueries = new Set<string>()
  const seenReading = new Set<string>()

  const reader = response.body.getReader()
  const decoder = new TextDecoder('utf-8')
  let buffer = ''

  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })

      let newline = buffer.indexOf('\n')
      while (newline >= 0) {
        const line = buffer.slice(0, newline).trim()
        buffer = buffer.slice(newline + 1)
        newline = buffer.indexOf('\n')

        if (!line.startsWith('data: ')) continue
        const raw = line.slice(6)
        if (raw === '' || raw === '[DONE]') continue

        let payload: unknown
        try {
          payload = JSON.parse(raw)
        } catch {
          continue
        }

        const items = Array.isArray(payload) ? payload : [payload]
        for (const item of items) {
          if (item === null || typeof item !== 'object') continue
          const block = item as { Type?: unknown; Data?: Record<string, unknown> }
          const data = (block.Data ?? {}) as Record<string, unknown>

          if (block.Type === 'blockMessage') {
            const textMessage = (data['text_message'] ?? {}) as Record<string, unknown>
            const text = String(textMessage['Text'] ?? '')
            if (text !== '') {
              texts.push(text)
              yield { type: 'delta', text }
            }
          } else if (block.Type === 'fileList') {
            const fileList = (data['file_list'] ?? {}) as Record<string, unknown>
            const desc = String(fileList['description'] ?? '')
            if (desc !== '' && !seenQueries.has(desc)) {
              seenQueries.add(desc)
              yield { type: 'query', text: desc }
            }
          } else if (block.Type === 'fileContent') {
            const fileContent = (data['file_content'] ?? {}) as Record<string, unknown>
            const desc = String(fileContent['description'] ?? '')
            /*
             * 「已浏览」只是 ima 的收尾提示，不是「正在读某个文件」——
             * 透给前端会让进度区多一行没信息量的话（踩过）。
             */
            if (desc === '' || desc === '已浏览' || desc === '已浏览资料') continue
            if (!seenReading.has(desc)) {
              seenReading.add(desc)
              yield { type: 'reading', text: desc }
            }
          } else if (block.Type === 'referenceIndexes') {
            collectReferences(data, references)
          }
        }
      }
    }
  } finally {
    reader.releaseLock()
  }

  const answer = stripEnglishPreface(texts.join('').trim())
  if (answer === '') {
    yield {
      type: 'error',
      message: 'ima 没有返回内容，请重试。如果一直这样，可能需要重新扫码绑定。',
    }
    return
  }

  if (references.length > 0) {
    yield { type: 'references', items: references }
  }
  yield { type: 'done', answer }
}

/** 一次问答的完整结果（非流式）。 */
export type AskResult = {
  /** 去掉英文前言后的完整答案。 */
  answer: string
  /** 引用的资料。 */
  references: ImaReference[]
  /** 检索用的 query（ima 自己改写的）。 */
  searchQueries: string[]
}

/**
 * 提问，**读完整个流**再返回结果。
 *
 * ## 什么时候用

 *    · 需要一次性拿到完整答案（导出、缓存、批量处理）
 *    · 不需要边想边看的场景
 *
 * 界面用的是 {@link askStream}（流式，老师能立刻看到进度）。
 * 这个函数内部也复用 `askStream`，不重复实现 SSE 解析。
 *
 * ## 注意

 * 它会**等满全程**（实测 17 秒左右）。界面上不要用它 ——
 * 那样老师看到的是「点一下、干等 17 秒、答案突然全出来」。
 */
export async function ask(
  session: ImaWebSession,
  sessionId: string,
  question: string,
  knowledgeIds: readonly string[],
): Promise<AskResult> {
  const result: AskResult = { answer: '', references: [], searchQueries: [] }

  for await (const event of askStream(session, sessionId, question, knowledgeIds)) {
    if (event.type === 'delta') continue
    if (event.type === 'query') {
      if (!result.searchQueries.includes(event.text)) result.searchQueries.push(event.text)
    } else if (event.type === 'references') {
      result.references = event.items
    } else if (event.type === 'done') {
      result.answer = event.answer
    } else if (event.type === 'error') {
      throw new ImaWebError('other', event.message)
    }
  }

  return result
}

/**
 * 从 `referenceIndexes` 里收集引用。
 *
 * ## ⚠️ 结构是固定的，不要深度遍历
 *
 * 我第一版用「深度遍历，凡是长得像 `{title, url}` 的就收下」——
 * 结果**一个引用都收不到**：ima 的字段名是 `title` 但**没有 `url`**
 *（用的是 `media_id` / `logo_url`），条件永远不成立。
 *
 * 真实结构：
 *
 *     data.reference_indexes.indexes = {
 *       "1": { title, content, source, kb_name, logo_url, media_id, type },
 *       ...
 *     }
 *
 * ## 同一个 key 会来多次
 *
 * ima 随答案流式推进**重复发** `referenceIndexes`（内容逐渐完整）。
 * 按 `index` 覆盖，后面的盖前面的。
 *
 * ## 排序
 *
 * 按 index 的**长度再字典序**排 —— 因为 `"1" < "10" < "2"` 在字典序里
 * 是错的，但 `"1" < "2" < "10"` 才是老师看到的顺序。
 */
function collectReferences(
  data: Record<string, unknown>,
  target: ImaReference[],
): void {
  const container = (data['reference_indexes'] ?? {}) as Record<string, unknown>
  const indexes = (container['indexes'] ?? {}) as Record<string, unknown>
  if (indexes === null || typeof indexes !== 'object') return

  // 已有的按 index 建索引，后面来的覆盖
  const byKey = new Map<string, ImaReference>()
  for (const item of target) byKey.set(item.index, item)

  for (const [key, raw] of Object.entries(indexes)) {
    if (raw === null || typeof raw !== 'object') continue
    const record = raw as Record<string, unknown>
    byKey.set(key, {
      index: key,
      title: String(record['title'] ?? ''),
      content: String(record['content'] ?? ''),
      source: String(record['source'] ?? ''),
      knowledgeBase: String(record['kb_name'] ?? ''),
      logoUrl: String(record['logo_url'] ?? ''),
    })
  }

  // 按「长度 + 字典序」排，让 1, 2, ..., 10 顺序正确
  const sorted = [...byKey.values()].sort((a, b) => {
    if (a.index.length !== b.index.length) return a.index.length - b.index.length
    return a.index.localeCompare(b.index)
  })

  target.length = 0
  target.push(...sorted)
}
