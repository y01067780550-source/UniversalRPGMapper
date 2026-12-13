import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, rm, truncate, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { withReadOnlyFile } from '@urm/core/node'
import { decodeText, isTable, parseMarshal } from '../packages/adapters/rgss/src/marshal.js'
import { openVfs } from '../packages/adapters/rgss/src/rgssArchive.js'

const hex = (s: string) => Buffer.from(s, 'hex')
function stream(...parts: (string | Buffer)[]) {
  return Buffer.concat([
    hex('0408'),
    ...parts.map((p) => (typeof p === 'string' ? Buffer.from(p, 'latin1') : p)),
  ])
}
function dump(name: string, data: Buffer) {
  return stream('u:', Buffer.from([5 + name.length]), name, Buffer.from([5 + data.length]), data)
}

test('Marshal 4.8 · signed packed integers, exact large Bignums and Float values', () => {
  assert.deepEqual(parseMarshal(stream('[\x080TF')), [null, true, false])
  for (const [code, n] of [
    ['00', 0],
    ['7f', 122],
    ['80', -123],
    ['017b', 123],
    ['ff84', -124],
    ['ff00', -256],
    ['fefffe', -257],
    ['0478563412', 0x12345678],
    ['fc00000080', -2147483648],
  ] as const)
    assert.equal(parseMarshal(stream('i', hex(code))), n)
  assert.equal(parseMarshal(stream('l+', hex('0a01000000000000000100'))), (1n << 64n) + 1n)
  assert.equal(parseMarshal(stream('l-', hex('0734120100'))), -0x11234)
  assert.deepEqual(parseMarshal(stream('[\x0af\x091.25f\x08inff\x09-inff\x08nanf\x07-0')), [
    1.25,
    Infinity,
    -Infinity,
    NaN,
    -0,
  ])
})

test('Marshal 4.8 · symbol links, object identity, recursive arrays, hash defaults and inert attributes', () => {
  const parsed = parseMarshal(
    stream('[\x0b:\x08map;\x00o:\x08Box\x07:\x0a@self@\x06:\x0a@name"\x08abc@\x06@\x07@\x00'),
  )
  assert.ok(Array.isArray(parsed))
  const [key, alias, box, same, name, recursive] = parsed
  assert.equal(key, 'map')
  assert.equal(alias, key)
  assert.equal(box.$class, 'Box')
  assert.equal(Object.getPrototypeOf(box), null)
  assert.equal(box.self, box)
  assert.equal(box, same)
  assert.equal(box.name, name)
  assert.equal(name, 'abc')
  assert.equal(recursive, parsed)
  const hash = parseMarshal(stream('}\x06i\x06@\x00T'))
  assert.ok(hash instanceof Map)
  assert.equal(hash.get(1), hash)
  assert.equal(Object.getOwnPropertyDescriptor(hash, '$default')?.value, true)
  const inert = parseMarshal(stream('o:\x08Foo\x06:\x0f@__proto__T'))
  assert.deepEqual(Object.keys(inert as object), ['$class'])
})

test('Marshal 4.8 · IVAR string encodings and independently numbered metadata references', () => {
  const encoded = stream(
    '[\x0cI"\x09',
    hex('82a082a2'),
    '\x06:\x0dencoding"\x10Windows-31J@\x06@\x07',
    'I"\x09',
    hex('d6d0cec4'),
    '\x06;\x00"\x08GBK@\x08',
    'I:\x08',
    Buffer.from('猫'),
    '\x06:\x06ET;\x06',
  )
  assert.deepEqual(parseMarshal(encoded), ['あい', 'あい', 'Windows-31J', '中文', '中文', '猫', '猫'])
  assert.equal(decodeText(hex('926e907d')), '地図')
  assert.equal(decodeText(hex('b5d8cdbc')), '地图')
  assert.equal(decodeText(Buffer.from('地図 / 地图')), '地図 / 地图')
  assert.equal(parseMarshal(stream('I"\x0b', Buffer.from('图集'), '\x06:\x06ET')), '图集')
})

