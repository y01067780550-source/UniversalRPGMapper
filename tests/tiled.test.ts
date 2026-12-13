import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { gzipSync } from 'node:zlib'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { drawMap } from '@urm/core'
import { TiledAdapter } from '@urm/tiled'
import { generateTiled } from './tiled-fixture.js'

async function temporaryProject(t: TestContext) {
  const local = resolve('.local')
  await mkdir(local, { recursive: true })
  const root = await mkdtemp(join(local, 'test-tiled-'))
  t.after(async () => {
    const actual = await realpath(root)
    assert.equal(dirname(actual), await realpath(local))
    assert.equal(basename(actual), basename(root))
    assert.match(basename(actual), /^test-tiled-[a-z0-9]{6}$/i)
    await rm(actual, { recursive: true })
  })
  return root
}

test('Tiled · TMJ/TSJ 与 TMX/TSX 的映射、方向阻挡、动画、事件和跨图传送', async (t) => {
  const root = await temporaryProject(t)
  await generateTiled(root)
  const adapter = new TiledAdapter()
  assert.equal(await adapter.detect(root), true)
  assert.deepEqual(await adapter.listMaps(root), [
    { id: 11, name: '渡口', parentId: 0 },
    { id: 12, name: '小岛', parentId: 11 },
  ])
  const harbor = await adapter.parseMap(root, 11)
  const island = await adapter.parseMap(root, 12)
  for (const map of [harbor, island]) {
    assert.deepEqual(map.warnings, [])
    assert.equal(map.width * map.tileWidth, 512)
    assert.equal(map.height * map.tileHeight, 384)
    assert.deepEqual(
      map.layers.map((l) => l.kind),
      ['ground', 'upper'],
    )
    assert.equal(map.layers[1].offsetX, 0)
    assert.deepEqual(map.layers[0].data.slice(0, 4), [1, 0x80000001, 0x40000001, 0x20000001])
    assert.equal(map.tiles[0x80000001].flipH, true)
    assert.equal(map.tiles[0x40000001].flipV, true)
    assert.equal(map.tiles[0x20000001].flipD, true)
    assert.deepEqual(map.passability.slice(0, 4), [2, 4, 2, 8])
    assert.equal(map.layers[1].data[51], 5)
    assert.equal(map.passability[51], 15)
    assert.deepEqual(
      map.tiles[4].frames.map((f) => [f.duration, f.parts[0].sx, f.parts[0].sy]),
      [
        [250, 103, 1],
        [400, 103, 35],
      ],
    )
    const ref = map.tiles[1].frames[0].parts[0].asset
    assert.equal(ref, 'assets/atlas.png')
    const png = await adapter.loadTilesetAsset(root, ref)
    assert.deepEqual([...png.slice(0, 4)], [137, 80, 78, 71])
    const images = new Map([[ref, await loadImage(Buffer.from(png))]])
    const ctx = createCanvas(512, 384).getContext('2d')
    const pixel = (x: number, y: number) => [...ctx.getImageData(x, y, 1, 1).data]
    assert.deepEqual(drawMap(ctx, map, images), [])
    assert.deepEqual(pixel(4, 4), [239, 68, 68, 255])
    assert.deepEqual(pixel(36, 4), [34, 197, 94, 255])
    assert.deepEqual(pixel(68, 4), [59, 130, 246, 255])
    assert.deepEqual(pixel(100, 20), [34, 197, 94, 255])
    // Open water at (15,0). The bright wave shifts four pixels after 250 ms.
    assert.deepEqual(pixel(485, 9), [74, 155, 179, 255])
    assert.deepEqual(drawMap(ctx, map, images, { time: 250 }), [])
    assert.deepEqual(pixel(485, 9), [40, 120, 149, 255])
  }
  assert.deepEqual(
    harbor.events.map((e) => e.kind),
    ['transfer', 'npc'],
  )
  assert.deepEqual(
    island.events.map((e) => e.kind),
    ['transfer', 'chest'],
  )
  assert.deepEqual(harbor.transfers, [
    { sourceMapId: 11, sourceX: 13, sourceY: 7, targetMapId: 12, targetX: 2, targetY: 4 },
  ])
  assert.deepEqual(island.transfers, [
    { sourceMapId: 12, sourceX: 2, sourceY: 4, targetMapId: 11, targetX: 13, targetY: 7 },
  ])
})

