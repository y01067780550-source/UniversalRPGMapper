import type { MapInfo, MapVisuals, Transfer } from './index.js'
import { artRegion, isStory } from './visuals.js'

export interface AtlasMap extends MapInfo, MapVisuals {
  hasParallax?: boolean
  width: number
  height: number
  tileWidth: number
  tileHeight: number
}
export interface AtlasCard extends AtlasMap {
  offsetX?: number
  offsetY?: number
  pixelWidth?: number
  pixelHeight?: number
  worldX: number
  worldY: number
  isolated: boolean
}

// worldX/Y mark the upper left of the art. The caption belongs to the
// collision rectangle, including when the artwork gap is set to zero.
export const TITLE = 72
type Side = 'east' | 'west' | 'north' | 'south'
type Rect = { x: number; y: number; width: number; height: number }
type Surface = AtlasMap & Partial<Pick<AtlasCard, 'pixelWidth' | 'pixelHeight' | 'offsetX' | 'offsetY'>>
export const pixelW = (a: Surface) => a.pixelWidth ?? a.width * a.tileWidth
export const pixelH = (a: Surface) => a.pixelHeight ?? a.height * a.tileHeight
const w = pixelW,
  h = pixelH
export function cellCenter(c: AtlasCard, x: number, y: number) {
  return {
    x: c.worldX + (x + 0.5) * c.tileWidth - (c.offsetX ?? 0),
    y: c.worldY + (y + 0.5) * c.tileHeight - (c.offsetY ?? 0),
  }
}
export function logicalCell(c: AtlasCard, x: number, y: number) {
  return {
    x: Math.floor((x - c.worldX + (c.offsetX ?? 0)) / c.tileWidth),
    y: Math.floor((y - c.worldY + (c.offsetY ?? 0)) / c.tileHeight),
  }
}
const rect = (a: AtlasCard): Rect => ({
  x: a.worldX,
  y: a.worldY - TITLE,
  width: w(a),
  height: h(a) + TITLE,
})

export function bounds(cards: AtlasCard[]): Rect {
  if (!cards.length) return { x: 0, y: 0, width: 0, height: 0 }
  let x = Infinity,
    y = Infinity,
    endX = -Infinity,
    endY = -Infinity
  for (const c of cards) {
    x = Math.min(x, c.worldX)
    y = Math.min(y, c.worldY - TITLE)
    endX = Math.max(endX, c.worldX + w(c))
    endY = Math.max(endY, c.worldY + h(c))
  }
  return { x, y, width: endX - x, height: endY - y }
}

function validMap(c: AtlasMap) {
  return (
    c &&
    typeof c.name === 'string' &&
    Number.isSafeInteger(c.parentId) &&
    c.parentId >= 0 &&
    [c.id, c.width, c.height, c.tileWidth, c.tileHeight, w(c), h(c) + TITLE].every(
      (v) => Number.isSafeInteger(v) && v > 0,
    )
  )
}

export function validLayout(cards: AtlasCard[]): boolean {
  if (!Array.isArray(cards)) return false
  const ids = new Set<number>()
  for (const c of cards) {
    if (
      !validMap(c) ||
      ids.has(c.id) ||
      typeof c.isolated !== 'boolean' ||
      !Number.isFinite(c.worldX) ||
      !Number.isFinite(c.worldY) ||
      Math.abs(c.worldX) + w(c) > Number.MAX_SAFE_INTEGER ||
      Math.abs(c.worldY) + h(c) + TITLE > Number.MAX_SAFE_INTEGER
    )
      return false
    ids.add(c.id)
  }
  const sorted = cards.map(rect).sort((a, b) => a.x - b.x)
  // Fractional pan/zoom coordinates can differ by a few ulps after adding
  // and subtracting the caption height at an exactly touching boundary.
  const epsilon = 1e-8
  for (let i = 0; i < sorted.length; i++) {
    const a = sorted[i]
    for (let j = i + 1; j < sorted.length && sorted[j].x < a.x + a.width - epsilon; j++) {
      const b = sorted[j]
      if (a.y < b.y + b.height - epsilon && b.y < a.y + a.height - epsilon) return false
    }
  }
  return true
}

const opposite: Record<Side, Side> = { east: 'west', west: 'east', north: 'south', south: 'north' }
function onMap(c: AtlasMap, x: number, y: number) {
  return Number.isSafeInteger(x) && Number.isSafeInteger(y) && x >= 0 && y >= 0 && x < c.width && y < c.height
}

function distance(a: Surface, x: number, y: number, side: Side) {
  x -= (a.offsetX ?? 0) / a.tileWidth
  y -= (a.offsetY ?? 0) / a.tileHeight
  switch (side) {
    case 'west':
      return x
    case 'east':
      return w(a) / a.tileWidth - 1 - x
    case 'north':
      return y
    case 'south':
      return h(a) / a.tileHeight - 1 - y
  }
}