test('RGSS · Table signed LE data, Color, Tone, Rect and opaque user dumps', () => {
  const payload = hex('030000000200000002000000020000000800000000000100ff7f0080ffff0008c00a4200')
  const wrapped = dump('Table', payload)
  const table = parseMarshal(wrapped)
  assert.ok(isTable(table))
  assert.deepEqual([table.dim, table.xsize, table.ysize, table.zsize, table.total], [3, 2, 2, 2, 8])
  wrapped.fill(0)
  assert.deepEqual([...table.data], [0, 1, 32767, -32768, -1, 2048, 2752, 66])
  const doubles = Buffer.alloc(32)
  ;[-2, 42.5, 255, 65].forEach((v, i) => doubles.writeDoubleLE(v, i * 8))
  for (const type of ['Color', 'Tone']) {
    assert.deepEqual(parseMarshal(dump(type, doubles)), {
      $class: type,
      red: -2,
      green: 42.5,
      blue: 255,
      [type === 'Tone' ? 'gray' : 'alpha']: 65,
    })
  }
  assert.deepEqual(parseMarshal(dump('Rect', hex('ffffffff020000004000000020000000'))), {
    $class: 'Rect',
    x: -1,
    y: 2,
    width: 64,
    height: 32,
  })
  assert.deepEqual(parseMarshal(dump('Plugin', hex('aabb'))), {
    $class: 'Plugin',
    data: new Uint8Array([170, 187]),
  })
})

test('Marshal 4.8 · invalid header, references, lengths and recursion fail in bounded reads', () => {
  for (const bytes of [
    hex('040730'),
    stream('; \0'),
    stream('@\x00'),
    stream('i\x04\x01'),
    stream('"\x04\xff\xff\xff\xff'),
    stream('[\xfa'),
    stream('l-\x04\xff\xff\xff\xff'),
    stream('f\x08abc'),
    stream('0T'),
    stream('[\x06'.repeat(300), '0'),
    stream('?'),
    stream('o"\x06z\0'),
    dump('Table', hex('030000000100000001000000010000000200000000000000')),
    dump('Table', Buffer.alloc(19)),
    dump('Color', Buffer.alloc(16)),
    dump('Rect', Buffer.alloc(8)),
  ])
    assert.throws(() => parseMarshal(bytes), /Marshal|Table|Color|Rect/)
})

async function fresh(t: TestContext) {
  await mkdir('.local', { recursive: true })
  const local = await realpath('.local')
  assert.equal(local, join(await realpath('.'), '.local'))
  const root = await mkdtemp(join(local, 'rgss-binary-'))
  t.after(async () => {
    const actual = await realpath(root)
    assert.equal(actual, root)
    assert.equal(dirname(actual), local)
    assert.match(basename(actual), /^rgss-binary-[a-z0-9]{6}$/i)
    await rm(actual, { recursive: true })
  })
  return root
}

// Fixed ciphertext vectors, independent of both the implementation and
// generated integration fixtures. V1 contains CP932, GBK and an unsafe name.
const v1 = hex(
  '5247535341440001eccaaddeb1d7898fd9ebecae25a62ce0d7fec9df411739c1597faa401d54' +
    'b448747b8214acee3d3f3efdb91284121045181a767a9f30056bb33e4b6120a37eec3e675444f16e5b337e38066671' +
    '2e767677f197c94f19309dd011f8af7601a7199ff3350eefda1c04e89e2a' +
    'a4796389d3c0d9e2ecaa74ca7fafc1a8dfc6511749cfc385f55613c6c501abff',
)
const v3 = hex(
  '524753534144000398badcfe058fc2f55f8fc2f52d170f5e4e8fc2f51feeb69474c2a38512e1a49a28a1b0833feeb69469' +
    '398fc2f55c8fc2f52d170f5e428fc2f51cfda38533e6a18607dbab993efca78128d3244df4a1b29b3c5b8fc2f57290b6aba8357344684de8',
)

