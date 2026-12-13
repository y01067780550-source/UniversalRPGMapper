import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { listPackage, statFile } from '@electron/asar'
import extract from '@electron-internal/extract-zip'
import { loadImage } from '@napi-rs/canvas'
import { _electron, type Page } from 'playwright-core'
import { generateMaker } from './maker-fixture.js'
import { generateVisualFixture } from './visual-fixture.js'
import { generateRgss } from './rgss-fixture.js'

const run = promisify(execFile)
if (process.platform !== 'win32') throw new Error('桌面端验收需要交互式 Windows 会话')
async function latestZip() {
  const root = resolve('release')
  const dirs = [
    root,
    ...(await readdir(root, { withFileTypes: true }))
      .filter((d) => d.isDirectory() && /^build-\d+$/.test(d.name))
      .map((d) => join(root, d.name)),
  ]
  const files = []
  for (const dir of dirs)
    for (const name of await readdir(dir)) {
      if (!/^UniversalRPGMapper-.*-win-x64\.zip$/i.test(name)) continue
      const path = join(dir, name),
        meta = await stat(path)
      if (meta.size) files.push({ path, time: meta.mtimeMs })
    }
  const latest = files.sort((a, b) => b.time - a.time)[0]
  if (!latest) throw new Error('请先运行 npm run desktop:pack')
  return latest.path
}

const zip = process.argv[2] ? resolve(process.argv[2]) : await latestZip()
const out = resolve('.local/desktop-check')
await mkdir(out, { recursive: true })
assert.equal(await realpath(out), join(await realpath('.'), '.local', 'desktop-check'))
const temp = await mkdtemp(join(out, 'run-'))
const cwd = join(temp, '绿色 便携版'),
  exe = join(cwd, 'UniversalRPGMapper.exe')
const data = join(cwd, 'user-data')
const games = join(temp, '测试 工程'),
  mv = join(games, 'MV'),
  mz = join(games, 'MZ'),
  visual = join(games, '星潮港'),
  ace = join(games, 'VX Ace')
const file = join(ace, 'Game.exe'),
  cocos = join(games, 'Creator')
const title = '青铃镇物语',
  aceTitle = '海灯纪行 VX Ace'
const shot = (page: Page, name: string) => page.screenshot({ path: join(out, name + '.png'), scale: 'css' })
const errors: string[] = []

async function snapshot() {
  const hash = createHash('sha256')
  for (const path of (await readdir(games, { recursive: true })).sort()) {
    hash.update(path)
    const name = join(games, path)
    if ((await stat(name)).isFile()) hash.update(await readFile(name))
  }
  return hash.digest('hex')
}
async function prepare() {
  console.log('ZIP', zip)
  await extract(zip, { dir: cwd })
  const archive = join(cwd, 'resources', 'app.asar')
  const paths = [...(await readdir(cwd, { recursive: true })), ...listPackage(archive, { isPack: false })]
  for (const path of paths)
    assert.doesNotMatch(
      path,
      /(^|[\\/])(tests?|docs|node_modules|user-data|\.local|default_app\.asar)([\\/]|$)/i,
    )
  const binding = join('native', 'skia.win32-x64-msvc.node')
  const info = statFile(archive, binding)
  assert.ok('unpacked' in info && info.unpacked)
  assert.ok((await stat(join(archive + '.unpacked', binding))).size > 1_000_000)
  await generateMaker(mv, 'mv')
  await generateMaker(mz, 'mz')
  await generateVisualFixture(visual, 'mz')
  await generateRgss(ace, 'ace', true)
  await writeFile(file, 'inert test fixture')
  const bundle = join(cocos, 'resources/app/game/assets/main')
  await mkdir(join(bundle, 'import'), { recursive: true })
  await mkdir(join(bundle, 'native'))
  await writeFile(join(bundle, 'config.v1.json'), '{}')
  await writeFile(join(bundle, 'native/image.png'), 'wrapped')
}

async function ready(page: Page, name: string, count = 2) {
  await page.locator('#import-dialog').waitFor({ state: 'hidden' })
  await page.waitForFunction((name) => {
    const d = document.getElementById('atlas')!.dataset
    return (
      document.getElementById('project')!.textContent === name &&
      d.ready === 'true' &&
      d.pending === '0' &&
      Number(d.cachePixels) > 0
    )
  }, name)
  assert.equal(await page.locator('#atlas').getAttribute('data-visible'), String(count))
  const response = await page.request.get(new URL('/api/atlas/1/thumb.png?size=384', page.url()).href)
  assert.equal(response.status(), 200)
  assert.equal(response.headers()['x-atlas-warning-count'], '0')
  const thumb = await loadImage(await response.body())
  assert.ok(thumb.height > 0 && thumb.width > 0)
  console.log('Atlas', name, count, 'maps', await page.textContent('#atlas-edges'))
}

