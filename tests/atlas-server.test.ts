import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { test } from 'node:test'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import type { AtlasMap, IEngineAdapter } from '@urm/core'
import { AdapterRegistry, ProjectSession } from '@urm/core/node'
import { AtlasError, AtlasRaster } from '../packages/cli/src/atlasRaster.js'
import { serve } from '../packages/cli/src/server.js'
import { generateMaker, quarterColor } from './maker-fixture.js'
import { generateTiled } from './tiled-fixture.js'

async function temporary(run: (root: string) => Promise<void>) {
  await mkdir('.local', { recursive: true })
  const parent = await realpath('.local')
  assert.equal(parent, join(await realpath('.'), '.local'))
  const root = await mkdtemp(join(parent, 'test-atlas-'))
  try {
    await run(root)
  } finally {
    const actual = await realpath(root)
    assert.equal(actual, root)
    assert.equal(dirname(actual), parent)
    assert.match(basename(actual), /^test-atlas-[a-z0-9]{6}$/i)
    await rm(actual, { recursive: true })
  }
}

async function inventory(root: string) {
  const hash = createHash('sha256')
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    hash.update(entry.parentPath).update(entry.name)
    if (entry.isFile()) hash.update(await readFile(join(entry.parentPath, entry.name)))
  }
  return hash.digest('hex')
}

async function testServer(root: string, run: (url: string) => Promise<void>) {
  const before = await inventory(root)
  const server = await serve(root, 0)
  try {
    const address = server.address()
    assert.ok(address && typeof address !== 'string')
    await run('http://127.0.0.1:' + address.port)
  } finally {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())))
  }
  assert.equal(await inventory(root), before)
}

async function readRaster(url: string, width: number, height: number, warning = false) {
  const response = await fetch(url)
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('content-type'), 'image/png')
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.equal(response.headers.get('cross-origin-resource-policy'), 'same-origin')
  const count = response.headers.get('x-atlas-warning-count')
  const encoded = response.headers.get('x-atlas-warnings')
  if (warning) {
    assert.ok(Number(count) > 0 && encoded && encoded.length <= 3500)
    const warnings: string[] = JSON.parse(decodeURIComponent(encoded))
    assert.match(warnings.join(' '), /占位符/)
  } else {
    assert.equal(count, '0')
    assert.equal(encoded, null)
  }
  const png = await loadImage(Buffer.from(await response.arrayBuffer()))
  assert.deepEqual([png.width, png.height], [width, height])
  const ctx = createCanvas(width, height).getContext('2d')
  ctx.drawImage(png, 0, 0)
  return (x: number, y: number) => [...ctx.getImageData(x, y, 1, 1).data]
}

test('Atlas HTTP · 索引只含元数据，保留旧接口与本机只读边界，处理参数和缺图', () =>
  temporary(async (root) => {
    await generateTiled(root)
    await writeFile(
      join(root, '19.tmj'),
      JSON.stringify({
        width: 1,
        height: 1,
        tilewidth: 32,
        tileheight: 32,
        tilesets: [{ firstgid: 1, columns: 1, tilewidth: 32, tileheight: 32, image: '缺失.png' }],
        layers: [{ type: 'tilelayer', data: [1] }],
      }),
    )
    await testServer(root, async (url) => {
      const base = url + '/api/atlas'
      const index = (await (await fetch(base)).json()) as { projectId: string; maps: AtlasMap[] }
      assert.equal(
        index.projectId,
        createHash('sha256')
          .update('tiled\0' + root)
          .digest('hex'),
      )
      assert.equal(index.maps.length, 3)
      assert.deepEqual(
        index.maps.find((m) => m.id === 12),
        {
          id: 12,
          parentId: 11,
          name: '小岛',
          classification: 'playable',
          stats: { nonEmptyTileCount: 216, eventCount: 2, transferCount: 1 },
          contentBounds: { minX: 0, minY: 0, maxX: 15, maxY: 11 },
          width: 16,
          height: 12,
          tileWidth: 32,
          tileHeight: 32,
        },
      )
      assert.equal((await fetch(base, { method: 'POST' })).status, 403)
      assert.equal(
        (await fetch(base + '/11/thumb.png?size=128', { headers: { origin: 'https://example.org' } })).status,
        403,
      )
      for (const tail of [
        '/thumb.png',
        '/thumb.png?size=256',
        '/thumb.png?size=128&size=384',
        '/tile.png?x=1',
        '/tile.png?x=-1&y=0',
        '/tile.png?x=0&y=1.5',
        '/tile.png?x=1e9&y=0',
      ])
        assert.equal((await fetch(base + '/11' + tail)).status, 400)
      for (const tail of ['/11/tile.png?x=1&y=0', '/11/tile.png?x=0&y=1', '/99/thumb.png?size=128'])
        assert.equal((await fetch(base + tail)).status, 404)
      await readRaster(base + '/11/thumb.png?size=128', 128, 96)
      await readRaster(base + '/12/thumb.png?size=384', 384, 288)
      const full = await readRaster(base + '/11/thumb.png?size=1024', 512, 384)
      assert.deepEqual(full(485, 9), [74, 155, 179, 255]) // fixed time 0, before the first animation transition
      const partial = await readRaster(base + '/19/tile.png?x=0&y=0', 32, 32, true)
      assert.deepEqual(partial(5, 5), [255, 97, 179, 255])
      const asset = url + '/api/asset?ref=assets%2Fatlas.png'
      assert.equal((await fetch(asset)).status, 404)
      assert.equal((await fetch(url + '/api/maps/11')).status, 200)
      assert.equal((await fetch(asset)).status, 200)
      const project = (await (await fetch(url + '/api/project')).json()) as { transfers: unknown[] }
      assert.equal(project.transfers.length, 2)
    })
  }))

