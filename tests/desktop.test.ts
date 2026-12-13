import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import {
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { basename, dirname, join, relative } from 'node:path'
import { test, type TestContext } from 'node:test'
import { DesktopStorage, dropDirectory, portableDirectory } from '../apps/desktop/src/portable.js'

const a = 'a'.repeat(64)
const b = 'b'.repeat(64)
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
)
function layout(projectId: string, worldX = 0) {
  return JSON.stringify({
    version: 1,
    projectId,
    gap: 24,
    maps: [{ id: 1, worldX, worldY: 0, pixelWidth: 320, pixelHeight: 240 }],
  })
}

async function workspace(t: TestContext) {
  await mkdir('.local', { recursive: true })
  const parent = await realpath('.local')
  assert.equal(parent, join(await realpath('.'), '.local'))
  const root = await mkdtemp(join(parent, 'test-desktop-'))
  t.after(async () => {
    const actual = await realpath(root)
    assert.equal(actual, root)
    assert.equal(dirname(actual), parent)
    assert.match(basename(actual), /^test-desktop-[a-z0-9]{6}$/i)
    await rm(actual, { recursive: true })
  })
  const home = join(root, 'app', 'user-data')
  const demo = join(root, 'app', 'demo')
  const game = join(root, '游戏 A')
  const other = join(root, '游戏 B')
  const output = join(root, '游戏 A 导出')
  for (const dir of [home, demo, game, other, output]) await mkdir(dir, { recursive: true })
  return { root, home, demo, game, other, output, storage: new DesktopStorage(home, demo) }
}

test('desktop uses portable user-data when writable and falls back if the path is occupied', async (t) => {
  const { root, home } = await workspace(t)
  const base = join(root, 'portable')
  const local = join(base, 'user-data')
  assert.equal(portableDirectory(base, home), local)
  await writeFile(join(local, 'window.json'), '{}')
  assert.equal(portableDirectory(base, home), local)
  assert.deepEqual(await readdir(local), ['window.json'])
  const blocked = join(root, 'blocked')
  await mkdir(blocked)
  await writeFile(join(blocked, 'user-data'), 'untouched')
  assert.equal(portableDirectory(blocked, home), home)
  assert.equal(await readFile(join(blocked, 'user-data'), 'utf8'), 'untouched')
  assert.deepEqual(await readdir(home), [])
})

test('desktop drop resolves an absolute folder or a file in it and rejects invalid input', async (t) => {
  const { root, game } = await workspace(t)
  const file = join(game, 'Game.exe')
  await writeFile(file, 'inert fixture')
  assert.equal(await dropDirectory(game), game)
  assert.equal(await dropDirectory(file), game)
  assert.equal(await readFile(file, 'utf8'), 'inert fixture')
  for (const invalid of [null, {}, 42, '', relative(process.cwd(), file), file + '\0', join(root, 'missing')]) {
    await assert.rejects(dropDirectory(invalid))
  }
})

test('desktop prevents saving inside any opened root, including earlier projects', async (t) => {
  const { root, home, demo, game, other, output, storage } = await workspace(t)
  assert.throws(() => storage.activate(root, a), /用户数据/)
  assert.throws(() => storage.activate(home, a), /用户数据/)
  storage.activate(game, a)
  storage.activate(other, b)
  storage.activate(demo, 'c'.repeat(64))
  const original = join(game, 'Map.png')
  await writeFile(original, 'original image')
  await mkdir(join(other, 'Data'))
  for (const path of [original, join(other, 'Data', 'new.png'), join(demo, 'new.png')]) {
    await assert.rejects(storage.savePng(path, png), /游戏目录只读/)
  }
  assert.equal(await readFile(original, 'utf8'), 'original image')
  assert.deepEqual(await readdir(game), ['Map.png'])
  assert.deepEqual(await readdir(join(other, 'Data')), [])
  assert.deepEqual(await readdir(demo), [])
  const file = join(output, '全景.PNG')
  await assert.rejects(storage.savePng(relative(process.cwd(), file), png), /\.png/)
  await assert.rejects(storage.savePng(file + '.txt', png), /\.png/)
  await storage.savePng(file, png)
  assert.deepEqual(await readFile(file), png)
  assert.deepEqual(await readdir(output), ['全景.PNG'])
})

test('desktop rejects a portable home or PNG destination redirected into a game by a directory link', async (t) => {
  const { root, game, home, storage } = await workspace(t)
  const link = join(root, 'user-data')
  try {
    await symlink(game, link, process.platform === 'win32' ? 'junction' : 'dir')
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'EPERM' || code === 'ENOTSUP') {
      t.skip('Directory links are unavailable in this environment (' + code + ')')
      return
    }
    throw error
  }
  try {
    assert.equal(portableDirectory(root, home), home)
    storage.activate(game, a)
    await assert.rejects(storage.savePng(join(link, 'new.png'), png), /游戏目录只读/)
    assert.deepEqual(await readdir(game), [])
  } finally {
    await unlink(link)
  }
})

