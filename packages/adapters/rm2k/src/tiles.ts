import type { Layer, Slice, Tile } from '@urm/core'
import { floors } from '@urm/mv-mz/shapes'
import type { Warn } from './lcf.js'

export interface Chipset {
  name?: string
  filename: string
  lower?: Uint8Array
  upper?: Uint8Array
  cyclic?: boolean
  fast?: boolean
}

// All ChipSet positions below are in 16px cells. A quarter always reads
// the matching quadrant of its source cell, never a rotated image.
function slice(asset: string, col: number, row: number, corner?: number): Slice {
  const size = corner == null ? 16 : 8
  const dx = ((corner ?? 0) & 1) * 8,
    dy = ((corner ?? 0) >> 1) * 8
  return { asset, sx: col * 16 + dx, sy: row * 16 + dy, sw: size, sh: size, dx, dy, dw: size, dh: size }
}

// The first 47 outlines share the Maker corner enumeration. Recover the
// full 3×4 D pattern from the compact half-tile edge coordinates. D47 and
// D48 select the centre, D49 selects the isolated top-left sample.
const shapes = Array.from({ length: 50 }, (_, n) => {
  const shape = floors[n >= 47 ? 0 : n]
  const west = shape[0][0] === 0,
    east = shape[1][0] === 3 && shape[1][1] >= 2
  const north = shape[0][1] === 2,
    south = shape[2][1] === 5
  return shape.map(([x, y], corner) => {
    const horizontal = corner & 1 ? east : west
    const vertical = corner & 2 ? south : north
    const notch = y < 2
    const coast = notch ? 3 : horizontal ? (vertical ? 0 : 1) : vertical ? 2 : -1
    const col = n === 49 ? 0 : notch ? 2 : x === 3 ? 2 : west ? 0 : east ? 2 : 1
    const row = n === 49 || notch ? 0 : y === 5 ? 3 : north ? 1 : south ? 3 : 2
    return { col, row, coast }
  })
})

export function chipTile(id: number, asset: string, set: Chipset): Tile | undefined {
  if (id < 0) return
  if (id < 3000) {
    const sea = Math.floor(id / 1000),
      depth = Math.floor((id % 1000) / 50),
      shape = id % 50
    if (shape > 46 || depth > 15) return
    const sequence = set.cyclic ? [0, 1, 2] : [0, 1, 2, 1]
    return {
      frames: sequence.map((frame) => ({
        duration: set.fast ? 200 : 400,
        parts: shapes[shape].map(({ coast }, q) => {
          // Deep-water bits take precedence over the shoreline in that quadrant.
          if (depth & (1 << q)) return slice(asset, frame, sea === 2 ? 6 : 5, q)
          if (coast < 0) return slice(asset, frame, sea === 2 ? 7 : 4, q)
          return slice(asset, frame + (sea === 1 ? 3 : 0), coast, q)
        }),
      })),
    }
  }
  if (id < 4000) {
    // The C range reserves a thousand IDs but the standard sheet contains
    // just three 50-ID groups at columns 3–5, each with four vertical frames.
    const col = 3 + Math.floor((id - 3000) / 50)
    if (col > 5) return
    return { frames: [4, 5, 6, 7].map((row) => ({ duration: 100, parts: [slice(asset, col, row)] })) }
  }
  if (id < 4600) {
    const group = Math.floor((id - 4000) / 50)
    const bx = (group < 4 ? 0 : 6) + (group % 2) * 3
    const by = group < 4 ? 8 + Math.floor(group / 2) * 4 : Math.floor((group - 4) / 2) * 4
    const parts = shapes[id % 50].map(({ col, row }, q) => slice(asset, bx + col, by + row, q))
    return { frames: [{ duration: 1, parts }] }
  }
  let i, col, row
  if (id >= 5000 && id < 5144) {
    i = id - 5000
    col = (i < 96 ? 12 : 18) + (i % 6)
    row = Math.floor((i % 96) / 6)
  } else if (id >= 10000 && id < 10144) {
    i = id - 10000
    col = (i < 48 ? 18 : 24) + (i % 6)
    row = i < 48 ? 8 + Math.floor(i / 6) : Math.floor((i - 48) / 6)
  } else return
  return { frames: [{ duration: 1, parts: [slice(asset, col, row)] }] }
}

function lowerIndex(id: number) {
  if (id < 3000) return Math.floor(id / 1000)
  if (id < 3150) return 3 + Math.floor((id - 3000) / 50)
  if (id >= 4000 && id < 4600) return 6 + Math.floor((id - 4000) / 50)
  if (id >= 5000 && id < 5144) return 18 + id - 5000
  return -1
}

export function chipGrid(
  size: number,
  lower: Buffer | undefined,
  upper: Buffer | undefined,
  set: Chipset,
  asset: string | undefined,
  warn: Warn,
) {
  if (lower?.length !== size * 2) warn('LMU 下层数据缺失或长度异常，缺失处显示占位符')
  if (upper?.length !== size * 2) warn('LMU 上层数据缺失或长度异常，缺失处按空白处理')
  const planes: Layer[] = []
  function plane(kind: Layer['kind'], name: string) {
    const data = new Array<number>(size).fill(0)
    planes.push({ kind, name, data })
    return data
  }
  const ground = plane('ground', '下层'),
    surface = plane('upper', '上层')
  const raised = plane('upper', '下层 · 高位'),
    canopy = plane('upper', '上层 · 高位')
  const tiles: Record<number, Tile> = {},
    passability = new Array<number>(size)
  const seen = new Set<number>()
  const invalid = 65537
  function reference(raw: number, top: boolean) {
    if (top ? raw < 10000 || raw >= 10144 : raw >= 10000) {
      warn((top ? '上层' : '下层') + ' 图块 #' + raw + ' 超出编号范围，使用占位符')
      return invalid
    }
    // LCF 0 means open water. The IR reserves zero for an empty cell.
    const key = raw || 65536
    if (!seen.has(key)) {
      seen.add(key)
      const tile = asset && chipTile(raw, asset, set)
      if (tile) tiles[key] = tile
      else if (asset) warn('ChipSet 图块 #' + raw + ' 为保留或无效编号，使用占位符')
    }
    return key
  }
  for (let i = 0; i < size; i++) {
    const lo = lower && i * 2 + 2 <= lower.length ? lower.readUInt16LE(i * 2) : -1
    const hi = upper && i * 2 + 2 <= upper.length ? upper.readUInt16LE(i * 2) : 10000
    const below = set.lower?.[lowerIndex(lo)] ?? 15
    const above = set.upper?.[hi - 10000] ?? (hi === 10000 ? 31 : 15)
    const bottom = below & 16 ? raised : ground
    const top = above & 16 ? canopy : surface
    bottom[i] = lo < 0 ? invalid : reference(lo, false)
    if (upper && i * 2 + 2 <= upper.length) top[i] = reference(hi, true)
    // LCF stores permitted directions, the IR stores blocked directions.
    // An upper bridge overrides the ground. Above tiles consult both layers.
    // Wall tops (any D shape with a north edge) are walkable along the rim.
    const wallTop = below & 32 && lo >= 4000 && lo < 4600 && lo % 50 < 47 && floors[lo % 50][0][1] === 2
    const allowed = above & 16 && !wallTop ? above & below : above
    passability[i] = ~allowed & 15
  }
  return { layers: planes.filter((plane, i) => i < 2 || plane.data.some(Boolean)), tiles, passability }
}
