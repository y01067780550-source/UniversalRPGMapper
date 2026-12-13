import type { UnifiedMap, MapEvent, Transfer } from '@urm/core'

export interface Camera {
  x: number
  y: number
  scale: number
}
export interface Point {
  x: number
  y: number
}
export interface Hit extends Point {
  w: number
  h: number
  title: string
  action: () => void
}
export interface Controls {
  ground: boolean
  upper: boolean
  shadow: boolean
  sprites: boolean
  collision: boolean
  events: boolean
  links: boolean
}
export const kinds = { npc: 'NPC', chest: '宝箱', trigger: '触发器', transfer: '传送', other: '事件' }
const colors = { npc: '#7cf4ff', chest: '#ffda6f', trigger: '#dcabff', other: '#ffffff', transfer: '#77ffd4' }
export function place(
  ctx: CanvasRenderingContext2D,
  map: UnifiedMap,
  camera: Camera,
  size: Point,
  opts: Controls,
  target: Point | undefined,
  title: (id: number) => string,
  choose: (edges: Transfer[]) => void,
  inspect: (event: MapEvent) => void,
  region: { x: number; y: number; width: number; height: number },
) {
  const hits: Hit[] = []
  const { scale: s, x: ox, y: oy } = camera
  const w = map.tileWidth * s,
    h = map.tileHeight * s
  const cx = (i: number) => ox + (i + 0.5) * w,
    cy = (i: number) => oy + (i + 0.5) * h
  const inside = (x: number, y: number) => x > -w && y > -h && x < size.x + w && y < size.y + h
  ctx.save()
  ctx.lineJoin = 'round'
  if (opts.collision) {
    const l = Math.max(region.x / map.tileWidth, Math.floor(-ox / w)),
      t = Math.max(region.y / map.tileHeight, Math.floor(-oy / h))
    const r = Math.min((region.x + region.width) / map.tileWidth, Math.ceil((size.x - ox) / w)),
      b = Math.min((region.y + region.height) / map.tileHeight, Math.ceil((size.y - oy) / h))
    for (let j = t; j < b; j++)
      for (let i = l; i < r; i++) {
        const mask = map.passability[j * map.width + i]
        const x = ox + i * w,
          y = oy + j * h
        ctx.fillStyle = mask === 15 ? '#ea315d78' : mask ? '#ffba4060' : '#26d4a72b'
        ctx.fillRect(x, y, w, h)
        if (w >= 7) {
          ctx.lineWidth = 1
          ctx.strokeStyle = '#0d24314f'
          ctx.strokeRect(x, y, w, h)
          ctx.fillStyle = '#ff4960'
          if (mask & 1) ctx.fillRect(x, y + h - 2, w, 2)
          if (mask & 2) ctx.fillRect(x, y, 2, h)
          if (mask & 4) ctx.fillRect(x + w - 2, y, 2, h)
          if (mask & 8) ctx.fillRect(x, y, w, 2)
        }
      }
  }
  const portals = new Map<string, Transfer[]>()
  for (const edge of map.transfers) {
    const key = edge.sourceX + ',' + edge.sourceY
    if (!portals.has(key)) portals.set(key, [])
    portals.get(key)!.push(edge)
  }
  if (opts.events)
    for (const ev of map.events) {
      if (opts.links && ev.kind === 'transfer' && portals.has(ev.x + ',' + ev.y)) continue
      const x = cx(ev.x),
        y = cy(ev.y)
      if (!inside(x, y)) continue
      const box = Math.max(5, Math.min(w, h) * 0.87)
      const color = colors[ev.kind]
      ctx.beginPath()
      ctx.roundRect(x - box / 2, y - box / 2, box, box, Math.min(5, box / 3))
      ctx.strokeStyle = '#172833c4'
      ctx.lineWidth = 4
      ctx.stroke()
      ctx.strokeStyle = color
      ctx.lineWidth = 2
      ctx.stroke()
      if (box > 16) {
        ctx.fillStyle = color
        ctx.beginPath()
        ctx.arc(x + box / 2 - 1, y - box / 2 + 1, 4, 0, Math.PI * 2)
        ctx.fill()
      }
      hits.push({
        x,
        y,
        w: box,
        h: box,
        title: kinds[ev.kind] + ' · ' + ev.name + '  (' + ev.x + ', ' + ev.y + ')',
        action: () => inspect(ev),
      })
    }
  if (opts.links)
    for (const edges of portals.values()) {
      const e = edges[0]
      const x = cx(e.sourceX),
        y = cy(e.sourceY)
      if (!inside(x, y)) continue
      const label = title(e.targetMapId) + (edges.length > 1 ? ' +' + (edges.length - 1) : '')
      const text = edges
        .map((v) => title(v.targetMapId) + '  (' + v.targetX + ', ' + v.targetY + ')')
        .join('\n')
      const action = () => choose(edges)
      if (e.targetMapId === map.id) {
        ctx.beginPath()
        ctx.setLineDash([6, 4])
        ctx.moveTo(x, y)
        ctx.lineTo(cx(e.targetX), cy(e.targetY))
        ctx.strokeStyle = '#8fffe2'
        ctx.lineWidth = 2
        ctx.stroke()
        ctx.setLineDash([])
      }
      const radius = Math.max(5, Math.min(12, w * 0.42))
      if (w >= 19 && portals.size <= 60) {
        ctx.font = '600 12px "Microsoft YaHei UI",sans-serif'
        const bw = Math.min(130, ctx.measureText(label).width + 21)
        const tx = Math.max(bw / 2 + 6, Math.min(size.x - bw / 2 - 6, x))
        const nearTarget =
          target && Math.abs(cx(target.x) - x) < bw / 2 + 25 && Math.abs(cy(target.y) - y + 39) < h * 0.65 + 15
        const ty = y < 64 || nearTarget ? y + 39 : y - 39
        ctx.beginPath()
        ctx.moveTo(x, y)
        ctx.lineTo(tx, ty)
        ctx.strokeStyle = '#0f2736'
        ctx.lineWidth = 4
        ctx.stroke()
        ctx.strokeStyle = '#8bffe2'
        ctx.lineWidth = 2
        ctx.stroke()
        ctx.beginPath()
        ctx.roundRect(tx - bw / 2, ty - 12, bw, 24, 6)
        ctx.fillStyle = '#122c39f2'
        ctx.fill()
        ctx.lineWidth = 1
        ctx.strokeStyle = '#9ff4dc'
        ctx.stroke()
        ctx.fillStyle = '#effffb'
        ctx.textAlign = 'center'
        ctx.textBaseline = 'middle'
        ctx.fillText(label, tx, ty + 0.5, bw - 12)
        hits.push({ x: tx, y: ty, w: bw, h: 24, title: '前往 ' + text, action })
      }
      ctx.beginPath()
      ctx.arc(x, y, radius, 0, Math.PI * 2)
      ctx.fillStyle = '#006c60'
      ctx.fill()
      ctx.lineWidth = 5
      ctx.strokeStyle = '#102536b5'
      ctx.stroke()
      ctx.lineWidth = 2.5
      ctx.strokeStyle = '#bdeedd'
      ctx.stroke()
      ctx.strokeStyle = 'white'
      ctx.lineWidth = 2
      ctx.lineCap = 'round'
      ctx.beginPath()
      const d = radius * 0.39
      ctx.moveTo(x - d, y)
      ctx.lineTo(x + d, y)
      ctx.lineTo(x, y - d)
      ctx.moveTo(x + d, y)
      ctx.lineTo(x, y + d)
      ctx.stroke()
      hits.push({ x, y, w: 2 * radius + 9, h: 2 * radius + 9, title: '前往 ' + text, action })
    }
  if (target) {
    const x = cx(target.x),
      y = cy(target.y)
    const d = Math.max(21, Math.min(w, h) * 0.65)
    ctx.beginPath()
    ctx.arc(x, y, d, 0, Math.PI * 2)
    ctx.lineWidth = 6
    ctx.strokeStyle = '#201e2ab0'
    ctx.stroke()
    ctx.lineWidth = 3
    ctx.strokeStyle = '#ffe76e'
    ctx.stroke()
    ctx.beginPath()
    ctx.arc(x, y, 4, 0, Math.PI * 2)
    ctx.fillStyle = '#fff383'
    ctx.fill()
  }
  ctx.restore()
  return hits
}
