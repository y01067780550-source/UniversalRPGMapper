import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { crc32, deflateSync } from 'node:zlib'

export function ber(value: number): Buffer {
  const bytes = [value & 127]
  while ((value >>>= 7)) bytes.unshift(128 | (value & 127))
  return Buffer.from(bytes)
}
const end = Buffer.alloc(1)
const cat = (...bytes: Buffer[]) => Buffer.concat(bytes)
const blob = (bytes: Buffer) => cat(ber(bytes.length), bytes)
const header = (text: string) => blob(Buffer.from(text))
type Row = Record<number, Buffer | string | number>
export function fields(row: Row) {
  return cat(
    ...Object.entries(row).map(([key, value]) =>
      cat(ber(+key), blob(typeof value === 'number' ? ber(value) : Buffer.from(value))),
    ),
    end,
  )
}
export function records(rows: Record<number, Row>) {
  const entries = Object.entries(rows)
  return cat(ber(entries.length), ...entries.map(([id, row]) => cat(ber(+id), fields(row))))
}
export function words(values: number[]) {
  const bytes = Buffer.alloc(values.length * 2)
  values.forEach((v, i) => bytes.writeUInt16LE(v, i * 2))
  return bytes
}
export function command(code: number, ...args: number[]) {
  return cat(ber(code), end, end, ber(args.length), ...args.map(ber))
}

