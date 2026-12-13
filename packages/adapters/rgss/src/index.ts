import { basename } from 'node:path'
import type { IEngineAdapter, MapInfo, UnifiedMap } from '@urm/core'
import { enrichMap } from '@urm/core'
import { checkFields, natural, object, scanEvents } from '@urm/mv-mz/events'
import { ParallaxAssets } from '@urm/mv-mz/parallax'
import { parseMarshal, decodeText, isTable } from './marshal.js'
import { openVfs } from './rgssArchive.js'
import { Graphics, imageSize } from './graphics.js'
import { vxGrid, xpGrid } from './tiles.js'

const formats = [
  { kind: 'ace', extension: 'rvdata2', archive: '.rgss3a', label: 'RPG Maker VX Ace' },
  { kind: 'vx', extension: 'rvdata', archive: '.rgss2a', label: 'RPG Maker VX' },
  { kind: 'xp', extension: 'rxdata', archive: '.rgssad', label: 'RPG Maker XP' },
] as const
const mapPattern = /^Data\/Map(\d+)\.(rvdata2?|rxdata)$/i
const mapFields =
  '$class width height data events tileset_id display_name note scroll_type disable_dashing ' +
  'autoplay_bgm bgm autoplay_bgs bgs encounter_list encounter_step specify_battleback battleback1_name ' +
  'battleback2_name parallax_name parallax_loop_x parallax_loop_y parallax_sx parallax_sy parallax_show'
type Warn = (message: string) => void
const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '')
const message = (e: unknown) => (e instanceof Error ? e.message : String(e))

// Ruby map IDs and event IDs are keys in a Hash. Some exporters use a sparse Array instead.
function* rows(source: unknown): Generator<[number, Record<string, unknown>]> {
  if (!(source instanceof Map || Array.isArray(source))) return
  for (const [key, value] of source.entries()) {
    if (!object(value)) continue
    const id =
      natural(value.id) && value.id
        ? value.id
        : typeof key === 'string' && /^\d+$/.test(key)
          ? Number(key)
          : key
    if (natural(id) && id) yield [id, value]
  }
}

function events(raw: unknown, mapId: number, width: number, height: number, warn: Warn) {
  if (raw != null && !(raw instanceof Map || Array.isArray(raw))) warn('事件表格式无效，已跳过')
  const list = []
  for (const [id, event] of rows(raw)) {
    checkFields(event, '$class id name note x y pages', 'RGSS 事件', warn)
    const pages = Array.isArray(event.pages)
      ? event.pages.map((page) => {
          if (!object(page)) return page
          const image = object(page.graphic) ? { characterName: page.graphic.character_name } : undefined
          return { image, list: page.list }
        })
      : undefined
    list.push({ id, name: event.name, note: event.note, x: event.x, y: event.y, pages })
  }
  return scanEvents(list, mapId, width, height, warn)
}

