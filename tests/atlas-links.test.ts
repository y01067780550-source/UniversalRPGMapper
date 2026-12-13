import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createCanvas } from '@napi-rs/canvas'
import type { AtlasCard, Transfer } from '@urm/core'
import { buildLinks, paintLinks, pickHit } from '../apps/viewer/src/atlasLinks.js'

const card = (id: number, parentId = 0): AtlasCard => ({
  id,
  name: '地图' + id,
  parentId,
  width: 20,
  height: 15,
  tileWidth: 48,
  tileHeight: 48,
  worldX: (id - 1) * 1200,
  worldY: 40,
  isolated: false,
})
const cards = [card(1), card(2, 1), card(3)]
function route(from: number, x: number, y: number, to: number, tx: number, ty: number): Transfer {
  return { sourceMapId: from, sourceX: x, sourceY: y, targetMapId: to, targetX: tx, targetY: ty }
}
const forward = route(1, 19, 7, 2, 1, 7)
const back = route(2, 0, 7, 1, 18, 7)
const room = route(1, 6, 7, 2, 8, 7)
const exit = route(2, 8, 7, 1, 6, 7)

test('图集 · 配对分别约束两端曼哈顿距离，并保留原始正反向坐标', () => {
  const nearby = route(2, 9, 8, 1, 5, 6)
  const [pair] = buildLinks(cards, [room, nearby])
  assert.equal(pair.forward, room)
  assert.equal(pair.reverse, nearby)
  assert.equal(pair.edge, false)
  assert.equal(pair.trunk, false)
  for (const bad of [
    route(2, 9, 9, 1, 6, 7),
    route(2, 8, 7, 1, 4, 6),
    route(3, 8, 7, 1, 6, 7),
    route(1, 8, 7, 2, 6, 7),
  ]) {
    const links = buildLinks(cards, [room, bad])
    assert.equal(links.length, 2)
    assert.ok(links.every((l) => !l.reverse))
  }
  const [reverseFirst] = buildLinks(cards, [back, forward])
  assert.equal(reverseFirst.forward, back)
  assert.equal(reverseFirst.reverse, forward)
  assert.ok(reverseFirst.edge && reverseFirst.trunk)
})

test('图集 · 密集入口优先最近配对，必要时重新分配反向通道，单条路线不重复使用', () => {
  const a = route(1, 6, 7, 2, 8, 7),
    b = route(1, 6, 7, 2, 10, 7)
  const r1 = route(2, 8, 7, 1, 6, 7),
    r2 = route(2, 7, 7, 1, 6, 7)
  assert.equal(buildLinks(cards, [a, r2, r1])[0].reverse, r1)
  // b can only use r1, whereas a can move to r2 to accommodate both doors.
  const links = buildLinks(cards, [a, b, r1, r2])
  assert.deepEqual(
    links.map((l) => [l.forward, l.reverse]),
    [
      [a, r2],
      [b, r1],
    ],
  )
})

test('图集 · 缺图和越界连接被忽略，跨目录根为主干，循环父级和同图传送可处理', () => {
  const family = [card(1, 2), card(2, 1), card(3, 1), card(4)]
  const links = buildLinks(family, [
    room,
    route(3, 7, 5, 4, 6, 6),
    route(1, 3, 4, 1, 9, 8),
    route(1, 9, 8, 1, 3, 4),
    route(99, 1, 1, 1, 1, 1),
    route(1, 1, 1, 2, 20, 4),
    route(1, -1, 7, 2, 5, 4),
    route(1, 4, 7, 2, 4, 3.5),
  ])
  assert.deepEqual(
    links.map((l) => l.trunk),
    [false, true, false],
  )
  assert.equal(links[2].reverse?.sourceX, 9)
})

