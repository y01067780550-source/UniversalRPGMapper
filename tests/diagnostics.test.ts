import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { join, dirname, basename } from 'node:path'
import type { DirectoryDiagnostics, OpenedProject } from '@urm/core/viewer'
import type { UnifiedMap } from '@urm/core'
import { AdapterRegistry } from '@urm/core/node'
import { serve } from '../packages/cli/src/server.js'
import { openProject, registry } from '../packages/cli/src/project.js'
import { generateRm2k } from './rm2k-fixture.js'
import { generateWolf, wolfFiles } from './wolf-fixture.js'
import { generateMaker } from './maker-fixture.js'
import { wolfArchive } from './wolf-archive-fixture.js'

async function setup(t: TestContext) {
  await mkdir('.local', { recursive: true })
  const parent = await realpath('.local')
  assert.equal(parent, join(await realpath('.'), '.local'))
  const folder = await mkdtemp(join(parent, 'test-diagnostics-'))
  const initial = join(folder, '启动')
  await generateMaker(initial, 'mv')
  const server = await serve(initial, 0, { recentFile: join(folder, 'recent.json') })
  t.after(async () => {
    server.close()
    server.closeAllConnections()
    const actual = await realpath(folder)
    assert.equal(dirname(actual), parent)
    assert.equal(actual, folder)
    assert.match(basename(actual), /^test-diagnostics-[a-z0-9]{6}$/i)
    await rm(actual, { recursive: true })
  })
  const addr = server.address()
  assert.ok(addr && typeof addr === 'object')
  const base = 'http://127.0.0.1:' + addr.port + '/api/'
  const get = (uri: string) => fetch(base + uri)
  const post = async (dirPath: string, status = 200, route = 'detect') => {
    const response = await fetch(base + 'project/' + route, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ dirPath }),
    })
    const data = await response.json()
    assert.equal(response.status, status, data.error ?? dirPath)
    assert.equal(data.ok, status === 200)
    const report = data as DirectoryDiagnostics
    assert.deepEqual(
      report.probes.map((r) => r.adapterId),
      ['rpg-maker-mv-mz', 'rgss', 'rm2k', 'wolf', 'tiled'],
    )
    return data as DirectoryDiagnostics & OpenedProject & { reason: string }
  }
  return { folder, initial, get, post }
}

test('诊断 · 注册表逐项探测，保留失败与后续命中结果', async () => {
  const broken = {
    id: 'broken',
    detect: async () => {
      throw new Error('只读探测异常')
    },
    listMaps: async () => [],
    parseMap: async () => {
      throw new Error()
    },
    loadTilesetAsset: async () => new Uint8Array(),
  }
  const testRegistry = new AdapterRegistry()
    .register(broken)
    .register({ ...broken, id: 'ok', detect: async () => true })
  const probes = []
  for await (const item of testRegistry.probe('.')) probes.push(item)
  assert.equal(probes[0].error, '只读探测异常')
  assert.equal(probes[1].matched, true)
  assert.equal((await testRegistry.detect('.')).id, 'ok')
  let count = 0
  for await (const item of registry().probe('tests')) {
    assert.equal(item.matched, false)
    count++
  }
  assert.equal(count, 5)
})

test('诊断 HTTP · Unity / Unreal / Ren’Py / Godot / Cocos，缺失文件、损坏的加密归档、回退与同源历史', async (t) => {
  const { folder, get, post, initial } = await setup(t)
  for (const [path, expected] of [
    ['Echo_Data/', 'Unity'],
    ['EngineTest/Content/Paks/show.pak', 'Unreal'],
    ['Engine/Binaries/Win64/', 'Unreal'],
    ['game/dialogue.rpyc', "Ren'Py"],
    ['project.godot', 'Godot'],
    ['resources/app/game/cocos2d-js-min.js', 'Cocos Creator'],
    ['Game.rgss3a', 'RGSSAD'],
    ['Data.wolf', '检测到自定义加密的 Wolf 归档，需先解包 Data 目录后导入'],
  ]) {
    const root = await mkdtemp(join(folder, 'sample-'))
    const file = join(root, path)
    if (path.endsWith('/')) await mkdir(file, { recursive: true })
    else {
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file, 'unsupported data here')
    }
    if (path.startsWith('EngineTest')) await mkdir(join(root, 'Engine'))
    const info = await post(root, 422)
    assert.ok(info.reason.includes(expected), info.reason)
    if (path === 'Data.wolf' || path === 'Game.rgss3a') {
      const probe = info.probes.find((p) => p.adapterId === (path === 'Data.wolf' ? 'wolf' : 'rgss'))
      assert.equal(probe?.status, 'blocked')
      assert.ok((await post(root, 422, 'open')).reason.includes(expected))
    } else assert.ok(info.unsupported.some((msg) => msg.includes(expected)))
  }
  const partial = join(folder, '残缺')
  await mkdir(join(partial, 'data'), { recursive: true })
  await writeFile(join(partial, 'data', 'MapInfos.json'), '[]')
  const first = (await post(partial, 422)).probes[0]
  assert.equal(first.status, 'partial')
  assert.ok(
    first.missing.includes('System.json') &&
      first.missing.includes('MapNNN.json') &&
      !first.missing.includes('MapInfos.json'),
  )
  const health = await (await get('project/recent')).json()
  assert.equal(health.activePath, initial)
  assert.deepEqual(health.projects, [])
  const success = await post(initial)
  assert.equal(success.probes[0].status, 'matched')
  assert.match(success.probes[0].detail, /加密/)
  assert.equal(success.probes.filter((p) => p.status === 'absent').length, 4)
  await writeFile(join(initial, 'www', 'data', 'System.json'), '{"encryptionKey":"bad-key"}')
  const incomplete = await post(initial)
  assert.match(incomplete.probes[0].detail, /密钥缺失/)
  assert.ok(!JSON.stringify(incomplete).includes('bad-key'))
})

