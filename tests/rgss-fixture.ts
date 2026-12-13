import { createCanvas, type Canvas } from '@napi-rs/canvas'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { crc32 } from 'node:zlib'

// This module deliberately imports no game reader, shape table or renderer.
// It writes the small subset of Ruby Marshal 4.8 needed by the three fixtures.
type Kind = 'ace' | 'vx' | 'xp'
class RecordValue {
  constructor(
    readonly type: string,
    readonly fields: Record<string, unknown>,
  ) {}
}
class Table {
  readonly values: Int16Array
  constructor(
    readonly x: number,
    readonly y = 1,
    readonly z = 1,
  ) {
    this.values = new Int16Array(x * y * z)
  }
  dump() {
    const bytes = Buffer.alloc(20 + this.values.length * 2)
    ;[this.z !== 1 ? 3 : this.y !== 1 ? 2 : 1, this.x, this.y, this.z, this.values.length].forEach((v, i) =>
      bytes.writeUInt32LE(v, i * 4),
    )
    this.values.forEach((v, i) => bytes.writeInt16LE(v, 20 + i * 2))
    return bytes
  }
}
function marshal(root: unknown, tagged: boolean) {
  const parts: Buffer[] = [Buffer.from([4, 8])]
  const symbols = new Map<string, number>()
  const tag = (s: string) => parts.push(Buffer.from(s, 'ascii'))
  function integer(v: number) {
    if (v >= -123 && v <= 122) {
      parts.push(Buffer.from([v === 0 ? 0 : v + (v > 0 ? 5 : -5)]))
      return
    }
    const bytes = []
    const negative = v < 0
    do {
      bytes.push(v & 255)
      v >>= 8
    } while (v !== (negative ? -1 : 0))
    parts.push(Buffer.from([negative ? -bytes.length : bytes.length, ...bytes]))
  }
  function raw(bytes: Buffer) {
    integer(bytes.length)
    parts.push(bytes)
  }
  function symbol(key: string) {
    const index = symbols.get(key)
    if (index === undefined) {
      symbols.set(key, symbols.size)
      tag(':')
      raw(Buffer.from(key))
    } else {
      tag(';')
      integer(index)
    }
  }
  function write(value: unknown) {
    if (value === null) tag('0')
    else if (typeof value === 'boolean') tag(value ? 'T' : 'F')
    else if (typeof value === 'number') {
      tag('i')
      integer(value)
    } else if (typeof value === 'string') {
      tag(tagged ? 'I"' : '"')
      raw(Buffer.from(value))
      if (tagged) {
        integer(1)
        symbol('E')
        tag('T')
      }
    } else if (value instanceof Table) {
      tag('u')
      symbol('Table')
      raw(value.dump())
    } else if (Array.isArray(value)) {
      tag('[')
      integer(value.length)
      value.forEach(write)
    } else if (value instanceof Map) {
      tag('{')
      integer(value.size)
      for (const [k, v] of value) {
        write(k)
        write(v)
      }
    } else if (value instanceof RecordValue) {
      tag('o')
      symbol(value.type)
      const fields = Object.entries(value.fields)
      integer(fields.length)
      for (const [k, v] of fields) {
        symbol('@' + k)
        write(v)
      }
    } else throw new TypeError('Unsupported fixture field')
  }
  write(root)
  return Buffer.concat(parts)
}

