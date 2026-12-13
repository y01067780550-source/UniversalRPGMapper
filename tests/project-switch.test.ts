import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { request } from 'node:http'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import type { AtlasMap, UnifiedMap, UnifiedProject } from '@urm/core'
import type { DirectoryChoice, OpenedProject, ProjectList, ProjectSummary } from '@urm/core/viewer'
import { serve } from '../packages/cli/src/server.js'
import { generateMaker } from './maker-fixture.js'
import { generateRgss } from './rgss-fixture.js'
import { generateTiled } from './tiled-fixture.js'

// Every server gets a private, disposable configuration directory alongside
// its game library. Even on Windows, no test can invoke the native chooser.
async function fixture(t: TestContext) {
  await mkdir('.local', { recursive: true })
  const parent = await realpath('.local')
  assert.equal(parent, join(await realpath('.'), '.local'))
  const dir = await mkdtemp(join(parent, 'test-switch-'))
  const recentFile = join(dir, 'config', 'recent-projects.json')
  const games = join(dir, '游戏 库')
  await mkdir(games)
  const servers = new Set<Awaited<ReturnType<typeof serve>>>()
  async function close(server: Awaited<ReturnType<typeof serve>>) {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()))
      server.closeAllConnections()
    })
    servers.delete(server)
  }
  t.after(async () => {
    for (const server of servers) await close(server)
    const actual = await realpath(dir)
    assert.equal(actual, dir)
    assert.equal(dirname(actual), parent)
    assert.match(basename(actual), /^test-switch-[a-z0-9]{6}$/i)
    await rm(actual, { recursive: true })
  })
  async function start(
    root?: string,
    pick: () => Promise<DirectoryChoice> = async () => ({ supported: false }),
  ) {
    const server = await serve(root, 0, { recentFile, pick })
    servers.add(server)
    const address = server.address()
    assert.ok(address && typeof address !== 'string')
    assert.equal(address.address, '127.0.0.1')
    const origin = 'http://127.0.0.1:' + address.port
    const send = async (path: string, init: RequestInit = {}, status = 200) => {
      const res = await fetch(origin + '/api/' + path, { signal: AbortSignal.timeout(15000), ...init })
      if (res.status !== status)
        assert.fail(
          path + ' expected ' + status + ', got ' + res.status + ' ' + (await res.text()).slice(0, 400),
        )
      assert.equal(res.headers.get('cache-control'), 'no-store')
      assert.equal(res.headers.get('cross-origin-resource-policy'), 'same-origin')
      return res
    }
    const get = async <T>(path: string) => (await (await send(path)).json()) as T
    const post = async <T>(path: string, dirPath?: string, status = 200) => {
      const res = await send(
        path,
        {
          method: 'POST',
          headers: { origin, 'content-type': 'application/json; charset=utf-8' },
          body: JSON.stringify({ dirPath }),
        },
        status,
      )
      return (await res.json()) as T
    }
    return {
      origin,
      send,
      get,
      post,
      close: () => close(server),
      recent: () => get<ProjectList>('project/recent'),
      open: (path: string) => post<OpenedProject>('project/open', path),
      detect: (path: string) => post<ProjectSummary>('project/detect', path),
      remove: (path: string) => post<ProjectList>('project/recent/remove', path),
    }
  }
  return { games, recentFile, start }
}

async function snapshot(root: string) {
  const hash = createHash('sha256')
  for (const file of await readdir(root, { recursive: true, withFileTypes: true })) {
    hash.update(file.parentPath).update(file.name)
    if (file.isFile()) hash.update(await readFile(join(file.parentPath, file.name)))
  }
  return hash.digest('hex')
}
const bytes = async (response: Response) => Buffer.from(await response.arrayBuffer())
const texture = (ref: string) => 'asset?ref=' + encodeURIComponent(ref)
const asset = (map: UnifiedMap) => Object.values(map.tiles)[0].frames[0].parts[0].asset

test('切换 HTTP · 启动器旁的 bin 仅在外层没有游戏时匹配，优先直接项目', async (t) => {
  const { games, start } = await fixture(t)
  const wrapper = join(games, '启动器')
  const inner = join(wrapper, 'bin')
  await generateMaker(inner, 'mv')
  await writeFile(join(wrapper, 'Game.exe'), 'inert test file')
  const api = await start()
  assert.equal((await api.detect(wrapper)).resolvedPath, inner)
  assert.equal((await api.open(wrapper)).gameTitle, '坐标色 MV')
  await generateMaker(wrapper, 'mz')
  assert.equal((await api.detect(wrapper)).resolvedPath, wrapper)
})