test('诊断 HTTP · 多引擎目录保留全部匹配项，LMU 自动回溯与缺图集提示', async (t) => {
  const { folder, post } = await setup(t)
  const root = join(folder, '双格式')
  await generateRm2k(root)
  const check = await post(join(root, 'ChipSet'))
  assert.equal(check.adapterId, 'rm2k')
  assert.equal(check.resolvedPath, root)
  assert.deepEqual(check.probes[2].missing, [])
  await generateMaker(root, 'mz')
  const mixed = await post(root)
  assert.equal(mixed.adapterId, 'rpg-maker-mv-mz')
  assert.deepEqual(
    mixed.probes.filter((p) => p.status === 'matched').map((p) => p.adapterId),
    ['rpg-maker-mv-mz', 'rm2k'],
  )
  const sparse = join(folder, '仅有地图')
  await mkdir(sparse)
  await writeFile(join(sparse, 'Map0001.lmu'), await readFile(join(root, 'Map0001.lmu')))
  assert.deepEqual((await post(sparse)).probes[2].missing, ['RPG_RT.lmt', 'RPG_RT.ldb', 'ChipSet/ 图块'])
})

const cocosUnsupported = '检测到 Cocos Creator 引擎，当前版本暂不支持该引擎的地图解析'
const cocosWrapped =
  '检测到 Cocos Creator 引擎（资源已加密或经过自定义封装，当前工具仅支持读取明文/标准归档的 2D 瓦片 RPG）'
const pngHeader = Buffer.from('89504e470d0a1a0a', 'hex')

async function cocosBuild(base: string, settings = 'settings.1234.js') {
  const assets = join(base, 'assets')
  const main = join(assets, 'main')
  const shard = join(main, 'native', 'ab')
  await mkdir(join(base, 'src'), { recursive: true })
  await mkdir(join(main, 'import'), { recursive: true })
  await mkdir(shard, { recursive: true })
  // Deliberately not a valid script or settings document. Only its name is a marker.
  await writeFile(join(base, 'src', settings), 'invalid settings marker')
  await writeFile(join(main, 'config.01.json'), '\uFEFF{"name":"main","uuids":[]}')
  await writeFile(join(shard, '01.png'), Buffer.concat([pngHeader, Buffer.from('not an image body')]))
  return { assets, main, shard }
}

test('诊断 HTTP · Cocos Creator 明文构建、单选 assets、抽样上限及混合目录', async (t) => {
  const { folder, post, initial, get } = await setup(t)
  const root = join(folder, '明文构建')
  const { assets, main, shard } = await cocosBuild(root)
  await writeFile(join(main, 'config.02.json'), '{}')
  await writeFile(join(shard, '02.PNG'), pngHeader)
  // Files beyond both global two-sample limits must have no effect.
  await writeFile(join(main, 'config.03.json'), 'not JSON')
  await writeFile(join(shard, '03.png'), 'not PNG')
  for (const dir of [root, assets]) {
    const data = await post(dir, 422)
    assert.deepEqual(data.unsupported, [cocosUnsupported])
    assert.ok(data.reason.includes(cocosUnsupported))
    assert.ok(data.probes.every((row) => row.status === 'absent'))
  }
  assert.equal((await (await get('project/recent')).json()).activePath, initial)
  await generateMaker(root, 'mz')
  const mixed = await post(root)
  assert.equal(mixed.adapterId, 'rpg-maker-mv-mz')
  assert.deepEqual(mixed.unsupported, [cocosUnsupported])
})

