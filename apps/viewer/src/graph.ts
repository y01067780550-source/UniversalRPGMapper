import type { UnifiedProject, MapInfo } from '@urm/core'

export interface Node extends MapInfo {
  x: number
  y: number
  count: number
}
export function layout(project: UnifiedProject) {
  const nodes: Node[] = project.maps.map((m) => ({ ...m, x: 0, y: 0, count: 0 }))
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const neighbours = new Map(nodes.map((n) => [n.id, new Set<number>()]))
  const links = new Map<string, { a: Node; b: Node; both: boolean }>()
  for (const edge of project.transfers) {
    const a = byId.get(edge.sourceMapId),
      b = byId.get(edge.targetMapId)
    if (!a || !b) continue
    a.count++
    neighbours.get(a.id)!.add(b.id)
    neighbours.get(b.id)!.add(a.id)
    const back = links.get(b.id + '/' + a.id)
    if (back) back.both = true
    else links.set(a.id + '/' + b.id, { a, b, both: false })
  }
  const visited = new Set<number>()
  let width = 0,
    height = 0
  const islands: Node[] = []
  for (const root of nodes) {
    if (visited.has(root.id)) continue
    visited.add(root.id)
    const layers: Node[][] = [[root]]
    for (let i = 0; i < layers.length; i++)
      for (const n of layers[i]) {
        for (const next of neighbours.get(n.id)!)
          if (!visited.has(next)) {
            visited.add(next)
            ;(layers[i + 1] ??= []).push(byId.get(next)!)
          }
      }
    if (layers.length === 1) {
      islands.push(root)
      continue
    }
    const rows = layers.reduce((n, group) => Math.max(n, group.length), 0)
    layers.forEach((layer, i) =>
      layer.forEach((node, j) => {
        node.x = 110 + 305 * i
        node.y = height + 80 + (j + (rows - layer.length) / 2) * 142
      }),
    )
    height += rows * 142 + 15
    width = Math.max(width, 220 + 305 * (layers.length - 1))
  }
  const cols = Math.ceil(Math.sqrt(islands.length))
  islands.forEach((node, i) => {
    node.x = 110 + (i % cols) * 270
    node.y = height + 80 + Math.floor(i / cols) * 135
  })
  return {
    nodes,
    links: [...links.values()],
    width: Math.max(width, 220 + (cols - 1) * 270),
    height: height + cols * 135,
  }
}

export function paintGraph(ctx: CanvasRenderingContext2D, graph: ReturnType<typeof layout>, active: number) {
  ctx.lineWidth = 2
  for (const { a, b, both } of graph.links) {
    const color = a.id === active || b.id === active ? '#078973' : '#778f9b'
    const vertical = a.x === b.x
    const sign = a.x < b.x ? 1 : -1
    const ax = vertical ? a.x + 68 : a.x + sign * 91,
      ay = vertical ? a.y - 33 : a.y
    const bx = vertical ? b.x + 91 : b.x - sign * 91,
      by = b.y
    const offset = vertical ? 58 : sign * Math.max(50, Math.abs(bx - ax) / 2)
    ctx.beginPath()
    ctx.moveTo(ax, ay)
    ctx.bezierCurveTo(
      vertical ? ax : ax + offset,
      vertical ? ay - 70 : ay,
      vertical ? bx + offset : bx - offset,
      by,
      bx,
      by,
    )
    ctx.strokeStyle = color
    ctx.stroke()
    function arrow(x: number, y: number, angle: number) {
      ctx.save()
      ctx.translate(x, y)
      ctx.rotate(angle)
      ctx.beginPath()
      ctx.moveTo(0, 0)
      ctx.lineTo(-11, -5)
      ctx.lineTo(-11, 5)
      ctx.fillStyle = color
      ctx.fill()
      ctx.restore()
    }
    arrow(bx, by, vertical || sign < 0 ? Math.PI : 0)
    if (both && a !== b) arrow(ax, ay, vertical ? Math.PI / 2 : sign < 0 ? 0 : Math.PI)
  }
  for (const n of graph.nodes) {
    ctx.save()
    ctx.translate(n.x, n.y)
    const on = n.id === active
    ctx.shadowColor = '#19314325'
    ctx.shadowOffsetY = 3
    ctx.shadowBlur = 9
    ctx.beginPath()
    ctx.roundRect(-91, -33, 182, 66, 10)
    ctx.fillStyle = on ? '#087968' : 'white'
    ctx.fill()
    ctx.shadowColor = 'transparent'
    ctx.fillStyle = on ? 'white' : '#162f40'
    ctx.font = 'bold 16px "Microsoft YaHei UI", sans-serif'
    ctx.fillText(n.name, -73, -4, 148)
    ctx.fillStyle = on ? '#c7faea' : '#627988'
    ctx.font = '12px Consolas, "Microsoft YaHei UI", sans-serif'
    ctx.fillText('#' + String(n.id).padStart(3, '0') + '   ·   ' + n.count + ' 个出口', -73, 17)
    ctx.restore()
  }
}