test('Atlas HTTP · 512 像素边界切开 48 像素图块，裁片拼接连续，坏地图不影响其他地图', () =>
  temporary(async (root) => {
    await generateMaker(root, 'mv')
    const data = join(root, 'www', 'data')
    await writeFile(
      join(data, 'Map003.json'),
      JSON.stringify({
        width: 12,
        height: 12,
        tilesetId: 1,
        scrollType: 0,
        events: [],
        data: Array(12 * 12 * 6)
          .fill(0)
          .fill(1, 0, 12 * 12),
      }),
    )
    await writeFile(join(data, 'Map004.json'), '{')
    await testServer(root, async (url) => {
      const base = url + '/api/atlas'
      const { maps } = (await (await fetch(base)).json()) as { maps: AtlasMap[] }
      assert.equal(maps.length, 4)
      assert.equal(maps.find((m) => m.id === 4)?.width, 1)
      const broken = await readRaster(base + '/4/thumb.png?size=128', 32, 32, true)
      assert.deepEqual(broken(2, 2), [255, 97, 179, 255])
      for (const x of [0, 1])
        for (const y of [0, 1]) {
          const w = x ? 64 : 512,
            h = y ? 64 : 512
          const pixel = await readRaster(base + '/3/tile.png?x=' + x + '&y=' + y, w, h)
          for (const i of [0, 15, 16, w - 1])
            for (const j of [0, 15, 16, h - 1]) {
              assert.deepEqual(
                pixel(i, j),
                quarterColor(
                  5,
                  2 + Math.floor(((512 * x + i) % 48) / 24),
                  Math.floor(((512 * y + j) % 48) / 24),
                ),
              )
            }
        }
    })
  }))

test('Atlas · 只取切片需要的首帧纹理，包括有偏移且锚点在画面外的跨界图块', () =>
  temporary(async (root) => {
    const sprite = createCanvas(64, 32)
    const ctx = sprite.getContext('2d')
    ctx.fillStyle = '#1c5c7d'
    ctx.fillRect(0, 0, 64, 32)
    await writeFile(join(root, 'sprite.png'), sprite.toBuffer('image/png'))
    const data = Array(36).fill(0)
    data[0] = 2
    data[15] = 1
    await writeFile(
      join(root, '1.tmj'),
      JSON.stringify({
        width: 36,
        height: 1,
        tilewidth: 32,
        tileheight: 32,
        tilesets: [
          {
            firstgid: 1,
            tilewidth: 64,
            tileheight: 32,
            columns: 0,
            tiles: [
              {
                id: 0,
                image: 'sprite.png',
                imagewidth: 64,
                imageheight: 32,
                animation: [
                  { tileid: 0, duration: 250 },
                  { tileid: 1, duration: 250 },
                ],
              },
              { id: 1, image: 'offscreen.png', imagewidth: 64, imageheight: 32 },
            ],
          },
        ],
        layers: [{ type: 'tilelayer', offsetx: 8, data }],
      }),
    )
    await testServer(root, async (url) => {
      const chunk = await readRaster(url + '/api/atlas/1/tile.png?x=1&y=0', 512, 32)
      assert.deepEqual(chunk(39, 0), [28, 92, 125, 255])
      assert.deepEqual(chunk(40, 0), [0, 0, 0, 0])
    })
  }))

test('Atlas · 500 图只扫描元数据，按需解析，重复请求共享结果，纹理复用，限制并发与排队', () =>
  temporary(async (root) => {
    const sheet = createCanvas(32, 32).toBuffer('image/png')
    let reads = 0,
      textures = 0,
      active = 0,
      peak = 0
    const adapter: IEngineAdapter = {
      id: 'fixture',
      detect: async () => true,
      listMaps: async () => Array.from({ length: 500 }, (_, i) => ({ id: i + 1, name: 'grid', parentId: 0 })),
      loadTilesetAsset: async () => {
        textures++
        return sheet
      },
      parseMap: async (_, id) => {
        reads++
        active++
        peak = Math.max(peak, active)
        await Promise.resolve()
        active--
        const part = { asset: 'sheet.png', sx: 0, sy: 0, sw: 32, sh: 32, dx: 0, dy: 0, dw: 32, dh: 32 }
        return {
          id,
          name: 'grid',
          parentId: 0,
          width: 1,
          height: 1,
          tileWidth: 32,
          tileHeight: 32,
          layers: [{ kind: 'ground', data: [1] }],
          tiles: { 1: { frames: [{ duration: 100, parts: [part] }] } },
          passability: [0],
          events: [],
          transfers: [],
          warnings: [],
        }
      },
    }
    const session = await ProjectSession.open(new AdapterRegistry().register(adapter), root)
    const atlas = await AtlasRaster.open(session)
    assert.equal(atlas.manifest.maps.length, 500)
    assert.equal(reads, 500)
    assert.equal(textures, 0)
    const shared = await Promise.all(Array.from({ length: 30 }, () => atlas.thumbnail(1, 128)))
    assert.ok(shared.every((result) => result.png === shared[0].png))
    assert.equal(reads, 501)
    const batch = await Promise.allSettled(Array.from({ length: 90 }, (_, i) => atlas.tile(i + 2, 0, 0)))
    const refused = batch.filter((r) => r.status === 'rejected')
    assert.ok(refused.length > 0 && refused.length < batch.length)
    assert.ok(refused.every((r) => r.reason instanceof AtlasError && r.reason.status === 429))
    assert.equal(peak, 2)
    await atlas.thumbnail(500, 128)
    assert.equal(textures, 1)
    assert.equal((await atlas.tile(1, 0, 0)).png, shared[0].png)
  }))