test('切换 HTTP · 引号与斜杠、www/data 两层回溯、RGSS Data 和 Tiled maps 回溯，探测不激活', async (t) => {
  const { games, start } = await fixture(t)
  const mv = join(games, '旧镇 MV'),
    mz = join(games, '春日 MZ'),
    xp = join(games, '旧港 XP'),
    tiled = join(games, '群岛')
  await generateMaker(mv, 'mv')
  await generateMaker(mz, 'mz')
  await generateRgss(xp, 'xp')
  await generateTiled(tiled)
  const api = await start(mv)
  const initial = await api.recent()
  assert.equal(initial.initial?.dirPath, mv)
  assert.deepEqual(initial.projects, [])
  for (const [root, sub, engine, label, title] of [
    [mv, 'www', 'rpg-maker-mv-mz', 'RPG Maker MV', '坐标色 MV'],
    [mv, 'www/data', 'rpg-maker-mv-mz', 'RPG Maker MV', '坐标色 MV'],
    [mz, 'data', 'rpg-maker-mv-mz', 'RPG Maker MZ', '坐标色 MZ'],
    [xp, 'Data', 'rgss', 'RPG Maker XP', '海灯纪行 XP'],
    [tiled, 'maps', 'tiled', 'Tiled', '群岛'],
  ]) {
    const path = join(root, sub)
    const detected = await api.detect('  " ' + path.replaceAll('\\', '/') + ' "  ')
    assert.equal(detected.ok, true)
    assert.equal(detected.resolvedPath, root)
    assert.equal(detected.engineLabel, label)
    assert.equal(detected.gameTitle, title)
    assert.equal(detected.adapterId, engine)
    assert.equal(detected.mapCount, 2)
    assert.match(detected.warnings.join(' '), /子目录|向上/)
  }
  assert.equal((await api.detect("  '" + mv.replaceAll('/', '\\') + "'  ")).resolvedPath, mv)
  assert.deepEqual(await api.recent(), initial)
  assert.equal((await api.get<UnifiedProject>('project')).name, '坐标色 MV')
  assert.equal((await api.open(join(xp, 'Data'))).resolvedPath, xp)
  assert.equal((await api.recent()).activePath, xp)
})

