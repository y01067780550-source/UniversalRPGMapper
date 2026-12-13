import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, realpath, rm } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { inflateSync } from 'node:zlib'
import { Ajv } from 'ajv'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import type { UnifiedMap, UnifiedProject } from '@urm/core'
import { generateMaker, quarterColor } from './maker-fixture.js'
import { generateTiled } from './tiled-fixture.js'

const run = promisify(execFile)
function cli(...args: string[]) {
  return run(process.execPath, ['--import', 'tsx', 'packages/cli/src/main.ts', ...args], {
    windowsHide: true,
    timeout: 30_000,
    encoding: 'utf8',
  })
}

async function workspace(t: TestContext) {
  await mkdir('.local', { recursive: true })
  const local = await realpath('.local')
  assert.equal(local, join(await realpath('.'), '.local'))
  const temp = await mkdtemp(join(local, 'test-export-'))
  t.after(async () => {
    const actual = await realpath(temp)
    assert.equal(actual, temp)
    assert.equal(dirname(actual), local)
    assert.match(basename(actual), /^test-export-[A-Za-z0-9]{6}$/)
    await rm(actual, { recursive: true })
  })
  return { root: join(temp, '游戏 源目录'), out: join(temp, '批量 导出') }
}

// Include directory entries so even a newly created empty directory is caught.
async function fingerprint(root: string) {
  const hashes: Record<string, string> = {}
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    const path = join(entry.parentPath, entry.name)
    hashes[path] = entry.isDirectory()
      ? 'directory'
      : createHash('sha256')
          .update(await readFile(path))
          .digest('hex')
  }
  return hashes
}

const json = async (file: string) => JSON.parse(await readFile(file, 'utf8'))
const ajv = new Ajv({ allErrors: true })
const validateProject = ajv.compile<UnifiedProject>(
  await json('packages/core/schema/UnifiedProject.schema.json'),
)
const validateMap = ajv.compile<UnifiedMap>(await json('packages/core/schema/UnifiedMap.schema.json'))

async function raster(path: string) {
  const png = await readFile(path)
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
  const image = await loadImage(png)
  const { width, height } = image
  const ctx = createCanvas(width, height).getContext('2d')
  ctx.drawImage(image, 0, 0)
  return { width, height, data: ctx.getImageData(0, 0, width, height).data }
}

type Pixel = [number, number, number, number]
type Sample = (x: number, y: number) => Pixel

// No reads from the generated IR or shared renderer. The known source
// quadrants for each fixture cell define its complete expected raster.
function makerReference(id: number, time: number): Sample {
  const tick = Math.floor(time / 500)
  const water = [0, 4, 8, 4][tick % 4],
    fall = (tick % 3) * 2
  return (x, y) => {
    const cell = id === 2 ? -1 : Math.floor(x / 48) + Math.floor(y / 48) * 8
    const right = Math.floor((x % 48) / 24),
      lower = Math.floor((y % 48) / 24)
    const q = right + 2 * lower
    const regular = (sheet: number, col: number, row: number) =>
      quarterColor(sheet, 2 * col + right, 2 * row + lower)
    switch (cell) {
      case 0:
        return quarterColor(0, water + 2 - right, 4 - lower)
      case 1:
        return quarterColor(0, 30 + right, fall + lower)
      case 2:
        return quarterColor(1, 2 - right, q === 0 ? 0 : 4 - lower)
      case 3:
        return quarterColor(2, 3 * right, 3 * lower)
      case 4:
        return quarterColor(3, 2 + right, 4 - lower)
      case 5:
        return quarterColor(3, 2 - right, 8 - lower)
      case 6:
        return regular(4, 1, 1)
      case 7:
        return regular(5, 9, 0)
      case 8:
        return regular(6, 2, 1)
      case 9:
        return regular(7, 8, 0)
      case 10:
        return regular(8, 7, 15)
      case 11: {
        const [r, g, b, a] = regular(5, 1, 0)
        return q === 0 || q === 3 ? [r >> 1, g >> 1, b >> 1, a] : [r, g, b, a]
      }
      case 12:
        return quarterColor(1, 3 * right, !lower ? 2 : y % 48 < 36 ? 3 : 5)
      case 13:
        return regular(6, 1, 0) // star above the later D tile and shadow
      case 14:
        return regular(8, 3, 0)
      case 16:
        return quarterColor(0, 12 + right, lower)
      case 17:
        return quarterColor(0, 14 - right, 10 - lower)
      case 18:
        return q === 3 ? quarterColor(0, water + 19, 7) : quarterColor(0, water + 18 - right, 10 - lower)
      case 20:
        if (y % 48 < 12) return quarterColor(1, 3 * right, 5)
    }
    return regular(5, 1, 0)
  }
}

