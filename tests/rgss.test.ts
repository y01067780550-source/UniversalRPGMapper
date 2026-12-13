import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { Ajv } from 'ajv'
import { autoLayout, validLayout, type UnifiedMap, type UnifiedProject } from '@urm/core'
import { RgssAdapter } from '@urm/rgss'
import { openVfs } from '@urm/rgss/archive'
import { parseMarshal, isTable } from '@urm/rgss/marshal'
import { openProject } from '../packages/cli/src/project.js'
import { AtlasRaster } from '../packages/cli/src/atlasRaster.js'
import { buildLinks } from '../apps/viewer/src/atlasLinks.js'
import { generateRgss } from './rgss-fixture.js'

const run = promisify(execFile)
const json = async (file: string) => JSON.parse(await readFile(file, 'utf8'))
const ajv = new Ajv({ allErrors: true })
const validateMap = ajv.compile<UnifiedMap>(await json('packages/core/schema/UnifiedMap.schema.json'))
const validateProject = ajv.compile<UnifiedProject>(
  await json('packages/core/schema/UnifiedProject.schema.json'),
)
const editions = {
  ace: { label: 'VX Ace', extension: 'rvdata2', archive: 'Game.rgss3a' },
  vx: { label: 'VX', extension: 'rvdata', archive: 'Game.rgss2a' },
  xp: { label: 'XP', extension: 'rxdata', archive: 'Game.rgssad' },
}
type Kind = keyof typeof editions

async function workspace(t: TestContext) {
  await mkdir('.local', { recursive: true })
  const parent = await realpath('.local')
  assert.equal(parent, join(await realpath('.'), '.local'))
  const dir = await mkdtemp(join(parent, 'test-rgss-game-'))
  t.after(async () => {
    const actual = await realpath(dir)
    assert.equal(actual, dir)
    assert.equal(dirname(actual), parent)
    assert.match(basename(actual), /^test-rgss-game-[a-z0-9]{6}$/i)
    await rm(actual, { recursive: true })
  })
  return dir
}

async function fingerprint(root: string) {
  const hashes: Record<string, string> = {}
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    const name = join(entry.parentPath, entry.name)
    hashes[name] = entry.isDirectory()
      ? 'directory'
      : createHash('sha256')
          .update(await readFile(name))
          .digest('hex')
  }
  return hashes
}
async function raster(bytes: Buffer) {
  const image = await loadImage(bytes)
  const { width, height } = image
  const ctx = createCanvas(width, height).getContext('2d')
  ctx.drawImage(image, 0, 0)
  const pixels = ctx.getImageData(0, 0, width, height).data
  const pixel = (index: number, q: number) => {
    const x = (index % (width / 32)) * 32 + 8 + (q % 2) * 16
    const y = Math.floor(index / (width / 32)) * 32 + 8 + (q >> 1) * 16
    const at = (y * width + x) * 4
    return Array.from(pixels.subarray(at, at + 4))
  }
  return { width, height, pixels, pixel }
}