/** Side on a, even when the supplied transfer runs from b to a. */
export function edgeSide(a: AtlasMap, b: AtlasMap, t: Transfer): Side | undefined {
  if (a.id === b.id) return
  if (t.sourceMapId === b.id && t.targetMapId === a.id) {
    const side = edgeSide(b, a, t)
    return side && opposite[side]
  }
  if (
    a.id !== t.sourceMapId ||
    b.id !== t.targetMapId ||
    !onMap(a, t.sourceX, t.sourceY) ||
    !onMap(b, t.targetX, t.targetY)
  )
    return
  let best: Side | undefined,
    score = Infinity
  for (const side of ['east', 'west', 'north', 'south'] as const) {
    const da = distance(a, t.sourceX, t.sourceY, side)
    const db = distance(b, t.targetX, t.targetY, opposite[side])
    if (da <= 2 && db <= 2 && da + db < score) {
      best = side
      score = da + db
    }
  }
  return best
}

interface Obstacle {
  left: number
  right: number
  top: number
  bottom: number
}

// Find the nearest feasible origin. Each other card excludes an OPEN rectangle
// of origins. A closest point lies on the requested column or on a rectangle
// boundary. Merge blocked vertical intervals once per candidate column, in
// increasing horizontal distance. This also handles concave corners exactly.
function nearest(
  x: number,
  y: number,
  width: number,
  height: number,
  others: Rect[],
  gap: number,
  stepX = 0,
  stepY = 0,
) {
  const lower = (n: number, step: number) => (step ? Math.floor(n / step) * step : n)
  const upper = (n: number, step: number) => (step ? Math.ceil(n / step) * step : n)
  const cx = stepX ? Math.round(x / stepX) * stepX : x
  const cy = stepY ? Math.round(y / stepY) * stepY : y
  const obstacles: Obstacle[] = []
  let hit = false
  for (const b of others) {
    const left = lower(b.x - width - gap, stepX),
      right = upper(b.x + b.width + gap, stepX)
    const top = lower(b.y - height - gap, stepY),
      bottom = upper(b.y + b.height + gap, stepY)
    if (left < cx && cx < right && top < cy && cy < bottom) hit = true
    obstacles.push({ left, right, top, bottom })
  }
  if (!hit) return { x: cx, y: cy }
  obstacles.sort((a, b) => a.top - b.top)
  const columns = new Set([cx])
  for (const b of obstacles) {
    columns.add(b.left)
    columns.add(b.right)
  }
  let best = Infinity,
    bestX = cx,
    bestY = cy
  for (const xx of [...columns].sort((a, b) => Math.abs(x - a) - Math.abs(x - b))) {
    const dx2 = (xx - x) ** 2
    if (dx2 >= best) break
    let lo = -Infinity,
      hi = -Infinity
    for (const b of obstacles) {
      if (xx <= b.left || xx >= b.right) continue
      if (b.top >= hi) {
        if (b.top >= cy || hi > cy) break
        lo = b.top
      }
      hi = Math.max(hi, b.bottom)
    }
    const yy = lo < cy && cy < hi ? (y - lo <= hi - y ? lo : hi) : cy
    const d2 = dx2 + (yy - y) ** 2
    if (d2 < best) {
      best = d2
      bestX = xx
      bestY = yy
    }
  }
  return { x: bestX, y: bestY }
}

export function moveCard(cards: AtlasCard[], id: number, x: number, y: number, snap: boolean): void {
  const a = cards.find((c) => c.id === id)
  if (!a || !Number.isFinite(x) || !Number.isFinite(y)) return
  // Use artwork origins for snapping, even when TITLE is not a multiple of tileHeight.
  const others = cards.filter((c) => c !== a).map((c) => ({ ...rect(c), y: c.worldY }))
  const pos = nearest(x, y, w(a), h(a) + TITLE, others, 0, snap ? a.tileWidth : 0, snap ? a.tileHeight : 0)
  if (
    Math.abs(pos.x) + w(a) > Number.MAX_SAFE_INTEGER ||
    Math.abs(pos.y) + h(a) + TITLE > Number.MAX_SAFE_INTEGER
  )
    return
  a.worldX = pos.x || 0
  a.worldY = pos.y || 0
}

type Link = {
  a: AtlasCard
  b: AtlasCard
  // Offset aligning the two portal centres, before separating the sheets.
  dx: number
  dy: number
  side?: Side
  rank: number
}
type Block = AtlasCard[]

