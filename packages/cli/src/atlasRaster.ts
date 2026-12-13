import { createHash } from 'node:crypto'
import { createCanvas, loadImage, type Image, type SKRSContext2D } from '@napi-rs/canvas'
import {
  artRegion,
  includeLandings,
  drawMap,
  drawSprite,
  visibleSprites,
  frameAt,
  PARALLAX_LIMITS,
  type AtlasMap,
  type UnifiedMap,
} from '@urm/core'
import type { ProjectSession } from '@urm/core/node'

const MiB = 1024 * 1024
const TILE = 512
const MAX_TEXTURE_BYTES = 96 * MiB
const MAX_ACTIVE = 2
const MAX_WAITING = 64

export class AtlasError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

/** Limit both bytes and item count. Concurrent readers of a key share the same producer. */
class MemoryCache<K, V> {
  private readonly entries = new Map<K, { value: V; bytes: number }>()
  private readonly pending = new Map<K, Promise<V>>()
  private used = 0

  constructor(
    private readonly budget: number,
    private readonly limit: number,
  ) {}

  get(key: K, load: () => Promise<{ value: V; bytes: number }>): Promise<V> {
    const existing = this.entries.get(key)
    if (existing) {
      this.entries.delete(key)
      this.entries.set(key, existing)
      return Promise.resolve(existing.value)
    }
    const shared = this.pending.get(key)
    if (shared) return shared
    const fresh = load()
      .then((entry) => {
        if (entry.bytes <= this.budget) {
          while (this.entries.size >= this.limit || this.used + entry.bytes > this.budget) {
            const [oldest, item] = this.entries.entries().next().value!
            this.entries.delete(oldest)
            this.used -= item.bytes
          }
          this.entries.set(key, entry)
          this.used += entry.bytes
        }
        return entry.value
      })
      .finally(() => this.pending.delete(key))
    this.pending.set(key, fresh)
    return fresh
  }
}

type Texture = { image: Image; bytes: number } | { warning: string }
type RasterOptions = { sprites?: boolean; trim?: boolean }
type Raster = { png: Buffer; warnings: string[] }
type Region = { x: number; y: number; width: number; height: number }

function dimensions(map: UnifiedMap): AtlasMap {
  const { id, name, parentId, width, height, tileWidth, tileHeight } = map
  if (
    ![width, height, tileWidth, tileHeight, width * tileWidth, height * tileHeight].every(
      (n) => Number.isSafeInteger(n) && n > 0,
    )
  )
    throw new Error('地图像素尺寸无效')
  return {
    id,
    name,
    parentId,
    width,
    height,
    tileWidth,
    tileHeight,
    ...(map.classification && { classification: map.classification }),
    ...(map.stats && { stats: map.stats }),
    ...(map.contentBounds && { contentBounds: { ...map.contentBounds } }),
    ...(map.parallax && { hasParallax: true }),
  }
}

// Estimate JS grid storage without making a second, serialized copy of a large map.
function gridBytes(map: UnifiedMap) {
  let size = 4096 + 8 * map.width * map.height * (1 + map.layers.length)
  size += 320 * (map.transfers.length + map.warnings.length)
  for (const event of map.events)
    size += 320 + (event.graphic ? 192 + 2 * (event.graphic.assetRef?.length ?? 0) : 0)
  for (const tile of Object.values(map.tiles)) {
    size += 192
    for (const frame of tile.frames) size += 128 + frame.parts.length * 192
  }
  return size
}