const u32 = (n: number) => {
  const b = Buffer.alloc(4)
  b.writeUInt32LE(n >>> 0)
  return b
}
const next = (k: number) => (k * 7 + 3) >>> 0
function encrypted(data: Buffer, key: number) {
  const bytes = Buffer.from(data)
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] ^= key >>> ((i % 4) * 8)
    if (i % 4 === 3) key = next(key)
  }
  return bytes
}
const filename = (path: string) => Buffer.from(path.replaceAll('/', '\\'))
function packV1(files: Map<string, Buffer>) {
  const output = [Buffer.from('RGSSAD\0\x01', 'ascii')]
  let state = 0xdeadcafe
  const take = () => {
    const value = state
    state = next(state)
    return value
  }
  for (const [path, bytes] of files) {
    const name = filename(path)
    output.push(u32(name.length ^ take()))
    for (let i = 0; i < name.length; i++) name[i] ^= take()
    // The payload has a private copy of the current directory key.
    output.push(name, u32(bytes.length ^ take()), encrypted(bytes, state))
  }
  return Buffer.concat(output)
}
function packV3(files: Map<string, Buffer>) {
  const seed = 0x65acdba9,
    mask = (seed * 9 + 3) >>> 0
  const index = [Buffer.from('RGSSAD\0\x03', 'ascii'), u32(seed)]
  const chunks: Buffer[] = []
  let offset = 12 + 16
  for (const path of files.keys()) offset += 16 + filename(path).length
  for (const [path, bytes] of files) {
    const key = (0xa04ef501 + chunks.length * 131071) >>> 0
    const name = filename(path)
    for (let i = 0; i < name.length; i++) name[i] ^= mask >>> (8 * (i % 4))
    index.push(u32(offset ^ mask), u32(bytes.length ^ mask), u32(key ^ mask), u32(name.length ^ mask), name)
    chunks.push(encrypted(bytes, key))
    offset += bytes.length
  }
  index.push(u32(mask), u32(mask), u32(mask), u32(mask))
  return Buffer.concat([...index, ...chunks])
}

