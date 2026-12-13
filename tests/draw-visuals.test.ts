import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { test } from 'node:test'
import { createCanvas, loadImage, type Canvas } from '@napi-rs/canvas'
import { assetsOf, drawMap, type MapEvent, type UnifiedMap } from '@urm/core'
import { ProjectSession } from '@urm/core/node'
import { AtlasRaster } from '../packages/cli/src/atlasRaster.js'
import { exportMaps } from '../packages/cli/src/export.js'

function empty(width: number, height: number, size: number): UnifiedMap {
  return {
    id: 1,
    name: '测试图',
    parentId: 0,
    width,
    height,
    tileWidth: size,
    tileHeight: size,
    passability: Array(width * height).fill(0),
    warnings: [],
    events: [],
    transfers: [],
    layers: [{ kind: 'ground', data: Array(width * height).fill(0) }],
    tiles: {},
  }
}
function event(id: number, x: number, y: number, graphic: MapEvent['graphic']): MapEvent {
  return { id, x, y, kind: 'other', name: 'sample', graphic }
}
function solid(width: number, height: number, color: string) {
  const c = createCanvas(width, height)
  const ctx = c.getContext('2d')
  ctx.fillStyle = color
  ctx.fillRect(0, 0, width, height)
  return c
}
function pixel(c: Canvas, x: number, y: number) {
  return [...c.getContext('2d').getImageData(x, y, 1, 1).data]
}
function pixels(c: Canvas, x = 0, y = 0, w = c.width, h = c.height) {
  return createHash('sha256')
    .update(c.getContext('2d').getImageData(x, y, w, h).data)
    .digest('hex')
}
function render(map: UnifiedMap, images: Map<string, Canvas>, sprites = true) {
  const canvas = createCanvas(map.width * map.tileWidth, map.height * map.tileHeight)
  assert.deepEqual(drawMap<Canvas>(canvas.getContext('2d'), map, images, { sprites }), [])
  return canvas
}

test('Parallax · 原点锁定裁边，缺图保留底色，单轴循环且非循环轴铺满', () => {
  const map = empty(4, 3, 8)
  map.parallax = { assetRef: 'sky', zeroOrigin: true, loopX: true, loopY: true, showInEditor: false }
  const canvas = solid(40, 28, '#abcdef')
  const ctx = canvas.getContext('2d')
  const missing = drawMap<Canvas>(ctx, map, new Map())
  assert.equal(missing.length, 1)
  assert.match(missing[0], /远景图.*sky/)
  assert.deepEqual(pixel(canvas, 0, 0), [171, 205, 239, 255])
  const strip = solid(40, 4, '#224466')
  assert.deepEqual(drawMap<Canvas>(ctx, map, new Map([['sky', strip]])), [])
  assert.deepEqual(pixel(canvas, 31, 3), [34, 68, 102, 255])
  assert.deepEqual(pixel(canvas, 32, 3), [171, 205, 239, 255])
  assert.deepEqual(pixel(canvas, 0, 4), [171, 205, 239, 255])
  map.parallax = { assetRef: 'sky', loopX: true }
  const sky = solid(5, 2, '#ffc800')
  sky.getContext('2d').clearRect(1, 0, 1, 2)
  const tiled = render(map, new Map([['sky', sky]]))
  assert.deepEqual(pixel(tiled, 30, 23), [255, 200, 0, 255])
  assert.deepEqual(pixel(tiled, 31, 23), [0, 0, 0, 0])
})

