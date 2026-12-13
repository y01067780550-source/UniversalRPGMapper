import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { RpgMakerAdapter, RpgMakerDecoder } from '@urm/mv-mz'
import { assetsOf, drawMap, type UnifiedMap } from '@urm/core'
import { generateMaker, quarterColor } from './maker-fixture.js'

async function fresh(t: TestContext) {
  await mkdir('.local', { recursive: true })
  const local = await realpath('.local')
  assert.equal(local, join(await realpath('.'), '.local'))
  const dir = await mkdtemp(join(local, 'maker-'))
  t.after(async () => {
    const actual = await realpath(dir)
    assert.equal(actual, dir)
    assert.equal(dirname(actual), local)
    assert.match(basename(actual), /^maker-[A-Za-z0-9]{6}$/)
    await rm(actual, { recursive: true })
  })
  return dir
}

function quarters(map: UnifiedMap, id: number, frame = 0) {
  const parts = map.tiles[id].frames[frame].parts
  assert.equal(parts.length, 4)
  for (const [i, p] of parts.entries()) {
    assert.deepEqual([p.dx, p.dy, p.sw, p.sh, p.dw, p.dh], [24 * (i % 2), 24 * (i >> 1), 24, 24, 24, 24])
  }
  return parts.map((p) => [p.sx / 24, p.sy / 24])
}

