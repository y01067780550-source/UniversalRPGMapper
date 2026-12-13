import { posix } from 'node:path'
import type { MapInfo } from '@urm/core'
import type { WolfVfs } from './archive.js'
import { Reader, explain, key, type Warn } from './binary.js'

export interface TileSet {
  name: string
  base: string
  auto: string[]
  flags: Buffer
}
export interface Entry extends MapInfo {
  file: string
}
const sizeOptions = new Set([16, 24, 32, 40, 48])
const matchPath = (s: string) => s.replace(/\\/g, '/').replace(/^(?:\.\/)?(?:Data\/)?/i, '')
const image = /\.(?:png|jpe?g|gif|webp|bmp)$/i
export const isTexture = (s: string) =>
  /^data\//i.test(s) &&
  image.test(s) &&
  !/[:\\\x00-\x1f]/.test(s) &&
  s.split('/').every((p) => p && !/^[. ]+$/.test(p))

async function optional<T>(vfs: WolfVfs, files: string[], parse: (bytes: Buffer) => T, warn: Warn) {
  for (const file of files) {
    if (!vfs.has(file)) continue
    try {
      return parse(await vfs.read(file))
    } catch (err) {
      warn(file + ' 读取失败：' + explain(err))
    }
  }
}
const basic = (file: string) => ['Data/BasicData/' + file, 'Data/' + file]

function header(bytes: Buffer) {
  if (
    bytes.length < 10 ||
    bytes.toString('latin1', 0, 6) !== '\0W\0\0OL' ||
    bytes.toString('latin1', 7, 9) !== 'FM'
  )
    throw new Error('WOLF 数据库头异常或使用独立加密')
}

// Some 2.01 packages encode Game.dat and TileSetData.dat independently of
// the DX container. The standard v1 transform uses three MSVCRT sequences.
// Only accept a payload whose structure and footer match the known format.
function basicBytes(source: Buffer, kind: 'game' | 'tiles') {
  if (!source[0]) {
    header(source)
    return source
  }
  if (source.length < 16 || source.length > 32 * 1024 * 1024) throw new Error('WOLF 独立编码数据长度异常')
  const bytes = Buffer.from(source)
  const positions = kind === 'game' ? [0, 8, 6] : [0, 3, 9]
  for (const [pass, stride] of [1, 2, 5].entries()) {
    let state = bytes[positions[pass]]
    for (let j = 10; j < bytes.length; j += stride) {
      state = (Math.imul(state, 214013) + 2531011) & 0x7fffffff
      bytes[j] ^= state >>> 28
    }
  }
  const valid =
    kind === 'game'
      ? [20, 21, 22].includes(bytes.readUInt32LE(10)) &&
        [0xc1, 0xc2, 0xc3, 0xc4].includes(bytes[bytes.length - 1])
      : bytes[10] === 0xd1 && bytes.at(-1) === 0xcf
  if (!valid) throw new Error('WOLF 数据库头异常或不支持的独立加密')
  bytes.fill(0, 0, 10) // legacy database strings use CP932
  return bytes
}

function gameInfo(source: Buffer) {
  const bytes = basicBytes(source, 'game')
  const r = new Reader(bytes, 10, bytes[9] === 0x55)
  const settings = r.count(4096)
  if (!settings) r.error('游戏参数为空')
  const size = bytes[r.take(settings)]
  if (!sizeOptions.has(size)) r.error('不支持的格尺寸 ' + size)
  let title = ''
  if (r.left >= 4 && r.count(4096)) title = r.string()
  return { size, title }
}

function texture(vfs: WolfVfs, raw: string) {
  if (!raw) return ''
  const rel = matchPath(raw)
  for (const folder of ['Data/', 'Data/MapChip/']) {
    for (const suffix of image.test(rel) ? [''] : ['.png', '.bmp', '.jpg', '.jpeg', '.webp']) {
      const path = folder + rel + suffix
      if (isTexture(path) && vfs.has(path)) return path
    }
  }
  return ''
}

function setsFrom(source: Buffer, vfs: WolfVfs, warn: Warn) {
  const bytes = basicBytes(source, 'tiles')
  const r = new Reader(bytes, 10, bytes[6] === 0x55)
  const version = r.byte()
  const slots = version === 0xd1 ? 15 : 31
  if (version < 0xd1 || version > 0xd3)
    warn('未知 TileSetData.dat 版本 ' + version + '，尝试按 31 个自动图块槽位读取')
  const count = r.count(10000)
  const sets: TileSet[] = []
  const path = () => {
    const raw = r.string((name) => !!texture(vfs, name))
    return texture(vfs, raw) || raw
  }
  for (let i = 0; i < count; i++) {
    try {
      const name = r.string(),
        base = path()
      // D1 contains 15 slots; D2/D3 contain 31. Preserve intentionally empty slots.
      const auto = Array.from({ length: slots }, path)
      r.expect(0xff)
      r.take(r.count(1_000_000))
      r.expect(0xff)
      const flagCount = r.count(1_000_000)
      const offset = r.take(4 * flagCount)
      const flags = bytes.subarray(offset, r.pos)
      sets.push({ name, base, auto, flags })
    } catch (err) {
      warn(`TileSetData.dat 图块集 #${i} 异常：${explain(err)}，保留此前可读图块集`)
      return sets
    }
  }
  if (!r.left || r.byte() !== 0xcf) warn('TileSetData.dat 尾标异常')
  return sets
}

