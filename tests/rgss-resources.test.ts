import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { createCanvas, loadImage, type Image } from '@napi-rs/canvas'
import { assetsOf, drawMap } from '@urm/core'
import { RgssAdapter } from '@urm/rgss'
import { Graphics } from '../packages/adapters/rgss/src/graphics.js'
import { generateRgss } from './rgss-fixture.js'

async function workspace(t: TestContext) {
  await mkdir('.local', { recursive: true })
  const parent = await realpath('.local')
  assert.equal(parent, join(await realpath('.'), '.local'))
  const root = await mkdtemp(join(parent, 'test-rgss-assets-'))
  t.after(async () => {
    const actual = await realpath(root)
    assert.equal(actual, root)
    assert.equal(dirname(actual), parent)
    assert.match(basename(actual), /^test-rgss-assets-[a-z0-9]{6}$/i)
    await rm(actual, { recursive: true })
  })
  return root
}

for (const kind of ['xp', 'vx'] as const) {
  test('RGSS · 损坏的 Extra.rgss3a 不遮蔽 ' + kind.toUpperCase() + ' 的有效地图', async (t) => {
    const root = await workspace(t)
    await generateRgss(root, kind, kind === 'vx')
    await writeFile(join(root, 'Extra.rgss3a'), 'unexpected header')
    const adapter = new RgssAdapter()
    assert.equal(await adapter.detect(root), true)
    assert.equal(await adapter.engineLabel(root), 'RPG Maker ' + kind.toUpperCase())
    assert.equal(await adapter.encryptedArchive(root), kind === 'vx' ? 'Game.rgss2a' : undefined)
    assert.match((await adapter.warnings(root)).join(' '), /Extra\.rgss3a.*(?:加密头|版本|RGSSAD)/)
    assert.equal((await adapter.listMaps(root)).length, 2)
    const map = await adapter.parseMap(root, 2)
    assert.equal(map.transfers[0].targetMapId, 1)
    assert.deepEqual(map.warnings, [])
  })
}

test('RGSS · 文件证据优先于版本，完整数据库优先于单独地图或目录', async (t) => {
  const root = await workspace(t)
  await mkdir(join(root, 'Data'))
  const adapter = new RgssAdapter()
  const add = async (name: string, edition: string) => {
    // These files exercise recognition only. A valid empty Ruby Hash suffices.
    await writeFile(join(root, 'Data', name), Buffer.from([4, 8, 123, 0]))
    assert.ok(await adapter.detect(root))
    assert.equal(await adapter.engineLabel(root), 'RPG Maker ' + edition)
  }
  await writeFile(join(root, 'Game.rgss3a'), 'unreadable')
  assert.ok(await adapter.detect(root))
  assert.equal(await adapter.engineLabel(root), 'RPG Maker VX Ace')
  await assert.rejects(adapter.listMaps(root), /Game\.rgss3a.*RGSSAD/)
  await add('MapInfos.rxdata', 'XP')
  await add('Map001.rvdata', 'VX')
  await add('Map001.rvdata2', 'VX Ace')
  await add('Map001.rxdata', 'XP')
  await add('MapInfos.rvdata', 'VX')
  await add('MapInfos.rvdata2', 'VX Ace')
})