// Original indexed pixel art. The transparent index has a conspicuous RGB
// value so an incorrect palette conversion is obvious in rendered maps.
export function meadowChips() {
  const palette = Buffer.alloc(768)
  const colors = [
    'ff00ff',
    '8db958',
    'a5ca68',
    '7aaa51',
    'c7db74',
    '467e4a',
    '2c6647',
    '1c4841',
    '247c99',
    '2999ad',
    '4cbdbe',
    '8ee4d1',
    'e0f9d9',
    '559b61',
    '376a52',
    '7a5139',
    'dcb575',
    'f2d28a',
    'b98c5c',
    '9f6b44',
    '674445',
    '3b3540',
    'fff2c0',
    'ffe187',
    'c15438',
    'ed7946',
    '9a3931',
    '6f3834',
    'fbac4c',
    'ea5672',
    '34718a',
    'ffd34e',
  ]
  colors.forEach((hex, i) => palette.write(hex, i * 3, 'hex'))
  const pixels = Buffer.alloc(480 * 256)
  let seed = 39
  const rnd = (n: number) => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) % n
  function art(col: number, row: number, w = 1, h = 1) {
    function dot(x: number, y: number, c: number) {
      x = Math.round(x)
      y = Math.round(y)
      if (x >= 0 && y >= 0 && x < w * 16 && y < h * 16) pixels[(row * 16 + y) * 480 + col * 16 + x] = c
    }
    function box(x: number, y: number, b: number, t: number, c: number) {
      for (let j = 0; j < t; j++) for (let i = 0; i < b; i++) dot(x + i, y + j, c)
    }
    function oval(x: number, y: number, rx: number, ry: number, c: number) {
      for (let j = -ry; j <= ry; j++) {
        const a = Math.floor(rx * Math.sqrt(1 - (j / ry) ** 2))
        box(x - a, y + j, a * 2 + 1, 1, c)
      }
    }
    function turf() {
      box(0, 0, 16, 16, 1)
      for (let j = 0; j < 19; j++) box(rnd(17), rnd(17), rnd(3) + 1, 1, j % 2 ? 2 : 3)
    }
    return { dot, box, oval, turf }
  }
  for (let i = 0; i < 6; i++) {
    const a = art(12 + i, 0)
    a.turf()
    if (i > 2)
      for (let f = 0; f < 3; f++) {
        const x = rnd(12) + 2,
          y = rnd(10) + 2
        a.box(x, y, 1, 4, 5)
        a.box(x - 1, y, 3, 2, [22, 29, 31][i - 3])
        a.dot(x, y - 1, 22)
      }
  }
  // D group 0: nine independent edge cells and the inward corners.
  for (let j = 0; j < 4; j++)
    for (let i = 0; i < 3; i++) {
      const a = art(i, 8 + j)
      a.turf()
      for (let y = 0; y < 16; y++)
        for (let x = 0; x < 16; x++) {
          const d =
            j === 0
              ? Math.max(Math.min(x, 15 - x), Math.min(y, 15 - y))
              : Math.min(i === 0 ? x : i === 1 ? 16 : 15 - x, j === 1 ? y : j === 2 ? 16 : 15 - y)
          if (d >= 3) a.dot(x, y, d === 3 ? 18 : rnd(12) === 0 ? 17 : 16)
        }
    }
  for (let i = 0; i < 3; i++)
    for (let j = 0; j < 8; j++) {
      const a = art(i, j)
      a.box(0, 0, 16, 16, j === 4 ? 9 : j >= 5 ? 8 : 10)
      for (let v = 0; v < 4; v++) a.box((2 + v * 7 + i * 2) % 16, 2 + v * 4, 4, 1, j >= 5 ? 9 : 11)
      if (j === 1)
        for (const x of [0, 15]) {
          const sign = x ? -1 : 1
          for (let y = 0; y < 16; y++) {
            for (let k = 0; k < 5; k++) a.dot(x + sign * k, y, [1, 1, 3, 19, 15][k])
            a.dot(x + sign * (5 + ((y + i) % 5 === 0 ? 1 : 0)), y, 12)
          }
        }
      if (j >= 4) {
        const b = art(i + 3, j)
        b.turf()
        b.oval(7, 11, 6, 3, 3)
        b.box(7, 6, 1, 5, 5)
        b.oval(7 + (j === 6 ? 1 : 0), 6, 3, 3, [29, 22, 31][i])
        b.oval(7, 5, 1, 1, 22)
      }
    }
  // F0 remains transparent. F1..4 are a two-cell tree with a shadow.
  const t = art(19, 8, 2, 2)
  t.oval(16, 27, 14, 4, 5)
  t.box(12, 16, 8, 13, 20)
  t.box(14, 18, 3, 11, 19)
  for (const [x, y, r] of [
    [9, 16, 9],
    [21, 16, 10],
    [15, 11, 11],
  ]) {
    t.oval(x, y, r, r, 7)
    t.oval(x, y - 1, r - 1, r - 1, 6)
    t.oval(x - 1, y - 3, r - 2, r - 3, 5)
    t.oval(x - 2, y - 5, r - 4, r - 5, 3)
    t.box(x - 4, y - 7, 4, 2, 2)
  }
  const b = art(21, 8, 1, 2)
  b.box(0, 0, 16, 32, 20)
  for (let x = 0; x < 16; x += 4) {
    b.box(x, 2, 3, 27, 19)
    b.box(x, 3, 1, 25, 16)
    b.box(x, 8, 2, 7, 18)
  }
  for (const y of [1, 28]) {
    b.box(0, y, 16, 3, 15)
    b.box(0, y, 16, 1, 17)
    b.box(1, y, 3, 3, 21)
    b.box(1, y, 2, 2, 18)
  }
  const f = art(22, 8)
  f.box(0, 5, 16, 6, 20)
  f.box(0, 5, 16, 2, 17)
  f.box(0, 7, 16, 2, 19)
  f.box(3, 2, 7, 13, 15)
  f.box(4, 1, 5, 11, 18)
  f.box(4, 1, 5, 2, 17)
  const wheat = art(13, 1)
  wheat.box(0, 0, 16, 16, 18)
  for (let x = 1; x < 16; x += 4)
    for (let y = 1; y < 16; y += 8) {
      wheat.box(x, y, 1, 8, 19)
      wheat.box(x - 1, y, 3, 4, 31)
      wheat.box(x - 1, y, 1, 3, 17)
      wheat.box(x, y, 1, 2, 22)
    }
  function house(mill: boolean) {
    const a = art(24, mill ? 0 : 7, 6, 7)
    const left = mill ? 27 : 10,
      right = 96 - left
    a.oval(48, 104, 46, 7, 5)
    a.oval(47, 102, 43, 6, 6)
    const top = mill ? 40 : 68
    a.box(left, top, right - left, 105 - top, 21)
    a.box(left + 2, top, right - left - 4, 102 - top, 16)
    a.box(left + 3, top, right - left - 13, 98 - top, 22)
    for (let y = top + 4; y < 100; y += 7) a.box(right - 11, y, 5, 2, 18)
    a.box(left + 4, top, 4, 103 - top, 15)
    a.box(right - 8, top, 4, 103 - top, 15)
    a.box(left, top, right - left, 7, 19)
    if (!mill) {
      a.box(66, 28, 11, 27, 20)
      a.box(64, 27, 15, 5, 15)
      a.box(64, 27, 15, 2, 18)
    }
    for (let y = 0; y < 32; y++) {
      const half = mill ? 3 + Math.floor(y * 0.78) : 25 + Math.floor(y * 0.69)
      a.box(48 - half, top - 32 + y, half * 2, 1, 27)
      a.box(50 - half, top - 32 + y, half * 2 - 5, 1, y % 5 === 4 ? 26 : 24)
      a.box(51 - half, top - 32 + y, half * 2 - 12, 1, y % 5 === 4 ? 24 : 25)
    }
    a.box(left - 7, top - 1, right - left + 14, 4, 20)
    a.box(left - 7, top - 1, right - left + 14, 1, 28)
    a.box(39, 81, 18, 24, 21)
    a.box(41, 83, 14, 21, 15)
    for (let x = 42; x < 55; x += 4) a.box(x, 84, 3, 19, 19)
    a.box(51, 94, 2, 2, 31)
    a.box(36, 103, 24, 3, 18)
    a.box(35, 106, 26, 2, 16)
    for (const x of mill ? [48] : [25, 71]) {
      const y = mill ? 65 : 85
      a.box(x - 7, y - 8, 14, 15, 20)
      a.box(x - 5, y - 6, 10, 11, 28)
      a.box(x - 5, y - 6, 10, 7, 23)
      a.box(x - 1, y - 7, 2, 13, 15)
      a.box(x - 6, y - 2, 12, 2, 15)
      a.box(x - 9, y + 6, 18, 3, 19)
    }
    if (!mill) return
    for (const [u, v] of [
      [1, 1],
      [1, -1],
      [-1, -1],
      [-1, 1],
    ]) {
      for (let i = 0; i < 32; i++)
        for (let j = i < 9 ? -1 : -8; j < 2; j++) {
          const color = j === 1 || j === -1 || i === 31 || i === 9 ? 20 : j === 0 ? 18 : i % 6 === 0 ? 16 : 22
          a.box(48 + u * i + v * j, 40 + v * i - u * j, 2, 2, color)
        }
    }
    a.oval(48, 40, 6, 6, 21)
    a.oval(48, 39, 4, 4, 19)
    a.oval(47, 38, 2, 2, 23)
  }
  house(true)
  house(false)
  const xyz = cat(Buffer.from('XYZ1'), words([480, 256]), deflateSync(cat(palette, pixels)))
  const bmp = Buffer.alloc(54 + 1024 + pixels.length)
  bmp.write('BM')
  for (const [at, value] of [
    [2, bmp.length],
    [10, 1078],
    [14, 40],
    [18, 480],
    [22, 256],
    [34, pixels.length],
    [46, 256],
  ])
    bmp.writeUInt32LE(value, at)
  bmp.writeUInt16LE(1, 26)
  bmp.writeUInt16LE(8, 28)
  for (let i = 0; i < 256; i++) for (let j = 0; j < 3; j++) bmp[54 + i * 4 + j] = palette[i * 3 + 2 - j]
  for (let y = 0; y < 256; y++) pixels.copy(bmp, 1078 + 480 * (255 - y), y * 480, (y + 1) * 480)
  // Deliberately give indices 0 and 1 the same RGB in the PNG, so only
  // addressing transparency by palette index yields the same image as XYZ.
  function chunk(name: string, bytes: Buffer) {
    const result = Buffer.alloc(bytes.length + 12)
    result.writeUInt32BE(bytes.length, 0)
    result.write(name, 4)
    bytes.copy(result, 8)
    result.writeUInt32BE(crc32(result.subarray(4, -4)), result.length - 4)
    return result
  }
  const raw = Buffer.alloc(481 * 256)
  for (let i = 0; i < 256; i++) pixels.copy(raw, i * 481 + 1, i * 480, i * 480 + 480)
  palette.copy(palette, 0, 3, 6)
  const png = cat(
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', Buffer.from('000001e0000001000803000000', 'hex')),
    chunk('PLTE', palette),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  )
  return { xyz, bmp, png }
}

