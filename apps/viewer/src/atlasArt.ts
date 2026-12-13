import { TITLE, isStory, type AtlasCard } from '@urm/core'
import type { Camera } from './overlays.js'
import { pixelW, pixelH, screenRect, worldBounds, exportSize, contain, type Rect } from './atlasModel.js'
import { exportArt, type AtlasImages } from './atlasImages.js'
import { paintLinks, type AtlasLink } from './atlasLinks.js'

const number = (id: number) => String(id).padStart(3, '0')
const textFont = '"Microsoft YaHei UI","Segoe UI",sans-serif'
export const linkColor = (link: AtlasLink) => (!link.reverse ? '#db5327' : link.edge ? '#06925f' : '#007fa4')
export function caption(
  ctx: CanvasRenderingContext2D,
  c: AtlasCard,
  r: Rect,
  s: number,
  chosen: boolean,
  exporting = false,
) {
  const titleHeight = TITLE * s
  const story = isStory(c)
  const bandColor = story ? '#514863' : '#213d4c'
  const size = exporting
    ? Math.max(10, 32 * s)
    : Math.min(16, Math.max(11, 12 + Math.log2(Math.max(s, 0.28) * 4)))
  const h = Math.min(titleHeight, exporting ? titleHeight : 35)
  const y = r.y - titleHeight
  const highlighted = chosen && !exporting
  if (h > 2) {
    ctx.fillStyle = highlighted ? '#006f60' : exporting && !story ? '#172f40' : bandColor
    ctx.fillRect(r.x, y, r.width, titleHeight + 0.25)
  }
  if (r.width < 27 || r.height + titleHeight < 17) return
  if (!exporting && (r.width < 64 || r.height < 37)) {
    // Keep the art visible at overview scale. Full names are available on hover.
    const cx = Math.round(r.x + r.width / 2),
      cy = Math.round(y + (titleHeight + r.height) / 2)
    ctx.fillStyle = highlighted ? '#006e60' : story ? '#62537a' : '#102939c4'
    ctx.fillRect(cx - 12, cy - 6, 24, 13)
    ctx.font = 'bold 11px Consolas,monospace'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillStyle = '#fff'
    ctx.fillText(number(c.id), cx, cy + 1, 21)
    return
  }
  const inset = Math.round(size * 0.6)
  const tiny = r.width < 77
  const tag = story && r.width > size * 8 ? '剧情/事件' : ''
  const shortName = tiny ? number(c.id) : c.name
  const dy = exporting ? y + (titleHeight - h) / 2 : y + Math.max(0, titleHeight - h)
  const needPlate = h < size + 3
  const available = r.width - 2 * inset
  if (needPlate) {
    ctx.fillStyle = highlighted ? '#006e60f5' : story ? bandColor : '#142d40ea'
    ctx.fillRect(
      r.x,
      dy,
      tag ? r.width : Math.min(r.width, Math.max(34, shortName.length * size + 14)),
      size + 4,
    )
  }
  const cy = dy + Math.max(h, size + 4) / 2
  ctx.textBaseline = 'middle'
  ctx.textAlign = 'left'
  let left = r.x + inset
  const wide = !tiny && !needPlate && available > size * (tag ? 13 : 8)
  if (wide) {
    ctx.fillStyle = '#84e9c7'
    ctx.font = '600 ' + Math.round(size * 0.9) + 'px Consolas,monospace'
    ctx.fillText('#' + number(c.id), left, cy + 0.5)
    left += size * 2.85
  }
  ctx.fillStyle = '#fff'
  ctx.font = '600 ' + size + 'px ' + textFont
  const right = r.x + r.width - inset - (wide ? size * 1.1 : 0)
  ctx.fillText(shortName, left, cy + 0.2, Math.max(8, right - left - (tag ? size * 4.5 : 0)))
  if (tag) {
    ctx.font = '500 ' + Math.max(10, Math.round(size * 0.84)) + 'px ' + textFont
    ctx.fillStyle = '#ecddff'
    ctx.textAlign = 'right'
    ctx.fillText(tag, right, cy + 0.5, 4 * size)
    ctx.textAlign = 'left'
  }
  if (wide && !exporting) {
    ctx.fillStyle = '#a5bdc4'
    for (const x of [r.x + r.width - 15, r.x + r.width - 11])
      for (const d of [-4, 0, 4]) ctx.fillRect(x, cy + d - 1, 2, 2)
  }
}

