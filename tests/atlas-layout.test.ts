import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Transfer } from '../packages/core/src/index.js'
import {
  TITLE,
  autoLayout,
  bounds,
  edgeSide,
  moveCard,
  validLayout,
  type AtlasCard,
  type AtlasMap,
} from '../packages/core/src/atlasLayout.js'

const map = (id: number, width = 30, height = 20, parentId = 0, tileWidth = 48, tileHeight = 48): AtlasMap => ({
  id,
  name: 'Map ' + id,
  parentId,
  width,
  height,
  tileWidth,
  tileHeight,
})
const edge = (
  sourceMapId: number,
  sourceX: number,
  sourceY: number,
  targetMapId: number,
  targetX: number,
  targetY: number,
): Transfer => ({ sourceMapId, sourceX, sourceY, targetMapId, targetX, targetY })
const card = (id: number, worldX: number, worldY: number): AtlasCard => ({
  ...map(id, 5, 3, 0, 8, 6),
  isolated: true,
  worldX,
  worldY,
})

test('Atlas · align opposite portal centres at the two-cell boundary, including mixed tile sizes', () => {
  const a = map(1, 20, 12, 0, 48, 32),
    b = map(2, 14, 16, 1, 32, 48)
  const cases = [
    ['east', 'west', edge(1, 17, 6, 2, 2, 5)],
    ['west', 'east', edge(1, 2, 6, 2, 11, 5)],
    ['north', 'south', edge(1, 9, 2, 2, 6, 13)],
    ['south', 'north', edge(1, 9, 9, 2, 6, 2)],
  ] as const
  for (const [side, reverse, t] of cases) {
    assert.equal(edgeSide(a, b, t), side)
    assert.equal(edgeSide(b, a, t), reverse)
    for (const gap of [0, 24]) {
      const [p, q] = autoLayout([a, b], [t], gap)
      assert.ok(validLayout([p, q]))
      if (side === 'east' || side === 'west') {
        assert.equal(q.worldX - p.worldX, side === 'east' ? 20 * 48 + gap : -14 * 32 - gap)
        assert.equal(q.worldY + 5.5 * 48, p.worldY + 6.5 * 32)
      } else {
        assert.equal(q.worldY - p.worldY, side === 'south' ? 12 * 32 + TITLE + gap : -16 * 48 - TITLE - gap)
        assert.equal(q.worldX + 6.5 * 32, p.worldX + 9.5 * 48)
      }
    }
  }
  assert.equal(edgeSide(a, b, edge(1, 16, 6, 2, 2, 5)), undefined)
  assert.equal(edgeSide(a, b, edge(1, 17, 6, 2, 3, 5)), undefined)
  assert.equal(edgeSide(a, b, edge(1, 1, 6, 2, 1, 5)), undefined)
  assert.equal(edgeSide(a, b, edge(1, 20, 6, 2, 0, 5)), undefined)
})

test('Atlas · demo streets stitch before the interior; the inn remains adjacent to its door', () => {
  const maps = [map(1), map(2, 30, 20, 1), map(3, 15, 12, 1), map(4, 30, 20, 1), map(5, 30, 20, 2)]
  const transfers = [
    edge(1, 13, 5, 3, 7, 10),
    edge(1, 1, 11, 2, 27, 11),
    edge(1, 28, 11, 4, 2, 11),
    edge(2, 28, 11, 1, 2, 11),
    edge(2, 6, 1, 5, 6, 17),
    edge(3, 7, 11, 1, 13, 6),
    edge(4, 1, 11, 1, 27, 11),
    edge(5, 6, 18, 2, 6, 2),
  ]
  const input = structuredClone({ maps, transfers })
  for (const gap of [0, 24]) {
    const cards = autoLayout(maps, transfers, gap)
    const [town, lane, inn, port, forest] = cards
    assert.ok(validLayout(cards))
    assert.ok(cards.every((c) => !c.isolated))
    assert.deepEqual(bounds(cards), { x: 0, y: 0, width: 4320 + gap * 2, height: 2064 + gap })
    assert.equal(lane.worldX + 1440 + gap, town.worldX)
    assert.equal(town.worldX + 1440 + gap, port.worldX)
    assert.equal(lane.worldY, port.worldY)
    assert.equal(forest.worldX, lane.worldX)
    assert.equal(forest.worldY + 960 + gap + TITLE, lane.worldY)
    assert.equal(inn.worldX + 7.5 * 48, town.worldX + 13.5 * 48)
    assert.equal(inn.worldY + 576 + gap + TITLE, town.worldY)
    assert.deepEqual(cards, autoLayout(maps, transfers, gap))
  }
  assert.deepEqual({ maps, transfers }, input)
})