// Match drawMap's overhang margin. A large sprite can extend into a slice even if
// the tile containing its anchor lies outside it. Atlas mode always shows time 0.
function texturesFor(map: UnifiedMap, view: Region, time: number) {
  const refs = new Set<string>()
  const { width, height, tileWidth: w, tileHeight: h } = map
  const full =
    view.width === width * w &&
    view.height === height * h &&
    !map.events.some((e) => e.graphic?.kind === 'tile')
  let padX = 0,
    padY = 0
  for (const tile of Object.values(map.tiles)) {
    for (const p of frameAt(tile, time)?.parts ?? []) {
      if (full) refs.add(p.asset)
      else {
        padX = Math.max(padX, -p.dx, p.dx + p.dw - w)
        padY = Math.max(padY, -p.dy, p.dy + p.dh - h)
      }
    }
  }
  if (full) return refs
  const ids = new Set<number>()
  for (const layer of map.layers) {
    if (layer.kind === 'shadow') continue
    const x = view.x - (layer.offsetX ?? 0),
      y = view.y - (layer.offsetY ?? 0)
    const left = Math.max(0, Math.floor((x - padX) / w)),
      right = Math.min(width, Math.ceil((x + view.width + padX) / w))
    const top = Math.max(0, Math.floor((y - padY) / h)),
      bottom = Math.min(height, Math.ceil((y + view.height + padY) / h))
    for (let row = top; row < bottom; row++) {
      for (let col = left; col < right; col++) ids.add(layer.data[row * width + col])
    }
  }
  for (const id of ids) {
    const tile = map.tiles[id]
    if (tile) for (const p of frameAt(tile, time)?.parts ?? []) refs.add(p.asset)
  }
  return refs
}

// Shared by offline PNG bands and atlas slices. Never pin every character
// sheet on a map; keep dimensions separately for subsequent viewport tests.
export class MapRenderer {
  private readonly images = new MemoryCache<string, Texture>(MAX_TEXTURE_BYTES, 256)
  private readonly sizes = new Map<string, { width: number; height: number }>()
  constructor(private readonly session: ProjectSession) {}
  private issue(error: unknown) {
    return (error instanceof Error ? error.message : String(error))
      .replaceAll(this.session.root, '.')
      .slice(0, 500)
  }

  private texture(asset: string, background = false) {
    // An oversized decoded background is shared by concurrent requests, then
    // released. MemoryCache only retains entries that fit its byte budget.
    const key = (background ? 'bg:' : 'tex:') + asset
    return this.images.get(key, async () => {
      try {
        const data = await this.session.asset(asset)
        const raw = Buffer.from(data.buffer, data.byteOffset, data.byteLength)
        if (raw.length > (background ? PARALLAX_LIMITS.maxBytes : MAX_TEXTURE_BYTES))
          throw new Error(background ? '远景图文件超过 96 MiB' : '单张纹理超出内存预算')
        const checkSize = (width: number, height: number) => {
          if (!width || !height) throw new Error('纹理尺寸无效')
          if (background) {
            if (Math.max(width, height) > PARALLAX_LIMITS.maxSide || width * height > PARALLAX_LIMITS.maxPixels)
              throw new Error('远景图尺寸超限')
          } else if (width * height * 4 > MAX_TEXTURE_BYTES) throw new Error('单张纹理超出内存预算')
        }
        if (raw.length >= 24 && raw.readUInt32BE(0) === 0x89504e47)
          checkSize(raw.readUInt32BE(16), raw.readUInt32BE(20))
        const image = await loadImage(raw)
        checkSize(image.width, image.height)
        const bytes = raw.length + image.width * image.height * 4
        if (!background && bytes > MAX_TEXTURE_BYTES) throw new Error('纹理尺寸无效或过大')
        if (this.sizes.size >= 8192) this.sizes.clear()
        this.sizes.set(asset, { width: image.width, height: image.height })
        return { value: { image, bytes }, bytes }
      } catch (error) {
        const warning = asset + '：' + this.issue(error)
        return { value: { warning }, bytes: warning.length * 2 + 128 }
      }
    })
  }

