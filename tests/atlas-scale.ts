import assert from 'node:assert/strict'
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { exportSize } from '../apps/viewer/src/atlasModel.js'
import { chromium, type Page } from 'playwright-core'
import { validLayout, type UnifiedProject } from '@urm/core'
import { serve } from '../packages/cli/src/server.js'

const count = 500,
  columns = 22,
  connected = columns * 20
const width = 40,
  height = 24,
  unit = 32
const viewport = { width: 1440, height: 930 }
const nameOf = (id: number) => '青苔岛 ' + String(id).padStart(3, '0')
const mib = (n: number) => Number((n / 1048576).toFixed(2))

// Each map is a regular Tiled file on disk. Only the small original tilesheet is shared.
async function generate(root: string) {
  const atlas = createCanvas(unit * 8, unit)
  const ctx = atlas.getContext('2d')
  const colors = ['#83be76', '#62a56c', '#579059', '#83af61', '#367f9d', '#468eaf', '#dfbd8b', '#d9aa67']
  for (const [k, color] of colors.entries()) {
    ctx.fillStyle = color
    ctx.fillRect(k * unit, 0, unit, unit)
    ctx.fillStyle = '#ffffff40'
    ctx.fillRect(k * unit + 4, 7, 10 + k, 3)
    ctx.fillStyle = '#16342436'
    ctx.fillRect(k * unit + 16, 22, 9, 4)
  }
  await writeFile(join(root, 'coast.png'), atlas.toBuffer('image/png'))
  let edges = 0
  const save = async (id: number) => {
    const prop = (name: string, value: number | string) => ({
      name,
      type: typeof value === 'string' ? 'string' : 'int',
      value,
    })
    const doors: object[] = []
    const door = (target: number, x: number, y: number, tx: number, ty: number) => {
      edges++
      doors.push({
        id: doors.length + 1,
        name: nameOf(target),
        type: 'transfer',
        point: true,
        x: x * unit,
        y: y * unit,
        properties: [prop('targetMapId', target), prop('targetX', tx), prop('targetY', ty)],
      })
    }
    if (id <= connected) {
      // East and south are always reachable. Some return paths are intentionally one-way.
      if (id % columns) door(id + 1, width - 1, 12, 0, 12)
      if ((id - 1) % columns && id % 3) door(id - 1, 0, 12, width - 1, 12)
      if (id + columns <= connected) door(id + columns, 20, height - 1, 20, 0)
      if (id > columns && id % 4) door(id - columns, 20, 0, 20, height - 1)
    }
    const data = Array.from({ length: width * height }, (_, i) => {
      const x = i % width,
        y = Math.floor(i / width)
      if (x === 20 || y === 12) return 7 + ((x + y) % 2)
      if (y < 3 + (id % 5) || x > 35 - (id % 4)) return 5 + ((x * y + id) % 2)
      return 1 + ((((id + 5) * x + y * 11 + id) % 17) % 4)
    })
    const doc = {
      type: 'map',
      version: '1.10',
      orientation: 'orthogonal',
      renderorder: 'right-down',
      infinite: false,
      width,
      height,
      tilewidth: unit,
      tileheight: unit,
      properties: [prop('mapId', id), prop('name', nameOf(id))],
      tilesets: [
        {
          firstgid: 1,
          name: 'Coast',
          columns: 8,
          tilecount: 8,
          tilewidth: unit,
          tileheight: unit,
          image: 'coast.png',
          imagewidth: unit * 8,
          imageheight: unit,
        },
      ],
      layers: [
        { id: 1, type: 'tilelayer', name: 'ground', width, height, data },
        { id: 2, type: 'objectgroup', name: 'doors', objects: doors },
      ],
    }
    await writeFile(join(root, 'Map' + String(id).padStart(3, '0') + '.tmj'), JSON.stringify(doc))
  }
  for (let i = 0; i < count; i += 20)
    await Promise.all(Array.from({ length: Math.min(20, count - i) }, (_, j) => save(i + j + 1)))
  return edges
}

async function settle(page: Page, all: boolean) {
  await page.waitForFunction(
    ({ all, count }) => {
      const data = document.getElementById('atlas')?.dataset
      return (
        data?.ready === 'true' &&
        data.pending === '0' &&
        Number(data.cachePixels) > 0 &&
        (all ? Number(data.visible) === count : Number(data.visible) > 0 && Number(data.visible) < count)
      )
    },
    { all, count },
    { timeout: 90000 },
  )
}