test('XP · 32 像素单格动画和 96×128 四象限动画按图集宽度独立循环', async (t) => {
  const root = await workspace(t)
  await generateRgss(root, 'xp')
  const path = (name: string) => join(root, 'Graphics', 'Autotiles', name)
  const simple = createCanvas(96, 32)
  const c = simple.getContext('2d')
  const colors = ['#ff0000', '#00ff00', '#0000ff']
  for (const [i, color] of colors.entries()) {
    c.fillStyle = color
    c.fillRect(i * 32, 0, 32, 32)
  }
  const standard = createCanvas(192, 128)
  const d = standard.getContext('2d')
  for (let y = 0; y < 8; y++)
    for (let x = 0; x < 12; x++) {
      d.fillStyle = 'rgb(' + x * 20 + ',' + y * 20 + ',128)'
      d.fillRect(x * 16, y * 16, 16, 16)
    }
  await writeFile(path('Tide1.png'), await simple.encode('png'))
  await writeFile(path('Tide2.png'), await standard.encode('png'))
  await unlink(path('Tide3.png'))
  await unlink(path('Tide4.png'))
  await writeFile(path('Tide3.jpg'), await simple.encode('jpeg'))
  await writeFile(path('Tide4.webp'), await standard.encode('webp'))
  const adapter = new RgssAdapter()
  const map = await adapter.parseMap(root, 2)
  assert.deepEqual(map.warnings, [])
  for (const id of [48, 95, 144]) {
    const frames = map.tiles[id].frames
    assert.deepEqual(
      frames.map((f) => f.parts.length),
      [1, 1, 1],
    )
    assert.deepEqual(
      frames.map((f) => f.parts[0].sx),
      [0, 32, 64],
    )
  }
  for (const id of [96, 192]) {
    const frames = map.tiles[id].frames
    assert.deepEqual(
      frames.map((f) => f.parts.length),
      [4, 4],
    )
    assert.deepEqual(
      frames.map((f) => f.parts.map((p) => p.sx)),
      [
        [32, 48, 32, 48],
        [128, 144, 128, 144],
      ],
    )
  }
  const images = new Map<string, Image>()
  for (const ref of assetsOf(map)) images.set(ref, await loadImage(await adapter.loadTilesetAsset(root, ref)))
  const ctx = createCanvas(map.width * 32, map.height * 32).getContext('2d')
  const pixel = (x: number, y: number) => [...ctx.getImageData(x, y, 1, 1).data]
  for (const time of [0, 399, 400, 799, 800, 1200, 2400]) {
    const tick = Math.floor(time / 400)
    assert.deepEqual(drawMap(ctx, map, images, { time }), [])
    const expected = [0, 0, 0, 255]
    expected[tick % 3] = 255
    assert.deepEqual(pixel(8, 8), expected)
    assert.deepEqual(pixel(11 * 32 + 8, 3 * 32 + 8), expected)
    for (let q = 0; q < 4; q++) {
      const x = q % 2,
        y = q >> 1
      assert.deepEqual(pixel(2 * 32 + 8 + x * 16, 4 * 32 + 8 + y * 16), [
        (2 + x + (tick % 2) * 6) * 20,
        (4 + y) * 20,
        128,
        255,
      ])
    }
  }
})

test('XP · WebP VP8 / VP8L 与损坏、截断、超长元数据的尺寸探测', async () => {
  const ref = 'Graphics/Autotiles/strip.webp'
  const size = (data: Buffer) =>
    new Graphics({
      files: [ref],
      archives: [],
      warnings: [],
      has: () => true,
      read: async () => data,
    }).size(ref)
  const webp = (tag: string, body: Buffer) => {
    const bytes = Buffer.alloc(20 + body.length + (body.length % 2))
    bytes.write('RIFF')
    bytes.writeUInt32LE(bytes.length - 8, 4)
    bytes.write('WEBP' + tag, 8)
    bytes.writeUInt32LE(body.length, 16)
    body.copy(bytes, 20)
    return bytes
  }
  assert.deepEqual(await size(webp('VP8 ', Buffer.from('0000009d012ac0008000', 'hex'))), {
    width: 192,
    height: 128,
  })
  const lossless = Buffer.alloc(5)
  lossless[0] = 0x2f
  lossless.writeUInt32LE(95 + (31 << 14), 1)
  assert.deepEqual(await size(webp('VP8L', lossless)), { width: 96, height: 32 })
  const jpeg = Buffer.from('ffd8ffc0000b08008000c001011100', 'hex')
  assert.deepEqual(await size(jpeg), { width: 192, height: 128 })
  assert.equal(await size(jpeg.subarray(0, 11)), undefined)
  assert.equal(await size(webp('VP8X', Buffer.alloc(9))), undefined)
  const long = Buffer.concat([jpeg.subarray(0, 2), Buffer.alloc(1024 * 1024, 255), jpeg.subarray(2)])
  assert.equal(await size(long), undefined)
})
