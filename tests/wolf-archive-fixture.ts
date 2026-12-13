// Independent encoder for tiny in-memory test data. No unpacker code or
// external binaries are used. All paths here are *virtual*, even in tests.
import { crc32 } from 'node:zlib'

interface FileNode {
  name: string
  children: Map<string, FileNode>
  data?: Buffer
}
interface FixtureOptions {
  version?: 3 | 4 | 5 | 6 | 8
  encrypted?: boolean
  compress?: boolean
  huffOnly?: boolean
  huffKB?: number
  seed?: Buffer
}
function lz(data: Buffer) {
  // Use 0xff as escape. Emit short/long runs as distance-one backreferences.
  const result: number[] = []
  for (let i = 0; i < data.length; i++) {
    const byte = data[i]
    result.push(byte)
    if (byte === 255) result.push(byte)
    let extra = 0
    while (extra < 8195 && data[i + extra + 1] === byte) extra++
    if (extra >= 4) {
      const n = extra - 4
      if (n < 32) result.push(255, n * 8, 0)
      else result.push(255, (n % 32) * 8 + 4, n >> 5, 0)
      i += extra
    }
  }
  const header = Buffer.alloc(9)
  header.writeUInt32LE(data.length)
  header.writeUInt32LE(result.length + 9, 4)
  header[8] = 255
  return Buffer.concat([header, Buffer.from(result)])
}
function huffman(data: Buffer) {
  // Generate a real weight table and independent symbol-to-bit codes.
  const weights = Array<number>(256).fill(0)
  for (const byte of data) weights[byte]++
  const queue = weights.map((count, id) => ({
    weight: Math.floor((count * 65535) / data.length),
    symbols: [id],
  }))
  const frequencies = queue.map((node) => node.weight)
  const codes = Array<string>(256).fill('')
  while (queue.length > 1) {
    queue.sort((a, b) => a.weight - b.weight)
    const [a, b] = queue.splice(0, 2)
    for (const s of a.symbols) codes[s] = '0' + codes[s]
    for (const s of b.symbols) codes[s] = '1' + codes[s]
    queue.push({ weight: a.weight + b.weight, symbols: [...a.symbols, ...b.symbols] })
  }
  const body = Buffer.alloc(Math.ceil(data.reduce((n, x) => n + codes[x].length, 0) / 8))
  let pos = 0
  for (const byte of data)
    for (const bit of codes[byte]) {
      if (bit === '1') body[pos >> 3] |= 1 << (pos % 8)
      pos++
    }
  const bits = (value: number, len: number) => value.toString(2).padStart(len, '0')
  const len = data.length.toString(2).length,
    saved = body.length.toString(2).length
  let header = bits(len - 1, 6) + bits(data.length, len) + bits(saved, 6) + bits(body.length, saved + 1)
  for (let n = 0; n < 256; n++) {
    const diff = frequencies[n] - (frequencies[n - 1] ?? 0)
    const pairs = Math.ceil(Math.abs(diff).toString(2).length / 2)
    header += bits(pairs - 1, 3) + (diff < 0 ? '1' : '0') + bits(Math.abs(diff), pairs * 2)
  }
  const prefix = Buffer.alloc(Math.ceil(header.length / 8))
  for (let i = 0; i < prefix.length; i++) prefix[i] = parseInt(header.slice(i * 8, i * 8 + 8).padEnd(8, '0'), 2)
  return Buffer.concat([prefix, body])
}
function legacy(seed: Buffer) {
  const rotate = (n: number, r: number) => (n >>> r) | (n << (8 - r))
  const [a, b, c, d, e, f, g, h, i, j, k, l] = seed
  return Buffer.from([
    ~a,
    rotate(b, 4),
    c ^ 0x8a,
    ~rotate(d, 4),
    ~e,
    f ^ 0xac,
    ~g,
    ~rotate(h, 3),
    rotate(i, 5),
    j ^ 0x7f,
    rotate(k, 4) ^ 0xd6,
    l ^ 0xcc,
  ])
}
function modern(seed: Buffer) {
  const x: number[] = [],
    y: number[] = []
  seed.forEach((b, i) => (i % 2 ? y : x).push(b))
  const pair = Buffer.alloc(8)
  pair.writeUInt32LE(crc32(Buffer.from(x)))
  pair.writeUInt32LE(crc32(Buffer.from(y)), 4)
  return pair.subarray(0, 7)
}
export function wolfArchive(files: Record<string, Buffer>, options: FixtureOptions = {}) {
  const { version = 8, encrypted = true, compress = true, huffKB = 255 } = options
  const seed =
    options.seed ??
    (version === 8
      ? Buffer.from('WLFRPrO!p(;s5((8P@((UFWlu$#5(=')
      : Buffer.from(version <= 5 ? '0f53e13e04371217600f53e1' : '38504028724f21703b733538', 'hex'))
  function encrypt(data: Buffer, pos = 0, path: string[] = []) {
    if (!encrypted) return data
    const key =
      version === 8 ? modern(Buffer.concat([seed, Buffer.from(path.join('').toUpperCase())])) : legacy(seed)
    return Buffer.from(data.map((byte, i) => byte ^ key[(i + pos) % key.length]))
  }
  const root: FileNode = { name: '', children: new Map() }
  for (const [path, data] of Object.entries(files)) {
    let node = root
    for (const name of path.split('/')) {
      if (!node.children.has(name)) node.children.set(name, { name, children: new Map() })
      node = node.children.get(name)!
    }
    node.data = data
  }
  const width = version <= 5 ? 4 : 8,
    record = version <= 5 ? 44 : version === 6 ? 64 : 72
  function write(buf: Buffer, offset: number, value: number) {
    if (width === 4) buf.writeUInt32LE(value >>> 0, offset)
    else buf.writeBigUInt64LE(BigInt.asUintN(64, BigInt(value)), offset)
  }
  const payload: Buffer[] = [],
    names: Buffer[] = [],
    entries: Buffer[] = [Buffer.alloc(record)],
    directories: Buffer[] = []
  let filePos = 0,
    namePos = 0
  function add(node: FileNode, n: number, parent: number, ancestors: string[]) {
    const entry = entries[n]
    const name = Buffer.from(node.name)
    const upper = Buffer.from(node.name.toUpperCase())
    const span = node.name ? Math.ceil((name.length + 1) / 4) * 4 : 0
    const row = Buffer.alloc(4 + 2 * span)
    row.writeUInt16LE(span / 4)
    row.writeUInt16LE(upper.reduce((a, b) => a + b, 0) & 65535, 2)
    upper.copy(row, 4)
    name.copy(row, 4 + span)
    names.push(row)
    write(entry, 0, namePos)
    namePos += row.length
    const path = [node.name, ...ancestors]
    const loc = 2 * width + 24
    write(entry, loc + 2 * width, -1)
    if (version === 8) write(entry, loc + 3 * width, -1)
    if (node.data) {
      write(entry, loc, filePos)
      write(entry, loc + width, node.data.length)
      let bytes = node.data
      if (compress && bytes.length) {
        if (!options.huffOnly) {
          bytes = lz(bytes)
          write(entry, loc + 2 * width, bytes.length)
        }
        if (version === 8 && huffKB) {
          const end = huffKB * 1024
          const partial = huffKB !== 255 && bytes.length > end * 2
          const coded = huffman(partial ? Buffer.concat([bytes.subarray(0, end), bytes.subarray(-end)]) : bytes)
          write(entry, loc + 3 * width, coded.length)
          bytes = partial ? Buffer.concat([coded, bytes.subarray(end, -end)]) : coded
        }
      }
      const data = version < 5 ? bytes : encrypt(bytes, node.data.length, path)
      const padding = Buffer.alloc((4 - (data.length % 4)) % 4)
      payload.push(data, padding)
      filePos += data.length + padding.length
    } else {
      const address = directories.length * 4 * width
      write(entry, width, 16)
      write(entry, loc, address)
      const dir = Buffer.alloc(4 * width),
        first = entries.length
      directories.push(dir)
      ;[n * record, parent, node.children.size, first * record].forEach((v, i) => write(dir, i * width, v))
      const children = [...node.children.values()]
      for (const child of children) entries.push(Buffer.alloc(record))
      children.forEach((child, i) => add(child, first + i, address, path))
    }
  }
  add(root, 0, -1, [])
  const header = Buffer.alloc(version === 8 ? 64 : version === 6 ? 48 : version === 3 ? 24 : 28)
  const index = Buffer.concat([...names, ...entries, ...directories])
  header.write('DX')
  header.writeUInt16LE(version, 2)
  header.writeUInt32LE(index.length, 4)
  ;[header.length, header.length + filePos, namePos, namePos + entries.length * record].forEach((v, i) =>
    write(header, 8 + i * width, v),
  )
  if (version > 3) header.writeUInt32LE(65001, 8 + 4 * width)
  if (version === 8) {
    header.writeUInt32LE((encrypted ? 0 : 1) | (compress ? 0 : 2), 44)
    header[48] = huffKB
  }
  const table = version === 8 && compress ? huffman(lz(index)) : index
  if (version < 5) return encrypt(Buffer.concat([header, ...payload, table]))
  return Buffer.concat([version === 8 ? header : encrypt(header), ...payload, encrypt(table)])
}
