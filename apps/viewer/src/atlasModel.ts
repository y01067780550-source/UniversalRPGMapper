import { bounds, TITLE, validLayout, pixelW, pixelH, isStory, type AtlasCard, type AtlasMap } from '@urm/core'
import type { Camera, Point } from './overlays.js'

export type Manifest = { projectId: string; maps: AtlasMap[]; legacyId?: string }
export type Rect = ReturnType<typeof bounds>
export { pixelW, pixelH, cellCenter as cell } from '@urm/core'
export function worldBounds(cards: AtlasCard[]): Rect {
  const r = bounds(cards)
  const separate = cards.some((c) => c.isolated || isStory(c))
  if (separate) {
    r.y -= TITLE
    r.height += TITLE
  }
  return r
}
export function screenRect(c: AtlasCard, cam: Camera): Rect {
  return {
    x: cam.x + c.worldX * cam.scale,
    y: cam.y + c.worldY * cam.scale,
    width: pixelW(c) * cam.scale,
    height: pixelH(c) * cam.scale,
  }
}
export function cardAt(cards: AtlasCard[], cam: Camera, p: Point) {
  const x = (p.x - cam.x) / cam.scale,
    y = (p.y - cam.y) / cam.scale
  return cards.find(
    (c) => x >= c.worldX && y >= c.worldY - TITLE && x < c.worldX + pixelW(c) && y < c.worldY + pixelH(c),
  )
}
export function inView(c: AtlasCard, cam: Camera, width: number, height: number) {
  return (
    (c.worldX + pixelW(c)) * cam.scale + cam.x > 0 &&
    c.worldX * cam.scale + cam.x < width &&
    (c.worldY + pixelH(c)) * cam.scale + cam.y > 0 &&
    (c.worldY - TITLE) * cam.scale + cam.y < height
  )
}
export function contain(
  r: Rect,
  width: number,
  height: number,
  pad: number,
  bottom = 0,
  max = Infinity,
): Camera {
  const scale = Math.min(
    max,
    Math.max(1, width - 2 * pad) / Math.max(1, r.width),
    Math.max(1, height - 2 * pad - bottom) / Math.max(1, r.height),
  )
  return {
    x: (width - r.width * scale) / 2 - r.x * scale,
    y: (height - bottom - r.height * scale) / 2 - r.y * scale,
    scale,
  }
}

function positionsOf(cards: AtlasCard[]) {
  if (!validLayout(cards)) throw new Error('地图存在重叠，布局未保存')
  return cards.map((c) => ({
    id: c.id,
    worldX: c.worldX,
    worldY: c.worldY,
    pixelWidth: pixelW(c),
    pixelHeight: pixelH(c),
    offsetX: c.offsetX,
    offsetY: c.offsetY,
  }))
}

export function encodeLayout(
  projectId: string,
  cards: AtlasCard[],
  gap: number,
  view?: { trim: boolean; hideStory: boolean; sprites: boolean },
  alternate?: AtlasCard[],
) {
  return JSON.stringify(
    {
      version: 1,
      projectId,
      gap,
      view,
      maps: positionsOf(cards),
      alternate: alternate && positionsOf(alternate),
    },
    null,
    2,
  )
}

// Merge only validated coordinates, never file-supplied metadata, images or transfers.
export function decodeLayout(
  projectId: string,
  cards: AtlasCard[],
  text: string,
  legacyId?: string,
  other?: () => AtlasCard[],
) {
  if (text.length > 4 * 1024 * 1024) throw new Error('布局文件超过 4 MiB')
  const data = JSON.parse(text)
  if (data?.version !== 1 || !Array.isArray(data.maps)) throw new Error('布局格式或版本无效')
  if (data.projectId !== projectId && (!legacyId || data.projectId !== legacyId))
    throw new Error('该布局来自其他游戏目录')
  if (!Number.isSafeInteger(data.gap) || data.gap < 0 || data.gap > 192) throw new Error('地图间距无效')
  if (
    data.view !== undefined &&
    !['trim', 'sprites', 'hideStory'].every((k) => typeof data.view?.[k] === 'boolean')
  )
    throw new Error('布局中的显示选项无效')
  const result = applyPositions(cards, data.maps)
  if (other && data.alternate !== undefined) {
    if (!Array.isArray(data.alternate)) throw new Error('备用布局格式无效')
    return { cards: result, gap: data.gap as number, alternate: applyPositions(other(), data.alternate) }
  }
  return { cards: result, gap: data.gap as number }
}

function applyPositions(cards: AtlasCard[], maps: ReturnType<typeof positionsOf>) {
  const source = new Map(cards.map((c) => [c.id, c]))
  const positions = new Map<number, AtlasCard>()
  for (const item of maps) {
    const card = source.get(item?.id)
    if (
      !card ||
      positions.has(card.id) ||
      pixelW(card) !== item.pixelWidth ||
      pixelH(card) !== item.pixelHeight ||
      (card.offsetX ?? 0) !== (item.offsetX ?? 0) ||
      (card.offsetY ?? 0) !== (item.offsetY ?? 0)
    )
      throw new Error('地图编号重复或地图尺寸已变化')
    const { worldX, worldY } = item
    if (![worldX, worldY].every((v) => Number.isFinite(v) && Math.abs(v) <= 1e9))
      throw new Error('布局坐标超出范围')
    positions.set(card.id, { ...card, worldX, worldY })
  }
  if (positions.size !== cards.length) throw new Error('布局缺少地图')
  const result = cards.map((c) => positions.get(c.id)!)
  if (!validLayout(result)) throw new Error('布局中的地图或标题栏相互重叠')
  return result
}

export function exportSize(cards: AtlasCard[]) {
  const r = worldBounds(cards),
    border = 40
  const fullWidth = Math.ceil(r.width + border * 2),
    fullHeight = Math.ceil(r.height + border * 2)
  const scale = Math.min(
    1,
    16384 / fullWidth,
    16384 / fullHeight,
    Math.sqrt(48_000_000 / (fullWidth * fullHeight)),
  )
  const width = Math.max(1, Math.floor(fullWidth * scale)),
    height = Math.max(1, Math.floor(fullHeight * scale))
  const camera = {
    scale,
    x: (width - r.width * scale) / 2 - r.x * scale,
    y: (height - r.height * scale) / 2 - r.y * scale,
  }
  return { width, height, fullWidth, fullHeight, camera }
}
