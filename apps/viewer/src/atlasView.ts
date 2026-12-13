import {
  autoLayout,
  bounds,
  isStory,
  logicalCell,
  moveCard,
  validLayout,
  TITLE,
  type AtlasCard,
  type Transfer,
  type UnifiedProject,
} from '@urm/core'
import type { Camera, Point } from './overlays.js'
import { bindTools, describe, input } from './atlasControls.js'
import {
  cardAt,
  cell,
  contain,
  decodeLayout,
  encodeLayout,
  inView,
  pixelH,
  pixelW,
  screenRect,
  worldBounds,
  type Manifest,
} from './atlasModel.js'
import { buildLinks, paintLinks, pickHit, type AtlasLink, type LinkHit, type LinkMode } from './atlasLinks.js'
import { caption, isolatedLabel, overview } from './atlasArt.js'
import { AtlasImages } from './atlasImages.js'
import { el, button, notice, pad, show, storyHint } from './ui.js'

interface Gestures {
  origin: Point
  camera: Camera
  card?: AtlasCard
  cardOrigin?: Point
  moved: boolean
  pan: boolean
  hit?: LinkHit
}
interface Flight {
  from: Camera
  to: Camera
  start: number
  duration: number
  done?: () => void
}
const local = (canvas: HTMLCanvasElement, e: MouseEvent) => {
  const box = canvas.getBoundingClientRect()
  return { x: e.clientX - box.left, y: e.clientY - box.top }
}
const tween = (a: number, b: number, k: number) => a + (b - a) * k

export class AtlasView {
  readonly canvas = el<HTMLCanvasElement>('atlas')
  private ctx = this.canvas.getContext('2d')!
  private mini = el<HTMLCanvasElement>('mini')
  private readonly lifetime = new AbortController()
  private readonly observer = new ResizeObserver(() => {
    if (this.visible) this.resize()
  })
  private miniCamera: Camera = { x: 0, y: 0, scale: 1 }
  private images: AtlasImages
  private camera: Camera = { x: 0, y: 0, scale: 1 }
  private controls: ReturnType<typeof bindTools>
  private width = 0
  private height = 0
  private ratio = 1
  private fitted = true
  private flight?: Flight
  private gesture?: Gestures
  private quick = false
  private stillTimer = 0
  private frame = 0
  private target?: Transfer
  private hovered?: number
  private focusedLink?: AtlasLink
  private hits: LinkHit[] = []
  private storageKey: string
  private pendingSave = Promise.resolve()
  private names: Map<number, string>
  private space = false
  readonly projectId: string
  private allCards: AtlasCard[] = []
  private alternate?: AtlasCard[]
  cards: AtlasCard[] = []
  links: AtlasLink[] = []
  hideStory = true
  trim = true
  sprites = true
  readonly storyCount: number
  visible = false
  selected?: number
  gap = 24
  mode: LinkMode = 'smart'