// Independent reference for all XP shapes. Each integer identifies a 16px
// square counted from 1 across the six columns of a 96×128 sheet.
const shapes = [
  [27, 28, 33, 34],
  [5, 28, 33, 34],
  [27, 6, 33, 34],
  [5, 6, 33, 34],
  [27, 28, 33, 12],
  [5, 28, 33, 12],
  [27, 6, 33, 12],
  [5, 6, 33, 12],
  [27, 28, 11, 34],
  [5, 28, 11, 34],
  [27, 6, 11, 34],
  [5, 6, 11, 34],
  [27, 28, 11, 12],
  [5, 28, 11, 12],
  [27, 6, 11, 12],
  [5, 6, 11, 12],
  [25, 26, 31, 32],
  [25, 6, 31, 32],
  [25, 26, 31, 12],
  [25, 6, 31, 12],
  [15, 16, 21, 22],
  [15, 16, 21, 12],
  [15, 16, 11, 22],
  [15, 16, 11, 12],
  [29, 30, 35, 36],
  [29, 30, 11, 36],
  [5, 30, 35, 36],
  [5, 30, 11, 36],
  [39, 40, 45, 46],
  [5, 40, 45, 46],
  [39, 6, 45, 46],
  [5, 6, 45, 46],
  [25, 30, 31, 36],
  [15, 16, 45, 46],
  [13, 14, 19, 20],
  [13, 14, 19, 12],
  [17, 18, 23, 24],
  [17, 18, 11, 24],
  [41, 42, 47, 48],
  [5, 42, 47, 48],
  [37, 38, 43, 44],
  [37, 6, 43, 44],
  [13, 18, 19, 24],
  [13, 14, 43, 44],
  [37, 42, 43, 48],
  [17, 18, 47, 48],
  [13, 18, 43, 48],
  [1, 2, 7, 8],
]
const color = (slot: number, x: number, y: number) => [26 + slot * 21, 12 + x * 7, 10 + y * 7, 255]
function checkPixels(kind: Kind, pixel: Awaited<ReturnType<typeof raster>>['pixel']) {
  for (let q = 0; q < 4; q++) {
    const right = q % 2,
      down = q >> 1
    const normal = (sheet: number, x: number, y: number) => color(sheet, x * 2 + right, y * 2 + down)
    function floor(shape: number, slot: number) {
      const i = shapes[shape][q] - 1,
        x = i % 6,
        y = Math.floor(i / 6)
      // VX stores only the inner 4×6 equivalents of the XP quarters.
      return kind === 'xp' ? color(slot, x, y) : color(slot, x >= 3 ? x - 2 : x, y >= 5 ? y - 2 : y)
    }
    for (let i = 0; i < 48; i++)
      assert.deepEqual(pixel(i, q), floor(i, kind === 'xp' ? 1 : 2), 'shape ' + i + ' / quadrant ' + q)
    // The fifth row exercises all seven XP slots, or A1..A5 and B..E.
    const row =
      kind === 'xp'
        ? [
            floor(0, 1),
            floor(47, 1),
            floor(0, 2),
            floor(0, 3),
            floor(0, 4),
            floor(0, 5),
            floor(0, 6),
            floor(0, 7),
            floor(47, 7),
            normal(0, 0, 0),
            normal(0, 1, 0),
            normal(0, 1, 1),
          ]
        : [
            floor(0, 1),
            color(1, 30 + right, down),
            floor(1, 2),
            color(3, right * 3, down * 3),
            color(4, 2 + right, 4 - down),
            color(4, 2 - right, 8 - down),
            normal(5, 1, 1),
            normal(6, 9, 0),
            normal(7, 2, 1),
            normal(8, 8, 0),
            normal(9, 7, 15),
            normal(6, 1, 0),
          ]
    row.forEach((expected, x) =>
      assert.deepEqual(pixel(48 + x, q), expected, 'slot probe ' + x + ' / quadrant ' + q),
    )
    assert.deepEqual(pixel(60, q), kind === 'xp' ? normal(0, 1, 1) : normal(7, 2, 1), 'Z2 overlays Z1')
    const shade = normal(kind === 'xp' ? 0 : 6, 1, 0)
    if (kind === 'ace' && (q === 0 || q === 3)) for (let j = 0; j < 3; j++) shade[j] >>= 1
    assert.deepEqual(pixel(61, q), shade, 'shadow / quadrant ' + q)
  }
}

const transfers = [
  { sourceMapId: 1, sourceX: 15, sourceY: 6, targetMapId: 2, targetX: 1, targetY: 6 },
  { sourceMapId: 2, sourceX: 0, sourceY: 6, targetMapId: 1, targetX: 14, targetY: 6 },
]

