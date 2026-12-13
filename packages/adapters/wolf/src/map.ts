import type { MapEvent, Transfer } from '@urm/core'
import { Reader, explain, expandMapBlock, type Warn } from './binary.js'

function openMap(file: Buffer, warn: Warn) {
  const r = new Reader(file)
  if (file.toString('latin1', 0, 16) !== '\0'.repeat(10) + 'WOLFM\0') r.error('MPS 文件头不正确或被加密')
  r.take(16)
  const encoding = r.int(),
    attributes = r.int(),
    version = r.byte()
  r.utf8 = encoding === 0x55
  if (encoding !== 0 && !r.utf8) warn('未知 MPS 编码 ' + encoding + '，优先按 Shift JIS 解码')
  if (version < 0x64 || version > 0x67) warn('未识别的 MPS 版本 0x' + version.toString(16))
  if (version !== 0x67 && attributes !== 101) return { r, packed: false }
  const size = r.int(),
    packed = r.count(r.left - 4)
  const offset = r.take(packed)
  return { r: new Reader(expandMapBlock(file.subarray(offset, r.pos), size), 0, r.utf8), packed: true }
}

function gridHeader(r: Reader, short: boolean) {
  if (short) r.expect(1)
  else r.string()
  const set = r.int(),
    width = r.count(65535),
    height = r.count(65535),
    count = r.count(100000)
  if (!width || !height || width * height > 4194304) r.error('MPS 尺寸无效或超过 4194304 格')
  const noTiles = r.bytes.readInt32LE(r.take(4)) === -1
  const offset = noTiles ? undefined : r.pos - 4
  if (!noTiles) r.take(width * height * 12 - 4)
  return { width, height, count, set, offset }
}

// Some new 0x67 maps use a single flag instead of the editor memo string.
// A short header with tileset zero also looks like a one-byte empty string.
// Check where the first event (or end marker) actually begins before choosing.
function dimensions(r: Reader, packed: boolean) {
  const start = r.pos
  if (packed && r.bytes[start] === 1) {
    try {
      const short = gridHeader(r, true)
      if (short.count ? r.bytes[r.pos] === 0x6f : !r.left || r.bytes[r.pos] === 0x66) return short
    } catch {
      // Try the normal length-prefixed layout below.
    }
    r.pos = start
  }
  return gridHeader(r, false)
}

function routes(r: Reader) {
  for (let n = r.count(100000); n > 0; n--) {
    r.byte()
    r.take(4 * r.byte())
    r.expect(1)
    r.expect(0)
  }
}

type Command = (code: number, args: number[]) => void
function page(r: Reader, visit: Command) {
  r.expect(0x79)
  r.take(4)
  const graphic = r.string()
  // Graphic settings, page conditions, movement settings, flags, route flags.
  r.take(4 + 37 + 4 + 2)
  routes(r)
  for (let n = r.count(1000000); n > 0; n--) {
    const fields = r.byte()
    if (!fields) r.error('事件指令缺失编号')
    const code = r.int()
    if (code === 130)
      visit(
        code,
        Array.from({ length: fields - 1 }, () => r.int()),
      )
    else {
      if (code === 101) visit(code, [])
      r.take(4 * (fields - 1))
    }
    r.byte() // indentation
    for (let j = r.byte(); j > 0; j--) r.take(r.count(4 * 1024 * 1024))
    const extra = r.byte()
    if (extra === 1) {
      r.take(6)
      routes(r)
    } else if (extra !== 0) r.error('未知的事件指令附加数据')
  }
  const features = r.int()
  r.take(features > 3 ? 4 : 3)
  r.expect(0x7a)
  return graphic
}

function markers(
  r: Reader,
  count: number,
  mapId: number,
  width: number,
  height: number,
  ids: Map<number, number>,
  warn: Warn,
) {
  const events: MapEvent[] = [],
    transfers: Transfer[] = []
  const seen = new Set<string>()
  try {
    for (let index = 0; index < count; index++) {
      r.expect(0x6f)
      if (r.int() !== 12345) r.error('事件头无效')
      const id = r.int(),
        name = r.string().trim() || '事件 #' + id,
        x = r.int(),
        y = r.int()
      const valid = id >= 0 && x >= 0 && y >= 0 && x < width && y < height
      const issue = (text: string) => warn('事件 #' + id + ' ' + text)
      if (!valid) issue('编号无效或坐标越界，已跳过')
      const pages = r.count(10000)
      r.take(4)
      let transfer = false,
        npc = false,
        chest = /chest|宝[箱盒]|寶箱|たからばこ/i.test(name)
      const visit: Command = (code, args) => {
        if (!valid) return
        if (code === 101) {
          npc = true
          return
        }
        const [target, targetX, targetY, destination, options = 0] = args
        // 130 can also reposition an NPC, or restore a saved location.
        if (target === -10001) {
          issue('使用保存位置，无法静态确定传送目标')
          return
        }
        if (target !== -1) return
        transfer = true
        if (
          args.length < 4 ||
          targetX < 0 ||
          targetY < 0 ||
          targetX >= 1000000 ||
          targetY >= 1000000 ||
          destination < -1 ||
          destination >= 1000000 ||
          options & 1
        ) {
          issue('传送使用变量、精密坐标或参数无效，已跳过')
          return
        }
        const targetMapId = destination === -1 ? mapId : ids.get(destination)
        if (!targetMapId) {
          issue('传送目标地图 #' + destination + ' 未找到')
          return
        }
        const signature = [x, y, targetMapId, targetX, targetY].join(',')
        if (seen.has(signature)) return
        seen.add(signature)
        transfers.push({ sourceMapId: mapId, sourceX: x, sourceY: y, targetMapId, targetX, targetY })
      }
      for (let p = 0; p < pages; p++) {
        const graphic = page(r, visit)
        if (/chest|宝箱|寶箱/i.test(graphic)) chest = true
        if (graphic && !/^(?:なし|none)$/i.test(graphic)) npc = true
      }
      r.expect(0x70)
      if (valid)
        events.push({ id, name, x, y, kind: transfer ? 'transfer' : chest ? 'chest' : npc ? 'npc' : 'trigger' })
    }
    if (count || r.left) r.expect(0x66)
    if (r.left) warn('MPS 尾部含扩展数据，已忽略')
  } catch (err) {
    warn('MPS 事件数据异常，保留已读取内容：' + explain(err))
  }
  return { events, transfers }
}

export function readMap(file: Buffer, mapId: number, ids: Map<number, number>, warn: Warn) {
  const { r, packed } = openMap(file, warn)
  const { width, height, count, set, offset } = dimensions(r, packed)
  const marks = markers(r, count, mapId, width, height, ids, warn)
  // Each source plane traverses columns before rows. Convert lazily when
  // composing the three IR layers to avoid a second copy of the cell data.
  const cell = (z: number, x: number, y: number) =>
    offset === undefined ? 100000 : r.bytes.readInt32LE(offset + 4 * ((z * width + x) * height + y))
  return { set, width, height, cell, ...marks }
}
