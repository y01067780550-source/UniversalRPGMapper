import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  TITLE,
  artRegion,
  autoLayout,
  bounds,
  cellCenter,
  edgeSide,
  isStory,
  logicalCell,
  moveCard,
  pixelH,
  pixelW,
  validLayout,
  type AtlasMap,
  type Transfer,
} from '@urm/core'
import { buildLinks } from '../apps/viewer/src/atlasLinks.js'
import {
  cardAt,
  contain,
  decodeLayout,
  encodeLayout,
  exportSize,
  screenRect,
  worldBounds,
} from '../apps/viewer/src/atlasModel.js'

function map(id: number, props: Partial<AtlasMap> = {}): AtlasMap {
  return {
    id,
    name: '地图 ' + id,
    parentId: 0,
    width: 40,
    height: 30,
    tileWidth: 32,
    tileHeight: 48,
    classification: 'playable',
    ...props,
  }
}
function route(
  sourceMapId: number,
  sourceX: number,
  sourceY: number,
  targetMapId: number,
  targetX: number,
  targetY: number,
): Transfer {
  return { sourceMapId, sourceX, sourceY, targetMapId, targetX, targetY }
}

test('剧情区 · 大型中枢不能抢占拼接边或改变孤立区，隐藏后双向与单向关联线均消失', () => {
  const regular = [
    map(1),
    map(2, { parentId: 1, classification: 'parallax', hasParallax: true }),
    map(3, { classification: undefined }),
    map(4, { parentId: 10 }),
  ]
  const stories = [
    map(10, { classification: 'event-only', width: 500, height: 200 }),
    map(11, { classification: 'empty', parentId: 10 }),
  ]
  const maps = [stories[0], ...regular, stories[1]]
  const streets = [route(1, 39, 8, 2, 0, 8), route(2, 12, 29, 3, 12, 0)]
  const transfers = [
    route(1, 39, 8, 10, 0, 8),
    route(10, 0, 8, 1, 39, 8),
    route(4, 12, 9, 11, 0, 0),
    route(10, 10, 20, 10, 42, 2),
    ...Array.from({ length: 36 }, (_, i) => route(10, i, 1, 2, i, 29)),
    ...streets,
  ]
  const before = structuredClone({ maps, transfers })
  for (const gap of [0, 32]) {
    const all = autoLayout(maps, transfers, gap)
    const shown = all.filter((card) => !isStory(card))
    assert.ok(validLayout(all))
    assert.deepEqual(shown, autoLayout(regular, streets, gap))
    assert.equal(shown[3].isolated, true)
    assert.equal(shown[1].worldX, shown[0].worldX + pixelW(shown[0]) + gap)
    assert.equal(shown[2].worldY, shown[1].worldY + pixelH(shown[1]) + TITLE + gap)
    const main = bounds(shown)
    assert.ok(bounds(all.filter(isStory)).y >= main.y + main.height + TITLE)
    assert.equal(buildLinks(all, transfers).length, transfers.length - 1)
    assert.deepEqual(buildLinks(shown, transfers), buildLinks(shown, streets))
    assert.equal(buildLinks(shown, transfers).length, 2)
  }
  assert.deepEqual({ maps, transfers }, before)
})

test('剧情区 · 仅含剧情和空图时可单独排版，隐藏全部后的视口坐标仍有效', () => {
  const maps = Array.from({ length: 80 }, (_, i) =>
    map(i + 1, {
      classification: i % 3 ? 'event-only' : 'empty',
      parentId: i ? i : 80,
      width: 1 + (i % 23),
      height: 1 + (i % 11),
    }),
  )
  const transfers = maps.slice(1).map(({ id }) => route(1, 0, 0, id, 0, 0))
  const all = autoLayout(maps, transfers, 0)
  assert.equal(all.length, maps.length)
  assert.ok(validLayout(all))
  assert.deepEqual(all, autoLayout(maps, [], 0))
  assert.equal(worldBounds(all).y, bounds(all).y - TITLE)
  assert.equal(buildLinks(all, transfers).length, transfers.length)
  const shown = all.filter((card) => !isStory(card))
  assert.deepEqual(shown, [])
  assert.deepEqual(buildLinks(shown, transfers), [])
  assert.ok(Object.values(contain(worldBounds(shown), 900, 600, 24)).every(Number.isFinite))
})

function pair() {
  return [
    map(1, { contentBounds: { minX: 10, minY: 6, maxX: 23, maxY: 15 } }),
    map(2, {
      tileWidth: 48,
      tileHeight: 24,
      contentBounds: { minX: 6, minY: 9, maxX: 15, maxY: 21 },
    }),
  ]
}