for (const kind of ['ace', 'vx', 'xp'] as const) {
  const { label, extension, archive } = editions[kind]
  test(
    'RGSS · ' + label + ' 散落工程与 ' + archive + ' 一致，CLI 像素、传送、全景拼接和目录只读',
    async (t) => {
      const base = await workspace(t)
      const loose = join(base, '散落 工程'),
        packed = join(base, '归档 工程'),
        dest = join(base, 'PNG 输出')
      await generateRgss(loose, kind)
      await generateRgss(packed, kind, true)
      const before = await fingerprint(base)
      assert.deepEqual((await readdir(packed)).sort(), ['Game.ini', archive].sort())
      const vfs = await openVfs(packed)
      assert.deepEqual(vfs.warnings, [])
      assert.deepEqual(vfs.archives, [archive])
      const names = (await openVfs(loose)).files
      assert.deepEqual(vfs.files.sort(), names.sort())
      for (const file of names) {
        const bytes = await vfs.read(file.toLowerCase().replaceAll('/', '\\'))
        assert.ok(bytes.equals(await readFile(join(loose, file))), file)
      }
      const parsed = parseMarshal(await vfs.read('Data/Map002.' + extension)) as { data: unknown }
      assert.ok(isTable(parsed.data))
      const { dim, xsize, ysize, zsize, total, data } = parsed.data
      assert.deepEqual(
        [dim, xsize, ysize, zsize, total],
        [3, 12, 12, kind === 'ace' ? 4 : 3, kind === 'ace' ? 576 : 432],
      )
      assert.equal(data[47], kind === 'xp' ? 95 : 2863)
      const raw = await openProject(loose),
        session = await openProject(packed)
      assert.ok(session.adapter instanceof RgssAdapter)
      const atlas = await AtlasRaster.open(session, true)
      const project = session.project
      assert.equal(project.engine, 'rgss')
      assert.equal(project.engineLabel, 'RPG Maker ' + label)
      assert.equal(project.name, '海灯纪行 ' + label)
      assert.deepEqual(project.maps, [
        { id: 1, name: '灯塔海岸', parentId: 0 },
        { id: 2, name: '潮风栈桥', parentId: 1 },
      ])
      assert.deepEqual(project.warnings, [])
      assert.deepEqual(project.transfers, transfers)
      assert.deepEqual(await raw.scan(), project)
      const coast = await session.read(1),
        pier = await session.read(2)
      assert.deepEqual(await raw.read(1), coast)
      assert.deepEqual(await raw.read(2), pier)
      assert.deepEqual(
        coast.events.map((e) => e.kind),
        ['transfer', 'npc', 'chest', 'trigger'],
      )
      assert.deepEqual(
        [coast.width, coast.height, pier.width, pier.height, coast.tileWidth, coast.tileHeight],
        [16, 12, 12, 12, 32, 32],
      )
      assert.equal(pier.passability[61], kind === 'vx' ? 15 : 5)
      assert.equal(pier.layers.find((l) => l.kind === 'shadow')?.data[61] ?? 0, kind === 'ace' ? 9 : 0)
      if (kind !== 'xp') assert.equal(pier.tiles[2048].frames.length, 4)
      const cards = autoLayout(atlas.manifest.maps, project.transfers, 24)
      assert.ok(validLayout(cards))
      assert.equal(cards[1].worldX, cards[0].worldX + 512 + 24)
      assert.equal(cards[0].worldY, cards[1].worldY)
      const links = buildLinks(cards, project.transfers)
      assert.equal(links.length, 1)
      assert.ok(links[0].edge && links[0].reverse)
      // The reader must never expose arbitrary data files as texture bytes.
      await assert.rejects(session.asset('Data/System.' + extension))
      await assert.rejects(session.asset('../outside.png'))
      const { stderr } = await run(
        process.execPath,
        ['--import', 'tsx', 'packages/cli/src/main.ts', 'export', packed, '-o', dest, '--ir'],
        { windowsHide: true, timeout: 30000 },
      )
      assert.equal(stderr.trim(), '')
      const exported = await json(join(dest, 'world_graph.json'))
      assert.ok(validateProject(exported), ajv.errorsText(validateProject.errors))
      assert.deepEqual(exported, project)
      for (const map of [coast, pier]) {
        const key = join(dest, 'Map00' + map.id)
        const ir = await json(key + '.json')
        assert.ok(validateMap(ir), ajv.errorsText(validateMap.errors))
        assert.deepEqual(ir, JSON.parse(JSON.stringify(map)))
        const png = await raster(await readFile(key + '.png'))
        assert.deepEqual([png.width, png.height], [map.width * 32, 384])
        const tile = await atlas.tile(map.id, 0, 0)
        assert.deepEqual(tile.warnings, [])
        const preview = await raster(tile.png)
        assert.ok(Buffer.from(png.pixels).equals(Buffer.from(preview.pixels)))
        if (map.id === 2) checkPixels(kind, png.pixel)
      }
      const after = { ...(await fingerprint(loose)), ...(await fingerprint(packed)) }
      for (const dir of [loose, packed]) after[dir] = 'directory'
      assert.deepEqual(after, before)
    },
  )
}

