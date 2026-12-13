import { isUtf8 } from 'node:buffer'
import { crc32 } from 'node:zlib'
import { withReadOnlyFile } from '@urm/core/node'
import { unpackHuffman, unpackLz } from './dxCompression.js'

// DxLib's DARC_HEAD, DARC_FILEHEAD and DARC_DIRECTORY layouts.
// https://github.com/Sinflower/WolfDec/tree/master/src/WolfDec/3rdParty
// Only fixed, published engine defaults are supported. No game-specific
// keys, executable inspection, key extraction or custom-password fallback.
const hex = (s: string) => Buffer.from(s, 'hex')
// v3–v6 constants after DxLib's fixed 12-byte transform (Wolf 2.01,
// 2.10 and 2.20, then the legacy library default for unspecified keys).
const legacy = [
  hex('f0356b1cfb9bed1d0370e32d'),
  hex('b39da084d737531ff1081880'),
  hex('c705ca7d8de3def1d90c85f4'),
  hex('55aa2055550655aa55d57c66'),
]
// v8 header flags distinguish an unkeyed archive. Otherwise, standard
// version presets (2.281, 3.10, 3.173) and the library's own default.
// https://github.com/Sinflower/WolfDec/blob/master/src/WolfDec/main.cpp
const modern = [
  Buffer.from('WLFRPrO!p(;s5((8P@((UFWlu$#5(='),
  hex('0f53e13e8eb54191521655ae34c98f79592f596b95199b1b359a2fdec97c1296c314b50f53e13e8e'),
  hex('31f90136a3e38d3c7bc37d25ad6328191bf78e6cc4e5e27682ea4fed61dae0445bb6463b06d5ceb67858d07c82'),
  Buffer.from('DXBDXARC'),
]
const MAX_INDEX = 32 * 1024 * 1024
const MAX_ASSET = 128 * 1024 * 1024
const MAX_ENTRIES = 100_000
const MAX_PATH = 4096
const codepages: Record<number, string> = {
  932: 'shift-jis',
  936: 'gbk',
  949: 'euc-kr',
  950: 'big5',
  1200: 'utf-16le',
  1201: 'utf-16be',
  1252: 'windows-1252',
  32764: 'iso-8859-15',
  32765: 'ascii',
  65001: 'utf-8',
}
export type DxEntry = {
  path: string
  offset: number
  size: number
  bytes: number
  packed: number
  huff: number
  middle: number
  xorAt: number
  key?: Buffer
}
type Header = {
  version: number
  base: number
  indexAt: number
  indexSize: number
  fileAt: number
  dirAt: number
  step: number
  codec: string
  compressed: boolean
  huffBytes: number
  presets: (Buffer | undefined)[]
}

function v8Key(raw: Buffer): Buffer {
  const key = Buffer.alloc(7)
  key.writeUInt32LE(crc32(raw.filter((_, i) => !(i & 1))))
  key.writeUIntLE(crc32(raw.filter((_, i) => !!(i & 1))) & 0xffffff, 4, 3)
  return key
}
function xor(buffer: Buffer, key?: Buffer, start = 0) {
  if (key) for (let i = 0; i < buffer.length; i++) buffer[i] ^= key[(i + start) % key.length]
  return buffer
}
function uint(buffer: Buffer, offset: number, width: number, allowNone = false) {
  if (width === 4) {
    const value = buffer.readUInt32LE(offset)
    return allowNone && value === 0xffffffff ? -1 : value
  }
  const value = buffer.readBigUInt64LE(offset)
  if (allowNone && value === 0xffffffffffffffffn) return -1
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('DXArchive 64 位偏移越界')
  return Number(value)
}