// Exercise real Windows shell dialogs. No replacement of Electron APIs or bridge methods.
async function dialog(pid: number, action: 'openDirectory' | 'save' | 'cancel', path?: string) {
  const args = [
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    resolve('tests/desktop-dialog.ps1'),
    '-ProcessId',
    String(pid),
    '-Action',
    action,
  ]
  if (path) args.push('-Path', path)
  const result = await run('powershell.exe', args, { windowsHide: true, timeout: 30000 })
  console.log(result.stdout.trim())
}
async function drag(page: Page, path: string, expected?: string, count = 2) {
  const session = await page.context().newCDPSession(page)
  const requests: string[] = []
  const pattern = /\/api\/project\/(detect|open)$/
  const observe = (r: { url(): string }) => {
    if (pattern.test(r.url())) requests.push(new URL(r.url()).pathname)
  }
  page.on('request', observe)
  try {
    // Native file-backed items travel through Chromium and webUtils.getPathForFile.
    for (const type of ['dragEnter', 'dragOver', 'drop'] as const) {
      await session.send('Input.dispatchDragEvent', {
        type,
        x: 400,
        y: 300,
        data: { items: [], files: [path], dragOperationsMask: 1 },
      })
      if (type === 'dragOver') {
        await page.locator('#desktop-drop-overlay:popover-open').waitFor()
        if (path === mv) await shot(page, 'drop')
      }
    }
    await page.locator('#desktop-drop-overlay').waitFor({ state: 'hidden' })
    if (expected) await ready(page, expected, count)
    else await page.locator('#detect-result[data-state=error]').waitFor()
    assert.deepEqual(
      requests,
      expected ? ['/api/project/detect', '/api/project/open'] : ['/api/project/detect'],
    )
    console.log('Drop', basename(path), requests.join(' → '))
  } finally {
    page.off('request', observe)
    await session.detach()
  }
}

async function save(page: Page, pid: number, kind: string) {
  const path = join(temp, kind + ' 全景.png')
  await page.click('#export-toggle')
  const dims = await page.innerText('#export-dimensions')
  await page.click('#atlas-export')
  await dialog(pid, 'save', path)
  await page.locator('#notice').filter({ hasText: path }).waitFor()
  const bytes = await readFile(path)
  assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
  const image = await loadImage(bytes)
  assert.ok(dims.includes(image.width + ' × ' + image.height))
  assert.ok(image.width > 100 && image.height > 100)
  assert.ok((await page.textContent('#export-path'))?.includes(path))
  await writeFile(join(out, kind + '-atlas.png'), bytes)
  console.log('Export', kind, image.width, '×', image.height, bytes.length, 'bytes')
}

