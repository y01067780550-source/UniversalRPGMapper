import {
  drawMap,
  assetsOf,
  artRegion,
  isStory,
  type UnifiedProject,
  type UnifiedMap,
  type Layer,
  type Transfer,
  type MapEvent,
} from '@urm/core'
import { el, button, show, notice, tree, icon, pad, defaults, switches, storyHint } from './ui.js'
import { paintGraph, layout } from './graph.js'
import { place, kinds, type Camera, type Hit, type Point } from './overlays.js'
import { AtlasView } from './atlasView.js'
import { loadManifest, readProject, resource } from './atlasSource.js'
import type { OpenedProject } from '@urm/core/viewer'
import { bindImport } from './importGame.js'

const canvas = el<HTMLCanvasElement>('canvas')
const ctx = canvas.getContext('2d')!
const size = { x: 0, y: 0 }
const cam: Camera = { x: 0, y: 0, scale: 1 }
const opts = { ...defaults }
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
let project: UnifiedProject, map: UnifiedMap | undefined
let graph: ReturnType<typeof layout>
let atlas: AtlasView | undefined
let graphFromAtlas = false
let graphMode = false,
  loading = 0,
  paused = reduced,
  animated = false
let time = 0,
  startTime = performance.now(),
  lastTime = 0,
  queued = false,
  fitted = true
let target: Point | undefined,
  hits: Hit[] = []
let images = new Map<string, ImageBitmap>()
const buffer = document.createElement('canvas')
let bufferKey = ''
let activate: (id: number) => void
let saved: Camera | undefined
const history: { id: number; camera: Camera }[] = []
const warnings = new Set<string>()
const names = new Map<number, string>()
const title = (id: number) => names.get(id) ?? '#' + pad(id)
const errorMessage = (e: unknown) => (e instanceof Error ? e.message : String(e))