test('desktop validates activated layout keys, schema and UTF-8 size before replacing existing data', async (t) => {
  const { game, home, storage } = await workspace(t)
  storage.activate(game, a)
  assert.equal(await storage.loadLayout(a), null)
  await storage.saveLayout(a, layout(a))
  await assert.rejects(storage.loadLayout(b), /布局标识/)
  await assert.rejects(storage.saveLayout(b, layout(b)), /布局标识/)
  for (const bad of ['a'.repeat(63), 'a'.repeat(65), a.toUpperCase(), a.slice(0, 60) + '/bad']) {
    storage.activate(game, bad)
    await assert.rejects(storage.saveLayout(bad, layout(bad)), /布局标识/)
    await assert.rejects(storage.loadLayout(bad), /布局标识/)
  }
  for (const invalid of [
    '{',
    layout(b),
    JSON.stringify({ version: 2, projectId: a, maps: [] }),
    JSON.stringify({ version: 1, projectId: a, maps: {} }),
  ]) {
    await assert.rejects(storage.saveLayout(a, invalid))
  }
  const large = JSON.stringify({ ...JSON.parse(layout(a)), comment: '图'.repeat(1_500_000) })
  await assert.rejects(storage.saveLayout(a, large), /4 MiB/)
  assert.equal(await storage.loadLayout(a), layout(a))
  const file = 'layout-' + a + '.json'
  assert.deepEqual(await readdir(home), [file])
  await writeFile(join(home, file), large)
  await assert.rejects(storage.loadLayout(a), /布局文件无效/)
})

test('desktop layout reads observe queued changes and concurrent projects retain independent data', async (t) => {
  const { game, other, home, storage } = await workspace(t)
  storage.activate(game, a)
  storage.activate(other, b)
  const writes: Promise<void>[] = []
  for (let i = 1; i <= 12; i++) {
    writes.push(storage.saveLayout(a, layout(a, i)), storage.saveLayout(b, layout(b, -i)))
  }
  const [left, right] = await Promise.all([storage.loadLayout(a), storage.loadLayout(b), Promise.all(writes)])
  assert.equal(left, layout(a, 12))
  assert.equal(right, layout(b, -12))
  assert.deepEqual((await readdir(home)).sort(), ['layout-' + a + '.json', 'layout-' + b + '.json'])
  assert.deepEqual(await readdir(game), [])
  assert.deepEqual(await readdir(other), [])
})

test('desktop removes temporary files and continues queued writes after a rename failure', async (t) => {
  const { game, other, home, storage } = await workspace(t)
  storage.activate(game, a)
  storage.activate(other, b)
  const occupied = 'layout-' + a + '.json'
  await mkdir(join(home, occupied))
  const [failed, ok] = await Promise.allSettled([
    storage.saveLayout(a, layout(a)),
    storage.saveLayout(b, layout(b, 99)),
  ])
  await storage.flush()
  assert.equal(failed.status, 'rejected')
  assert.equal(ok.status, 'fulfilled')
  assert.equal(await storage.loadLayout(b), layout(b, 99))
  assert.deepEqual((await readdir(home)).sort(), [occupied, 'layout-' + b + '.json'])
  assert.deepEqual(await readdir(join(home, occupied)), [])
})

test('desktop shutdown flush waits for a PNG requested in the same turn', async (t) => {
  const { game, output, storage } = await workspace(t)
  storage.activate(game, a)
  const file = join(output, 'world.png')
  const write = storage.savePng(file, png)
  const closed = storage.flush().then(() => existsSync(file))
  const [, savedBeforeShutdown] = await Promise.all([write, closed])
  assert.equal(savedBeforeShutdown, true)
  assert.deepEqual(await readFile(file), png)
})

test('desktop demo layout follows the portable folder while external layouts remain keyed to the original game', async (t) => {
  const { root, demo, game, home, storage } = await workspace(t)
  const external = 'c'.repeat(64)
  storage.activate(demo, a)
  storage.activate(game, external)
  await storage.saveLayout(a, layout(a, 123))
  await storage.saveLayout(external, layout(external, 77))
  const moved = join(root, '移动副本')
  const nextHome = join(moved, 'user-data'),
    nextDemo = join(moved, 'demo')
  await mkdir(nextHome, { recursive: true })
  await mkdir(nextDemo)
  for (const name of await readdir(home)) await copyFile(join(home, name), join(nextHome, name))
  const next = new DesktopStorage(nextHome, nextDemo)
  next.activate(nextDemo, b)
  next.activate(game, external)
  assert.deepEqual(JSON.parse((await next.loadLayout(b))!), JSON.parse(layout(b, 123)))
  await assert.rejects(next.loadLayout(a), /布局标识/)
  assert.equal(await next.loadLayout(external), layout(external, 77))
  await next.saveLayout(b, layout(b, 321))
  assert.equal(await readFile(join(nextHome, 'layout-demo.json'), 'utf8'), layout(b, 321))
  assert.equal(await readFile(join(home, 'layout-demo.json'), 'utf8'), layout(a, 123))
  assert.deepEqual(await readdir(nextDemo), [])
})