test('诊断 HTTP · Cocos Creator 桌面构建区分非明文 config、异常或截断 PNG 签名', async (t) => {
  const { folder, post } = await setup(t)
  const root = join(folder, '封装构建')
  const game = join(root, 'resources', 'app', 'game')
  const { assets, main, shard } = await cocosBuild(game, 'settings.json')
  const config = join(main, 'config.02.json')
  const png = join(shard, '02.png')
  await writeFile(config, Buffer.from([0xff, 0x00, 0x80, 0x81]))
  assert.deepEqual((await post(root, 422)).unsupported, [cocosWrapped])
  await writeFile(config, '{}')
  for (const signature of [Buffer.from('89504e470d0a1a00', 'hex'), pngHeader.subarray(0, 7)]) {
    await writeFile(png, signature)
    const info = await post(root, 422, 'open')
    assert.deepEqual(info.unsupported, [cocosWrapped])
    assert.ok(info.reason.includes(cocosWrapped))
  }
  await writeFile(png, pngHeader)
  assert.deepEqual((await post(root, 422)).unsupported, [cocosUnsupported])
  // The second sample should prefer another bundle when one is available.
  const second = join(assets, 'resources')
  await mkdir(join(second, 'native'), { recursive: true })
  await writeFile(join(second, 'config.json'), '{}')
  await writeFile(join(second, 'native', 'packed.png'), 'bad signature')
  assert.deepEqual((await post(root, 422)).unsupported, [cocosWrapped])
})

test('诊断 HTTP · Cocos 规则跳过链接、无关配置与任意深层项目', async (t) => {
  const { folder, post } = await setup(t)
  const root = join(folder, '其他工程')
  const hidden = join(root, 'docs', 'examples', 'game')
  await cocosBuild(hidden)
  await mkdir(join(root, 'assets', 'photos'), { recursive: true })
  await writeFile(join(root, 'assets', 'photos', 'config.json'), 'not JSON')
  await symlink(
    join(hidden, 'assets', 'main'),
    join(root, 'assets', 'main'),
    process.platform === 'win32' ? 'junction' : 'dir',
  )
  assert.deepEqual((await post(root, 422)).unsupported, [])
})

test('诊断 HTTP · Wolf 通过归档索引提示缺失资源，未知密钥不推测包内文件', async (t) => {
  const { folder, post } = await setup(t)
  const root = join(folder, '缺少图块集')
  await mkdir(root)
  const path = join(root, 'Data.wolf')
  const files = wolfFiles()
  delete files['BasicData/TileSetData.dat']
  await writeFile(path, wolfArchive(files))
  const incomplete = await post(root)
  assert.deepEqual(incomplete.probes[3].missing, ['Data/BasicData/TileSetData.dat'])
  assert.match(incomplete.probes[3].detail, /标准加密/)
  await writeFile(path, wolfArchive(files, { seed: Buffer.from('unrecognised-test-key') }))
  const failed = await post(root, 422)
  assert.equal(failed.probes[3].status, 'blocked')
  assert.deepEqual(failed.probes[3].missing, [])
  assert.match(failed.reason, /检测到自定义加密的 Wolf 归档，需先解包 Data 目录后导入/)
})

test('诊断 HTTP · Wolf 散落与加密 Data.wolf 及拆分包，实际加载的数据、图块与 PNG 一致', async (t) => {
  const { folder, post, get } = await setup(t)
  const root = join(folder, '雾港')
  await generateWolf(root)
  const data = join(root, 'Data')
  const files = wolfFiles()
  const packed = join(folder, '整包'),
    split = join(folder, '分包')
  await mkdir(packed)
  await mkdir(join(split, 'Data'), { recursive: true })
  await writeFile(join(packed, 'Data.wolf'), wolfArchive(files))
  for (const prefix of new Set(Object.keys(files).map((k) => k.split('/')[0]))) {
    const items = Object.entries(files)
      .filter(([k]) => k.startsWith(prefix + '/'))
      .map(([k, v]) => [k.slice(prefix.length + 1), v])
    await writeFile(
      join(split, 'Data', prefix + '.wolf'),
      wolfArchive(Object.fromEntries(items), { version: 8, encrypted: false }),
    )
  }
  const session = await openProject(root)
  const graph = await session.scan()
  assert.equal(graph.transfers.length, 2)
  let pixels: Buffer | undefined
  for (const candidate of [join(data, 'MapData'), packed, join(split, 'Data')]) {
    const detected = await post(candidate)
    assert.equal(detected.adapterId, 'wolf')
    assert.equal(detected.probes[3].status, 'matched')
    assert.deepEqual(detected.probes[3].missing, [])
    if (candidate === packed) assert.match(detected.probes[3].detail, /DXArchive v8 标准加密/)
    if (candidate === join(split, 'Data')) assert.match(detected.probes[3].detail, /DXArchive v8 无密钥/)
    if (candidate === packed) assert.match(detected.encryptedArchive ?? '', /Data\.wolf/i)
    const current = await post(candidate, 200, 'open')
    assert.equal(current.mapCount, 2)
    assert.deepEqual((await (await get('project')).json()).transfers, graph.transfers)
    const map = (await (await get('maps/1')).json()) as UnifiedMap
    assert.deepEqual(map, JSON.parse(JSON.stringify(await session.read(1))))
    assert.ok(Object.keys(map.tiles).length)
    const res = await get('atlas/1/thumb.png?size=384')
    assert.equal(res.headers.get('X-Atlas-Warning-Count'), '0')
    const png = Buffer.from(await res.arrayBuffer())
    assert.ok(png.length > 500)
    if (pixels) assert.ok(png.equals(pixels))
    pixels = png
  }
})
