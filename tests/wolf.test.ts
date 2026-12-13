import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, rename, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { createCanvas, loadImage, type Image } from '@napi-rs/canvas'
import { Ajv } from 'ajv'
import { assetsOf, drawMap, type UnifiedMap } from '@urm/core'
import { ProjectSession } from '@urm/core/node'
import { WolfAdapter } from '@urm/wolf'
import { expandMapBlock } from '../packages/adapters/wolf/src/binary.js'
import { exportMaps } from '../packages/cli/src/export.js'
import { generateWolf, wolfFiles } from './wolf-fixture.js'
import { wolfArchive } from './wolf-archive-fixture.js'

const validate = new Ajv({ allErrors: true }).compile<UnifiedMap>(
  JSON.parse(await readFile('packages/core/schema/UnifiedMap.schema.json', 'utf8')),
)
async function workspace(t: TestContext) {
  await mkdir('.local', { recursive: true })
  const parent = await realpath('.local')
  assert.equal(parent, join(await realpath('.'), '.local'))
  const root = await mkdtemp(join(parent, 'test-wolf-maps-'))
  t.after(async () => {
    const actual = await realpath(root)
    assert.equal(root, actual)
    assert.equal(dirname(actual), parent)
    assert.match(basename(actual), /^test-wolf-maps-[a-z0-9]{6}$/i)
    await rm(actual, { recursive: true, maxRetries: 5, retryDelay: 100 })
  })
  return root
}

const maps = [
  { id: 1, name: '风铃水街', parentId: 0 },
  { id: 2, name: '月见庭', parentId: 1 },
]
const links = [
  { sourceMapId: 1, sourceX: 17, sourceY: 7, targetMapId: 2, targetX: 1, targetY: 7 },
  { sourceMapId: 2, sourceX: 0, sourceY: 7, targetMapId: 1, targetX: 16, targetY: 7 },
]
const water = 'Data/MapData/Water.mps'
test('WOLF · 旧版独立编码游戏参数和 D1 十五槽图块表', async (t) => {
  const root = await workspace(t)
  const files = wolfFiles(16)
  const int = (n: number) => {
    const bytes = Buffer.alloc(4)
    bytes.writeInt32LE(n)
    return bytes
  }
  const str = (value: string) => Buffer.concat([int(value.length + 1), Buffer.from(value + '\0', 'ascii')])
  function encode(data: Buffer, indices: number[]) {
    const header = Buffer.from([7, 2, 9, 4, 3, 12, 21, 17, 5, 16])
    const output = Buffer.from(data)
    for (const [index, step] of indices.map((x, n) => [x, [1, 2, 5][n]])) {
      let state = header[index]
      for (let j = 0; j < output.length; j += step) {
        state = (state * 214013 + 2531011) % 2147483648
        output[j] ^= Math.floor(state / 268435456)
      }
    }
    return Buffer.concat([header, output])
  }
  const game = Buffer.concat([
    int(20),
    Buffer.from([16]),
    Buffer.alloc(19),
    int(1),
    str('Lantern'),
    Buffer.from([0xc2]),
  ])
  const ff = Buffer.from([255])
  const tiles = Buffer.concat([
    Buffer.from([0xd1]),
    int(1),
    str('River'),
    str('MapChip/Festival.png'),
    str('MapChip/Canal.png'),
    ...Array.from({ length: 14 }, () => str('')),
    ff,
    int(440),
    Buffer.alloc(440),
    ff,
    int(440),
    Buffer.alloc(440 * 4),
    Buffer.from([0xcf]),
  ])
  files['BasicData/Game.dat'] = encode(game, [0, 8, 6])
  files['BasicData/TileSetData.dat'] = encode(tiles, [0, 3, 9])
  await writeFile(join(root, 'Data.wolf'), wolfArchive(files, { version: 5 }))
  const a = new WolfAdapter()
  assert.ok(await a.detect(root))
  assert.equal(await a.projectName(root), 'Lantern')
  assert.deepEqual(await a.warnings(root), [])
  const map = await a.parseMap(root, 1)
  assert.deepEqual(map.warnings, [])
  assert.equal(map.tileWidth, 16)
  assert.deepEqual(assetsOf(map).sort(), ['Data/MapChip/Canal.png', 'Data/MapChip/Festival.png'])
})

