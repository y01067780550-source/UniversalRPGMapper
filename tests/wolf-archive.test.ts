import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { openVfs } from '@urm/wolf/archive'
import { unpackLz, unpackHuffman } from '../packages/adapters/wolf/src/dxCompression.js'
import { wolfArchive } from './wolf-archive-fixture.js'

async function workspace(t: TestContext) {
  await mkdir('.local', { recursive: true })
  const parent = await realpath('.local')
  assert.equal(parent, join(await realpath('.'), '.local'))
  const dir = await mkdtemp(join(parent, 'test-wolf-archive-'))
  t.after(async () => {
    const actual = await realpath(dir)
    assert.equal(actual, dir)
    assert.equal(dirname(actual), parent)
    assert.match(basename(actual), /^test-wolf-archive-[a-z0-9]{6}$/i)
    await rm(actual, { recursive: true })
  })
  return dir
}

const presets = [
  { version: 5 },
  { version: 5, seed: Buffer.from('4cd92ab7289bac073e77ec4c', 'hex') },
  { version: 6 },
  { version: 8 },
  {
    version: 8,
    seed: Buffer.from(
      '0f53e13e8eb54191521655ae34c98f79592f596b95199b1b359a2fdec97c1296c314b50f53e13e8e',
      'hex',
    ),
  },
  {
    version: 8,
    seed: Buffer.from(
      '31f90136a3e38d3c7bc37d25ad6328191bf78e6cc4e5e27682ea4fed61dae0445bb6463b06d5ceb67858d07c82',
      'hex',
    ),
  },
] as const
for (const [i, config] of presets.entries()) {
  const label = ['2.01', '2.10', '2.20', '2.281', '3.10', '3.173'][i]
  test(
    'Wolf ' + label + ' DXArchive v' + config.version + ' reads a standard encrypted archive in memory',
    async (t) => {
      const dir = await workspace(t)
      const map = Buffer.concat([Buffer.from([0, 255, 1, 2, 255]), Buffer.alloc(9000, 25), Buffer.from('map')])
      const image = Buffer.from(Array.from({ length: 4500 }, (_, n) => (n * 41 + 17) % 256))
      const archive = wolfArchive(
        { 'MapData/村/Room.mps': map, 'MapChip/Tiles.png': image, 'BasicData/empty.dat': Buffer.alloc(0) },
        { ...config, huffKB: 1 },
      )
      const path = join(dir, 'Data.WOLF')
      await writeFile(path, archive)
      const vfs = await openVfs(dir)
      assert.deepEqual(vfs.warnings, [])
      assert.deepEqual(vfs.archives, ['Data.WOLF'])
      assert.equal(vfs.files.length, 3)
      assert.ok(vfs.has('data/mapdata/村/room.mps'))
      assert.deepEqual(await vfs.read('Data\\MapData\\村\\ROOM.MPS'), map)
      assert.deepEqual(await vfs.read('Data/MapChip/Tiles.png'), image)
      assert.equal((await vfs.read('Data/BasicData/empty.dat')).length, 0)
      assert.deepEqual(await readFile(path), archive)
      assert.deepEqual(await readdir(dir), ['Data.WOLF'])
    },
  )
}

test('Wolf subarchives mount once and loose files override both forms', async (t) => {
  const root = await workspace(t)
  const folder = join(root, 'Data')
  await mkdir(join(folder, 'MapData'), { recursive: true })
  const plain = { encrypted: false, compress: false }
  await writeFile(
    join(root, 'Data.wolf'),
    wolfArchive(
      { 'Data/MapData/room.mps': Buffer.from([1]), 'Data/BasicData/Game.dat': Buffer.from([2]) },
      plain,
    ),
  )
  await writeFile(
    join(folder, 'MapData.wolf'),
    wolfArchive({ 'Second.mps': Buffer.from([3]) }, { encrypted: false }),
  )
  await writeFile(
    join(folder, 'MapChip.wolf'),
    wolfArchive({ 'MapChip/tile.png': Buffer.from([4]) }, { compress: false }),
  )
  await writeFile(join(folder, 'MapData', 'room.mps'), Buffer.from([5]))
  const vfs = await openVfs(root)
  assert.deepEqual(vfs.warnings, [])
  assert.equal(vfs.files.length, 4)
  assert.deepEqual(await vfs.read('Data/MapData/room.mps'), Buffer.from([5]))
  assert.deepEqual(await vfs.read('Data/MapData/second.mps'), Buffer.from([3]))
  assert.deepEqual(await vfs.read('Data/BasicData/Game.dat'), Buffer.from([2]))
  assert.deepEqual(await vfs.read('Data/MapChip/tile.png'), Buffer.from([4]))
  // The payload is read on demand, in a newly bounded, read-only scope.
  await writeFile(join(folder, 'MapChip.wolf'), Buffer.from([0]))
  await assert.rejects(vfs.read('Data/MapChip/tile.png'), /越界/)
})