async function runDesktop(restart: boolean) {
  const app = await _electron.launch({ executablePath: exe, cwd, chromiumSandbox: true, timeout: 25000 })
  let address = ''
  const pid = await app.evaluate(() => process.pid)
  const pids = new Set<number>([pid])
  try {
    const page = await app.firstWindow({ timeout: 20000 })
    page.setDefaultTimeout(18000)
    page.on('pageerror', (error) => errors.push(error.message))
    page.on('request', (req) => {
      const u = new URL(req.url())
      if (
        /^https?:$/.test(u.protocol) &&
        (u.hostname !== '127.0.0.1' || u.pathname === '/api/system/pick-directory')
      )
        errors.push(req.url())
    })
    await ready(page, title, 5)
    address = page.url()
    assert.match(address, /^http:\/\/127\.0\.0\.1:\d+\/$/)
    console.log('Desktop', pid, address)
    assert.equal(await app.evaluate(({ app }) => app.isPackaged), true)
    assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), data)
    assert.equal(await page.evaluate(() => typeof require), 'undefined')
    assert.deepEqual(await page.evaluate(() => Object.keys(window.desktopBridge!).sort()), [
      'directoryForDrop',
      'loadLayout',
      'pickDirectory',
      'saveAtlas',
      'saveLayout',
    ])
    assert.equal(await page.locator('#issues').isVisible(), false)
    const win = await app.browserWindow(page)
    if (restart) {
      assert.equal(await win.evaluate((w) => w.isMaximized()), true)
      await page.click('#switch-game')
      await page.locator('.recent-entry').filter({ hasText: aceTitle }).click()
      await ready(page, aceTitle)
      assert.equal(await page.inputValue('#gap'), '0')
      console.log('Restored maximized window, recent game, custom gap')
    } else {
      await page.mouse.move(12, 10)
      await shot(page, 'demo')
      await win.evaluate((w) => w.minimize())
      await run(exe, [], { cwd, windowsHide: true, timeout: 12000 })
      assert.equal(await win.evaluate((w) => w.isMinimized()), false)
      assert.equal(app.windows().length, 1)
      console.log('Second instance exited, first window restored')
      await page.click('#switch-game')
      await page.click('#pick-dir')
      await dialog(pid, 'openDirectory', mz)
      await page.locator('#detect-result[data-state=ok]').waitFor()
      assert.equal(await page.inputValue('#game-dir'), mz)
      await page.click('#open-game')
      await ready(page, '坐标色 MZ')
      await save(page, pid, 'mz')
      await drag(page, visual, '星潮港 MZ', 3)
      assert.equal(await page.innerText('#story-count'), '2')
      assert.equal(await page.getAttribute('#atlas', 'data-link-count'), '2')
      await shot(page, 'visual')
      await save(page, pid, 'visual')
      await page.click('#atlas-hide-story')
      await page.locator('#atlas[data-link-count="5"][data-visible="5"][data-pending="0"]').waitFor()
      await page.click('#atlas-trim')
      await page.click('#atlas-sprites')
      await page.locator('#atlas[data-pending="0"]').waitFor()
      for (const id of ['atlas-trim', 'atlas-sprites', 'atlas-hide-story'])
        assert.equal(await page.getAttribute('#' + id, 'aria-pressed'), 'false')
      assert.equal(await page.locator('#issues').isVisible(), false)
      await drag(page, mv, '坐标色 MV')
      await drag(page, join(mz, 'data'), '坐标色 MZ')
      await drag(page, join(mv, 'www'), '坐标色 MV')
      await page.click('#switch-game')
      await page.locator('#import-dialog[aria-busy=false]').waitFor()
      await drag(page, file, aceTitle)
      await page.click('#layout-toggle')
      await page.locator('#gap').press('Home')
      assert.equal(await page.inputValue('#gap'), '0')
      await page.click('#layout-toggle')
      await save(page, pid, 'ace')
      await drag(page, cocos)
      assert.match(await page.innerText('#detect-result'), /Cocos Creator.*资源已加密或经过自定义封装/)
      assert.equal(await page.locator('#probes li').count(), 5)
      await shot(page, 'diagnostics')
      await page.click('#import-close')
      await ready(page, aceTitle)
      await win.evaluate((w) => {
        w.setSize(1100, 720)
        w.maximize()
      })
      await page.waitForFunction(() => window.innerWidth > 0)
    }
    for (const id of await app.evaluate(({ app }) => app.getAppMetrics().map((m) => m.pid))) pids.add(id)
    const closed = app.waitForEvent('close', { timeout: 15000 })
    await win.evaluate((w) => w.close()).catch(() => {})
    await closed
  } catch (error) {
    const page = app.windows()[0]
    if (page) {
      console.log(
        'Last state',
        await page.evaluate(() => document.body.innerText.slice(-550)).catch(() => '(closed)'),
      )
      await shot(page, 'failure').catch(() => {})
    }
    throw error
  } finally {
    await app.close().catch(() => {})
  }
  assert.deepEqual(errors, [])
  await assert.rejects(fetch(address, { signal: AbortSignal.timeout(2000) }))
  const alive = () =>
    [...pids].filter((id) => {
      try {
        process.kill(id, 0)
        return true
      } catch {
        return false
      }
    })
  for (let i = 0; i < 50 && alive().length; i++) await delay(100)
  assert.deepEqual(alive(), [])
  console.log('Released listener and', pids.size, 'processes')
}

try {
  await prepare()
  const before = await snapshot()
  await runDesktop(false)
  const state = JSON.parse(await readFile(join(data, 'window.json'), 'utf8'))
  assert.equal(state.maximized, true)
  assert.ok(Math.abs(state.width - 1100) <= 2 && Math.abs(state.height - 720) <= 2)
  assert.equal(JSON.parse(await readFile(join(data, 'recent-projects.json'), 'utf8'))[0].dirPath, ace)
  await runDesktop(true)
  assert.equal(await snapshot(), before)
  console.log('PASS Windows portable ZIP, unchanged game files, screenshots in', out)
} finally {
  const actual = await realpath(temp)
  assert.equal(actual, temp)
  assert.equal(dirname(actual), out)
  assert.match(basename(actual), /^run-[a-z0-9]{6}$/i)
  await rm(actual, { recursive: true, maxRetries: 6, retryDelay: 300 })
}
