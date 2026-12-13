import { posix } from 'node:path'
import type { Slice, Tile } from '@urm/core'
import { readBytes } from '@urm/core/node'
import { documentAt, entries, int, num, props, type Entry } from './format.js'

export type Warn = (message: string) => void

export function reason(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** Resolve references relative to the file containing them, even for TSX in a sibling directory. */
export function reference(owner: string, ref: unknown): string {
  if (typeof ref !== 'string' || !ref || /^[\\/]|[:\0]/.test(ref)) throw new Error('无效的资源相对路径')
  const path = posix.join(posix.dirname(owner), ref.replace(/\\/g, '/'))
  if (path === '..' || path.startsWith('../')) throw new Error(`资源超出工程目录 ${ref}`)
  return path
}

export function imagePath(owner: string, ref: unknown): string {
  const path = reference(owner, ref)
  if (!/\.(?:png|jpg|jpeg|webp|gif|avif|bmp)$/i.test(path)) throw new Error(`不支持的图片格式 ${path}`)
  return path
}

export function isTrue(val: unknown): boolean {
  return val === true || val === 1 || val === '1' || val === 'true'
}

export function isFalse(val: unknown): boolean {
  return val === false || val === 0 || val === '0' || val === 'false'
}

export function blockage(p: Entry): number {
  if (isTrue(p.blocked) || isTrue(p.collision) || isTrue(p.solid) || isFalse(p.passable)) return 15
  return int(p.passability) & 15
}

type Tileset = {
  first: number
  owner: string
  source: Entry
  local: Map<number, Entry>
  columns: number
}

async function loadSet(root: string, mapPath: string, ref: Entry, warn: Warn): Promise<Tileset> {
  const first = int(ref.firstgid, 1)
  const owner = ref.source ? reference(mapPath, ref.source) : mapPath
  const source = ref.source ? await documentAt(root, owner, 'tileset') : ref
  props(source, warn)
  const local = new Map<number, Entry>()
  for (const tile of entries(source.tiles)) local.set(int(tile.id), tile)
  let columns = int(source.columns)
  if (source.image && !columns) {
    let width = int(source.imagewidth)
    if (!width) {
      const img = await readBytes(root, imagePath(owner, source.image))
      if (img.length >= 24 && img.readUInt32BE(0) === 0x89504e47) width = img.readUInt32BE(16)
    }
    const spacing = int(source.spacing)
    columns = Math.floor((width - 2 * int(source.margin) + spacing) / (int(source.tilewidth) + spacing))
    if (!Number.isSafeInteger(columns) || columns <= 0) throw new Error('无法推断图块集列数')
  }
  if (source.transparentcolor) warn(`${owner} 的透明色键未应用，请优先使用带 Alpha 的 PNG`)
  return { first, owner, source, local, columns }
}

/** Tiled aligns tiles to the bottom-left of the grid cell, including oversized tiles. */
function part(set: Tileset, id: number, gridW: number, gridH: number): Slice {
  const { source, owner, local, columns } = set
  const tile = local.get(id)
  const offset = source.tileoffset as Entry | undefined
  const custom = Boolean(tile?.image)
  if (id < 0 || (!custom && (!source.image || id >= int(source.tilecount, Infinity)))) {
    throw new Error(`图块集 ${String(source.name ?? owner)} 内没有局部编号 ${id}`)
  }
  const asset = imagePath(owner, custom ? tile?.image : source.image)
  const sw = custom ? int(tile?.imagewidth, gridW) : int(source.tilewidth, gridW)
  const sh = custom ? int(tile?.imageheight, gridH) : int(source.tileheight, gridH)
  if (sw <= 0 || sh <= 0) throw new Error(`${asset} 图块尺寸无效`)
  const margin = int(source.margin),
    spacing = int(source.spacing)
  const sx = custom ? 0 : margin + (id % columns) * (sw + spacing)
  const sy = custom ? 0 : margin + Math.floor(id / columns) * (sh + spacing)
  const stretch = source.tilerendersize === 'grid'
  const dw = stretch ? gridW : sw,
    dh = stretch ? gridH : sh
  return { asset, sx, sy, sw, sh, dx: num(offset?.x), dy: gridH - dh + num(offset?.y), dw, dh }
}

type Compiled = { tile?: Tile; mask: number }

/** Resolve each used GID once. Bit 29 is reserved for hex maps and never belongs to the ID. */
export async function tileResolver(
  root: string,
  mapPath: string,
  map: Entry,
  gridW: number,
  gridH: number,
  warn: Warn,
) {
  const sets: Tileset[] = []
  for (const ref of entries(map.tilesets)) {
    try {
      sets.push(await loadSet(root, mapPath, ref, warn))
    } catch (err) {
      warn(`图块集 ${String(ref.source ?? ref.name ?? ref.firstgid)} 加载失败：${reason(err)}`)
      // Reserve the failed range so a preceding tileset can never supply the wrong tile.
      sets.push({ first: int(ref.firstgid, 1), owner: mapPath, source: {}, local: new Map(), columns: 0 })
    }
  }
  sets.sort((a, b) => b.first - a.first)

  const cache = new Map<number, Compiled>()
  return (raw: number): Compiled => {
    const hit = cache.get(raw)
    if (hit) return hit
    const result: Compiled = { mask: 0 }
    cache.set(raw, result)
    const gid = raw & 0x0fffffff
    try {
      const set = sets.find((s) => s.first <= gid)
      if (!set) throw new Error('找不到所属图块集')
      const id = gid - set.first
      const info = set.local.get(id)
      const p = info ? props(info, warn) : {}
      result.mask = blockage(p)
      if (info?.objectgroup || entries(info?.layers).some((l) => l.type === 'objectgroup')) result.mask = 15
      const frames = entries(info?.animation)
      if (!frames.length) frames.push({ tileid: id, duration: 1000 })
      const tile: Tile = {
        frames: frames.map((frame) => ({
          duration: Math.max(1, int(frame.duration, 100)),
          parts: [part(set, int(frame.tileid, -1), gridW, gridH)],
        })),
      }
      if (raw & 0x80000000) tile.flipH = true
      if (raw & 0x40000000) tile.flipV = true
      if (raw & 0x20000000) tile.flipD = true
      // Apply the same D, H, V sequence to the directional collision bits as to the image.
      let mask = result.mask
      if (tile.flipD) mask = ((mask & 1) << 2) | ((mask & 2) << 2) | ((mask & 4) >> 2) | ((mask & 8) >> 2)
      if (tile.flipH) mask = (mask & 9) | ((mask & 2) << 1) | ((mask & 4) >> 1)
      if (tile.flipV) mask = (mask & 6) | ((mask & 1) << 3) | ((mask & 8) >> 3)
      result.mask = mask
      result.tile = tile
    } catch (err) {
      warn(`GID ${gid} 降级为占位符：${reason(err)}`)
    }
    return result
  }
}
