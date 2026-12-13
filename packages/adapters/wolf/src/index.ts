import { basename } from 'node:path'
import type { IEngineAdapter, UnifiedMap } from '@urm/core'
import { openVfs } from './archive.js'
import { explain } from './binary.js'
import { catalog, isTexture } from './database.js'
import { readMap } from './map.js'
import { grid } from './tiles.js'

async function inspect(root: string) {
  const vfs = await openVfs(root)
  const files = vfs.files.filter((p) => /^Data\/.+\.mps$/i.test(p))
  if (
    !files.length &&
    !vfs.archives.length &&
    !vfs.has('Data/BasicData/TileSetData.dat') &&
    !vfs.has('Data/TileSetData.dat')
  )
    return
  return catalog(vfs, files)
}

export class WolfAdapter implements IEngineAdapter {
  readonly id = 'wolf'
  private readonly placeholders = new WeakSet<UnifiedMap>()
  private current?: { root: string; project: ReturnType<typeof inspect> }

  async detect(root: string) {
    this.current = { root, project: inspect(root) }
    return !!(await this.current.project)
  }
  private async open(root: string) {
    if (this.current?.root !== root) this.current = { root, project: inspect(root) }
    const project = await this.current.project
    if (!project) throw new Error('未发现 WOLF RPG Editor 工程')
    return project
  }
  async engineLabel(_root: string) {
    return 'WOLF RPG Editor'
  }
  async projectName(root: string) {
    return (await this.open(root)).title || basename(root)
  }
  async encryptedArchive(root: string): Promise<string | undefined> {
    return (await this.open(root)).vfs.archives[0]
  }
  async probeInfo(root: string) {
    const { vfs, maps } = await this.open(root)
    const missing: string[] = []
    if (!vfs.has('Data/BasicData/TileSetData.dat') && !vfs.has('Data/TileSetData.dat'))
      missing.push('Data/BasicData/TileSetData.dat')
    if (!maps.size) missing.push('Data/MapData/*.mps')
    const formats = new Set(vfs.indexed.map((i) => 'v' + i.version + (i.encrypted ? ' 标准加密' : ' 无密钥')))
    return { missing, detail: formats.size ? 'DXArchive ' + [...formats].join('、') : undefined }
  }
  async warnings(root: string) {
    return [...(await this.open(root)).warnings]
  }
  isPlaceholder(map: UnifiedMap) {
    return this.placeholders.has(map)
  }

  async listMaps(root: string) {
    const { maps, warnings } = await this.open(root)
    if (!maps.size) throw new Error('WOLF 未找到可读取的 Data/MapData/*.mps。' + warnings.join('；'))
    return [...maps.values()]
      .map(({ id, name, parentId }) => ({ id, name, parentId }))
      .sort((a, b) => a.id - b.id)
  }
  async loadTilesetAsset(root: string, ref: string) {
    if (!isTexture(ref)) throw new Error('WOLF 图块引用无效')
    return (await this.open(root)).vfs.read(ref)
  }
  async parseMap(root: string, mapId: number): Promise<UnifiedMap> {
    const { maps, vfs, sets, size, ids } = await this.open(root)
    const entry = maps.get(mapId)
    if (!entry) throw new Error('未知 WOLF 地图 #' + mapId)
    const { file, ...info } = entry
    const issues = new Set<string>()
    const warn = (text: string) => {
      if (issues.size < 100) issues.add(text.slice(0, 512))
      else if (issues.size === 100) issues.add('其余 WOLF 地图告警已省略')
    }
    const header = { ...info, tileWidth: size, tileHeight: size }
    try {
      const source = readMap(await vfs.read(file), mapId, ids, warn)
      const { width, height, events, transfers } = source
      const geometry = grid(source, size, sets[source.set], vfs, warn)
      return { ...header, width, height, events, transfers, ...geometry, warnings: [...issues] }
    } catch (err) {
      const map: UnifiedMap = {
        ...header,
        width: 1,
        height: 1,
        events: [],
        transfers: [],
        layers: [{ kind: 'ground', data: [1] }],
        tiles: {},
        passability: [15],
        warnings: [file + ' 解析失败，显示占位符：' + explain(err), ...issues],
      }
      this.placeholders.add(map)
      return map
    }
  }
}
