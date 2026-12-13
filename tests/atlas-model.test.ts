import assert from 'node:assert/strict'
import { test } from 'node:test'
import { TITLE, type AtlasCard } from '@urm/core'
import {
  cardAt,
  cell,
  decodeLayout,
  encodeLayout,
  exportSize,
  screenRect,
} from '../apps/viewer/src/atlasModel.js'

const a: AtlasCard = {
  id: 1,
  name: '渡口',
  parentId: 0,
  width: 6,
  height: 4,
  tileWidth: 32,
  tileHeight: 48,
  worldX: -96,
  worldY: -24,
  isolated: false,
}
const b: AtlasCard = { ...a, id: 2, name: '小岛', parentId: 1, worldX: 96 }

test('Atlas · layout round-trip restores positions by ID and keeps current project metadata', () => {
  const saved = [
    { ...b, worldX: 201.5 },
    { ...a, worldY: -57.25 },
  ]
  const text = encodeLayout('game-A', saved, 24)
  const data = JSON.parse(text)
  assert.deepEqual(data.maps[0], { id: 2, worldX: 201.5, worldY: -24, pixelWidth: 192, pixelHeight: 192 })
  Object.assign(data.maps[0], { name: 'foreign', parentId: 42, isolated: true })
  assert.deepEqual(decodeLayout('game-A', [a, b], JSON.stringify(data)), {
    cards: [saved[1], saved[0]],
    gap: 24,
  })
  assert.throws(() => decodeLayout('game-B', [a, b], text), /其他游戏目录/)
  assert.deepEqual([a.worldY, b.worldX], [-24, 96])
})

test('Atlas · reject corrupt coordinates, stale geometry, missing IDs and caption-only overlaps', () => {
  const data = JSON.parse(encodeLayout('game', [a, b], 0))
  const [first, second] = data.maps
  const read = (patch: object) => decodeLayout('game', [a, b], JSON.stringify({ ...data, ...patch }))
  assert.throws(() => read({ version: 2 }), /版本/)
  for (const gap of [-1, 0.5, 193]) assert.throws(() => read({ gap }), /间距/)
  for (const worldX of ['0', null, 1e9 + 1]) {
    assert.throws(() => read({ maps: [first, { ...second, worldX }] }), /坐标/)
  }
  assert.throws(() => read({ maps: [first] }), /缺少地图/)
  assert.throws(() => read({ maps: [first, first] }), /编号重复/)
  assert.throws(() => read({ maps: [first, { ...second, pixelHeight: 193 }] }), /尺寸/)
  const collision = { worldX: a.worldX, worldY: a.worldY + 192 + TITLE - 1 }
  assert.throws(() => read({ maps: [first, { ...second, ...collision }] }), /重叠/)
  assert.throws(() => encodeLayout('game', [a, { ...b, ...collision }], 0), /重叠/)
})

test('Atlas · non-square cell centres and caption hit testing use the artwork origin', () => {
  assert.deepEqual(cell(a, 0, 0), { x: -80, y: 0 })
  assert.deepEqual(cell(a, 5, 3), { x: 80, y: 144 })
  const cam = { x: 100, y: 200, scale: 0.5 }
  assert.deepEqual(screenRect(a, cam), { x: 52, y: 188, width: 96, height: 96 })
  assert.equal(cardAt([a, b], cam, { x: 52, y: 152 }), a)
  assert.equal(cardAt([a, b], cam, { x: 52, y: 151 }), undefined)
  assert.equal(cardAt([a, b], cam, { x: 148, y: 188 }), b)
})

test('Atlas · PNG sizing preserves native scale, both axis limits, area cap and isolate heading', () => {
  const small = exportSize([a])
  assert.deepEqual([small.width, small.height, small.camera.scale], [272, 344, 1])
  assert.equal(exportSize([{ ...a, isolated: true }]).height, small.height + TITLE)
  assert.equal(exportSize([{ ...a, width: 1280 }]).width, 16384)
  assert.equal(exportSize([{ ...a, height: 900 }]).height, 16384)
  const large = exportSize([{ ...a, width: 300, height: 200 }])
  const expected = Math.sqrt(48_000_000 / (9680 * 9752))
  assert.equal(large.camera.scale, expected)
  assert.deepEqual([large.width, large.height], [Math.floor(9680 * expected), Math.floor(9752 * expected)])
  assert.ok(large.width * large.height <= 48_000_000)
})