  async draw(
    ctx: SKRSContext2D,
    map: UnifiedMap,
    viewport: Region,
    time: number,
    sprites: boolean,
    warnings: Set<string>,
  ) {
    const warn = (s: string) => {
      if (warnings.size < 160) warnings.add(s)
    }
    const events = sprites ? visibleSprites(map, viewport, this.sizes) : []
    const refs = texturesFor(map, viewport, time)
    for (const { graphic: g } of events) {
      if (g.kind !== 'tile' || !g.tileId) continue
      const tile = map.tiles[g.tileId]
      if (tile) for (const p of frameAt(tile, time)?.parts ?? []) refs.add(p.asset)
    }
    const images = new Map<string, Image>()
    let remaining = MAX_TEXTURE_BYTES
    for (const asset of refs) {
      const resource = await this.texture(asset)
      if ('warning' in resource) warn(resource.warning)
      else {
        remaining -= resource.bytes
        if (remaining < 0) {
          warn('单图纹理超过内存预算，未加载部分显示占位符')
          break
        }
        images.set(asset, resource.image)
      }
    }
    // A full-map parallax is one independently bounded texture. A large
    // background should never cause ordinary ground textures to disappear.
    const bg = map.parallax?.assetRef
    if (bg && !images.has(bg)) {
      const resource = await this.texture(bg, true)
      if ('warning' in resource) warn(resource.warning)
      else images.set(bg, resource.image)
    }
    for (const issue of drawMap<Image>(ctx, map, images, { time, viewport, sprites: false })) warn(issue)
    if (!events.length) return
    if (bg && !refs.has(bg)) images.delete(bg)
    ctx.save()
    ctx.globalAlpha = 1
    ctx.imageSmoothingEnabled = false
    try {
      for (const e of events) {
        const ref = e.graphic.kind === 'character' ? e.graphic.assetRef : undefined
        const borrowed = ref && !images.has(ref) ? ref : undefined
        if (borrowed) {
          const resource = await this.texture(borrowed)
          if ('warning' in resource) {
            warn(resource.warning)
            continue
          }
          images.set(borrowed, resource.image)
        }
        drawSprite<Image>(ctx, map, e, images, time, warn)
        if (borrowed) images.delete(borrowed)
      }
    } finally {
      ctx.restore()
    }
  }
}

/** A session owns its own caches. The index never retains the IR created by the scan. */
export class AtlasRaster {
  readonly manifest: { projectId: string; maps: AtlasMap[] }
  private readonly byId: Map<number, AtlasMap>
  private readonly grids = new MemoryCache<number, UnifiedMap>(32 * MiB, 8)
  private readonly renderer: MapRenderer
  private readonly rasters = new MemoryCache<string, Raster>(48 * MiB, 1536)
  private readonly queue: (() => void)[] = []
  private active = 0

  static async open(session: ProjectSession, requireReadable = false) {
    const scanned = new Map<number, AtlasMap>()
    let readable = false
    let firstFailure: string | undefined
    await session.scan(async (map) => {
      scanned.set(map.id, dimensions(map))
      if (!session.adapter.isPlaceholder?.(map)) readable = true
      else firstFailure ??= map.warnings[0]
    })
    if (requireReadable && !readable)
      throw new Error('没有可解析的地图。' + (firstFailure ?? session.project.warnings[0] ?? ''))
    return new AtlasRaster(session, scanned)
  }

  private constructor(
    private readonly session: ProjectSession,
    scanned: Map<number, AtlasMap>,
  ) {
    const projectId = createHash('sha256')
      .update(session.project.engine)
      .update('\0')
      .update(session.root)
      .digest('hex')
    const maps = session.project.maps.map(
      (info) => scanned.get(info.id) ?? { ...info, width: 1, height: 1, tileWidth: 32, tileHeight: 32 },
    )
    includeLandings(maps, session.project.transfers)
    this.renderer = new MapRenderer(session)
    this.manifest = { projectId, maps }
    this.byId = new Map(maps.map((m) => [m.id, m]))
  }

  private lookup(id: number) {
    const info = this.byId.get(id)
    if (!info) throw new AtlasError(404, '地图不存在')
    return info
  }

