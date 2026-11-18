/**
 * 继续教育平台的账号密码（存本机）。
 *
 * ## 存在哪
 *
 * `~/.dsh/profiles/desktop/.dsh-jxjy-credentials.json`
 *
 * 和教务凭据（`.dsh-jw-credentials.json`）同一个目录、同样的做法。
 *
 * ## 是明文吗
 *
 * 是。教务那边也是 —— 因为要自动登录必须能还原密码，
 * 加密了就得再存密钥，等于没加密。
 *
 * 之所以可以接受：文件在本机、文件名带点前缀（不易被误删）、
 * 和浏览器保存密码是同一个信任级别。
 */

import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'

/** 凭据文件名。 */
export const XJBT_CREDENTIALS_FILE = '.dsh-jxjy-credentials.json'

/** 存下来的账号密码。 */
export type XjbtCredentials = {
  account: string
  password: string
}

/** 落盘的格式。 */
type Stored = {
  version: 1
  account: string
  password: string
  updatedAt: string
}

/** 读凭据。没有或读坏了返回 undefined。 */
export async function readXjbtCredentials(
  profileDir: string,
): Promise<XjbtCredentials | undefined> {
  const file = path.join(profileDir, XJBT_CREDENTIALS_FILE)
  try {
    const text = await fsp.readFile(file, 'utf8')
    const data = JSON.parse(text) as Partial<Stored>
    if (data.version !== 1) return undefined
    const account = typeof data.account === 'string' ? data.account.trim() : ''
    const password = typeof data.password === 'string' ? data.password : ''
    if (account === '' || password === '') return undefined
    return { account, password }
  } catch {
    return undefined
  }
}

/** 存凭据。 */
export async function writeXjbtCredentials(
  profileDir: string,
  credentials: XjbtCredentials,
): Promise<void> {
  await fsp.mkdir(profileDir, { recursive: true })
  const file = path.join(profileDir, XJBT_CREDENTIALS_FILE)
  const stored: Stored = {
    version: 1,
    account: credentials.account,
    password: credentials.password,
    updatedAt: new Date().toISOString(),
  }
  await fsp.writeFile(file, JSON.stringify(stored, null, 2), 'utf8')
}

/** 清掉凭据。 */
export async function clearXjbtCredentials(profileDir: string): Promise<void> {
  const file = path.join(profileDir, XJBT_CREDENTIALS_FILE)
  try {
    await fsp.unlink(file)
  } catch {
    // 本来就没有
  }
}

/** 有没有存过（同步版，给启动流程判断用）。 */
export function hasXjbtCredentials(profileDir: string): boolean {
  return fs.existsSync(path.join(profileDir, XJBT_CREDENTIALS_FILE))
}