test('切换 HTTP · MV → MZ → Tiled → 加密 VX Ace → 初始工程，跨版本拒绝旧图块和过期请求', async (t) => {
  const { games, start } = await fixture(t)
  const mv = join(games, 'MV'),
    mz = join(games, 'MZ'),
    tiled = join(games, '渡口'),
    ace = join(games, 'ACE')
  await generateMaker(mv, 'mv')
  await generateMaker(mz, 'mz')
  await generateTiled(tiled)
  await generateRgss(ace, 'ace', true)
  // Both Maker projects have identical map IDs, names and dimensions. Give B
  // an unmistakable replacement color so stale decoded textures are visible.
  const sheet = createCanvas(768, 768)
  const ctx = sheet.getContext('2d')
  ctx.fillStyle = '#bb4b89'
  ctx.fillRect(0, 0, 768, 768)
  await writeFile(join(mz, 'img/tilesets/B.png'), await sheet.encode('png'))
  const before = await snapshot(games)
  const api = await start(mv)
  const initial = await api.recent()
  const first = await api.send('project')
  const initialId = first.headers.get('x-urm-project')!
  let version = Number(first.headers.get('x-urm-version')),
    hash = initialId
  assert.equal((await first.json()).name, '坐标色 MV')
  assert.match(hash, /^[a-f0-9]{64}$/)
  assert.ok(version > 0)
  const map1 = await api.get<UnifiedMap>('maps/1')
  const original = await bytes(await api.send('atlas/1/thumb.png?size=128'))
  const ref = texture(asset(map1))
  const originalTexture = await bytes(await api.send(ref))
  const identifiers = new Set([initialId])
  const thumbs = new Set([original.toString('base64')])
  for (const [root, id, title, width, height] of [
    [mz, 1, '坐标色 MZ', 384, 144],
    [tiled, 11, '渡口', 512, 384],
    [ace, 1, '海灯纪行 VX Ace', 512, 384],
    [initial.initial!.dirPath, 1, '坐标色 MV', 384, 144],
  ] as const) {
    const detected = await api.detect(root)
    assert.equal(detected.encryptedArchive, root === ace ? 'Game.rgss3a' : undefined)
    const opened = await api.open(root)
    assert.equal(opened.gameTitle, title)
    assert.equal(opened.version, version + 1)
    assert.equal(opened.resolvedPath, root)
    assert.equal(opened.encryptedArchive, detected.encryptedArchive)
    assert.notEqual(opened.projectHash, hash)
    assert.deepEqual(opened.warnings, [])
    if (root === mv) assert.equal(opened.projectHash, initialId)
    else assert.ok(!identifiers.has(opened.projectHash))
    identifiers.add(opened.projectHash)
    for (const path of [
      'project?version=' + version,
      'atlas?projectHash=' + hash,
      'maps/1?version=' + version,
      'atlas/1/thumb.png?size=128&projectHash=' + hash,
      ref + '&version=' + version,
    ]) {
      const failure = await (await api.send(path, {}, 409)).json()
      assert.equal(failure.ok, false)
      assert.match(failure.error, /切换/)
    }
    version = opened.version
    hash = opened.projectHash
    const token = 'version=' + version + '&projectHash=' + hash
    const response = await api.send('project?' + token)
    assert.equal(response.headers.get('x-urm-project'), hash)
    assert.equal(response.headers.get('x-urm-version'), String(version))
    const project = (await response.json()) as UnifiedProject
    assert.equal(project.name, title)
    assert.equal(project.transfers.length, 2)
    assert.equal(project.transfers[0].sourceMapId, id)
    const manifest = await api.get<{ projectId: string; maps: AtlasMap[] }>('atlas?' + token)
    assert.equal(manifest.projectId, hash)
    assert.deepEqual(
      manifest.maps.map((m) => m.id),
      [id, id + 1],
    )
    // A previously authorized texture is not automatically readable again,
    // even after returning to the very same project.
    await (await api.send(ref, {}, 404)).arrayBuffer()
    const map = await api.get<UnifiedMap>('maps/' + id + '?' + token)
    assert.equal(map.name, manifest.maps[0].name)
    assert.deepEqual([map.width * map.tileWidth, map.height * map.tileHeight], [width, height])
    const png = await bytes(await api.send('atlas/' + id + '/tile.png?x=0&y=0&' + token))
    const image = await loadImage(png)
    assert.deepEqual([image.width, image.height], [width, height])
    if (root === mz) {
      ctx.drawImage(image, 0, 0)
      assert.deepEqual([...ctx.getImageData(340, 4, 1, 1).data], [187, 75, 137, 255])
    }
    const thumb = await bytes(await api.send('atlas/' + id + '/thumb.png?size=128&' + token))
    if (root === mv) {
      assert.deepEqual(thumb, original)
      assert.deepEqual(await bytes(await api.send(ref)), originalTexture)
    } else assert.ok(!thumbs.has(thumb.toString('base64')))
    thumbs.add(thumb.toString('base64'))
  }
  assert.equal((await api.recent()).initial?.dirPath, mv)
  assert.equal(await snapshot(games), before)
})