// Two connected maps painted at 16 logical pixels per cell. The map artwork
// occupies only regular atlas cells; the first two rows are reserved for tests.
function coastline(kind: Kind) {
  const image = createCanvas(448, 192),
    c = image.getContext('2d')
  let seed = 1037
  const rnd = (max: number) => {
    seed = (seed * 16807) % 2147483647
    return seed % max
  }
  function r(x: number, y: number, w: number, h: number, color: string) {
    c.fillStyle = color
    c.fillRect(Math.round(x), Math.round(y), w, h)
  }
  function oval(x: number, y: number, w: number, h: number, color: string) {
    for (let j = -h; j <= h; j++) {
      const half = Math.round(w * Math.sqrt(1 - (j / (h + 0.4)) ** 2))
      r(x - half, y + j, half * 2 + 1, 1, color)
    }
  }
  const red = kind === 'xp' ? '#8263bb' : kind === 'vx' ? '#358b9e' : '#db5237'
  const navy = '#18374a',
    sun = '#ffe391',
    ice = '#a4f1dc',
    snow = '#fff7d8',
    oak = '#b67142',
    brown = '#67403a'
  for (let y = 0; y < 192; y++)
    for (let x = 0; x < 448; x++) {
      const d = 91 - Math.hypot((x - 105) * 0.81, (y - 92) * 1.04) + Math.sin(x / 8) * 3 + Math.cos(y / 14) * 4
      const a = Math.sin((x + y) * 0.11) + Math.cos(y * 0.34) + rnd(4) * 0.15
      const water = d < -19 ? (a > 0 ? '#218eae' : '#1c819e') : d < -8 ? '#25b1b6' : d < -3 ? '#58d5c3' : ice
      const sand = d < 3 ? '#dba364' : d < 12 ? '#ffdf92' : d < 16 ? '#a2b540' : a > 0 ? '#8dc750' : '#77b84d'
      const road = Math.abs(y - 104 + Math.sin(x / 20) * 4) < 10 || (Math.abs(x - 115) < 8 && y > 66 && y < 108)
      r(x, y, 1, 1, d < 0 ? water : road && d > 6 ? '#f3c97a' : sand)
    }
  for (let i = 0; i < 2600; i++) {
    const x = rnd(448),
      y = rnd(192)
    if (x > 222 || Math.hypot(x - 105, (y - 92) * 1.2) > 120) r(x, y, rnd(6) + 1, 1, rnd(5) ? '#4fbaca' : ice)
    else if (Math.hypot(x - 105, (y - 92) * 1.2) < 78 && Math.abs(y - 104) > 15) {
      r(x, y, 2, 2, '#4f9b46')
      r(x + 1, y - 1, 2, 2, rnd(3) ? '#cae668' : snow)
    }
  }
  function tree(x: number, y: number) {
    oval(x + 4, y, 14, 4, '#457843')
    r(x - 3, y - 16, 7, 17, brown)
    for (let i = 0; i < 3; i++) {
      const w = 13 - i * 2,
        v = y - 12 - i * 8
      oval(x, v, w, 9, navy)
      oval(x, v - 2, w - 1, 8, '#176b54')
      oval(x - 2, v - 4, w - 4, 6, '#36954d')
      for (let j = 0; j < 9; j++)
        r(x - w + 2 + rnd(w * 2 - 5), v - 9 + rnd(6), 3, 2, rnd(2) ? '#68ae4d' : '#9dcd4f')
    }
  }
  for (const [x, y] of [
    [70, 47],
    [53, 68],
    [82, 62],
    [160, 64],
    [178, 75],
    [35, 88],
    [56, 144],
    [79, 155],
    [171, 151],
    [190, 134],
  ])
    tree(x, y)
  // Lighthouse, lantern room and gallery rail.
  oval(118, 80, 27, 6, '#637637')
  for (let i = 0; i < 46; i++) {
    const radius = 10 + Math.floor(i / 7)
    const wall = i % 24 < 12 ? snow : red
    r(115 - radius, 36 + i, 2 * radius + 1, 1, navy)
    r(116 - radius, 36 + i, 2 * radius - 2, 1, wall)
    r(109 + radius, 36 + i, 5, 1, i % 24 < 12 ? '#c8b6a1' : '#7c4050')
  }
  for (const y of [40, 54]) {
    r(111, y, 7, 8, navy)
    r(112, y + 1, 4, 5, sun)
  }
  r(108, 68, 15, 14, navy)
  r(110, 70, 11, 12, brown)
  r(118, 75, 2, 2, sun)
  r(104, 82, 23, 4, brown)
  r(104, 82, 23, 1, snow)
  r(104, 19, 23, 18, navy)
  for (let j = 0; j < 3; j++) {
    r(106 + 7 * j, 21, 5, 11, '#ffad32')
    r(106 + 7 * j, 23, 4, 7, sun)
  }
  for (let j = 0; j < 12; j++) {
    r(114 - j, 8 + j, 3 + 2 * j, 1, navy)
    r(115 - j, 8 + j, j + 1, 1, red)
  }
  for (let j = 0; j <= 8; j++) r(99 + 4 * j, 30, 1, 7, navy)
  r(98, 30, 34, 1, navy)
  r(98, 36, 35, 3, navy)
  function dock(x: number, y: number, n: number) {
    r(x, y, n * 6, 33, navy)
    for (let i = 0; i < n; i++) {
      const a = x + i * 6
      r(a, y, 6, 30, brown)
      r(a, y, 5, 29, rnd(2) ? '#d79154' : '#e4a863')
      r(a, y, 1, 29, sun)
      r(a + 2, y + 5 + rnd(10), 1, 8, oak)
      r(a + 2, y + 2, 1, 1, brown)
      r(a + 2, y + 26, 1, 1, brown)
      if (i % 4 === 0)
        for (const b of [y, y + 27]) {
          r(a - 2, b - 6, 8, 10, navy)
          r(a - 1, b - 6, 6, 8, oak)
          r(a - 1, b - 6, 6, 2, sun)
        }
    }
  }
  dock(183, 90, 37)
  for (const x of [272, 340]) dock(x, 121, 8)
  for (const x of [244, 371]) {
    const y = x === 244 ? 171 : 175
    oval(x, y, 23, 6, '#135676')
    for (let i = 0; i < 9; i++)
      r(x - 25 + i, y - 9 + i, 51 - 2 * i, 1, [navy, sun, oak, oak, brown, brown, red, red, navy][i])
    r(x - 1, y - 43, 3, 34, brown)
    r(x - 1, y - 44, 12, 5, red)
    for (let j = 0; j < 29; j++) {
      const w = Math.floor(j * 0.68)
      r(x - 1 - w, y - 40 + j, w, 1, red)
      r(x + 2, y - 40 + j, w, 1, snow)
    }
  }
  return image
}