test('Events · 8 人表与单人表准确选帧，物件贴底，角色上移，图块与角色外观可独立关闭', () => {
  const map = empty(4, 2, 48)
  map.layers.push({ kind: 'upper', data: Array(8).fill(0), opacity: 0.125 })
  map.tiles[1] = {
    frames: [
      { duration: 100, parts: [{ asset: 'B', sx: 0, sy: 0, sw: 48, sh: 48, dx: 0, dy: 0, dw: 48, dh: 48 }] },
    ],
  }
  map.events = [
    event(1, 0, 1, { kind: 'character', assetRef: 'ordinary', characterIndex: 5, direction: 4, pattern: 2 }),
    event(2, 1, 1, {
      kind: 'character',
      assetRef: 'ordinary',
      characterIndex: 7,
      direction: 8,
      pattern: 0,
      isObject: true,
    }),
    event(3, 2, 1, {
      kind: 'character',
      assetRef: 'big',
      characterIndex: 6,
      direction: 6,
      pattern: 1,
      isBig: true,
    }),
    event(4, 3, 1, { kind: 'tile', tileId: 1 }),
  ]
  const ordinary = createCanvas(12 * 24, 8 * 30)
  const normal = ordinary.getContext('2d')
  normal.fillStyle = '#ff0000'
  normal.fillRect(5 * 24, 5 * 30, 24, 30)
  normal.fillStyle = '#00ff00'
  normal.fillRect(9 * 24, 7 * 30, 24, 30)
  const big = createCanvas(3 * 46, 4 * 72)
  big.getContext('2d').fillStyle = '#0000ff'
  big.getContext('2d').fillRect(46, 144, 46, 72)
  const images = new Map([
    ['ordinary', ordinary],
    ['big', big],
    ['B', solid(48, 48, '#123456')],
  ])
  assert.deepEqual(assetsOf(map).sort(), ['B', 'big', 'ordinary'])
  assert.deepEqual(assetsOf(map, { sprites: false }), [])
  const visible = render(map, images)
  assert.deepEqual(pixel(visible, 11, 60), [0, 0, 0, 0])
  assert.deepEqual(pixel(visible, 12, 60), [255, 0, 0, 255])
  assert.deepEqual(pixel(visible, 35, 89), [255, 0, 0, 255])
  assert.deepEqual(pixel(visible, 24, 90), [0, 0, 0, 0])
  assert.deepEqual(pixel(visible, 72, 95), [0, 255, 0, 255])
  assert.deepEqual(pixel(visible, 120, 18), [0, 0, 255, 255])
  assert.deepEqual(pixel(visible, 175, 95), [18, 52, 86, 255])
  assert.equal(pixels(render(map, images, false)), pixels(createCanvas(192, 96)))
  map.layers[0].data[0] = 1
  assert.deepEqual(assetsOf(map, { sprites: false }), ['B'])
})

test('Atlas · 计入后续地图的落点，非零偏移裁切与跨切片角色在首屏和缩略图中均准确', async () => {
  const map = empty(36, 21, 32)
  map.layers[0].data[6 * 36 + 14] = map.layers[0].data[15 * 36 + 32] = 1
  map.tiles[1] = {
    frames: [
      { duration: 100, parts: [{ asset: 'B', sx: 0, sy: 0, sw: 32, sh: 32, dx: 0, dy: 0, dw: 32, dh: 32 }] },
    ],
  }
  map.events = [event(1, 25, 10, { kind: 'character', assetRef: 'giant', isBig: true })]
  const later = empty(3, 3, 32)
  later.id = 2
  later.transfers.push({ sourceMapId: 2, sourceX: 1, sourceY: 1, targetMapId: 1, targetX: 10, targetY: 8 })
  const images = new Map([
    ['B', solid(32, 32, '#00ffff')],
    ['giant', solid(3 * 96, 4 * 96, '#ff6021')],
  ])
  const session = await ProjectSession.fromAdapter(
    {
      id: 'fixture',
      detect: async () => true,
      listMaps: async () => [map, later].map(({ id, name, parentId }) => ({ id, name, parentId })),
      parseMap: async (_, id) => structuredClone(id === 1 ? map : later),
      loadTilesetAsset: async (_, ref) => images.get(ref)!.toBuffer('image/png'),
    },
    join(process.cwd(), '.local', 'memory-only'),
  )
  const atlas = await AtlasRaster.open(session)
  const info = atlas.manifest.maps[0]
  assert.deepEqual([info.width, info.height], [36, 21])
  assert.deepEqual(info.contentBounds, { minX: 9, minY: 5, maxX: 33, maxY: 16 })
  assert.equal('hasParallax' in info, false)
  const original = render(map, images)
  const crop = createCanvas(800, 384)
  for (let col = 0; col < 2; col++) {
    const tile = await atlas.tile(1, col, 0, { trim: true })
    assert.deepEqual(tile.warnings, [])
    crop.getContext('2d').drawImage(await loadImage(tile.png), col * 512, 0)
  }
  assert.equal(pixels(crop), pixels(original, 288, 160, 800, 384))
  assert.deepEqual(pixel(crop, 511, 160), [255, 96, 33, 255])
  const thumb = await loadImage((await atlas.thumbnail(1, 1024, { trim: true })).png)
  assert.deepEqual([thumb.width, thumb.height], [800, 384])
  const sample = createCanvas(800, 384)
  sample.getContext('2d').drawImage(thumb, 0, 0)
  assert.equal(pixels(sample), pixels(crop))
  assert.equal((await loadImage((await atlas.thumbnail(1, 1024)).png)).width, 1024)
})

