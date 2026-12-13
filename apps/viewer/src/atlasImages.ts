import type { AtlasCard } from '@urm/core'
import { readImage } from './atlasSource.js'
import { pixelH, pixelW, type Rect } from './atlasModel.js'

const SIZE = 512
const levels = [128, 384, 1024]
const flags = (c: AtlasCard, sprites: boolean) =>
  (c.pixelWidth !== undefined ? '&trim=1' : '') + (sprites ? '' : '&sprites=0')
const thumb = (c: AtlasCard, level: number, sprites: boolean) =>
  '/api/atlas/' + c.id + '/thumb.png?size=' + level + flags(c, sprites)
const part = (c: AtlasCard, x: number, y: number, sprites: boolean) =>
  '/api/atlas/' + c.id + '/tile.png?x=' + x + '&y=' + y + flags(c, sprites)
type Warn = (messages: string[]) => void

function blit(ctx: CanvasRenderingContext2D, image: ImageBitmap, r: Rect, ratio: number) {
  // Round shared edges in device space so adjoining tiles cannot leave a subpixel seam.
  const snap = (x: number) => Math.round(x * ratio) / ratio
  const left = snap(r.x),
    top = snap(r.y)
  ctx.drawImage(image, left, top, snap(r.x + r.width) - left, snap(r.y + r.height) - top)
}

function tiles(c: AtlasCard, r: Rect, screenW: number, screenH: number, sprites: boolean) {
  const w = pixelW(c),
    h = pixelH(c),
    scale = r.width / w
  const x0 = Math.max(0, Math.floor(-r.x / (SIZE * scale)))
  const y0 = Math.max(0, Math.floor(-r.y / (SIZE * scale)))
  const x1 = Math.min(Math.ceil(w / SIZE), Math.ceil((screenW - r.x) / (SIZE * scale)))
  const y1 = Math.min(Math.ceil(h / SIZE), Math.ceil((screenH - r.y) / (SIZE * scale)))
  const entries: { url: string; rect: Rect }[] = []
  for (let y = y0; y < y1; y++)
    for (let x = x0; x < x1; x++) {
      entries.push({
        url: part(c, x, y, sprites),
        rect: {
          x: r.x + x * SIZE * scale,
          y: r.y + y * SIZE * scale,
          width: Math.min(SIZE, w - x * SIZE) * scale,
          height: Math.min(SIZE, h - y * SIZE) * scale,
        },
      })
    }
  return entries
}