test('Tiled · 负坐标无限地图的 gzip 块与对象锚点使用同一原点', async (t) => {
  const root = await temporaryProject(t)
  const data = gzipSync(Buffer.from([1, 0, 0, 0, 0, 0, 0, 0])).toString('base64')
  await writeFile(
    join(root, 'Map009.tmj'),
    JSON.stringify({
      tilewidth: 16,
      tileheight: 16,
      infinite: true,
      width: 0,
      height: 0,
      tilesets: [{ firstgid: 1, image: 'missing.png', tilewidth: 16, tileheight: 16, columns: 1 }],
      layers: [
        {
          type: 'tilelayer',
          encoding: 'base64',
          compression: 'gzip',
          chunks: [{ x: -2, y: -1, width: 2, height: 1, data }],
        },
        {
          type: 'objectgroup',
          offsetx: 16,
          objects: [
            {
              id: 7,
              type: 'transfer',
              x: -32,
              y: -16,
              properties: [
                { name: 'targetMapId', value: 9 },
                { name: 'targetX', value: -2 },
                { name: 'targetY', value: -1 },
              ],
            },
          ],
        },
      ],
    }),
  )
  const adapter = new TiledAdapter()
  const map = await adapter.parseMap(root, 9)
  assert.deepEqual(map.layers[0].data, [1, 0])
  assert.deepEqual(map.transfers, [
    { sourceMapId: 9, sourceX: 1, sourceY: 0, targetMapId: 9, targetX: 0, targetY: 0 },
  ])
  await assert.rejects(adapter.loadTilesetAsset(root, map.tiles[1].frames[0].parts[0].asset))
})

test('Tiled · 破损文档、缺失图块集、未知扩展、越界资源与解压异常可隔离', async (t) => {
  const root = await temporaryProject(t)
  await writeFile(join(root, '1.tmx'), '<map><layer></map>')
  await writeFile(
    join(root, '2.tmj'),
    JSON.stringify({
      width: 1,
      height: 1,
      tilewidth: 32,
      tileheight: 32,
      properties: [{ name: 'pluginCustom', value: true }],
      tilesets: [
        { firstgid: 1, source: 'missing.tsx' },
        { firstgid: 2, source: '../outside.tsx' },
      ],
      layers: [
        { type: 'tilelayer', data: [1] },
        { type: 'tilelayer', encoding: 'base64', compression: 'zlib', data: 'AAAA' },
        { type: 'objectgroup', objects: [{ id: 1, type: 'transfer' }] },
      ],
    }),
  )
  await writeFile(join(root, 'translation.tmx'), '<tmx version="1.4"><body/></tmx>')
  const adapter = new TiledAdapter()
  assert.equal((await adapter.listMaps(root)).length, 2)
  const invalid = await adapter.parseMap(root, 1)
  assert.match(invalid.warnings.join(' '), /占位图/)
  const map = await adapter.parseMap(root, 2)
  assert.equal(map.transfers.length, 0)
  for (const layer of map.layers) {
    assert.ok(layer.data[0] > 0)
    assert.equal(map.tiles[layer.data[0]], undefined)
  }
  const warnings = map.warnings.join(' ')
  for (const pattern of [/plugincustom/, /missing\.tsx/, /超出工程目录/, /解码失败/, /targetMapId/]) {
    assert.match(warnings, pattern)
  }
  await assert.rejects(adapter.loadTilesetAsset(root, '../outside.png'), /超出工程目录/)
})