function link(a: AtlasCard, b: AtlasCard, t: Transfer): Link {
  const side = edgeSide(a, b, t)
  const da = side ? distance(a, t.sourceX, t.sourceY, side) : 0
  const db = side ? distance(b, t.targetX, t.targetY, opposite[side]) : 0
  const related = a.parentId === b.id || b.parentId === a.id
  const src = cellCenter(a, t.sourceX, t.sourceY),
    dst = cellCenter(b, t.targetX, t.targetY)
  return {
    a,
    b,
    side,
    dx: src.x - dst.x,
    dy: src.y - dst.y,
    rank: (side ? 2 * (da + db) : 10) + (related ? 0 : 1),
  }
}

function shift(block: Block, dx: number, dy: number) {
  for (const c of block) {
    c.worldX += dx
    c.worldY += dy
  }
}

// Assemble rigid groups along compatible seams first. A doorway to an interior
// map must not occupy a slot needed by a pair of adjacent outdoor maps.
function arrange(cards: Block, links: Link[], gap: number) {
  let area = 0,
    widest = 0,
    tallest = 0
  const group = new Map<number, Block>()
  for (const c of cards) {
    group.set(c.id, [c])
    area += (w(c) + gap) * (h(c) + TITLE + gap)
    widest = Math.max(widest, w(c))
    tallest = Math.max(tallest, h(c) + TITLE)
  }
  // Fold unusually long chains into rows; short continuous streets stay intact.
  const limitX = Math.ceil(Math.max(widest * 4 + gap * 3, Math.sqrt(area) * 1.65))
  const limitY = Math.ceil(Math.max(tallest * 4 + gap * 3, Math.sqrt(area) * 1.18))
  links.sort((a, b) => a.rank - b.rank)
  for (const edge of links) {
    const { a, b, side } = edge
    if (!side) break
    const left = group.get(a.id)!,
      right = group.get(b.id)!
    if (left === right) continue
    const dx = a.worldX - b.worldX + (side === 'east' ? w(a) + gap : side === 'west' ? -w(b) - gap : edge.dx)
    const dy =
      a.worldY -
      b.worldY +
      (side === 'south' ? h(a) + TITLE + gap : side === 'north' ? -h(b) - TITLE - gap : edge.dy)
    const p = bounds(left),
      q = bounds(right)
    if (
      Math.max(p.x + p.width, q.x + dx + q.width) - Math.min(p.x, q.x + dx) > limitX ||
      Math.max(p.y + p.height, q.y + dy + q.height) - Math.min(p.y, q.y + dy) > limitY
    )
      continue
    if (
      left.some((u) =>
        right.some(
          (v) =>
            u.worldX < v.worldX + dx + w(v) + gap &&
            v.worldX + dx < u.worldX + w(u) + gap &&
            u.worldY < v.worldY + dy + h(v) + TITLE + gap &&
            v.worldY + dy < u.worldY + h(u) + TITLE + gap,
        ),
      )
    )
      continue
    shift(right, dx, dy)
    for (const c of right) {
      left.push(c)
      group.set(c.id, left)
    }
  }

  const adjacent = new Map<Block, Link[]>()
  for (const block of group.values()) if (!adjacent.has(block)) adjacent.set(block, [])
  if (adjacent.size === 1) return
  for (const e of links) {
    const left = group.get(e.a.id)!,
      right = group.get(e.b.id)!
    if (left === right) continue
    adjacent.get(left)!.push(e)
    adjacent.get(right)!.push(e)
  }
  const seed = [...adjacent.keys()].sort(
    (a, b) =>
      b.length - a.length ||
      Number(b.some((c) => !c.parentId)) - Number(a.some((c) => !c.parentId)) ||
      adjacent.get(b)!.length - adjacent.get(a)!.length,
  )[0]
  const origin = bounds(seed)
  const x0 = origin.x - Math.floor((limitX - origin.width) / 2)
  const y0 = origin.y - Math.floor((limitY - origin.height) / 2)
  const occupied = seed.map(rect)
  const placed = new Set([seed])
  // Set iteration visits blocks inserted during traversal, giving a BFS.
  for (const block of placed) {
    for (const edge of adjacent.get(block)!) {
      const forward = group.get(edge.a.id) === block
      const a = forward ? edge.a : edge.b,
        b = forward ? edge.b : edge.a
      const next = group.get(b.id)!
      if (placed.has(next)) continue
      const box = bounds(next)
      const desiredX = a.worldX - b.worldX + box.x + (forward ? edge.dx : -edge.dx)
      const desiredY = a.worldY - b.worldY + box.y + (forward ? edge.dy : -edge.dy)
      const x = Math.max(x0, Math.min(x0 + limitX - box.width, desiredX))
      const y = Math.max(y0, Math.min(y0 + limitY - box.height, desiredY))
      const pos = nearest(x, y, box.width, box.height, occupied, gap)
      shift(next, pos.x - box.x, pos.y - box.y)
      for (const c of next) occupied.push(rect(c))
      placed.add(next)
    }
  }
}

