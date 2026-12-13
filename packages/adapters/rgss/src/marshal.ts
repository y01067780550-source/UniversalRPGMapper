// Data-only Ruby Marshal 4.8. Class/module names are labels, never executable
// hooks. No Ruby runtime is needed, and no constructors from the file are run.
export interface RgssTable {
  $class: 'Table'
  dim: number
  xsize: number
  ysize: number
  zsize: number
  total: number
  data: Int16Array
}

export function isTable(value: unknown): value is RgssTable {
  return (
    !!value &&
    typeof value === 'object' &&
    '$class' in value &&
    value.$class === 'Table' &&
    'data' in value &&
    value.data instanceof Int16Array
  )
}

const utf = new TextDecoder('utf-8', { fatal: true })
const sjis = new TextDecoder('shift_jis', { fatal: true })
const gbk = new TextDecoder('gb18030', { fatal: true })
const fallback = new TextDecoder('utf-8')

function decode(decoder: TextDecoder, input: Uint8Array) {
  try {
    return decoder.decode(input)
  } catch {
    return undefined
  }
}

// Ruby 1.8 strings and archive names carry no encoding metadata. Prefer
// explicit IVAR labels, then valid UTF-8. Some byte sequences are legal in
// both legacy encodings. Kana and lead-byte ranges break ties heuristically.
export function decodeText(input: Uint8Array, encoding = ''): string {
  const label = encoding.length <= 64 ? encoding.toLowerCase().replace(/[-_\s]/g, '') : ''
  const explicit = /^(?:sjis|shiftjis|cp932|windows31j|mskanji)$/.test(label)
    ? sjis
    : /^(?:gbk|gb18030|gb2312|cp936|windows936)$/.test(label)
      ? gbk
      : undefined
  const named = explicit && decode(explicit, input)
  if (named !== undefined) return named
  const text = decode(utf, input)
  if (text !== undefined) return text
  const jp = decode(sjis, input),
    cn = decode(gbk, input)
  if (jp === undefined) return cn ?? fallback.decode(input)
  if (cn === undefined) return jp
  if (/[\u3041-\u30fa]/.test(jp)) return jp
  if (/[\uff61-\uff9f\ue000-\uf8ff]/.test(jp)) return cn
  const lead = input.find((v) => v >= 0x80)
  return lead !== undefined && lead < 0xa1 ? jp : cn
}

function unpack(name: string, raw: Buffer): unknown {
  if (name === 'Table') {
    if (raw.length < 20) throw new Error('RGSS Table 头截断')
    const [dim, xsize, ysize, zsize, total] = [0, 4, 8, 12, 16].map((i) => raw.readUInt32LE(i))
    if (
      dim < 1 ||
      dim > 3 ||
      Math.max(xsize, ysize, zsize, total) > 32 * 1024 * 1024 ||
      xsize * ysize * zsize !== total ||
      raw.length !== 20 + total * 2
    ) {
      throw new Error('RGSS Table 维度与数据长度不符或超过上限')
    }
    const data = new Int16Array(total)
    for (let i = 0; i < total; i++) data[i] = raw.readInt16LE(20 + 2 * i)
    return { $class: name, dim, xsize, ysize, zsize, total, data } satisfies RgssTable
  }
  if (name === 'Rect') {
    if (raw.length !== 16) throw new Error('RGSS Rect 长度无效')
    const [x, y, width, height] = [0, 4, 8, 12].map((i) => raw.readInt32LE(i))
    return { $class: name, x, y, width, height }
  }
  if (name === 'Color' || name === 'Tone') {
    if (raw.length !== 32) throw new Error('RGSS ' + name + ' 长度无效')
    const [red, green, blue, last] = [0, 8, 16, 24].map((i) => raw.readDoubleLE(i))
    return name === 'Tone'
      ? { $class: name, red, green, blue, gray: last }
      : { $class: name, red, green, blue, alpha: last }
  }
  // Preserve unknown dumps as inert bytes without retaining the whole file.
  return { $class: name, data: Uint8Array.from(raw) }
}

const MAX_FILE = 256 * 1024 * 1024
const MAX_NODES = 2_000_000
const MAX_OBJECTS = 500_000
const MAX_SYMBOLS = 100_000
const MAX_NAME = 4096
type RubyObject = Record<string, unknown>

class Reader {
  private offset = 0
  private nodes = 0
  private readonly symbols: string[] = []
  private readonly objects: unknown[] = []
  constructor(
    private readonly bytes: Buffer,
    private readonly encoding: string,
  ) {}

  parse() {
    if (this.byte() !== 4 || this.byte() !== 8) this.fail('不是 Marshal 4.8 文件头')
    const result = this.value(0)
    if (this.offset !== this.bytes.length) this.fail('根对象后存在多余字节')
    return result
  }

  private fail(message: string): never {
    throw new Error('Ruby Marshal @' + this.offset + '：' + message)
  }

  private byte() {
    if (this.offset >= this.bytes.length) this.fail('文件截断')
    return this.bytes[this.offset++]
  }
  private take(n: number) {
    const start = this.offset
    if (n < 0 || n > this.bytes.length - start) this.fail('数据长度越界')
    this.offset += n
    return this.bytes.subarray(start, this.offset)
  }

  // Ruby's packed long uses a signed tag and up to four LE bytes.
  private integer() {
    const n = (this.byte() << 24) >> 24
    if (n === 0) return 0
    if (n > 4) return n - 5
    if (n < -4) return n + 5
    const size = Math.abs(n)
    return this.take(size).readUIntLE(0, size) - (n < 0 ? 2 ** (size * 8) : 0)
  }