export function isolatedLabel(
  ctx: CanvasRenderingContext2D,
  cards: AtlasCard[],
  cam: Camera,
  exporting = false,
) {
  sectionLabel(
    cards.filter((c) => c.isolated),
    '独立 / 未连通区域',
  )
  sectionLabel(cards.filter(isStory), '剧情/事件节点区')
  function sectionLabel(island: AtlasCard[], name: string) {
    if (!island.length) return
    const b = worldBounds(island)
    const label = name + '  ·  ' + island.length
    const size = exporting ? Math.max(12, cam.scale * 32) : 12
    const x = cam.x + b.x * cam.scale,
      y = cam.y + (b.y + TITLE) * cam.scale - Math.max(size, TITLE * cam.scale * 0.5)
    const w = size * (10 + String(island.length).length * 0.65)
    if (
      cards.some(
        (c) =>
          c.worldX * cam.scale + cam.x < x + w &&
          (c.worldX + pixelW(c)) * cam.scale + cam.x > x &&
          (c.worldY - TITLE) * cam.scale + cam.y < y + size * 0.75 &&
          (c.worldY + pixelH(c)) * cam.scale + cam.y > y - size * 0.75,
      )
    )
      return
    ctx.fillStyle = '#435d6d'
    ctx.font = '600 ' + size + 'px ' + textFont
    ctx.textBaseline = 'middle'
    ctx.textAlign = 'left'
    ctx.fillText(label, x, y)
  }
}

export function overview(
  mini: HTMLCanvasElement,
  cards: AtlasCard[],
  camera: Camera,
  screenW: number,
  screenH: number,
  cache: AtlasImages,
  active?: number,
): Camera {
  const width = mini.clientWidth,
    height = mini.clientHeight
  const ratio = window.devicePixelRatio || 1
  const scaledW = Math.round(width * ratio),
    scaledH = Math.round(height * ratio)
  if (mini.width !== scaledW || mini.height !== scaledH) {
    mini.width = scaledW
    mini.height = scaledH
  }
  const ctx = mini.getContext('2d')!
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
  ctx.clearRect(0, 0, width, height)
  const m = contain(worldBounds(cards), width, height, 7)
  for (const card of cards) {
    const r = screenRect(card, m)
    const img = cache.preview(card)
    if (img) ctx.drawImage(img, r.x, r.y, r.width, r.height)
    else {
      ctx.fillStyle = '#8ba9ad'
      ctx.fillRect(r.x, r.y, Math.max(1, r.width), Math.max(1, r.height))
    }
    if (active === card.id) {
      ctx.lineWidth = 1.5
      ctx.strokeStyle = '#00e3ab'
      ctx.strokeRect(r.x, r.y, r.width, r.height)
    }
  }
  // Clip the red frame to the overview, retaining an indicator even when panned beyond the atlas.
  const x = m.x - (camera.x / camera.scale) * m.scale,
    y = m.y - (camera.y / camera.scale) * m.scale
  const l = Math.max(1, Math.min(width - 4, x)),
    t = Math.max(1, Math.min(height - 4, y))
  const w = Math.max(3, Math.min(width - 1, x + (screenW / camera.scale) * m.scale) - l)
  const h = Math.max(3, Math.min(height - 1, y + (screenH / camera.scale) * m.scale) - t)
  ctx.strokeStyle = '#fff'
  ctx.lineWidth = 3
  ctx.strokeRect(l, t, w, h)
  ctx.strokeStyle = '#e03c43'
  ctx.lineWidth = 1.65
  ctx.strokeRect(l, t, w, h)
  return m
}

export function download(file: string, blob: Blob) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = file
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 30000)
}

export interface AtlasFlags {
  sprites?: boolean
  names: boolean
  lines: boolean
  markers: boolean
}
export async function exportPNG(
  cards: AtlasCard[],
  links: AtlasLink[],
  flags: AtlasFlags,
  signal: AbortSignal,
  progress: (text: string) => void,
  warn: (messages: string[]) => void,
) {
  const { width, height, camera } = exportSize(cards)
  const output = document.createElement('canvas')
  output.width = width
  output.height = height
  const ctx = output.getContext('2d', { alpha: false })
  if (!ctx) throw new Error('当前浏览器无法分配导出画布')
  try {
    ctx.fillStyle = '#e7eef1'
    ctx.fillRect(0, 0, width, height)
    for (const [index, c] of cards.entries()) {
      signal.throwIfAborted()
      progress('正在绘制 ' + (index + 1) + ' / ' + cards.length + ' · ' + c.name)
      const r = screenRect(c, camera)
      ctx.fillStyle = '#233443'
      ctx.fillRect(r.x, r.y, r.width, r.height)
      await exportArt(ctx, c, r, warn, signal, flags.sprites)
      if (flags.names) caption(ctx, c, r, camera.scale, false, true)
    }
    if (flags.names) isolatedLabel(ctx, cards, camera, true)
    paintLinks(ctx, cards, links, {
      camera,
      width,
      height,
      mode: 'all',
      lines: flags.lines,
      markers: flags.markers,
      exporting: true,
    })
    progress('正在编码 ' + width + ' × ' + height + ' PNG')
    const blob = await new Promise<Blob>((resolve, reject) =>
      output.toBlob((b) => (b && b.size > 0 ? resolve(b) : reject(new Error('PNG 编码失败'))), 'image/png'),
    )
    signal.throwIfAborted()
    return { width, height, blob }
  } finally {
    output.width = output.height = 1
  }
}
