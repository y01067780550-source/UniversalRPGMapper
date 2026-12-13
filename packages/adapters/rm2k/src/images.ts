import { crc32, inflateSync } from 'node:zlib'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { listDirectories, listFiles, withReadOnlyFile } from '@urm/core/node'
import { message, type Warn } from './lcf.js'

const width = 480,
  height = 256
const dimensions = (w: number, h: number) => {
  if (w !== width || h !== height) throw new Error('ChipSet 尺寸应为 480×256，实际为 ' + w + '×' + h)
}

// RPG_RT uses palette index zero as transparent. Marking the index in tRNS
// keeps pixels with identical RGB at other indices opaque, even after decoding.
function png(bytes: Buffer) {
  if (
    bytes.toString('hex', 0, 8) !== '89504e470d0a1a0a' ||
    bytes.toString('latin1', 12, 16) !== 'IHDR' ||
    bytes.readUInt32BE(8) !== 13
  )
    throw new Error('PNG 文件头无效')
  dimensions(bytes.readUInt32BE(16), bytes.readUInt32BE(20))
  if (bytes[25] !== 3) return bytes
  let palette = false
  for (let offset = 33; offset + 12 <= bytes.length;) {
    const len = bytes.readUInt32BE(offset)
    const name = bytes.toString('latin1', offset + 4, offset + 8)
    if (len + 12 > bytes.length - offset) throw new Error('PNG 块长度越界')
    if (name === 'PLTE') palette = true
    if (name === 'tRNS' || name === 'IDAT') {
      if (!palette || (name === 'tRNS' && (len < 1 || len > 256))) throw new Error('PNG 调色板无效')
      const alpha = name === 'tRNS' ? Buffer.from(bytes.subarray(offset, offset + 12 + len)) : Buffer.alloc(13)
      alpha.writeUInt32BE(alpha.length - 12, 0)
      alpha.write('tRNS', 4, 'latin1')
      alpha[8] = 0
      alpha.writeUInt32BE(crc32(alpha.subarray(4, -4)), alpha.length - 4)
      return Buffer.concat([
        bytes.subarray(0, offset),
        alpha,
        bytes.subarray(offset + (name === 'tRNS' ? alpha.length : 0)),
      ])
    }
    offset += len + 12
  }
  throw new Error('PNG 调色板或图像数据缺失')
}

function xyz(bytes: Buffer, rgba: Uint8ClampedArray) {
  if (bytes.toString('latin1', 0, 4) !== 'XYZ1') throw new Error('XYZ1 文件头无效')
  dimensions(bytes.readUInt16LE(4), bytes.readUInt16LE(6))
  const size = 768 + width * height
  const raw = inflateSync(bytes.subarray(8), { maxOutputLength: size })
  if (raw.length !== size) throw new Error('XYZ1 调色板或像素索引截断')
  for (let p = 0; p < width * height; p++) {
    const i = raw[768 + p]
    if (!i) continue
    const start = i * 3
    rgba[p * 4] = raw[start]
    rgba[p * 4 + 1] = raw[start + 1]
    rgba[p * 4 + 2] = raw[start + 2]
    rgba[p * 4 + 3] = 255
  }
}

