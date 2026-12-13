import { crc32 } from 'node:zlib'
import { PARALLAX_LIMITS, type MapParallax } from '@urm/core'

type Size = { width: number; height: number }
type SizeProbe = (bytes: Buffer) => Size | undefined
type Read = (ref: string) => Promise<Uint8Array>
type Warn = (message: string) => void
const pngSignature = Buffer.from('89504e470d0a1a0a', 'hex')

// The image decoder can display a partially truncated PNG. Do not treat such
// an image as a valid background when deciding whether the map is playable.
function pngSize(bytes: Buffer): Size {
  if (bytes.length < 33 || bytes.readUInt32BE(8) !== 13 || bytes.toString('latin1', 12, 16) !== 'IHDR')
    throw new Error('PNG 文件头无效')
  let data = false
  for (let at = 8; at + 12 <= bytes.length;) {
    const length = bytes.readUInt32BE(at)
    const end = at + 8 + length
    if (end + 4 > bytes.length) break
    const type = bytes.toString('latin1', at + 4, at + 8)
    if (crc32(bytes.subarray(at + 4, end)) !== bytes.readUInt32BE(end)) throw new Error('PNG 数据校验失败')
    if (type === 'IDAT' && length) data = true
    if (type === 'IEND' && !length && data)
      return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
    at = end + 4
  }
  throw new Error('PNG 数据截断')
}

async function validate(source: Uint8Array, probe?: SizeProbe) {
  if (source.byteLength > PARALLAX_LIMITS.maxBytes) throw new Error('远景图文件超过 96 MiB')
  const bytes = Buffer.from(source.buffer, source.byteOffset, source.byteLength)
  const size = bytes.subarray(0, 8).equals(pngSignature) ? pngSize(bytes) : probe?.(bytes)
  if (!size || !size.width || !size.height) throw new Error('远景图格式或尺寸无效')
  if (Math.max(size.width, size.height) > PARALLAX_LIMITS.maxSide)
    throw new Error('远景图单边超过 ' + PARALLAX_LIMITS.maxSide + ' 像素')
  if (size.width * size.height > PARALLAX_LIMITS.maxPixels)
    throw new Error('远景图总像素超过 ' + PARALLAX_LIMITS.maxPixels)
  const { loadImage } = await import('@napi-rs/canvas')
  const image = await loadImage(bytes)
  if (!image.width || !image.height) throw new Error('图像解码失败')
}

// One validation per distinct texture in a project. The promise retains only
// the result, never an image, archive stream, or decrypted graphics bytes.
export class ParallaxAssets {
  private readonly checks = new Map<string, Promise<void>>()

  async resolve(
    assetRef: string,
    name: string,
    loopX: unknown,
    loopY: unknown,
    show: unknown,
    read: Read,
    warn: Warn,
    probe?: SizeProbe,
  ): Promise<MapParallax | undefined> {
    let check = this.checks.get(assetRef)
    if (!check) {
      check = read(assetRef).then((bytes) => validate(bytes, probe))
      this.checks.set(assetRef, check)
    }
    try {
      await check
      return {
        assetRef,
        zeroOrigin: name.startsWith('!'),
        loopX: loopX === true,
        loopY: loopY === true,
        ...(typeof show === 'boolean' ? { showInEditor: show } : {}),
      }
    } catch (err) {
      warn(
        '远景图 ' + assetRef + ' 不可用，使用默认底色：' + (err instanceof Error ? err.message : String(err)),
      )
    }
  }
}
