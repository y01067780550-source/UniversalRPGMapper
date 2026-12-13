import { posix } from 'node:path'
import type { IEngineAdapter, Layer, MapEvent, MapInfo, UnifiedMap } from '@urm/core'
import { listFiles, readBytes } from '@urm/core/node'
import { decodeGids, documentAt, entries, int, num, OtherDocument, props, type Entry } from './format.js'
import { blockage, imagePath, isFalse, isTrue, reason, tileResolver, type Warn } from './tiles.js'

type Bounds = { left: number; top: number; width: number; height: number }
type Descriptor = { info: MapInfo; path: string; bounds: Bounds; error?: string }
type Catalog = { maps: Descriptor[]; warnings: string[] }
type FlatLayer = { node: Entry; dx: number; dy: number; opacity: number }

const MAX_CELLS = 4_194_304
// Outside the unsigned GID range. A positive ID without a definition triggers the core placeholder.
const MISSING = 0x100000000

function flatten(doc: Entry, tw: number, th: number, warn: Warn): FlatLayer[] {
  const all: FlatLayer[] = []
  function visit(node: Entry, x: number, y: number, alpha: number, depth: number) {
    if (depth > 64) {
      warn('图层嵌套超过 64 层，已跳过')
      return
    }
    for (const layer of entries(node.layers)) {
      // Some Tiled projects hide gameplay-only object layers from the artwork.
      // Preserve only named metadata collections, never paint a hidden tile layer.
      const metadata = layer.type === 'objectgroup' && /^(doors|chests)$/i.test(String(layer.name))
      if (isFalse(layer.visible) && !metadata) continue
      const image = layer.type === 'imagelayer'
      const dx = x + num(layer.offsetx) + num(layer.x) * (image ? 1 : tw)
      const dy = y + num(layer.offsety) + num(layer.y) * (image ? 1 : th)
      const opacity = alpha * Math.max(0, Math.min(1, num(layer.opacity, 1)))
      if (
        layer.tintcolor ||
        (layer.mode && layer.mode !== 'normal') ||
        (layer.blendmode && layer.blendmode !== 'normal')
      ) {
        warn(`图层 ${String(layer.name)} 的着色或混合模式已简化为普通叠加`)
      }
      if (layer.type === 'group') visit(layer, dx, dy, opacity, depth + 1)
      else all.push({ node: layer, dx, dy, opacity })
    }
  }
  visit(doc, 0, 0, 1, 0)
  return all
}

function dimensions(doc: Entry): Bounds {
  const width = int(doc.width),
    height = int(doc.height)
  if (!isTrue(doc.infinite) && width > 0 && height > 0) return { left: 0, top: 0, width, height }
  let left = Infinity,
    top = Infinity,
    right = -Infinity,
    bottom = -Infinity
  for (const { node } of flatten(doc, 1, 1, () => {})) {
    for (const chunk of entries(node.chunks)) {
      const x = int(chunk.x),
        y = int(chunk.y)
      left = Math.min(left, x)
      top = Math.min(top, y)
      right = Math.max(right, x + int(chunk.width))
      bottom = Math.max(bottom, y + int(chunk.height))
    }
  }
  return Number.isFinite(left)
    ? { left, top, width: right - left, height: bottom - top }
    : { left: 0, top: 0, width, height }
}

async function mapsIn(root: string): Promise<string[]> {
  return (await listFiles(root, '.', true))
    .filter((name) => /\.(tmj|tmx)$/i.test(name))
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
}