test('RGSS · 散落图块覆盖归档，坏头告警不会阻断有效内容', async (t) => {
  const root = await workspace(t)
  await generateRgss(root, 'ace', true)
  const file = join(root, 'Graphics', 'Tilesets', 'B.png')
  await mkdir(dirname(file), { recursive: true })
  const canvas = createCanvas(512, 512)
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = '#894c2a'
  ctx.fillRect(0, 0, 512, 512)
  await writeFile(file, await canvas.encode('png'))
  await writeFile(join(root, 'Extra.rgss3a'), Buffer.from('custom header'))
  const before = await fingerprint(root)
  const session = await openProject(root)
  const atlas = await AtlasRaster.open(session, true)
  assert.match(session.project.warnings.join(' '), /Extra\.rgss3a.*(?:加密头|版本|RGSSAD)/)
  const coast = await raster((await atlas.tile(1, 0, 0)).png)
  assert.deepEqual(coast.pixel(0, 0), [137, 76, 42, 255])
  assert.deepEqual(session.project.transfers, transfers)
  assert.deepEqual(await fingerprint(root), before)
})

test('RGSS · 缺失自动图块与变量传送各自降级，正常格子与另一张地图仍可读', async (t) => {
  const root = await workspace(t)
  await generateRgss(root, 'xp')
  await unlink(join(root, 'Graphics/Autotiles/Tide1.png'))
  const file = join(root, 'Data/Map001.rxdata')
  const bytes = await readFile(file)
  // The packed Ruby array [0, 2, 1, 6, 2, 0] becomes a variable reference.
  const offset = bytes.indexOf(Buffer.from([91, 11, 105, 0, 105, 7, 105, 6, 105, 11, 105, 7, 105, 0]))
  assert.notEqual(offset, -1)
  bytes[offset + 3] = 6
  await writeFile(file, bytes)
  const session = await openProject(root)
  const atlas = await AtlasRaster.open(session, true)
  assert.deepEqual(session.project.transfers, [transfers[1]])
  assert.match(session.project.warnings.join(' '), /变量/)
  const result = await atlas.tile(2, 0, 0)
  assert.match(result.warnings.join(' '), /Tide1/)
  const png = await raster(result.png)
  assert.deepEqual(png.pixel(0, 0), [255, 97, 179, 255])
  assert.deepEqual(png.pixel(59, 0), color(0, 2, 2))
})

test('RGSS · 缺失图块集文件输出占位符，单图 Marshal 截断不会吞掉其余传送', async (t) => {
  const root = await workspace(t)
  await generateRgss(root, 'ace')
  await unlink(join(root, 'Data/Tilesets.rvdata2'))
  await writeFile(join(root, 'Data/Map002.rvdata2'), Buffer.from([4, 8, 111, 58]))
  const session = await openProject(root)
  const atlas = await AtlasRaster.open(session)
  const result = await atlas.tile(1, 0, 0)
  assert.deepEqual(session.project.transfers, [transfers[0]])
  const warnings = [...session.project.warnings, ...result.warnings].join(' ')
  assert.match(warnings, /Tilesets|图块集/)
  assert.match(warnings, /Marshal|截断|Map002/)
  assert.deepEqual((await raster(result.png)).pixel(0, 0), [255, 97, 179, 255])
})