test('裁切 · 非方格、不同瓦片尺寸与双轴偏移下，按可见边拼接并保持传送中心对齐', () => {
  const maps = pair()
  const east = route(1, 22, 9, 2, 7, 17)
  const south = route(1, 16, 14, 2, 10, 10)
  for (const t of [east, south]) {
    assert.equal(edgeSide(maps[0], maps[1], t), undefined)
    const [a, b] = autoLayout(maps, [t], 11)
    assert.ok(validLayout([a, b]))
    assert.deepEqual(
      [a.width, a.height, a.offsetX, a.offsetY, pixelW(a), pixelH(a)],
      [40, 30, 320, 288, 448, 480],
    )
    assert.deepEqual(
      [b.width, b.height, b.offsetX, b.offsetY, pixelW(b), pixelH(b)],
      [40, 30, 288, 216, 480, 312],
    )
    const from = cellCenter(a, t.sourceX, t.sourceY)
    const to = cellCenter(b, t.targetX, t.targetY)
    if (t === east) {
      assert.equal(edgeSide(b, a, t), 'west')
      assert.equal(b.worldX, a.worldX + 448 + 11)
      assert.equal(from.y, to.y)
    } else {
      assert.equal(edgeSide(b, a, t), 'north')
      assert.equal(b.worldY, a.worldY + 480 + TITLE + 11)
      assert.equal(from.x, to.x)
    }
    assert.equal(buildLinks([a, b], [t])[0].edge, true)
  }
})

test('裁切 · 拖动后的负数原点、格子边界、屏幕命中与 PNG 导出共享可见矩形', () => {
  const cards = autoLayout([pair()[0]], [], 0)
  moveCard(cards, 1, -810.25, -200.5, false)
  const c = cards[0]
  const camera = { x: 800, y: 300, scale: 0.5 }
  const r = screenRect(c, camera)
  assert.deepEqual(r, { x: 394.875, y: 199.75, width: 224, height: 240 })
  assert.equal(cardAt(cards, camera, r), c)
  assert.equal(cardAt(cards, camera, { x: r.x + r.width, y: r.y }), undefined)
  assert.equal(cardAt(cards, camera, { x: r.x, y: r.y + r.height }), undefined)
  assert.deepEqual(logicalCell(c, c.worldX, c.worldY), { x: 10, y: 6 })
  assert.deepEqual(logicalCell(c, c.worldX + 32, c.worldY + 48), { x: 11, y: 7 })
  for (let x = 10; x <= 23; x++)
    for (let y = 6; y <= 15; y++) {
      const p = cellCenter(c, x, y)
      assert.deepEqual(p, { x: c.worldX + (x - 9.5) * 32, y: c.worldY + (y - 5.5) * 48 })
      assert.deepEqual(logicalCell(c, p.x, p.y), { x, y })
    }
  const png = exportSize(cards)
  assert.deepEqual([png.width, png.height], [448 + 80, 480 + 2 * TITLE + 80])
  assert.deepEqual(screenRect(c, png.camera), { x: 40, y: 40 + 2 * TITLE, width: 448, height: 480 })
})

test('布局文件 · 保留显示偏好、兼容旧全图坐标，拒绝尺寸相同但内容偏移已变的裁切布局', () => {
  const maps = pair()
  const full = autoLayout(maps, [], 24, false)
  const trimmed = autoLayout(maps, [], 24)
  const legacy = encodeLayout('old', full, 24)
  assert.ok(!('view' in JSON.parse(legacy)))
  assert.deepEqual(decodeLayout('current', full, legacy, 'old').cards, full)
  assert.throws(() => decodeLayout('current', trimmed, legacy, 'old'), /尺寸/)
  const view = { trim: true, hideStory: false, sprites: false }
  const saved = encodeLayout('current', trimmed, 24, view)
  const handPlaced = full.map((c) => ({ ...c, worldX: c.worldX - 72.5 }))
  const twoViews = encodeLayout('current', trimmed, 24, view, handPlaced)
  assert.deepEqual(decodeLayout('current', trimmed, twoViews, undefined, () => full).alternate, handPlaced)
  const tampered = JSON.parse(twoViews)
  tampered.alternate[0].worldY = 1e15
  assert.throws(
    () => decodeLayout('current', trimmed, JSON.stringify(tampered), undefined, () => full),
    /超出范围/,
  )
  assert.deepEqual(JSON.parse(saved).view, view)
  assert.deepEqual(decodeLayout('current', trimmed, saved).cards, trimmed)
  for (const offset of ['offsetX', 'offsetY']) {
    const stale = JSON.parse(saved)
    stale.maps[0][offset] += 48
    assert.throws(() => decodeLayout('current', trimmed, JSON.stringify(stale)), /尺寸/)
  }
})

test('裁切 · 远景、旧版地图和非法范围均回退到全图', () => {
  const [a] = pair()
  for (const info of [
    { ...a, hasParallax: true },
    { ...a, parallax: { assetRef: 'sky' } },
    { ...a, classification: undefined },
    { ...a, contentBounds: undefined },
    { ...a, contentBounds: { ...a.contentBounds!, minX: -1 } },
    { ...a, contentBounds: { ...a.contentBounds!, minY: 16 } },
    { ...a, contentBounds: { ...a.contentBounds!, maxX: 40 } },
    { ...a, contentBounds: { ...a.contentBounds!, maxY: 14.5 } },
  ])
    assert.deepEqual(artRegion(info, true), { x: 0, y: 0, width: 1280, height: 1440 })
})