async function get(url: string) {
  const res = await fetch(resource(url))
  if (!res.ok) throw new Error((await res.json()).error ?? res.statusText)
  return res
}
function warn(messages: string[]) {
  const before = warnings.size
  for (const msg of messages) warnings.add(msg)
  if (warnings.size === before) return
  const ui = button('issues')
  ui.hidden = false
  const span = document.createElement('span')
  span.textContent = warnings.size + ' 条告警'
  ui.replaceChildren(icon('TriangleAlert'), span)
}
button('issues').onclick = () => show('工程告警', [...warnings].join('\n\n'))
function limits() {
  return graphMode
    ? [graph.width, graph.height]
    : map
      ? [map.width * map.tileWidth, map.height * map.tileHeight]
      : [1, 1]
}
function fit() {
  if (!map && !graphMode) return
  // Keep the camera in original map pixels. That gives sprites, passability,
  // hover and both kinds of transfer markers one shared logical origin.
  const {
    x,
    y,
    width: w,
    height: h,
  } = graphMode ? { x: 0, y: 0, width: graph.width, height: graph.height } : artRegion(map!, !!atlas?.trim)
  cam.scale = Math.max(0.00001, Math.min(graphMode ? 1.4 : 4, (size.x - 64) / w, (size.y - 77) / h))
  cam.x = (size.x - w * cam.scale) / 2 - x * cam.scale
  cam.y = (size.y - h * cam.scale) / 2 - 9 - y * cam.scale
  fitted = true
  requestPaint()
}
function zoom(scale: number, px = size.x / 2, py = size.y / 2) {
  scale = Math.max(0.00001, Math.min(24, scale))
  const k = scale / cam.scale
  cam.x = px + (cam.x - px) * k
  cam.y = py + (cam.y - py) * k
  cam.scale = scale
  fitted = false
  requestPaint()
}
function focus(at: Point) {
  if (!map) return
  cam.scale = Math.max(1, cam.scale)
  cam.x = size.x / 2 - (at.x + 0.5) * map.tileWidth * cam.scale
  cam.y = size.y / 2 - (at.y + 0.5) * map.tileHeight * cam.scale
  target = at
  fitted = false
  notice('已定位 · ' + map.name + '  (' + at.x + ', ' + at.y + ')')
  requestPaint()
}
function hidden() {
  const set = new Set<Layer['kind']>()
  if (!opts.ground) {
    set.add('ground')
    set.add('auto')
  }
  if (!opts.upper) set.add('upper')
  if (!opts.shadow) set.add('shadow')
  return set
}
function requestPaint() {
  if (!queued) {
    queued = true
    requestAnimationFrame(paint)
  }
}
function paint() {
  queued = false
  if (atlas?.visible) return
  hits = []
  const ratio = window.devicePixelRatio || 1
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
  ctx.clearRect(0, 0, size.x, size.y)
  if (!map && !graphMode) return
  const { x, y, scale: s } = cam
  const scaleText = (s * 100).toFixed(s < 0.1 ? 2 : 0) + '%'
  button('percent').textContent = scaleText
  ctx.save()
  ctx.translate(x, y)
  ctx.scale(s, s)
  if (graphMode) {
    paintGraph(ctx, graph, map?.id ?? 0)
    ctx.restore()
    hits = graph.nodes.map((n) => ({
      x: n.x * s + x,
      y: n.y * s + y,
      w: 182 * s,
      h: 66 * s,
      title: '打开 ' + n.name,
      action: () => void open(n.id),
    }))
    return
  }
  const m = map!
  const [w, h] = limits()
  const region = artRegion(m, !!atlas?.trim)
  ctx.save()
  ctx.shadowColor = '#152b4152'
  ctx.shadowBlur = 17
  ctx.shadowOffsetY = 5
  ctx.fillStyle = '#233443'
  ctx.fillRect(region.x, region.y, region.width, region.height)
  ctx.restore()
  ctx.beginPath()
  ctx.rect(region.x, region.y, region.width, region.height)
  ctx.clip()
  // Rasterize once on the integer source grid, then scale the entire image.
  // Scaling individual atlas rectangles can bleed a neighbouring texel at a fractional zoom.
  const off = hidden()
  if (w * h <= 16_000_000 && Math.max(w, h) <= 8192) {
    const key = m.id + '/' + time + '/' + opts.sprites + '/' + [...off].join(',')
    if (key !== bufferKey) {
      if (buffer.width !== w || buffer.height !== h) {
        buffer.width = w
        buffer.height = h
      }
      const raster = buffer.getContext('2d')!
      raster.clearRect(0, 0, w, h)
      warn(drawMap<ImageBitmap>(raster, m, images, { hidden: off, time, sprites: opts.sprites }))
      bufferKey = key
    }
    ctx.imageSmoothingEnabled = false
    ctx.drawImage(buffer, 0, 0)
  } else {
    warn(
      drawMap<ImageBitmap>(ctx, m, images, {
        hidden: off,
        sprites: opts.sprites,
        time,
        viewport: { x: -x / s, y: -y / s, width: size.x / s, height: size.y / s },
      }),
    )
  }
  ctx.restore()
  hits = place(ctx, m, cam, size, opts, target, title, choose, inspect, region)
}
function inspect(ev: MapEvent) {
  show(
    kinds[ev.kind] + ' · ' + ev.name,
    '地图　' + title(map!.id) + '\n编号　#' + ev.id + '\n位置　X ' + ev.x + '　Y ' + ev.y,
  )
}
function choose(edges: Transfer[]) {
  const go = (e: Transfer) => void open(e.targetMapId, { x: e.targetX, y: e.targetY })
  if (edges.length === 1) go(edges[0])
  else
    show(
      '选择传送目的地',
      edges.map((e) => ({
        label: title(e.targetMapId),
        right: '(' + e.targetX + ', ' + e.targetY + ')',
        action: () => go(e),
      })),
    )
}
function updateTools() {
  button('atlas-mode').setAttribute('aria-pressed', 'false')
  const viewing = !graphMode
  const m = map
  button('map-mode').setAttribute('aria-pressed', String(viewing))
  button('graph-mode').setAttribute('aria-pressed', String(graphMode))
  el('layers').hidden = graphMode
  el('map-id').textContent = viewing && m ? '#' + pad(m.id) : 'WORLD'
  el('title').textContent = viewing && m ? m.name : '世界拓扑'
  document.title = el('title').textContent + ' · UniversalRPGMapper'
  el('dimensions').textContent =
    viewing && m
      ? m.width + ' × ' + m.height + ' 格　·　' + m.tileWidth + ' px / 格'
      : project.maps.length + ' 张地图　·　' + project.transfers.length + ' 条传送'
  button('back').disabled = viewing ? !history.length : !map
  button('download').hidden = graphMode
  const motion = button('motion')
  motion.hidden = graphMode || !animated
  motion.title = paused ? '播放动画' : '暂停动画'
  motion.setAttribute('aria-label', motion.title)
  motion.replaceChildren(icon(paused ? 'Play' : 'Pause'))
  button('events').hidden = graphMode
  button('events').replaceChildren(icon('MapPin', 14), (m?.events.length ?? 0) + ' 个事件')
  button('links').replaceChildren(icon('Signpost', 14), (graphMode ? project : m)?.transfers.length + ' 条传送')
  el('coords').textContent = graphMode ? '有向连线' : 'X —　Y —'
  el('hint').textContent = graphMode ? '点击节点打开地图' : '滚轮缩放 · 拖动平移'
  el('tip').hidden = true
}
async function open(id: number, at?: Point, restore?: Camera) {
  if (!names.has(id)) {
    notice('目标地图不存在 #' + id)
    return
  }
  const token = ++loading
  try {
    const next: UnifiedMap = await (await get('/api/maps/' + id)).json()
    if (token !== loading) return
    const textures = new Map<string, ImageBitmap>()
    const issues: string[] = []
    const refs = assetsOf(next)
    while (refs.length && token === loading) {
      await Promise.all(
        refs.splice(0, 8).map(async (ref) => {
          try {
            const response = await get('/api/asset?ref=' + encodeURIComponent(ref))
            textures.set(ref, await createImageBitmap(await response.blob()))
          } catch (err) {
            issues.push(ref + ' · ' + errorMessage(err))
          }
        }),
      )
    }
    if (token !== loading) {
      for (const image of textures.values()) image.close()
      return
    }
    if (map && !restore && (id !== map.id || at)) {
      history.push({ id: map.id, camera: graphMode && saved ? saved : { ...cam } })
      if (history.length > 50) history.shift()
    }
    for (const image of images.values()) image.close()
    atlas?.leave()
    resize()
    images = textures
    bufferKey = ''
    graphMode = false
    map = next
    target = undefined
    el('error').hidden = true
    notice('')
    warn([...issues, ...map.warnings.map((w) => '#' + id + ' ' + w)])
    animated = Object.values(map.tiles).some((t) => t.frames.length > 1)
    time = lastTime = 0
    startTime = performance.now()
    button('download').disabled = false
    activate(id)
    updateTools()
    if (restore) {
      Object.assign(cam, restore)
      fitted = false
      requestPaint()
    } else if (at && at.x >= 0 && at.y >= 0 && at.x < map.width && at.y < map.height) focus(at)
    else if (at) {
      fit()
      notice('传送目标坐标越界，已显示完整地图')
    } else fit()
    if (!at && isStory(map)) notice(storyHint(map), 7000)
  } catch (error) {
    if (token !== loading) return
    if (map || atlas?.visible) notice(errorMessage(error))
    else failure(errorMessage(error))
  }
}
function failure(message: string) {
  el('error').hidden = false
  el('error').querySelector('p')!.textContent = message
  el('error').querySelector('h3')!.textContent = project ? '无法打开此地图' : '选择本地游戏'
  el('title').textContent = project ? '加载失败' : '尚未打开游戏'
  el('map-id').textContent = '—'
  button('motion').hidden = true
  button('download').disabled = true
  if (!project) {
    el('project').textContent = '导入游戏'
    el('engine').textContent = '选择本地游戏目录'
    for (const node of document.querySelectorAll<HTMLButtonElement>(
      'nav button,.zoom button,.layer,#collapse,#reset',
    ))
      node.disabled = true
  }
}
button('atlas-mode').onclick = () => {
  if (!atlas || atlas.visible) return
  ++loading
  graphMode = false
  atlas.enter()
}
button('graph-mode').onclick = () => {
  if (graphMode || !project) return
  ++loading
  graphFromAtlas = !!atlas?.visible
  atlas?.leave()
  resize()
  saved = { ...cam }
  graphMode = true
  el('error').hidden = true
  notice('')
  updateTools()
  if (graphFromAtlas) button('back').disabled = false
  fit()
}
button('map-mode').onclick = () => {
  if (atlas?.visible) {
    void open(atlas.selected ?? map?.id ?? atlas.cards[0]?.id ?? project.maps[0].id)
    return
  }
  if (!graphMode) return
  if (!map) {
    void open(project.maps[0].id)
    return
  }
  graphMode = false
  Object.assign(cam, saved)
  fitted = false
  updateTools()
  requestPaint()
}
button('back').onclick = () => {
  if (graphMode) {
    button(graphFromAtlas ? 'atlas-mode' : 'map-mode').click()
    return
  }
  const prev = history.pop()
  if (prev) void open(prev.id, undefined, prev.camera)
}
button('motion').onclick = () => {
  paused = !paused
  if (!paused) startTime = performance.now() - time
  updateTools()
}
button('download').onclick = () => {
  if (!map) return
  const w = map.width * map.tileWidth,
    h = map.height * map.tileHeight
  if (w * h > 64000000 || Math.max(w, h) > 32767) {
    notice('地图过大，请使用 CLI 分带导出')
    return
  }
  const output = document.createElement('canvas')
  output.width = w
  output.height = h
  drawMap<ImageBitmap>(output.getContext('2d')!, map, images, { time, hidden: hidden(), sprites: opts.sprites })
  const file = 'Map' + pad(map.id) + '.png'
  output.toBlob((blob) => {
    if (!blob) {
      notice('无法编码，请使用 CLI 导出')
      return
    }
    const link = document.createElement('a')
    link.href = URL.createObjectURL(blob)
    link.download = file
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 30000)
  })
}
button('events').onclick = () => {
  if (!map) return
  show(
    '地图事件',
    map.events.length
      ? map.events.map((ev) => ({
          label: kinds[ev.kind] + ' · ' + ev.name,
          right: '(' + ev.x + ', ' + ev.y + ')',
          action: () => focus(ev),
        }))
      : '当前地图没有已解析的事件。',
  )
}
button('links').onclick = () => {
  const edges = (graphMode ? project : map)?.transfers ?? []
  show(
    '传送路线',
    edges.length
      ? edges.map((e) => ({
          label: title(e.sourceMapId) + ' → ' + title(e.targetMapId),
          right: '(' + e.targetX + ', ' + e.targetY + ')',
          action: () => choose([e]),
        }))
      : '当前没有可直接定位的传送路线。',
  )
}
switches(opts, requestPaint)