test('Atlas and CLI · 跨越 512 px 切片及 1024 px PNG 分带的精灵和循环远景与整图逐像素一致', async (t) => {
  await mkdir('.local', { recursive: true })
  const parent = await realpath('.local')
  assert.equal(parent, join(await realpath('.'), '.local'))
  const root = await mkdtemp(join(parent, 'test-sprites-'))
  t.after(async () => {
    const actual = await realpath(root)
    assert.equal(actual, root)
    assert.equal(dirname(actual), parent)
    assert.match(basename(actual), /^test-sprites-[a-z0-9]{6}$/i)
    await rm(actual, { recursive: true })
  })
  const source = join(root, 'game')
  await mkdir(source)
  const map = empty(22, 36, 32)
  map.parallax = { assetRef: 'sky', loopX: true, loopY: true }
  const monster = { kind: 'character', assetRef: 'giant', isBig: true } as const
  map.events = [
    event(1, 16, 16, monster),
    event(2, 16, 32, monster),
    event(3, 3, 4, { kind: 'tile', tileId: 2 }),
  ]
  map.tiles[2] = {
    frames: [
      { duration: 100, parts: [{ asset: 'B', sx: 0, sy: 0, sw: 32, sh: 32, dx: 0, dy: 0, dw: 32, dh: 32 }] },
    ],
  }
  const sky = solid(5, 3, '#015a39')
  sky.getContext('2d').fillStyle = '#baf4fe'
  sky.getContext('2d').fillRect(0, 0, 3, 2)
  const images = new Map([
    ['sky', sky],
    ['B', solid(32, 32, '#00ffff')],
    ['giant', solid(3 * 96, 4 * 96, '#ff6021')],
  ])
  const reads: string[] = []
  const session = await ProjectSession.fromAdapter(
    {
      id: 'fixture',
      detect: async () => true,
      listMaps: async () => [{ id: 1, name: map.name, parentId: 0 }],
      parseMap: async () => structuredClone(map),
      loadTilesetAsset: async (_, ref) => {
        reads.push(ref)
        return images.get(ref)!.toBuffer('image/png')
      },
    },
    source,
  )
  const atlas = await AtlasRaster.open(session)
  assert.deepEqual(reads, [])
  assert.equal(atlas.manifest.maps[0].hasParallax, true)
  assert.ok(!JSON.stringify(atlas.manifest).includes('sky'))
  const hidden = await atlas.thumbnail(1, 384, { sprites: false })
  assert.deepEqual(reads, ['sky'])
  const shown = await atlas.thumbnail(1, 384)
  assert.notDeepEqual(shown.png, hidden.png)
  assert.equal((await atlas.thumbnail(1, 384, { sprites: false })).png, hidden.png)
  const original = render(map, images)
  const assembled = createCanvas(original.width, original.height)
  for (let row = 0; row < 3; row++)
    for (let col = 0; col < 2; col++) {
      const tile = await atlas.tile(1, col, row, { trim: true })
      assert.deepEqual(tile.warnings, [])
      assembled.getContext('2d').drawImage(await loadImage(tile.png), col * 512, row * 512)
    }
  assert.equal(pixels(assembled), pixels(original))
  for (const sprites of [false, true]) {
    reads.length = 0
    const result = await exportMaps(session, join(root, 'out'), { sprites })
    assert.deepEqual(result.project.warnings, [])
    if (!sprites) assert.deepEqual(reads, ['sky'])
    const image = await loadImage(await readFile(result.files[0]))
    const file = createCanvas(image.width, image.height)
    file.getContext('2d').drawImage(image, 0, 0)
    assert.equal(pixels(file), pixels(sprites ? original : render(map, images, false)))
  }
})