async function catalog(root: string): Promise<Catalog> {
  const maps: Descriptor[] = [],
    warnings: string[] = []
  const used = new Set<number>()
  for (const path of await mapsIn(root)) {
    const name = posix.parse(path).name
    const info: MapInfo = { id: 0, name, parentId: 0 }
    const desc: Descriptor = { path, info, bounds: { left: 0, top: 0, width: 1, height: 1 } }
    try {
      const doc = await documentAt(root, path, 'map')
      const p = props(doc)
      const suggested = int(/^(?:map)?(\d+)$/i.exec(name)?.[1])
      const requested = int(p.mapid, suggested)
      if (requested > 0 && !used.has(requested)) {
        info.id = requested
        used.add(requested)
      } else if (requested || p.mapid != null) {
        warnings.push(`${path} 地图编号无效或重复，已自动分配`)
      }
      info.name = String(p.name || doc.name || name)
      info.parentId = Math.max(0, int(p.parentid))
      desc.bounds = dimensions(doc)
    } catch (err) {
      if (err instanceof OtherDocument) continue
      desc.error = reason(err)
      warnings.push(`${path} 解析失败：${desc.error}`)
    }
    maps.push(desc)
  }
  let next = 1
  for (const { info } of maps)
    if (!info.id) {
      while (used.has(next)) next++
      info.id = next++
    }
  return { maps, warnings }
}

function placeholder(desc: Descriptor, reason: string): UnifiedMap {
  return {
    ...desc.info,
    tileWidth: 32,
    tileHeight: 32,
    width: 1,
    height: 1,
    layers: [{ kind: 'ground', data: [MISSING] }],
    tiles: {},
    passability: [15],
    events: [],
    transfers: [],
    warnings: [`${desc.path} 无法绘制，显示占位图：${reason}`],
  }
}

function addObjects(map: UnifiedMap, layer: FlatLayer, bounds: Bounds, all: Descriptor[], warn: Warn) {
  const { tileWidth: tw, tileHeight: th } = map
  const group = String(layer.node.name).toLowerCase()
  const kinds: Record<string, MapEvent['kind']> = {
    npc: 'npc',
    chest: 'chest',
    trigger: 'trigger',
    transfer: 'transfer',
    portal: 'transfer',
  }
  for (const obj of entries(layer.node.objects)) {
    if (isFalse(obj.visible)) continue
    if (obj.template) warn(`对象 ${String(obj.id)} 的外部模板未展开`)
    const p = props(obj, warn)
    const type = String(obj.class || obj.type || p.type || p.kind || '').toLowerCase()
    const door =
      group === 'doors' &&
      p.x != null &&
      p.y != null &&
      p.targetmapid == null &&
      ['', 'door', 'portal', 'transfer'].includes(type)
    if (door) {
      p.targetmapid = map.id
      p.targetx = p.x
      p.targety = p.y
      warn('doors 对象层的 x/y 属性按同图传送格坐标解释')
    }
    const kind =
      p.targetmapid != null
        ? 'transfer'
        : Object.hasOwn(kinds, type)
          ? kinds[type]
          : !type && group === 'chests'
            ? 'chest'
            : 'other'
    const realX = (num(obj.x) + layer.dx) / tw - bounds.left
    // Tiled tile objects are anchored at the bottom left. Rectangles and points use top left.
    const realY = (num(obj.y) + layer.dy - (obj.gid ? num(obj.height, th) : 0)) / th - bounds.top
    const x = Math.floor(realX),
      y = Math.floor(realY)
    const id = int(obj.id, map.events.length + 1)
    if (x < 0 || y < 0 || x >= map.width || y >= map.height) {
      warn(`对象 ${id} 锚点超出地图边界，已跳过`)
      continue
    }
    const mask = blockage(p) || (['collision', 'blocked', 'solid'].includes(type) ? 15 : 0)
    if (mask) {
      const right = Math.min(map.width, Math.max(x + 1, Math.ceil(realX + num(obj.width) / tw)))
      const bottom = Math.min(map.height, Math.max(y + 1, Math.ceil(realY + num(obj.height) / th)))
      for (let j = y; j < bottom; j++)
        for (let i = x; i < right; i++) map.passability[j * map.width + i] |= mask
      if (kind === 'other' && !obj.name) continue
    }
    const fallback = door ? '门 ' + id : kind === 'chest' ? '宝箱 ' + id : '#' + id
    map.events.push({ id, x, y, name: String(obj.name || obj.class || obj.type || fallback), kind })
    if (kind === 'transfer') {
      const targetMapId = int(p.targetmapid),
        tx = int(p.targetx, NaN),
        ty = int(p.targety, NaN)
      if (targetMapId <= 0 || !Number.isFinite(tx) || !Number.isFinite(ty)) {
        warn(`传送对象 ${id} 缺少有效的 targetMapId / targetX / targetY`)
        continue
      }
      const target = all.find((d) => d.info.id === targetMapId)?.bounds
      const targetX = tx - (target?.left ?? 0),
        targetY = ty - (target?.top ?? 0)
      if (!target) warn(`传送对象 ${id} 指向未找到的地图 ${targetMapId}`)
      if (targetX < 0 || targetY < 0 || (target && (targetX >= target.width || targetY >= target.height))) {
        warn(`传送对象 ${id} 的目标坐标越界，已跳过`)
        continue
      }
      map.transfers.push({ sourceMapId: map.id, sourceX: x, sourceY: y, targetMapId, targetX, targetY })
    }
  }
}

