import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { chromium, type Page } from 'playwright-core'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { TITLE } from '@urm/core'
import { serve } from '../packages/cli/src/server.js'
import { generateVisualFixture } from './visual-fixture.js'

type Card = {
  id: number
  worldX: number
  worldY: number
  pixelWidth: number
  pixelHeight: number
  offsetX?: number
  offsetY?: number
}
type Layout = { projectId: string; maps: Card[]; view: { trim: boolean; hideStory: boolean; sprites: boolean } }
const card = (layout: Layout, id: number) => layout.maps.find((m) => m.id === id)!
const defaults = { hideStory: true, trim: true, sprites: true }
const controls = { hideStory: 'atlas-hide-story', trim: 'atlas-trim', sprites: 'atlas-sprites' } as const

async function image(file: string) {
  const img = await loadImage(await readFile(file))
  const ctx = createCanvas(img.width, img.height).getContext('2d')
  ctx.drawImage(img, 0, 0)
  return {
    width: img.width,
    height: img.height,
    at(x: number, y: number, color: string) {
      assert.equal(
        Buffer.from(ctx.getImageData(x, y, 1, 1).data).toString('hex'),
        color + 'ff',
        basename(file) + ' @ ' + x + ', ' + y,
      )
    },
  }
}
type Raster = Awaited<ReturnType<typeof image>>
function room(png: Raster, x: number, y: number, sprites: boolean) {
  for (const [i, dx] of [168, 312, 456, 600].entries())
    png.at(x + dx, y + 312, sprites ? ['ffe066', '2ebfa0', '3f86da', 'fd674d'][i] : '143e56')
  png.at(x + 513, y + 270, sprites ? '396bb6' : '143e56')
}

function verifyAtlas(png: Raster, layout: Layout) {
  // Compute bounds from downloaded positions and the fixture, independently
  // of the viewer camera. A visible story shelf reserves a second heading.
  const shown = layout.maps.filter((m) => !layout.view.hideStory || [1, 3, 4].includes(m.id))
  const left = Math.min(...shown.map((m) => m.worldX))
  const top = Math.min(...shown.map((m) => m.worldY)) - TITLE * (layout.view.hideStory ? 1 : 2)
  const right = Math.max(...shown.map((m) => m.worldX + m.pixelWidth))
  const bottom = Math.max(...shown.map((m) => m.worldY + m.pixelHeight))
  assert.deepEqual([png.width, png.height], [right - left + 80, bottom - top + 80])
  const origin = (id: number) => {
    const c = card(layout, id)
    return { x: c.worldX - left + 40, y: c.worldY - top + 40 }
  }
  const sky = origin(1),
    bridge = origin(3),
    cabin = origin(4)
  png.at(sky.x + 621, sky.y + 156, 'fff2b7')
  png.at(sky.x + 863, sky.y + 575, '328aa0')
  const x = bridge.x - (layout.view.trim ? 480 : 0),
    y = bridge.y - (layout.view.trim ? 96 : 0)
  png.at(x + 552, y + 312, '233443')
  png.at(x + 744, y + 312, '754651')
  png.at(x + 792, y + 312, 'e4a670')
  room(png, cabin.x, cabin.y, layout.view.sprites)
  if (!layout.view.hideStory) {
    const story = origin(2)
    png.at(story.x + 75, story.y + 75, '233443')
  }
}