async function inferSize(vfs: WolfVfs, sets: TileSet[], warn: Warn) {
  const tried = new Set<string>()
  for (const set of sets) {
    for (const [i, ref] of [set.base, ...set.auto].entries()) {
      if (!ref || tried.has(ref) || !isTexture(ref) || !vfs.has(ref)) continue
      tried.add(ref)
      try {
        const data = await vfs.read(ref)
        if (data.length >= 24 && data.readUInt32BE(0) === 0x89504e47) {
          const size = i === 0 ? data.readUInt32BE(16) / 8 : data.readUInt32BE(20) / 5
          if (sizeOptions.has(size)) {
            warn(`未读到 Game.dat 格尺寸，按 ${ref} 推断为 ${size} px`)
            return size
          }
        }
      } catch (err) {
        warn(ref + ' 尺寸读取失败：' + explain(err))
      }
      if (tried.size >= 8) break
    }
    if (tried.size >= 8) break
  }
  warn('无法确定 WOLF 图块尺寸，使用 32 px')
  return 32
}

// The first SysDatabase table is indexed by the native map ID. Rows store
// integer fields first and string fields second, regardless of display order.
function mapPaths(bytes: Buffer, vfs: WolfVfs) {
  header(bytes)
  const r = new Reader(bytes, 11, bytes[6] === 0x55)
  if (!r.count(10000) || r.int() !== -2) r.error('系统数据库缺少地图表')
  r.take(4)
  const fields = r.count(2048)
  let ints = 0
  for (let i = 0; i < fields; i++) if (r.int() < 2000) ints++
  const rows = r.count(10000)
  const paths = new Map<string, number>()
  for (let id = 0; id < rows; id++) {
    r.take(4 * ints)
    for (let i = ints; i < fields; i++) {
      const value = r.string((s) => vfs.has('Data/' + matchPath(s)))
      if (/\.mps$/i.test(value)) {
        const file = key('Data/' + matchPath(value))
        if (!paths.has(file)) paths.set(file, id)
      }
    }
  }
  return paths
}

function mapNames(bytes: Buffer, utf8: boolean) {
  const r = new Reader(bytes, 0, utf8)
  if (!r.count(10000)) return []
  r.string()
  const fields = r.count(2048)
  for (let i = 0; i < fields; i++) r.string()
  return Array.from({ length: r.count(10000) }, () => r.string())
}

function tree(bytes: Buffer) {
  const r = new Reader(bytes, 10)
  r.expect(0x90)
  const rows = r.count(10000)
  const parents = new Map<number, number>()
  for (let i = 0; i < rows; i++) {
    const parent = r.int(),
      id = r.int()
    if (id >= 0 && parent >= 0 && parent !== id) parents.set(id, parent)
  }
  return parents
}

async function directory(vfs: WolfVfs, files: string[], warn: Warn) {
  const dat = [...basic('SysDatabase.dat'), ...basic('SystemDatabase.dat')]
  let utf8 = false
  const native = await optional(
    vfs,
    dat,
    (b) => {
      utf8 = b[6] === 0x55
      return mapPaths(b, vfs)
    },
    warn,
  )
  const names = native
    ? await optional(
        vfs,
        dat.map((p) => p.replace(/\.dat$/, '.project')),
        (b) => mapNames(b, utf8),
        warn,
      )
    : undefined
  const parents = await optional(vfs, basic('MapTree.dat'), tree, warn)
  const ids = new Map<number, number>(),
    byPath = new Map<string, number>()
  const sorted = [...files].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
  // Prefer database IDs over numbers in a filename. Map 0 must also be
  // addressable in the positive-ID IR, so give it a free ID after the others.
  for (const file of sorted) {
    const id = native?.get(key(file))
    if (id !== undefined) {
      byPath.set(file, id)
      ids.set(id, id)
    }
  }
  for (const file of sorted) {
    if (byPath.has(file)) continue
    const match = /^(?:map)?(\d{1,5})(?=$|[. _-])/i.exec(posix.parse(file).name)
    if (!match || ids.has(Number(match[1]))) continue
    byPath.set(file, Number(match[1]))
    ids.set(Number(match[1]), Number(match[1]))
  }
  let next = 1
  const allocate = () => {
    while (ids.has(next)) next++
    return next++
  }
  if (ids.has(0)) ids.set(0, allocate())
  if (!native && files.length)
    warn('缺少 SysDatabase.dat 地图表，优先按文件编号匹配传送，未编号地图仅按文件名排列')
  const maps = new Map<number, Entry>()
  for (const file of sorted) {
    const raw = byPath.get(file)
    const id = raw === undefined ? allocate() : ids.get(raw)!
    const parent = raw === undefined ? undefined : parents?.get(raw)
    const parentId = parent === undefined ? 0 : (ids.get(parent) ?? 0)
    const name = (raw === undefined ? '' : names?.[raw]?.trim()) || posix.parse(file).name
    maps.set(id, { id, name, parentId, file })
  }
  return { maps, ids }
}

export async function catalog(vfs: WolfVfs, files: string[]) {
  const warnings = [...vfs.warnings]
  const warn = (message: string) => {
    if (warnings.length < 100) warnings.push(message.slice(0, 512))
  }
  const info = await optional(vfs, basic('Game.dat'), gameInfo, warn)
  const sets = (await optional(vfs, basic('TileSetData.dat'), (b) => setsFrom(b, vfs, warn), warn)) ?? []
  if (!sets.length) warn('缺失可用的 TileSetData.dat，图块降级为占位符')
  const size = info?.size ?? (await inferSize(vfs, sets, warn))
  return { vfs, sets, size, warnings, title: info?.title ?? '', ...(await directory(vfs, files, warn)) }
}
