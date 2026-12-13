import { createCanvas, type Canvas } from '@napi-rs/canvas'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

// Original 16 px pixel art. The panorama is cut into an eight-column WOLF
// tileset. Floating reeds, lanterns and the pond use separate map planes.
function festival() {
  const image = createCanvas(512, 208),
    c = image.getContext('2d')
  let seed = 146
  const rand = (limit: number) => (seed = (seed * 48271) % 2147483647) % limit
  const box = (x: number, y: number, w: number, h: number, color: string) => {
    c.fillStyle = color
    c.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h))
  }
  function oval(x: number, y: number, rx: number, ry: number, color: string) {
    for (let i = -ry; i <= ry; i++) {
      const d = Math.round(rx * Math.sqrt(1 - (i / (ry + 0.3)) ** 2))
      box(x - d, y + i, 2 * d + 1, 1, color)
    }
  }
  function glow(x: number, y: number, r: number) {
    oval(x, y, r, r, '#ff772511')
    oval(x, y, Math.ceil(r * 0.65), Math.ceil(r * 0.65), '#ffc14624')
  }
  const dark = '#181d34',
    indigo = '#293254',
    rose = '#bd4760',
    cream = '#fff3a0',
    yellow = '#ffb846'
  function lantern(x: number, y: number) {
    glow(x, y, 11)
    box(x - 2, y - 5, 5, 11, dark)
    box(x - 3, y - 3, 7, 7, '#dc443d')
    box(x - 2, y - 3, 5, 7, '#ff8030')
    box(x - 1, y - 3, 3, 6, cream)
    box(x, y + 5, 1, 3, rose)
  }
  function tree(x: number, y: number, pink = false) {
    oval(x, y, 14, 4, '#161a3555')
    box(x - 3, y - 28, 6, 29, dark)
    box(x - 2, y - 20, 2, 20, '#783c45')
    for (let i = 0; i < 14; i++) box(x + i * 0.65 - 2, y - 12 - i, 3, 3, dark)
    const colors = pink
      ? ['#502848', '#903259', '#dc5975', '#ffa584']
      : ['#102739', '#16404a', '#236063', '#41937a']
    for (let k = 0; k < 20; k++) {
      const a = x + rand(31) - 15,
        b = y - 18 - rand(20) + Math.floor(Math.abs(x - a) / 2)
      oval(a, b, 9, 7, colors[0])
      oval(a, b - 2, 9, 6, colors[1])
      oval(a - 2, b - 4, 6, 4, colors[2])
      for (let j = 0; j < 8; j++) box(a + rand(11) - 7, b - 8 + rand(6), rand(3) + 1, 1, colors[3])
    }
  }
  // Curved eaves, ridge caps, timber posts and lattice windows.
  function roof(cx: number, y: number, w: number, red: boolean) {
    const top = red ? '#c75648' : '#497790',
      mid = red ? '#923646' : '#354d72'
    box(cx - w / 2 + 5, y - 6, w - 10, 10, dark)
    for (let i = 0; i < w; i++) {
      const xx = cx - w / 2 + i
      const ratio = Math.abs((2 * i) / w - 1),
        lift = Math.round(8 * ratio ** 5)
      const start = Math.round(15 * Math.max(0, ratio * 2 - 1))
      box(xx, y - 17 + start - lift, 1, 20 - start, mid)
      if (i % 4 === 1) box(xx, y - 17 + start - lift, 1, 17 - start, top)
      box(xx, y - 18 + start - lift, 1, 2, top)
      box(xx, y - lift, 1, 2, dark)
      box(xx, y - lift - 1, 1, 1, '#cf9760')
      if (i % 4 === 1) box(xx, y + 1 - lift, 2, 1, '#a8704b')
    }
    box(cx - w / 4 - 4, y - 19, w / 2 + 8, 3, dark)
    box(cx - w / 4 - 3, y - 19, w / 2 + 6, 1, '#d48059')
  }
  function hall(cx: number, bottom: number, w: number, red = false) {
    const left = cx - w / 2
    box(left - 4, bottom - 4, w + 8, 5, '#30354e')
    box(left - 3, bottom - 4, w + 6, 2, '#8d7b78')
    box(left, bottom - 33, w, 29, '#4a263b')
    box(left + 2, bottom - 26, w - 4, 17, '#d96a37')
    for (let x = left + 3; x < left + w - 3; x += 4) {
      box(x, bottom - 24, 3, 12, rand(2) ? yellow : '#ffde79')
      box(x, bottom - 22, 3, 1, '#c97347')
      box(x, bottom - 17, 3, 1, '#c97347')
    }
    for (let x = left; x < left + w; x += 12) {
      box(x, bottom - 32, 3, 28, '#913340')
      box(x, bottom - 32, 1, 27, '#ee7350')
    }
    box(cx - 9, bottom - 27, 18, 23, '#281d32')
    box(cx - 7, bottom - 24, 13, 19, '#632b3a')
    for (let i = -6; i < 7; i += 3) box(cx + i, bottom - 23, 1, 17, '#954142')
    box(cx - 7, bottom - 22, 13, 1, '#b85841')
    box(cx - 7, bottom - 10, 13, 1, '#b85841')
    box(cx - 2, bottom - 15, 4, 2, yellow)
    roof(cx, bottom - 31, w + 16, red)
    lantern(left + 4, bottom - 22)
    lantern(left + w - 4, bottom - 22)
  }
  const sky = ['#342b58', '#654071', '#94517a', '#c56875', '#e4836f', '#ffb270', '#ffce80']
  for (let i = 0; i < sky.length; i++) box(0, i * 8, 512, 8, sky[i])
  for (let i = 0; i < 110; i++) box(rand(512), rand(49), 1, 1, '#ffd6ac')
  glow(154, 24, 21)
  oval(154, 24, 12, 12, '#ffeca5')
  for (let i = 0; i < 60; i++) box(rand(512), 16 + rand(36), 9 + rand(26), 1, '#ffd49566')
  for (let z = 0; z < 3; z++)
    for (let x = 0; x < 512; x++) {
      const y = 42 + 13 * z + 9 * Math.sin(x * 0.037 + z * 2) + 7 * Math.cos(x / 9) + rand(4)
      box(x, y, 1, 105 - y, ['#784468', '#46375a', '#292a48'][z])
    }
  // Grey flagstones and reddish paving on the path to the garden.
  box(0, 95, 512, 64, '#57485a')
  for (let j = 0; j < 10; j++)
    for (let i = -1; i < 38; i++) {
      const x = i * 14 + 7 * (j % 2),
        y = 95 + j * 6
      box(x, y, 13, 5, ['#84747a', '#716474', '#9c7c79', '#84717a'][rand(4)])
      box(x, y, 10 + rand(4), 1, '#bc8f7b')
      box(x + rand(10), y + rand(3) + 2, 2, 1, '#61536a')
    }
  for (let i = 0; i < 35; i++) tree(rand(512), 77 + rand(22), i % 5 === 0)
  hall(61, 106, 84)
  hall(154, 108, 60, true)
  hall(235, 106, 72)
  hall(382, 65, 48)
  hall(382, 86, 72, true)
  hall(382, 108, 96)
  for (const x of [5, 114, 197, 286, 309, 457, 501]) tree(x, 108 + rand(5), x === 114 || x === 309 || x === 457)
  for (let x = 0; x < 512; x++) {
    const y = 79 + Math.floor(9 * Math.sin(((x % 96) * Math.PI) / 96))
    box(x, y, 1, 1, dark)
    if (x % 96 === 0) box(x - 1, 75, 3, 42, dark)
    if (x % 16 === 8) lantern(x, y + 5)
  }
  for (let i = 0; i < 320; i++) box(rand(512), 104 + rand(34), 1 + rand(2), 1, i % 2 ? '#e78a7d' : '#ffd883')
  // Lantern reflections in the canal, river wall and timber docks.
  box(0, 141, 512, 67, '#173658')
  for (let i = 0; i < 1100; i++) box(rand(512), 143 + rand(65), rand(9) + 2, 1, rand(2) ? '#234867' : '#265775')
  for (let x = 24; x < 512; x += 48) {
    for (let i = 0; i < 45; i++)
      box(
        x + rand(10) - 6,
        150 + rand(45),
        1 + rand(5),
        1,
        ['#f3915a', '#f4bc58', '#b47565', '#7c5b6b'][rand(4)],
      )
  }
  box(0, 138, 512, 13, indigo)
  for (let i = 0; i < 40; i++) box(i * 13, 138, 12, 6, '#645568')
  box(0, 138, 512, 2, '#cb8966')
  box(0, 129, 512, 3, '#3e243c')
  box(0, 129, 512, 1, '#da6945')
  for (let x = 8; x < 512; x += 16) {
    box(x - 2, 126, 5, 14, dark)
    box(x - 1, 127, 2, 11, rose)
    box(x - 2, 125, 5, 2, '#dca760')
    if (x % 48 === 24) lantern(x, 121)
  }
  for (const x of [61, 154, 382]) {
    box(x - 22, 133, 46, 75, '#3c233d')
    for (let i = 0; i < 13; i++) {
      box(x - 18, 133 + i * 6, 37, 5, '#954453')
      box(x - 18, 133 + i * 6, 37, 1, '#ea8956')
      box(x - 16 + rand(18), 136 + i * 6, 10, 1, '#c7654d')
    }
    for (const a of [x - 21, x + 20]) {
      box(a, 128, 3, 80, '#da5943')
      for (const y of [131, 153, 175, 197]) {
        box(a - 2, y, 7, 7, dark)
        box(a - 1, y, 5, 3, yellow)
      }
    }
  }
  for (const x of [12, 104, 226, 280, 321, 436, 489]) tree(x, 215 + rand(6), x === 226 || x === 489)
  return image
}

