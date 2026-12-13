import type { UnifiedMap, Layer, Tile, MapEvent } from './index.js'

// Admission limits for one background, independent of renderer cache capacity.
export const PARALLAX_LIMITS = {
  maxSide: 32767,
  maxPixels: 64 * 1024 * 1024,
  maxBytes: 96 * 1024 * 1024,
} as const

interface ImageSize {
  width: number
  height: number
}
interface Context<I> {
  fillStyle: unknown
  globalAlpha: number
  imageSmoothingEnabled: boolean
  save(): void
  restore(): void
  transform(a: number, b: number, c: number, d: number, e: number, f: number): void
  fillRect(x: number, y: number, w: number, h: number): void
  createPattern?(image: I, repeat: 'repeat'): unknown
  drawImage(
    img: I,
    sx: number,
    sy: number,
    sw: number,
    sh: number,
    x: number,
    y: number,
    w: number,
    h: number,
  ): void
}
export interface DrawOptions {
  time?: number
  sprites?: boolean
  hidden?: ReadonlySet<Layer['kind']>
  viewport?: { x: number; y: number; width: number; height: number }
}
export function assetsOf(map: UnifiedMap, options: Pick<DrawOptions, 'sprites'> = {}) {
  const assets = new Set<string>()
  if (map.parallax) assets.add(map.parallax.assetRef)
  // Tile graphics may be the sole reference to a B–E texture.
  const omitted = new Set<number>()
  if (options.sprites === false) {
    for (const { graphic } of map.events)
      if (graphic?.kind === 'tile' && graphic.tileId) omitted.add(graphic.tileId)
    if (omitted.size)
      for (const layer of map.layers) {
        if (layer.kind === 'shadow') continue
        for (const id of layer.data) if (id) omitted.delete(id)
        if (!omitted.size) break
      }
  }
  for (const [id, tile] of Object.entries(map.tiles))
    if (!omitted.has(Number(id)))
      for (const frame of tile.frames) for (const part of frame.parts) assets.add(part.asset)
  if (options.sprites !== false)
    for (const { graphic } of map.events)
      if (graphic?.kind === 'character' && graphic.assetRef) assets.add(graphic.assetRef)
  return [...assets]
}

export function frameAt(tile: Tile, time: number) {
  if (tile.frames.length === 1) return tile.frames[0]
  let t = Math.max(0, time) % tile.frames.reduce((sum, f) => sum + f.duration, 0)
  for (const frame of tile.frames) {
    t -= frame.duration
    if (t < 0) return frame
  }
  return tile.frames[0]
}

type Warn = (message: string) => void
type Viewport = NonNullable<DrawOptions['viewport']>

function drawBackground<I extends ImageSize>(
  ctx: Context<I>,
  map: UnifiedMap,
  images: ReadonlyMap<string, I>,
  warn: Warn,
) {
  const bg = map.parallax
  if (!bg) return
  const image = images.get(bg.assetRef)
  if (!image?.width || !image.height) {
    warn('远景图不可用，已保留默认底色：' + bg.assetRef)
    return
  }
  const width = map.width * map.tileWidth,
    height = map.height * map.tileHeight
  // Never anchor a texture to a raster slice. The context already contains
  // the complete world-to-output transform for this viewport.
  const sw = Math.min(width, image.width),
    sh = Math.min(height, image.height)
  if (bg.zeroOrigin) {
    ctx.drawImage(image, 0, 0, sw, sh, 0, 0, sw, sh)
    return
  }
  const repeatX = bg.loopX && image.width < width,
    repeatY = bg.loopY && image.height < height
  if (repeatX || repeatY) {
    // A native pattern keeps even a 1x1 repeating image constant-cost for
    // huge thumbnails. Stretch only the non-looping, undersized axes.
    const pattern = ctx.createPattern?.(image, 'repeat')
    if (pattern) {
      const sx = repeatX ? 1 : width / sw,
        sy = repeatY ? 1 : height / sh
      ctx.save()
      ctx.transform(sx, 0, 0, sy, 0, 0)
      ctx.fillStyle = pattern
      ctx.fillRect(0, 0, width / sx, height / sy)
      ctx.restore()
      return
    }
  }
  ctx.drawImage(image, 0, 0, sw, sh, 0, 0, width, height)
}

