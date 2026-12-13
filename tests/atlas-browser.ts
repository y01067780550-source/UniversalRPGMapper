import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { loadImage, createCanvas } from '@napi-rs/canvas'
import { serve } from '../packages/cli/src/server.js'
import { TITLE, validLayout, type AtlasCard, type UnifiedProject } from '@urm/core'
import { createHash } from 'node:crypto'

const out = process.env.ATLAS_OUTPUT ?? '.local/atlas-check'
await mkdir(out, { recursive: true })
const browser = await chromium.launch({ channel: process.env.URM_BROWSER || 'chrome', headless: true })
const page = await browser.newPage({ viewport: { width: 1440, height: 930 }, acceptDownloads: true })
page.setDefaultTimeout(8000)
const errors: string[] = []
page.on('pageerror', (err) => errors.push(err.message))
const screen = async (name: string) => page.screenshot({ path: join(out, name + '.png') })
const canvas = page.locator('#atlas')
const click = async (id: string) => page.locator('#' + id).click()
const data = () => canvas.evaluate((el) => ({ ...el.dataset }))
const settled = async () => {
  await page.waitForFunction(
    () => {
      const d = document.getElementById('atlas')?.dataset
      return d?.ready === 'true' && d.pending === '0' && d.flight === 'false'
    },
    undefined,
    { timeout: 20000 },
  )
  await page.evaluate(() => new Promise(requestAnimationFrame))
}
const done = async () => {
  await page.waitForFunction(() => document.getElementById('atlas')?.dataset.flight === 'true')
  await settled()
}
async function getFile(control: string, name: string) {
  const promise = page.waitForEvent('download', { timeout: 35000 })
  await click(control)
  const download = await promise
  const file = join(out, name)
  await download.saveAs(file)
  return file
}
interface Saved {
  gap: number
  projectId: string
  maps: { id: number; worldX: number; worldY: number; pixelWidth: number; pixelHeight: number }[]
}
function checkPositions(saved: Saved) {
  const cards = saved.maps.map((m) => ({
    ...m,
    name: '',
    width: m.pixelWidth / 48,
    height: m.pixelHeight / 48,
    tileWidth: 48,
    tileHeight: 48,
    parentId: 0,
    isolated: false,
  }))
  assert.ok(validLayout(cards))
  return (id: number) => cards.find((c) => c.id === id)!
}
async function readSaved() {
  return page.evaluate(() =>
    JSON.parse(localStorage.getItem(Object.keys(localStorage).find((k) => k.startsWith('urm.atlas.v1.'))!)!),
  ) as Promise<Saved>
}
async function point(c: AtlasCard, x: number, y: number) {
  const d = await data(),
    b = (await canvas.boundingBox())!
  return {
    x: b.x + Number(d.x) + (c.worldX + (x + 0.5) * 48) * Number(d.scale),
    y: b.y + Number(d.y) + (c.worldY + (y + 0.5) * 48) * Number(d.scale),
  }
}
async function imageInfo(file: string) {
  const image = await loadImage(file)
  const ctx = createCanvas(image.width, image.height).getContext('2d')
  ctx.drawImage(image, 0, 0)
  return {
    width: image.width,
    height: image.height,
    color: (x: number, y: number) => [...ctx.getImageData(x, y, 1, 1).data],
  }
}
async function upload(content: Saved) {
  await page.setInputFiles('#layout-file', {
    name: 'layout.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(content)),
  })
  await page.waitForTimeout(120)
}
const server = process.argv[2] ? undefined : await serve('.local/demo', 0)
const addr = server?.address()
const url = process.argv[2] ?? 'http://127.0.0.1:' + (addr && typeof addr === 'object' ? addr.port : 0)
try {
  await page.goto(url)
  await settled()
  assert.equal(await canvas.isVisible(), true)
  assert.equal((await data()).visible, '5')
  assert.equal((await data()).linkCount, '4')
  assert.equal(await page.inputValue('#link-mode'), 'smart')
  await screen('atlas')
  await click('layout-toggle')
  const base = JSON.parse(await readFile(await getFile('layout-save', 'layout.json'), 'utf8')) as Saved
  const card = checkPositions(base)
  assert.equal(base.gap, 24)
  assert.equal(card(1).worldX - card(2).worldX, 1440 + 24)
  assert.equal(card(1).worldY, card(4).worldY)
  assert.equal(card(2).worldY - card(5).worldY, 960 + 24 + TITLE)
  assert.equal(card(3).worldX + 7.5 * 48, card(1).worldX + 13.5 * 48)

  const door = await point(card(1), 13, 5)
  await page.mouse.move(door.x, door.y)
  assert.match(await page.innerText('#tip'), /001 青铃镇.*13, 5.*003 青穗旅舍.*7, 10/)
  await page.waitForFunction(() => document.getElementById('atlas')!.dataset.highlighted === '1,3')
  await screen('atlas-hover')
  await page.mouse.click(door.x, door.y)
  await done()
  const b = (await canvas.boundingBox())!
  const landing = await point(card(3), 7, 10)
  assert.ok(Math.abs(landing.x - b.x - b.width / 2) < 0.05 && Math.abs(landing.y - b.y - b.height / 2) < 0.05)
  assert.equal((await data()).selected, '3')
  assert.match(await page.innerText('#notice'), /7, 10/)
  await screen('atlas-arrival')
  await page.mouse.click(landing.x, landing.y)
  await done()
  assert.match(await page.innerText('#notice'), /13, 6/)
  await click('atlas-fit')
  await settled()

  // The midpoint of the curved link is offset by 3/4 of its control-point displacement.
  const room = await point(card(3), 7, 10)
  const arrow = { x: door.x + (room.y - door.y) * 0.135, y: (door.y + room.y) / 2 }
  await page.mouse.move(arrow.x, arrow.y)
  assert.match(await page.innerText('#tip'), /前往对端/)
  await page.mouse.click(arrow.x, arrow.y)
  await page.waitForFunction(() => document.getElementById('atlas')!.dataset.flight === 'true')
  await page.setViewportSize({ width: 1210, height: 790 })
  await settled()
  const smaller = (await canvas.boundingBox())!
  const resized = await point(card(3), 7, 10)
  assert.ok(
    Math.abs(resized.x - smaller.x - smaller.width / 2) < 0.05 &&
      Math.abs(resized.y - smaller.y - smaller.height / 2) < 0.05,
  )
  await page.mouse.click(resized.x, resized.y)
  await page.waitForFunction(() => document.getElementById('atlas')!.dataset.flight === 'true')
  await page.keyboard.press('Escape')
  await settled()
  assert.equal((await data()).selected, '')
  await page.setViewportSize({ width: 1440, height: 930 })
  await click('atlas-fit')
  await settled()

  const start = await point(card(3), 3, 4)
  await page.mouse.move(start.x, start.y)
  await page.mouse.down()
  await page.keyboard.down('Shift')
  await page.mouse.move(start.x + 166, start.y - 47, { steps: 13 })
  await page.mouse.up()
  await page.keyboard.up('Shift')
  const moved = await readSaved()
  const changed = checkPositions(moved)(3)
  assert.ok(changed.worldX > card(3).worldX)
  assert.equal(changed.worldX % 48, 0)
  assert.equal(changed.worldY % 48, 0)
  await page.reload()
  await settled()
  const persisted = await point(changed, 3, 4)
  await page.mouse.move(persisted.x, persisted.y)
  await page.waitForFunction(() => document.getElementById('atlas')!.dataset.hovered === '3')
  await page.mouse.click(persisted.x, persisted.y)
  assert.equal(await page.locator('#routes button').count(), 1)
  await page.mouse.move(50, 40)
  const views = new Set<string>()
  for (const mode of ['all', 'selected', 'trunk', 'none', 'smart']) {
    await page.selectOption('#link-mode', mode)
    await page.waitForTimeout(60)
    views.add((await canvas.screenshot()).toString('base64'))
    if (mode === 'all') await screen('atlas-moved')
  }
  assert.equal(views.size, 5)
  await click('layout-toggle')
  await click('layout-auto')
  assert.deepEqual(await readSaved(), base)
  await click('layout-toggle')
  await page.locator('#gap').press('Home')
  await click('layout-toggle')
  const tight = checkPositions(await readSaved())
  assert.equal(tight(1).worldX - tight(2).worldX, 1440)
  await upload(moved)
  assert.deepEqual(await readSaved(), moved)
  const invalid = structuredClone(base)
  invalid.maps[0].worldX = invalid.maps[1].worldX
  invalid.maps[0].worldY = invalid.maps[1].worldY
  await upload(invalid)
  assert.match(await page.innerText('#notice'), /重叠/)
  assert.deepEqual(await readSaved(), moved)
  await upload({ ...base, projectId: 'invalid' })
  assert.match(await page.innerText('#notice'), /其他游戏/)
  await upload(base)
  assert.deepEqual(await readSaved(), base)
  const search = page.locator('#atlas-search')
  await search.fill('004')
  await search.press('Enter')
  await done()
  assert.equal((await data()).selected, '4')
  assert.ok(Number((await data()).visible) < 5)
  const old = Number((await data()).x)
  const m = (await page.locator('#mini').boundingBox())!
  await page.mouse.click(m.x + m.width * 0.2, m.y + m.height * 0.32)
  await done()
  assert.ok(Math.abs(Number((await data()).x) - old) > 150)
  await click('atlas-fit')
  await settled()
  const id1 = await point(card(1), 9, 9)
  await page.mouse.dblclick(id1.x, id1.y)
  await page.locator('#title').filter({ hasText: '青铃镇' }).waitFor()
  assert.equal(await canvas.isVisible(), false)
  await click('atlas-mode')
  await settled()
  await click('graph-mode')
  await page.locator('#title').filter({ hasText: '世界拓扑' }).waitFor()
  await click('back')
  await settled()
  assert.equal(await canvas.isVisible(), true)

  const png = await getFile('atlas-export', 'world_atlas.png')
  const img = await imageInfo(png)
  assert.deepEqual([img.width, img.height], [4448, 2168])
  const px = card(1).worldX + 13.5 * 48 + 40,
    py = card(1).worldY + 5.5 * 48 + 40
  const label = img.color(55, 60)
  await click('export-toggle')
  for (const field of ['lines', 'markers', 'names']) await page.uncheck('#export-' + field)
  const raw = await imageInfo(await getFile('atlas-export', 'world_plain.png'))
  assert.notDeepEqual(label, raw.color(55, 60))
  assert.notDeepEqual(img.color(px, py), raw.color(px, py))
  assert.notDeepEqual(
    img.color(40 + 1452, 40 + card(1).worldY + 11.5 * 48),
    raw.color(40 + 1452, 40 + card(1).worldY + 11.5 * 48),
  )
  const reference = await page.request.get(url + '/api/project')
  assert.equal(reference.ok(), true)
  if (!process.argv[2]) {
    // A layout saved by an existing Phase 1 preview can be imported explicitly.
    const project: UnifiedProject = await reference.json()
    const catalog = project.maps.map((info) => {
      const { width, height, tileWidth, tileHeight } = card(info.id)
      return { ...info, width, height, tileWidth, tileHeight }
    })
    const legacyId = createHash('sha256')
      .update(JSON.stringify([project.engine, project.name, catalog, project.transfers]))
      .digest('hex')
    assert.notEqual(legacyId, base.projectId)
    await upload({ ...moved, projectId: legacyId })
    assert.match(await page.innerText('#notice'), /已应用导入/)
    assert.deepEqual(await readSaved(), moved)
    const large = structuredClone(base)
    large.maps.find((c) => c.id === 4)!.worldX = 19_500
    await upload(large)
    await click('export-toggle')
    assert.match(await page.innerText('#export-dimensions'), /安全缩放/)
    const big = await readFile(await getFile('atlas-export', 'scaled.png'))
    assert.equal(big.readUInt32BE(16), 16384)
    assert.ok(big.length > 100_000 && big.readUInt32BE(20) * 16384 <= 48_000_000)
    await upload(base)
  }
  await page.setViewportSize({ width: 390, height: 780 })
  await click('atlas-fit')
  await settled()
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390)
  assert.equal((await data()).visible, '5')
  await screen('atlas-mobile')
  assert.deepEqual(errors, [])
  console.log(
    'PASS',
    browser.version(),
    url,
    '5 maps, 4 links, hover, fly both ways, Shift drag, 5 display modes, layout import/export & reload, search, minimap, single, graph, 4448 × 2168 export, mobile',
    process.argv[2] ? '' : 'and safe resize',
  )
} catch (error) {
  console.log('Failure state', await data(), errors)
  await screen('atlas-failure')
  throw error
} finally {
  await browser.close()
  server?.close()
  server?.closeAllConnections()
}