  private length(max: number, stride = 1) {
    const n = this.integer()
    if (n < 0 || n > max || n * stride > this.bytes.length - this.offset) this.fail('长度越界或超过上限')
    return n
  }

  private block(max = MAX_FILE) {
    return this.take(this.length(max))
  }

  private remember<T>(obj: T): T {
    if (this.objects.length >= MAX_OBJECTS) this.fail('对象数超过上限')
    this.objects.push(obj)
    return obj
  }
  private reference<T>(table: T[]) {
    const index = this.integer()
    if (index < 0 || index >= table.length) this.fail('非法引用 #' + index)
    return table[index]
  }

  private name(depth: number) {
    const tag = this.bytes[this.offset]
    if (tag !== 58 && tag !== 59 && tag !== 73) this.fail('需要符号或符号引用')
    const name = this.value(depth + 1)
    if (typeof name !== 'string' || name.length > MAX_NAME) this.fail('类名或字段名无效')
    return name
  }

  private fields(depth: number, obj: RubyObject) {
    const count = this.length(100_000, 2)
    for (let i = 0; i < count; i++) {
      const key = this.name(depth).replace(/^@/, '')
      const value = this.value(depth + 1)
      if (key !== '$class' && key !== '__proto__' && key !== 'constructor' && key !== 'prototype')
        obj[key] = value
    }
  }

  private string(symbol: boolean, ivars: boolean, depth: number) {
    const raw = this.block(symbol ? MAX_NAME : 64 * 1024 * 1024)
    const table = symbol ? this.symbols : this.objects
    const slot = table.length
    if (slot >= (symbol ? MAX_SYMBOLS : MAX_OBJECTS)) this.fail('符号或对象数量超过上限')
    // Reserve this slot BEFORE reading the encoding label, itself a Ruby string.
    const initial = decodeText(raw, this.encoding)
    table.push(initial)
    if (!ivars) return initial
    const attrs: RubyObject = Object.create(null)
    this.fields(depth, attrs)
    const encoding =
      typeof attrs.encoding === 'string' ? attrs.encoding : attrs.E === true ? 'utf-8' : undefined
    return encoding ? (table[slot] = decodeText(raw, encoding)) : initial
  }

  private bignum() {
    const sign = this.byte()
    if (sign !== 43 && sign !== 45) this.fail('Bignum 符号无效')
    const size = this.length(65536, 2)
    if (!size) return 0
    const hex = Buffer.from(this.take(2 * size))
      .reverse()
      .toString('hex')
    const n = BigInt('0x' + hex) * (sign === 45 ? -1n : 1n)
    return Number.isSafeInteger(Number(n)) ? Number(n) : n
  }

  private float() {
    const s = this.block(1024).toString('latin1').split('\0', 1)[0]
    if (s === 'nan') return NaN
    if (s === 'inf' || s === '-inf') return s === 'inf' ? Infinity : -Infinity
    if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(s)) this.fail('Float 格式错误')
    return Number(s)
  }

  private value(depth: number): unknown {
    if (depth > 256 || ++this.nodes > MAX_NODES) this.fail('嵌套深度或节点数超过上限')
    const tag = String.fromCharCode(this.byte())
    switch (tag) {
      case '0':
        return null
      case 'T':
        return true
      case 'F':
        return false
      case 'i':
        return this.integer()
      case 'l':
        return this.remember(this.bignum())
      case 'f':
        return this.remember(this.float())
      case ';':
        return this.reference(this.symbols)
      case '@':
        return this.reference(this.objects)
      case ':':
      case '"':
        return this.string(tag === ':', false, depth)
      case 'I': {
        const next = this.bytes[this.offset]
        if (next === 34 || next === 58) return this.string(this.byte() === 58, true, depth)
        const value = this.value(depth + 1)
        this.fields(depth, Object.create(null))
        return value
      }
      case '[': {
        const n = this.length(MAX_NODES)
        const list = this.remember<unknown[]>([])
        for (let i = 0; i < n; i++) list.push(this.value(depth + 1))
        return list
      }
      case '{':
      case '}': {
        const n = this.length(MAX_OBJECTS, 2)
        const hash = this.remember(new Map<unknown, unknown>())
        for (let i = 0; i < n; i++) hash.set(this.value(depth + 1), this.value(depth + 1))
        if (tag === '}') Object.defineProperty(hash, '$default', { value: this.value(depth + 1) })
        return hash
      }
      case 'S':
      case 'o': {
        const obj: RubyObject = Object.create(null)
        obj.$class = this.name(depth)
        this.remember(obj)
        this.fields(depth, obj)
        return obj
      }
      case 'u':
        return this.remember(unpack(this.name(depth), this.block()))
      case 'd':
      case 'U': {
        const wrapper = this.remember<RubyObject>({ $class: this.name(depth) })
        wrapper.data = this.value(depth + 1)
        return wrapper
      }
      case 'e':
      case 'C':
        this.name(depth)
        return this.value(depth + 1)
      case '/':
        return this.remember({
          $class: 'Regexp',
          source: decodeText(this.block(), this.encoding),
          options: this.byte(),
        })
      case 'c':
      case 'm':
      case 'M':
        return this.remember({
          $class: tag === 'c' ? 'Class' : 'Module',
          name: decodeText(this.block(MAX_NAME), this.encoding),
        })
      default:
        return this.fail('不支持的类型 0x' + tag.charCodeAt(0).toString(16))
    }
  }
}

export function parseMarshal(input: Uint8Array, encoding = ''): unknown {
  if (input.byteLength > MAX_FILE) throw new Error('Ruby Marshal 文件超过 256 MiB')
  const bytes = Buffer.from(input.buffer, input.byteOffset, input.byteLength)
  return new Reader(bytes, encoding).parse()
}