async function catalog(root: string) {
  const vfs = await openVfs(root)
  const archiveFor = (suffix: string) => vfs.archives.find((file) => file.toLowerCase().endsWith(suffix))
  const candidates = formats.map((format) => ({
    format,
    hasInfo: vfs.has('Data/MapInfos.' + format.extension),
    archive: archiveFor(format.archive),
    mapFiles: new Map<number, string>(),
  }))
  for (const file of vfs.files) {
    const match = mapPattern.exec(file)
    if (!match) continue
    const id = Number(match[1])
    const candidate = candidates.find((c) => c.format.extension === match[2].toLowerCase())
    if (candidate && natural(id) && id) candidate.mapFiles.set(id, file)
  }
  // A stale database or an unrelated, damaged archive must not hide playable maps.
  // Candidates are already ordered by edition for ties within each evidence tier.
  const selected =
    candidates.find((c) => c.mapFiles.size && c.hasInfo) ??
    candidates.find((c) => c.mapFiles.size) ??
    candidates.find((c) => c.hasInfo) ??
    candidates.find((c) => c.archive)
  if (!selected) return
  const { format, mapFiles } = selected
  const { extension, kind } = format
  const archive = selected.archive ?? (kind === 'vx' ? archiveFor('.rgssad') : undefined)
  const warnings = [...vfs.warnings]
  const warn = (msg: string) => {
    if (warnings.length < 150) warnings.push(msg)
    else if (warnings.length === 150) warnings.push('其余 RGSS 工程告警已省略')
  }
  async function database(name: string): Promise<unknown> {
    const file = 'Data/' + name + '.' + extension
    if (!vfs.has(file)) {
      if (name !== 'System' || kind === 'vx') warn('缺失 ' + file)
      return
    }
    try {
      return parseMarshal(await vfs.read(file))
    } catch (err) {
      warn(file + ' 读取失败：' + message(err))
    }
  }
  const infos = await database('MapInfos')
  const mapsById = new Map<number, MapInfo>()
  const order = new Map<number, number>()
  for (const [id, row] of rows(infos)) {
    if (!mapFiles.has(id)) {
      warn('地图目录中 #' + id + ' 缺少地图文件')
      continue
    }
    mapsById.set(id, {
      id,
      name: text(row.name) || 'Map' + id,
      parentId: natural(row.parent_id) && row.parent_id !== id ? row.parent_id : 0,
    })
    order.set(id, natural(row.order) ? row.order : id)
  }
  for (const [id, path] of mapFiles)
    if (!mapsById.has(id)) {
      if (infos != null) warn('地图 #' + id + ' 未在 MapInfos 中登记，按文件名显示')
      mapsById.set(id, { id, name: path.slice(5, path.lastIndexOf('.')), parentId: 0 })
    }
  const maps = [...mapsById.values()].sort(
    (a, b) => (order.get(a.id) ?? a.id) - (order.get(b.id) ?? b.id) || a.id - b.id,
  )
  const system = await database('System')
  const sets = new Map<number, Record<string, unknown>>()
  if (kind !== 'vx') {
    for (const [id, set] of rows(await database('Tilesets'))) sets.set(id, set)
  }
  let title = object(system) ? text(system.game_title) : ''
  if (!title && vfs.has('Game.ini')) {
    try {
      const bytes = await vfs.read('Game.ini')
      const ini =
        bytes.length >= 2 && bytes.readUInt16LE() === 0xfeff ? bytes.toString('utf16le') : decodeText(bytes)
      title = /^\s*Title[ \t]*=[ \t]*(.*)$/im.exec(ini)?.[1].trim() ?? ''
    } catch (err) {
      warn('Game.ini 读取失败：' + message(err))
    }
  }
  return {
    format,
    archive,
    vfs,
    maps,
    mapsById,
    mapFiles,
    warnings,
    system,
    sets,
    graphics: new Graphics(vfs),
    parallax: new ParallaxAssets(),
    title: title || basename(root),
  }
}

export class RgssAdapter implements IEngineAdapter {
  readonly id = 'rgss'
  private readonly placeholders = new WeakSet<UnifiedMap>()
  isPlaceholder(map: UnifiedMap) {
    return this.placeholders.has(map)
  }
  private current?: { root: string; catalog: ReturnType<typeof catalog> }