const local = (e: MouseEvent): Point => {
  const r = canvas.getBoundingClientRect()
  return { x: e.clientX - r.x, y: e.clientY - r.y }
}
const hit = (p: Point) => hits.findLast((h) => Math.abs(h.x - p.x) < h.w / 2 && Math.abs(h.y - p.y) < h.h / 2)
const pointers = new Map<number, Point>()
let down: Point | undefined,
  dragged = false
const distance = () => {
  const [a, b] = [...pointers.values()]
  return Math.hypot(a.x - b.x, a.y - b.y)
}
canvas.onpointerdown = (e) => {
  if (e.button !== 0) return
  canvas.setPointerCapture(e.pointerId)
  down = local(e)
  pointers.set(e.pointerId, down)
  dragged = pointers.size > 1
  el('tip').hidden = true
}
canvas.onpointermove = (e) => {
  const p = local(e)
  const prev = pointers.get(e.pointerId)
  if (prev && down) {
    if (!dragged && Math.hypot(p.x - down.x, p.y - down.y) < 4) return
    dragged = true
    fitted = false
    canvas.style.cursor = 'grabbing'
    const dist = pointers.size === 2 ? distance() : 0
    pointers.set(e.pointerId, p)
    if (dist > 0) {
      const [a, b] = [...pointers.values()]
      zoom((cam.scale * distance()) / dist, (a.x + b.x) / 2, (a.y + b.y) / 2)
    } else {
      cam.x += p.x - prev.x
      cam.y += p.y - prev.y
      requestPaint()
    }
    return
  }
  const h = hit(p)
  canvas.style.cursor = h ? 'pointer' : 'grab'
  const tip = el('tip')
  tip.hidden = !h
  if (h) {
    tip.textContent = h.title
    tip.style.left = Math.max(3, Math.min(size.x - tip.offsetWidth - 6, p.x + 14)) + 'px'
    tip.style.top = Math.max(3, Math.min(size.y - tip.offsetHeight - 6, p.y + 16)) + 'px'
  }
  if (map && !graphMode) {
    const region = artRegion(map, !!atlas?.trim)
    const x = Math.floor((p.x - cam.x) / cam.scale / map.tileWidth),
      y = Math.floor((p.y - cam.y) / cam.scale / map.tileHeight)
    el('coords').textContent =
      x * map.tileWidth >= region.x &&
      y * map.tileHeight >= region.y &&
      x * map.tileWidth < region.x + region.width &&
      y * map.tileHeight < region.y + region.height
        ? 'X ' + x + '　Y ' + y
        : 'X —　Y —'
  }
}
canvas.onpointerup = (e) => {
  const p = local(e)
  if (pointers.has(e.pointerId) && !dragged) {
    const action = hit(p)?.action
    if (action) action()
    else {
      target = undefined
      requestPaint()
    }
  }
  pointers.delete(e.pointerId)
  if (!pointers.size) down = undefined
  canvas.style.cursor = 'grab'
}
canvas.onpointercancel = (e) => {
  pointers.delete(e.pointerId)
  dragged = true
}
canvas.onmouseleave = () => {
  el('tip').hidden = true
}
canvas.onwheel = (e) => {
  e.preventDefault()
  const p = local(e)
  el('tip').hidden = true
  zoom(
    cam.scale * Math.exp(-Math.max(-300, Math.min(300, e.deltaY * (e.deltaMode ? 16 : 1))) * 0.00165),
    p.x,
    p.y,
  )
}
canvas.ondblclick = fit
button('fit').onclick = () => (atlas?.visible ? atlas.fit() : fit())
button('percent').onclick = () => (atlas?.visible ? atlas.zoom(1) : zoom(1))
button('plus').onclick = () => (atlas?.visible ? atlas.multiply(1.25) : zoom(cam.scale * 1.25))
button('minus').onclick = () => (atlas?.visible ? atlas.multiply(0.8) : zoom(cam.scale / 1.25))
window.onkeydown = (e) => {
  if (
    e.target instanceof HTMLInputElement ||
    e.target instanceof HTMLSelectElement ||
    document.querySelector('dialog[open]') ||
    e.ctrlKey ||
    e.metaKey ||
    e.altKey
  )
    return
  if (atlas?.visible) {
    atlas.key(e)
    return
  }
  if (e.key === '/') {
    e.preventDefault()
    document.body.classList.add('sidebar')
    el('search').focus()
  }
  if (e.key.toLowerCase() === 'f') fit()
  if (e.key === 'Escape') {
    document.body.classList.remove('sidebar')
    target = undefined
    requestPaint()
  }
  if (e.key === '+' || e.key === '=') button('plus').click()
  if (e.key === '-') button('minus').click()
}
function resize() {
  if (atlas?.visible) return
  const ratio = window.devicePixelRatio || 1
  const rect = canvas.getBoundingClientRect()
  if (!rect.width || !rect.height) return
  cam.x += (rect.width - size.x) / 2
  cam.y += (rect.height - size.y) / 2
  size.x = rect.width
  size.y = rect.height
  canvas.width = Math.round(size.x * ratio)
  canvas.height = Math.round(size.y * ratio)
  if (fitted) fit()
  else requestPaint()
}
new ResizeObserver(resize).observe(canvas)
setInterval(() => {
  if (!animated || paused || graphMode || atlas?.visible || document.hidden) return
  const t = performance.now() - startTime
  if (
    map &&
    Object.values(map.tiles).some((tile) => {
      if (tile.frames.length < 2) return false
      const period = tile.frames.reduce((sum, f) => sum + f.duration, 0)
      function index(ms: number) {
        let position = ms % period
        return tile.frames.findIndex((f) => (position -= f.duration) < 0)
      }
      return index(t) !== index(lastTime)
    })
  ) {
    time = t
    lastTime = t
    requestPaint()
  }
}, 40)

