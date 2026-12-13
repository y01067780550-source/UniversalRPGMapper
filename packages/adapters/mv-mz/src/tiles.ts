import type { Layer, Slice, Tile, UnifiedMap } from '@urm/core'
import { floors, walls, waterfalls } from './shapes.js'

const A5 = 1536,
  A1 = 2048,
  A2 = 2816,
  A3 = 4352,
  A4 = 5888
const INVALID = 8192
const STAR = 0x10,
  TABLE = 0x80
const surface = [0, 1, 2, 1]

type Warn = (message: string) => void
type Sheet = (index: number) => string | undefined
type Geometry = Pick<UnifiedMap, 'tiles' | 'layers' | 'passability'>
type Grid = {
  width: number
  height: number
  size: number
  data: ArrayLike<unknown>
  flags: ArrayLike<unknown>
  // VX / VX Ace store three tile planes in a Table. MV/MZ JSON uses four.
  tilePlanes?: 3 | 4
  // Static tile events share the B–E resolver but never modify the map grid.
  eventTileIds?: number[]
  loopY: boolean
}

// bx/by are full-tile origins within the sheet, before quarter selection.
function autotile(id: number, tick: number) {
  const k = Math.floor((id - A1) / 48)
  const shape = (id - A1) % 48
  const x = k % 8,
    y = Math.floor(k / 8)
  if (id >= A4) {
    const by = Math.ceil((y - 10) * 2.5)
    return { bx: 2 * x, by, quarters: (y % 2 ? walls : floors)[shape] }
  }
  if (id >= A3) return { bx: 2 * x, by: 2 * (y - 6), quarters: walls[shape] }
  if (id >= A2) return { bx: 2 * x, by: 3 * (y - 2), quarters: floors[shape] }

  const water = 2 * surface[tick % 4]!
  if (k < 4) {
    return { bx: k < 2 ? water : 6, by: (k % 2) * 3, quarters: floors[shape] }
  }
  const bx = Math.floor(x / 4) * 8
  const by = y * 6 + (x & 2 ? 3 : 0)
  return k % 2
    ? { bx: bx + 6, by: by + (tick % 3), quarters: waterfalls[shape] }
    : { bx: bx + water, by, quarters: floors[shape] }
}

function frameCount(id: number): number {
  if (id < A1 || id >= A2) return 1
  const k = Math.floor((id - A1) / 48)
  if (k === 2 || k === 3) return 1
  return k >= 4 && k % 2 ? 3 : 4
}

function sheetIndex(id: number): number {
  if (id < 1024) return 5 + Math.floor(id / 256)
  if (id < A5) return -1
  // A5 occupies one 8 × 16 bank. Do not wrap reserved IDs to its first row.
  if (id < A1) return id < A5 + 128 ? 4 : -1
  if (id < A2) return 0
  if (id < A3) return 1
  return id < A4 ? 2 : 3
}

function buildTile(id: number, asset: string, size: number, table: boolean, edge: boolean): Tile | undefined {
  const part = (sx: number, sy: number, dx: number, dy: number, w: number, h: number): Slice => ({
    asset,
    sx,
    sy,
    sw: w,
    sh: h,
    dx,
    dy,
    dw: w,
    dh: h,
  })
  if (id < A1) {
    // B–E sheets consist of two consecutive 8 × 16 banks, not 16-wide rows.
    const sx = ((id % 8) + (id & 128 ? 8 : 0)) * size
    const sy = (Math.floor(id / 8) % 16) * size
    return { frames: [{ duration: 500, parts: [part(sx, sy, 0, 0, size, size)] }] }
  }

  const frames: Tile['frames'] = []
  const half = size / 2,
    lip = size / 4
  for (let tick = 0; tick < frameCount(id); tick++) {
    const { bx, by, quarters } = autotile(id, tick)
    if (!quarters) return undefined
    const parts: Slice[] = []
    quarters.forEach(([qx, qy], corner) => {
      const sx = bx * size + qx * half,
        sy = by * size + qy * half
      const dx = (corner % 2) * half,
        dy = (corner >> 1) * half
      if (edge) {
        // The bottom quarter of the table protrudes into the next row.
        if (corner >= 2) parts.push(part(sx, sy + lip, dx, 0, half, lip))
      } else if (table && (qy === 1 || qy === 5)) {
        const back = qy === 1 ? (4 - qx) % 4 : qx
        parts.push(part(bx * size + back * half, by * size + 3 * half, dx, dy, half, half))
        parts.push(part(sx, sy, dx, dy + lip, half, lip))
      } else {
        parts.push(part(sx, sy, dx, dy, half, half))
      }
    })
    // A water tick is 30 engine updates at 60 Hz.
    frames.push({ duration: 500, parts })
  }
  return { frames }
}