function meadow(id: number) {
  const mill = id === 1,
    width = mill ? 24 : 20,
    height = 16,
    river = mill ? 14 : 5,
    door = mill ? 7 : 14
  const bottom: number[] = [],
    top = Array<number>(width * height).fill(10000)
  const at = (x: number, y: number) => y * width + x
  const path = (x: number, y: number) =>
    y === 9 || y === 10 || ((x === door - 1 || x === door) && y >= 7 && y < 13)
  const shape = [0, 16, 20, 34, 24, 32, 36, 42, 28, 40, 33, 43, 38, 44, 45, 46]
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const v = (x * 117 + y * 13 + x * y * 7) % 43
      let tile = v < 40 ? 5000 + (v % 3) : 5003 + (v % 3)
      if (path(x, y)) {
        const mask =
          Number(!path(x - 1, y)) +
          2 * Number(!path(x, y - 1)) +
          4 * Number(!path(x + 1, y)) +
          8 * Number(!path(x, y + 1))
        tile = 4000 + shape[mask]
      } else if (v === 17) tile = 3000
      if (x >= river && x < river + 4) tile = [16, y % 3 ? 0 : 50, 2000, 24][x - river]
      if ((y === 9 || y === 10) && x >= river - 1 && x <= river + 4) top[at(x, y)] = y === 9 ? 10003 : 10009
      if (x >= door - 5 && x <= door + 4 && y === 12) top[at(x, y)] = 10004
      if (x >= door - 5 && x <= door + 4 && y > 12) tile = 5007
      bottom.push(tile)
    }
  function stamp(x: number, y: number, n: number, w: number, h: number) {
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) top[at(x + i, y + j)] = 10000 + n + j * 6 + i
  }
  stamp(door - 3, 1, mill ? 48 : 90, 6, 7)
  for (const [x, y] of mill
    ? [
        [0, 0],
        [2, 1],
        [0, 3],
        [1, 6],
        [10, 1],
        [12, 0],
        [10, 5],
        [19, 0],
        [21, 1],
        [20, 5],
        [22, 6],
        [19, 12],
        [21, 13],
        [22, 11],
        [0, 13],
      ]
    : [
        [0, 0],
        [2, 1],
        [0, 3],
        [2, 5],
        [9, 1],
        [17, 0],
        [18, 3],
        [17, 6],
        [0, 12],
        [2, 13],
        [18, 12],
      ])
    stamp(x, y, 1, 2, 2)
  const jump = command(10810, mill ? 2 : 1, mill ? 1 : 22, 9, 0)
  const page = (actions: Buffer, graphic = '') => ({
    21: graphic,
    33: 1,
    51: actions.length + 4,
    52: cat(actions, Buffer.alloc(4)),
  })
  const events = records({
    1: {
      1: mill ? '前往溪畔小屋' : '前往风车草甸',
      2: mill ? 23 : 0,
      3: 9,
      5: records({ 1: page(jump), 2: page(jump) }),
    },
    2: {
      1: mill ? '磨坊主' : '采花人',
      2: door + 1,
      3: 8,
      5: records({ 1: page(command(10110), 'Villager') }),
    },
    3: { 1: '宝箱', 2: mill ? 21 : 2, 3: 7, 5: records({ 1: page(Buffer.alloc(0)) }) },
  })
  return cat(
    header('LcfMapUnit'),
    fields({ 1: id, 2: width, 3: height, 71: words(bottom), 72: words(top), 81: events, 91: 1 }),
  )
}

