import { execFile } from 'node:child_process'
import { join, isAbsolute } from 'node:path'
import { promisify } from 'node:util'
import type { DirectoryChoice } from '@urm/core/viewer'

export const canPick =
  process.platform === 'win32' &&
  !process.env.CI &&
  !process.env.SSH_CONNECTION &&
  process.env.SESSIONNAME?.toLowerCase() !== 'services'

// A fixed script with no path interpolation. Keep the host console hidden while
// the OS itself owns the interactive dialog. -STA is required by WinForms.
const picker = String.raw`
$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Windows.Forms
if (-not [Environment]::UserInteractive -or [System.Diagnostics.Process]::GetCurrentProcess().SessionId -eq 0) {
  [Console]::Write('{"supported":false}')
  exit
}
[System.Windows.Forms.Application]::EnableVisualStyles()
$dialog = [System.Windows.Forms.FolderBrowserDialog]::new()
try {
  $dialog.Description = "选择 RPG 游戏根目录"
  $dialog.ShowNewFolderButton = $false
  $result = $dialog.ShowDialog()
  $choice = @{ supported = $true }
  if ($result -eq [System.Windows.Forms.DialogResult]::OK) { $choice.dirPath = $dialog.SelectedPath }
  [Console]::Write((ConvertTo-Json -InputObject $choice -Compress))
} finally { $dialog.Dispose() }
`

export async function pickDirectory(): Promise<DirectoryChoice> {
  if (!canPick) return { supported: false }
  try {
    const powershell = join(
      process.env.SystemRoot ?? 'C:\\Windows',
      'System32',
      'WindowsPowerShell',
      'v1.0',
      'powershell.exe',
    )
    const { stdout } = await promisify(execFile)(
      powershell,
      ['-NoProfile', '-NonInteractive', '-STA', '-Command', picker],
      { windowsHide: true, encoding: 'utf8', timeout: 180000, maxBuffer: 128 * 1024 },
    )
    const choice = JSON.parse(stdout.trim())
    if (choice.supported === true && (!choice.dirPath || isAbsolute(choice.dirPath))) return choice
  } catch {
    return { supported: false, error: '无法打开系统选择框，请直接粘贴目录路径。' }
  }
  return { supported: false }
}