async function check(page: Page, url: string, out: string, mv: string, mz: string) {
  const errors: string[] = []
  page.on('pageerror', (err) => errors.push(err.message))
  page.on('response', (res) => {
    if (res.status() >= 400 && res.url().startsWith(url + '/api/')) errors.push(res.status() + ' ' + res.url())
  })
  page.setDefaultTimeout(10000)
  const atlas = page.locator('#atlas')
  const state = () => atlas.evaluate((el) => ({ ...el.dataset }))
  const entry = (id: number) => page.locator('#tree .entry[data-id="' + id + '"]')
  const click = (id: string) => page.locator('#' + id).click()
  const shot = (name: string) => page.screenshot({ path: join(out, name + '.png') })
  const frame = () => page.evaluate(() => new Promise(requestAnimationFrame))
  async function visibleDoor(selector: string, visible: boolean) {
    // Look for the door's distinctive teal fill in the live canvas. This
    // also detects stale previews when the downloaded image is correct.
    const found = await page.locator(selector).evaluate((el) => {
      const c = el as HTMLCanvasElement
      const { data } = c.getContext('2d')!.getImageData(0, 0, c.width, c.height)
      for (let i = 0; i < data.length; i += 4)
        if (data[i] === 46 && data[i + 1] === 191 && data[i + 2] === 160 && data[i + 3] === 255) return true
      return false
    })
    assert.equal(found, visible, selector + ' · 门贴图')
  }
  async function settled() {
    await frame()
    await page.waitForFunction(
      () => {
        const d = document.getElementById('atlas')?.dataset
        return d?.ready === 'true' && d.flight === 'false' && d.pending === '0' && Number(d.cachePixels) > 0
      },
      undefined,
      { timeout: 20000 },
    )
    await frame()
  }
  async function download(button: string, name: string) {
    const [d] = await Promise.all([page.waitForEvent('download', { timeout: 35000 }), click(button)])
    const path = join(out, name)
    await d.saveAs(path)
    return path
  }
  async function layout(name: string) {
    await click('layout-toggle')
    const saved: Layout = JSON.parse(await readFile(await download('layout-save', name + '.json'), 'utf8'))
    assert.deepEqual(saved.maps.map((c) => c.id).sort(), [1, 2, 3, 4, 5])
    const bridge = card(saved, 3)
    assert.deepEqual(
      [bridge.pixelWidth, bridge.pixelHeight, bridge.offsetX ?? 0, bridge.offsetY ?? 0],
      saved.view.trim ? [1008, 432, 480, 96] : [1536, 672, 0, 0],
    )
    assert.deepEqual([card(saved, 1).pixelWidth, card(saved, 1).pixelHeight], [864, 576])
    return saved
  }
  async function flags(view: Layout['view']) {
    for (const key of Object.keys(controls) as (keyof typeof controls)[]) {
      const b = page.locator('#' + controls[key])
      assert.ok(await b.isVisible(), key)
      assert.equal(await b.getAttribute('aria-pressed'), String(view[key]), key)
    }
  }
  async function overview(view: Layout['view']) {
    await settled()
    await flags(view)
    const maps = view.hideStory ? 3 : 5,
      links = view.hideStory ? 2 : 5
    const data = await state()
    assert.equal(data.visible, String(maps))
    assert.equal(data.linkCount, String(links))
    assert.equal(await page.innerText('#atlas-count'), maps + ' 张地图')
    assert.equal(await page.innerText('#atlas-edges'), links + ' 条连线')
    assert.equal(await page.innerText('#story-count'), '2')
    assert.equal(await page.locator('#tree .entry').count(), 5)
    if (!data.selected) {
      assert.equal(await page.locator('#routes button').count(), links)
      assert.equal(
        await page.locator('#routes button').filter({ hasText: '序章中枢' }).count(),
        view.hideStory ? 0 : 3,
      )
    }
  }
  async function point(c: Card, x: number, y: number) {
    const d = await state(),
      box = (await atlas.boundingBox())!
    return {
      x: box.x + Number(d.x) + (c.worldX + (x + 0.5) * 48 - (c.offsetX ?? 0)) * Number(d.scale),
      y: box.y + Number(d.y) + (c.worldY + (y + 0.5) * 48 - (c.offsetY ?? 0)) * Number(d.scale),
    }
  }
  async function hover(c: Card, x: number, y: number) {
    const p = await point(c, x, y)
    await page.mouse.move(p.x, p.y)
    await frame()
    assert.ok((await page.innerText('#atlas-location')).endsWith(x + ', ' + y))
    return p
  }
  async function arrive(c: Card, x: number, y: number) {
    await page.waitForSelector('#atlas[data-selected="' + c.id + '"][data-flight="false"]')
    await settled()
    const box = (await atlas.boundingBox())!,
      p = await point(c, x, y)
    assert.ok(Math.abs(p.x - box.x - box.width / 2) < 0.05 && Math.abs(p.y - box.y - box.height / 2) < 0.05)
    assert.ok((await page.innerText('#notice')).includes('(' + x + ', ' + y + ')'))
    const dot = await atlas.evaluate((el) => {
      const c = el as HTMLCanvasElement
      return [...c.getContext('2d')!.getImageData(c.width / 2, c.height / 2, 1, 1).data]
    })
    assert.deepEqual(dot, [255, 239, 120, 255])
  }
  async function single(id: number, title: string) {
    await entry(id).click()
    await page.locator('#title').filter({ hasText: title }).waitFor()
    assert.ok(await atlas.isHidden())
    assert.equal(await page.getAttribute('#map-mode', 'aria-pressed'), 'true')
    await frame()
  }
  async function switchProject(root: string, title: string) {
    await click('switch-game')
    await page.waitForSelector('#import-dialog[open] #game-dir:not([readonly])')
    await page.fill('#game-dir', root)
    await click('detect-game')
    await page.waitForSelector('#detect-result[data-state=ok]')
    assert.ok((await page.innerText('#detect-result')).includes(title))
    const [res] = await Promise.all([
      page.waitForResponse((r) => r.url().endsWith('/api/project/open')),
      click('open-game'),
    ])
    assert.equal(res.status(), 200)
    await page.waitForSelector('#import-dialog', { state: 'hidden' })
    await page.locator('#project').filter({ hasText: title }).waitFor()
    await settled()
  }

  try {
    await page.goto(url)
    await overview(defaults)
    assert.match(await entry(1).innerText(), /远景图/)
    assert.match(await entry(2).innerText(), /事件图/)
    assert.match(await entry(5).innerText(), /空白图/)
    const base = await layout('layout')
    assert.deepEqual(base.view, defaults)
    await visibleDoor('#atlas', true)
    await shot('atlas')
    await click('atlas-hide-story')
    const reveal = { ...defaults, hideStory: false }
    await overview(reveal)
    const all = await layout('all')
    assert.deepEqual(all.view, reveal)
    assert.deepEqual(all.maps, base.maps)
    await shot('atlas-all')
    await click('atlas-hide-story')
    await overview(defaults)

    // The bridge has a 480 x 96 offset. The first arrival is in a blank
    // column, one tile left of the reverse departure.
    const light = card(base, 1),
      bridge = card(base, 3)
    await hover(bridge, 15, 6)
    const door = await hover(light, 17, 6)
    assert.match(await page.innerText('#tip'), /星落灯塔.*17, 6.*潮汐长桥.*11, 6/)
    await shot('transfer-hover')
    await page.mouse.click(door.x, door.y)
    await arrive(bridge, 11, 6)
    await shot('transfer-arrival')
    const back = await hover(bridge, 12, 6)
    assert.match(await page.innerText('#tip'), /潮汐长桥.*12, 6.*星落灯塔.*16, 6/)
    await page.mouse.click(back.x, back.y)
    await arrive(light, 16, 6)
    await click('atlas-fit')
    await page.keyboard.press('Escape')
    await overview(defaults)

    await single(2, '序章中枢')
    assert.match(await page.innerText('#notice'), /无瓦片数据.*3 条显示图片指令.*3 条传送指令.*剧情/)
    await shot('story')
    await single(1, '星落灯塔')
    const sky = await image(await download('download', 'skyline.png'))
    assert.deepEqual([sky.width, sky.height], [864, 576])
    sky.at(621, 156, 'fff2b7')
    sky.at(863, 575, '328aa0')
    await shot('skyline-view')
    await single(3, '潮汐长桥')
    const rect = (await page.locator('#canvas').boundingBox())!
    const unit = Math.min((rect.width - 64) / 21, (rect.height - 77) / 9)
    const left = (rect.width - unit * 21) / 2,
      top = (rect.height - unit * 9) / 2 - 9
    const pixel = (x: number, y: number) =>
      page.locator('#canvas').evaluate(
        (el, [x, y]) => {
          const c = el as HTMLCanvasElement
          return [...c.getContext('2d')!.getImageData(x, y, 1, 1).data]
        },
        [left + (x - 9.5) * unit, top + (y - 1.5) * unit],
      )
    const outside = await pixel(9, 6)
    const entrance = await pixel(11, 6)
    await click('layer-collision')
    await frame()
    // The buffer begins at logical (10,2). Bounds also apply to the
    // collision overlay. A blocked tile at (13,3) abuts a passable one.
    assert.deepEqual(await pixel(9, 6), outside)
    assert.notDeepEqual(await pixel(11, 6), entrance)
    await page.mouse.move(rect.x + left + unit * 1.5, rect.y + top + unit * 4.5)
    assert.match(await page.innerText('#coords'), /X 11\s+Y 6/)
    await shot('bridge-grid')
    await click('layer-collision')
    const bridgeFile = await image(await download('download', 'bridge.png'))
    assert.deepEqual([bridgeFile.width, bridgeFile.height], [1536, 672])
    await single(4, '守塔人小屋')
    await click('layer-events')
    for (const on of [true, false]) {
      if (!on) await click('layer-sprites')
      assert.equal(await page.getAttribute('#layer-sprites', 'aria-checked'), String(on))
      const name = on ? 'sprites' : 'no-sprites'
      await frame()
      await visibleDoor('#canvas', on)
      await shot(name + '-view')
      const png = await image(await download('download', name + '.png'))
      assert.deepEqual([png.width, png.height], [768, 576])
      room(png, 0, 0, on)
    }

    // Single-map preferences never leak into world exports or vice versa.
    await click('atlas-mode')
    await overview(defaults)
    await visibleDoor('#atlas', true)
    const marked = await image(await download('atlas-export', 'world_atlas.png'))
    // Sample the green portal just above its white arrow in an otherwise
    // blank cell of the cropped bridge.
    marked.at(40 + bridge.worldX + 72, 40 + bridge.worldY + 216 - 6, '04794f')
    await click('export-toggle')
    for (const name of ['lines', 'markers']) await page.uncheck('#export-' + name)
    const world = async (name: string, saved: Layout) => {
      const png = await image(await download('atlas-export', name + '.png'))
      verifyAtlas(png, saved)
      return [png.width, png.height]
    }
    const trimmed = await world('world-trim', base)
    await click('atlas-hide-story')
    await overview(reveal)
    const everything = await world('world-all', all)
    assert.ok(everything[1] > trimmed[1])
    await click('atlas-hide-story')
    await click('atlas-sprites')
    await overview({ ...defaults, sprites: false })
    await visibleDoor('#atlas', false)
    const off = await layout('no-sprites')
    assert.equal(off.view.sprites, false)
    assert.deepEqual(await world('world-no-sprites', off), trimmed)
    await click('atlas-trim')
    const full = { trim: false, sprites: false, hideStory: true }
    await overview(full)
    const original = await layout('original')
    assert.deepEqual(original.view, full)
    const uncropped = await world('world-original', original)
    assert.ok(uncropped[0] > trimmed[0] || uncropped[1] > trimmed[1])
    await click('atlas-hide-story')
    const custom = { ...full, hideStory: false }
    await overview(custom)
    await page.reload()
    await overview(custom)
    const saved = await layout('reloaded')
    assert.deepEqual(saved.view, custom)
    assert.deepEqual(saved.maps, original.maps)
    await switchProject(mz, '星潮港 MZ')
    await overview(defaults)
    const other = await layout('mz')
    assert.notEqual(other.projectId, base.projectId)
    assert.deepEqual(other.view, defaults)
    assert.equal(await page.getAttribute('#layer-sprites', 'aria-checked'), 'true')
    await switchProject(mv, '星潮港 MV')
    await overview(custom)
    assert.deepEqual(await layout('restored'), saved)
    await page.setInputFiles('#layout-file', join(out, 'layout.json'))
    await page.locator('#notice').filter({ hasText: '已应用导入' }).waitFor()
    await overview(defaults)
    assert.deepEqual(await layout('imported'), base)
    assert.ok(await page.locator('#issues').isHidden())
    const onlyStory = join(dirname(mz), '纯事件工程')
    await generateVisualFixture(onlyStory, 'mz')
    for (const id of ['001', '003', '004']) {
      const file = join(onlyStory, 'data', 'Map' + id + '.json')
      const map = JSON.parse(await readFile(file, 'utf8'))
      map.data.fill(0)
      map.parallaxName = ''
      await writeFile(file, JSON.stringify(map))
    }
    // Empty atlas views intentionally have no image requests to wait for.
    await click('switch-game')
    await page.fill('#game-dir', onlyStory)
    await click('detect-game')
    await page.waitForSelector('#detect-result[data-state=ok]')
    await click('open-game')
    await page.locator('#atlas-empty').waitFor()
    assert.ok(await page.isDisabled('#atlas-export'))
    assert.equal(await page.innerText('#story-count'), '5')
    await click('atlas-reveal')
    await settled()
    assert.equal((await state()).visible, '5')
    assert.ok(await page.isEnabled('#atlas-export'))
    for (const width of [1281, 1024, 768, 390, 320]) {
      await page.setViewportSize({ width, height: 850 })
      await frame()
      assert.ok(await page.locator('#atlas-tools').evaluate((el) => el.scrollWidth <= el.clientWidth))
    }
    assert.deepEqual(errors, [])
    console.log(
      'PASS MV / MZ · 5 maps, 5 links → 3 maps, 2 links · bidirectional landing, story notice, sprites, PNGs, reload, layout import, project isolation',
      { trimmed, uncropped, everything },
    )
  } catch (err) {
    console.error('Visual verification failed', await state(), await page.textContent('#notice'), errors)
    await shot('failure')
    throw err
  }
}

