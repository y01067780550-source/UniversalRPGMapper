import type { Layer, Slice, Tile, UnifiedMap } from '@urm/core'
import { buildGrid } from '@urm/mv-mz/tiles'
import { floors, type Quarter } from '@urm/mv-mz/shapes'
import { isTable } from './marshal.js'
import type { Graphics } from './graphics.js'

type Geometry = Pick<UnifiedMap, 'tiles' | 'layers' | 'passability'>
type Grid = {
  width: number
  height: number
  data: Int16Array
  graphics: Graphics
  set: Record<string, unknown>
  warn: (message: string) => void
}

function numbers(value: unknown): ArrayLike<number> {
  if (isTable(value)) return value.data
  if (Array.isArray(value)) return value.map((v) => (typeof v === 'number' ? v : 0))
  return []
}

const slots = ['A1', 'A2', 'A3', 'A4', 'A5', 'B', 'C', 'D', 'E']

export function vxGrid(grid: Grid, ace: boolean, scroll: unknown): Geometry {
  const { width, height, data, graphics, set, warn } = grid
  const names = ace ? (Array.isArray(set.tileset_names) ? set.tileset_names : []) : slots.map((s) => 'Tile' + s)
  const resolved = new Map<number, string | undefined>()
  function sheet(slot: number) {
    if (!resolved.has(slot))
      resolved.set(slot, graphics.resolve(ace ? 'Tilesets' : 'System', names[slot], slots[slot], warn))
    return resolved.get(slot)
  }
  const source = numbers(ace ? set.flags : set.passages)
  // RGSS2's low bits distinguish walking, boat, ship and airship. RGSS3 switched
  // to four walking directions. Keep flags such as the star and the counter.
  const flags = ace ? source : Uint16Array.from(source, (f) => (f & ~15) | (f & 1 ? 15 : 0))
  return buildGrid(
    { width, height, size: 32, data, flags, tilePlanes: 3, loopY: scroll === 1 || scroll === 3 },
    sheet,
    warn,
  )
}

// Both editors enumerate the same 48 edge/corner states. XP uses a 6×8 quarter
// sheet, unlike the 4×6 compressed sheet in later versions. Restore the omitted
// outer halves from the adjacent edges. The top strip contains the sample at
// (0,0) and four inward corners at (4,0). All coordinates below are zero based.
export const xpShapes: readonly (readonly Quarter[])[] = floors.map((shape) => {
  const west = shape[0][0] === 0,
    east = shape[1][0] === 3 && shape[1][1] >= 2
  const north = shape[0][1] === 2,
    south = shape[2][1] === 5
  const blockX = west ? 0 : east ? 4 : 2,
    blockY = north ? 2 : south ? 6 : 4
  return shape.map(([qx, qy], i): Quarter => {
    if (qy < 2) return [qx < 2 ? qx : qx + 2, qy]
    return [qx === 0 ? 0 : qx === 3 ? 5 : blockX + (i & 1), qy === 2 ? 2 : qy === 5 ? 7 : blockY + (i >> 1)]
  })
})

function part(asset: string, sx: number, sy: number, size = 32, dx = 0, dy = 0): Slice {
  return { asset, sx, sy, sw: size, sh: size, dx, dy, dw: size, dh: size }
}
type Strip = { asset: string; frames: number; simple: boolean }

async function xpStrip(grid: Grid, slot: number): Promise<Strip | undefined> {
  const { graphics, set, warn } = grid
  const names = Array.isArray(set.autotile_names) ? set.autotile_names : []
  const asset = graphics.resolve('Autotiles', names[slot], 'XP ' + (slot + 1), warn)
  if (!asset) return
  try {
    const dims = await graphics.size(asset)
    const simple = dims?.height === 32
    const stride = simple ? 32 : 96
    if (dims && (dims.width < stride || (!simple && dims.height < 128))) {
      warn(asset + ' 的 XP 自动图块尺寸不足，使用占位符')
      return
    }
    const frames = dims ? Math.floor(dims.width / stride) : 1
    if (frames > 256) warn(asset + ' 的自动图块帧数过多，仅显示首帧')
    return { asset, frames: frames > 256 ? 1 : frames, simple }
  } catch (err) {
    warn(asset + ' 读取失败，使用占位符：' + String(err))
  }
}