export async function generateRm2k(root: string, version: 2000 | 2003 = 2003) {
  await mkdir(join(root, 'ChipSet'), { recursive: true })
  const { xyz, bmp, png } = meadowChips()
  const lower = Buffer.alloc(162, 15),
    upper = Buffer.alloc(144, 31)
  lower.fill(0, 0, 3)
  upper[3] = upper[9] = 15
  for (const i of [4, 7, 8]) upper[i] = 16
  const chip = { 3: words(Array(162).fill(1)), 4: lower, 5: upper }
  const sets = records({
    1: { 1: '风车草地', 2: 'Meadow', ...chip },
    2: { 1: '溪畔', 2: 'Brook', ...chip, 11: 1, 12: 1 },
  })
  const db = cat(header('LcfDataBase'), fields({ 20: sets, 22: fields({ 10: version }) }))
  const info = records({
    0: { 1: 'Root', 4: 0 },
    1: { 1: '风车草甸', 4: 1 },
    2: { 1: '溪畔小屋', 2: 1, 4: 1 },
    3: { 1: '草地相遇区域', 2: 1, 4: 2 },
  })
  const tree = cat(header('LcfMapTree'), info, Buffer.from([4, 0, 1, 2, 3, 1]), fields({ 1: 1, 2: 5, 3: 9 }))
  const files: Record<string, string | Buffer> = {
    'RPG_RT.ini': '[RPG_RT]\r\nGameTitle=风车谷纪行\r\n[EasyRPG]\r\nEncoding=UTF-8\r\n',
    'RPG_RT.lmt': tree,
    'RPG_RT.ldb': db,
    'Map0001.lmu': meadow(1),
    'Map0002.lmu': meadow(2),
    'ChipSet/Meadow.xyz': xyz,
    ...(version === 2000 ? { 'ChipSet/Brook.png': png } : { 'ChipSet/Brook.bmp': bmp }),
  }
  await Promise.all(Object.entries(files).map(([file, content]) => writeFile(join(root, file), content)))
}