test('切换 HTTP · 同名纹理与同号地图在不同游戏间隔离，失败保留当前目录、权限、缓存和历史', async (t) => {
  const { games, start } = await fixture(t)
  const one = join(games, '第一座岛'),
    two = join(games, '第二座岛'),
    bad = join(games, '无效')
  await generateTiled(one)
  await generateTiled(two)
  const replacement = createCanvas(136, 68)
  const ctx = replacement.getContext('2d')
  ctx.fillStyle = '#4281dc'
  ctx.fillRect(0, 0, 136, 68)
  const alternate = await replacement.encode('png')
  await writeFile(join(two, 'assets/atlas.png'), alternate)
  await mkdir(bad)
  const api = await start(one)
  const map = await api.get<UnifiedMap>('maps/11')
  const ref = texture(asset(map))
  const original = await bytes(await api.send(ref))
  const raster = 'atlas/11/thumb.png?size=384'
  const oldThumb = await bytes(await api.send(raster))
  const opened = await api.open(two)
  await (await api.send(ref, {}, 404)).arrayBuffer()
  const next = await api.get<UnifiedMap>('maps/11')
  assert.equal(asset(next), asset(map))
  assert.notDeepEqual(alternate, original)
  assert.deepEqual(await bytes(await api.send(ref)), alternate)
  const thumb = await bytes(await api.send(raster))
  assert.notDeepEqual(thumb, oldThumb)
  const recent = await api.recent()
  const checkFailure = async (path: string) => {
    const invalid = await api.post<{ ok: boolean; error: string }>('project/open', path, 422)
    assert.equal(invalid.ok, false)
    assert.match(invalid.error, /MV.*MZ.*rgss3a.*tmx/i)
    const res = await api.send('project')
    assert.equal(res.headers.get('x-urm-project'), opened.projectHash)
    assert.equal(res.headers.get('x-urm-version'), String(opened.version))
    assert.equal((await res.json()).name, '第二座岛')
    assert.deepEqual(await api.recent(), recent)
    assert.deepEqual(await bytes(await api.send(ref)), alternate)
    assert.deepEqual(await bytes(await api.send(raster)), thumb)
  }
  await checkFailure(join(games, '不存在'))
  await checkFailure(join(one, 'assets/atlas.png'))
  await checkFailure(bad)
  await writeFile(join(bad, 'Map001.tmj'), '{')
  await checkFailure(bad)
  await writeFile(join(bad, 'Game.rgss3a'), 'broken archive header')
  await checkFailure(bad)
})

test('切换 HTTP · 仅有地图尺寸而无有效网格的候选项目不能替换当前游戏', async (t) => {
  const { games, start } = await fixture(t)
  const root = join(games, '原项目')
  await generateTiled(root)
  const api = await start(root)
  for (const kind of ['mv', 'xp']) {
    const corrupt = join(games, kind)
    if (kind === 'mv') await generateMaker(corrupt, 'mv')
    else await generateRgss(corrupt, 'xp')
    for (const id of ['001', '002']) {
      if (kind === 'mv')
        await writeFile(join(corrupt, 'www/data/Map' + id + '.json'), JSON.stringify({ width: 3, height: 2 }))
      else {
        // Marshal 4.8 instance of RPG::Map, @width=3, @height=2, no @data.
        const bytes = Buffer.from(
          '04086f3a0d5250473a3a4d6170073a0b40776964746869083a0c406865696768746907',
          'hex',
        )
        await writeFile(join(corrupt, 'Data/Map' + id + '.rxdata'), bytes)
      }
    }
    const result = await api.post<{ error: string }>('project/open', corrupt, 422)
    assert.match(result.error, /没有可解析的地图/)
    assert.equal((await api.recent()).activePath, root)
    assert.deepEqual((await api.recent()).projects, [])
  }
})

test('切换 HTTP · 文件夹选择未完成时拒绝重复提交，读取不中断，取消和不支持均可恢复', async (t) => {
  const { games, start } = await fixture(t)
  const root = join(games, '渡口')
  await generateTiled(root)
  let entered!: () => void, release!: () => void
  const startPick = new Promise<void>((resolve) => {
    entered = resolve
  })
  const finishPick = new Promise<void>((resolve) => {
    release = resolve
  })
  let calls = 0
  const api = await start(root, async () => {
    calls++
    if (calls === 1) {
      entered()
      await finishPick
      return { supported: true, dirPath: root }
    }
    if (calls === 2) return { supported: true }
    return { supported: false }
  })
  const chooser = 'system/pick-directory'
  const picking = api.post<DirectoryChoice>(chooser)
  await Promise.race([startPick, picking.then(() => assert.fail('Picker did not run'))])
  try {
    for (const path of [chooser, 'project/open', 'project/detect', 'project/recent/remove']) {
      const busy = await api.post<{ error: string }>(path, root, 409)
      assert.match(busy.error, /稍后|正在/)
    }
    assert.equal(calls, 1)
    assert.equal((await api.get<UnifiedProject>('project')).name, '渡口')
    assert.deepEqual((await api.recent()).projects, [])
  } finally {
    release()
  }
  assert.deepEqual(await picking, { supported: true, dirPath: root })
  assert.deepEqual(await api.post(chooser), { supported: true })
  assert.deepEqual(await api.post(chooser), { supported: false })
  assert.equal((await api.recent()).pickerSupported, false)
  assert.equal((await api.open(root)).ok, true)
})

