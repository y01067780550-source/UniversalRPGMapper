import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { mkdir, readFile, realpath, rename, stat, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { RecentProject } from '@urm/core/viewer'
import { inside } from '@urm/core/node'

const config = process.platform === 'win32' ? process.env.LOCALAPPDATA : process.env.XDG_CONFIG_HOME
const defaultFile = path.join(
  config || path.join(homedir(), '.config'),
  'UniversalRPGMapper',
  'recent-projects.json',
)
export const sameDirectory = (a: string, b: string) => path.relative(a, b) === ''

function isRecent(item: unknown): item is RecentProject {
  if (!item || typeof item !== 'object') return false
  const entry = item as RecentProject
  return (
    [entry.title, entry.engineLabel, entry.dirPath, entry.lastOpenedAt].every((v) => typeof v === 'string') &&
    path.isAbsolute(entry.dirPath) &&
    Number.isFinite(Date.parse(entry.lastOpenedAt))
  )
}

// Only this fixed application file is writable. The directory is never derived
// from a request body. Check existing junctions before creating a subdirectory.
export class RecentProjects {
  private readonly sources = new Set<string>()
  private entries: RecentProject[] = []
  warning?: string
  constructor(private readonly file = defaultFile) {}
  protect(root: string) {
    this.sources.add(root)
  }
  async read() {
    try {
      if ((await stat(this.file)).size > 1024 * 1024) throw new Error('记录过大')
      const raw: unknown = JSON.parse(await readFile(this.file, 'utf8'))
      if (!Array.isArray(raw)) throw new Error('列表无效')
      this.entries = raw.filter(isRecent).slice(0, 10)
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT')
        this.warning = '最近记录读取失败，可直接输入游戏目录。'
    }
    return this.entries
  }
  get projects() {
    return this.entries
  }
  async update(dirPath: string, entry?: RecentProject) {
    const next = this.entries.filter((e) => !sameDirectory(e.dirPath, dirPath))
    if (entry) next.unshift(entry)
    this.entries = next.slice(0, 10)
    this.warning = undefined
    const folder = path.dirname(this.file)
    const tmp = this.file + '.' + randomUUID() + '.tmp'
    let written = false
    try {
      let ancestor = folder
      for (;;) {
        try {
          await stat(ancestor)
          break
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== 'ENOENT' || path.dirname(ancestor) === ancestor) throw e
          ancestor = path.dirname(ancestor)
        }
      }
      const check = (actual: string) => {
        for (const root of this.sources)
          if (inside(root, actual) || inside(root, folder)) throw new Error('游戏目录只读')
      }
      check(path.resolve(await realpath(ancestor), path.relative(ancestor, folder)))
      await mkdir(folder, { recursive: true })
      check(await realpath(folder))
      await writeFile(tmp, JSON.stringify(this.entries, null, 2), { flag: 'wx', mode: 0o600 })
      written = true
      await rename(tmp, this.file)
    } catch {
      this.warning = '最近记录无法写入配置目录，本次更改仅在当前服务有效。'
      if (written) await unlink(tmp).catch(() => {})
    }
  }
}