// Read just the two raw fixture planes and sample the original atlas. In
// particular, the first four cells are unflipped, H, V and diagonal.
async function tiledReference(root: string, id: number, time: number): Promise<Sample> {
  const atlas = await raster(join(root, 'assets', 'atlas.png'))
  let base: number[], upper: number[]
  if (id === 11) {
    const { layers } = await json(join(root, 'maps', 'harbor.tmj'))
    base = layers[0].data
    upper = layers[1].layers[0].data
  } else {
    const source = await readFile(join(root, 'maps', 'island.tmx'), 'utf8')
    const [csv, encoded] = [...source.matchAll(/<data\b[^>]*>([^<]*)<\/data>/g)].map((m) => m[1].trim())
    base = csv.split(',').map(Number)
    const bytes = inflateSync(Buffer.from(encoded, 'base64'))
    upper = Array.from({ length: base.length }, (_, i) => bytes.readUInt32LE(i * 4))
  }
  const sample = (tile: number, x: number, y: number): Pixel => {
    const index = (tile === 4 && time % 650 >= 250 ? 8 : tile) - 1
    const sx = 1 + (index % 4) * 34 + x,
      sy = 1 + Math.floor(index / 4) * 34 + y
    const i = 4 * (sx + sy * atlas.width),
      bytes = atlas.data
    return [bytes[i], bytes[i + 1], bytes[i + 2], bytes[i + 3]]
  }
  return (x, y) => {
    const i = Math.floor(x / 32) + Math.floor(y / 32) * 16
    const u = x % 32,
      v = y % 32
    if (i === 1) return sample(1, 31 - u, v)
    if (i === 2) return sample(1, u, 31 - v)
    if (i === 3) return sample(1, v, u)
    if (upper[i]) {
      const overlay = sample(upper[i], u, v)
      if (overlay[3]) return overlay
    }
    return sample(base[i], u, v)
  }
}

async function comparePixels(file: string, w: number, h: number, scale: number, sample: Sample) {
  const { width, height, data } = await raster(file)
  assert.deepEqual([width, height], [w * scale, h * scale])
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const expected = sample(x, y)
      for (let j = y * scale; j < (y + 1) * scale; j++) {
        for (let i = x * scale; i < (x + 1) * scale; i++) {
          const offset = 4 * (j * width + i)
          for (let channel = 0; channel < 4; channel++) {
            if (data[offset + channel] !== expected[channel]) {
              assert.deepEqual(
                [...data.subarray(offset, offset + 4)],
                expected,
                basename(file) + ' pixel (' + i + ',' + j + ')',
              )
            }
          }
        }
      }
    }
}

for (const [kind, time, scale] of [
  ['mv', 0, 1],
  ['mz', 500, 2],
  ['tiled', 250, 3],
] as const) {
  test('CLI ' + kind + ' · batch PNG pixels, graph, IR schemas and source integrity', async (t) => {
    const { root, out } = await workspace(t)
    if (kind === 'tiled') await generateTiled(root)
    else await generateMaker(root, kind)
    const before = await fingerprint(root)
    const result = await cli(
      'export',
      root,
      '--out',
      out,
      '--ir',
      '--time',
      String(time),
      '--scale',
      String(scale),
    )
    assert.match(result.stdout, /world_graph\.json/)
    assert.deepEqual(await fingerprint(root), before)
    const graph: unknown = await json(join(out, 'world_graph.json'))
    assert.ok(validateProject(graph), ajv.errorsText(validateProject.errors))
    const tiled = kind === 'tiled'
    assert.equal(graph.engine, tiled ? 'tiled' : 'rpg-maker-mv-mz')
    assert.deepEqual(graph.warnings, [])
    assert.deepEqual(
      graph.maps.map((m) => [m.id, m.parentId]),
      tiled
        ? [
            [11, 0],
            [12, 11],
          ]
        : [
            [1, 0],
            [2, 1],
          ],
    )
    assert.deepEqual(
      graph.transfers.map((e) => [e.sourceMapId, e.sourceX, e.sourceY, e.targetMapId, e.targetX, e.targetY]),
      tiled
        ? [
            [11, 13, 7, 12, 2, 4],
            [12, 2, 4, 11, 13, 7],
          ]
        : [
            [1, 7, 1, 2, 1, 1],
            [2, 1, 1, 1, 7, 1],
          ],
    )
    assert.equal((await readdir(out)).length, 5)
    for (const info of graph.maps) {
      const prefix = join(out, 'Map' + String(info.id).padStart(3, '0'))
      const ir: unknown = await json(prefix + '.json')
      assert.ok(validateMap(ir), ajv.errorsText(validateMap.errors))
      assert.deepEqual({ id: ir.id, name: ir.name, parentId: ir.parentId }, info)
      assert.deepEqual(
        ir.transfers,
        graph.transfers.filter((e) => e.sourceMapId === info.id),
      )
      assert.deepEqual(ir.warnings, [])
      assert.equal(ir.passability.length, ir.width * ir.height)
      for (const layer of ir.layers) assert.equal(layer.data.length, ir.width * ir.height)
      const [w, h] = tiled ? [512, 384] : info.id === 1 ? [384, 144] : [144, 96]
      const sample = tiled ? await tiledReference(root, info.id, time) : makerReference(info.id, time)
      await comparePixels(prefix + '.png', w, h, scale, sample)
    }
    await assert.rejects(cli('export', root, '-o', join(root, '禁止写入')), /只读保护/)
    assert.deepEqual(await fingerprint(root), before)
  })
}