for (const kind of ['mv', 'mz'] as const) {
  test(
    kind + ' detects the layout, decrypts in memory, resolves all nine sheets and scans events',
    async (t) => {
      const root = await fresh(t)
      const adapter = new RpgMakerAdapter()
      assert.equal(await adapter.detect(root), false)
      await generateMaker(root, kind)
      assert.equal(await adapter.detect(root), true)
      assert.deepEqual(await adapter.listMaps(root), [
        { id: 1, name: '图块图鉴', parentId: 0 },
        { id: 2, name: '侧室', parentId: 1 },
      ])
      assert.deepEqual(await adapter.warnings(root), [])
      const map = await adapter.parseMap(root, 1)
      assert.deepEqual(map.warnings, [])
      assert.deepEqual([map.width, map.height, map.tileWidth, map.tileHeight], [8, 3, 48, 48])
      assert.deepEqual(
        map.events.map((e) => e.kind),
        ['transfer', 'npc', 'chest', 'trigger'],
      )
      assert.deepEqual(map.transfers, [
        { sourceMapId: 1, sourceX: 7, sourceY: 1, targetMapId: 2, targetX: 1, targetY: 1 },
      ])
      assert.deepEqual((await adapter.parseMap(root, 2)).transfers, [
        { sourceMapId: 2, sourceX: 1, sourceY: 1, targetMapId: 1, targetX: 7, targetY: 1 },
      ])

      const ids = [2048, 2817, 4367, 5912, 1545, 129, 266, 640, 895]
      const ctx = createCanvas(1, 1).getContext('2d')
      for (const [slot, id] of ids.entries()) {
        const ref = map.tiles[id].frames[0].parts[0].asset
        const before = await readFile(join(root, ref))
        const decoded = await adapter.loadTilesetAsset(root, ref)
        assert.deepEqual([...decoded.slice(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10])
        if (slot === 0) {
          assert.ok(ref.endsWith(kind === 'mv' ? '.rpgmvp' : '.png_'))
          assert.equal(before.length - decoded.length, 16)
          const copy = Buffer.from(before)
          const decoder = new RpgMakerDecoder()
          assert.throws(() => decoder.decode(copy, '00'.repeat(16)), /解密/)
          assert.deepEqual(copy, before)
          assert.deepEqual(await adapter.loadTilesetAsset(root, ref.replace(/\.[^/.]+$/, '.png')), decoded)
        } else {
          assert.deepEqual(Buffer.from(decoded), before)
        }
        const image = await loadImage(Buffer.from(decoded))
        ctx.drawImage(image, 64, 96, 1, 1, 0, 0, 1, 1)
        assert.deepEqual([...ctx.getImageData(0, 0, 1, 1).data], quarterColor(slot, 2, 4))
        assert.deepEqual(await readFile(join(root, ref)), before)
      }
      await assert.rejects(adapter.loadTilesetAsset(root, '../outside.png'), /无效/)
    },
  )
}

test('MV quarter selection, A1 animation, Z stacks, counter lips and directional blocking', async (t) => {
  const root = await fresh(t)
  await generateMaker(root, 'mv')
  const map = await new RpgMakerAdapter().parseMap(root, 1)
  assert.deepEqual(quarters(map, 2048), [
    [2, 4],
    [1, 4],
    [2, 3],
    [1, 3],
  ])
  assert.deepEqual(
    map.tiles[2048].frames.map((f) => [f.duration, f.parts[0].sx]),
    [
      [500, 48],
      [500, 144],
      [500, 240],
      [500, 144],
    ],
  )
  assert.deepEqual(quarters(map, 2290), [
    [30, 0],
    [31, 0],
    [30, 1],
    [31, 1],
  ])
  assert.deepEqual(
    map.tiles[2290].frames.map((f) => f.parts[0].sy),
    [0, 48, 96],
  )
  assert.deepEqual(quarters(map, 2191), [
    [12, 0],
    [13, 0],
    [12, 1],
    [13, 1],
  ])
  assert.deepEqual(quarters(map, 2192), [
    [14, 10],
    [13, 10],
    [14, 9],
    [13, 9],
  ])
  assert.equal(map.tiles[2191].frames.length + map.tiles[2192].frames.length, 2)
  assert.deepEqual(quarters(map, 2340), [
    [18, 10],
    [17, 10],
    [18, 9],
    [19, 7],
  ])
  assert.deepEqual(quarters(map, 2817), [
    [2, 0],
    [1, 4],
    [2, 3],
    [1, 3],
  ])
  assert.deepEqual(quarters(map, 4367), [
    [0, 0],
    [3, 0],
    [0, 3],
    [3, 3],
  ])
  assert.deepEqual(quarters(map, 5912), [
    [2, 4],
    [3, 4],
    [2, 3],
    [3, 3],
  ])
  assert.deepEqual(quarters(map, 6272), [
    [2, 8],
    [1, 8],
    [2, 7],
    [1, 7],
  ])
  for (const [id, x, y] of [
    [1545, 1, 1],
    [129, 9, 0],
    [266, 2, 1],
    [640, 8, 0],
    [895, 7, 15],
  ]) {
    const [p] = map.tiles[id].frames[0].parts
    assert.deepEqual([p.sx, p.sy, p.sw, p.sh], [48 * x, 48 * y, 48, 48])
  }
  assert.deepEqual(map.layers.map((l) => l.data[13]).filter(Boolean), [1, 2816, 15, 514, 257])
  assert.equal(map.layers.find((l) => l.kind === 'shadow')?.data[11], 9)
  assert.deepEqual(map.passability.slice(11, 16), [10, 0, 5, 6, 10])
  assert.deepEqual(
    map.tiles[2862].frames[0].parts.map((p) => [p.sx, p.sy, p.dy, p.sh]),
    [
      [0, 48, 0, 24],
      [72, 48, 0, 24],
      [0, 72, 24, 24],
      [0, 120, 36, 12],
      [72, 72, 24, 24],
      [72, 120, 36, 12],
    ],
  )
  const lip = map.layers.find((l) => l.kind === 'auto' && l.data[20])!.data[20]
  assert.deepEqual(
    map.tiles[lip].frames[0].parts.map((p) => [p.sx, p.sy, p.dy, p.sh]),
    [
      [0, 132, 0, 12],
      [72, 132, 0, 12],
    ],
  )
})

test('MZ reports unknown fields, missing assets, invalid shapes, bad headers and dynamic transfers', async (t) => {
  const root = await fresh(t)
  await generateMaker(root, 'mz')
  const source = join(root, 'data', 'Map001.json')
  const map = JSON.parse(await readFile(source, 'utf8'))
  map.PluginData = { custom: true }
  map.data[0] = 4352 + 16
  map.events[1].pages.push({
    list: [
      { code: 201, parameters: [1, 200, 7, 3, 0, 0] },
      { code: 201, parameters: [0, 2, 1, 1, 0, 0] },
      { code: 201, parameters: [0, 2, 2, 0, 0, 0] },
    ],
  })
  await writeFile(source, JSON.stringify(map))
  const db = join(root, 'data', 'Tilesets.json')
  const sets = JSON.parse(await readFile(db, 'utf8'))
  sets[1].tilesetNames[5] = 'Missing'
  await writeFile(db, JSON.stringify(sets))
  const file = join(root, 'img', 'tilesets', 'A1.png_')
  const bytes = await readFile(file)
  bytes[0] ^= 1
  await writeFile(file, bytes)

  const adapter = new RpgMakerAdapter()
  const parsed = await adapter.parseMap(root, 1)
  for (const word of ['PluginData', 'Missing', '形状', '变量'])
    assert.ok(parsed.warnings.some((w) => w.includes(word)))
  assert.equal(parsed.tiles[129], undefined)
  assert.equal(parsed.tiles[4368], undefined)
  assert.deepEqual(
    parsed.transfers.map((e) => [e.targetMapId, e.targetX, e.targetY]),
    [
      [2, 1, 1],
      [2, 2, 0],
    ],
  )
  await assert.rejects(adapter.loadTilesetAsset(root, 'img/tilesets/A1.png_'), /加密头异常/)
  const images = new Map<string, Awaited<ReturnType<typeof loadImage>>>()
  for (const ref of assetsOf(parsed)) {
    if (!ref.endsWith('.png_'))
      images.set(ref, await loadImage(Buffer.from(await adapter.loadTilesetAsset(root, ref))))
  }
  const ctx = createCanvas(8 * 48, 3 * 48).getContext('2d')
  const issues = drawMap(ctx, parsed, images)
  assert.ok(issues.some((w) => w.includes('A1.png_')))
  // Invalid shape, unreadable encrypted image and missing B sheet use the
  // same placeholder. The valid A2 quarter between them still draws.
  const sample = (cell: number) => [...ctx.getImageData(48 * cell + 12, 12, 1, 1).data]
  for (const cell of [0, 1, 7]) assert.deepEqual(sample(cell), [255, 97, 179, 255])
  assert.deepEqual(sample(2), quarterColor(1, 2, 0))
  assert.equal((await adapter.parseMap(root, 2)).id, 2)
})

test('all 5,239 valid MV/MZ tile IDs and animation frames stay inside their logical sheets', async (t) => {
  const root = await fresh(t)
  await generateMaker(root, 'mz')
  const ids = Array.from({ length: 1023 }, (_, i) => i + 1)
  for (let i = 0; i < 128; i++) ids.push(1536 + i)
  for (let group = 0; group < 128; group++) {
    const fall = group >= 4 && group < 16 && group % 2
    const wall = group >= 48 && (group < 80 || Math.floor(group / 8) % 2)
    const count = fall ? 4 : wall ? 16 : 48
    for (let shape = 0; shape < count; shape++) ids.push(2048 + 48 * group + shape)
  }
  assert.equal(ids.length, 5239)
  const width = 80,
    height = 66
  const data = new Array<number>(width * height * 6).fill(0)
  data.splice(0, ids.length, ...ids)
  await writeFile(
    join(root, 'data', 'Map001.json'),
    JSON.stringify({ width, height, data, tilesetId: 1, events: [] }),
  )
  const limits: Record<string, [number, number]> = {
    A1: [16, 12],
    A2: [16, 12],
    A3: [16, 8],
    A4: [16, 15],
    A5: [8, 16],
  }
  const configPath = join(root, 'data', 'System.json')
  const system = JSON.parse(await readFile(configPath, 'utf8'))
  for (const tileSize of [24, 32, 48]) {
    await writeFile(configPath, JSON.stringify({ ...system, tileSize }))
    const map = await new RpgMakerAdapter().parseMap(root, 1)
    assert.deepEqual(map.warnings, [])
    assert.equal(map.tileWidth, tileSize)
    assert.equal(Object.keys(map.tiles).length, ids.length)
    for (const id of ids) {
      for (const frame of map.tiles[id].frames) {
        for (const { asset, sx, sy, sw, sh } of frame.parts) {
          const [w, h] = limits[basename(asset).split('.')[0]] ?? [16, 16]
          assert.ok(sx >= 0 && sy >= 0 && sx + sw <= w * tileSize && sy + sh <= h * tileSize)
        }
      }
    }
    for (const [first, count] of [
      [2048, 48],
      [4352, 16],
      [2288, 4],
    ]) {
      const addresses = Array.from({ length: count }, (_, i) =>
        JSON.stringify(map.tiles[first + i].frames[0].parts.map((p) => [p.sx, p.sy])),
      )
      assert.equal(new Set(addresses).size, count)
    }
  }
})
