import type { AssetDecoder } from '@urm/core'
import { exists, listDirectories, listFiles, readBytes } from '@urm/core/node'

const signature = [0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]
const wrapper = [0x52, 0x50, 0x47, 0x4d, 0x56, 0, 0, 0, 0, 3, 1, 0, 0, 0, 0, 0]
const png = (data: Uint8Array) => signature.every((byte, i) => data[i] === byte)

export class RpgMakerDecoder implements AssetDecoder {
  decode(input: Uint8Array, key: string): Uint8Array {
    if (png(input)) return input
    if (input.length < 32 || !wrapper.every((byte, i) => input[i] === byte)) {
      throw new Error('图块不是 PNG，或 MV/MZ 加密头异常')
    }
    if (!/^[0-9a-f]{32}$/i.test(key)) throw new Error('System.json 中的 encryptionKey 缺失或格式错误')
    // Buffer.slice would alias the original bytes. XOR only our private copy.
    const output = Uint8Array.from(input.subarray(16))
    for (let i = 0; i < 16; i++) output[i] ^= parseInt(key.slice(2 * i, 2 * i + 2), 16)
    if (!png(output)) throw new Error('解密后的 PNG 头无效，请核对游戏的 encryptionKey 或加密方式')
    return output
  }
}

const slots = ['A1', 'A2', 'A3', 'A4', 'A5', 'B', 'C', 'D', 'E']
const extensions = ['.png', '.rpgmvp', '.png_']
const suffix = /\.(?:png_?|rpgmvp)$/i
const isLocal = (path: string) =>
  !/[:\x00-\x1f]/.test(path) && path.split('/').every((part) => !!part && !/^[. ]+$/.test(part))
const key = (name: string) => name.normalize('NFC').toLowerCase()

export async function imageFolders(root: string, prefix: string, warn: (message: string) => void) {
  const top = await listDirectories(root, prefix || '.').catch(() => [])
  const img = prefix + (top.find((dir) => key(dir) === 'img') ?? 'img')
  const dirs = await listDirectories(root, img).catch(() => [])
  async function folder(kind: 'tilesets' | 'characters' | 'parallaxes') {
    const sub = dirs.find((dir) => key(dir) === kind)
    const directory = img + '/' + (sub ?? kind) + '/'
    const names = sub ? await listFiles(root, directory, true).catch(() => undefined) : undefined
    if (!names && kind === 'tilesets') warn('无法读取图块目录 ' + directory + '，使用占位符')
    const files = new Map((names ?? []).filter((file) => suffix.test(file)).map((file) => [key(file), file]))
    return { directory, files, present: !!sub }
  }
  const [tilesets, characters, parallaxes] = await Promise.all([
    folder('tilesets'),
    folder('characters'),
    folder('parallaxes'),
  ])
  return { tilesets, characters, parallaxes }
}

export function imageRef(directory: string, files: Map<string, string>, name: string) {
  const requested = name.replace(/\\/g, '/')
  if (!isLocal(requested)) return
  const exact = files.get(key(requested))
  if (exact) return directory + exact
  const base = requested.replace(suffix, '')
  if (!isLocal(base)) return
  for (const extension of extensions) {
    const file = files.get(key(base) + extension)
    if (file) return directory + file
  }
}

export function resolveSheets(
  directory: string,
  files: Map<string, string>,
  names: unknown[],
  warn: (message: string) => void,
) {
  const cache = new Map<number, string | undefined>()
  return (index: number) => {
    if (cache.has(index)) return cache.get(index)
    const name = names[index]
    const base = typeof name === 'string' ? name.replace(/\\/g, '/').replace(suffix, '') : ''
    if (!isLocal(base)) {
      warn('图块集 ' + slots[index] + ' 未指定或路径无效，使用占位符')
      cache.set(index, undefined)
      return undefined
    }
    const ref = imageRef(directory, files, String(name))
    if (!ref) warn('缺失图块文件 ' + directory + base + '，使用占位符')
    cache.set(index, ref)
    return ref
  }
}

export async function loadSheet(
  gameDir: string,
  assetRef: string,
  encryptionKey: string,
  decoder: AssetDecoder,
  images?: Awaited<ReturnType<typeof imageFolders>>,
) {
  const path = assetRef.replace(/\\/g, '/')
  if (
    !/^(?:www\/)?img\/(?:tilesets|characters|parallaxes)\//i.test(path) ||
    !suffix.test(path) ||
    !isLocal(path)
  ) {
    throw new Error('无效的图块文件引用')
  }
  if (images) {
    for (const { directory, files } of Object.values(images)) {
      if (!key(path).startsWith(key(directory))) continue
      const ref = imageRef(directory, files, path.slice(directory.length))
      if (ref) return decoder.decode(await readBytes(gameDir, ref), encryptionKey)
    }
  }
  const candidates = new Set([path, ...extensions.map((ext) => path.replace(suffix, ext))])
  for (const file of candidates) {
    if (await exists(gameDir, file)) return decoder.decode(await readBytes(gameDir, file), encryptionKey)
  }
  throw new Error('缺失图块文件 ' + path)
}