function parseHeader(raw: Buffer, size: number): Header {
  if (raw.length < 24) throw new Error('DXArchive 文件头截断')
  let key: Buffer | undefined
  if (raw.readUInt16LE() !== 0x5844) {
    key = legacy.find((k) => (raw.readUInt16LE() ^ k.readUInt16LE()) === 0x5844)
    if (!key) throw new Error('非标准 DXArchive 文件头')
    xor(raw, key)
  }
  const version = raw.readUInt16LE(2)
  const sizes: Record<number, number> = { 3: 24, 4: 28, 5: 28, 6: 48, 8: 64 }
  const minSize = version === 8 && key ? 0 : sizes[version]
  if (!minSize || raw.length < minSize) throw new Error('不支持的 DXArchive 版本或头部截断')
  const step = version <= 5 ? 4 : 8
  const flags = version === 8 ? raw.readUInt32LE(44) : 0
  const base = uint(raw, 8, step)
  const indexAt = uint(raw, 8 + step, step)
  const indexSize = raw.readUInt32LE(4)
  const fileAt = uint(raw, 8 + 2 * step, step)
  const dirAt = uint(raw, 8 + 3 * step, step)
  const codec = version === 3 ? 'shift-jis' : (codepages[raw.readUInt32LE(8 + 4 * step)] ?? 'shift-jis')
  if (
    base < minSize ||
    base > indexAt ||
    indexAt >= size ||
    size - indexAt > MAX_INDEX ||
    indexSize > MAX_INDEX ||
    fileAt > dirAt ||
    dirAt + step * 4 > indexSize
  )
    throw new Error('DXArchive 索引越界或超过 32 MiB')
  return {
    version,
    base,
    indexAt,
    indexSize,
    fileAt,
    dirAt,
    step,
    codec,
    compressed: version === 8 && !(flags & 2),
    huffBytes: version === 8 && raw[48] !== 255 ? raw[48] * 1024 : Infinity,
    presets: version === 8 && !(flags & 1) ? modern : [key],
  }
}

