import type { Layer, Slice, Tile } from '@urm/core'
import type { WolfVfs } from './archive.js'
import type { Warn } from './binary.js'
import { isTexture, type TileSet } from './database.js'
import type { readMap } from './map.js'

const levels = ['ground', 'auto', 'upper'] as const

function blocked(flags: number) {
  if (!(flags & 0x20)) return flags & 15
  // WOLF's partial collision mode stores blocked quarters (BR, BL, TR, TL).
  // Approximate an edge as closed if both its halves are blocked.
  return [3, 10, 5, 12].reduce((bits, pair, d) => bits | (Number((flags & pair) === pair) << d), 0)
}

function normal(asset: string, raw: number, size: number): Slice[] {
  return [
    {
      asset,
      sx: (raw % 8) * size,
      sy: Math.floor(raw / 8) * size,
      sw: size,
      sh: size,
      dx: 0,
      dy: 0,
      dw: size,
      dh: size,
    },
  ]
}

function auto(asset: string, raw: number, size: number, warn: Warn): Slice[] {
  // Decimal digits, from thousands to units, are the 5-row strip selections
  // for the upper-left, upper-right, lower-left and lower-right quadrants.
  const half = size / 2
  const parts: Slice[] = []
  for (let q = 0; q < 4; q++) {
    const row = Math.floor(raw / 10 ** (3 - q)) % 10
    if (row > 4) {
      warn('自动图块 #' + raw + ' 四象限编码无效，显示占位符')
      return []
    }
    const dx = (q % 2) * half,
      dy = (q >> 1) * half
    parts.push({ asset, sx: dx, sy: row * size + dy, sw: half, sh: half, dx, dy, dw: half, dh: half })
  }
  return parts
}

export function grid(
  source: ReturnType<typeof readMap>,
  size: number,
  set: TileSet | undefined,
  vfs: WolfVfs,
  warn: Warn,
) {
  const { width, height, cell } = source
  const count = width * height
  const passability = new Array<number>(count).fill(0)
  const layers: Layer[] = [],
    tiles: Record<string, Tile> = {}
  const values = new Map<number, number>()
  if (!set) warn('未找到 WOLF 图块集 #' + source.set + '，使用占位符')
  const describe = (raw: number, aid: number, id: number) => {
    if (!set) return 0
    const palette = aid ? aid - 1 : raw + set.auto.length + 1
    const asset = aid ? set.auto[aid - 2] : set.base
    if (!asset || !isTexture(asset) || !vfs.has(asset)) {
      const label = aid ? '自动图块槽 #' + (aid - 1) : '基础图块'
      warn('缺少' + label + ' ' + (asset || '（未配置）') + '，使用占位符')
    } else {
      const parts = aid ? auto(asset, raw, size, warn) : normal(asset, raw, size)
      if (parts.length) tiles[id] = { frames: [{ duration: 1000, parts }] }
    }
    if ((palette + 1) * 4 > set.flags.length) {
      warn('TileSetData.dat 通行度数据不足，缺失部分按可通行处理')
      return 0
    }
    const flags = set.flags.readUInt32LE(palette * 4)
    if (flags & 0x20) warn('WOLF 半格碰撞已按整条边折算通行度')
    return flags
  }
  for (const [z, kind] of levels.entries()) {
    const data = new Array<number>(count).fill(0)
    let overhead: number[] | undefined
    for (let x = 0; x < width; x++)
      for (let y = 0; y < height; y++) {
        const raw = cell(z, x, y)
        const aid = Math.floor(raw / 100000)
        if (aid === 1) continue
        // Raw 0 is a valid tile. Reuse one of WOLF's transparent IDs since
        // ID 0 is reserved as the empty cell by the shared IR.
        const i = y * width + x
        if (raw < 0 || aid > 32) {
          data[i] = 9999999
          warn('WOLF 图块编号超出范围，使用占位符')
          continue
        }
        const id = raw || 100000
        let flags = values.get(raw)
        if (flags === undefined) {
          if (values.size >= 65536) {
            warn('WOLF 图块类型过多，额外图块使用占位符')
            data[i] = 9999999
            continue
          }
          flags = describe(raw, aid, id)
          values.set(raw, flags)
        }
        if (!(flags & 0x200)) passability[i] = blocked(flags)
        // Keep WOLF plane order. A tile marked to cover a character belongs
        // to the upper-layer toggle even if painted on a lower plane.
        if (kind !== 'upper' && flags & 0x110) {
          overhead ??= new Array<number>(count).fill(0)
          overhead[i] = id
        } else data[i] = id
      }
    layers.push({ kind, data, name: 'WOLF Z' + z })
    if (overhead) layers.push({ kind: 'upper', data: overhead, name: 'WOLF Z' + z + ' · 遮挡' })
  }
  return { layers, tiles, passability }
}