function art(size: number) {
  function scale(source: Canvas) {
    const target = createCanvas((source.width * size) / 16, (source.height * size) / 16)
    const ctx = target.getContext('2d')
    ctx.imageSmoothingEnabled = false
    ctx.drawImage(source, 0, 0, target.width, target.height)
    return target.toBuffer('image/png')
  }
  const scene = festival(),
    atlas = createCanvas(128, 16 * 53),
    a = atlas.getContext('2d')
  for (let id = 0; id < 416; id++) {
    a.drawImage(
      scene,
      (id % 32) * 16,
      Math.floor(id / 32) * 16,
      16,
      16,
      (id % 8) * 16,
      Math.floor(id / 8) * 16,
      16,
      16,
    )
  }
  const tile = (id: number, x: number, y: number, w: number, h: number, color: string) => {
    a.fillStyle = color
    a.fillRect((id % 8) * 16 + x, 16 * 52 + y, w, h)
  }
  // Z1 reeds and Z2 floating lamps are separate transparent tiles.
  for (let i = 0; i < 6; i++) {
    tile(0, 2 + i * 2, 10 - (i % 3), 2, 5, '#174551')
    tile(0, 2 + i * 2, 9 - (i % 3), 1, 4, '#4c9b83')
    tile(0, 3 + i * 2, 8 - (i % 3), 1, 1, '#edb370')
  }
  tile(1, 4, 10, 8, 2, '#cc724a')
  tile(1, 3, 8, 10, 2, '#713448')
  tile(1, 5, 3, 6, 6, '#ff7e30')
  tile(1, 6, 4, 4, 4, '#fff4a4')
  tile(1, 5, 13, 5, 1, '#e29959')
  const strip = createCanvas(16, 80),
    c = strip.getContext('2d')
  const colors = ['#153b55', '#193f5d', '#1f4762', '#1a4463', '#234a6d']
  colors.forEach((color, row) => {
    c.fillStyle = color
    c.fillRect(0, row * 16 + 1, 16, 4)
    c.fillRect(0, row * 16 + 9, 16, 4)
    c.fillStyle = '#52a5ac'
    c.fillRect(row + 2, row * 16 + 6, 5, 1)
    c.fillRect(8 - row, row * 16 + 13, 6, 1)
  })
  return { atlas: scale(atlas), strip: scale(strip) }
}

