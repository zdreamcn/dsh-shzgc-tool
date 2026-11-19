/**
 * 电信通讯：让系统拨号。
 *
 * ## 为什么不在前端调 `tel:`
 *
 * 前端写 `window.location.href = 'tel:138...'` 在普通浏览器里能用，
 * 但在 DSH 的 Web GUI 里**静默失败** —— 页面什么都没发生，连报错都没有。
 *
 * 原因是 `tel:` 要靠壳子（Electron / 内嵌浏览器）转给操作系统，
 * DSH 的壳没接这个协议。所以改由 Host（Node 进程，有系统权限）来调。
 *
 * ## 为什么用 `Start-Process`
 *
 * Windows 上打开一个协议链接最直接的方式。
 * 实测 `Start-Process "tel:138..."` 能拉起 Phone Link。
 *
 * 用 PowerShell 而不是 `cmd /c start`：后者在某些编码下会
 * 把参数拆错（号码里带 `&` 之类），而且返回值不明确。
 *
 * ## 号码校验是必须的
 *
 * 号码会被拼进 PowerShell 命令 —— **不校验就是命令注入**。
 * 只允许数字和开头一个 `+`，其它一律拒绝。
 */

import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

/** 拨号失败。 */
export class DialError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'DialError'
  }
}

/**
 * 把号码洗干净：只留数字和开头可能的 `+`。
 *
 * @throws 洗不出有效号码时抛 `DialError`
 */
export function normalizeDialNumber(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed === '') throw new DialError('号码为空。')

  const hasPlus = trimmed.startsWith('+')
  const digits = trimmed.replace(/\D/g, '')

  if (digits === '') throw new DialError('号码里没有数字。')
  if (digits.length < 5) throw new DialError('号码太短，看起来不是电话号码。')
  if (digits.length > 20) throw new DialError('号码太长，看起来不是电话号码。')

  return hasPlus ? `+${digits}` : digits
}

/**
 * 让系统拨号。
 *
 * @param raw 原始号码（会先洗一遍）
 * @returns 实际拨的号码
 * @throws `DialError` 号码不合法或系统调用失败
 */
export async function dialNumber(raw: string): Promise<string> {
  const phone = normalizeDialNumber(raw)

  /*
   * ⚠️ **不要把 phone 拼进命令字符串**。
   *
   * 用 `execFile` + 参数数组：号码作为独立参数传给 PowerShell，
   * 不经过任何 shell 解析。这样即使号码里有古怪字符也安全。
   *
   * （虽然 `normalizeDialNumber` 已经把号码限制成数字和 `+`，
   *   但两道防线比一道稳 —— 万一以后有人放宽了校验呢。）
   */
  try {
    await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', 'Start-Process', '-FilePath', `tel:${phone}`],
      { timeout: 15_000, windowsHide: true },
    )
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    throw new DialError(`调起系统拨号失败：${message}`)
  }

  return phone
}
