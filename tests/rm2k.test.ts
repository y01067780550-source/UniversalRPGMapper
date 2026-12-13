import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { Ajv } from 'ajv'
import { AdapterRegistry, ProjectSession } from '@urm/core/node'
import { Rm2kAdapter } from '@urm/rm2k'
import { chipImage } from '../packages/adapters/rm2k/src/images.js'
import { Lcf, markers } from '../packages/adapters/rm2k/src/lcf.js'
import { chipGrid, chipTile } from '../packages/adapters/rm2k/src/tiles.js'
import { exportMaps } from '../packages/cli/src/export.js'
import { ber, command, fields, generateRm2k, meadowChips, records, words } from './rm2k-fixture.js'

async function workspace(t: TestContext) {
  await mkdir('.local', { recursive: true })
  const parent = await realpath('.local')
  assert.equal(parent, join(await realpath('.'), '.local'))
  const root = await mkdtemp(join(parent, 'test-rm2k-'))
  t.after(async () => {
    const actual = await realpath(root)
    assert.equal(actual, root)
    assert.equal(dirname(actual), parent)
    assert.match(basename(actual), /^test-rm2k-[a-z0-9]{6}$/i)
    await rm(actual, { recursive: true })
  })
  return { game: join(root, 'game'), out: join(root, 'output') }
}

async function fingerprint(game: string) {
  const hash = createHash('sha256')
  for (const entry of await readdir(game, { recursive: true, withFileTypes: true })) {
    hash.update(entry.name)
    if (entry.isFile()) hash.update(await readFile(join(entry.parentPath, entry.name)))
  }
  return hash.digest('hex')
}
async function rgba(png: Buffer) {
  const image = await loadImage(png)
  const ctx = createCanvas(image.width, image.height).getContext('2d')
  ctx.drawImage(image, 0, 0)
  return ctx.getImageData(0, 0, image.width, image.height)
}
const json = async (file: string) => JSON.parse(await readFile(file, 'utf8'))
const validate = new Ajv().compile(await json('packages/core/schema/UnifiedMap.schema.json'))
const open = (game: string) => ProjectSession.open(new AdapterRegistry().register(new Rm2kAdapter()), game)

test('LCF 大端 BER、字段及带 ID 的记录严格按边界读取', () => {
  for (const n of [0, 1, 127, 128, 16384, 10810, 0x7fffffff, 0xffffffff])
    assert.equal(new Lcf(ber(n)).uint(), n)
  assert.equal(new Lcf(Buffer.from([0xd4, 0x3a])).uint(), 10810)
  assert.throws(() => new Lcf(Buffer.from([0x80])).uint(), /截断/)
  assert.throws(() => new Lcf(Buffer.alloc(6, 0x80)).uint(), /32 位/)
  assert.throws(() => new Lcf(Buffer.from([2, 3, 1])).fields(), /越界/)
  assert.throws(() => [...new Lcf(Buffer.from([1, 1, 2, 1, 3])).records()], /结束符/)
  assert.throws(() => [...new Lcf(ber(9999999)).records()], /数量/)
  const data = new Lcf(records({ 132: { 1: '溪谷', 400: Buffer.alloc(1025) } }))
  const [[id, fields]] = [...data.records()]
  assert.equal(id, 132)
  assert.equal(fields.get(1)?.toString(), '溪谷')
  assert.equal(fields.get(400)?.length, 1025)
  assert.equal(data.remaining, 0)
})

