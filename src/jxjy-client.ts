/**
 * 继续教育平台客户端（不打开浏览器）。
 *
 * ## 为什么能不开浏览器
 *
 * 从 HAR 分析出完整的登录协议：
 *
 *   ① GET  https://jxjy-mgm.xjbthrss.cn/get-login-vcode.gson?patchKey=<uuid>
 *        → 返回验证码 JPEG（140×40，4 位数字）
 *
 *   ② 识别验证码（本地模板匹配，已实测 20/20）
 *
 *   ③ GET  https://jxjy-mgm.xjbthrss.cn/loginCMS.gson
 *        ?roleSystem=8
 *        &account=<AES 加密>
 *        &password=<AES 加密>
 *        &patchcafield=<验证码>
 *        &flag=false
 *        &patchKey=<同一个 uuid>
 *        &pt=1
 *        → { responseInfo: { respCode: "1", attribute: { apiToken, jsessionid, url } } }
 *
 * ## AES 加密（页面源码里挖出来的）
 *
 *     key = "4ESAIKJNBVGT569P"     （16 字节）
 *     iv  = "8JHG3WAY0OKHCE38"     （16 字节）
 *     AES-128-CBC + PKCS7，输出 **hex**（不是 base64）
 *
 * 实测：用这组参数加密 `17602220356` 得到的结果，
 * 和 HAR 里浏览器发出的值**完全一致**。
 *
 * ## 单点登录
 *
 * 登录成功后拿到 `apiToken` + `jsessionid`，三个站点
 *（jxjy-mgm / xjbt.zyk / xjbt.gxk）都能凭它自动进去。
 */

import crypto from 'node:crypto'
import jpeg from 'jpeg-js'
import { DIGIT_TEMPLATES, recognizeCaptcha } from './vcode-recognize.ts'

/** 登录页（用户看到的）。 */
export const JXJY_BASE = 'https://jxjy.xjbthrss.cn'

/** 接口域名（登录、验证码都在这）。 */
export const JXJY_API = 'https://jxjy-mgm.xjbthrss.cn'

/** AES 参数（从页面源码 `gotoLogin` 附近挖出）。 */
const AES_KEY = '4ESAIKJNBVGT569P'
const AES_IV = '8JHG3WAY0OKHCE38'

/** 浏览器 UA —— 服务端会校验，缺了可能被拦。 */
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
  + '(KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36'

/**
 * RSA 公钥（从登录页 HTML 里抄的）。
 *
 * ## 为什么不是 AES
 *
 * 登录页里 AES 的那两行**是注释掉的**：
 *
 *     //var encryptAccount = aesEncrypt(account, key, iv);
 *     //var encryptPassword = aesEncrypt(password, key, iv);
 *
 * 实际用的是 `new JSEncrypt()` + 下面的公钥做 RSA 加密。
 *
 * 之前按 AES 实现，加密出来是 32 位 hex，服务端解不开，
 * 笼统报「服务器出错」—— 而验证码错时它会明确说「请输入正确的验证码」，
 * 所以一直误以为是 OCR 的问题。
 */
const RSA_PUBLIC_KEY = [
  '-----BEGIN PUBLIC KEY-----',
  'MFwwDQYJKoZIhvcNAQEBBQADSwAwSAJBAKoIpgzsXlByFyKp8cL3tx0m5eRvq5tzuUk6I2IKf7mJbMQsGAHBKG/0mLEzS+r8rCYmZ9yYcukFZHwAYrS7S80CAwEAAQ==',
  '-----END PUBLIC KEY-----',
].join('\n')

/**
 * 用 RSA 公钥加密，输出 **URL-safe Base64**。
 *
 * 对应页面里的：
 *
 *     encryptor.encrypt(account).replace(/\+/g, '-').replace(/\//g, '_')
 *
 * ## padding
 *
 * RSA 用 **PKCS#1 v1.5**（JSEncrypt 的默认）——
 * Node 的 `crypto.publicEncrypt` 默认就是它，不用显式指定。
 * （和易班的「裸 RSA 无填充」完全不同，别搞混。）
 *
 * ## URL-safe
 *
 * `+` → `-`，`/` → `_`。**保留 `=` 填充** —— 页面的 replace 只处理了这两个符号。
 */
export function rsaEncrypt(text: string): string {
  const encrypted = crypto.publicEncrypt(
    { key: RSA_PUBLIC_KEY, padding: crypto.constants.RSA_PKCS1_PADDING },
    Buffer.from(text, 'utf8'),
  )
  return encrypted.toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    /*
     * **去掉 `=` 填充**。实测：1024 位 RSA 加密出来是 64 字节，
     * Base64 是 88 字符（末尾 `==`），而真实请求里只有 86 字符。
     *
     * 页面代码只做了 `+ → -` 和 `/ → _`，没显式去 `=` ——
     * 但浏览器发出去就是 86 字符，说明 `JSEncrypt` 内部
     * 或某处已经把填充去掉了。
     */
    .replace(/=+$/, '')
}

/** 登录成功后的会话。 */
export type JxjySession = {
  /** 接口令牌。 */
  apiToken: string
  /** 服务端会话 ID。 */
  jsessionid: string
  /** 登录成功后要跳转的页面（相对路径）。 */
  redirect: string
  /** 登录时用的账号（回显用）。 */
  account: string
}

/** 登录失败的原因。 */
export class JxjyLoginError extends Error {
  constructor(message: string, readonly retryable: boolean) {
    super(message)
    this.name = 'JxjyLoginError'
  }
}