function xpAuto(id: number, strip: Strip): Tile {
  const { asset, frames, simple } = strip
  const shape = xpShapes[id % 48]
  return {
    frames: Array.from({ length: frames }, (_, f) => ({
      duration: 400,
      parts: simple
        ? [part(asset, f * 32, 0)]
        : shape.map(([x, y], corner) =>
            part(asset, f * 96 + x * 16, y * 16, 16, (corner & 1) * 16, (corner >> 1) * 16),
          ),
    })),
  }
}

export async function xpGrid(grid: Grid): Promise<Geometry> {
  const { width, height, data, set, graphics, warn } = grid
  const count = width * height
  if (data.length !== count * 3) warn('XP 标准地图应有三个图层，缺失层按空白处理，多余层忽略')
  const passages = numbers(set.passages),
    priorities = numbers(set.priorities)
  const tiles: Record<string, Tile> = {}
  const needed = new Set<number>()
  for (let i = 0; i < Math.min(data.length, count * 3); i++) {
    if (data[i] > 0) needed.add(data[i])
    else if (data[i] < 0) warn('XP 地图含非法图块编号，使用占位符')
  }
  const strips = new Map<number, Strip | undefined>()
  let regular: string | undefined,
    checked = false
  for (const id of needed) {
    if (id >= 384) {
      if (!checked) {
        regular = graphics.resolve('Tilesets', set.tileset_name, 'XP 主图集', warn)
        checked = true
      }
      const index = id - 384
      if (regular)
        tiles[id] = {
          frames: [{ duration: 400, parts: [part(regular, (index % 8) * 32, Math.floor(index / 8) * 32)] }],
        }
    } else if (id >= 48) {
      const slot = Math.floor(id / 48) - 1
      if (!strips.has(slot)) strips.set(slot, await xpStrip(grid, slot))
      const strip = strips.get(slot)
      if (strip) tiles[id] = xpAuto(id, strip)
    } else warn('XP 图块编号 1–47 为保留编号，使用占位符')
    if (passages[id] === undefined || priorities[id] === undefined)
      warn('部分 XP 通行或优先级标志缺失，缺失值按 0 处理')
  }

  const layer = (kind: Layer['kind'], name: string): Layer => ({
    kind,
    name,
    data: new Array<number>(count).fill(0),
  })
  const rows = [layer('ground', 'Z0'), layer('auto', 'Z1'), layer('upper', 'Z2')]
  const upper: Layer[] = []
  const passability = new Array<number>(count).fill(0)
  const floating: number[] = []
  for (let i = 0; i < count; i++) {
    floating.length = 0
    let mask = 0
    for (let z = 0; z < 3; z++) {
      const raw = data[i + z * count]
      if (!raw) continue
      const id = raw < 0 ? 32768 : raw
      const priority = priorities[id] ?? 0
      // A priority-zero surface replaces the previous mask; higher decorations
      // still contribute blocking bits while deferring to the underlying surface.
      const bits = raw < 0 ? 15 : passages[id] & 15
      if (priority > 0) {
        mask |= bits
        floating.push(id)
      } else {
        mask = bits
        rows[z].data[i] = id
      }
    }
    if (floating.length > 1) floating.sort((a, b) => priorities[a] - priorities[b])
    for (let j = 0; j < floating.length; j++) {
      upper[j] ??= layer('upper', 'XP Priority ' + (j + 1))
      upper[j].data[i] = floating[j]
    }
    passability[i] = mask
  }
  return { tiles, layers: [...rows, ...upper], passability }
}