for (const size of [16, 32, 40]) {
  test('WOLF · ' + size + ' px 列优先三层、自动图块象限、0 号普通格和角色移动', async (t) => {
    const root = await workspace(t)
    await generateWolf(root, size)
    const a = new WolfAdapter()
    assert.equal(await a.detect(root), true)
    assert.equal(await a.projectName(root), '雾港灯会')
    assert.equal(await a.engineLabel(root), 'WOLF RPG Editor')
    assert.equal(await a.encryptedArchive(root), undefined)
    assert.deepEqual(await a.listMaps(root), maps)
    assert.deepEqual(await a.warnings(root), [])
    const map = await a.parseMap(root, 1)
    assert.ok(validate(map), JSON.stringify(validate.errors))
    assert.deepEqual([map.width, map.height, map.tileWidth, map.tileHeight], [18, 13, size, size])
    assert.deepEqual(map.warnings, [])
    assert.deepEqual(
      map.events.map((e) => e.kind),
      ['transfer', 'npc', 'chest', 'trigger'],
    )
    assert.deepEqual(map.transfers, [links[0]])
    assert.deepEqual((await a.parseMap(root, 2)).transfers, [links[1]])
    assert.deepEqual(
      map.layers.map((l) => l.kind),
      ['ground', 'auto', 'upper'],
    )
    const [base, mid, top] = map.layers
    assert.equal(base.data[18 + 5], 37)
    assert.deepEqual(base.data.slice(0, 3), [100000, 1, 2])
    assert.equal(mid.data[13 + 18 * 10], 200123)
    assert.equal(mid.data[14 + 18 * 10], 204321)
    assert.equal(top.data[12 + 18 * 10], 417)
    assert.equal(mid.data[0] + top.data[0], 0)
    assert.equal(map.passability[0], 15)
    assert.equal(map.passability[7 * 18 + 17], 0)
    assert.equal(map.passability[10 * 18 + 12], 15)
    const images = new Map<string, Image>()
    for (const ref of assetsOf(map)) images.set(ref, await loadImage(await a.loadTilesetAsset(root, ref)))
    const ctx = createCanvas(size * 18, size * 13).getContext('2d')
    assert.deepEqual(drawMap(ctx, map, images), [])
    const pixel = (x: number, y: number) =>
      Buffer.from(ctx.getImageData(Math.floor(x * size), Math.floor(y * size), 1, 1).data).toString('hex')
    assert.equal(pixel(0.03, 0.03), '342b58ff')
    assert.equal(pixel(12.5, 10.35), 'fff4a4ff')
    const samples = (x: number) => [
      pixel(x + 0.25, 10.2),
      pixel(x + 0.75, 10.2),
      pixel(x + 0.25, 10.7),
      pixel(x + 0.75, 10.7),
    ]
    assert.deepEqual(samples(13), ['153b55ff', '193f5dff', '1f4762ff', '1a4463ff'])
    assert.deepEqual(samples(14), ['234a6dff', '1a4463ff', '1f4762ff', '193f5dff'])
    await assert.rejects(a.loadTilesetAsset(root, 'Data/../Forbidden.png'), /无效/)
    await assert.rejects(a.loadTilesetAsset(root, 'Data/BasicData/Game.dat'), /无效/)
  })
}

test('WOLF · DXArchive 整包内存读取、批量导出和源文件一致性', async (t) => {
  const parent = await workspace(t),
    root = join(parent, 'game'),
    out = join(parent, 'out')
  await mkdir(root)
  const source = wolfArchive(wolfFiles())
  const archive = join(root, 'Data.wolf')
  await writeFile(archive, source)
  const a = new WolfAdapter()
  assert.ok(await a.detect(root))
  assert.equal(await a.encryptedArchive(root), 'Data.wolf')
  const session = await ProjectSession.fromAdapter(a, root)
  const { project } = await exportMaps(session, out, { scale: 2, ir: true })
  assert.deepEqual(project.warnings, [])
  assert.deepEqual(project.maps, maps)
  assert.deepEqual(project.transfers, links)
  const image = await loadImage(await readFile(join(out, 'Map001.png')))
  assert.deepEqual([image.width, image.height], [1152, 832])
  assert.deepEqual(JSON.parse(await readFile(join(out, 'world_graph.json'), 'utf8')).transfers, links)
  assert.deepEqual(await readFile(archive), source)
  assert.deepEqual(await readdir(root), ['Data.wolf'])
})

test('WOLF · 非标准归档显示可操作提示，散落文件仍可读', async (t) => {
  const root = await workspace(t),
    a = new WolfAdapter()
  await writeFile(join(root, 'Data.wolf'), Buffer.alloc(128, 27))
  assert.ok(await a.detect(root))
  await assert.rejects(a.listMaps(root), /检测到自定义加密的 Wolf 归档，需先解包 Data 目录后导入/)
  await generateWolf(root)
  assert.ok(await a.detect(root))
  assert.match((await a.warnings(root)).join(' '), /自定义加密/)
  assert.deepEqual((await a.parseMap(root, 1)).transfers, [links[0]])
})

