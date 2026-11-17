/**
 * 让老师选导出位置。
 *
 * ## 怎么选
 *
 * 浏览器没法直接打开「另存为」对话框选目录 —— 那需要 File System Access API
 * （只有 Chromium 系支持，而且用户得手动授权目录）。
 *
 * 有两条路：
 *
 *   A. `showDirectoryPicker()` —— 原生目录选择器，但要用户手势触发、
 *      且拿到的句柄不能跨刷新保存。**用它就没法让 Host 写盘** ——
 *      只能前端把文件内容写回去。
 *
 *   B. Host 侧调系统对话框（PowerShell 的 FolderBrowserDialog）——
 *      老师看到的是熟悉的 Windows 选目录窗口，选完把路径回给 Host。
 *
 * 这里用 **B**：生成和写盘都在 Host，前端只负责传「写到哪儿」。
 */

import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'

const execFileAsync = promisify(execFile)

/**
 * 弹出系统「选择文件夹」对话框。
 *
 * ## 实现
 *
 * Windows 上用 PowerShell 调 `System.Windows.Forms.FolderBrowserDialog`。
 * 它是最接近原生体验的做法，老师一看就懂。
 *
 * 非 Windows 直接返回空串（调用方退回默认目录）。
 *
 * @param title 对话框标题
 * @returns 选中的目录；取消或失败返回空串
 */
export async function pickDirectory(title = '选择导出位置'): Promise<string> {
  if (process.platform !== 'win32') return ''

  /*
   * PowerShell 脚本。
   *
   * ⚠️ 用 `TopMost` 属性把对话框置顶 —— 否则它会跑到 DSH 窗口后面，
   * 老师以为「点了没反应」。
   */
  const script = [
    'Add-Type -AssemblyName System.Windows.Forms | Out-Null',
    '$dialog = New-Object System.Windows.Forms.FolderBrowserDialog',
    `$dialog.Description = '${title.replace(/'/g, "''")}'`,
    '$dialog.ShowNewFolderButton = $true',
    'if ($env:DSH_PICK_START -and (Test-Path $env:DSH_PICK_START)) {',
    '  $dialog.SelectedPath = $env:DSH_PICK_START',
    '}',
    // 让对话框出现在前台
    '$top = New-Object System.Windows.Forms.Form',
    '$top.TopMost = $true',
    '$top.WindowState = "Minimized"',
    '$top.ShowInTaskbar = $false',
    '$result = $dialog.ShowDialog($top)',
    '$top.Dispose()',
    'if ($result -eq [System.Windows.Forms.DialogResult]::OK) {',
    '  Write-Output $dialog.SelectedPath',
    '}',
  ].join('\n')

  try {
    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      {
        timeout: 120_000,
        // 用 UTF-8 输出，中文路径不会乱码
        encoding: 'utf8',
        env: { ...process.env, DSH_PICK_START: defaultPickStart() },
        windowsHide: true,
      },
    )
    const picked = stdout.trim()
    return picked === '' ? '' : picked
  } catch {
    // 老师取消、或 PowerShell 不可用 —— 都退回默认目录
    return ''
  }
}

/** 对话框的起始目录：优先用「下载」，没有再退到用户目录。 */
function defaultPickStart(): string {
  const home = os.homedir()
  for (const name of ['Downloads', '下载', 'Desktop', '桌面']) {
    const candidate = path.join(home, name)
    try {
      if (fs.statSync(candidate).isDirectory()) return candidate
    } catch {
      // 换下一个
    }
  }
  return home
}
