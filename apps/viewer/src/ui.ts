import {
  createElement,
  Map as MapIcon,
  Menu,
  Waypoints,
  Search,
  Plus,
  Minus,
  Crosshair,
  RotateCcw,
  Layers,
  FolderOpen,
  ChevronsDownUp,
  ChevronsUpDown,
  CircleHelp,
  TriangleAlert,
  ArrowLeft,
  Download,
  Pause,
  Play,
  Scan,
  MapPin,
  Signpost,
  X,
  FileQuestion,
  ChevronRight,
  Trees,
  Grid2x2,
  Eclipse,
  Milestone,
  ScanLine,
  PanelsTopLeft,
  SlidersHorizontal,
  ChevronDown,
  Upload,
  Route,
  Minimize2,
  Maximize2,
  History,
  CircleCheck,
  Crop,
  EyeOff,
  PersonStanding,
} from 'lucide'
import type { UnifiedProject, MapInfo, MapVisuals, AtlasMap } from '@urm/core'
import type { Controls } from './overlays.js'

const icons = {
  Map: MapIcon,
  Menu,
  Waypoints,
  Search,
  Plus,
  Minus,
  Crosshair,
  RotateCcw,
  Layers,
  FolderOpen,
  ChevronsDownUp,
  ChevronsUpDown,
  CircleHelp,
  TriangleAlert,
  ArrowLeft,
  Download,
  Pause,
  Play,
  Scan,
  MapPin,
  Signpost,
  X,
  FileQuestion,
  ChevronRight,
  Trees,
  Grid2x2,
  Eclipse,
  Milestone,
  ScanLine,
  PanelsTopLeft,
  SlidersHorizontal,
  ChevronDown,
  Upload,
  Route,
  Minimize2,
  Maximize2,
  History,
  CircleCheck,
  Crop,
  EyeOff,
  PersonStanding,
}
export function icon(name: keyof typeof icons, size = 17) {
  const svg = createElement(icons[name])
  svg.setAttribute('width', String(size))
  svg.setAttribute('height', String(size))
  svg.setAttribute('aria-hidden', 'true')
  return svg
}
export const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T
export const button = (id: string) => el<HTMLButtonElement>(id)
export const pad = (id: number) => String(id).padStart(3, '0')
for (const item of document.querySelectorAll<HTMLElement>('[data-icon]')) {
  item.prepend(
    icon(
      item.dataset.icon as keyof typeof icons,
      item.closest('footer') ? 14 : item.classList.contains('folder') ? 21 : 17,
    ),
  )
}

const dialog = document.querySelector<HTMLDialogElement>('dialog:not(#import-dialog)')!
export function show(title: string, content: string | { label: string; right: string; action: () => void }[]) {
  dialog.querySelector('h3')!.textContent = title
  const body = el('body')
  body.replaceChildren()
  if (typeof content === 'string') body.textContent = content
  else
    for (const row of content) {
      const btn = document.createElement('button')
      const right = document.createElement('code')
      right.textContent = row.right
      btn.append(row.label, right)
      btn.onclick = () => {
        dialog.close()
        row.action()
      }
      body.append(btn)
    }
  if (!dialog.open) dialog.showModal()
}
button('close').onclick = () => dialog.close()
button('help').onclick = () =>
  show(
    '操作说明',
    (window.desktopBridge
      ? '将游戏文件夹或 Game.exe 拖到窗口中即可读取地图。不会启动游戏。桌面版按游戏自动保存全景布局。\n\n'
      : '') +
      '点击左上角的游戏名称，粘贴本地目录或浏览文件夹，检测后点击「读取游戏地图」。也可以从最近打开列表切换游戏。\n\n全景大地图中，拖动地图调整布局，按住 Shift 吸附网格。拖动空白处或按住空格拖动可平移。双击地图打开单图详情。\n\n滚轮缩放，F 适配全图，/ 搜索地图。点击出入口飞往对端，黄色圆环标记落点。点选地图筛选相关路线，点击空白处取消选择。\n\n布局设置可调间距、恢复自动排版或交换布局文件。全景导出按钮旁的箭头可单独设置连线、标记和标题。\n\n单图中，蓝框标记 NPC、金框标记宝箱、紫框标记触发器。红色边线表示方向受阻。世界拓扑中的箭头指向目的地。',
  )
el('menu').onclick = () => document.body.classList.toggle('sidebar')
el('scrim').onclick = () => document.body.classList.remove('sidebar')
let timer = 0
export function notice(text: string, duration = 3000) {
  const box = el('notice')
  box.hidden = !text
  box.textContent = text
  clearTimeout(timer)
  timer = window.setTimeout(() => {
    box.hidden = true
  }, duration)
}