  private async open(root: string) {
    if (this.current?.root !== root) this.current = { root, catalog: catalog(root) }
    const db = await this.current.catalog
    if (!db) throw new Error('未找到 RGSS 地图数据库或归档')
    return db
  }
  async detect(gameDir: string) {
    this.current = { root: gameDir, catalog: catalog(gameDir) }
    return !!(await this.current.catalog)
  }
  async listMaps(gameDir: string) {
    const db = await this.open(gameDir)
    if (!db.maps.length)
      throw new Error(
        db.format.label + ' 没有可读取的 MapNNN.' + db.format.extension + ' 地图。' + db.warnings.join('；'),
      )
    return db.maps.map((info) => ({ ...info }))
  }
  async projectName(gameDir: string) {
    return (await this.open(gameDir)).title
  }
  async engineLabel(gameDir: string) {
    return (await this.open(gameDir)).format.label
  }
  async encryptedArchive(gameDir: string): Promise<string | undefined> {
    return (await this.open(gameDir)).archive
  }
  async probeInfo(gameDir: string) {
    const { archive, format, vfs, maps } = await this.open(gameDir)
    const required = ['MapInfos', format.kind === 'vx' ? 'System' : 'Tilesets']
    const missing = required.map((name) => 'Data/' + name + '.' + format.extension).filter((s) => !vfs.has(s))
    if (!maps.length) missing.push('Data/MapNNN.' + format.extension)
    return { missing, detail: archive ? 'RGSSAD 加密归档' : undefined }
  }
  async warnings(gameDir: string) {
    return [...(await this.open(gameDir)).warnings]
  }
  async loadTilesetAsset(gameDir: string, assetRef: string) {
    return (await this.open(gameDir)).graphics.read(assetRef)
  }

  async parseMap(gameDir: string, mapId: number): Promise<UnifiedMap> {
    const db = await this.open(gameDir)
    const info = db.mapsById.get(mapId),
      file = db.mapFiles.get(mapId)
    if (!info || !file) throw new Error('未知 RGSS 地图 #' + mapId)
    const issues = new Set<string>()
    const warn = (msg: string) => {
      if (issues.size < 100) issues.add(msg)
      else if (!issues.has(msg)) issues.add('其余 RGSS 地图告警已省略')
    }
    const source = parseMarshal(await db.vfs.read(file))
    if (!object(source)) throw new Error(file + ' 不是有效的 RGSS 地图')
    checkFields(source, mapFields, 'RGSS 地图', warn)
    const table = isTable(source.data) ? source.data : undefined
    const width = table?.xsize ?? source.width,
      height = table?.ysize ?? source.height
    if (
      !natural(width) ||
      !natural(height) ||
      !width ||
      !height ||
      Math.max(width, height) > 65535 ||
      width * height > 4194304
    )
      throw new Error(file + ' 地图尺寸无效或超过 4194304 格')
    const name = text(source.parallax_name)
    const ref = name && db.graphics.resolve('Parallaxes', name, '远景图', warn)
    const parallax =
      ref &&
      (await db.parallax.resolve(
        ref,
        name,
        source.parallax_loop_x,
        source.parallax_loop_y,
        source.parallax_show,
        (asset) => db.graphics.read(asset),
        warn,
        imageSize,
      ))
    if (!table?.zsize) warn('地图缺少有效的 Table，' + (parallax ? '仅显示远景图' : '使用占位符'))
    else if (width !== source.width || height !== source.height)
      warn('地图声明尺寸与 Table 不一致，按 Table 尺寸解析')
    const data = table?.zsize
      ? table.data
      : parallax
        ? new Int16Array(width * height * 3)
        : new Int16Array(width * height).fill(-1)
    const kind = db.format.kind
    const tilesetId = natural(source.tileset_id) ? source.tileset_id : 1
    const set = kind === 'vx' ? db.system : db.sets.get(tilesetId)
    if (!object(set))
      warn(kind === 'vx' ? 'System 缺失，按默认通行度绘制' : '缺失图块集 #' + tilesetId + '，使用占位符')
    const input = { width, height, data, graphics: db.graphics, set: object(set) ? set : {}, warn }
    const grid = kind === 'xp' ? await xpGrid(input) : vxGrid(input, kind === 'ace', source.scroll_type)
    const { showPictureCount, transferCount, ...marks } = events(source.events, mapId, width, height, warn)
    const map = enrichMap(
      {
        ...info,
        width,
        height,
        tileWidth: 32,
        tileHeight: 32,
        ...grid,
        ...marks,
        ...(parallax ? { parallax } : {}),
        warnings: [...issues],
      },
      showPictureCount,
      transferCount,
    )
    if (!table?.zsize && !parallax) this.placeholders.add(map)
    return map
  }
}