function bmp(bytes: Buffer, rgba: Uint8ClampedArray) {
  if (bytes.length < 54 || bytes.toString('latin1', 0, 2) !== 'BM' || bytes.readUInt32LE(14) < 40)
    throw new Error('BMP 文件头无效')
  const signedHeight = bytes.readInt32LE(22)
  dimensions(bytes.readInt32LE(18), Math.abs(signedHeight))
  const start = bytes.readUInt32LE(10),
    table = 14 + bytes.readUInt32LE(14)
  const bits = bytes.readUInt16LE(28),
    stride = Math.ceil((width * bits) / 32) * 4
  if (bytes.readUInt16LE(26) !== 1 || bytes.readUInt32LE(30) !== 0 || ![1, 4, 8, 24, 32].includes(bits))
    throw new Error('BMP 仅支持无压缩 1/4/8/24/32 位图像')
  const colors = bits <= 8 ? bytes.readUInt32LE(46) || 1 << bits : 0
  if (colors > 256 || table + colors * 4 > start || start + stride * height > bytes.length)
    throw new Error('BMP 调色板或像素数据截断')
  for (let y = 0; y < height; y++) {
    const row = start + (signedHeight > 0 ? height - 1 - y : y) * stride
    for (let x = 0; x < width; x++) {
      let at = row + Math.floor((x * bits) / 8)
      if (bits <= 8) {
        const index = (bytes[at] >> (8 - bits - ((x * bits) % 8))) & ((1 << bits) - 1)
        if (!index) continue
        if (index >= colors) throw new Error('BMP 调色板索引越界')
        at = table + index * 4
      }
      const out = (y * width + x) * 4
      rgba[out] = bytes[at + 2]
      rgba[out + 1] = bytes[at + 1]
      rgba[out + 2] = bytes[at]
      rgba[out + 3] = 255
    }
  }
}

export async function chipImage(bytes: Buffer, file: string) {
  if (/\.png$/i.test(file)) {
    const fixed = png(bytes)
    const image = await loadImage(fixed)
    dimensions(image.width, image.height)
    return fixed
  }
  const canvas = createCanvas(width, height)
  const ctx = canvas.getContext('2d')
  const pixels = ctx.createImageData(width, height)
  if (/\.xyz$/i.test(file)) xyz(bytes, pixels.data)
  else if (/\.bmp$/i.test(file)) bmp(bytes, pixels.data)
  else throw new Error('未知的 ChipSet 图像格式')
  ctx.putImageData(pixels, 0, 0)
  return canvas.toBuffer('image/png')
}

const key = (s: string) => s.normalize('NFC').toLowerCase()
export async function chipsetFiles(root: string, warn: Warn) {
  const files = new Map<string, string>()
  try {
    const dir = (await listDirectories(root)).find((dir) => key(dir) === 'chipset')
    if (dir)
      for (const file of await listFiles(root, dir)) {
        if (/\.(?:png|bmp|xyz)$/i.test(file)) files.set(key(dir + '/' + file), dir + '/' + file)
      }
  } catch (err) {
    warn('无法枚举 ChipSet 目录，使用占位符：' + message(err))
  }
  // Only files enumerated under ChipSet can be requested by the asset API.
  // Keep a few normalized PNGs for repeated requests during scan and export.
  const cache = new Map<string, Promise<Buffer>>()
  async function read(ref: string) {
    const file = files.get(key(ref))
    if (!file) throw new Error('无效的 ChipSet 图块引用')
    let result = cache.get(file)
    if (!result) {
      result = withReadOnlyFile(root, file, async (size, read) => {
        if (size > 4 * 1024 * 1024) throw new Error('ChipSet 超过 4 MiB')
        return chipImage(await read(0, size), file)
      })
      if (cache.size >= 4) cache.delete(cache.keys().next().value!)
      cache.set(file, result)
    }
    return result
  }
  async function resolve(name: string, warn: Warn) {
    if (!name || /[\\/:<>|\x00-\x1f]/.test(name)) {
      warn('ChipSet 文件名缺失或无效，使用占位符')
      return
    }
    const base = 'chipset/' + key(name)
    const options = /\.(?:png|bmp|xyz)$/.test(base) ? [base] : ['.png', '.bmp', '.xyz'].map((ext) => base + ext)
    for (const option of options) {
      const path = files.get(option)
      if (!path) continue
      try {
        await read(path)
        return path
      } catch (err) {
        warn(path + ' 图像读取失败：' + message(err))
      }
    }
    warn('缺失可用的 ChipSet/' + name + '，未随游戏附带的 RTP 资源将显示占位符')
  }
  return { read, resolve }
}
