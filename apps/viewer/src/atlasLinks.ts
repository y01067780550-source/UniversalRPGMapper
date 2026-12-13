import { bounds, cellCenter, edgeSide, type AtlasCard, type Transfer } from '@urm/core'

export interface AtlasLink {
  forward: Transfer
  reverse?: Transfer
  edge: boolean
  trunk: boolean
}
export type LinkMode = 'smart' | 'all' | 'selected' | 'trunk' | 'none'
interface Point {
  x: number
  y: number
}
export interface LinkHit extends Point {
  radius: number
  link: AtlasLink
  endpoint: 'source' | 'target' | 'line'
  travel?: Transfer
  tip: string
}

// At overview zoom several hit circles may cover a single cell. Prefer real
// endpoints to the midpoint arrow, then the closest center. An arrival drawn
// on top of a departure at that same cell must not disable the departure.
export function pickHit(hits: LinkHit[], p: Point): LinkHit | undefined {
  let best: LinkHit | undefined
  let distance = Infinity
  for (const hit of hits) {
    const d = (hit.x - p.x) ** 2 + (hit.y - p.y) ** 2
    if (d > hit.radius ** 2) continue
    if (best) {
      const line = hit.endpoint === 'line'
      if (line !== (best.endpoint === 'line')) {
        if (line) continue
      } else if (d > distance || (d === distance && (best.travel || !hit.travel))) continue
    }
    best = hit
    distance = d
  }
  return best
}

interface Options {
  camera: Point & { scale: number }
  width: number
  height: number
  mode: LinkMode
  activeId?: number
  activeLink?: AtlasLink
  lines: boolean
  markers: boolean
  exporting?: boolean
}

// Walk the directory tree once. If the metadata has a parent cycle, use the
// smallest ID in the cycle as its common root rather than following it forever.
function rootIds(cards: Map<number, AtlasCard>) {
  const roots = new Map<number, number>()
  for (const id of cards.keys()) {
    let current = id
    const path = new Map<number, number>()
    while (!roots.has(current) && !path.has(current)) {
      const parent = cards.get(current)?.parentId
      if (!parent) break
      path.set(current, path.size)
      current = parent
    }
    let root = roots.get(current) ?? current
    const cycle = path.get(current)
    if (cycle !== undefined) for (const [node, i] of path) if (i >= cycle) root = Math.min(root, node)
    roots.set(current, root)
    for (const node of path.keys()) roots.set(node, root)
  }
  return roots
}

function valid(card: AtlasCard | undefined, x: number, y: number) {
  return (
    card &&
    Number.isSafeInteger(x) &&
    Number.isSafeInteger(y) &&
    x >= 0 &&
    y >= 0 &&
    x < card.width &&
    y < card.height
  )
}

function pairTransfers(routes: Transfer[]) {
  // A return door is often a cell beyond the arrival point. Index its source
  // cell and inspect just the 13 possible cells in the radius-two diamond.
  const origins = new Map<string, number[]>()
  const key = (from: number, to: number, x: number, y: number) => [from, to, x, y].join('/')
  for (const [i, t] of routes.entries()) {
    const k = key(t.sourceMapId, t.targetMapId, t.sourceX, t.sourceY)
    if (!origins.has(k)) origins.set(k, [])
    origins.get(k)!.push(i)
  }
  const candidates = new Map<number, { index: number; cost: number }[]>()
  for (const [i, t] of routes.entries()) {
    // Consider a map pair in just one direction. Presentation order stays
    // independent of this choice and follows the original transfer list.
    if (t.sourceMapId > t.targetMapId) continue
    const nearby = []
    for (let dx = -2; dx <= 2; dx++) {
      const bound = 2 - Math.abs(dx)
      for (let dy = -bound; dy <= bound; dy++) {
        const k = key(t.targetMapId, t.sourceMapId, t.targetX + dx, t.targetY + dy)
        for (const j of origins.get(k) ?? []) {
          if (j === i) continue
          const r = routes[j]
          const distance = Math.abs(r.targetX - t.sourceX) + Math.abs(r.targetY - t.sourceY)
          if (distance <= 2) nearby.push({ index: j, cost: distance + Math.abs(dx) + Math.abs(dy) })
        }
      }
    }
    if (nearby.length)
      candidates.set(
        i,
        nearby.sort((a, b) => a.cost - b.cost || a.index - b.index),
      )
  }

  const partner = new Map<number, number>()
  function match(i: number, j: number) {
    partner.set(i, j)
    partner.set(j, i)
  }
  // Prefer exact returns, then the closest unused pair. Where several doors
  // share a landing, reassign an earlier pair only if it frees a second pair.
  const starts = Array.from(candidates.keys()).sort(
    (a, b) => candidates.get(a)![0].cost - candidates.get(b)![0].cost,
  )
  for (const i of starts) {
    if (partner.has(i)) continue
    const free = candidates.get(i)!.find((c) => !partner.has(c.index))
    if (free) match(i, free.index)
  }
  for (const start of starts) {
    if (partner.has(start) || routes[start].sourceMapId === routes[start].targetMapId) continue
    const via = new Map<number, number>()
    const queue = [start]
    search: for (const i of queue) {
      for (const { index } of candidates.get(i) ?? []) {
        if (via.has(index)) continue
        via.set(index, i)
        const occupied = partner.get(index)
        if (occupied !== undefined) {
          queue.push(occupied)
          continue
        }
        let j = index
        while (true) {
          const previous = via.get(j)!
          const old = partner.get(previous)
          match(previous, j)
          if (old === undefined) break
          j = old
        }
        break search
      }
    }
  }
  return partner
}