  thumbnail(id: number, size: number, options: RasterOptions = {}) {
    if (![128, 384, 1024].includes(size)) throw new AtlasError(400, '缩略图长边仅支持 128、384 或 1024')
    const map = this.lookup(id)
    const region = artRegion(map, !!options.trim)
    const { width: w, height: h } = region
    const scale = Math.min(1, size / Math.max(w, h))
    const width = Math.max(1, Math.round(w * scale)),
      height = Math.max(1, Math.round(h * scale))
    return this.request(map, region, width, height, options)
  }

  tile(id: number, x: number, y: number, options: RasterOptions = {}) {
    if (![x, y].every((n) => Number.isSafeInteger(n) && n >= 0))
      throw new AtlasError(400, '切片索引必须为非负整数')
    const map = this.lookup(id)
    const region = artRegion(map, !!options.trim)
    const width = Math.min(TILE, region.width - x * TILE)
    const height = Math.min(TILE, region.height - y * TILE)
    if (width <= 0 || height <= 0) throw new AtlasError(404, '切片超出地图边界')
    return this.request(
      map,
      { x: region.x + x * TILE, y: region.y + y * TILE, width, height },
      width,
      height,
      options,
    )
  }

  private request(
    map: AtlasMap,
    region: Region,
    width: number,
    height: number,
    options: RasterOptions,
  ): Promise<Raster> {
    const sprites = options.sprites !== false
    const key = [
      map.id,
      +sprites,
      options.trim ? 1 : 0,
      region.x,
      region.y,
      region.width,
      region.height,
      width,
      height,
    ].join('/')
    return this.rasters.get(key, async () => {
      if (this.active >= MAX_ACTIVE) {
        if (this.queue.length >= MAX_WAITING) throw new AtlasError(429, '绘图队列已满，请稍后重试')
        await new Promise<void>((resolve) => this.queue.push(resolve))
      } else this.active++
      try {
        const value = await this.render(map, region, width, height, sprites)
        const bytes = value.png.byteLength + 128 + value.warnings.reduce((n, w) => n + 2 * w.length, 0)
        return { value, bytes }
      } finally {
        // Hand the current slot directly to the oldest waiter.
        const next = this.queue.shift()
        if (next) next()
        else this.active--
      }
    })
  }

  private async render(
    info: AtlasMap,
    viewport: Region,
    width: number,
    height: number,
    sprites: boolean,
  ): Promise<Raster> {
    const canvas = createCanvas(width, height)
    const ctx = canvas.getContext('2d')
    const warnings = new Set<string>()
    try {
      const map = await this.grids.get(info.id, async () => {
        const value = await this.session.read(info.id)
        if (
          value.width !== info.width ||
          value.height !== info.height ||
          value.tileWidth !== info.tileWidth ||
          value.tileHeight !== info.tileHeight
        )
          throw new Error('地图尺寸已变化，请重新打开工程')
        return { value, bytes: gridBytes(value) }
      })
      for (const w of map.warnings) warnings.add(w)
      const sx = width / viewport.width,
        sy = height / viewport.height
      ctx.setTransform(sx, 0, 0, sy, -viewport.x * sx, -viewport.y * sy)
      await this.renderer.draw(ctx, map, viewport, 0, sprites, warnings)
    } catch (error) {
      const msg = (error instanceof Error ? error.message : String(error))
        .replaceAll(this.session.root, '.')
        .slice(0, 500)
      warnings.add('地图 #' + info.id + ' 无法绘制，显示占位符：' + msg)
      ctx.resetTransform()
      ctx.globalAlpha = 1
      ctx.fillStyle = '#402a48'
      ctx.fillRect(0, 0, width, height)
      ctx.fillStyle = '#ff61b3'
      ctx.fillRect(0, 0, width / 2, height / 2)
      ctx.fillRect(width / 2, height / 2, width / 2, height / 2)
    }
    return { png: await canvas.encode('png'), warnings: [...warnings] }
  }
}
