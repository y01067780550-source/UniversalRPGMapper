import { createCanvas } from '@napi-rs/canvas'
import { mkdir, realpath, rename, unlink, writeFile, stat } from 'node:fs/promises'
import { createWriteStream } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { createDeflate, crc32 } from 'node:zlib'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import path from 'node:path'
import type { UnifiedMap } from '@urm/core'
import { inside, type ProjectSession } from '@urm/core/node'
import { MapRenderer } from './atlasRaster.js'

export interface ExportOptions {
  scale?: number
  time?: number
  ir?: boolean
  map?: number
  sprites?: boolean
}
async function outputDirectory(root: string, target: string) {
  const dir = path.resolve(target)
  const refuse = () => {
    throw new Error('只读保护：请将导出目录放在游戏目录以外')
  }
  if (inside(root, dir)) refuse()
  // Resolve existing ancestors before mkdir. A Windows junction may otherwise lead back into the source.
  let ancestor = dir
  for (;;) {
    try {
      await stat(ancestor)
      break
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || ancestor === path.dirname(ancestor)) throw error
      ancestor = path.dirname(ancestor)
    }
  }
  if (inside(root, path.resolve(await realpath(ancestor), path.relative(ancestor, dir)))) refuse()
  await mkdir(dir, { recursive: true })
  const resolved = await realpath(dir)
  if (inside(root, resolved)) refuse()
  return resolved
}

async function atomic(file: string, write: (temp: string) => Promise<void>) {
  const temp = file + '.' + randomUUID() + '.tmp'
  try {
    await write(temp)
    await rename(temp, file)
  } finally {
    await unlink(temp).catch(() => {})
  }
}
const json = (file: string, value: unknown, pretty = false) =>
  atomic(file, (temp) =>
    writeFile(temp, JSON.stringify(value, null, pretty ? 2 : undefined) + '\n', { flag: 'wx' }),
  )

function chunk(name: string, data: Buffer) {
  const result = Buffer.allocUnsafe(12 + data.length)
  result.writeUInt32BE(data.length, 0)
  result.write(name, 4, 4, 'ascii')
  data.copy(result, 8)
  result.writeUInt32BE(crc32(result.subarray(4, -4)), result.length - 4)
  return result
}

// A single PNG, rendered in horizontal bands. Peak canvas storage does not grow with map height.
async function* png(
  map: UnifiedMap,
  renderer: MapRenderer,
  scale: number,
  time: number,
  sprites: boolean,
  issues: Set<string>,
) {
  const w = map.width * map.tileWidth * scale,
    h = map.height * map.tileHeight * scale
  if (w > 32767 || h > 2147483647) throw new Error('PNG 尺寸超出支持范围（最大宽度 32767 px）')
  const header = Buffer.alloc(13)
  header.writeUInt32BE(w, 0)
  header.writeUInt32BE(h, 4)
  header[8] = 8
  header[9] = 6
  yield Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  yield chunk('IHDR', header)
  const band = Math.min(h, Math.max(1, Math.min(1024, Math.floor(4194304 / w))))
  async function* rows() {
    const canvas = createCanvas(w, band)
    const ctx = canvas.getContext('2d')
    for (let y = 0; y < h; y += band) {
      const rows = Math.min(h - y, band)
      ctx.clearRect(0, 0, w, band)
      ctx.save()
      ctx.setTransform(scale, 0, 0, scale, 0, -y)
      const viewport = { x: 0, y: y / scale, width: w / scale, height: rows / scale }
      await renderer.draw(ctx, map, viewport, time, sprites, issues)
      ctx.restore()
      const data = ctx.getImageData(0, 0, w, rows).data
      const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength)
      const scan = Buffer.alloc((w * 4 + 1) * rows)
      for (let row = 0; row < rows; row++)
        bytes.copy(scan, (w * 4 + 1) * row + 1, row * w * 4, (row + 1) * w * 4)
      yield scan
    }
  }
  const stream = Readable.from(rows(), { objectMode: false })
  const deflate = createDeflate({ level: 6 })
  stream.on('error', (error) => deflate.destroy(error))
  try {
    for await (const data of stream.pipe(deflate)) yield chunk('IDAT', data)
  } finally {
    stream.destroy()
  }
  yield chunk('IEND', Buffer.alloc(0))
}

export async function exportMaps(session: ProjectSession, target: string, options: ExportOptions = {}) {
  const { scale = 1, time = 0, ir = false, map: id, sprites = true } = options
  if (!Number.isInteger(scale) || scale < 1 || scale > 4) throw new Error('--scale 需为 1 至 4 的整数')
  if (!Number.isFinite(time) || time < 0) throw new Error('--time 需为非负毫秒数')
  if (id !== undefined && !session.project.maps.some((info) => info.id === id))
    throw new Error('指定的地图不存在')
  const dir = await outputDirectory(session.root, target)
  const renderer = new MapRenderer(session)
  // IR needs incoming landings, including those from later or unexported
  // maps. PNG-only jobs can still stream the project in a single pass.
  if (ir && !session.project.transfers.length) await session.scan()
  const files: string[] = []
  const project = await session.scan(async (map) => {
    if (id !== undefined && map.id !== id) return
    const base = path.join(dir, 'Map' + String(map.id).padStart(3, '0'))
    const issues = new Set(map.warnings)
    await atomic(base + '.png', async (temp) => {
      await pipeline(
        Readable.from(png(map, renderer, scale, time, sprites, issues)),
        createWriteStream(temp, { flags: 'wx' }),
      )
    })
    map.warnings = [...issues]
    if (ir) await json(base + '.json', map)
    files.push(base + '.png')
  })
  await json(path.join(dir, 'world_graph.json'), project, true)
  return { project, files }
}