function drawPlaceholder<I>(ctx: Context<I>, x: number, y: number, w: number, h: number) {
  ctx.fillStyle = '#402a48'
  ctx.fillRect(x, y, w, h)
  ctx.fillStyle = '#ff61b3'
  ctx.fillRect(x, y, w / 2, h / 2)
  ctx.fillRect(x + w / 2, y + h / 2, w / 2, h / 2)
}

function drawTile<I extends ImageSize>(
  ctx: Context<I>,
  images: ReadonlyMap<string, I>,
  tile: Tile | undefined,
  frame: Tile['frames'][number] | undefined,
  id: number,
  x: number,
  y: number,
  w: number,
  h: number,
  warn: Warn,
) {
  if (!tile || !frame?.parts.length) {
    warn('图块 #' + id + ' 缺少渲染指令，显示占位符')
    drawPlaceholder(ctx, x, y, w, h)
    return
  }
  const flip = tile.flipD || tile.flipH || tile.flipV
  if (flip) {
    ctx.save()
    const a = tile.flipH ? -1 : 1,
      d = tile.flipV ? -1 : 1
    // Diagonal exchanges normalized axes before the other two reflections.
    ctx.transform(
      tile.flipD ? 0 : a,
      tile.flipD ? (d * h) / w : 0,
      tile.flipD ? (a * w) / h : 0,
      tile.flipD ? 0 : d,
      x + (a < 0 ? w : 0),
      y + (d < 0 ? h : 0),
    )
    x = y = 0
  }
  for (const p of frame.parts) {
    const image = images.get(p.asset)
    if (!image || p.sx < 0 || p.sy < 0 || p.sx + p.sw > image.width || p.sy + p.sh > image.height) {
      warn(p.asset + (image ? ' 裁片越界，显示占位符' : ' 纹理不可用，显示占位符'))
      drawPlaceholder(ctx, x, y, w, h)
      break
    }
    ctx.drawImage(image, p.sx, p.sy, p.sw, p.sh, x + p.dx, y + p.dy, p.dw, p.dh)
  }
  if (flip) ctx.restore()
}

type GraphicEvent = MapEvent & { graphic: NonNullable<MapEvent['graphic']> }

function characterFrame(map: UnifiedMap, e: GraphicEvent, image: ImageSize) {
  const g = e.graphic
  const sw = Math.floor(image.width / (g.isBig ? 3 : 12)),
    sh = Math.floor(image.height / (g.isBig ? 4 : 8))
  const index = g.isBig ? 0 : Math.min(7, Math.max(0, g.characterIndex ?? 0))
  const row = Math.max(0, [2, 4, 6, 8].indexOf(g.direction ?? 2))
  const pattern = Math.min(2, Math.max(0, g.pattern ?? 1))
  const sx = ((index % 4) * 3 + pattern) * sw,
    sy = (Math.floor(index / 4) * 4 + row) * sh
  const x = Math.round((e.x + 0.5) * map.tileWidth - sw / 2)
  const y = Math.round((e.y + 1) * map.tileHeight - sh - (g.isObject ? 0 : map.tileHeight / 8))
  return { sx, sy, x, y, sw, sh }
}

// Sort by feet, independent of the definition order in an engine file.
// Unknown sprite sizes are conservative: even a distant anchor may have a
// very tall or wide frame intersecting this slice.
export function visibleSprites(map: UnifiedMap, view?: Viewport, sizes?: ReadonlyMap<string, ImageSize>) {
  return map.events
    .filter((e): e is GraphicEvent => !!e.graphic)
    .filter((e) => {
      if (!view) return true
      const g = e.graphic
      if (g.kind === 'tile')
        return (
          e.x * map.tileWidth < view.x + view.width &&
          (e.x + 1) * map.tileWidth > view.x &&
          e.y * map.tileHeight < view.y + view.height &&
          (e.y + 1) * map.tileHeight > view.y
        )
      if ((e.y + 1) * map.tileHeight <= view.y) return false
      const sheet = g.assetRef && sizes?.get(g.assetRef)
      if (!sheet) return true
      const { x, y, sw, sh } = characterFrame(map, e, sheet)
      return x < view.x + view.width && x + sw > view.x && y < view.y + view.height && y + sh > view.y
    })
    .sort((a, b) => a.y - b.y || a.id - b.id)
}

