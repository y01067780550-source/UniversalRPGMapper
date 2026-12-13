import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { promisify } from 'node:util'
import { createCanvas, loadImage, type Canvas } from '@napi-rs/canvas'
import { Ajv } from 'ajv'
import {
  artRegion,
  assetsOf,
  autoLayout,
  bounds,
  cellCenter,
  isStory,
  logicalCell,
  validLayout,
  type UnifiedMap,
} from '@urm/core'
import { ProjectSession } from '@urm/core/node'
import { RpgMakerAdapter } from '@urm/mv-mz'
import { buildLinks, paintLinks, pickHit } from '../apps/viewer/src/atlasLinks.js'
import { AtlasRaster } from '../packages/cli/src/atlasRaster.js'
import { serve } from '../packages/cli/src/server.js'
import { generateVisualFixture } from './visual-fixture.js'

async function fixture(t: TestContext, kind: 'mv' | 'mz') {
  await mkdir('.local', { recursive: true })
  const local = await realpath('.local')
  assert.equal(local, join(await realpath('.'), '.local'))
  const dir = await mkdtemp(join(local, 'test-visual-'))
  t.after(async () => {
    const actual = await realpath(dir)
    assert.equal(actual, dir)
    assert.equal(dirname(actual), local)
    assert.match(basename(actual), /^test-visual-[A-Za-z0-9]{6}$/)
    await rm(actual, { recursive: true, maxRetries: 5 })
  })
  const root = join(dir, '星潮港 ' + kind)
  await generateVisualFixture(root, kind)
  return { root, dir, open: () => ProjectSession.fromAdapter(new RpgMakerAdapter(), root) }
}

async function inventory(root: string) {
  const hash = createHash('sha256')
  for (const file of (await readdir(root, { recursive: true, withFileTypes: true })).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    hash.update(file.parentPath).update(file.name)
    if (file.isFile()) hash.update(await readFile(join(file.parentPath, file.name)))
  }
  return hash.digest('hex')
}

const validate = new Ajv({ allErrors: true }).compile<UnifiedMap>(
  JSON.parse(await readFile('packages/core/schema/UnifiedMap.schema.json', 'utf8')),
)
async function raster(bytes: Buffer, w: number, h: number) {
  const img = await loadImage(bytes)
  assert.deepEqual([img.width, img.height], [w, h])
  const c = createCanvas(w, h)
  c.getContext('2d').drawImage(img, 0, 0)
  return c
}
function pixel(c: Canvas, x: number, y: number, expected: string) {
  const p = c.getContext('2d').getImageData(x, y, 1, 1).data
  assert.equal(
    Buffer.from(p).toString('hex'),
    expected.length === 6 ? expected + 'ff' : expected,
    '(' + x + ', ' + y + ')',
  )
}
function digest(c: Canvas, x = 0, y = 0, w = c.width, h = c.height) {
  return createHash('sha256')
    .update(c.getContext('2d').getImageData(x, y, w, h).data)
    .digest('hex')
}
const crop = { minX: 10, minY: 2, maxX: 30, maxY: 10 }
const graphicXs = [168, 312, 456, 600]
function roomPixels(c: Canvas, sprites: boolean, scale = 1) {
  for (const [i, x] of graphicXs.entries())
    pixel(c, x * scale, 312 * scale, sprites ? ['ffe066', '2ebfa0', '3f86da', 'fd674d'][i] : '143e56')
}