export class AtlasImages {
  sprites = true
  private readonly lifetime = new AbortController()
  private readonly entries = new Map<string, ImageBitmap>()
  private readonly active = new Set<string>()
  private readonly errors = new Set<string>()
  private wanted = new Set<string>()
  private queue: string[] = []
  private cursor = 0
  pixels = 0
  private maxLevel = 1024
  private tileBudget = 0
  constructor(
    private redraw: () => void,
    private warn: Warn,
  ) {}
  begin(visible: number) {
    this.wanted.clear()
    this.maxLevel = visible > 136 ? 128 : visible > 16 ? 384 : 1024
    this.tileBudget = Math.floor((30_000_000 - visible * this.maxLevel ** 2) / (SIZE * SIZE))
  }
  private cached(url: string) {
    const item = this.entries.get(url)
    if (item) {
      this.entries.delete(url)
      this.entries.set(url, item)
    }
    return item
  }
  private need(url: string) {
    const hit = this.cached(url)
    if (!hit && !this.errors.has(url)) this.wanted.add(url)
    return hit
  }
  private pump() {
    while (this.active.size < 5 && this.cursor < this.queue.length) {
      const url = this.queue[this.cursor++]
      if (this.active.has(url) || this.entries.has(url) || this.errors.has(url)) continue
      this.active.add(url)
      readImage(url, this.warn, this.lifetime.signal)
        .then((image) => {
          if (this.lifetime.signal.aborted) {
            image.close()
            return
          }
          this.entries.set(url, image)
          this.pixels += image.width * image.height
          while (this.pixels > 32_000_000 || this.entries.size > 1500) {
            const [id, old] = this.entries.entries().next().value!
            this.entries.delete(id)
            this.pixels -= old.width * old.height
            old.close()
          }
        })
        .catch((err) => {
          if (this.lifetime.signal.aborted) return
          this.errors.add(url)
          this.warn([url + ' · ' + String(err)])
        })
        .finally(() => {
          this.active.delete(url)
          this.pump()
          this.redraw()
        })
    }
  }
  end() {
    this.queue = Array.from(this.wanted)
    this.cursor = 0
    this.pump()
    return this.wanted.size
  }
  pause() {
    this.queue = []
  }
  dispose() {
    this.pause()
    this.lifetime.abort()
    for (const bitmap of this.entries.values()) bitmap.close()
    this.entries.clear()
    this.pixels = 0
  }
  preview(c: AtlasCard) {
    for (const level of levels) {
      const img = this.entries.get(thumb(c, level, this.sprites))
      if (img) return img
    }
  }
  draw(
    ctx: CanvasRenderingContext2D,
    c: AtlasCard,
    r: Rect,
    ratio: number,
    screenW: number,
    screenH: number,
    fast: boolean,
  ) {
    const extent = Math.max(r.width, r.height) * ratio
    const longest = Math.max(pixelW(c), pixelH(c))
    const level = Math.min(this.maxLevel, extent <= 133 ? 128 : extent <= 400 ? 384 : 1024)
    const hd = extent > 1024 && longest > 1024 && r.width / pixelW(c) > 0.44 && this.maxLevel === 1024
    const url = thumb(c, level, this.sprites)
    let image = this.cached(url)
    if (!image) {
      // Keep a decoded lower resolution (or an already sharper version) during a camera move.
      for (const l of [1024, 384, 128]) if ((image = this.cached(thumb(c, l, this.sprites)))) break
      if (!image || (!fast && !hd && Math.max(image.width, image.height) < Math.min(level, longest)))
        this.need(url)
    }
    if (image) {
      ctx.imageSmoothingEnabled = true
      blit(ctx, image, r, ratio)
    } else {
      ctx.fillStyle = '#bacdd1'
      ctx.fillRect(r.x, r.y, r.width, r.height)
      if (this.errors.has(url)) {
        ctx.fillStyle = '#ca507f'
        ctx.fillRect(r.x, r.y, r.width, r.height)
      }
    }
    if (hd) {
      const visible = tiles(c, r, screenW, screenH, this.sprites)
      if (visible.length > this.tileBudget) return
      this.tileBudget -= visible.length
      const loaded = visible.map((t) => (fast ? this.cached(t.url) : this.need(t.url)))
      if (loaded.every(Boolean)) {
        ctx.imageSmoothingEnabled = false
        // Replace the preview, including transparent portions of the source.
        ctx.fillStyle = '#233443'
        ctx.fillRect(r.x, r.y, r.width, r.height)
        visible.forEach((t, i) => blit(ctx, loaded[i]!, t.rect, ratio))
      }
    }
  }
}

// Export uses separate, short-lived bitmaps. The on-screen LRU never holds the atlas at full resolution.
export async function exportArt(
  ctx: CanvasRenderingContext2D,
  c: AtlasCard,
  r: Rect,
  warn: Warn,
  signal: AbortSignal,
  sprites = true,
) {
  const extent = Math.max(r.width, r.height)
  const level = levels.find((n) => n >= extent)
  const pieces = level
    ? [{ url: thumb(c, level, sprites), rect: r }]
    : tiles(c, r, ctx.canvas.width, ctx.canvas.height, sprites)
  for (let i = 0; i < pieces.length; i += 4) {
    signal.throwIfAborted()
    await Promise.all(
      pieces.slice(i, i + 4).map(async ({ url, rect }) => {
        const bitmap = await readImage(url, warn, signal)
        try {
          ctx.imageSmoothingEnabled = r.width < pixelW(c)
          blit(ctx, bitmap, rect, 1)
        } finally {
          bitmap.close()
        }
      }),
    )
  }
}