await mkdir('.local', { recursive: true })
const local = await realpath('.local')
assert.equal(local, join(await realpath('.'), '.local'))
const out = join(local, 'visual-check')
await mkdir(out, { recursive: true })
assert.equal(await realpath(out), out)
const temp = await mkdtemp(join(local, 'test-visual-browser-'))
try {
  const mv = join(temp, '港口 MV'),
    mz = join(temp, '港口 MZ')
  await generateVisualFixture(mv, 'mv')
  await generateVisualFixture(mz, 'mz')
  const server = await serve(mv, 0, { recentFile: join(temp, 'recent.json') })
  try {
    const address = server.address()
    assert.ok(address && typeof address === 'object')
    const browser = await chromium.launch({ channel: process.env.URM_BROWSER || 'chrome', headless: true })
    try {
      console.log(browser.version())
      const page = await browser.newPage({ viewport: { width: 1440, height: 930 }, acceptDownloads: true })
      await check(page, 'http://127.0.0.1:' + address.port, out, mv, mz)
    } finally {
      await browser.close()
    }
  } finally {
    server.close()
    server.closeAllConnections()
  }
} finally {
  const actual = await realpath(temp)
  assert.equal(actual, temp)
  assert.equal(dirname(actual), local)
  assert.match(basename(actual), /^test-visual-browser-[a-z0-9]{6}$/i)
  await rm(actual, { recursive: true, maxRetries: 5 })
}