async function refresh(opened?: OpenedProject) {
  const current = await readProject(opened)
  // Cancel any pending single-map read and drop the previous document's
  // observers, images, rendering state, hit targets and navigation stack.
  ++loading
  const previousSave = atlas?.dispose()
  atlas = undefined
  for (const image of images.values()) image.close()
  images.clear()
  buffer.width = buffer.height = 0
  bufferKey = ''
  history.length = 0
  pointers.clear()
  down = target = saved = map = undefined
  hits = []
  graphFromAtlas = graphMode = animated = false
  paused = reduced
  fitted = true
  names.clear()
  warnings.clear()
  button('issues').hidden = true
  el('error').hidden = el('tip').hidden = true
  el('layers').hidden = false
  el<HTMLInputElement>('search').value = ''
  for (const node of document.querySelectorAll<HTMLButtonElement>('nav button,.zoom button,.layer,#reset'))
    node.disabled = false
  button('reset').click()
  project = current.project
  graph = layout(project)
  warn(opened?.warnings ?? project.warnings)
  for (const m of project.maps) names.set(m.id, m.name)
  el('project').textContent = project.name
  button('switch-game').title =
    project.name + ' · 导入或切换本地游戏' + (window.desktopBridge ? '\n也可直接拖入游戏文件夹或 Game.exe' : '')
  el('engine').textContent = project.engineLabel ?? project.engine
  el('count').textContent = String(project.maps.length)
  const select = (id: number) => (atlas?.visible ? atlas.flyTo(id) : void open(id))
  try {
    const manifest = await loadManifest(project, current.atlasApi)
    activate = tree(project, select, manifest.maps)
    let savedLayout: string | null | undefined
    if (window.desktopBridge) {
      await previousSave
      try {
        savedLayout = await window.desktopBridge.loadLayout(manifest.projectId)
      } catch (error) {
        warn(['无法读取已保存的布局，已使用自动布局 · ' + errorMessage(error)])
        savedLayout = null
      }
    }
    atlas = new AtlasView(manifest, project, activate, (id) => void open(id), warn, savedLayout)
    atlas.enter()
  } catch (err) {
    activate = tree(project, select)
    warn(['全景不可用，已切换单图 · ' + errorMessage(err)])
    button('atlas-mode').disabled = true
    await open(project.maps[0].id)
  }
}
const importPendingDrop = bindImport(refresh)
button('switch-game').disabled = true
try {
  await refresh()
} catch (e) {
  failure(errorMessage(e))
} finally {
  button('switch-game').disabled = false
  importPendingDrop()
}