function parseIndex(h: Header, index: Buffer, preset?: Buffer) {
  const { fileAt, dirAt, step, codec, version } = h
  const recordSize = version === 8 ? 72 : version === 6 ? 64 : 44
  const unit = codec.startsWith('utf-16') ? 2 : 1
  const decoder = new TextDecoder(codec, { fatal: true })
  const read = (at: number, optional = false) => uint(index, at, step, optional)
  const entries: DxEntry[] = []
  const issues = new Set<string>()
  const seen = new Set<number>()
  let total = 0,
    names = 0
  function string(at: number, length: number) {
    let i = at
    while (i < at + length && (index[i] || (unit === 2 && index[i + 1]))) i += unit
    if (i === at + length) throw new Error('DXArchive 文件名缺少终止符')
    return index.subarray(at, i)
  }
  function visit(dir: number, path: string, ancestors: Buffer[]) {
    if (ancestors.length > 32 || seen.has(dir) || dir > index.length - dirAt - 4 * step)
      throw new Error('DXArchive 目录循环、过深或越界')
    seen.add(dir)
    const count = read(dirAt + dir + 2 * step)
    const start = read(dirAt + dir + 3 * step)
    total += count
    if (total > MAX_ENTRIES || start > dirAt - fileAt - count * recordSize)
      throw new Error('DXArchive 文件表越界或条目过多')
    for (let i = 0; i < count; i++) {
      const at = fileAt + start + i * recordSize
      const nameAt = read(at)
      if (nameAt > fileAt - 4) throw new Error('DXArchive 文件名偏移越界')
      const len = index.readUInt16LE(nameAt) * 4
      if (!len || len > MAX_PATH || nameAt + 4 + 2 * len > fileAt) throw new Error('DXArchive 文件名长度无效')
      const upper = string(nameAt + 4, len)
      const original = string(nameAt + 4 + len, len)
      let name: string
      try {
        name = decoder.decode(original)
      } catch {
        // DX3 has no code-page field. A package made on a different
        // Windows locale may contain UTF-8 instead of Japanese bytes.
        if (version === 3 && isUtf8(original)) {
          name = original.toString('utf8')
          issues.add('DX3 文件名含非 Shift-JIS 字节，已按 UTF-8 读取')
        } else {
          issues.add('跳过无法解码的文件名')
          continue
        }
      }
      if (name.includes('\uFFFD')) issues.add('归档文件名已含替换字符，部分资源可能无法按原名匹配')
      if (
        !name ||
        /^[. ]+$/.test(name) ||
        /[\/\\:\x00-\x1f]/.test(name) ||
        path.length + name.length > MAX_PATH
      ) {
        issues.add('跳过不安全的归档路径')
        continue
      }
      const full = path + name
      names += full.length
      if (names > MAX_INDEX) throw new Error('DXArchive 路径总长超限')
      // Two integer fields and three 64-bit timestamps precede DataAddress.
      const address = at + step * 2 + 24
      const offset = read(address)
      if (read(at + step) & 16) {
        visit(offset, full + '/', [upper, ...ancestors])
        continue
      }
      const size = read(address + step)
      const packed = read(address + 2 * step, true)
      const huff = version === 8 ? read(address + 3 * step, true) : -1
      const intermediate = packed < 0 ? size : packed
      const middle = huff < 0 ? 0 : Math.max(0, intermediate - 2 * h.huffBytes)
      const bytes = huff < 0 ? intermediate : huff + middle
      if (Math.max(size, bytes, intermediate) > MAX_ASSET) {
        issues.add('跳过大于 128 MiB 的归档成员')
        continue
      }
      if (offset > h.indexAt - h.base - bytes) throw new Error('DXArchive 文件数据越界')
      let key = preset
      if (version === 8 && preset) {
        // DxLib stores an uppercase byte string for this purpose, preserving
        // multibyte code-page data. Ancestors are ordered nearest first.
        const raw = Buffer.concat([preset, upper, ...ancestors])
        if (raw.length >= 2040) {
          issues.add('跳过超过 DXArchive 密钥长度上限的路径')
          continue
        }
        key = v8Key(raw)
      }
      // DX3/4 use the physical byte position. DX5+ reset the stream at the
      // start of the index and use the unpacked length for each member.
      const xorAt = version < 5 ? h.base + offset : size
      entries.push({ path: full, offset: h.base + offset, size, bytes, packed, huff, middle, key, xorAt })
    }
  }
  visit(0, '', [])
  return { entries, issues, version, encrypted: !!preset }
}

export async function indexDxArchive(root: string, archive: string) {
  return withReadOnlyFile(root, archive, async (size, read) => {
    const h = parseHeader(await read(0, Math.min(64, size)), size)
    const length = h.compressed ? size - h.indexAt : h.indexSize
    const source = await read(h.indexAt, length)
    for (const preset of h.presets) {
      const key = preset && h.version === 8 ? v8Key(preset) : preset
      const raw = key ? xor(Buffer.from(source), key, h.version < 5 ? h.indexAt : 0) : source
      try {
        const index = h.compressed ? unpackLz(unpackHuffman(raw, MAX_INDEX), h.indexSize) : raw
        return parseIndex(h, index, preset)
      } catch (error) {
        if (h.presets.length === 1) throw error
      }
    }
    throw new Error('DXArchive 标准版本索引校验失败')
  })
}

export async function readDxEntry(root: string, archive: string, e: DxEntry): Promise<Buffer> {
  const raw = await withReadOnlyFile(root, archive, (_, read) => read(e.offset, e.bytes))
  xor(raw, e.key, e.xorAt)
  let data = raw
  if (e.huff >= 0) {
    const expected = (e.packed < 0 ? e.size : e.packed) - e.middle
    const ends = unpackHuffman(raw.subarray(0, e.huff), MAX_ASSET, expected)
    data = e.middle
      ? Buffer.concat([ends.subarray(0, expected / 2), raw.subarray(e.huff), ends.subarray(expected / 2)])
      : ends
  }
  return e.packed < 0 ? data : unpackLz(data, e.size)
}