test('Wolf corrupt, custom, traversal and cyclic archives are isolated', async (t) => {
  const root = await workspace(t),
    folder = join(root, 'Data')
  await mkdir(folder)
  const files = { 'MapData/room.mps': Buffer.from([1]) }
  const plain = wolfArchive(files, { encrypted: false, compress: false })
  const cycle = Buffer.from(plain)
  const index = Number(plain.readBigUInt64LE(16))
  const next = index + Number(plain.readBigUInt64LE(24)) + 72
  cycle.writeBigUInt64LE(0n, next + 40)
  const huge = Buffer.from(plain)
  huge.writeUInt32LE(0xffffffff, 4)
  const oversized = Buffer.from(plain)
  oversized.writeBigUInt64LE(129n * 1024n * 1024n, next + 72 + 48)
  const damaged = Buffer.from(plain)
  damaged.writeBigUInt64LE(1000000n, next + 72 + 40)
  const unsafe = wolfArchive({
    '../escape.mps': Buffer.from([1]),
    'C:drive.png': Buffer.from([2]),
    'room.mps': Buffer.from([3]),
  })
  const custom = wolfArchive(files, { seed: Buffer.from('fixture-custom-unknown') })
  for (const [name, archive] of Object.entries({
    MapData: unsafe,
    custom,
    cycle,
    huge,
    oversized,
    damaged,
    bad: Buffer.from('DX'),
  }))
    await writeFile(join(folder, name + '.wolf'), archive)
  const vfs = await openVfs(root)
  assert.deepEqual(vfs.files, ['Data/MapData/room.mps'])
  assert.deepEqual(await vfs.read('Data/MapData/room.mps'), Buffer.from([3]))
  assert.equal(
    vfs.warnings.filter((w) => w.includes('检测到自定义加密的 Wolf 归档，需先解包 Data 目录后导入')).length,
    5,
  )
  assert.match(vfs.warnings.join('\n'), /目录循环/)
  assert.match(vfs.warnings.join('\n'), /128 MiB/)
  assert.match(vfs.warnings.join('\n'), /不安全/)
  for (const name of [
    '../escape.mps',
    'Data/MapData/../room.mps',
    'Data\\..\\MapData\\room.mps',
    'C:drive.png',
    '/Data/MapData/room.mps',
    'Data//MapData/room.mps',
  ]) {
    assert.equal(vfs.has(name), false)
    await assert.rejects(vfs.read(name), /路径越界/)
  }
})

test('DX3 and DX4 encrypted streams use absolute archive offsets', async (t) => {
  const root = await workspace(t)
  const source = { 'MapData/A.mps': Buffer.alloc(1024, 3), 'MapData/B.mps': Buffer.from([0, 0, 0, 1, 1]) }
  for (const version of [3, 4] as const) {
    await writeFile(join(root, 'Data.wolf'), wolfArchive(source, { version }))
    const vfs = await openVfs(root)
    assert.deepEqual(vfs.warnings, [])
    for (const [path, bytes] of Object.entries(source)) assert.deepEqual(await vfs.read('Data/' + path), bytes)
  }
})

test('DX3 missing code page retains readable paths from UTF-8 archives', async (t) => {
  const root = await workspace(t)
  const file = 'MapData/\uFFFD.mps'
  await writeFile(join(root, 'Data.wolf'), wolfArchive({ [file]: Buffer.from([3]) }, { version: 3 }))
  const vfs = await openVfs(root)
  assert.deepEqual(await vfs.read('Data/' + file), Buffer.from([3]))
  assert.match(vfs.warnings.join(' '), /替换字符/)
})

test('DX8 supports standalone Huffman or LZ members and CP932 file names', async (t) => {
  const root = await workspace(t)
  const bytes = Buffer.from(Array.from({ length: 3754 }, (_, n) => n % 121))
  const source = { 'MapData/AA.mps': bytes }
  for (const options of [{ huffOnly: true, huffKB: 1 }, { huffOnly: true }, { huffKB: 0 }]) {
    await writeFile(join(root, 'Data.wolf'), wolfArchive(source, options))
    const vfs = await openVfs(root)
    assert.deepEqual(vfs.warnings, [])
    assert.deepEqual(await vfs.read('Data/MapData/aa.mps'), bytes)
  }
  const cp932 = wolfArchive(source, { encrypted: false, compress: false })
  cp932.writeUInt32LE(932, 40)
  for (const name of ['AA.MPS', 'AA.mps']) cp932.writeUInt16BE(0x91ba, cp932.indexOf(name))
  await writeFile(join(root, 'Data.wolf'), cp932)
  const vfs = await openVfs(root)
  assert.deepEqual(await vfs.read('Data/MapData/村.mps'), bytes)
})

test('DXArchive LZ escaped literals, variable-width distances and malformed streams', () => {
  // Literal 0x00 is doubled, all other control bytes move one step up.
  const raw = Buffer.from([13, 0, 0, 0, 18, 0, 0, 0, 0, 65, 0, 0, 66, 67, 0, 42, 3, 0])
  assert.deepEqual(unpackLz(raw, 13), Buffer.from('A\0BC'.repeat(3) + 'A'))
  const bad = Buffer.from(raw)
  bad[16] = 123
  assert.throws(() => unpackLz(bad, 13), /回溯/)
  assert.throws(() => unpackLz(raw, 100000000), /长度/)
  assert.throws(() => unpackHuffman(Buffer.alloc(4), 100), /截断/)
})