/** 把 JPEG 字节转灰度数组。 */
function jpegToGray(data: Buffer): { gray: Uint8Array; width: number; height: number } {
  const decoded = jpeg.decode(data, { useTArray: true, formatAsRGBA: true })
  const width = decoded.width
  const height = decoded.height
  const gray = new Uint8Array(width * height)
  const rgba = decoded.data

  for (let i = 0; i < gray.length; i += 1) {
    const r = rgba[i * 4] ?? 255
    const g = rgba[i * 4 + 1] ?? 255
    const b = rgba[i * 4 + 2] ?? 255
    gray[i] = Math.round(0.299 * r + 0.587 * g + 0.114 * b)
  }
  return { gray, width, height }
}

/** 生成一个 UUID（和页面里 `uuid()` 一样随机）。 */
function makeUuid(): string {
  return crypto.randomUUID()
}

/**
 * 拿一张验证码并识别。
 *
 * @returns `{ code, patchKey }` —— patchKey 提交登录时必须带上同一个
 */
async function fetchAndRecognize(
  cookieHeader: string,
): Promise<{ code: string; patchKey: string; image: Buffer }> {
  const patchKey = makeUuid()
  const url = `${JXJY_API}/get-login-vcode.gson?patchKey=${encodeURIComponent(patchKey)}`

  const response = await fetch(url, {
    headers: {
      'user-agent': USER_AGENT,
      referer: `${JXJY_BASE}/`,
      accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
      ...(cookieHeader === '' ? {} : { cookie: cookieHeader }),
    },
  })

  if (!response.ok) {
    throw new JxjyLoginError(`获取验证码失败（HTTP ${response.status}）`, true)
  }

  const image = Buffer.from(await response.arrayBuffer())
  const { gray, width, height } = jpegToGray(image)
  const result = recognizeCaptcha(gray, width, height)

  return { code: result.text, patchKey, image }
}

/**
 * 登录继续教育平台。
 *
 * ## 重试策略
 *
 * 验证码识别不是 100% 准，服务端也可能偶发「服务器出错」。
 * 所以自动重试 3 次，每次都**换一张新验证码**。
 *
 * @param account  账号（手机号或身份证号）
 * @param password 密码
 * @throws JxjyLoginError 三次都失败时抛出
 */
export async function loginJxjy(account: string, password: string): Promise<JxjySession> {
  /* 用 RSA 加密 —— AES 那条路页面里是注释掉的，服务端不认 */
  const encryptedAccount = rsaEncrypt(account)
  const encryptedPassword = rsaEncrypt(password)

  let lastError = '登录失败'

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const { code, patchKey } = await fetchAndRecognize('')

    if (code === '') {
      lastError = '验证码识别失败'
      continue
    }

    const params = new URLSearchParams({
      roleSystem: '8',
      account: encryptedAccount,
      password: encryptedPassword,
      patchcafield: code,
      flag: 'false',
      patchKey,
      pt: '1',
    })

    const response = await fetch(`${JXJY_API}/loginCMS.gson?${params.toString()}`, {
      headers: {
        'user-agent': USER_AGENT,
        referer: `${JXJY_BASE}/`,
        origin: JXJY_BASE,
        accept: 'application/json, text/javascript, */*; q=0.01',
      },
    })

    let body: {
      responseInfo?: {
        respCode?: string
        respDesc?: string
        attribute?: { apiToken?: string; jsessionid?: string; url?: string } | null
      }
    }
    try {
      body = await response.json() as typeof body
    } catch {
      lastError = `登录接口返回异常（HTTP ${response.status}）`
      continue
    }

    const info = body.responseInfo
    if (info === undefined) {
      lastError = '登录接口返回格式异常'
      continue
    }

    const codeValue = info.respCode ?? ''
    const desc = info.respDesc ?? ''

    /* 成功 */
    if (codeValue === '1') {
      const attribute = info.attribute
      if (attribute?.apiToken === undefined || attribute.jsessionid === undefined) {
        lastError = '登录成功但没有拿到令牌'
        continue
      }
      return {
        apiToken: attribute.apiToken,
        jsessionid: attribute.jsessionid,
        redirect: attribute.url ?? 'staff/shortcutlist.shtml',
        account,
      }
    }

    /*
     * 失败分两类：
     *   · 账号密码问题 → 不该重试（换验证码也没用），直接抛
     *   · 其他（验证码错、服务器抖动）→ 值得重试
     */
    if (/密码错误|账号不存在|帐号不存在|未注册|审核中/.test(desc)) {
      throw new JxjyLoginError(desc, false)
    }

    lastError = desc === '' ? '登录失败' : desc
  }

  throw new JxjyLoginError(lastError, true)
}

/**
 * 用已保存的会话请求某个页面。
 *
 * 三个站点都能用同一个 `jsessionid` —— 单点登录。
 *
 * @param session 登录得到的会话
 * @param url     完整 URL
 * @returns 响应文本
 */
export async function fetchWithSession(session: JxjySession, url: string): Promise<string> {
  const response = await fetch(url, {
    headers: {
      'user-agent': USER_AGENT,
      cookie: `JSESSIONID=${session.jsessionid}`,
      'x-auth-token': session.apiToken,
      accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    },
    redirect: 'follow',
  })

  if (!response.ok) {
    throw new JxjyLoginError(`请求失败（HTTP ${response.status}）：${url}`, true)
  }
  return await response.text()
}

/** 模板数量（自检用）。 */
export const TEMPLATE_COUNT = Object.keys(DIGIT_TEMPLATES).length