for (const kind of ['mv', 'mz'] as const) {
  test(kind + ' · 加密锁定远景、事件页优选与精灵选帧、四种地图分类贯通 IR 和全景栅格', async (t) => {
    const { root, open } = await fixture(t, kind)
    const before = await inventory(root)
    const session = await open()
    const atlas = await AtlasRaster.open(session)
    assert.equal(session.project.engineLabel, 'RPG Maker ' + kind.toUpperCase())
    assert.deepEqual(session.project.warnings, [])
    assert.deepEqual(
      atlas.manifest.maps.map((m) => m.classification),
      ['parallax', 'event-only', 'playable', 'playable', 'empty'],
    )
    assert.equal(atlas.manifest.maps[0].hasParallax, true)
    const maps = await Promise.all([1, 2, 3, 4, 5].map((id) => session.read(id)))
    for (const [i, map] of maps.entries()) {
      assert.ok(validate(map), JSON.stringify(validate.errors))
      assert.equal(map.classification, atlas.manifest.maps[i].classification)
      assert.deepEqual(map.stats, atlas.manifest.maps[i].stats)
      assert.deepEqual(map.contentBounds, atlas.manifest.maps[i].contentBounds)
    }
    assert.deepEqual(
      maps.map(({ stats: s }) => [s?.nonEmptyTileCount, s?.eventCount, s?.transferCount, s?.showPictureCount]),
      [
        [0, 1, 1, 0],
        [0, 3, 3, 3],
        [112, 2, 2, 0],
        [192, 5, 1, 0],
        [0, 0, 0, 0],
      ],
    )
    const [light, story, , room, empty] = maps
    const ref = (kind === 'mv' ? 'www/' : '') + 'img/parallaxes/!sKyLiNe.' + (kind === 'mv' ? 'rpgmvp' : 'png_')
    assert.deepEqual(light.parallax, {
      assetRef: ref,
      zeroOrigin: true,
      loopX: false,
      loopY: false,
      showInEditor: true,
    })
    assert.deepEqual(assetsOf(light), [ref])
    assert.equal((await readFile(join(root, ref))).toString('ascii', 0, 5), 'RPGMV')
    const src = await raster(Buffer.from(await session.asset(ref)), 912, 624)
    const sky = await raster((await atlas.thumbnail(1, 1024, { trim: true })).png, 864, 576)
    assert.equal(digest(sky), digest(src, 0, 0, 864, 576))
    pixel(sky, 0, 0, '161f4c')
    pixel(sky, 621, 156, 'fff2b7')
    pixel(sky, 863, 575, '328aa0')
    for (const map of [light, story, empty]) assert.equal(map.contentBounds, undefined)
    assert.deepEqual(assetsOf(story), [])
    assert.equal(
      digest(await raster((await atlas.thumbnail(2, 1024)).png, 480, 384)),
      digest(createCanvas(480, 384)),
    )
    const [, chest, door, big, npc] = room.events.map((e) => e.graphic)
    assert.deepEqual(chest, { kind: 'tile', tileId: 129 })
    assert.deepEqual(
      [door, big, npc].map((g) => [
        g?.kind,
        g?.characterIndex,
        g?.direction,
        g?.pattern,
        !!g?.isBig,
        !!g?.isObject,
      ]),
      [
        ['character', 5, 6, 2, false, true],
        ['character', 0, 4, 2, true, false],
        ['character', 6, 8, 0, false, false],
      ],
    )
    assert.equal(assetsOf(room).length, 5)
    assert.deepEqual(
      assetsOf(room, { sprites: false }).map((s) => basename(s)),
      ['Cabin.PNG'],
    )
    const shown = await raster((await atlas.thumbnail(4, 1024)).png, 768, 576)
    roomPixels(shown, true)
    roomPixels(await raster((await atlas.thumbnail(4, 1024, { sprites: false })).png, 768, 576), false)
    pixel(shown, 312, 335, '2ebfa0')
    pixel(shown, 312, 336, '143e56')
    pixel(shown, 600, 282, 'ffe580')
    pixel(shown, 600, 329, 'ffb560')
    pixel(shown, 600, 330, '143e56')
    // The wing crosses x=512. Its anchor is outside the second tile.
    pixel(await raster((await atlas.tile(4, 1, 0)).png, 256, 512), 1, 270, '396bb6')
    assert.equal(await inventory(root), before)
  })
}