const slots = ['A1', 'A2', 'A3', 'A4', 'A5', 'B', 'C', 'D', 'E']
const sizes = [
  [16, 12],
  [16, 12],
  [16, 8],
  [16, 15],
  [8, 16],
  [16, 16],
  [16, 16],
  [16, 16],
  [16, 16],
]
function sheet(width: number, height: number, slot: number) {
  const canvas = createCanvas(width * 32, height * 32)
  const ctx = canvas.getContext('2d')
  for (let y = 0; y < height * 2; y++)
    for (let x = 0; x < width * 2; x++) {
      const a = x * 16,
        b = y * 16
      ctx.fillStyle = (x + y) % 2 ? '#218eae' : '#1c819e'
      ctx.fillRect(a, b, 16, 16)
      ctx.fillStyle = '#53c3c9'
      ctx.fillRect(a + 3, b + ((x + y) % 4) + 2, 5, 1)
      // Sample each half-cell's center to recover the sheet, column and row.
      ctx.fillStyle = 'rgb(' + (26 + slot * 21) + ',' + (12 + x * 7) + ',' + (10 + y * 7) + ')'
      ctx.fillRect(a + 7, b + 7, 2, 2)
    }
  return canvas
}
function regular(kind: Kind, id: number, i: number) {
  // XP is one vertically scrolling eight-column sheet. VX / Ace have two
  // 8×16 banks per sheet, one for each half of the atlas.
  if (kind === 'xp') return 384 + 16 + (id - 1) * 192 + i
  return (id - 1) * 256 + 16 + i + (i >= 112 ? 16 : 0)
}
function stamp(canvas: Canvas, coast: Canvas, kind: Kind, id: number) {
  const ctx = canvas.getContext('2d')
  ctx.imageSmoothingEnabled = false
  const width = id === 1 ? 16 : 12
  for (let i = 0; i < width * 12; i++) {
    const t = regular(kind, id, i)
    const x = kind === 'xp' ? t % 8 : (t % 8) + 8 * (Math.floor(t / 128) % 2)
    const y = kind === 'xp' ? Math.floor((t - 384) / 8) : Math.floor(t / 8) % 16
    ctx.drawImage(
      coast,
      (id === 1 ? 0 : 256) + (i % width) * 16,
      Math.floor(i / width) * 16,
      16,
      16,
      x * 32,
      y * 32,
      32,
      32,
    )
  }
}
function event(id: number, x: number, y: number, label: string, target?: number[]) {
  const list = []
  if (target)
    list.push(new RecordValue('RPG::EventCommand', { code: 201, indent: 0, parameters: [0, ...target, 2, 0] }))
  list.push(new RecordValue('RPG::EventCommand', { code: 0, indent: 0, parameters: [] }))
  const graphic = new RecordValue('RPG::Event::Page::Graphic', {
    tile_id: 0,
    character_name: id === 2 ? 'Sailor' : '',
  })
  const page = new RecordValue('RPG::Event::Page', { graphic, trigger: target ? 1 : 0, list })
  return new RecordValue('RPG::Event', { id, x, y, name: label, pages: [page] })
}
function buildMap(kind: Kind, id: number) {
  const width = id === 1 ? 16 : 12,
    height = 12,
    area = width * height
  const data = new Table(width, height, kind === 'ace' ? 4 : 3)
  for (let i = 0; i < area; i++) data.values[i] = regular(kind, id, i)
  const events = new Map<number, RecordValue>()
  if (id === 1) {
    events.set(1, event(1, 15, 6, '去栈桥', [2, 1, 6]))
    events.set(2, event(2, 5, 6, 'NPC 守灯人'))
    events.set(3, event(3, 8, 8, '灯塔宝箱'))
    events.set(4, event(4, 7, 5, '触发器'))
  } else {
    events.set(1, event(1, 0, 6, '回海岸', [1, 14, 6]))
    // From left to right, top to bottom: the complete 48-shape floor family.
    for (let i = 0; i < 48; i++) data.values[i] = (kind === 'xp' ? 48 : 2816) + i
    data.values.set(
      kind === 'xp'
        ? [48, 95, 96, 144, 192, 240, 288, 336, 383, 384, 385, 393]
        : [2048, 2290, 2817, 4367, 5912, 6272, 1545, 129, 266, 640, 895, 1],
      48,
    )
    data.values[area + 60] = kind === 'xp' ? 385 : 129
    data.values[2 * area + 60] = kind === 'xp' ? 393 : 266
    data.values[61] = kind === 'xp' ? 385 : 1
    if (kind === 'ace') data.values[3 * area + 61] = 0x0309
  }
  return new RecordValue('RPG::Map', {
    width,
    height,
    scroll_type: 0,
    ...(kind === 'vx' ? {} : { tileset_id: 1 }),
    data,
    events,
  })
}