test('Atlas · weakly connected components, orphan links and cyclic families retain every card', () => {
  const maps = [
    map(4, 8, 7, 3),
    map(1),
    map(2),
    map(3, 8, 7, 1),
    map(7),
    map(8),
    map(5, 8, 7, 6),
    map(6, 8, 7, 5),
  ]
  const edges = [
    edge(2, 29, 7, 1, 0, 7),
    edge(4, 0, 0, 4, 0, 0),
    edge(3, 1, 1, 42, 1, 1),
    edge(3, 1, 1, 1, 30, 1),
    edge(6, 0.5, 1, 1, 1, 1),
    edge(8, 5, 5, 7, 9, 8),
  ]
  const cards = autoLayout(maps, edges, 24)
  assert.ok(validLayout(cards))
  assert.deepEqual(
    cards.map((c) => c.id),
    maps.map((m) => m.id),
  )
  const isolates = cards.filter((c) => c.isolated).sort((a, b) => a.worldY - b.worldY || a.worldX - b.worldX)
  assert.deepEqual(
    isolates.map((c) => c.id),
    [3, 4, 5, 6],
  )
  const main = bounds(cards.filter((c) => !c.isolated))
  assert.ok(bounds(isolates).y >= main.y + main.height + 2 * TITLE)
  assert.deepEqual(autoLayout([], [], 0), [])
  assert.deepEqual(bounds([]), { x: 0, y: 0, width: 0, height: 0 })
})

test('Atlas · a direct seam wins a contested slot without hiding the other destinations', () => {
  const maps = [map(1), map(2), map(3), map(4)]
  const edges = [
    edge(1, 27, 11, 4, 2, 11),
    edge(1, 28, 11, 3, 1, 11),
    edge(1, 29, 11, 2, 0, 11),
    edge(4, 27, 11, 1, 2, 11),
  ]
  const cards = autoLayout(maps, edges, 24)
  assert.equal(cards[0].worldX + 1440 + 24, cards[1].worldX)
  assert.equal(cards[0].worldY, cards[1].worldY)
  assert.ok(cards.every((c) => !c.isolated))
  assert.ok(validLayout(cards))
})

test('Atlas · persisted layouts reject invalid geometry, duplicate IDs and caption-only collisions', () => {
  const a = card(1, -10, -12),
    b = card(2, -10, -12 + 18 + TITLE)
  assert.ok(validLayout([a, b]))
  assert.deepEqual(bounds([a, b]), { x: -10, y: -12 - TITLE, width: 40, height: 180 })
  for (const bad of [
    { id: 1 },
    { width: 0 },
    { height: 1.5 },
    { tileWidth: -1 },
    { tileHeight: NaN },
    { worldX: Infinity },
    { worldY: b.worldY - 1 },
    { worldY: NaN },
    { isolated: undefined },
  ]) {
    assert.equal(validLayout([a, { ...b, ...bad } as AtlasCard]), false)
  }
  assert.equal(validLayout([null] as unknown as AtlasCard[]), false)
  assert.throws(() => autoLayout([a, a], [], 24))
})

test('Atlas · drag projection minimises Euclidean displacement across corners and Shift snapping', () => {
  // Compare the projection with an independent exhaustive search on an integer grid.
  // The integer query and obstacle boundaries make the unsnapped optimum integral too.
  const fixed = [card(1, 0, 0), card(2, 40, 50), card(3, -40, 50), card(4, 0, 140)]
  const cards = [...structuredClone(fixed), card(5, 160, 0)]
  for (const snap of [false, true])
    for (const [x, y] of [
      [0, 5],
      [34, 58],
      [21, 121],
      [12, 18],
      [-22, 164],
      [63, 17],
    ]) {
      moveCard(cards, 5, x, y, snap)
      const moved = cards[4]
      assert.ok(validLayout(cards))
      if (snap) {
        assert.ok(Number.isInteger(moved.worldX / 8))
        assert.ok(Number.isInteger(moved.worldY / 6))
      }
      let best = Infinity
      for (let i = -128; i <= 160; i += snap ? 8 : 1)
        for (let j = -144; j <= 276; j += snap ? 6 : 1) {
          if (fixed.some((c) => Math.abs(i - c.worldX) < 40 && Math.abs(j - c.worldY) < 90)) continue
          best = Math.min(best, (x - i) ** 2 + (y - j) ** 2)
        }
      assert.equal((x - moved.worldX) ** 2 + (y - moved.worldY) ** 2, best)
    }
  assert.deepEqual(cards.slice(0, 4), fixed)
  moveCard(cards, 5, 172.25, -44.5, false)
  assert.deepEqual([cards[4].worldX, cards[4].worldY], [172.25, -44.5])
  moveCard(cards, 5, NaN, 12, false)
  assert.ok(validLayout(cards))
})

test('Atlas · 500 maps, dense fan-out and long streets fold without dropping or overlapping cards', () => {
  const maps = Array.from({ length: 500 }, (_, i) => map(i + 1))
  for (const mode of ['chain', 'hub', 'isolates']) {
    const transfers =
      mode === 'isolates'
        ? []
        : maps.slice(1).map((m) => edge(mode === 'hub' ? 1 : m.id - 1, 29, 11, m.id, 0, 11))
    const cards = autoLayout(maps, transfers, 24)
    assert.equal(cards.length, 500)
    assert.ok(validLayout(cards))
    const box = bounds(cards)
    assert.ok(box.width / box.height > 0.5 && box.width / box.height < 3)
    for (let i = 1; i <= 40; i++) moveCard(cards, i, box.width / 2 + i / 3, box.height / 2 - i / 7, i % 2 === 0)
    assert.ok(validLayout(cards))
    assert.ok(validLayout(JSON.parse(JSON.stringify(cards))))
  }
})