export function buildLinks(cards: AtlasCard[], transfers: Transfer[]): AtlasLink[] {
  const byId = new Map(cards.map((card) => [card.id, card]))
  const roots = rootIds(byId)
  const routes = transfers.filter(
    (t) =>
      valid(byId.get(t.sourceMapId), t.sourceX, t.sourceY) &&
      valid(byId.get(t.targetMapId), t.targetX, t.targetY),
  )
  const partner = pairTransfers(routes)
  const links: AtlasLink[] = []
  for (const [i, forward] of routes.entries()) {
    const j = partner.get(i)
    if (j !== undefined && j < i) continue
    const a = byId.get(forward.sourceMapId)!
    const b = byId.get(forward.targetMapId)!
    const reverse = j === undefined ? undefined : routes[j]
    const edge = a.id !== b.id && Boolean(edgeSide(a, b, forward) || (reverse && edgeSide(b, a, reverse)))
    const trunk = edge || roots.get(a.id) !== roots.get(b.id)
    links.push({ forward, reverse, edge, trunk })
  }
  return links
}

const navy = '#102939'
const palette = {
  oneWay: { stroke: '#ff794e', fill: '#bb421f' },
  boundary: { stroke: '#55ec93', fill: '#04794f' },
  indoor: { stroke: '#48dafa', fill: '#026e96' },
}
type Color = typeof palette.oneWay

function center(card: AtlasCard, x: number, y: number, camera: Options['camera']): Point {
  const p = cellCenter(card, x, y)
  return {
    x: p.x * camera.scale + camera.x,
    y: p.y * camera.scale + camera.y,
  }
}

// Use the full atlas, never the current viewport, to choose the side of a
// curve. Panning across a cropped region must not make its direction change.
function atlasFrame(cards: AtlasCard[], cam: Options['camera']) {
  const box = bounds(cards)
  const left = cam.x + box.x * cam.scale,
    top = cam.y + box.y * cam.scale
  return { left, top, right: left + box.width * cam.scale, bottom: top + box.height * cam.scale }
}

function arcControls(a: Point, b: Point, scale: number, frame: ReturnType<typeof atlasFrame>) {
  const dx = b.x - a.x,
    dy = b.y - a.y
  const length = Math.hypot(dx, dy)
  if (!length) {
    const up = a.y - frame.top,
      down = frame.bottom - a.y
    const r = Math.min(60 * scale, Math.max(up, down) / 2)
    const y = a.y + (up >= 2 * r ? -2 * r : 2 * r)
    return [
      { x: Math.max(frame.left, a.x - r), y },
      { x: Math.min(frame.right, a.x + r), y },
    ]
  }
  // A cubic stays inside the convex hull of its endpoints and controls.
  // Move both controls by the same perpendicular vector so that the midpoint
  // tangent remains parallel to the chord. Reverse or shorten the bend if
  // either control would leave the atlas and get clipped in the exported PNG.
  const limit = Math.min(0.18, (430 * scale) / length)
  function room(sign: number) {
    let amount = limit
    for (const t of [0.32, 0.68]) {
      const x = a.x + t * dx,
        y = a.y + t * dy
      if (dy) amount = Math.min(amount, (sign * dy > 0 ? frame.right - x : x - frame.left) / Math.abs(dy))
      if (dx) amount = Math.min(amount, (sign * dx > 0 ? y - frame.top : frame.bottom - y) / Math.abs(dx))
    }
    return Math.max(0, amount)
  }
  const primary = room(1),
    alternate = primary < limit ? room(-1) : 0
  const bend = primary >= alternate ? primary : -alternate
  return [0.32, 0.68].map((t) => ({ x: a.x + t * dx + dy * bend, y: a.y + t * dy - dx * bend }))
}

function midpoint(a: Point, b: Point, c: Point[]) {
  if (!c.length) return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
  return { x: (a.x + b.x + 3 * (c[0].x + c[1].x)) / 8, y: (a.y + b.y + 3 * (c[0].y + c[1].y)) / 8 }
}

