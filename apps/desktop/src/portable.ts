import { randomUUID } from 'node:crypto'
import { mkdirSync, lstatSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs'
import { readFile, realpath, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { dirname, extname, isAbsolute, join, normalize, relative } from 'node:path'
import { inside } from '@urm/core/node'

export function portableDirectory(base: string, fallback: string) {
  const preferred = join(base, 'user-data')
  try {
    mkdirSync(preferred, { recursive: true })
    if (lstatSync(preferred).isSymbolicLink()) return fallback
    // ACLs and read-only media make access(W_OK) unreliable on Windows.
    const probe = join(preferred, '.probe-' + randomUUID())
    writeFileSync(probe, '', { flag: 'wx' })
    unlinkSync(probe)
    return realpathSync(preferred)
  } catch {
    return fallback
  }
}

export async function dropDirectory(value: unknown) {
  if (typeof value !== 'string' || !isAbsolute(value) || /^[\\/]{2}/.test(value) || value.includes('\0'))
    throw new Error('请拖入本机游戏文件夹或游戏程序')
  const input = normalize(value)
  const item = await stat(input)
  // Use the containing directory. Never execute or read bytes from a dropped file.
  if (!item.isDirectory() && !item.isFile()) throw new Error('无法识别此项目')
  const directory = item.isFile() ? dirname(input) : input
  if (dirname(directory) === directory) throw new Error('请选择具体的游戏目录')
  return directory
}

async function atomic(file: string, data: string | Uint8Array) {
  const tmp = file + '.' + randomUUID() + '.tmp'
  try {
    await writeFile(tmp, data, { flag: 'wx', mode: 0o600 })
    await rename(tmp, file)
  } finally {
    await unlink(tmp).catch(() => {})
  }
}

const maxLayout = 4 * 1024 * 1024
export class DesktopStorage {
  private readonly roots = new Set<string>()
  private readonly keys = new Set<string>()
  private pending = Promise.resolve()
  private demoId?: string

  constructor(
    readonly home: string,
    private demo: string,
  ) {}
  activate(root: string, id: string) {
    if (inside(root, this.home)) throw new Error('所选目录包含查看器的用户数据，请选择具体的游戏目录')
    this.roots.add(root)
    this.keys.add(id)
    if (!relative(this.demo, root)) this.demoId = id
  }
  private layoutFile(id: string) {
    if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id) || !this.keys.has(id))
      throw new Error('无效的布局标识')
    return join(this.home, 'layout-' + (id === this.demoId ? 'demo' : id) + '.json')
  }
  private enqueue(action: () => Promise<void>) {
    const next = this.pending.then(action)
    this.pending = next.catch(() => {})
    return next
  }
  flush() {
    return this.pending
  }
  async loadLayout(id: string) {
    const file = this.layoutFile(id)
    await this.pending
    try {
      if (!inside(this.home, await realpath(file)) || (await stat(file)).size > maxLayout)
        throw new Error('布局文件无效')
      const text = await readFile(file, 'utf8')
      // The built-in project moves with the program, unlike external game roots.
      return id === this.demoId ? JSON.stringify({ ...JSON.parse(text), projectId: id }) : text
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw e
    }
  }
  async saveLayout(id: string, text: string) {
    const file = this.layoutFile(id)
    if (typeof text !== 'string' || Buffer.byteLength(text) > maxLayout) throw new Error('布局超过 4 MiB')
    const parsed = JSON.parse(text)
    if (parsed?.version !== 1 || parsed.projectId !== id || !Array.isArray(parsed.maps))
      throw new Error('布局格式不正确')
    return this.enqueue(() => atomic(file, text))
  }
  async savePng(file: string, bytes: Uint8Array) {
    if (!isAbsolute(file) || extname(file).toLowerCase() !== '.png') throw new Error('请使用 .png 文件名')
    return this.enqueue(async () => {
      const parent = await realpath(dirname(file))
      for (const root of this.roots) {
        if (inside(root, parent) || inside(root, file)) throw new Error('游戏目录只读，请保存到游戏文件夹以外')
      }
      await atomic(file, bytes)
    })
  }
}