// Count actual browser animation callbacks, including long gaps. No synthetic timestamps,
// no assumed refresh rate, no FPS pass threshold.
async function sample(page: Page, phase: 'zoom' | 'pan') {
  const series = await page.evaluate(async (phase) => {
    const canvas = document.getElementById('atlas')!
    const rect = canvas.getBoundingClientRect()
    const times: number[] = [],
      scales: number[] = [],
      visible: number[] = []
    let peakPixels = 0
    for (let i = 0; i <= 120; i++) {
      times.push(await new Promise<number>((resolve) => requestAnimationFrame(resolve)))
      scales.push(Number(canvas.dataset.scale))
      visible.push(Number(canvas.dataset.visible))
      peakPixels = Math.max(peakPixels, Number(canvas.dataset.cachePixels))
      if (phase === 'zoom' && i < 120)
        canvas.dispatchEvent(
          new WheelEvent('wheel', {
            bubbles: true,
            cancelable: true,
            deltaY: i % 20 < 10 ? -18 : 18,
            deltaMode: 0,
            clientX: rect.left + rect.width / 2,
            clientY: rect.top + rect.height / 2,
          }),
        )
    }
    return { times, scales, visible, peakPixels }
  }, phase)
  const intervals = series.times
    .slice(1)
    .map((t, i) => t - series.times[i])
    .sort((a, b) => a - b)
  const quantile = (q: number) => intervals[Math.ceil(q * intervals.length) - 1]
  const seconds = (series.times.at(-1)! - series.times[0]) / 1000
  return {
    frames: intervals.length,
    durationMs: Math.round(seconds * 1000),
    fps: Number((intervals.length / seconds).toFixed(2)),
    medianMs: Number(quantile(0.5).toFixed(2)),
    p95Ms: Number(quantile(0.95).toFixed(2)),
    worstMs: Number(intervals.at(-1)!.toFixed(2)),
    scale: [Math.min(...series.scales), Math.max(...series.scales)],
    visible: [Math.min(...series.visible), Math.max(...series.visible)],
    peakCachePixels: series.peakPixels,
  }
}