export function storyHint(m: MapVisuals) {
  if (m.classification === 'empty') return '该地图无瓦片、远景和事件数据。'
  const pictures = m.stats?.showPictureCount
  const counts =
    (pictures === undefined ? '' : pictures + ' 条显示图片指令、') +
    (m.stats?.transferCount ?? 0) +
    ' 条传送指令'
  return '该地图无瓦片数据（含 ' + counts + '），通常为剧情演出或过场中枢。'
}
export function tree(project: UnifiedProject, select: (id: number) => void, maps: AtlasMap[] = []) {
  const metadata = new Map(maps.map((m) => [m.id, m]))
  const list = el('tree'),
    search = el<HTMLInputElement>('search')
  const groups = new Map<number, MapInfo[]>()
  const closed = new Set<number>()
  const index = new Map(project.maps.map((m) => [m.id, m]))
  for (const map of project.maps) {
    const parent = index.has(map.parentId) ? map.parentId : 0
    if (!groups.has(parent)) groups.set(parent, [])
    groups.get(parent)!.push(map)
  }
  let current = 0
  function render() {
    list.replaceChildren()
    const query = search.value.trim().toLowerCase().replace(/^#/, '')
    const visited = new Set<number>()
    const add = (m: MapInfo, depth: number, hidden = false) => {
      if (visited.has(m.id)) return
      visited.add(m.id)
      const kids = groups.get(m.id)
      const isOpen = !closed.has(m.id)
      if (!hidden) {
        const item = document.createElement('div')
        item.className = 'tree-item' + (m.id === current ? ' active' : '')
        item.style.paddingLeft = Math.min(58, depth * 16) + 'px'
        if (kids && !query) {
          const arrow = document.createElement('button')
          arrow.className = 'disclose' + (isOpen ? ' open' : '')
          arrow.title = (isOpen ? '收起' : '展开') + m.name
          arrow.append(icon('ChevronRight', 14))
          arrow.onclick = () => {
            if (isOpen) closed.add(m.id)
            else closed.delete(m.id)
            render()
          }
          item.append(arrow)
        } else item.style.paddingLeft = Math.min(58, depth * 16) + 20 + 'px'
        const entry = document.createElement('button')
        entry.className = 'entry'
        entry.dataset.id = String(m.id)
        entry.title = m.name
        const title = document.createElement('span'),
          id = document.createElement('code')
        title.textContent = m.name
        id.textContent = pad(m.id)
        entry.append(icon('Map', 16), title)
        const detail = metadata.get(m.id)
        const label =
          detail?.classification === 'event-only'
            ? '事件图'
            : detail?.classification === 'empty'
              ? '空白图'
              : detail?.hasParallax || detail?.classification === 'parallax'
                ? '远景图'
                : ''
        if (label) {
          const badge = document.createElement('small')
          badge.textContent = label
          badge.className = label === '远景图' ? 'background-tag' : 'story-tag'
          entry.append(badge)
          entry.title += ' · ' + label
        }
        entry.append(id)
        entry.onclick = () => {
          document.body.classList.remove('sidebar')
          select(m.id)
        }
        item.append(entry)
        list.append(item)
      }
      if (!query && depth < 300) for (const child of kids ?? []) add(child, depth + 1, hidden || !isOpen)
    }
    if (query) {
      for (const m of project.maps) if ((m.name + ' ' + pad(m.id)).toLowerCase().includes(query)) add(m, 0)
      if (!list.children.length) list.textContent = '没有匹配的地图'
    } else {
      for (const m of groups.get(0) ?? []) add(m, 0)
      for (const m of project.maps) if (!visited.has(m.id)) add(m, 0)
    }
    const collapse = button('collapse')
    collapse.replaceChildren(icon(closed.size ? 'ChevronsUpDown' : 'ChevronsDownUp', 16))
    collapse.title = closed.size ? '展开目录' : '折叠目录'
    collapse.setAttribute('aria-label', collapse.title)
    collapse.disabled = !!query || groups.size < 2
  }
  search.oninput = render
  search.onkeydown = (e) => {
    if (e.key === 'Enter') list.querySelector<HTMLButtonElement>('.entry')?.click()
    if (e.key === 'Escape') {
      search.value = ''
      search.blur()
      render()
    }
  }
  button('collapse').onclick = () => {
    if (closed.size) closed.clear()
    else for (const id of groups.keys()) if (id) closed.add(id)
    render()
  }
  render()
  return (id: number) => {
    current = id
    let changed = false
    let p = index.get(id)?.parentId
    const seen = new Set<number>()
    while (p && !seen.has(p)) {
      seen.add(p)
      if (closed.delete(p)) changed = true
      p = index.get(p)?.parentId
    }
    if (changed) render()
    else {
      list.querySelector('.active')?.classList.remove('active')
      list.querySelector('[data-id="' + id + '"]')?.parentElement?.classList.add('active')
    }
    list.querySelector('.active')?.scrollIntoView({ block: 'nearest' })
  }
}

export const defaults: Controls = {
  ground: true,
  upper: true,
  shadow: true,
  sprites: true,
  collision: false,
  events: true,
  links: true,
}
export function switches(state: Controls, onChange: () => void) {
  const options = [
    ['ground', '底层图块', 'Layers'],
    ['upper', '上层图块', 'Trees'],
    ['shadow', '阴影', 'Eclipse'],
    ['sprites', '事件外观', 'PersonStanding'],
    ['collision', '通行度网格', 'Grid2x2'],
    ['events', '事件框', 'ScanLine'],
    ['links', '传送点与连线', 'Milestone'],
  ] as const
  const items = options.map(([key, name, glyph]) => {
    const row = document.createElement('button')
    row.className = 'layer'
    row.setAttribute('role', 'switch')
    row.id = 'layer-' + key
    if (key === 'sprites') row.title = '绘制门、宝箱和 NPC 的静态外观'
    const mark = document.createElement('span')
    mark.className = 'switch'
    row.append(icon(glyph, 16), name, mark)
    row.onclick = () => {
      state[key] = !state[key]
      sync()
      onChange()
    }
    el('layers').append(row)
    return { row, key }
  })
  function sync() {
    for (const { row, key } of items) row.setAttribute('aria-checked', String(state[key]))
  }
  button('reset').onclick = () => {
    Object.assign(state, defaults)
    sync()
    onChange()
  }
  sync()
}