test('全景 · 隐藏剧情中枢和空白图同步移除关联连线，保留邻接关系与裁切后双向端点', async (t) => {
  const { open } = await fixture(t, 'mz')
  const session = await open()
  const {
    manifest: { maps },
  } = await AtlasRaster.open(session)
  const { transfers } = session.project
  assert.equal(transfers.length, 7)
  const all = autoLayout(maps, transfers, 24, true)
  const playable = autoLayout(
    maps.filter((m) => !isStory(m)),
    transfers,
    24,
    true,
  )
  assert.ok(validLayout(all) && validLayout(playable))
  assert.deepEqual(
    all.filter((c) => !isStory(c)),
    playable,
  )
  assert.equal(all.length, 5)
  assert.deepEqual(
    playable.map((c) => c.id),
    [1, 3, 4],
  )
  assert.ok(bounds(all.filter(isStory)).y >= bounds(playable).y + bounds(playable).height)
  assert.equal(buildLinks(all, transfers).length, 5)
  const links = buildLinks(playable, transfers)
  assert.equal(links.length, 2)
  assert.ok(links.every((l) => l.reverse && l.edge))
  const bridge = playable[1]
  assert.deepEqual(bridge.contentBounds, crop)
  assert.deepEqual(
    [bridge.width, bridge.height, bridge.offsetX, bridge.offsetY, bridge.pixelWidth, bridge.pixelHeight],
    [32, 14, 480, 96, 1008, 432],
  )
  assert.deepEqual(artRegion(bridge, false), { x: 0, y: 0, width: 1536, height: 672 })
  const p = cellCenter(bridge, 11, 6)
  assert.deepEqual(p, { x: bridge.worldX + 72, y: bridge.worldY + 216 })
  assert.deepEqual(logicalCell(bridge, p.x, p.y), { x: 11, y: 6 })
  const map = await session.read(3)
  assert.deepEqual(
    map.events.map((e) => [e.x, e.y]),
    [
      [12, 6],
      [29, 6],
    ],
  )
  const cell = logicalCell(bridge, bridge.worldX + 168, bridge.worldY + 72)
  assert.deepEqual(cell, { x: 13, y: 3 })
  assert.equal(map.passability[cell.y * map.width + cell.x], 15)
  const ctx = createCanvas(1100, 520).getContext('2d')
  const hits = paintLinks(ctx as unknown as CanvasRenderingContext2D, playable, links, {
    camera: { x: 32 - bridge.worldX, y: 32 - bridge.worldY, scale: 1 },
    width: 1100,
    height: 520,
    mode: 'all',
    markers: true,
    lines: true,
  })
  assert.equal(pickHit(hits, { x: 104, y: 248 })?.endpoint, 'target')
  const exit = pickHit(hits, { x: 152, y: 248 })
  assert.deepEqual(exit?.travel, {
    sourceMapId: 3,
    sourceX: 12,
    sourceY: 6,
    targetMapId: 1,
    targetX: 16,
    targetY: 6,
  })
})

test('CLI + HTTP · 关闭事件外观保留 IR，裁切两片按原图像素精确还原且缓存相互独立', async (t) => {
  const { root, dir } = await fixture(t, 'mv')
  const before = await inventory(root)
  const run = (out: string, ...args: string[]) =>
    promisify(execFile)(
      process.execPath,
      ['--import', 'tsx', 'packages/cli/src/main.ts', 'export', root, '-o', out, '--ir', ...args],
      { windowsHide: true, timeout: 30000 },
    )
  const full = join(dir, 'full'),
    off = join(dir, 'off')
  await run(full)
  await run(off, '--map', '4', '--scale', '2', '--no-sprites')
  const read = (dir: string, id: number, extension = 'png') =>
    readFile(join(dir, 'Map00' + id + '.' + extension))
  const bridge: UnifiedMap = JSON.parse((await read(full, 3, 'json')).toString())
  assert.deepEqual(bridge.contentBounds, crop)
  assert.deepEqual([bridge.width, bridge.height], [32, 14])
  const original = await raster(await read(full, 3), 1536, 672)
  pixel(original, 744, 312, '754651')
  pixel(original, 792, 312, 'e4a670')
  pixel(await raster(await read(full, 1), 864, 576), 621, 156, 'fff2b7')
  roomPixels(await raster(await read(full, 4), 768, 576), true)
  roomPixels(await raster(await read(off, 4), 1536, 1152), false, 2)
  assert.deepEqual(
    JSON.parse((await read(off, 4, 'json')).toString()),
    JSON.parse((await read(full, 4, 'json')).toString()),
  )
  const server = await serve(root, 0)
  try {
    const address = server.address()
    assert.ok(address && typeof address !== 'string')
    const api = 'http://127.0.0.1:' + address.port + '/api/'
    const get = async (url: string, w: number, h: number) => {
      const res = await fetch(api + url)
      assert.equal(res.status, 200, url)
      assert.equal(res.headers.get('content-type'), 'image/png')
      return raster(Buffer.from(await res.arrayBuffer()), w, h)
    }
    const map = (await (await fetch(api + 'maps/1')).json()) as UnifiedMap
    assert.ok(map.parallax)
    const background = await get('asset?ref=' + encodeURIComponent(map.parallax.assetRef), 912, 624)
    pixel(background, 621, 156, 'fff2b7')
    const room = 'atlas/4/thumb.png?size=1024'
    for (const sprites of [true, false, true])
      roomPixels(await get(room + (sprites ? '' : '&sprites=0'), 768, 576), sprites)
    const url = 'atlas/3/tile.png?y=0&x='
    for (const [col, w] of [
      [0, 512],
      [1, 496],
    ]) {
      const tile = await get(url + col + '&trim=1', w, 432)
      assert.equal(digest(tile), digest(original, 480 + col * 512, 96, w, 432))
    }
    assert.equal((await fetch(api + url + '2&trim=1')).status, 404)
    const raw = await get(url + '1', 512, 512)
    assert.equal(digest(raw), digest(original, 512, 0, 512, 512))
    const cropped = await get('atlas/3/thumb.png?size=1024&trim=1', 1008, 432)
    assert.equal(digest(cropped), digest(original, 480, 96, 1008, 432))
    await get('atlas/3/thumb.png?size=1024', 1024, 448)
  } finally {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())))
  }
  assert.equal(await inventory(root), before)
})

