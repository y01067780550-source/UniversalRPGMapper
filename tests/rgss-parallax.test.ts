import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { assetsOf } from '@urm/core'
import { ProjectSession } from '@urm/core/node'
import { RgssAdapter } from '@urm/rgss'
import { AtlasRaster } from '../packages/cli/src/atlasRaster.js'
import { exportMaps } from '../packages/cli/src/export.js'
import { generateRgssParallax } from './rgss-fixture.js'

async function temporary(t: TestContext) {
  await mkdir('.local', { recursive: true })
  const base = await realpath('.local')
  assert.equal(base, join(await realpath('.'), '.local'))
  const root = await mkdtemp(join(base, 'rgss-parallax-'))
  t.after(async () => {
    const dir = await realpath(root)
    assert.equal(dir, root)
    assert.equal(dirname(dir), base)
    assert.match(basename(dir), /^rgss-parallax-[a-z0-9]{6}$/i)
    await rm(dir, { recursive: true })
  })
  return root
}

async function pixels(png: Buffer) {
  const image = await loadImage(png)
  const ctx = createCanvas(image.width, image.height).getContext('2d')
  ctx.drawImage(image, 0, 0)
  const pixel = (x: number, y: number) => [...ctx.getImageData(x, y, 1, 1).data]
  return { width: image.width, height: image.height, pixel }
}

for (const kind of ['ace', 'vx', 'xp'] as const)
  test('RGSS ' + kind + ' · 散落及归档远景、首帧缩略图、未裁切边缘与缺图降级', async (t) => {
    const root = await temporary(t)
    const loose = join(root, '散落'),
      packed = join(root, '归档')
    await generateRgssParallax(loose, kind, false)
    await generateRgssParallax(packed, kind, true)
    const direct = await ProjectSession.fromAdapter(new RgssAdapter(), loose)
    const session = await ProjectSession.fromAdapter(new RgssAdapter(), packed)
    const atlas = await AtlasRaster.open(session, true)
    for (const id of [1, 2, 3, 4, 5, 6, 7, 8]) assert.deepEqual(await direct.read(id), await session.read(id))
    const map = await session.read(1)
    assert.equal(map.classification, 'parallax')
    assert.equal(map.contentBounds, undefined)
    assert.equal(map.stats?.nonEmptyTileCount, 0)
    assert.equal(map.stats?.transferCount, 1)
    assert.deepEqual(map.warnings, [])
    const ref = 'Graphics/Parallaxes/!Harbour.PNG'
    assert.deepEqual(map.parallax, {
      assetRef: ref,
      zeroOrigin: true,
      loopX: true,
      loopY: false,
      showInEditor: false,
    })
    assert.deepEqual(assetsOf(map), [ref])
    assert.deepEqual(await session.asset(ref.toLowerCase()), await readFile(join(loose, ref)))
    await assert.rejects(session.asset('Graphics/Parallaxes/../Tilesets/B.png'))
    const overlay = await session.read(2)
    assert.equal(overlay.classification, 'playable')
    assert.equal(overlay.stats?.nonEmptyTileCount, 1)
    assert.equal(overlay.contentBounds, undefined)
    assert.ok(overlay.parallax)
    const loop = await session.read(3)
    assert.equal(loop.classification, 'parallax')
    assert.deepEqual(loop.parallax, {
      assetRef: 'Graphics/Parallaxes/Tide.jpg',
      zeroOrigin: false,
      loopX: true,
      loopY: true,
      showInEditor: false,
    })
    for (const id of [4, 5, 6, 7]) {
      const bad = await session.read(id)
      assert.equal(bad.parallax, undefined)
      assert.equal(bad.classification, id === 4 ? 'event-only' : 'empty')
      assert.match(bad.warnings.join(' '), /远景图/)
    }
    assert.match((await session.read(5)).warnings.join(' '), /截断/)
    assert.match((await session.read(7)).warnings.join(' '), /总像素超过 67108864/)
    const noTable = await session.read(8)
    assert.equal(noTable.classification, 'parallax')
    assert.equal(session.adapter.isPlaceholder?.(noTable), false)
    const sky = [17, 102, 170, 255],
      dock = [204, 102, 51, 255]
    const thumb = await atlas.thumbnail(2, 1024, { trim: true })
    assert.deepEqual(thumb.warnings, [])
    const full = await pixels(thumb.png)
    assert.deepEqual([full.width, full.height], [640, 384])
    assert.deepEqual(full.pixel(0, 0), sky)
    assert.deepEqual(full.pixel(70, 40), [153, 204, 68, 255])
    assert.deepEqual(full.pixel(639, 383), dock)
    const edge = await pixels((await atlas.tile(1, 1, 0, { trim: true })).png)
    assert.deepEqual([edge.width, edge.height], [128, 384])
    assert.deepEqual(edge.pixel(127, 255), sky)
    assert.deepEqual(edge.pixel(127, 256), dock)
    const tide = await pixels((await atlas.tile(3, 1, 0)).png)
    assert.notDeepEqual(tide.pixel(12, 15), tide.pixel(44, 15))
    assert.deepEqual(tide.pixel(12, 15), tide.pixel(76, 367))
    const output = join(root, '导出')
    await exportMaps(session, output, { map: 1 })
    const png = await pixels(await readFile(join(output, 'Map001.png')))
    assert.deepEqual(png.pixel(0, 0), sky)
    assert.deepEqual(png.pixel(639, 383), dock)
  })

test('RGSS · 解码后超过 96 MiB 的远景图保留分类，缩略图和切片均可见', async (t) => {
  const root = await temporary(t)
  await generateRgssParallax(root, 'ace', false)
  const wide = createCanvas(6144, 4097)
  const ctx = wide.getContext('2d')
  ctx.fillStyle = '#1166aa'
  ctx.fillRect(0, 0, wide.width, wide.height)
  ctx.fillStyle = '#cc6633'
  ctx.fillRect(512, 256, 128, 128)
  const bytes = await wide.encode('png')
  assert.ok(wide.width * wide.height * 4 > 96 * 1024 * 1024 && bytes.length < 1024 * 1024)
  wide.width = wide.height = 1
  await writeFile(join(root, 'Graphics/Parallaxes/!Harbour.PNG'), bytes)
  const session = await ProjectSession.fromAdapter(new RgssAdapter(), root)
  const atlas = await AtlasRaster.open(session, true)
  assert.equal(atlas.manifest.maps.find((m) => m.id === 1)?.classification, 'parallax')
  const [thumb, edge] = await Promise.all([atlas.thumbnail(1, 128), atlas.tile(1, 1, 0)])
  assert.deepEqual([...thumb.warnings, ...edge.warnings], [])
  const small = await pixels(thumb.png)
  assert.deepEqual([small.width, small.height], [128, 77])
  assert.deepEqual(small.pixel(0, 0), [17, 102, 170, 255])
  assert.deepEqual(small.pixel(127, 76), [204, 102, 51, 255])
  assert.deepEqual((await pixels(edge.png)).pixel(127, 256), [204, 102, 51, 255])
})