export function buildGrid(grid: Grid, sheet: Sheet, warn: Warn): Geometry {
  const { width, height, size, data, flags, loopY, tilePlanes = 4 } = grid
  const cells = width * height
  const flag = (id: number): number => (typeof flags[id] === 'number' ? (flags[id] as number) : 0)
  const isTable = (id: number) => id >= A2 && id < A3 && !!(flag(id) & TABLE)
  const tiles: Record<string, Tile> = {}
  const seen = new Set<number>()
  function register(id: number, edge = false): number {
    const ref = edge ? INVALID + id : id
    if (seen.has(ref)) return ref
    seen.add(ref)
    const slot = sheetIndex(id)
    if (slot < 0) {
      warn(`保留图块编号 ${id}，使用占位符`)
      return ref
    }
    const asset = sheet(slot)
    if (!asset) return ref
    const tile = buildTile(id, asset, size, isTable(id), edge)
    if (tile) tiles[ref] = tile
    else warn(`图块 ${id} 的自动图块形状无效，使用占位符`)
    return ref
  }

  function read(offset: number): number {
    const value = data[offset]
    if (value === 0 || value == null) return 0
    if (typeof value === 'number' && Number.isInteger(value) && value > 0 && value < INVALID) return value
    warn('网格含非标准图块编号，使用占位符')
    return INVALID
  }

  if (data.length < (tilePlanes === 3 ? 3 : 5) * cells) warn('地图图层数据不足，缺失位置按空白处理')
  if (data.length > (tilePlanes === 3 ? 4 : 6) * cells) warn('地图含插件附加图层，仅绘制标准图层')
  const layer = (kind: Layer['kind'], name: string): Layer => ({
    kind,
    name,
    data: new Array<number>(cells).fill(0),
  })
  const rows = [layer('ground', 'Z0'), layer('auto', 'Z1'), layer('upper', 'Z2')]
  if (tilePlanes === 4) rows.push(layer('upper', 'Z3'))
  const stars: (Layer | undefined)[] = []
  const shadow = layer('shadow', 'Shadow')
  let edge: Layer | undefined
  const passability = new Array<number>(cells).fill(15)
  for (let i = 0; i < cells; i++) {
    // Later non-star tiles override earlier passage flags. Bit order is
    // down, left, right, up. An empty stack has no walkable surface.
    for (let z = 0; z < tilePlanes; z++) {
      const id = read(z * cells + i)
      if (!id) continue
      if (id !== INVALID && typeof flags[id] !== 'number') warn('部分通行标志缺失，缺失的非空图块按可通行处理')
      const f = flag(id)
      const destination = f & STAR ? (stars[z] ??= layer('upper', `★ Z${z}`)) : rows[z]!
      destination.data[i] = id === INVALID ? INVALID : register(id)
      if (!(f & STAR)) passability[i] = id === INVALID ? 15 : f & 15
    }
    const bits = data[tilePlanes * cells + i]
    if (typeof bits === 'number') shadow.data[i] = bits & 15
    else if (bits != null) warn('阴影层含非标准数据，已忽略对应阴影')
    if (i >= width || loopY) {
      const above = read(cells + ((i + cells - width) % cells))
      if (isTable(above) && !isTable(read(cells + i)) && read(i) < A3) {
        edge ??= layer('auto', 'Table edge')
        edge.data[i] = register(above, true)
      }
    }
  }
  const layers = [rows[0]!, rows[1]!, shadow, ...(edge ? [edge] : []), ...rows.slice(2)]
  for (const star of stars) if (star) layers.push(star)
  for (const id of grid.eventTileIds ?? []) register(id)
  return { tiles, layers, passability }
}