function drawArrow(ctx: CanvasRenderingContext2D, p: Point, angle: number, r: number, color: Color) {
  ctx.save()
  ctx.translate(p.x, p.y)
  ctx.rotate(angle)
  ctx.beginPath()
  ctx.moveTo(r, 0)
  ctx.lineTo(-r * 0.75, -r * 0.8)
  ctx.lineTo(-r * 0.42, 0)
  ctx.lineTo(-r * 0.75, r * 0.8)
  ctx.closePath()
  ctx.lineWidth = 2.5
  ctx.strokeStyle = navy
  ctx.stroke()
  ctx.fillStyle = color.stroke
  ctx.fill()
  ctx.restore()
}

function drawMarker(
  ctx: CanvasRenderingContext2D,
  p: Point,
  r: number,
  angle: number,
  canTravel: boolean,
  color: Color,
) {
  ctx.save()
  ctx.translate(p.x, p.y)
  ctx.beginPath()
  ctx.arc(0, 0, r, 0, 2 * Math.PI)
  ctx.fillStyle = canTravel ? color.fill : navy
  ctx.fill()
  ctx.lineWidth = r < 5 ? 4 : 5
  ctx.strokeStyle = navy
  ctx.stroke()
  ctx.lineWidth = r < 5 ? 1.7 : 2.3
  ctx.strokeStyle = color.stroke
  ctx.stroke()
  ctx.rotate(angle)
  ctx.beginPath()
  if (canTravel && r >= 5) {
    const d = r * 0.39
    ctx.moveTo(-d, 0)
    ctx.lineTo(d, 0)
    ctx.moveTo(0, -d)
    ctx.lineTo(d, 0)
    ctx.lineTo(0, d)
    ctx.strokeStyle = '#ffffff'
    ctx.lineWidth = Math.max(1.5, r * 0.23)
    ctx.stroke()
  } else {
    // A one-way arrival is a bullseye, never an outward arrow.
    ctx.fillStyle = canTravel ? '#ffffff' : color.stroke
    ctx.arc(0, 0, r * 0.36, 0, 2 * Math.PI)
    ctx.fill()
  }
  ctx.restore()
}