export async function generateRgss(root: string, kind: Kind, packed = false) {
  const ext = { ace: 'rvdata2', vx: 'rvdata', xp: 'rxdata' }[kind]
  const title = '海灯纪行 ' + { ace: 'VX Ace', vx: 'VX', xp: 'XP' }[kind]
  const files = new Map<string, Buffer>()
  const db = (key: string, value: unknown) =>
    files.set('Data/' + key + '.' + ext, marshal(value, kind === 'ace'))
  const png = async (key: string, canvas: Canvas) =>
    files.set('Graphics/' + key + '.png', await canvas.encode('png'))
  const info = new Map<number, RecordValue>()
  for (const [i, name] of ['灯塔海岸', '潮风栈桥'].entries())
    info.set(i + 1, new RecordValue('RPG::MapInfo', { name, parent_id: i, order: i + 1, expanded: true }))
  db('MapInfos', info)
  db('Map001', buildMap(kind, 1))
  db('Map002', buildMap(kind, 2))
  const coast = coastline(kind)
  const flags = new Table(8192)
  flags.values[0] = 16
  flags.values[1] = 5
  db(
    'System',
    new RecordValue('RPG::System', { game_title: title, ...(kind === 'vx' ? { passages: flags } : {}) }),
  )
  if (kind === 'xp') {
    const names = Array.from({ length: 7 }, (_, i) => 'Tide' + (i + 1))
    const passages = new Table(1024),
      priorities = new Table(1024)
    passages.values[385] = 5
    priorities.values[0] = 5
    const set = new RecordValue('RPG::Tileset', {
      id: 1,
      name: '海色',
      tileset_name: 'Coast',
      autotile_names: names,
      passages,
      priorities,
    })
    db('Tilesets', [null, set])
    const base = sheet(8, 44, 0)
    stamp(base, coast, kind, 1)
    stamp(base, coast, kind, 2)
    await png('Tilesets/Coast', base)
    for (const [i, name] of names.entries()) await png('Autotiles/' + name, sheet(3, 4, i + 1))
  } else {
    if (kind === 'ace')
      db('Tilesets', [
        null,
        new RecordValue('RPG::Tileset', { id: 1, name: '海色', flags, tileset_names: slots, mode: 1 }),
      ])
    for (const [i, name] of slots.entries()) {
      const canvas = sheet(sizes[i][0], sizes[i][1], i + 1)
      if (i === 5 || i === 6) stamp(canvas, coast, kind, i - 4)
      await png((kind === 'vx' ? 'System/Tile' : 'Tilesets/') + name, canvas)
    }
  }
  await emitProject(root, kind, packed, title, files)
}