test('RGSSAD v1 · independent payload keys, XP/VX names, legacy paths and read-only loose precedence', async (t) => {
  const root = await fresh(t)
  for (const ext of ['rgssad', 'rgss2a']) {
    const dir = join(root, ext)
    await mkdir(dir)
    const file = join(dir, 'Game.' + ext)
    await writeFile(file, v1)
    const archive = await openVfs(dir)
    assert.equal(parseMarshal(await archive.read('data/MAP001.rxdata')), 42)
    assert.deepEqual(await archive.read('graphics\\tilesets\\地図.png'), hex('00112233445566778899aabbcc'))
    assert.equal((await archive.read('Data/中文.rxdata')).toString(), 'legacy')
    assert.match(archive.warnings.join(' '), /不安全/)
    assert.equal(archive.files.length, 3)
    for (const bad of [
      '../Data/bad.rxdata',
      'Data/../Data/Map001.rxdata',
      'C:/Data/Map001.rxdata',
      '/Data/Map001.rxdata',
    ]) {
      assert.equal(archive.has(bad), false)
      await assert.rejects(archive.read(bad), /越界/)
    }
    await mkdir(join(dir, 'dATa'))
    await writeFile(join(dir, 'dATa', 'Map001.RXDATA'), 'loose')
    const mixed = await openVfs(dir)
    assert.equal(mixed.files.length, 3)
    assert.equal((await mixed.read('DATA/Map001.rxdata')).toString(), 'loose')
    assert.equal((await mixed.read('Data/中文.rxdata')).toString(), 'legacy')
    assert.deepEqual(await readFile(file), v1)
  }
})

test('RGSSAD v3 · unsigned seed, unaligned payloads, repeated reads and bounded file ranges', async (t) => {
  const root = await fresh(t)
  const file = join(root, 'GAME.RGSS3A')
  await writeFile(file, v3)
  const vfs = await openVfs(root)
  assert.deepEqual(vfs.archives, ['GAME.RGSS3A'])
  assert.deepEqual(vfs.warnings, [])
  assert.deepEqual(parseMarshal(await vfs.read('Data/MapInfos.rvdata2')), new Map())
  const name = 'graphics/Tilesets/港.png'
  const first = await vfs.read(name)
  assert.deepEqual(first, hex('deadbeef556677'))
  first.fill(0)
  assert.deepEqual(await vfs.read(name), hex('deadbeef556677'))
  await withReadOnlyFile(root, 'GAME.RGSS3A', async (size, read) => {
    assert.deepEqual(await read(size - 2, 2), v3.subarray(-2))
    for (const [offset, length] of [
      [-1, 4],
      [size, 1],
      [0, -1],
      [0, 2 ** 32],
      [1.5, 1],
    ]) {
      await assert.rejects(read(offset, length), /越界/)
    }
  })
  await assert.rejects(
    withReadOnlyFile(root, '../outside', async () => {}),
    /越界/,
  )
  assert.deepEqual(await readFile(file), v3)
  await truncate(file, 12)
  await assert.rejects(vfs.read(name), /越界/)
})

test('RGSSAD · bad headers, truncated directories and oversized entries do not disable healthy files', async (t) => {
  const root = await fresh(t)
  const bad = Buffer.from(v3)
  bad.writeUInt32LE(0, 16)
  await writeFile(join(root, 'Game.rgss3a'), Buffer.from('unrecognized'))
  await writeFile(join(root, 'Short.rgssad'), v1.subarray(0, 10))
  await writeFile(join(root, 'TooBig.rgss3a'), bad)
  await writeFile(join(root, 'Healthy.rgss3a'), v3)
  const vfs = await openVfs(root)
  assert.equal(vfs.archives.length, 4)
  assert.equal(vfs.warnings.length, 3)
  for (const issue of ['加密头', '截断', '越界']) assert.ok(vfs.warnings.some((w) => w.includes(issue)))
  assert.deepEqual(await vfs.read('Graphics/Tilesets/港.png'), hex('deadbeef556677'))
})
