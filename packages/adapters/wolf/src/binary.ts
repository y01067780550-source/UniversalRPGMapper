// Format references (data layout only): kameske/WodiLib, UserUnknownFactor/wolftrans_py,
// G1org1owo/wolfrpg-map-parser, Dithree/WOLF-RPG-Map-Exporter.
export type Warn = (message: string) => void
export const explain = (e: unknown) => (e instanceof Error ? e.message : String(e))
export const key = (s: string) => s.replace(/\\/g, '/').normalize('NFC').toLowerCase()

const utf = new TextDecoder('utf-8', { fatal: true })
const sjis = new TextDecoder('shift_jis', { fatal: true })
const gb = new TextDecoder('gb18030', { fatal: true })
const big5 = new TextDecoder('big5', { fatal: true })

export class Reader {
  constructor(
    readonly bytes: Buffer,
    public pos = 0,
    public utf8 = false,
  ) {}
  get left() {
    return this.bytes.length - this.pos
  }
  error(note: string): never {
    throw new Error(note + ' @0x' + this.pos.toString(16))
  }
  take(n: number) {
    if (n < 0 || !Number.isSafeInteger(n) || n > this.left) this.error('数据截断或长度越界')
    const offset = this.pos
    this.pos += n
    return offset
  }
  byte() {
    return this.bytes[this.take(1)]
  }
  int() {
    return this.bytes.readInt32LE(this.take(4))
  }
  count(limit: number) {
    const n = this.int()
    if (n < 0 || n > limit) this.error('数量超限 ' + n)
    return n
  }
  expect(value: number) {
    const current = this.byte()
    if (current !== value) this.error('预期 0x' + value.toString(16) + '，读到 0x' + current.toString(16))
  }
  string(accept?: (text: string) => boolean) {
    const length = this.count(4 * 1024 * 1024)
    if (!length) return ''
    const start = this.take(length)
    const raw = this.bytes.subarray(start, this.pos - Number(this.bytes[this.pos - 1] === 0))
    if (!raw.length) return ''
    const decoders = this.utf8 ? [utf, sjis, gb, big5] : [sjis, utf, gb, big5]
    let first: string | undefined
    for (const decoder of decoders) {
      let value: string
      try {
        value = decoder.decode(raw)
      } catch {
        continue
      }
      first ??= value
      if (!accept || accept(value)) return value
    }
    return first ?? raw.toString('utf8')
  }
}

// A raw LZ4 block, not a framed stream. Bound output before allocation and
// copy overlapping matches forward so e.g. a one-byte offset expands correctly.
export function expandMapBlock(input: Buffer, size: number) {
  if (size < 16 || size > 64 * 1024 * 1024 || size > input.length * 256) throw new Error('MPS LZ4 展开长度异常')
  const r = new Reader(input)
  const output = Buffer.alloc(size)
  let pos = 0
  const length = (base: number) => {
    if (base < 15) return base
    let more
    do {
      more = r.byte()
      base += more
    } while (more === 255 && base <= size)
    return base
  }
  while (r.left) {
    const token = r.byte()
    const count = length(token >>> 4)
    if (count > size - pos) r.error('LZ4 字面区过大')
    const start = r.take(count)
    input.copy(output, pos, start, start + count)
    pos += count
    if (!r.left) break
    const distance = input.readUInt16LE(r.take(2))
    const n = length(token & 15) + 4
    if (!distance || distance > pos || n > size - pos) r.error('无效的 LZ4 匹配')
    for (let i = 0; i < n; i++, pos++) output[pos] = output[pos - distance]
  }
  if (pos !== size) throw new Error('MPS LZ4 数据截断')
  return output
}