async function buildMap(root: string, desc: Descriptor, all: Descriptor[]): Promise<UnifiedMap> {
  const doc = await documentAt(root, desc.path, 'map')
  if (doc.orientation && doc.orientation !== 'orthogonal')
    throw new Error(`暂不支持 ${String(doc.orientation)} 投影`)
  const { left, top, width, height } = desc.bounds
  const tileWidth = int(doc.tilewidth),
    tileHeight = int(doc.tileheight),
    cells = width * height
  if (
    Math.min(width, height, tileWidth, tileHeight) < 1 ||
    cells > MAX_CELLS ||
    Math.max(tileWidth, tileHeight) > 4096
  ) {
    throw new Error('地图尺寸无效或超出单图限制')
  }
  const map: UnifiedMap = {
    ...desc.info,
    width,
    height,
    tileWidth,
    tileHeight,
    tiles: {},
    passability: Array(cells).fill(0),
    warnings: [],
    events: [],
    transfers: [],
    layers: [],
  }
  const warnings = new Set<string>()
  const warn: Warn = (msg) => warnings.add(warnings.size < 150 ? msg : '其余重复或过多的警告已省略')
  props(doc, warn)
  if (doc.renderorder && doc.renderorder !== 'right-down') warn('非默认瓦片绘制顺序已按从左到右、从上到下简化')
  const resolveTile = await tileResolver(root, desc.path, doc, tileWidth, tileHeight, warn)
  for (const layer of flatten(doc, tileWidth, tileHeight, warn)) {
    const { node, dx, dy, opacity } = layer
    const name = String(node.name ?? node.id ?? '')
    if (node.type === 'objectgroup') {
      addObjects(map, layer, desc.bounds, all, warn)
      continue
    }
    if ((map.layers.length + 1) * cells > MAX_CELLS * 4) {
      warn('图层总格数过大，已跳过超出限制的图层')
      continue
    }
    const p = props(node, warn)
    const requested = String(p.layerkind ?? p.kind ?? name).toLowerCase()
    const kind =
      requested === 'ground' || requested === 'upper' || requested === 'auto'
        ? requested
        : map.layers.length
          ? 'upper'
          : 'ground'
    const out: Layer = { name, kind, opacity, offsetX: dx, offsetY: dy, data: Array(cells).fill(0) }
    if (node.type === 'imagelayer') {
      try {
        const asset = imagePath(desc.path, node.image)
        let w = int(node.imagewidth),
          h = int(node.imageheight)
        if (!w || !h) {
          const img = await readBytes(root, asset)
          if (img.length >= 24 && img.readUInt32BE(0) === 0x89504e47) {
            w = img.readUInt32BE(16)
            h = img.readUInt32BE(20)
          } else throw new Error('缺少图像尺寸')
        }
        const id = MISSING + 1 + map.layers.length
        const part = { asset, sx: 0, sy: 0, sw: w, sh: h, dw: w, dh: h, dx: 0, dy: 0 }
        map.tiles[id] = { frames: [{ duration: 1000, parts: [part] }] }
        out.data[0] = id
        out.offsetX = dx - left * tileWidth
        out.offsetY = dy - top * tileHeight
        if (isTrue(node.repeatx) || isTrue(node.repeaty)) warn(`图片层 ${name} 不支持重复平铺`)
      } catch (err) {
        warn(`图片层 ${name} 加载失败：${reason(err)}`)
        out.data[0] = MISSING
      }
      map.layers.push(out)
      continue
    }
    if (node.type !== 'tilelayer') {
      warn(`跳过未知图层 ${name} (${String(node.type)})`)
      continue
    }
    const chunks = entries(node.chunks)
    const layerMask = blockage(p)
    for (const chunk of chunks.length ? chunks : [node]) {
      const x0 = (chunks.length ? int(chunk.x) : 0) - left
      const y0 = (chunks.length ? int(chunk.y) : 0) - top
      const w = int(chunk.width, width),
        h = int(chunk.height, height)
      if (w < 1 || h < 1 || w * h > MAX_CELLS) {
        warn(`图层 ${name} 分块尺寸无效`)
        continue
      }
      let gids: ReturnType<typeof decodeGids> = []
      try {
        gids = decodeGids(node, chunk.data, w * h)
        if (gids.length !== w * h) warn(`图层 ${name} 数量异常，应有 ${w * h} 格，实际 ${gids.length} 格`)
      } catch (err) {
        warn(`图层 ${name} 解码失败，使用占位符：${reason(err)}`)
      }
      for (let i = 0; i < w * h; i++) {
        const x = x0 + (i % w),
          y = y0 + Math.floor(i / w)
        if (x < 0 || y < 0 || x >= width || y >= height) continue
        const index = y * width + x
        const raw = int(gids[i], NaN)
        if (!Number.isFinite(raw) || raw < -0x80000000 || raw > 0xffffffff) {
          if (i < gids.length) warn(`图层 ${name} 存在非法 GID`)
          out.data[index] = MISSING
          continue
        }
        const gid = raw >>> 0
        if (!(gid & 0x0fffffff)) continue
        const { tile, mask } = resolveTile(gid)
        if (tile) map.tiles[gid] = tile
        out.data[index] = gid
        const cx = x + Math.round(dx / tileWidth),
          cy = y + Math.round(dy / tileHeight)
        if (cx >= 0 && cy >= 0 && cx < width && cy < height)
          map.passability[cy * width + cx] |= mask | layerMask
      }
    }
    map.layers.push(out)
  }
  if (!map.layers.length) map.layers.push({ kind: 'ground', data: Array(cells).fill(0) })
  map.warnings = [...warnings].map((w) => `${desc.path} · ${w}`)
  return map
}

