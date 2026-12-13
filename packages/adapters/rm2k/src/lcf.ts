import type { MapEvent, Transfer } from '@urm/core'

export type Fields = Map<number, Buffer>
export type Warn = (message: string) => void
export type Decode = (bytes?: Buffer) => string
export const message = (err: unknown) => (err instanceof Error ? err.message : String(err))

// LCF integers are big-endian groups of seven payload bits. The per-field
// length is a byte count, whereas a record array starts with an item count.
export class Lcf {
  private offset = 0

  constructor(
    private readonly data: Buffer,
    signature?: 'LcfDataBase' | 'LcfMapTree' | 'LcfMapUnit',
  ) {
    if (signature && !this.blob().equals(Buffer.from(signature, 'ascii')))
      throw new Error('LCF 文件头不匹配，期望 ' + signature)
  }
  get remaining() {
    return this.data.length - this.offset
  }
  uint() {
    let value = 0
    for (let n = 0; n < 5; n++) {
      if (!this.remaining) throw new Error('LCF BER 整数截断')
      const byte = this.data[this.offset++]
      value = value * 128 + (byte & 127)
      if (value > 0xffffffff) break
      if (!(byte & 128)) return value
    }
    throw new Error('LCF BER 整数超出 32 位')
  }
  blob() {
    const length = this.uint()
    if (length > this.remaining) throw new Error('LCF 字段越界，字节偏移 ' + this.offset)
    const at = this.offset
    this.offset += length
    return this.data.subarray(at, this.offset)
  }
  fields(terminated = false) {
    const result: Fields = new Map()
    for (let n = 0; this.remaining; n++) {
      if (n >= 2048) throw new Error('LCF 字段数量超限')
      const key = this.uint()
      if (!key) return result
      result.set(key, this.blob())
    }
    // An array element must end with 0. A top-level file can end at EOF.
    if (terminated) throw new Error('LCF 记录缺少结束符')
    return result
  }
  *records(limit = 65536): Generator<[number, Fields]> {
    const count = this.uint()
    if (count > limit || count > this.remaining / 2) throw new Error('LCF 记录数量超限或数组截断')
    for (let i = 0; i < count; i++) yield [this.uint(), this.fields(true)]
  }
}

export function numberAt(fields: Fields, key: number, fallback = 0) {
  const bytes = fields.get(key)
  if (!bytes) return fallback
  const reader = new Lcf(bytes)
  const value = reader.uint()
  if (reader.remaining) throw new Error('LCF 整数字段长度错误 #' + key)
  return value
}

export function checkFields(fields: Fields, known: readonly number[], scope: string, warn: Warn) {
  const extra = [...fields.keys()].filter((id) => !known.includes(id))
  if (extra.length)
    warn(
      scope +
        ' 含扩展字段，已跳过 ' +
        extra
          .slice(0, 6)
          .map((id) => '0x' + id.toString(16))
          .join(', '),
    )
}

// Commands are a packed stream without a count. A zero command and its
// three zero-valued operands terminate it. Ignore message text and scripts.
function* commands(bytes: Buffer) {
  const reader = new Lcf(bytes)
  while (reader.remaining) {
    const code = reader.uint()
    if (!code) {
      if (reader.uint() || reader.uint() || reader.uint()) throw new Error('命令结束符无效')
      return
    }
    reader.uint() // indent
    reader.blob() // text
    const n = reader.uint()
    if (n > 65536 || n > reader.remaining) throw new Error('命令参数数量无效')
    const args: number[] = []
    for (let i = 0; i < n; i++) {
      const value = reader.uint() | 0
      if (i < 3) args.push(value)
    }
    yield { code, args }
  }
  throw new Error('事件命令缺少结束符')
}

export function markers(
  source: Buffer | undefined,
  mapId: number,
  width: number,
  height: number,
  decode: Decode,
  warn: Warn,
) {
  const events: MapEvent[] = [],
    transfers: Transfer[] = []
  const seen = new Set<string>()
  if (!source?.length) return { events, transfers }
  let budget = 500000
  try {
    for (const [id, event] of new Lcf(source).records()) {
      const prefix = '事件 #' + id
      try {
        checkFields(event, [1, 2, 3, 5], '事件', warn)
        const name = decode(event.get(1)) || 'EV' + id
        const x = numberAt(event, 2),
          y = numberAt(event, 3)
        if (x >= width || y >= height) throw new Error('坐标超出地图范围')
        let npc = /npc|村民|村人|商人/i.test(name),
          chest = /chest|treasure|宝箱|寶箱|箱子|たからばこ/i.test(name)
        let transfer = false
        const pages = event.get(5)
        if (pages?.length)
          for (const [pageId, page] of new Lcf(pages).records(4096)) {
            checkFields(page, [2, 21, 22, 23, 24, 25, 31, 32, 33, 34, 35, 36, 37, 41, 51, 52], '事件页', warn)
            const graphic = decode(page.get(21))
            npc ||= !!graphic
            chest ||= /chest|treasure|宝箱|寶箱/i.test(graphic)
            const list = page.get(52)
            if (!list?.length) continue
            try {
              for (const { code, args } of commands(list)) {
                if (--budget < 0) throw new Error('事件命令数量超限')
                if (code === 10110 || code === 10720) npc = true
                if (code === 10830) {
                  transfer = true
                  warn(prefix + ' 使用 10830 变量传送，无法静态确定落点')
                }
                if (code !== 10810) continue
                transfer = true
                const [targetMapId, targetX, targetY] = args
                if (args.length < 3 || targetMapId <= 0 || targetX < 0 || targetY < 0) {
                  warn(prefix + ' 的 10810 传送参数无效')
                  continue
                }
                const key = [x, y, targetMapId, targetX, targetY].join('/')
                if (seen.has(key)) continue
                seen.add(key)
                transfers.push({ sourceMapId: mapId, sourceX: x, sourceY: y, targetMapId, targetX, targetY })
              }
            } catch (err) {
              warn(prefix + ' 第 ' + pageId + ' 页：' + message(err))
              if (budget < 0) return { events, transfers }
            }
          }
        events.push({
          id,
          name,
          x,
          y,
          kind: transfer ? 'transfer' : chest ? 'chest' : npc ? 'npc' : pages ? 'trigger' : 'other',
        })
      } catch (err) {
        warn(prefix + ' 异常：' + message(err))
      }
    }
  } catch (err) {
    warn('事件表异常：' + message(err))
  }
  return { events, transfers }
}