test('MZ · 无效远景按事件降级，重复与变量传送仍计数，明文循环远景始终在地面下方', async (t) => {
  const { root, open } = await fixture(t, 'mz')
  const path = (id: number) => join(root, 'data', 'Map00' + id + '.json')
  const data = async (id: number) => JSON.parse(await readFile(path(id), 'utf8'))
  const save = (id: number, value: unknown) => writeFile(path(id), JSON.stringify(value))
  const img = join(root, 'img', 'parallaxes')
  const sky = join(img, '!sKyLiNe.png_')
  await writeFile(sky, (await readFile(sky)).subarray(0, 64))
  await save(5, { ...(await data(5)), parallaxName: 'Gone' })
  const story = await data(2)
  const list = story.events[1].pages[0].list
  list.unshift(list[1], { code: 201, indent: 0, parameters: [1, 4, 8, 6, 2, 0] })
  await save(2, story)
  const pattern = createCanvas(16, 16),
    ctx = pattern.getContext('2d')
  ctx.fillStyle = '#ccaabb'
  ctx.fillRect(0, 0, 16, 16)
  ctx.fillStyle = '#66afff'
  ctx.fillRect(0, 0, 4, 4)
  await writeFile(join(img, 'Ripple.PNG'), pattern.toBuffer('image/png'))
  await save(3, {
    ...(await data(3)),
    parallaxName: 'ripple',
    parallaxLoopX: true,
    parallaxLoopY: true,
    parallaxShow: false,
  })
  const room = await data(4)
  room.events[5].pages[0].image.characterName = 'Missing'
  await save(4, room)
  const session = await open()
  const [light, hub, bridge, cabin, empty] = await Promise.all([1, 2, 3, 4, 5].map((id) => session.read(id)))
  assert.equal(light.classification, 'event-only')
  assert.equal(empty.classification, 'empty')
  for (const map of [light, empty]) {
    assert.equal(map.parallax, undefined)
    assert.match(map.warnings.join(' '), /远景图.*默认底色/)
  }
  assert.equal(cabin.events.length, 5)
  assert.equal(cabin.events[4].graphic, undefined)
  assert.match(cabin.warnings.join(' '), /Missing/)
  assert.equal(hub.transfers.length, 3)
  assert.equal(hub.stats?.transferCount, 5)
  assert.equal(hub.stats?.showPictureCount, 3)
  assert.match(hub.warnings.join(' '), /变量/)
  assert.equal(bridge.classification, 'playable')
  assert.equal(bridge.contentBounds, undefined)
  assert.deepEqual(bridge.parallax, {
    assetRef: 'img/parallaxes/Ripple.PNG',
    zeroOrigin: false,
    loopX: true,
    loopY: true,
    showInEditor: false,
  })
  const atlas = await AtlasRaster.open(session)
  const first = await raster((await atlas.tile(3, 0, 0, { trim: true })).png, 512, 512)
  pixel(first, 497, 497, '66afff')
  pixel(first, 504, 504, 'ccaabb')
  const second = await raster((await atlas.tile(3, 1, 0, { trim: true })).png, 512, 512)
  pixel(second, 232, 312, '754651')
})