/** One instance describes a read-only snapshot of each project opened in this session. */
export class TiledAdapter implements IEngineAdapter {
  readonly id = 'tiled'
  private readonly placeholders = new WeakSet<UnifiedMap>()
  isPlaceholder(map: UnifiedMap) {
    return this.placeholders.has(map)
  }
  async engineLabel() {
    return 'Tiled'
  }
  private readonly catalogs = new Map<string, Promise<Catalog>>()

  private get(root: string): Promise<Catalog> {
    let result = this.catalogs.get(root)
    if (!result) {
      result = catalog(root)
      this.catalogs.set(root, result)
    }
    return result
  }
  async detect(gameDir: string): Promise<boolean> {
    try {
      return (await this.get(gameDir)).maps.length > 0
    } catch {
      return false
    }
  }
  async listMaps(gameDir: string): Promise<MapInfo[]> {
    return (await this.get(gameDir)).maps.map((m) => ({ ...m.info }))
  }
  async warnings(gameDir: string): Promise<string[]> {
    return [...(await this.get(gameDir)).warnings]
  }
  async parseMap(gameDir: string, mapId: number): Promise<UnifiedMap> {
    const { maps } = await this.get(gameDir)
    const desc = maps.find((m) => m.info.id === mapId)
    if (!desc) throw new Error(`未找到 Tiled 地图 ${mapId}`)
    const failed = (error: string) => {
      const map = placeholder(desc, error)
      this.placeholders.add(map)
      return map
    }
    if (desc.error) return failed(desc.error)
    try {
      return await buildMap(gameDir, desc, maps)
    } catch (err) {
      return failed(reason(err))
    }
  }
  async loadTilesetAsset(gameDir: string, assetRef: string): Promise<Uint8Array> {
    return readBytes(gameDir, imagePath('', assetRef))
  }
}
