import { createCanvas, loadImage } from '@napi-rs/canvas'
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256] as const
export const PNG_SIZE = 512

/**
 * Pack PNG-encoded frames into a standard Windows ICO container.
 * Each frame keeps full 32-bit RGBA transparency and lossless PNG compression.
 */
export function encodeIco(frames: ReadonlyArray<{ size: number; png: Buffer }>): Buffer {
  if (!frames.length) throw new Error('ICO 至少需要一个尺寸帧')
  const header = Buffer.alloc(6 + 16 * frames.length)
  header.writeUInt16LE(0, 0) // Reserved
  header.writeUInt16LE(1, 2) // Type: 1 = ICON
  header.writeUInt16LE(frames.length, 4)

  let offset = header.length
  const payloads: Buffer[] = []
  for (let i = 0; i < frames.length; i++) {
    const { size, png } = frames[i]
    if (!Number.isInteger(size) || size < 1 || size > 256) {
      throw new Error(`无效的 ICO 帧尺寸: ${size}`)
    }
    const start = 6 + i * 16
    header[start] = size === 256 ? 0 : size // Width (0 means 256)
    header[start + 1] = size === 256 ? 0 : size // Height (0 means 256)
    header[start + 2] = 0 // Color palette count (0 for PNG/32bpp)
    header[start + 3] = 0 // Reserved
    header.writeUInt16LE(1, start + 4) // Color planes
    header.writeUInt16LE(32, start + 6) // Bits per pixel
    header.writeUInt32LE(png.length, start + 8) // Image byte size
    header.writeUInt32LE(offset, start + 12) // Image byte offset
    offset += png.length
    payloads.push(png)
  }
  return Buffer.concat([header, ...payloads])
}

async function renderSvgToPng(svg: Buffer, size: number): Promise<Buffer> {
  const image = await loadImage(svg)
  const canvas = createCanvas(size, size)
  const ctx = canvas.getContext('2d')
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.clearRect(0, 0, size, size)
  ctx.drawImage(image, 0, 0, size, size)
  return canvas.toBuffer('image/png')
}

export async function generateIcons() {
  const desktopDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  const assetsDir = join(desktopDir, 'assets')
  const viewerPublicDir = resolve(desktopDir, '../viewer/public')

  const svgPath = join(assetsDir, 'icon.svg')
  const icoPath = join(assetsDir, 'icon.ico')
  const pngPath = join(assetsDir, 'icon.png')
  const faviconPath = join(viewerPublicDir, 'favicon.svg')

  const svgBytes = await readFile(svgPath)

  const png512 = await renderSvgToPng(svgBytes, PNG_SIZE)
  await writeFile(pngPath, png512)

  const frames: Array<{ size: number; png: Buffer }> = []
  for (const size of ICO_SIZES) {
    frames.push({ size, png: await renderSvgToPng(svgBytes, size) })
  }
  await writeFile(icoPath, encodeIco(frames))

  await mkdir(viewerPublicDir, { recursive: true })
  await copyFile(svgPath, faviconPath)

  return { svgPath, icoPath, pngPath, faviconPath, sizes: [...ICO_SIZES] }
}

const isEntrypoint = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isEntrypoint) {
  const result = await generateIcons()
  console.log(
    `图标已生成:\n  PNG (${PNG_SIZE}x${PNG_SIZE}): ${result.pngPath}\n  ICO (${result.sizes.join(', ')}): ${result.icoPath}\n  Favicon: ${result.faviconPath}`,
  )
}