type Options = Parameters<typeof paintLinks>[3]
const camera = { x: 16, y: 0, scale: 0.25 }
function render(routes: Transfer[], options: Partial<Options> = {}, layout = cards, dpr = 1) {
  const canvas = createCanvas(640 * dpr, 240 * dpr)
  const ctx = canvas.getContext('2d')
  ctx.scale(dpr, dpr)
  const links = buildLinks(layout, routes)
  const hits = paintLinks(ctx as unknown as CanvasRenderingContext2D, layout, links, {
    camera,
    width: 640,
    height: 240,
    lines: true,
    markers: true,
    mode: 'smart',
    ...options,
  })
  const pixel = (x: number, y: number) => [...ctx.getImageData(x * dpr, y * dpr, 1, 1).data]
  return { hits, pixel }
}

test('图集 · 混合格尺寸和双倍像素密度下，热点按格心投影，反向跳转不复用正向坐标', () => {
  const layout = [cards[0], { ...cards[1], tileWidth: 32, tileHeight: 24 }]
  const { hits, pixel } = render([forward, back], { activeId: 2 }, layout, 2)
  const src = hits.find((h) => h.endpoint === 'source')!
  const dst = hits.find((h) => h.endpoint === 'target')!
  assert.deepEqual([src.x, src.y, dst.x, dst.y], [250, 100, 328, 55])
  assert.equal(src.travel, forward)
  assert.equal(dst.travel, back)
  assert.equal(hits.find((h) => h.endpoint === 'line')?.travel, back)
  assert.equal(pixel(src.x, src.y)[3], 255)
  assert.equal(pixel(dst.x, dst.y)[3], 255)
  assert.ok(src.radius >= 9)
})

test('图集 · 单向为橙红虚线且落点不可反向，边界双向为绿色直线，室内双向为青色曲线', () => {
  const one = render([forward], { mode: 'all' })
  assert.equal(one.hits.find((h) => h.endpoint === 'target')?.travel, undefined)
  assert.equal(one.hits.find((h) => h.endpoint === 'source')?.travel, forward)
  const samples = Array.from({ length: 19 }, (_, n) => one.pixel(266 + n, 100))
  assert.ok(samples.some(([r, g, b]) => r > g && g > b))
  assert.ok(samples.some((p) => p[3] === 0))
  const two = render([forward, back], { mode: 'all' })
  const [r, g, b] = two.pixel(270, 100)
  assert.ok(g > r && g > b)
  assert.equal(two.hits.find((h) => h.endpoint === 'line')?.y, 100)
  const indoor = render([room, exit], { mode: 'all' })
  const mid = indoor.hits.find((h) => h.endpoint === 'line')!
  assert.ok(mid.y < 70)
  const cyan = indoor.pixel(mid.x, Math.floor(mid.y))
  assert.ok(cyan[2] > cyan[1] && cyan[1] > cyan[0])
  assert.equal(indoor.pixel(mid.x, 100)[3], 0)
})

test('图集 · 线条裁切保留从屏幕外穿过视口的连接，智能模式只淡化线，导出不收集热点', () => {
  const opts = { width: 55, camera: { ...camera, x: -247 } }
  const crossing = render([forward, back], opts)
  assert.deepEqual(
    crossing.hits.map((h) => h.endpoint),
    ['line'],
  )
  assert.ok(crossing.pixel(5, 100)[3] > 0)
  assert.equal(crossing.pixel(58, 100)[3], 0)
  const normal = render([forward, back])
  const focus = render([forward, back], { activeId: 2 })
  assert.ok(normal.pixel(270, 100)[3] < focus.pixel(270, 100)[3])
  assert.equal(normal.pixel(250, 100)[3], 255)
  const exported = render([forward, back], { exporting: true })
  assert.deepEqual(exported.hits, [])
  assert.equal(exported.pixel(270, 100)[3], 255)
})

test('图集 · 主干和选中地图筛选独立于端点开关', () => {
  const routes = [forward, back, room, exit]
  const trunk = render(routes, { mode: 'trunk', markers: false })
  assert.deepEqual(
    trunk.hits.map((h) => h.travel),
    [forward],
  )
  const selected = render(routes, { mode: 'selected', activeId: 3, markers: false })
  assert.equal(selected.hits.length, 0)
  assert.equal(render(routes, { mode: 'none' }).hits.length, 4)
  assert.equal(render(routes, { lines: false, markers: false }).hits.length, 0)
})