  constructor(
    private manifest: Manifest,
    private project: UnifiedProject,
    private activate: (id: number) => void,
    private details: (id: number) => void,
    readonly warn: (messages: string[]) => void,
    desktopLayout?: string | null,
  ) {
    this.projectId = manifest.projectId
    this.storageKey = 'urm.atlas.v1.' + this.projectId
    this.images = new AtlasImages(() => this.redraw(), warn)
    this.names = new Map(manifest.maps.map((m) => [m.id, m.name]))
    this.storyCount = manifest.maps.filter(isStory).length
    try {
      const saved = window.desktopBridge ? desktopLayout : localStorage.getItem(this.storageKey)
      if (saved) this.readLayout(saved, false)
    } catch (err) {
      warn(['已使用自动布局 · ' + String(err)])
    }
    if (!this.allCards.length) this.allCards = this.layout()
    this.filter()
    this.controls = bindTools(this, this.lifetime.signal)
    this.bindCanvas()
    this.observer.observe(this.canvas)
  }
  dispose() {
    this.leave()
    this.lifetime.abort()
    this.observer.disconnect()
    this.images.dispose()
    clearTimeout(this.stillTimer)
    cancelAnimationFrame(this.frame)
    this.canvas.width = this.mini.width = 0
    for (const key of Object.keys(this.canvas.dataset)) delete this.canvas.dataset[key]
    return this.pendingSave
  }
  private name = (id: number) => this.names.get(id) ?? '#' + id
  private layout(trim = this.trim, gap = this.gap) {
    return autoLayout(this.manifest.maps, this.project.transfers, gap, trim)
  }
  private filter() {
    this.images.sprites = this.sprites
    this.cards = this.hideStory ? this.allCards.filter((c) => !isStory(c)) : this.allCards
    const hidden = new Set(this.hideStory ? this.allCards.filter(isStory).map((c) => c.id) : [])
    const transfers = this.project.transfers.filter(
      (t) => !hidden.has(t.sourceMapId) && !hidden.has(t.targetMapId),
    )
    this.links = buildLinks(this.cards, transfers)
    if (this.links.reduce((n, l) => n + (l.reverse ? 2 : 1), 0) < transfers.length)
      this.warn(['全景已跳过目标地图缺失或坐标越界的传送'])
  }
  private refreshLayout() {
    this.filter()
    this.gesture = undefined
    this.hits = []
    if (!this.cards.some((c) => c.id === this.selected)) this.setSelection()
    this.controls.sync()
    this.fit()
    this.save()
  }
  toggle(key: 'trim' | 'hideStory' | 'sprites') {
    this[key] = !this[key]
    if (key === 'sprites') {
      this.images.sprites = this.sprites
      this.controls.sync()
      this.redraw()
      this.save()
      return
    }
    if (key === 'trim') {
      const previous = this.allCards
      const next = this.alternate ?? this.layout()
      // Projects with no blank margins need just one set of hand-placed cards.
      if (this.alternate || previous.some((c) => c.pixelWidth) || next.some((c) => c.pixelWidth)) {
        this.allCards = next
        this.alternate = previous
      }
    }
    this.refreshLayout()
  }
  layoutJson() {
    // Hidden cards never block a drag. Move their shelf only if a visible
    // card was manually moved into it, preserving a valid full layout.
    if (this.hideStory && this.storyCount && !validLayout(this.allCards)) {
      const section = this.allCards.filter(isStory)
      const a = bounds(this.cards),
        b = bounds(section)
      for (const c of section) c.worldY += a.y + a.height + TITLE * 2 + this.gap - b.y
    }
    return encodeLayout(
      this.projectId,
      this.allCards,
      this.gap,
      {
        trim: this.trim,
        hideStory: this.hideStory,
        sprites: this.sprites,
      },
      this.alternate,
    )
  }
  private readLayout(text: string, explicit: boolean) {
    if (text.length > 4 * 1024 * 1024) throw new Error('布局文件超过 4 MiB')
    const prefs = JSON.parse(text)?.view
    const trim = prefs?.trim !== false
    const legacy = explicit ? this.manifest.legacyId : undefined
    const base = this.layout(trim)
    let layout
    try {
      layout = decodeLayout(this.projectId, base, text, legacy, () => this.layout(!trim))
    } catch (err) {
      // Phase 3 saved full-size cards. Keep that placement available when
      // the user switches back to the original, uncropped view.
      if (prefs !== undefined) throw err
      const old = decodeLayout(this.projectId, this.layout(false), text, legacy)
      this.alternate = old.cards
      this.gap = old.gap
      this.trim = !explicit
      this.allCards = explicit ? old.cards : this.layout(true)
      if (explicit) this.alternate = undefined
      return
    }
    this.alternate = layout.alternate
    this.allCards = layout.cards
    this.gap = layout.gap
    this.trim = trim
    this.hideStory = prefs?.hideStory !== false
    this.sprites = prefs?.sprites !== false
  }
  private setSelection(id?: number) {
    if (this.selected === id) return
    this.selected = id
    this.activate(id ?? 0)
    this.controls.routes()
  }
  enter() {
    if (this.visible) return
    this.visible = true
    document.body.classList.add('in-atlas')
    for (const mode of ['atlas', 'graph', 'map'])
      button(mode + '-mode').setAttribute('aria-pressed', String(mode === 'atlas'))
    document.title = this.project.name + ' · 全景大地图'
    el('error').hidden = true
    el('tip').hidden = true
    notice('')
    this.activate(this.selected ?? 0)
    this.resize()
  }
  leave() {
    if (!this.visible) return
    this.visible = false
    this.controls.hideMenus()
    this.flight = undefined
    this.clearHover()
    this.space = false
    this.images.pause()
    this.gesture = undefined
    el('atlas-loading').hidden = true
    button('atlas-mode').setAttribute('aria-pressed', 'false')
    document.body.classList.remove('in-atlas')
  }
  private resize() {
    const r = this.canvas.getBoundingClientRect()
    if (!r.width || !r.height) return
    const cameras = [this.camera]
    if (this.flight) cameras.push(this.flight.from, this.flight.to)
    for (const cam of cameras) {
      cam.x += (r.width - this.width) / 2
      cam.y += (r.height - this.height) / 2
    }
    this.width = r.width
    this.height = r.height
    this.ratio = window.devicePixelRatio || 1
    this.canvas.width = Math.round(this.width * this.ratio)
    this.canvas.height = Math.round(this.height * this.ratio)
    if (this.fitted) this.fit()
    else this.redraw()
  }
  private save() {
    const desktop = window.desktopBridge
    const failed = (e: unknown) => {
      if (this.lifetime.signal.aborted) return
      this.warn(['布局保存失败 · ' + String(e)])
      notice(desktop ? '布局保存失败，请导出 layout.json' : '浏览器无法保存，请导出 layout.json')
    }
    try {
      const text = this.layoutJson()
      if (desktop) {
        // Send immediately. The desktop process serializes writes and can
        // finish them after this renderer closes.
        this.pendingSave = desktop.saveLayout(this.projectId, text).catch(failed)
      } else localStorage.setItem(this.storageKey, text)
    } catch (e) {
      failed(e)
    }
  }
  arrange(gap: number) {
    this.alternate = undefined
    this.allCards = this.layout(this.trim, gap)
    this.gap = gap
    this.refreshLayout()
  }
  restore(text: string) {
    this.readLayout(text, true)
    this.refreshLayout()
  }
  private clearHover() {
    this.hovered = undefined
    this.focusedLink = undefined
    el('tip').hidden = true
    el('atlas-location').textContent = ''
    this.redraw()
  }
  focusLink(link?: AtlasLink) {
    this.hovered = undefined
    this.focusedLink = link
    this.redraw()
  }
  fit() {
    this.fitted = true
    this.flight = undefined
    this.target = undefined
    this.clearHover()
    const pad = this.width < 600 ? 14 : 30
    const reserve = this.height < 400 ? 32 : Math.max(48, el('atlas-mini').offsetHeight + 25 - pad)
    this.camera = contain(worldBounds(this.cards), this.width, this.height, pad, reserve, 3)
    this.redraw()
  }
  zoom(s: number, p: Point = { x: this.width / 2, y: this.height / 2 }) {
    this.clearHover()
    this.flight = undefined
    this.fitted = false
    const cam = this.camera
    const scale = Math.max(1e-7, Math.min(24, s))
    this.camera = {
      scale,
      x: p.x + ((cam.x - p.x) * scale) / cam.scale,
      y: p.y + ((cam.y - p.y) * scale) / cam.scale,
    }
    this.moving()
  }
  multiply(factor: number) {
    this.zoom(this.camera.scale * factor)
  }
  private moving() {
    this.quick = true
    clearTimeout(this.stillTimer)
    this.stillTimer = window.setTimeout(() => {
      this.quick = false
      this.redraw()
    }, 125)
    this.redraw()
  }
  private fly(to: Camera, done?: () => void) {
    this.fitted = false
    this.clearHover()
    const duration = matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 520
    this.flight = { from: { ...this.camera }, to, start: performance.now(), duration, done }
    this.redraw()
  }
  flyTo(id: number) {
    const c = this.cards.find((m) => m.id === id)
    if (!c) {
      if (this.allCards.some((m) => m.id === id)) this.details(id)
      return
    }
    if (isStory(c)) notice(storyHint(c), 6500)
    this.setSelection(id)
    this.target = undefined
    const r = { x: c.worldX, y: c.worldY - TITLE, width: pixelW(c), height: pixelH(c) + TITLE }
    this.fly(contain(r, this.width, this.height, 38, 0, 2))
  }
  travel(t: Transfer) {
    const c = this.cards.find((m) => m.id === t.targetMapId)
    if (!c) return
    this.setSelection(c.id)
    const p = cell(c, t.targetX, t.targetY)
    const scale = Math.min(5, Math.max(1, 36 / Math.min(c.tileWidth, c.tileHeight)))
    this.target = t
    this.fly({ x: this.width / 2 - p.x * scale, y: this.height / 2 - p.y * scale, scale }, () => {
      notice('已抵达 · ' + c.name + '  (' + t.targetX + ', ' + t.targetY + ')')
    })
  }
  private step(now: number) {
    const f = this.flight
    if (!f) return
    const t = f.duration ? Math.min(1, Math.max(0, (now - f.start) / f.duration)) : 1
    const k = t * t * (3 - 2 * t)
    const a = f.from,
      b = f.to
    const scale = a.scale * Math.pow(b.scale / a.scale, k)
    const offset = (p: number, q: number, half: number) =>
      half - scale * tween((half - p) / a.scale, (half - q) / b.scale, k)
    this.camera = { x: offset(a.x, b.x, this.width / 2), y: offset(a.y, b.y, this.height / 2), scale }
    if (t === 1) {
      this.camera = b
      this.flight = undefined
      f.done?.()
    } else this.redraw()
  }
  redraw() {
    if (!this.visible || this.frame) return
    this.frame = requestAnimationFrame((now) => {
      this.frame = 0
      if (this.visible) this.paint(now)
    })
  }
  private paint(now: number) {
    this.step(now)
    const { ctx, camera: cam, width, height, ratio } = this
    const fast = this.quick || !!this.flight
    const visible = this.cards.filter((c) => inView(c, cam, width, height))
    const active = this.mode === 'smart' ? (this.hovered ?? this.selected) : this.selected
    const focus = this.mode === 'smart' ? this.focusedLink : undefined
    const highlighted = new Set<number>()
    if (this.mode === 'smart' && (focus || active)) {
      if (active && !focus) highlighted.add(active)
      for (const link of this.links) {
        const t = link.forward
        if (focus ? link === focus : t.sourceMapId === active || t.targetMapId === active) {
          highlighted.add(t.sourceMapId)
          highlighted.add(t.targetMapId)
        }
      }
    }
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
    ctx.clearRect(0, 0, width, height)
    this.images.begin(visible.length)
    for (const c of visible) {
      const r = screenRect(c, cam),
        hot = highlighted.has(c.id),
        primary = (this.hovered ?? this.selected) === c.id
      const top = r.y - TITLE * cam.scale,
        h = r.height + TITLE * cam.scale
      ctx.globalAlpha = highlighted.size && !hot ? 0.42 : 1
      ctx.fillStyle = '#233443'
      ctx.fillRect(r.x, top, r.width, h)
      this.images.draw(ctx, c, r, ratio, width, height, fast)
      caption(ctx, c, r, cam.scale, primary)
      if (hot || primary) {
        ctx.strokeStyle = primary ? '#16efad' : '#65ffdc'
        ctx.lineWidth = primary ? 3 : 2
        ctx.strokeRect(r.x + 1, top + 1, Math.max(1, r.width - 2), Math.max(1, h - 2))
      }
    }
    ctx.globalAlpha = 1
    isolatedLabel(ctx, this.cards, cam)
    const pending = this.images.end()
    const lines = this.mode !== 'none'
    const routes =
      this.mode === 'selected' || this.mode === 'trunk'
        ? this.links.filter((l) =>
            this.mode === 'trunk'
              ? l.trunk
              : l.forward.sourceMapId === active || l.forward.targetMapId === active,
          )
        : this.links
    this.hits = paintLinks(ctx, this.cards, routes, {
      camera: cam,
      width,
      height,
      mode: this.mode,
      activeId: active,
      activeLink: focus,
      lines,
      markers: lines,
    })
    if (this.target) {
      const t = this.target,
        c = this.cards.find((c) => c.id === t.targetMapId)!
      const p = cell(c, t.targetX, t.targetY)
      const x = p.x * cam.scale + cam.x,
        y = p.y * cam.scale + cam.y
      const w = c.tileWidth * cam.scale,
        h = c.tileHeight * cam.scale
      ctx.beginPath()
      ctx.roundRect(x - w / 2, y - h / 2, w, h, Math.min(5, w / 4, h / 4))
      ctx.fillStyle = '#ffd92a42'
      ctx.fill()
      ctx.strokeStyle = '#35240f'
      ctx.lineWidth = 5
      ctx.stroke()
      ctx.strokeStyle = '#ffe565'
      ctx.lineWidth = 3
      ctx.stroke()
      ctx.beginPath()
      ctx.arc(x, y, Math.min(4, w / 3), 0, Math.PI * 2)
      ctx.fillStyle = '#ffef78'
      ctx.fill()
    }
    if (!el('atlas-mini').classList.contains('fold'))
      this.miniCamera = overview(this.mini, this.cards, cam, width, height, this.images, active)
    const loading = el('atlas-loading')
    loading.hidden = !pending || fast || !el('atlas-progress').hidden
    if (!loading.hidden) loading.textContent = '正在绘制 · ' + pending + ' 项'
    button('percent').textContent = (cam.scale * 100).toFixed(cam.scale < 0.1 ? 2 : 0) + '%'
    Object.assign(this.canvas.dataset, {
      ready: 'true',
      pending: String(pending),
      visible: String(visible.length),
      scale: String(cam.scale),
      x: String(cam.x),
      y: String(cam.y),
      cachePixels: String(this.images.pixels),
      selected: this.selected ?? '',
      hovered: this.hovered ?? '',
      flight: this.flight ? 'true' : 'false',
      linkCount: this.links.length,
      highlighted: [...highlighted].join(','),
    })
  }
  private hit(p: Point) {
    return pickHit(this.hits, p)
  }
  private hover(p: Point) {
    const c = cardAt(this.cards, this.camera, p)
    const hit = this.hit(p),
      tip = el('tip')
    if (this.hovered !== c?.id || this.focusedLink !== hit?.link) {
      this.hovered = c?.id
      this.focusedLink = hit?.link
      this.redraw()
    }
    this.canvas.style.cursor = this.space ? 'grab' : hit?.travel ? 'pointer' : c ? 'move' : 'grab'
    let label = ''
    if (c) {
      const wy = (p.y - this.camera.y) / this.camera.scale
      const { x, y } = logicalCell(c, (p.x - this.camera.x) / this.camera.scale, wy)
      label = '#' + pad(c.id) + ' ' + c.name + (wy < c.worldY ? '' : ' · ' + x + ', ' + y)
    }
    el('atlas-location').textContent = label
    tip.hidden = !hit && (!c || pixelW(c) * this.camera.scale > 100)
    if (!tip.hidden) {
      tip.textContent = hit
        ? describe(hit.travel ?? hit.link.reverse ?? hit.link.forward, this.name, !!hit.link.reverse) +
          '\n' +
          (hit.endpoint === 'line' ? '点击前往对端' : hit.tip)
        : label
      tip.style.left = Math.max(3, Math.min(this.width - tip.offsetWidth - 8, p.x + 16)) + 'px'
      tip.style.top = Math.max(3, Math.min(this.height - tip.offsetHeight - 8, p.y + 16)) + 'px'
    }
  }
  private click(hit: LinkHit | undefined, card?: AtlasCard) {
    if (hit?.travel) {
      const t = hit.travel
      const choices = this.links
        .flatMap((l) => (l.reverse ? [l.forward, l.reverse] : [l.forward]))
        .filter((a) => a.sourceMapId === t.sourceMapId && a.sourceX === t.sourceX && a.sourceY === t.sourceY)
      if (choices.length > 1 && hit.endpoint !== 'line') {
        show(
          '选择目的地',
          choices.map((edge) => ({
            label: this.name(edge.targetMapId),
            right: '(' + edge.targetX + ', ' + edge.targetY + ')',
            action: () => this.travel(edge),
          })),
        )
      } else this.travel(t)
      return
    }
    this.setSelection(card?.id)
    if (card && isStory(card)) notice(storyHint(card), 6500)
    this.target = undefined
    this.redraw()
  }
  key(e: KeyboardEvent) {
    if (e.key === ' ') {
      this.space = true
      e.preventDefault()
      this.canvas.style.cursor = 'grab'
    }
    if (e.key === '/') {
      e.preventDefault()
      input('atlas-search').focus()
    }
    if (e.key.toLowerCase() === 'f') this.fit()
    if (e.key === '+' || e.key === '=') this.multiply(1.25)
    if (e.key === '-') this.multiply(0.8)
    if (e.key === 'Escape') {
      this.flight = undefined
      this.controls.hideMenus()
      document.body.classList.remove('sidebar')
      this.clearHover()
      this.setSelection()
      this.target = undefined
    }
  }
  private bindCanvas() {
    const canvas = this.canvas
    const pointers = new Map<number, Point>()
    const release = () => {
      this.space = false
      canvas.style.cursor = 'grab'
    }
    window.addEventListener(
      'keyup',
      (e) => {
        if (e.key === ' ') release()
      },
      { signal: this.lifetime.signal },
    )
    window.addEventListener('blur', release, { signal: this.lifetime.signal })
    canvas.onwheel = (e) => {
      e.preventDefault()
      this.zoom(
        this.camera.scale *
          Math.exp(-0.00165 * Math.max(-300, Math.min(300, e.deltaY * (e.deltaMode ? 16 : 1)))),
        local(canvas, e),
      )
    }
    canvas.onpointerdown = (e) => {
      if (e.button !== 0 && e.button !== 1) return
      e.preventDefault()
      canvas.focus({ preventScroll: true })
      canvas.setPointerCapture(e.pointerId)
      const p = local(canvas, e)
      pointers.set(e.pointerId, p)
      this.flight = undefined
      const card = cardAt(this.cards, this.camera, p)
      const multi = pointers.size > 1
      if (multi && this.gesture?.moved && !this.gesture.pan) this.save()
      this.gesture = {
        origin: p,
        camera: { ...this.camera },
        card,
        cardOrigin: card ? { x: card.worldX, y: card.worldY } : undefined,
        moved: multi,
        pan: multi || this.space || e.button === 1 || !card,
        hit: this.hit(p),
      }
      el('tip').hidden = true
    }
    canvas.onpointermove = (e) => {
      const p = local(canvas, e),
        g = this.gesture
      if (!g || !pointers.has(e.pointerId)) {
        if (!this.flight) this.hover(p)
        return
      }
      if (pointers.size === 2) {
        const other = [...pointers.entries()].find(([id]) => id !== e.pointerId)![1]
        const old = pointers.get(e.pointerId)!
        const before = Math.hypot(old.x - other.x, old.y - other.y)
        const after = Math.hypot(p.x - other.x, p.y - other.y)
        if (before > 0 && after > 0) this.zoom((this.camera.scale * after) / before, other)
        pointers.set(e.pointerId, p)
        return
      }
      pointers.set(e.pointerId, p)
      const dx = p.x - g.origin.x,
        dy = p.y - g.origin.y
      if (!g.moved && Math.hypot(dx, dy) < 4) return
      if (!g.moved) {
        g.moved = true
        this.clearHover()
        if (!g.pan && g.card) this.setSelection(g.card.id)
      }
      this.fitted = false
      canvas.style.cursor = 'grabbing'
      if (g.pan) {
        this.camera.x = g.camera.x + dx
        this.camera.y = g.camera.y + dy
      } else if (g.card && g.cardOrigin) {
        moveCard(
          this.cards,
          g.card.id,
          Math.round(g.cardOrigin.x + dx / g.camera.scale),
          Math.round(g.cardOrigin.y + dy / g.camera.scale),
          e.shiftKey,
        )
      }
      this.moving()
    }
    const end = (e: PointerEvent) => {
      if (!pointers.delete(e.pointerId)) return
      const g = this.gesture
      if (!g) return
      if (pointers.size === 1) {
        g.camera = { ...this.camera }
        g.origin = [...pointers.values()][0]
        g.pan = true
        g.moved = true
        return
      }
      if (pointers.size) return
      if (g.moved && !g.pan) this.save()
      else if (!g.moved && e.type === 'pointerup' && !this.space && e.button === 0) this.click(g.hit, g.card)
      this.gesture = undefined
      canvas.style.cursor = 'grab'
      this.redraw()
    }
    canvas.onpointerup = end
    canvas.onpointercancel = end
    canvas.onlostpointercapture = end
    canvas.onpointerleave = () => this.clearHover()
    canvas.ondblclick = (e) => {
      const point = local(canvas, e),
        c = cardAt(this.cards, this.camera, point)
      if (c && !this.hit(point)) this.details(c.id)
      else if (!c) this.fit()
    }
    this.mini.onpointerdown = (e) => {
      const p = local(this.mini, e),
        m = this.miniCamera
      const worldX = (p.x - m.x) / m.scale,
        worldY = (p.y - m.y) / m.scale
      const scale = this.camera.scale
      this.target = undefined
      this.fly({ scale, x: this.width / 2 - worldX * scale, y: this.height / 2 - worldY * scale })
    }
  }
}