function packMap(input: Buffer, short: boolean) {
  const header = Buffer.from(input.subarray(0, 25))
  header[24] = 0x67
  const payload = short
    ? Buffer.concat([Buffer.from([1]), input.subarray(29 + input.readInt32LE(25))])
    : input.subarray(25)
  // A single terminal literal run, independent of the production decoder.
  const run = [0xf0]
  let left = payload.length - 15
  while (left >= 255) {
    run.push(255)
    left -= 255
  }
  run.push(left)
  const sizes = Buffer.alloc(8)
  sizes.writeUInt32LE(payload.length)
  sizes.writeUInt32LE(payload.length + run.length, 4)
  return Buffer.concat([header, sizes, Buffer.from(run), payload])
}

test('WOLF · 0x67 长短头 LZ4、重叠回引与损坏压缩块', async (t) => {
  const root = await workspace(t)
  await generateWolf(root)
  const path = join(root, water),
    original = await readFile(path)
  const a = new WolfAdapter()
  const reference = await a.parseMap(root, 1)
  for (const short of [true, false]) {
    await writeFile(path, packMap(original, short))
    assert.deepEqual(await a.parseMap(root, 1), reference)
  }
  assert.deepEqual(
    expandMapBlock(Buffer.from([0x1b, 8, 1, 0, 0x50, 1, 2, 3, 4, 5]), 21),
    Buffer.concat([Buffer.alloc(16, 8), Buffer.from([1, 2, 3, 4, 5])]),
  )
  assert.throws(() => expandMapBlock(Buffer.from([0x1b, 8, 0, 0]), 16), /LZ4/)
  const broken = packMap(original, true)
  broken.writeInt32LE(0x7fffffff, 25)
  await writeFile(path, broken)
  const placeholder = await a.parseMap(root, 1)
  assert.ok(a.isPlaceholder(placeholder))
  assert.match(placeholder.warnings.join(' '), /LZ4/)
  assert.deepEqual((await a.parseMap(root, 2)).transfers, [links[1]])
})

test('WOLF · 130 同图、变量、事件位移和未知目标均不伪造跨图边', async (t) => {
  const root = await workspace(t)
  await generateWolf(root)
  const path = join(root, water),
    original = await readFile(path),
    a = new WolfAdapter()
  const pos = original.indexOf(Buffer.from([6, 130, 0, 0, 0, 255, 255, 255, 255])) + 5
  assert.ok(pos > 5)
  const replace = async (field: number, value: number) => {
    const bytes = Buffer.from(original)
    bytes.writeInt32LE(value, pos + 4 * field)
    await writeFile(path, bytes)
    return a.parseMap(root, 1)
  }
  assert.deepEqual((await replace(3, -1)).transfers, [{ ...links[0], targetMapId: 1 }])
  assert.deepEqual((await replace(0, -2)).transfers, [])
  for (const [field, value] of [
    [0, -10001],
    [1, 1000000],
    [2, -1],
    [3, 99],
    [4, 1],
  ]) {
    const map = await replace(field, value)
    assert.deepEqual(map.transfers, [])
    assert.match(map.warnings.join(' '), /事件 #0/)
  }
  await writeFile(path, original.subarray(0, -12))
  const partial = await a.parseMap(root, 1)
  assert.equal(partial.width, 18)
  assert.deepEqual(partial.transfers, [links[0]])
  assert.match(partial.warnings.join(' '), /事件数据异常/)
})

test('WOLF · 缺省数据库时按文件名和纹理推断，损坏的图块和地图降级', async (t) => {
  const root = await workspace(t)
  await generateWolf(root, 40)
  for (const path of ['BasicData/Game.dat', 'BasicData/SysDatabase.dat', 'MapChip/Canal.png'])
    await unlink(join(root, 'Data', path))
  await rename(join(root, water), join(root, 'Data/MapData/Map001.mps'))
  await rename(join(root, 'Data/MapData/Moon.mps'), join(root, 'Data/MapData/Map002.mps'))
  const a = new WolfAdapter()
  assert.ok(await a.detect(root))
  const map = await a.parseMap(root, 1)
  assert.equal(map.tileWidth, 40)
  assert.deepEqual(map.transfers, [links[0]])
  assert.equal(map.tiles[204321], undefined)
  assert.match(map.warnings.join(' '), /Canal.png/)
  assert.match((await a.warnings(root)).join(' '), /推断为 40 px.*SysDatabase/)
  await writeFile(join(root, 'Data/MapData/Map002.mps'), Buffer.alloc(90))
  const broken = await a.parseMap(root, 2)
  assert.ok(a.isPlaceholder(broken))
  assert.ok(validate(broken))
  assert.match(broken.warnings.join(' '), /MPS 文件头/)
})