// Node can submit one event at a time and release its character sheet. The
// browser uses the same operation with its map-local set of ImageBitmaps.
export function drawSprite<I extends ImageSize>(
  ctx: Context<I>,
  map: UnifiedMap,
  e: GraphicEvent,
  images: ReadonlyMap<string, I>,
  time: number,
  warn: Warn,
) {
  const g = e.graphic
  if (g.kind === 'tile') {
    const id = g.tileId ?? 0
    const tile = map.tiles[id]
    const w = map.tileWidth,
      h = map.tileHeight
    drawTile(ctx, images, tile, tile && frameAt(tile, time), id, e.x * w, e.y * h, w, h, warn)
  } else {
    const image = g.assetRef && images.get(g.assetRef)
    if (!image) {
      warn('事件角色图不可用：' + (g.assetRef || e.name))
      return
    }
    const { sx, sy, x, y, sw, sh } = characterFrame(map, e, image)
    if (!sw || !sh) {
      warn('角色图尺寸不足：' + g.assetRef)
      return
    }
    ctx.drawImage(image, sx, sy, sw, sh, x, y, sw, sh)
  }
}

// All coordinates here are natural map pixels. Callers own zoom and panning.
export function drawMap<I extends ImageSize>(
  ctx: Context<I>,
  map: UnifiedMap,
  images: ReadonlyMap<string, I>,
  opt: DrawOptions = {},
) {
  const { width, height, tileWidth: w, tileHeight: h } = map
  const messages = new Set<string>()
  const warn = (message: string) => {
    if (messages.size < 80) messages.add(message)
  }
  const view = opt.viewport
  const frames = new Map<number, Tile['frames'][number]>()
  let overX = 0,
    overY = 0
  for (const [id, tile] of Object.entries(map.tiles)) {
    const frame = frameAt(tile, opt.time ?? 0)
    if (!frame) continue
    frames.set(Number(id), frame)
    if (view)
      for (const part of frame.parts) {
        overX = Math.max(overX, -part.dx, part.dx + part.dw - w)
        overY = Math.max(overY, -part.dy, part.dy + part.dh - h)
      }
  }
  ctx.save()
  ctx.imageSmoothingEnabled = false
  ctx.globalAlpha = 1
  drawBackground(ctx, map, images, warn)
  for (const layer of map.layers) {
    if (opt.hidden?.has(layer.kind)) continue
    ctx.globalAlpha = layer.opacity ?? 1
    const ox = layer.offsetX ?? 0,
      oy = layer.offsetY ?? 0
    const l = view ? Math.max(0, Math.floor((view.x - ox - overX) / w)) : 0
    const t = view ? Math.max(0, Math.floor((view.y - oy - overY) / h)) : 0
    const r = view ? Math.min(width, Math.ceil((view.x + view.width - ox + overX) / w)) : width
    const b = view ? Math.min(height, Math.ceil((view.y + view.height - oy + overY) / h)) : height
    for (let j = t; j < b; j++)
      for (let i = l; i < r; i++) {
        const id = layer.data[j * width + i]
        if (!id) continue
        const x = i * w + ox,
          y = j * h + oy
        if (layer.kind === 'shadow') {
          ctx.fillStyle = 'rgba(0,0,0,0.5)'
          for (let q = 0; q < 4; q++)
            if (id & (1 << q)) ctx.fillRect(x + ((q % 2) * w) / 2, y + ((q >> 1) * h) / 2, w / 2, h / 2)
          continue
        }
        drawTile(ctx, images, map.tiles[id], frames.get(id), id, x, y, w, h, warn)
      }
  }
  if (opt.sprites !== false) {
    ctx.globalAlpha = 1
    for (const event of visibleSprites(map, view, images))
      drawSprite(ctx, map, event, images, opt.time ?? 0, warn)
  }
  ctx.restore()
  return [...messages]
}
