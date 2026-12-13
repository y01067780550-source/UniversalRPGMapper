import assert from 'node:assert/strict'
import { randomUUID, createHash } from 'node:crypto'
import { mkdir, unlink, writeFile, mkdtemp, realpath, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { chromium } from 'playwright-core'
import type { OpenedProject } from '@urm/core/viewer'
import { serve } from '../packages/cli/src/server.js'

const channel = process.env.URM_BROWSER || 'chrome'
const out = resolve('.local/import-check', channel)
await mkdir(out, { recursive: true })
const recentFile = join(out, randomUUID() + '.json')
const cases = await mkdtemp(join(await realpath(out), 'test-import-'))
const browser = await chromium.launch({ channel, headless: true })
const page = await browser.newPage({ viewport: { width: 1440, height: 930 } })
const errors: string[] = []
const requests: string[] = []
page.on('pageerror', (e) => errors.push(e.message))
page.on('request', (r) => {
  const url = new URL(r.url())
  if (/^\/api\/(atlas|asset|maps)/.test(url.pathname)) requests.push(url.search)
})
page.setDefaultTimeout(10000)
const shot = (name: string) => page.screenshot({ path: join(out, name + '.png') })
const click = (id: string) => page.locator('#' + id).click()
const input = page.locator('#game-dir')
const atlas = page.locator('#atlas')
const game = (name: string) => resolve('.local', name)
const panel = async () => {
  await click('switch-game')
  await page.waitForSelector('#import-dialog[open] #game-dir:not([readonly])')
}
async function ready(name: string, count = 2) {
  await page.waitForSelector('#import-dialog', { state: 'hidden' })
  await page.waitForFunction((name) => {
    const d = document.getElementById('atlas')?.dataset
    return (
      document.getElementById('project')?.textContent === name &&
      d?.ready === 'true' &&
      d.pending === '0' &&
      Number(d.cachePixels) > 0 &&
      d.flight === 'false'
    )
  }, name)
  assert.equal(await page.locator('#tree .entry').count(), count)
  assert.equal(await atlas.getAttribute('data-visible'), String(count))
  assert.equal(await page.innerText('#atlas-count'), count + ' 张地图')
  assert.equal(await page.inputValue('#atlas-search'), '')
  assert.equal(await page.locator('#atlas-mode').getAttribute('aria-pressed'), 'true')
  assert.equal(await page.evaluate(() => document.body.dataset.continuity), 'ok')
}
async function start(root?: string) {
  const server = await serve(root, 0, {
    recentFile,
    pick: async () => (root ? { supported: true, dirPath: game('ace-packed') } : { supported: false }),
  })
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  await page.goto('http://127.0.0.1:' + address.port)
  await page.evaluate(() => (document.body.dataset.continuity = 'ok'))
  return server
}
async function identify(path: string, title: string, method = 'button') {
  await panel()
  await input.fill(path)
  if (method === 'enter') await input.press('Enter')
  else if (method === 'blur') await click('import-title')
  else await click('detect-game')
  await page.waitForSelector('#detect-result[data-state=ok]')
  assert.ok((await page.innerText('#detect-result')).includes(title))
  assert.equal(await page.locator('#probes li').count(), 5)
  assert.equal(await page.locator('#probes [data-status=matched]').count(), 1)
}
async function load(title: string, action = () => click('open-game'), count = 2) {
  const opened = page.waitForResponse((r) => r.url().endsWith('/api/project/open'))
  requests.length = 0
  await action()
  const response = await opened
  assert.equal(response.status(), 200)
  const info: OpenedProject = await response.json()
  assert.equal(info.gameTitle, title)
  await ready(title, count)
  assert.equal(await page.textContent('#engine'), info.engineLabel)
  assert.ok(requests.length > 1)
  for (const url of requests) {
    const q = new URLSearchParams(url)
    assert.equal(q.get('projectHash'), info.projectHash)
    assert.equal(q.get('version'), String(info.version))
  }
  return info
}
async function details(name: string) {
  await click('map-mode')
  await page.locator('#title').filter({ hasText: name }).waitFor()
  assert.ok(await page.locator('#atlas-tools').isHidden())
  assert.ok(await page.locator('#atlas-info').isHidden())
  assert.equal(await page.locator('#back').isDisabled(), true)
  await page.evaluate(() => new Promise(requestAnimationFrame))
  return createHash('sha256')
    .update(await page.locator('#canvas').screenshot())
    .digest('hex')
}
const stored = (key: string) =>
  page.evaluate((k) => JSON.parse(localStorage.getItem('urm.atlas.v1.' + k) ?? 'null'), key)
const recent = (title: string) => page.locator('.recent-entry').filter({ hasText: title }).click()
const demo = '青铃镇物语',
  ace = '海灯纪行 VX Ace'

async function newEngines() {
  await identify(game('rm2000'), '风车谷纪行')
  assert.match(await page.innerText('#detect-result'), /RPG Maker 2000/)
  await load('风车谷纪行')
  for (const [id, title, first, last, sourceX, y, tile] of [
    ['rm2k', '风车谷纪行', '风车草甸', '溪畔小屋', 23, 9, 16],
    ['wolf', '雾港灯会', '风铃水街', '月见庭', 17, 7, 32],
  ] as const) {
    await identify(game(id), title)
    assert.equal(await page.locator('#probes [data-status=matched]').getAttribute('data-adapter'), id)
    assert.ok(await page.locator('#inspection').isVisible())
    await shot(id + '-detect')
    const opened = await load(title)
    assert.equal(opened.adapterId, id)
    assert.equal(await atlas.getAttribute('data-link-count'), '1')
    assert.equal(await page.locator('#routes button').count(), 1)
    const route = page.locator('#routes button')
    assert.equal(
      await route.getAttribute('title'),
      '[001 ' + first + '] (' + sourceX + ', ' + y + ') ⇄ [002 ' + last + '] (1, ' + y + ')',
    )
    // The same snapped card origins used by the renderer should put the
    // neighbouring grid centres on one horizontal line, with a 24px gutter.
    await click('layout-toggle')
    await click('layout-auto')
    await page.waitForSelector('#atlas[data-pending="0"]')
    const { maps } = await stored(opened.projectHash)
    assert.equal(maps[1].worldX, maps[0].worldX + maps[0].pixelWidth + 24)
    assert.equal(maps[1].worldY, maps[0].worldY)
    assert.equal(maps[0].pixelWidth, (sourceX + 1) * tile)
    const box = (await atlas.boundingBox())!
    const cam = await atlas.evaluate((el) => ({ ...el.dataset }))
    const x = box.x + Number(cam.x) + (maps[0].worldX + (sourceX + 0.5) * tile) * Number(cam.scale)
    const py = box.y + Number(cam.y) + (maps[0].worldY + (y + 0.5) * tile) * Number(cam.scale)
    await page.mouse.move(x, py)
    await page.waitForSelector('#atlas[data-highlighted="1,2"]')
    assert.ok((await page.innerText('#tip')).includes(last))
    await shot(id + '-atlas')
    await page.mouse.click(x, py)
    await page.waitForSelector('#atlas[data-selected="2"][data-flight="false"]')
    assert.ok((await page.innerText('#notice')).includes('1, ' + y))
    await details(last)
    assert.ok((await page.innerText('#dimensions')).includes(tile + ' px'))
    await click('graph-mode')
    assert.match(await page.innerText('#dimensions'), /2 张地图.*2 条传送/)
  }
  await identify(game('wolf-packed'), '雾港灯会')
  assert.match(await page.innerText('#detect-result'), /Data\.wolf/)
  assert.match(await page.innerText('#probes'), /DXArchive v8 标准加密/)
  await shot('wolf-packed')
  const packedWolf = await load('雾港灯会')
  assert.equal(packedWolf.adapterId, 'wolf')
  assert.equal(await atlas.getAttribute('data-link-count'), '1')
  for (const [name, file, expected] of [
    ['unity', 'Test_Data', 'Unity'],
    ['locked', 'Data.wolf', '检测到自定义加密的 Wolf 归档，需先解包 Data 目录后导入'],
  ]) {
    const folder = join(cases, name)
    await mkdir(folder)
    if (name === 'unity') await mkdir(join(folder, file))
    else await writeFile(join(folder, file), 'non-standard-archive')
    await panel()
    await input.fill(folder)
    await click('detect-game')
    await page.waitForSelector('#detect-result[data-state=error]')
    assert.ok((await page.innerText('#detect-result')).includes(expected))
    assert.equal(await page.locator('#probes li').count(), 5)
    assert.ok((await page.innerText('#probes')).includes('RPG_RT.lmt'))
    if (name === 'locked')
      assert.equal(await page.locator('#probes [data-adapter=wolf]').getAttribute('data-status'), 'blocked')
    await shot('diagnostics-' + name)
    await click('import-close')
    assert.equal(await page.textContent('#project'), '雾港灯会')
  }
  // Optional independent reference. The public sample archive is not shipped.
  if (process.env.URM_WOLF_SAMPLE) {
    const title = 'ウルファールのサンプルゲーム'
    await identify(resolve(process.env.URM_WOLF_SAMPLE), title)
    const opened = await load(title, undefined, 4)
    assert.equal(opened.adapterId, 'wolf')
    // A↔B has a three-tile return offset, outside the two-tile merge
    // tolerance. Only the dungeon pair is merged among these five transfers.
    assert.equal(await atlas.getAttribute('data-link-count'), '4')
    await shot('wolf-reference')
    const route = page.locator('#routes button[title*="34, 11"]')
    assert.match((await route.getAttribute('title'))!, /ダンジョン.*7, 27/)
    await route.click()
    await page.waitForSelector('#atlas[data-selected="3"][data-flight="false"]')
    assert.match(await page.innerText('#notice'), /7, 27/)
    await details('ダンジョン')
    assert.match(await page.innerText('#dimensions'), /16 px/)
    console.log('PASS WOLF reference archive, four maps, four links, dungeon landing')
  }
}
let server = await start(game('demo'))
function stop() {
  server.close()
  server.closeAllConnections()
}
try {
  await ready(demo, 5)
  await identify('  "' + game('mv/www/data').replaceAll('\\', '/') + '"  ', '坐标色 MV', 'enter')
  assert.match(await page.innerText('#detect-result'), /向上/)
  const mv = await load('坐标色 MV')
  await click('layout-toggle')
  await page.locator('#gap').press('Home')
  await click('layout-toggle')
  const saved = await stored(mv.projectHash)
  assert.equal(saved.gap, 0)
  const mvImage = await details('图块图鉴')
  await page.fill('#search', '侧室')
  await identify(game('mz/data'), '坐标色 MZ', 'blur')
  const mz = await load('坐标色 MZ')
  assert.notEqual(mv.projectHash, mz.projectHash)
  assert.equal(await page.inputValue('#gap'), '24')
  assert.equal(await page.inputValue('#search'), '')
  await click('graph-mode')
  await identify(game('tiled/maps'), 'tiled')
  await load('tiled')
  assert.notEqual(await details('渡口'), mvImage)
  await panel()
  await click('pick-dir')
  await page.waitForSelector('#detect-result[data-state=ok]')
  assert.match(await page.innerText('#detect-result'), /RPG Maker VX Ace.*2 张地图.*Game\.rgss3a/)
  assert.equal(await input.inputValue(), game('ace-packed'))
  await shot('import')
  const packed = await load(ace)
  assert.equal(await page.innerText('#atlas-edges'), '1 条连线')
  assert.equal(await page.locator('#routes button').count(), 1)
  assert.match(
    (await page.locator('#routes button').getAttribute('title'))!,
    /灯塔海岸.*15, 6.*⇄.*潮风栈桥.*1, 6/,
  )
  await shot('ace')
  await page.locator('#routes button').click()
  await page.waitForSelector('#atlas[data-selected="2"][data-flight="false"]')
  assert.match(await page.innerText('#notice'), /1, 6/)
  await details('潮风栈桥')
  assert.match(await page.innerText('#dimensions'), /32 px/)
  await click('graph-mode')
  assert.match(await page.innerText('#dimensions'), /2 张地图.*2 条传送/)
  await panel()
  await input.fill(game('does-not-exist'))
  await click('open-game')
  await page.waitForSelector('#detect-result[data-state=error]')
  assert.match(await page.innerText('#detect-result'), /目录不存在/)
  await click('import-close')
  assert.equal(await page.textContent('#project'), ace)
  assert.equal(await page.textContent('#title'), '世界拓扑')
  for (const [dir, label, archive] of [
    ['vx-packed', 'VX', 'Game.rgss2a'],
    ['xp-packed', 'XP', 'Game.rgssad'],
  ]) {
    const name = '海灯纪行 ' + label
    await identify(game(dir), name)
    assert.ok((await page.innerText('#detect-result')).includes(archive))
    await load(name)
    await details('灯塔海岸')
  }
  await identify(game('ace/Data'), ace)
  const loose = await load(ace)
  assert.notEqual(loose.projectHash, packed.projectHash)
  await panel()
  await page.locator('.recent-row').filter({ hasText: '坐标色 MZ' }).locator('.remove-game').click()
  await page.locator('.recent-entry').filter({ hasText: '坐标色 MZ' }).waitFor({ state: 'detached' })
  const again = await load('坐标色 MV', () => recent('坐标色 MV'))
  assert.equal(mv.projectHash, again.projectHash)
  assert.ok(again.version > loose.version)
  assert.equal(await page.inputValue('#gap'), '0')
  assert.deepEqual(await stored(again.projectHash), saved)
  await panel()
  await load(demo, () => click('initial-game'), 5)
  await page.setViewportSize({ width: 390, height: 780 })
  await click('menu')
  await identify(game('xp/Data'), '海灯纪行 XP')
  await shot('mobile')
  assert.equal(await page.locator('#import-dialog').evaluate((el) => el.scrollWidth <= el.clientWidth), true)
  await load('海灯纪行 XP')
  await page.setViewportSize({ width: 1440, height: 930 })
  await newEngines()
  stop()
  server = await start()
  await page.waitForSelector('#error')
  await panel()
  assert.ok(await page.locator('#initial-game').isHidden())
  await click('pick-dir')
  await page.waitForSelector('#pick-dir', { state: 'hidden' })
  await input.fill(game('ace-packed'))
  await load(ace)
  assert.deepEqual(errors, [])
  console.log(
    'PASS',
    channel,
    browser.version(),
    'MV, MZ, Tiled, Ace, VX, XP, RM2000, RM2003, Wolf, Data.wolf, five probes, Unity, locked Wolf, atlas alignment, transfer flight, rollback, layout isolation, history, mobile, empty launch and simulated picker',
  )
} catch (error) {
  console.error(await page.innerText('#project'), await page.textContent('#detect-result'), errors)
  await shot('failure')
  throw error
} finally {
  await browser.close()
  stop()
  await unlink(recentFile).catch(() => {})
  assert.equal(await realpath(cases), cases)
  assert.ok(cases.startsWith(join(await realpath(out), 'test-import-')))
  await rm(cases, { recursive: true })
}