test('切换 HTTP · 无初始工程也可导入，最近十条去重、删除与服务重启持久化', async (t) => {
  const { games, recentFile, start } = await fixture(t)
  const api = await start()
  await (await api.send('project', {}, 422)).arrayBuffer()
  const folders = []
  for (let i = 0; i < 11; i++) {
    const root = join(games, '岛屿 ' + i)
    folders.push(root)
    await mkdir(root)
    await writeFile(
      join(root, 'Map001.tmj'),
      JSON.stringify({
        type: 'map',
        orientation: 'orthogonal',
        width: 1,
        height: 1,
        tilewidth: 32,
        tileheight: 32,
        layers: [{ type: 'tilelayer', width: 1, height: 1, data: [0] }],
      }),
    )
    await api.open(root)
  }
  const expected = folders.slice(1).reverse()
  const list = await api.recent()
  assert.deepEqual(
    list.projects.map((item) => item.dirPath),
    expected,
  )
  for (const entry of list.projects) {
    assert.equal(entry.title, basename(entry.dirPath))
    assert.equal(entry.engineLabel, 'Tiled')
    assert.ok(Number.isFinite(Date.parse(entry.lastOpenedAt)))
  }
  const repeated = expected.splice(5, 1)[0]
  await api.open('  "' + repeated.replaceAll('\\', '/') + '"  ')
  expected.unshift(repeated)
  assert.deepEqual(
    (await api.recent()).projects.map((item) => item.dirPath),
    expected,
  )
  const removed = await api.remove(repeated)
  assert.equal(removed.activePath, repeated)
  assert.deepEqual(
    removed.projects.map((item) => item.dirPath),
    expected.slice(1),
  )
  assert.deepEqual(JSON.parse(await readFile(recentFile, 'utf8')), removed.projects)
  await api.close()
  const restored = await start(folders[0])
  assert.deepEqual((await restored.recent()).projects, removed.projects)
  assert.equal((await restored.recent()).initial?.dirPath, folders[0])
})

test('切换 HTTP · 非同源和无效请求不触发文件选择或修改活动会话', async (t) => {
  const { games, start } = await fixture(t)
  const root = join(games, '渡口')
  await generateTiled(root)
  let calls = 0
  const api = await start(root, async () => {
    calls++
    return { supported: false }
  })
  const post = { method: 'POST', body: JSON.stringify({ dirPath: root }) }
  const json = { 'content-type': 'application/json' }
  const reject = async (path: string, init: RequestInit, status: number) => {
    const res = await api.send(path, init, status)
    assert.equal((await res.json()).ok, false)
  }
  const foreign = { origin: 'https://example.invalid' }
  await reject('project/recent', { headers: foreign }, 403)
  await reject('project/open', { ...post, headers: { ...json, ...foreign } }, 403)
  await reject('system/pick-directory', { ...post, headers: { ...json, 'sec-fetch-site': 'cross-site' } }, 403)
  await reject('project/open', { ...post, headers: { 'content-type': 'text/plain' } }, 415)
  await reject('project/open', { ...post, headers: json, body: '{' }, 400)
  await reject('project/open', { ...post, headers: json, body: '{}' }, 400)
  await reject('project/open', { ...post, headers: json, body: 'x'.repeat(65537) }, 413)
  await reject('project/recent', { ...post, headers: json }, 403)
  await reject('project/open', { method: 'DELETE' }, 403)
  // Node fetch owns its Host header, so use a raw HTTP request for this case.
  const hostStatus = await new Promise<number | undefined>((resolve, reject) => {
    const req = request(api.origin + '/api/project/recent', { headers: { host: 'example.invalid' } }, (res) => {
      res.resume()
      resolve(res.statusCode)
    })
    req.on('error', reject)
    req.end()
  })
  assert.equal(hostStatus, 403)
  assert.equal(calls, 0)
  assert.deepEqual((await api.recent()).projects, [])
  assert.equal((await api.get<UnifiedProject>('project')).name, '渡口')
})