const u = (...values: number[]) => Buffer.from(values)
function i(...values: number[]) {
  const bytes = Buffer.alloc(4 * values.length)
  values.forEach((v, n) => bytes.writeInt32LE(v, n * 4))
  return bytes
}
const s = (text: string) => Buffer.concat([i(Buffer.byteLength(text) + 1), Buffer.from(text), u(0)])
function command(args: number[], message?: string) {
  return Buffer.concat([u(args.length), i(...args), u(0, Number(!!message)), message ? s(message) : u(), u(0)])
}
function event(id: number, name: string, x: number, y: number, commands: Buffer[]) {
  return Buffer.concat([
    u(0x6f),
    i(12345, id),
    s(name),
    i(x, y, 1, 0),
    u(0x79),
    i(-1),
    s(''),
    u(2, 1, 255, 0),
    Buffer.alloc(43),
    i(0, commands.length + 1),
    ...commands,
    command([0]),
    i(4),
    u(0, 1, 1, 0, 0x7a, 0x70),
  ])
}

function sceneMap(id: number) {
  const street = id === 1,
    width = street ? 18 : 14,
    height = 13
  const grid = Buffer.alloc(width * height * 12)
  for (let x = 0; x < width; x++)
    for (let y = 0; y < height; y++) {
      const slot = x * height + y
      grid.writeInt32LE(y * 32 + x + (street ? 0 : 18), slot * 4)
      const pond = y >= 10 && y < 12 && (street ? x >= 12 && x < 17 : x >= 9 && x < 13)
      const middle = pond ? ((x + y) % 2 ? 200123 : 204321) : y === 8 && x % 3 === 1 ? 416 : 104444
      const lamp = y === 10 && (street ? [0, 6, 12, 15] : [0, 3, 9, 12]).includes(x)
      grid.writeInt32LE(middle, (width * height + slot) * 4)
      grid.writeInt32LE(lamp ? 417 : 100000, (2 * width * height + slot) * 4)
    }
  const events = [
    event(0, street ? '渡往月见庭' : '返回水街', street ? 17 : 0, 7, [
      command([130, -1, street ? 1 : 16, 7, street ? 2 : 1, 16]),
    ]),
    event(1, street ? '卖灯人' : '守庭人', street ? 6 : 8, 7, [command([101], '请带一盏水灯。')]),
    event(2, '宝箱', street ? 2 : 11, 6, []),
    event(3, '祈愿牌', street ? 11 : 5, 7, []),
  ]
  return Buffer.concat([
    Buffer.alloc(10),
    Buffer.from('WOLFM\0'),
    i(85, 100),
    u(0x66),
    s('なし'),
    i(0, width, height, events.length),
    grid,
    ...events,
    u(0x66),
  ])
}