for (const version of [2000, 2003] as const)
  test('RPG Maker ' + version + ' 目录、双向 10810、地图 IR 与只读双倍 PNG 导出', async (t) => {
    const { game, out } = await workspace(t)
    await generateRm2k(game, version)
    const before = await fingerprint(game)
    const session = await open(game)
    const p = session.project
    assert.equal(p.engine, 'rm2k')
    assert.equal(p.engineLabel, 'RPG Maker ' + version)
    assert.equal(p.name, '风车谷纪行')
    assert.deepEqual(p.maps, [
      { id: 1, name: '风车草甸', parentId: 0 },
      { id: 2, name: '溪畔小屋', parentId: 1 },
    ])
    const map = await session.read(1)
    assert.deepEqual(
      map.events.map((e) => e.kind),
      ['transfer', 'npc', 'chest'],
    )
    assert.deepEqual(map.transfers, [
      { sourceMapId: 1, sourceX: 23, sourceY: 9, targetMapId: 2, targetX: 1, targetY: 9 },
    ])
    assert.equal(map.passability[9 * 24 + 15], 0, 'bridge')
    assert.equal(map.passability[8 * 24 + 15], 15, 'river')
    assert.equal(map.tiles[65536].frames.length, 4)
    assert.equal(map.tiles[65536].frames[0].parts[0].asset, 'ChipSet/Meadow.xyz')
    const brook = (await session.read(2)).tiles[65536]
    assert.equal(brook.frames.length, 3)
    assert.equal(brook.frames[0].parts[0].asset, version === 2000 ? 'ChipSet/Brook.png' : 'ChipSet/Brook.bmp')
    await assert.rejects(session.asset('ChipSet/../RPG_RT.ldb'), /无效/)
    await assert.rejects(exportMaps(session, join(game, 'out')), /只读/)
    const { project, files } = await exportMaps(session, out, { ir: true, scale: 2 })
    assert.deepEqual(project.warnings, [])
    assert.equal(files.length, 2)
    const graph = await json(join(out, 'world_graph.json'))
    assert.equal(graph.transfers.length, 2)
    assert.deepEqual(graph.transfers[1], {
      sourceMapId: 2,
      sourceX: 0,
      sourceY: 9,
      targetMapId: 1,
      targetX: 22,
      targetY: 9,
    })
    for (const id of [1, 2]) {
      const base = join(out, 'Map00' + id)
      assert.ok(validate(await json(base + '.json')), JSON.stringify(validate.errors))
      const { width, height, data } = await rgba(await readFile(base + '.png'))
      assert.deepEqual([width, height], [id === 1 ? 768 : 640, 512])
      const x = (id === 1 ? 15 : 6) * 32
      const p = (width * 32 + x) * 4
      assert.deepEqual([...data.subarray(p, p + 4)], [41, 153, 173, 255], 'open water under transparent F0')
    }
    assert.equal(await fingerprint(game), before)
  })

test('A/B 水面、C 动画、D 全部 600 变体及 E/F 换列位置', () => {
  const tile = (id: number) => chipTile(id, 'chip', { filename: 'chip' })!
  const cells = (id: number) => tile(id).frames[0].parts.map((part) => [part.sx >> 4, part.sy >> 4])
  // FNV-1a checksums of the 47 shoreline rows and the 50 local (x,y) D
  // patterns. The format reference is EasyRPG Player src/tilemap_layer.cpp.
  const checksum = (numbers: number[]) =>
    numbers.reduce((h, n) => Math.imul(h ^ n, 0x01000193) >>> 0, 0x811c9dc5)
  assert.equal(checksum(Array.from({ length: 47 }, (_, n) => cells(n).map((q) => q[1])).flat()), 0xcac90a11)
  assert.deepEqual(cells(1016), [
    [3, 1],
    [0, 4],
    [3, 1],
    [0, 4],
  ])
  assert.deepEqual(cells(2050), [
    [0, 6],
    [0, 7],
    [0, 7],
    [0, 7],
  ])
  assert.deepEqual(cells(96), [
    [0, 5],
    [0, 0],
    [0, 0],
    [0, 0],
  ])
  assert.deepEqual(
    tile(0).frames.map((f) => [f.duration, f.parts[0].sx]),
    [
      [400, 0],
      [400, 16],
      [400, 32],
      [400, 16],
    ],
  )
  assert.deepEqual(
    tile(3149).frames.map((f) => [f.duration, f.parts[0].sy]),
    [
      [100, 64],
      [100, 80],
      [100, 96],
      [100, 112],
    ],
  )
  for (const id of [47, 800, 2999, 3150, 3999, 4600, 5144, 10144]) assert.equal(tile(id), undefined)
  const origins = [
    [0, 8],
    [3, 8],
    [0, 12],
    [3, 12],
    [6, 0],
    [9, 0],
    [6, 4],
    [9, 4],
    [6, 8],
    [9, 8],
    [6, 12],
    [9, 12],
  ]
  for (const [group, [x, y]] of origins.entries()) {
    const table = Array.from({ length: 50 }, (_, n) =>
      cells(4000 + 50 * group + n).flatMap(([i, j]) => [i - x, j - y]),
    ).flat()
    assert.equal(checksum(table), 0xff4c58d5)
  }
  for (const [id, x, y] of [
    [5000, 12, 0],
    [5095, 17, 15],
    [5096, 18, 0],
    [5143, 23, 7],
    [10000, 18, 8],
    [10047, 23, 15],
    [10048, 24, 0],
    [10143, 29, 15],
  ])
    assert.deepEqual(cells(id), [[x, y]])
})