// Dedicated background tests leave the existing lighthouse sample untouched.
export async function generateRgssParallax(root: string, kind: Kind, packed: boolean) {
  const ext = { ace: 'rvdata2', vx: 'rvdata', xp: 'rxdata' }[kind]
  const files = new Map<string, Buffer>()
  const db = (name: string, value: unknown) =>
    files.set('Data/' + name + '.' + ext, marshal(value, kind === 'ace'))
  const flags = new Table(8192)
  const title = '港湾远景测试'
  db('System', new RecordValue('RPG::System', { game_title: title, passages: flags }))
  if (kind !== 'vx')
    db('Tilesets', [
      null,
      new RecordValue('RPG::Tileset', {
        id: 1,
        tileset_name: 'B',
        tileset_names: slots,
        flags,
        passages: flags,
        priorities: flags,
      }),
    ])
  const info = new Map<number, RecordValue>()
  const backgrounds = [
    '!harbour',
    '!Harbour',
    'Tide',
    'Missing',
    'Broken',
    '../Tilesets/B',
    'Oversize',
    '!Harbour',
  ]
  for (const [index, name] of backgrounds.entries()) {
    const id = index + 1,
      width = 20,
      height = 12
    const data = new Table(width, height, kind === 'ace' ? 4 : 3)
    if (id === 2) data.values[width + 2] = kind === 'xp' ? 384 : 1
    const events = new Map<number, RecordValue>()
    if (id === 1 || id === 4) events.set(1, event(1, 5, 4, '到港口', [2, 1, 1]))
    info.set(id, new RecordValue('RPG::MapInfo', { name: '远景 ' + id, order: id, parent_id: 0 }))
    db(
      'Map00' + id,
      new RecordValue('RPG::Map', {
        width,
        height,
        tileset_id: 1,
        ...(id === 8 ? {} : { data }),
        events,
        parallax_name: name,
        parallax_loop_x: true,
        parallax_loop_y: id === 3,
        parallax_show: false,
      }),
    )
  }
  db('MapInfos', info)
  const harbour = createCanvas(640, 384)
  const ctx = harbour.getContext('2d')
  ctx.fillStyle = '#1166aa'
  ctx.fillRect(0, 0, 640, 384)
  ctx.fillStyle = '#cc6633'
  ctx.fillRect(512, 256, 128, 128)
  const bytes = await harbour.encode('png')
  files.set('Graphics/Parallaxes/!Harbour.PNG', bytes)
  files.set('Graphics/Parallaxes/Broken.png', bytes.subarray(0, 33))
  const oversized = Buffer.from(bytes)
  oversized.writeUInt32BE(8193, 16)
  oversized.writeUInt32BE(8192, 20)
  oversized.writeUInt32BE(crc32(oversized.subarray(12, 29)), 29)
  files.set('Graphics/Parallaxes/Oversize.png', oversized)
  const stamp = createCanvas(64, 32)
  const c = stamp.getContext('2d')
  c.fillStyle = '#99cc44'
  c.fillRect(0, 0, 64, 32)
  files.set(kind === 'vx' ? 'Graphics/System/TileB.png' : 'Graphics/Tilesets/B.png', await stamp.encode('png'))
  c.fillStyle = '#4400cc'
  c.fillRect(32, 0, 32, 32)
  files.set('Graphics/Parallaxes/Tide.jpg', await stamp.encode('jpeg'))
  await emitProject(root, kind, packed, title, files)
}

async function emitProject(
  root: string,
  kind: Kind,
  packed: boolean,
  title: string,
  files: Map<string, Buffer>,
) {
  const ext = { ace: 'rvdata2', vx: 'rvdata', xp: 'rxdata' }[kind]
  const archive = { ace: 'Game.rgss3a', vx: 'Game.rgss2a', xp: 'Game.rgssad' }[kind]
  await mkdir(root, { recursive: true })
  await writeFile(
    join(root, 'Game.ini'),
    '[Game]\r\nTitle=' + title + '\r\nScripts=Data\\Scripts.' + ext + '\r\n',
  )
  if (packed) {
    await writeFile(join(root, archive), kind === 'ace' ? packV3(files) : packV1(files))
  } else
    for (const [path, bytes] of files) {
      const file = join(root, path)
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file, bytes)
    }
}
