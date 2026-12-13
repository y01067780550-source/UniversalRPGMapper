import type { RgssVfs } from './rgssArchive.js'

const extensions = ['png', 'jpg', 'jpeg', 'bmp', 'gif', 'webp']
const image = /\.(png|jpe?g|bmp|gif|webp)$/i
const safe = (s: string) =>
  !/[:\x00-\x1f]/.test(s) && s.split('/').every((part) => part && !/^\.+ *$/.test(part))
type Warn = (message: string) => void
const key = (s: string) => s.normalize('NFC').toLowerCase()

// Only inspect a bounded prefix of the header. Never search compressed pixels for markers.
const maxHeader = 1024 * 1024
const maxSegments = 512

function jpegSize(bytes: Buffer) {
  const end = Math.min(bytes.length, maxHeader)
  let pos = 2
  for (let i = 0; i < maxSegments && pos < end; i++) {
    if (bytes[pos] !== 0xff) return
    while (pos < end && bytes[pos] === 0xff) pos++
    if (pos >= end) return
    const marker = bytes[pos++]
    if (!marker || marker === 0xda || marker === 0xd9) return
    if (marker === 1 || (marker >= 0xd0 && marker <= 0xd7)) continue
    if (pos + 2 > end) return
    const length = bytes.readUInt16BE(pos)
    if (length < 2 || pos + length > end) return
    // SOF markers include baseline, progressive and lossless JPEG. C4, C8 and CC are not SOFs.
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (length < 11 || !bytes[pos + 7] || length !== 8 + 3 * bytes[pos + 7]) return
      return { width: bytes.readUInt16BE(pos + 5), height: bytes.readUInt16BE(pos + 3) }
    }
    pos += length
  }
}

function webpSize(bytes: Buffer) {
  const end = bytes.readUInt32LE(4) + 8
  if (end > bytes.length) return
  let pos = 12
  for (let i = 0; i < maxSegments && pos + 8 <= Math.min(end, maxHeader); i++) {
    const tag = bytes.toString('latin1', pos, pos + 4)
    const length = bytes.readUInt32LE(pos + 4)
    pos += 8
    if (length > end - pos || pos + Math.min(length, 10) > maxHeader) return
    if (tag === 'VP8X' && length >= 10)
      return { width: bytes.readUIntLE(pos + 4, 3) + 1, height: bytes.readUIntLE(pos + 7, 3) + 1 }
    if (tag === 'VP8L' && length >= 5 && bytes[pos] === 0x2f) {
      const fields = bytes.readUInt32LE(pos + 1)
      return { width: (fields & 0x3fff) + 1, height: ((fields >>> 14) & 0x3fff) + 1 }
    }
    if (tag === 'VP8 ' && length >= 10 && bytes.readUIntBE(pos + 3, 3) === 0x9d012a)
      return { width: bytes.readUInt16LE(pos + 6) & 0x3fff, height: bytes.readUInt16LE(pos + 8) & 0x3fff }
    pos += length + (length & 1)
  }
}

export function imageSize(bytes: Buffer) {
  if (bytes.length >= 24 && bytes.readUInt32BE(0) === 0x89504e47)
    return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
  if (bytes.length >= 26 && bytes.toString('ascii', 0, 2) === 'BM')
    return { width: bytes.readUInt32LE(18), height: Math.abs(bytes.readInt32LE(22)) }
  if (bytes.length >= 10 && bytes.toString('ascii', 0, 3) === 'GIF')
    return { width: bytes.readUInt16LE(6), height: bytes.readUInt16LE(8) }
  if (bytes.length >= 2 && bytes.readUInt16BE(0) === 0xffd8) return jpegSize(bytes)
  if (
    bytes.length >= 12 &&
    bytes.toString('latin1', 0, 4) === 'RIFF' &&
    bytes.toString('latin1', 8, 12) === 'WEBP'
  )
    return webpSize(bytes)
}

/** Limit asset references to map textures, even when the archive also contains code and audio. */
export class Graphics {
  private readonly files = new Map<string, string>()
  private readonly sizes = new Map<string, Promise<{ width: number; height: number } | undefined>>()

  constructor(private readonly vfs: RgssVfs) {
    for (const file of vfs.files) {
      if (/^Graphics\/(Tilesets|System|Autotiles|Parallaxes)\//i.test(file) && safe(file) && image.test(file))
        this.files.set(key(file), file)
    }
  }

  resolve(
    folder: 'System' | 'Tilesets' | 'Autotiles' | 'Parallaxes',
    value: unknown,
    slot: string,
    warn: Warn,
  ) {
    const name = typeof value === 'string' ? value.replace(/\\/g, '/') : ''
    if (!safe(name)) {
      warn(
        folder === 'Parallaxes'
          ? '远景图路径无效，使用默认底色'
          : '图块槽位 ' + slot + ' 未指定或路径无效，使用占位符',
      )
      return
    }
    const base = 'Graphics/' + folder + '/' + name
    for (const candidate of image.test(name) ? [base] : extensions.map((ext) => base + '.' + ext)) {
      const file = this.files.get(key(candidate))
      if (file) return file
    }
    warn(
      folder === 'Parallaxes'
        ? `缺失远景图 ${base}，使用默认底色`
        : `缺失图块 ${base}，未安装或未随游戏附带的 RTP 资源将显示占位符`,
    )
  }

  read(ref: string) {
    const file = this.files.get(key(ref.replace(/\\/g, '/')))
    if (!file) throw new Error('无效或不存在的 RGSS 图块引用 ' + ref)
    return this.vfs.read(file)
  }

  // XP sequences share one horizontal strip. Cache only metadata, never the source bytes.
  size(ref: string) {
    let result = this.sizes.get(ref)
    if (!result) {
      result = this.read(ref).then(imageSize)
      this.sizes.set(ref, result)
    }
    return result
  }
}