// Preserve family order for maps without transfers. Missing parents and
// cycles cannot remove a map from the atlas or cause unbounded recursion.
function familyOrder(cards: Block) {
  const children = new Map<number, Block>()
  const roots: Block = []
  for (const c of cards) children.set(c.id, [])
  for (const c of cards) (children.get(c.parentId) ?? roots).push(c)
  const ordered: Block = [],
    seen = new Set<number>()
  const pending: Block = []
  for (const root of [...roots, ...cards]) {
    if (seen.has(root.id)) continue
    pending.push(root)
    while (pending.length) {
      const c = pending.pop()!
      if (seen.has(c.id)) continue
      seen.add(c.id)
      ordered.push(c)
      const list = children.get(c.id)!
      for (let i = list.length - 1; i >= 0; i--) pending.push(list[i])
    }
  }
  return ordered
}

type Parcel = { cards: Block; box: Rect }
function pack(blocks: Parcel[], width: number, start: number, spacing: number) {
  let x = 0,
    y = start,
    rowHeight = 0
  for (const { cards, box } of blocks) {
    if (x > 0 && x + box.width > width) {
      x = 0
      y += rowHeight + spacing
      rowHeight = 0
    }
    shift(cards, x - box.x, y - box.y)
    x += box.width + spacing
    rowHeight = Math.max(rowHeight, box.height)
  }
  return y + rowHeight
}

export function autoLayout(maps: AtlasMap[], transfers: Transfer[], gap: number, trim = true): AtlasCard[] {
  gap = Number.isFinite(gap) ? Math.max(0, Math.round(gap)) : 0
  const cards: Block = maps.map((map) => {
    const r = artRegion(map, trim)
    const card: AtlasCard = { ...map, worldX: 0, worldY: 0, isolated: false }
    if (r.width !== map.width * map.tileWidth || r.height !== map.height * map.tileHeight) {
      Object.assign(card, { offsetX: r.x, offsetY: r.y, pixelWidth: r.width, pixelHeight: r.height })
    }
    return card
  })
  const byId = new Map(cards.map((c) => [c.id, c]))
  if (byId.size !== cards.length || !cards.every(validMap)) throw new Error('全景地图编号重复或尺寸无效')
  const connections = new Map<number, Link[]>(cards.map((c) => [c.id, []]))
  for (const t of transfers) {
    const a = byId.get(t.sourceMapId),
      b = byId.get(t.targetMapId)
    if (
      !a ||
      !b ||
      a === b ||
      isStory(a) ||
      isStory(b) ||
      !onMap(a, t.sourceX, t.sourceY) ||
      !onMap(b, t.targetX, t.targetY)
    )
      continue
    const edge = link(a, b, t)
    connections.get(a.id)!.push(edge)
    connections.get(b.id)!.push(edge)
  }
  const connected: Parcel[] = [],
    isolated: Parcel[] = []
  const seen = new Set<AtlasCard>()
  for (const first of familyOrder(cards.filter((c) => !isStory(c)))) {
    if (seen.has(first)) continue
    const block = [first],
      links: Link[] = []
    seen.add(first)
    for (const c of block) {
      for (const edge of connections.get(c.id)!) {
        if (edge.a === c) links.push(edge)
        const other = edge.a === c ? edge.b : edge.a
        if (!seen.has(other)) {
          seen.add(other)
          block.push(other)
        }
      }
    }
    if (block.length === 1) {
      first.isolated = true
      isolated.push({ cards: block, box: rect(first) })
    } else {
      arrange(block, links, gap)
      connected.push({ cards: block, box: bounds(block) })
    }
  }
  connected.sort((a, b) => b.box.height - a.box.height)
  let total = 0,
    widest = 0
  for (const { box } of [...connected, ...isolated]) {
    total += (box.width + gap) * (box.height + gap)
    widest = Math.max(widest, box.width)
  }
  const target = Math.max(widest, Math.ceil(Math.sqrt(total * 1.7)))
  const bottom = pack(connected, target, 0, gap + TITLE)
  // Reserve a readable section heading even when fitting hundreds of maps.
  const divider = Math.max(2 * TITLE, Math.ceil(Math.max(target, bottom) * 0.032))
  const end = isolated.length
    ? pack(isolated, target, connected.length ? bottom + divider + gap : 0, gap)
    : bottom
  // Script hubs get their own shelf. Neither their degree nor their size can
  // affect a normal component's seams or the width of the playable area.
  const stories = familyOrder(cards.filter(isStory)).map((c) => ({ cards: [c], box: rect(c) }))
  if (stories.length) {
    const area = stories.reduce((n, p) => n + (p.box.width + gap) * (p.box.height + gap), 0)
    pack(stories, Math.max(target, Math.ceil(Math.sqrt(area * 1.7))), end ? end + divider + gap : 0, gap)
  }
  return cards
}