test('图集 · 放大后可从实际返程格出发，仍只绘制一条双向连线', () => {
  const { hits } = render([forward, back], { camera: { scale: 1, x: -800, y: -300 } })
  assert.equal(hits.filter((h) => h.endpoint === 'line').length, 1)
  const door = hits.find((h) => h.x === 424 && h.y === 100)
  assert.equal(door?.travel, back)
  assert.equal(hits.find((h) => h.x === 472 && h.y === 100)?.travel, back)
  assert.equal(hits.find((h) => h.x === 88 && h.y === 100)?.travel, undefined)
})

test('图集 · 同格单向落点不遮挡出发点，低倍率重叠时优先最近端点', () => {
  const inbound = route(3, 10, 10, 1, 6, 7)
  const adjacent = route(1, 7, 7, 3, 1, 3)
  const { hits } = render([room, inbound, adjacent], { camera: { ...camera, scale: 0.1 } })
  const a = hits.find((h) => h.travel === room)!
  const b = hits.find((h) => h.travel === adjacent)!
  const arrival = hits.find((h) => h.link.forward === inbound && h.endpoint === 'target')!
  const line = hits.find((h) => h.endpoint === 'line')!
  assert.ok(b.x - a.x < a.radius)
  assert.equal(pickHit([arrival], a)?.travel, undefined)
  assert.equal(pickHit(hits, a)?.travel, room)
  assert.equal(pickHit([...hits].reverse(), b)?.travel, adjacent)
  const near = { x: a.x + 1, y: a.y }
  assert.equal(pickHit([{ ...line, ...near }, arrival, a], near), a)
  assert.equal(pickHit(hits, { x: 639, y: 239 }), undefined)
})

test('图集 · 顶缘长弧朝内弯曲，导出保留方向箭头，平移时不改变弧形', () => {
  const layout = [card(1), { ...card(2, 1), worldX: 1500 }]
  const routes = [route(1, 6, 0, 2, 6, 0), route(2, 6, 0, 1, 6, 0)]
  const view = { ...camera, y: 18 }
  const { hits } = render(routes, { camera: view }, layout)
  const mid = hits.find((h) => h.endpoint === 'line')!
  assert.ok(mid.y > 34 && mid.y < 208)
  const png = render(routes, { camera: view, exporting: true }, layout)
  assert.ok(png.pixel(Math.floor(mid.x + 6), Math.floor(mid.y))[3] > 0)
  assert.equal(png.pixel(Math.floor(mid.x), 0)[3], 0)
  const crop = render(routes, { camera: { ...view, y: view.y - 70 } }, layout)
  const arrow = crop.hits.find((h) => h.endpoint === 'line')!
  assert.ok(Math.abs(arrow.y + 70 - mid.y) < 1e-6)
})

test('图集 · 竖向跨图弧线不越过左界，狭长地图约束弧高', () => {
  const vertical = [card(1), { ...card(2, 1), worldX: 0, worldY: 1100 }]
  const up = [route(2, 0, 5, 1, 0, 5), route(1, 0, 5, 2, 0, 5)]
  const verticalHits = render(up, { camera: { x: 5, y: 4, scale: 0.125 } }, vertical).hits
  assert.ok(verticalHits.find((h) => h.endpoint === 'line')!.x > 8)
  const thin = cards.slice(0, 2).map((c) => ({ ...c, height: 7, tileHeight: 4 }))
  const across = [route(1, 6, 3, 2, 6, 3), route(2, 6, 3, 1, 6, 3)]
  const thinHits = render(across, { camera: { ...camera, y: 18 } }, thin).hits
  const y = thinHits.find((h) => h.endpoint === 'line')!.y
  assert.ok(y > 10 && y < 30)
})