async function benchmark(root: string, expectedEdges: number) {
  const before = performance.now()
  const server = await serve(root, 0)
  const opened = performance.now()
  const channel = process.env.URM_BROWSER || 'chrome'
  let peakRss = process.memoryUsage.rss()
  const timer = setInterval(() => {
    peakRss = Math.max(peakRss, process.memoryUsage.rss())
  }, 200)
  try {
    const address = server.address()
    assert.ok(address && typeof address !== 'string')
    const url = 'http://127.0.0.1:' + address.port
    const project = (await (await fetch(url + '/api/project')).json()) as UnifiedProject
    assert.equal(project.maps.length, count)
    assert.equal(project.transfers.length, expectedEdges)
    assert.deepEqual(project.warnings, [])
    const reached = new Set([1])
    for (const id of reached)
      for (const t of project.transfers) if (t.sourceMapId === id) reached.add(t.targetMapId)
    assert.equal(reached.size, connected)
    const browser = await chromium.launch({ channel, headless: true })
    try {
      const page = await browser.newPage({ viewport, deviceScaleFactor: 1 })
      const session = await page.context().newCDPSession(page)
      const loaded = new Set<number>(),
        tiles = new Set<string>(),
        errors: string[] = []
      page.on('pageerror', (error) => errors.push(error.message))
      page.on('response', (response) => {
        const path = new URL(response.url()).pathname
        const match = /^\/api\/atlas\/(\d+)\/(thumb|tile)\.png$/.exec(path)
        if (!match) return
        if (response.status() !== 200 || Number(response.headers()['x-atlas-warning-count']) > 0)
          errors.push(
            path + ' HTTP ' + response.status() + ' ' + (response.headers()['x-atlas-warnings'] ?? ''),
          )
        else if (match[2] === 'thumb') loaded.add(Number(match[1]))
        else tiles.add(response.url())
      })
      const canvas = page.locator('#atlas')
      const snapshot = async () => {
        const { usedSize } = await session.send('Runtime.getHeapUsage')
        const s = await canvas.evaluate((el) => ({
          visible: Number(el.dataset.visible),
          scale: Number(el.dataset.scale),
          cachePixels: Number(el.dataset.cachePixels),
        }))
        return {
          ...s,
          bitmapMiB: mib(s.cachePixels * 4),
          browserJsHeapMiB: mib(usedSize),
          nodeRssMiB: mib(process.memoryUsage.rss()),
        }
      }
      const start = performance.now()
      await page.goto(url)
      await canvas.waitFor({ state: 'visible' })
      await page.waitForFunction(() => document.getElementById('atlas')?.dataset.ready === 'true')
      const first = performance.now()
      await settle(page, true)
      const complete = performance.now()
      assert.equal(loaded.size, count, '必须收到全部 500 张不同地图的成功预览响应')
      await page.screenshot({ path: '.local/screens/atlas-500.png' })
      await page.locator('#routes').evaluate((el) => (el.scrollTop = el.scrollHeight))
      await page.waitForFunction(() => document.querySelectorAll('#routes button').length > 40)
      await page.locator('#layout-toggle').click()
      await page.locator('#layout-auto').click()
      const saved = await page.evaluate(() => {
        const key = Object.keys(localStorage).find((k) => k.startsWith('urm.atlas.v1.'))!
        return JSON.parse(localStorage.getItem(key)!).maps as { id: number; worldX: number; worldY: number }[]
      })
      const cards = saved.map((m) => ({
        ...m,
        name: nameOf(m.id),
        width,
        height,
        tileWidth: unit,
        tileHeight: unit,
        isolated: m.id > connected,
        parentId: 0,
      }))
      assert.equal(cards.length, count)
      assert.ok(validLayout(cards), '500 张实际布局含标题重叠')
      assert.ok(
        Math.min(...cards.filter((c) => c.isolated).map((c) => c.worldY)) >
          Math.max(...cards.filter((c) => !c.isolated).map((c) => c.worldY + height * unit)),
      )
      await settle(page, true)
      const initial = await snapshot()
      console.log(
        'Atlas load',
        JSON.stringify({
          channel,
          version: browser.version(),
          viewport,
          maps: count,
          connected,
          isolated: count - connected,
          edges: expectedEdges,
          previewIds: loaded.size,
          serverOpenMs: Math.round(opened - before),
          firstFrameMs: Math.round(first - start),
          allPreviewsMs: Math.round(complete - start),
          initial,
        }),
      )
      const zoom = await sample(page, 'zoom')
      assert.ok(zoom.scale[1] > zoom.scale[0], '滚轮未触发缩放')
      const search = page.locator('#atlas-search')
      await search.fill(nameOf(231))
      await search.press('Enter')
      await settle(page, false)
      const box = await canvas.boundingBox()
      assert.ok(box)
      const x = box.x + box.width / 2,
        y = box.y + box.height / 2
      await canvas.focus()
      await page.mouse.move(x, y)
      for (let i = 0; i < 12 && Number(await canvas.getAttribute('data-scale')) < 1.1; i++) {
        await page.mouse.wheel(0, -180)
        await page.waitForTimeout(80)
      }
      await page.waitForTimeout(350)
      await settle(page, false)
      const local = await snapshot()
      assert.ok(local.visible < initial.visible && local.scale > initial.scale, '局部缩放后应剔除视口外的地图')
      assert.ok(tiles.size > 0, '放大后未收到原始分辨率切片')
      const image = await canvas.screenshot()
      await page.keyboard.down('Space')
      await page.mouse.down()
      let moving = true,
        moves = 0
      const track = sample(page, 'pan').finally(() => {
        moving = false
      })
      const drive = async () => {
        while (moving) {
          const sign = moves % 2 === 0 ? 1 : -1
          await page.mouse.move(x + sign * box.width * 0.18, y + sign * box.height * 0.1, { steps: 24 })
          moves++
        }
      }
      const [pan] = await Promise.all([track, drive()])
      await page.mouse.up()
      await page.keyboard.up('Space')
      await settle(page, false)
      assert.ok(moves > 0 && !image.equals(await canvas.screenshot()), '拖动期间画面未变化')
      const afterPan = await snapshot()
      await page.locator('#atlas-fit').click()
      await settle(page, true)
      const fitted = await snapshot()
      console.log(
        'Atlas rAF',
        JSON.stringify({
          zoom,
          local,
          pan,
          afterPan,
          hdTiles: tiles.size,
          fitted,
          peakNodeRssMiB: mib(peakRss),
        }),
      )
      console.log(
        '120 rAF intervals per phase. Alternating wheel events, then Space + mouse drag. JS heap excludes GPU memory. Bitmap estimate = cached pixels × 4. Node RSS includes server and test runner.',
      )
      const startExport = performance.now()
      await page.locator('#export-toggle').click()
      assert.match(await page.innerText('#export-dimensions'), /安全缩放/)
      const pending = page.waitForEvent('download', { timeout: 120000 })
      await page.locator('#atlas-export').click()
      const download = await pending
      const file = '.local/screens/atlas-500-export.png'
      await download.saveAs(file)
      const elapsed = Math.round(performance.now() - startExport)
      const output = await loadImage(file)
      const expected = exportSize(cards)
      assert.equal(output.width, expected.width)
      assert.equal(output.height, expected.height)
      assert.ok(output.width * output.height <= 48_000_000)
      const ctx = createCanvas(1, 1).getContext('2d')
      const cam = expected.camera
      for (const c of cards) {
        // The fourth column on row ten of the fixture is grass, away from titles and portals.
        const x = Math.floor(cam.x + (c.worldX + unit * 3.5) * cam.scale)
        const y = Math.floor(cam.y + (c.worldY + unit * 9.5) * cam.scale)
        ctx.drawImage(output, x, y, 1, 1, 0, 0, 1, 1)
        const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data
        assert.ok(g > r && g > b, '地图 #' + c.id + ' 未检测到草地')
      }
      console.log(
        'Atlas PNG',
        JSON.stringify({ width: output.width, height: output.height, elapsed, verifiedMaps: cards.length }),
      )
      assert.deepEqual(errors, [])
    } finally {
      await browser.close()
    }
  } finally {
    clearInterval(timer)
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()))
      server.closeAllConnections()
    })
  }
}

await mkdir('.local/screens', { recursive: true })
const parent = await realpath('.local')
assert.equal(parent, join(await realpath('.'), '.local'))
const root = await mkdtemp(join(parent, 'scale-atlas-'))
try {
  await benchmark(root, await generate(root))
} finally {
  const actual = await realpath(root)
  assert.equal(actual, root)
  assert.equal(dirname(actual), parent)
  assert.match(basename(actual), /^scale-atlas-[a-zA-Z0-9]{6}$/)
  await rm(actual, { recursive: true })
}
