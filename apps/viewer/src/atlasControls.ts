import type { AtlasCard, Transfer } from '@urm/core'
import { button, el, icon, notice, pad } from './ui.js'
import { linkColor, download, exportPNG } from './atlasArt.js'
import { exportSize } from './atlasModel.js'
import type { AtlasLink, LinkMode } from './atlasLinks.js'

export const input = (id: string) => el<HTMLInputElement>(id)
export function describe(t: Transfer, name: (id: number) => string, both: boolean) {
  const end = (id: number, x: number, y: number) => '[' + pad(id) + ' ' + name(id) + '] (' + x + ', ' + y + ')'
  return (
    end(t.sourceMapId, t.sourceX, t.sourceY) + (both ? ' ⇄ ' : ' → ') + end(t.targetMapId, t.targetX, t.targetY)
  )
}

interface Controls {
  projectId: string
  cards: AtlasCard[]
  links: AtlasLink[]
  mode: LinkMode
  gap: number
  hideStory: boolean
  storyCount: number
  sprites: boolean
  trim: boolean
  toggle: (key: 'hideStory' | 'sprites' | 'trim') => void
  layoutJson: () => string
  selected?: number
  flyTo: (id: number) => void
  travel: (edge: Transfer) => void
  focusLink: (link?: AtlasLink) => void
  fit: () => void
  redraw: () => void
  arrange: (gap: number) => void
  restore: (data: string) => void
  warn: (messages: string[]) => void
}