test('墙顶、普通上层、星标和下层阻挡位按实际叠放顺序组合', () => {
  const lower = Buffer.alloc(162, 15),
    upper = Buffer.alloc(144, 31)
  lower[18] = 0x1a
  lower[6] = 0x20
  upper[1] = 7
  upper[2] = 0x1e
  const grid = chipGrid(
    5,
    words([5000, 5000, 4000, 4020, 4046]),
    words([10000, 10001, 10000, 10000, 10002]),
    { filename: 'chip', lower, upper },
    'chip',
    assert.fail,
  )
  assert.deepEqual(grid.passability, [5, 8, 15, 0, 1])
  assert.deepEqual(
    grid.layers.map((l) => l.data[1]),
    [0, 10001, 5000, 0],
  )
})

test('XYZ1、倒序 BMP 与 PNG 调色板逐像素一致，透明度仅按索引判断', async () => {
  const { xyz, bmp, png } = meadowChips()
  const fromXYZ = await rgba(await chipImage(xyz, 'Meadow.xyz'))
  const fromBMP = await rgba(await chipImage(bmp, 'Brook.bmp'))
  assert.deepEqual(fromXYZ.data, fromBMP.data)
  assert.equal(fromXYZ.data[3], 255)
  assert.equal(fromXYZ.data[(128 * 480 + 288) * 4 + 3], 0)
  const fromPNG = await rgba(await chipImage(png, 'mixed.PNG'))
  assert.deepEqual(fromXYZ.data, fromPNG.data)
  await assert.rejects(chipImage(xyz.subarray(0, 128), 'test.xyz'))
  await assert.rejects(chipImage(bmp.subarray(0, 128), 'test.bmp'), /截断/)
  await assert.rejects(chipImage(png.subarray(0, 128), 'test.png'), /越界/)
})

test('10810 扫描所有页，跳过损坏命令及变量传送，按坐标去重', () => {
  const issues: string[] = []
  const jump = command(10810, 2, 3, 4, 0)
  const commands = Buffer.concat([
    jump,
    jump,
    command(10810, 0, 2, -1),
    command(10830, 1, 2, 3),
    Buffer.alloc(4),
  ])
  const table = records({
    7: { 2: 3, 3: 4, 5: records({ 1: { 52: Buffer.from([128]) }, 2: { 52: commands } }) },
  })
  const marks = markers(
    table,
    1,
    20,
    20,
    () => '',
    (msg) => issues.push(msg),
  )
  assert.equal(marks.transfers.length, 1)
  assert.equal(marks.events[0].kind, 'transfer')
  assert.match(issues.join(' '), /截断.*10810.*10830/)
})

test('损坏数据库、缺图、非标准字段、错头与超大 LMU 安全降级', async (t) => {
  const { game } = await workspace(t)
  await generateRm2k(game)
  await rename(join(game, 'ChipSet/Meadow.xyz'), join(game, 'ChipSet/missing.xyz.bin'))
  const session = await open(game)
  const map = await session.read(1)
  assert.match(map.warnings.join(' '), /风车草地.*Meadow/)
  assert.deepEqual(map.tiles, {})
  assert.equal(map.transfers.length, 1)
  await writeFile(join(game, 'RPG_RT.lmt'), 'invalid')
  await writeFile(join(game, 'RPG_RT.ldb'), 'invalid')
  await writeFile(
    join(game, 'RPG_RT.ini'),
    Buffer.from('GameTitle=Caf\xe9\r\n[EasyRPG]\r\nEncoding=1252\r\n', 'latin1'),
  )
  const other = await open(game)
  assert.equal(other.project.name, 'Café')
  assert.equal(other.project.maps[0].name, 'Map0001')
  assert.match(other.project.warnings.join(' '), /lmt.*ldb/)
  const path = join(game, 'Map0001.lmu')
  const head = Buffer.from('\x0aLcfMapUnit')
  await writeFile(path, Buffer.concat([head, fields({ 2: 2, 3: 1, 71: words([5000]), 200: 1 })]))
  assert.match((await other.read(1)).warnings.join(' '), /扩展字段.*下层.*上层/)
  for (const bytes of [Buffer.from('invalid'), Buffer.concat([head, fields({ 2: 50000, 3: 50000 })])]) {
    await writeFile(path, bytes)
    const broken = await other.read(1)
    assert.ok(other.adapter.isPlaceholder?.(broken))
    assert.equal(broken.width, 1)
    assert.match(broken.warnings.join(' '), /占位符/)
  }
})