export function paintLinks(
  ctx: CanvasRenderingContext2D,
  cards: AtlasCard[],
  links: AtlasLink[],
  opt: Options,
): LinkHit[] {
  const { camera, width, height, mode, activeId, activeLink, exporting } = opt
  const lines = opt.lines && mode !== 'none'
  if ((!lines && !opt.markers) || width <= 0 || height <= 0 || camera.scale <= 0) return []
  const byId = new Map(cards.map((c) => [c.id, c]))
  const frame = atlasFrame(cards, camera)
  const count = new Map<number, number>()
  const hits: LinkHit[] = []
  const inside = (p: Point, margin: number) =>
    p.x >= -margin && p.x <= width + margin && p.y >= -margin && p.y <= height + margin
  const visible = []
  for (const link of links) {
    const t = link.forward
    const source = byId.get(t.sourceMapId),
      target = byId.get(t.targetMapId)
    if (!source || !target) continue
    const selected = activeId === source.id || activeId === target.id
    const show = lines && (mode !== 'trunk' || link.trunk) && (mode !== 'selected' || selected)
    if (!show && !opt.markers) continue
    const a = center(source, t.sourceX, t.sourceY, camera)
    const b = center(target, t.targetX, t.targetY, camera)
    const same = a.x === b.x && a.y === b.y
    const controls =
      show && (same || (link.reverse && !link.edge)) ? arcControls(a, b, camera.scale, frame) : []
    // A cubic is contained by its control hull. Keep segments crossing the
    // viewport even when neither map center or endpoint is on screen.
    const back = link.reverse
    const returnDoor = back && center(target, back.sourceX, back.sourceY, camera)
    const returnLanding = back && center(source, back.targetX, back.targetY, camera)
    const hull = [a, b, ...controls]
    if (returnDoor && returnLanding) hull.push(returnDoor, returnLanding)
    if (
      hull.every((p) => p.x < -18) ||
      hull.every((p) => p.y < -18) ||
      hull.every((p) => p.x > width + 18) ||
      hull.every((p) => p.y > height + 18)
    )
      continue
    const rank = activeLink === link ? 2 : selected && !activeLink ? 1 : 0
    const color = !link.reverse ? palette.oneWay : link.edge ? palette.boundary : palette.indoor
    visible.push({ link, a, b, source, target, show, controls, color, rank, returnDoor, returnLanding })
    for (const id of [source.id, target.id]) count.set(id, (count.get(id) ?? 0) + 1)
  }
  if (!visible.length) return []
  visible.sort((a, b) => a.rank - b.rank)
  ctx.save()
  ctx.beginPath()
  ctx.rect(0, 0, width, height)
  ctx.clip()
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.setLineDash([])
  for (const { link, a, b, source, target, show, controls, color, rank } of visible) {
    if (!show) continue
    const both = !!link.reverse
    ctx.globalAlpha = exporting || rank ? 1 : mode === 'smart' || activeLink ? 0.18 : 0.88
    ctx.beginPath()
    ctx.moveTo(a.x, a.y)
    if (controls.length) ctx.bezierCurveTo(controls[0].x, controls[0].y, controls[1].x, controls[1].y, b.x, b.y)
    else ctx.lineTo(b.x, b.y)
    if (!both) ctx.setLineDash([8, 8])
    const thickness = rank === 2 ? 3.5 : rank || exporting ? 2.8 : 2.1
    ctx.strokeStyle = navy
    ctx.lineWidth = thickness + 2.7
    ctx.stroke()
    ctx.strokeStyle = color.stroke
    ctx.lineWidth = thickness
    ctx.stroke()
    if (!both) ctx.setLineDash([])
    const mid = midpoint(a, b, controls)
    const enough = Math.hypot(a.x - b.x, a.y - b.y) > (both ? 53 : 37) || (a.x === b.x && a.y === b.y)
    if (!enough || !inside(mid, 14)) continue
    const angle = Math.atan2(b.y - a.y, b.x - a.x)
    const r = rank ? 7 : 5.5
    const delta = both ? r * 1.22 : 0
    const shifted = (n: number) => ({ x: mid.x + n * Math.cos(angle), y: mid.y + n * Math.sin(angle) })
    drawArrow(ctx, shifted(delta), angle, r, color)
    if (both) drawArrow(ctx, shifted(-delta), angle + Math.PI, r, color)
    if (!exporting) {
      const travel = activeId === target.id && link.reverse ? link.reverse : link.forward
      hits.push({
        ...mid,
        link,
        endpoint: 'line',
        travel,
        radius: both ? 13 : 10,
        tip: source.name + (both ? ' ↔ ' : ' → ') + target.name,
      })
    }
  }

  // Portals sit above every route and keep their own contrast, even when
  // routes are dimmed. Only display geometry is shared by paired journeys.
  ctx.globalAlpha = 1
  if (opt.markers)
    for (const { link, a, b, source, target, controls, color, rank, returnDoor, returnLanding } of visible) {
      for (const start of [false, true]) {
        const p = start ? a : b,
          card = start ? source : target
        const toward = start ? (controls[0] ?? b) : (controls[1] ?? a)
        const angle = Math.atan2(toward.y - p.y, toward.x - p.x)
        // One bridge per pair. Resolve offset return cells once they separate
        // on screen, so the real doorway can also be clicked at high zoom.
        const alt = start ? returnLanding : returnDoor
        if (alt && link.reverse && inside(alt, 10) && Math.hypot(alt.x - p.x, alt.y - p.y) > 24) {
          drawMarker(ctx, alt, 6, angle, !start, color)
          if (!exporting)
            hits.push({
              ...alt,
              link,
              radius: 9,
              endpoint: start ? 'target' : 'source',
              travel: start ? undefined : link.reverse,
              tip: start ? '返程落点 · 来自 ' + target.name : '返程入口 · 前往 ' + source.name,
            })
        }
        if (!inside(p, 16)) continue
        const cell = Math.min(card.tileWidth, card.tileHeight) * camera.scale
        const compact = cell < 3 && !rank && !exporting
        const dense = count.get(card.id)! > 20 && cell < 22 && rank !== 2
        const radius = compact
          ? Math.min(2.5, Math.max(1.45, cell))
          : dense
            ? Math.max(2.5, Math.min(4.3, cell * 0.25))
            : Math.min(10, Math.max(4.2, cell * 0.51)) + (rank === 2 ? 2 : rank)
        if (!inside(p, radius + 2.5)) continue
        const travel = start ? link.forward : link.reverse
        if (compact) {
          ctx.beginPath()
          ctx.arc(p.x, p.y, radius, 0, Math.PI * 2)
          ctx.fillStyle = color.stroke
          ctx.strokeStyle = navy
          ctx.lineWidth = 1
          ctx.fill()
          ctx.stroke()
        } else drawMarker(ctx, p, radius, angle, !!travel, color)
        if (exporting) continue
        const tip = travel
          ? '前往 ' + (start ? target.name : source.name) + '  (' + travel.targetX + ', ' + travel.targetY + ')'
          : '单向到达点 · 来自 ' + source.name
        hits.push({
          ...p,
          link,
          endpoint: start ? 'source' : 'target',
          travel,
          radius: radius + (dense || compact ? 2 : 4),
          tip,
        })
      }
    }
  ctx.restore()
  // Preserve front-to-back order as the tie breaker for equally close exits.
  return hits.reverse()
}