function basicData(size: number) {
  const header = (version: number) => u(0, 87, 0, 0, 79, 76, 85, 70, 77, 0, version)
  const game = Buffer.concat([
    u(0, 87, 0, 0, 79, 76, 0, 70, 77, 85),
    i(22),
    u(size),
    Buffer.alloc(21),
    i(8),
    s('雾港灯会'),
    s(''),
    i(0),
    ...Array.from({ length: 5 }, () => s('')),
    Buffer.alloc(29000),
    u(0xc4),
  ])
  const flags = Buffer.alloc((32 + 424) * 4)
  const flag = (n: number, f: number) => flags.writeInt32LE(f, n * 4)
  flag(1, 15)
  for (let n = 0; n < 416; n++) flag(32 + n, Math.floor(n / 32) < 6 || Math.floor(n / 32) > 8 ? 15 : 0)
  flag(32 + 416, 0x200)
  flag(32 + 417, 0x210)
  const set = Buffer.concat([
    header(0xd3),
    i(1),
    s('水街'),
    s('MapChip/Festival.png'),
    s('MapChip/Canal.png'),
    ...Array.from({ length: 30 }, () => s('')),
    u(255),
    i(456),
    Buffer.alloc(456),
    u(255),
    i(456),
    flags,
    u(0xcf),
  ])
  const sys = Buffer.concat([
    header(0xc4),
    i(1, -2, 0, 1, 2000, 3),
    s(''),
    s('MapData/Water.mps'),
    s('MapData/Moon.mps'),
    u(0xc4),
  ])
  const project = Buffer.concat([i(1), s('地图'), i(1), s('文件'), i(3), s(''), s('风铃水街'), s('月见庭')])
  const tree = Buffer.concat([Buffer.alloc(10), u(0x90), i(2, -1, 1, 1, 2), u(0xbc)])
  return { game, set, sys, project, tree }
}

export function wolfFiles(size = 32): Record<string, Buffer> {
  const { game, set, sys, project, tree } = basicData(size)
  const { atlas, strip } = art(size)
  return {
    'BasicData/Game.dat': game,
    'BasicData/TileSetData.dat': set,
    'BasicData/SysDatabase.dat': sys,
    'BasicData/SysDatabase.project': project,
    'BasicData/MapTree.dat': tree,
    'MapChip/Festival.png': atlas,
    'MapChip/Canal.png': strip,
    'MapData/Water.mps': sceneMap(1),
    'MapData/Moon.mps': sceneMap(2),
  }
}

export async function generateWolf(root: string, size = 32) {
  for (const [key, data] of Object.entries(wolfFiles(size))) {
    const path = join(root, 'Data', key)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, data)
  }
}
