import { chromium } from 'playwright-core'
import { mkdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { strict as assert } from 'node:assert'
import { serve } from '../packages/cli/src/server.js'
import type { AddressInfo } from 'node:net'

const out = '.local/screens'
await mkdir(out, { recursive: true })
const browser = await chromium.launch({ channel: process.env.URM_BROWSER || 'chrome', headless: true })
console.log('Browser', browser.version())
const page = await browser.newPage({ viewport: { width: 1440, height: 930 }, acceptDownloads: true })
const errors: string[] = []
page.on('pageerror', (error) => {
  errors.push(error.message)
  console.error(error)
})
const shot = async (name: string) => page.screenshot({ path: join(out, name + '.png') })
const canvas = page.locator('#canvas')
const click = (key: string) => page.locator('#' + key).click({ timeout: 4000 })
const text = (key: string) => page.locator('#' + key).innerText()
const waitFor = async (name: string) =>
  page.locator('#title').filter({ hasText: name }).waitFor({ timeout: 10000 })
async function check(root: string, check: () => Promise<void>) {
  const server = await serve(root, 0)
  const url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
  try {
    const res = await fetch(url + '/api/asset?ref=../package.json')
    assert.ok(!res.ok)
    assert.equal((await fetch(url + '/api/project', { method: 'POST' })).status, 403)
    await page.goto(url)
    if (res.status !== 422) {
      await page.waitForFunction(
        () => {
          const d = document.getElementById('atlas')!.dataset
          return d.ready === 'true' && d.pending === '0' && Number(d.cachePixels) > 0
        },
        undefined,
        { timeout: 20000 },
      )
      assert.equal(await page.locator('#atlas').isVisible(), true)
      assert.equal(await page.locator('#atlas').getAttribute('data-visible'), await text('count'))
      if (root === '.local/BrowserQuest') {
        await shot('real-atlas')
        const route = page.locator('#routes button').first()
        assert.match((await route.getAttribute('title'))!, /155, 311/)
        await route.click()
        await page.locator('#notice').filter({ hasText: '155, 311' }).waitFor({ timeout: 8000 })
        await shot('real-atlas-landing')
      }
      await click('map-mode')
    }
    await check()
    console.log('PASS', root.split(/[\\/]/).at(-1))
  } finally {
    server.close()
    server.closeAllConnections()
  }
}

async function point(col: number, row: number, cols: number, rows: number, tw: number) {
  const r = (await canvas.boundingBox())!
  const s = Math.min(4, (r.width - 64) / (cols * tw), (r.height - 77) / (rows * tw))
  return {
    x: r.x + r.width / 2 + (col + 0.5 - cols / 2) * tw * s,
    y: r.y + r.height / 2 - 9 + (row + 0.5 - rows / 2) * tw * s,
  }
}

try {
  await check('.local/demo', async () => {
    await waitFor('青铃镇')
    await click('motion')
    await shot('demo')
    assert.equal(await page.locator('.entry').count(), 5)
    await click('collapse')
    assert.equal(await page.locator('.entry').count(), 1)
    await click('collapse')
    await page.fill('#search', '星落')
    assert.equal(await page.locator('.entry').count(), 1)
    await page.fill('#search', '')
    const before = await canvas.screenshot()
    for (const layer of ['ground', 'upper', 'shadow', 'events', 'links', 'collision']) {
      await click('layer-' + layer)
      const after = await canvas.screenshot()
      assert.ok(!before.equals(after), '图层未发生变化：' + layer)
      if (layer === 'collision') await shot('collision')
      await click('layer-' + layer)
    }
    const tile = await point(10, 10, 30, 20, 48)
    await page.mouse.move(tile.x, tile.y)
    assert.match(await text('tip'), /邮差/)
    await page.mouse.click(tile.x, tile.y)
    assert.match(await text('body'), /编号/)
    await click('close')
    const entry = await point(13, 5, 30, 20, 48)
    await page.mouse.click(entry.x, entry.y)
    await waitFor('青穗旅舍')
    assert.match(await text('notice'), /7, 10/)
    await shot('landing')
    const r = (await canvas.boundingBox())!
    await page.mouse.move(r.x + r.width / 2, r.y + r.height / 2)
    assert.match(await text('coords'), /X 7.*Y 10/)
    await click('back')
    await waitFor('青铃镇')
    await page.mouse.move(r.x + r.width / 2, r.y + r.height / 2)
    const percent = await text('percent')
    await page.mouse.wheel(0, -200)
    await page.waitForFunction((old) => document.getElementById('percent')!.textContent !== old, percent, {
      timeout: 4000,
    })
    await page.mouse.move(r.x + 200, r.y + 240)
    const first = await text('coords')
    await page.mouse.down()
    await page.mouse.move(r.x + 340, r.y + 360, { steps: 6 })
    await page.mouse.up()
    await page.mouse.move(r.x + 200, r.y + 240)
    assert.notEqual(await text('coords'), first)
    await click('fit')
    await click('graph-mode')
    await shot('graph')
    const gs = Math.min(1.4, (r.width - 64) / 830, (r.height - 77) / 441)
    await page.mouse.click(r.x + r.width / 2, r.y + r.height / 2 - 9 + (80 - 441 / 2) * gs)
    await waitFor('银杏小径')
    await click('map-mode')
    const downloading = page.waitForEvent('download', { timeout: 4000 })
    await click('download')
    assert.equal((await downloading).suggestedFilename(), 'Map002.png')
    await page.setViewportSize({ width: 390, height: 780 })
    await click('menu')
    await page.locator('[data-id="1"]').click()
    await waitFor('青铃镇')
    await shot('mobile')
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390)
    await page.setViewportSize({ width: 1440, height: 930 })
  })
  for (const kind of ['mv', 'mz', 'tiled']) {
    await check('.local/' + kind, async () => {
      const tiled = kind === 'tiled'
      await waitFor(tiled ? '渡口' : '图块图鉴')
      assert.equal(await text('engine'), tiled ? 'Tiled' : 'RPG Maker ' + kind.toUpperCase())
      assert.equal(await page.locator('#issues').isVisible(), false)
      const p = tiled ? await point(13, 7, 16, 12, 32) : await point(7, 1, 8, 3, 48)
      await page.mouse.click(p.x, p.y)
      await waitFor(tiled ? '小岛' : '侧室')
    })
  }
  if (existsSync('.local/BrowserQuest/tools/maps/tmx/map.tmx')) {
    await check('.local/BrowserQuest', async () => {
      await waitFor('map')
      assert.match(await text('dimensions'), /172 × 314/)
      await click('plus')
      await click('layer-upper')
      await click('reset')
      await click('fit')
      assert.equal(await text('links'), '84 条传送')
      assert.equal(await text('events'), '97 个事件')
      await click('layer-links')
      await click('layer-events')
      await shot('real-tiled')
      await click('reset')
      await click('links')
      await page.locator('#body button').first().click()
      await page.locator('#notice').filter({ hasText: '155, 311' }).waitFor({ timeout: 8000 })
      await shot('real-landing')
      console.log('Tiled', await text('events'), await text('links'), await text('issues'))
    })
  }
  if (process.argv[2])
    await check(process.argv[2], async () => {
      await page.locator('#error').waitFor({ timeout: 5000 })
      assert.match(await text('error'), /Cocos Creator/)
      await shot('unsupported')
    })
  assert.deepEqual(errors, [])
} catch (error) {
  await shot('failure')
  throw error
} finally {
  await browser.close()
}