export function bindTools(view: Controls, signal: AbortSignal) {
  const names = new Map<number, string>()
  const name = (id: number) => names.get(id) ?? String(id)
  let exporting: AbortController | undefined
  signal.addEventListener('abort', () => exporting?.abort(), { once: true })
  const modes = el<HTMLSelectElement>('link-mode')
  modes.value = view.mode
  button('atlas-export').disabled = !view.cards.length
  button('cancel-export').hidden = false
  el('atlas-progress').hidden = true
  const savedPath = el('export-path')
  savedPath.hidden = true
  savedPath.textContent = ''
  modes.onchange = () => {
    view.mode = modes.value as LinkMode
    view.redraw()
  }
  const query = input('atlas-search'),
    result = el('results')
  query.value = ''
  result.replaceChildren()
  const gap = input('gap')
  const updateGap = () => {
    gap.value = String(view.gap)
    el('gap-value').textContent = view.gap + ' px'
  }
  updateGap()
  const menus = ['layout', 'export']
  function hideMenus() {
    for (const key of menus) {
      el(key + '-menu').hidden = true
      button(key + '-toggle').setAttribute('aria-expanded', 'false')
    }
    result.hidden = true
  }
  window.addEventListener(
    'pointerdown',
    (e) => {
      if (!(e.target as Element).closest('#atlas-tools .anchor,#quick-find')) hideMenus()
    },
    { signal },
  )
  for (const key of menus)
    button(key + '-toggle').onclick = () => {
      const box = el(key + '-menu')
      const open = box.hidden
      hideMenus()
      if (open) {
        updateGap()
        const { width, height, camera, fullHeight, fullWidth } = exportSize(view.cards)
        el('export-dimensions').textContent =
          (camera.scale < 1 ? '原始 ' + fullWidth + ' × ' + fullHeight + ' px，已安全缩放。\n' : '') +
          '输出 ' +
          width +
          ' × ' +
          height +
          ' px'
        box.hidden = false
        button(key + '-toggle').setAttribute('aria-expanded', 'true')
      }
    }
  button('atlas-fit').onclick = () => {
    hideMenus()
    view.fit()
  }
  gap.oninput = () => {
    el('gap-value').textContent = gap.value + ' px'
  }
  gap.onchange = () => {
    view.arrange(gap.valueAsNumber)
    updateGap()
  }
  button('layout-auto').onclick = () => {
    hideMenus()
    view.arrange(view.gap)
  }
  button('layout-save').onclick = () => {
    hideMenus()
    download('layout.json', new Blob([view.layoutJson()], { type: 'application/json' }))
  }
  button('layout-load').onclick = () => {
    hideMenus()
    input('layout-file').click()
  }
  input('layout-file').onchange = async (e) => {
    const file = (e.target as HTMLInputElement).files?.[0]
    input('layout-file').value = ''
    if (!file) return
    try {
      if (file.size > 4 * 1024 * 1024) throw new Error('文件超过 4 MiB')
      const text = await file.text()
      if (signal.aborted) return
      view.restore(text)
      updateGap()
      notice('已应用导入的布局')
    } catch (e) {
      notice('导入失败 · ' + (e instanceof SyntaxError ? 'JSON 格式错误' : (e as Error).message))
    }
  }

  button('cancel-export').onclick = () => exporting?.abort()
  button('atlas-export').onclick = async () => {
    if (exporting) return
    hideMenus()
    const snapshot = view.cards.map((c) => ({ ...c }))
    const { width, height, camera } = exportSize(snapshot)
    if (camera.scale < 1) notice('已缩放到安全尺寸 ' + width + ' × ' + height + ' px')
    const progress = el('atlas-progress')
    progress.hidden = false
    button('atlas-export').disabled = true
    exporting = new AbortController()
    try {
      const { blob } = await exportPNG(
        snapshot,
        view.links,
        {
          lines: input('export-lines').checked,
          markers: input('export-markers').checked,
          names: input('export-names').checked,
          sprites: view.sprites,
        },
        exporting.signal,
        (text) => {
          progress.querySelector('span')!.textContent = text
        },
        view.warn,
      )
      const message = '全景 PNG 已导出 · ' + width + ' × ' + height + (camera.scale < 1 ? '（已安全缩放）' : '')
      exporting.signal.throwIfAborted()
      if (window.desktopBridge) {
        const png = await blob.arrayBuffer()
        exporting.signal.throwIfAborted()
        progress.querySelector('span')!.textContent = '请选择全景 PNG 的保存位置…'
        button('cancel-export').hidden = true
        const path = await window.desktopBridge.saveAtlas(png)
        if (signal.aborted) return
        if (!path) {
          notice('已取消导出')
          return
        }
        savedPath.textContent = '上次保存位置\n' + path
        savedPath.hidden = false
        notice(message + '\n' + path, 8000)
      } else {
        download('world_atlas.png', blob)
        notice(message)
      }
    } catch (error) {
      if (!signal.aborted)
        notice(exporting.signal.aborted ? '已取消导出' : '导出失败 · ' + (error as Error).message)
    } finally {
      if (!signal.aborted) {
        button('atlas-export').disabled = !view.cards.length
        button('cancel-export').hidden = false
        progress.hidden = true
      }
      exporting = undefined
    }
  }
  function choose(id: number) {
    query.value = ''
    query.blur()
    hideMenus()
    view.flyTo(id)
  }
  function search() {
    hideMenus()
    const keyword = query.value.trim().toLowerCase().replace(/^#/, '')
    if (!keyword) return
    const exact = (id: number) => Number(keyword) === id
    const matches = view.cards
      .filter((c) => exact(c.id) || pad(c.id).includes(keyword) || c.name.toLowerCase().includes(keyword))
      .sort((a, b) => Number(exact(b.id)) - Number(exact(a.id)))
      .slice(0, 12)
    result.replaceChildren()
    for (const c of matches) {
      const btn = document.createElement('button'),
        id = document.createElement('code'),
        title = document.createElement('span')
      id.textContent = '#' + pad(c.id)
      title.textContent = c.name
      btn.append(id, title)
      btn.setAttribute('aria-current', String(!result.children.length))
      btn.onclick = () => choose(c.id)
      result.append(btn)
    }
    if (!matches.length) result.textContent = '没有匹配的地图'
    result.hidden = false
  }
  query.oninput = search
  query.onfocus = search
  query.onkeydown = (e) => {
    const list = Array.from(result.querySelectorAll('button'))
    const i = list.findIndex((b) => b.getAttribute('aria-current') === 'true')
    if (e.key === 'Enter' && i >= 0 && !result.hidden) list[i].click()
    if (e.key === 'Escape') {
      hideMenus()
      query.blur()
    }
    if (list.length && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault()
      const next = (i + (e.key === 'ArrowUp' ? -1 : 1) + list.length) % list.length
      list.forEach((b, j) => b.setAttribute('aria-current', String(next === j)))
      list[next].scrollIntoView({ block: 'nearest' })
    }
  }
  const filters = {
    hideStory: button('atlas-hide-story'),
    trim: button('atlas-trim'),
    sprites: button('atlas-sprites'),
  }
  const keys = Object.keys(filters) as (keyof typeof filters)[]
  for (const key of keys) filters[key].onclick = () => view.toggle(key)
  button('atlas-reveal').onclick = () => view.toggle('hideStory')
  filters.hideStory.hidden = view.storyCount === 0
  el('story-count').textContent = String(view.storyCount)
  function sync() {
    names.clear()
    for (const card of view.cards) names.set(card.id, card.name)
    for (const key of keys) filters[key].setAttribute('aria-pressed', String(view[key]))
    el('atlas-empty').hidden = !!view.cards.length
    button('atlas-export').disabled = !!exporting || !view.cards.length
    el('atlas-count').replaceChildren(icon('Map', 14), view.cards.length + ' 张地图')
    el('atlas-edges').replaceChildren(icon('Route', 14), view.links.length + ' 条连线')
    updateGap()
    routes()
  }
  const mini = el('atlas-mini')
  button('mini-toggle').onclick = () => {
    const closed = mini.classList.toggle('fold')
    const toggle = button('mini-toggle')
    toggle.title = closed ? '显示导航小地图' : '收起导航小地图'
    toggle.setAttribute('aria-label', toggle.title)
    toggle.replaceChildren(icon(closed ? 'Maximize2' : 'Minimize2', 14))
    view.redraw()
  }
  function routes() {
    const container = el('routes')
    container.onscroll = null
    container.replaceChildren()
    const active = view.selected
    const items = active
      ? view.links.filter((l) => l.forward.sourceMapId === active || l.forward.targetMapId === active)
      : view.links
    el('route-count').textContent = String(items.length)
    if (!items.length) {
      const p = document.createElement('p')
      p.textContent = active ? '这张地图没有传送路线。' : '本工程未检测到可定位的传送。'
      container.append(p)
    }
    function row(link: AtlasLink) {
      const t = active === link.forward.targetMapId && link.reverse ? link.reverse : link.forward
      const same = t.sourceMapId === t.targetMapId
      const btn = document.createElement('button'),
        a = document.createElement('span'),
        b = document.createElement('span'),
        mark = document.createElement('b')
      a.textContent = same ? '(' + t.sourceX + ', ' + t.sourceY + ')' : name(t.sourceMapId)
      b.textContent = same ? '(' + t.targetX + ', ' + t.targetY + ')' : name(t.targetMapId)
      mark.textContent = link.reverse ? '⇄' : '→'
      mark.style.color = linkColor(link)
      btn.title = describe(t, name, !!link.reverse)
      btn.append(a, mark, b)
      btn.onpointerenter = () => view.focusLink(link)
      btn.onpointerleave = () => view.focusLink()
      btn.onclick = () => {
        document.body.classList.remove('sidebar')
        view.travel(t)
      }
      return btn
    }
    // Only materialise the first screenful and a buffer. Hundreds of offscreen
    // buttons would otherwise delay the first paint and every selection change.
    let index = 0
    const appendRows = () => {
      const fragment = document.createDocumentFragment()
      const end = Math.min(items.length, index + Math.max(40, Math.ceil(innerHeight / 37)))
      while (index < end) fragment.append(row(items[index++]))
      container.append(fragment)
      if (index === items.length) container.onscroll = null
    }
    container.onscroll = () => {
      if (container.scrollHeight - container.scrollTop - container.clientHeight < 400) appendRows()
    }
    appendRows()
    container.scrollTop = 0
  }
  sync()
  return { routes, hideMenus, updateGap, sync }
}
