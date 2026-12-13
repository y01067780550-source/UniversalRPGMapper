import { readFile, readdir, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import type { IEngineAdapter, UnifiedProject, UnifiedMap } from './index.js'
import { enrichMap, includeLandings } from './visuals.js'

export function inside(base: string, file: string) {
  const rel = path.relative(base, file)
  return rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel)
}

// A game is a read-only mount. Both the logical path and the real link target must stay inside.
async function checkedPath(gameDir: string, relativePath: string) {
  if (path.isAbsolute(relativePath) || relativePath.includes(':') || relativePath.includes('\0'))
    throw new Error('需要游戏目录内的相对路径：' + relativePath)
  const target = path.resolve(gameDir, relativePath)
  if (!inside(gameDir, target)) throw new Error('路径越界：' + relativePath)
  const [base, file] = await Promise.all([realpath(gameDir), realpath(target)])
  if (!inside(base, file)) throw new Error('链接目标越界：' + relativePath)
  return file
}
export async function exists(root: string, file: string) {
  try {
    await stat(await checkedPath(root, file))
    return true
  } catch {
    return false
  }
}
export async function readBytes(root: string, file: string) {
  const target = await checkedPath(root, file)
  const info = await stat(target)
  if (!info.isFile() || info.size > 256 * 1024 * 1024) throw new Error('非普通文件或文件超过 256 MiB：' + file)
  return readFile(target)
}
export async function readText(root: string, file: string) {
  return (await readBytes(root, file)).toString('utf8').replace(/^\uFEFF/, '')
}
export async function readJson<T = unknown>(root: string, file: string): Promise<T> {
  return JSON.parse(await readText(root, file))
}
export async function listFiles(root: string, dir = '.', recursive = false): Promise<string[]> {
  const start = await checkedPath(root, dir)
  const result: string[] = []
  async function walk(prefix: string, depth: number) {
    const list = await readdir(path.join(start, prefix), { withFileTypes: true })
    for (const entry of list) {
      const name = prefix + entry.name
      if (entry.isFile()) result.push(name)
      else if (recursive && depth < 32 && entry.isDirectory() && !['node_modules', '.git'].includes(entry.name))
        await walk(name + '/', depth + 1)
    }
  }
  await walk('', 0)
  return result
}

export async function listDirectories(root: string, dir = '.') {
  const entries = await readdir(await checkedPath(root, dir), { withFileTypes: true })
  return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name)
}

export interface AdapterProbe {
  adapter: IEngineAdapter
  matched: boolean
  error?: string
}

export class AdapterRegistry {
  private adapters = new Map<string, IEngineAdapter>()
  register(adapter: IEngineAdapter) {
    if (this.adapters.has(adapter.id)) throw new Error('适配器重复注册：' + adapter.id)
    this.adapters.set(adapter.id, adapter)
    return this
  }
  // A normal open stops at the first match. Diagnostics consume the same
  // sequence to completion, including failures of individual plug-ins.
  async *probe(gameDir: string): AsyncGenerator<AdapterProbe> {
    const root = await realpath(gameDir)
    if (!(await stat(root)).isDirectory()) throw new Error('需要指定游戏根目录')
    for (const adapter of this.adapters.values()) {
      try {
        yield { adapter, matched: await adapter.detect(root) }
      } catch (e) {
        yield { adapter, matched: false, error: e instanceof Error ? e.message : String(e) }
      }
    }
  }
  async detect(gameDir: string) {
    const issues: string[] = []
    for await (const { adapter, matched, error } of this.probe(gameDir)) {
      if (matched) return adapter
      if (error) issues.push(adapter.id + '：' + error)
    }
    throw new Error(['未发现受支持的地图数据。请检查游戏目录或选择支持的工程。', ...issues].join('\n'))
  }
}

export class ProjectSession {
  private constructor(
    readonly root: string,
    readonly adapter: IEngineAdapter,
    readonly project: UnifiedProject,
  ) {}
  static async open(registry: AdapterRegistry, gameDir: string) {
    const root = await realpath(gameDir)
    const adapter = await registry.detect(root)
    return this.fromAdapter(adapter, root)
  }
  static async fromAdapter(adapter: IEngineAdapter, root: string) {
    const maps = await adapter.listMaps(root)
    if (!maps.length) throw new Error('工程中没有可读取的地图')
    const project: UnifiedProject = {
      engine: adapter.id,
      engineLabel: (await adapter.engineLabel?.(root)) ?? adapter.id,
      name: (await adapter.projectName?.(root)) || path.basename(root),
      maps,
      transfers: [],
      warnings: (await adapter.warnings?.(root)) ?? [],
    }
    return new ProjectSession(root, adapter, project)
  }
  async read(id: number): Promise<UnifiedMap> {
    if (!this.project.maps.some((m) => m.id === id)) throw new Error('未知地图 #' + id)
    const map = await this.adapter.parseMap(this.root, id)
    const count = map.width * map.height
    if (
      map.id !== id ||
      !Number.isSafeInteger(count) ||
      count <= 0 ||
      map.passability.length !== count ||
      map.layers.some((layer) => layer.data.length !== count)
    )
      throw new Error('地图编号或网格长度与元数据不一致')
    if (!map.classification) enrichMap(map)
    if (map.contentBounds && this.project.transfers.length) includeLandings([map], this.project.transfers)
    return map
  }
  async scan(visit?: (map: UnifiedMap) => Promise<void>) {
    const issues = new Set(this.project.warnings)
    const transfers: UnifiedProject['transfers'] = []
    const ids = new Set(this.project.maps.map((m) => m.id))
    for (const info of this.project.maps) {
      try {
        const map = await this.read(info.id)
        transfers.push(...map.transfers)
        for (const edge of map.transfers)
          if (!ids.has(edge.targetMapId)) issues.add('#' + info.id + ' 传送目标不存在 #' + edge.targetMapId)
        await visit?.(map)
        for (const message of map.warnings) issues.add('#' + info.id + ' ' + message)
      } catch (e) {
        issues.add('#' + info.id + ' ' + info.name + '：' + String(e))
      }
    }
    this.project.transfers = transfers
    this.project.warnings = [...issues]
    return this.project
  }
  asset(ref: string) {
    return this.adapter.loadTilesetAsset(this.root, ref)
  }
}

// Large containers can exceed the ordinary readBytes limit. Expose only
// bounded range reads and keep the descriptor scoped to a single operation.
export async function withReadOnlyFile<T>(
  root: string,
  file: string,
  use: (size: number, read: (offset: number, length: number) => Promise<Buffer>) => Promise<T>,
): Promise<T> {
  const { open } = await import('node:fs/promises')
  const handle = await open(await checkedPath(root, file), 'r')
  try {
    const info = await handle.stat()
    if (!info.isFile() || !Number.isSafeInteger(info.size)) throw new Error('无效的普通文件：' + file)
    return await use(info.size, async (offset, length) => {
      if (
        !Number.isSafeInteger(offset) ||
        !Number.isSafeInteger(length) ||
        offset < 0 ||
        length < 0 ||
        length > 256 * 1024 * 1024 ||
        offset > info.size - length
      )
        throw new Error('读取范围越界或超过 256 MiB：' + file)
      const result = Buffer.allocUnsafe(length)
      for (let i = 0; i < length;) {
        const { bytesRead } = await handle.read(result, i, length - i, offset + i)
        if (!bytesRead) throw new Error('读取时文件截断：' + file)
        i += bytesRead
      }
      return result
    })
  } finally {
    await handle.close()
  }
}
