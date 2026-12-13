import { createCanvas, type Canvas } from '@napi-rs/canvas'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

// Independent, original artwork at 16 logical pixels per tile, scaled 3x.
// No imports from the parsers, engine tables or production rendering pipeline.
function studio(w: number, h: number) {
  const image = createCanvas(w, h),
    ctx = image.getContext('2d')
  const r = (x: number, y: number, width: number, height: number, color: string) => {
    ctx.fillStyle = color
    ctx.fillRect(Math.round(x), Math.round(y), width, height)
  }
  function oval(x: number, y: number, rx: number, ry: number, color: string) {
    for (let j = -ry; j <= ry; j++) {
      const half = Math.round(rx * Math.sqrt(1 - (j / (ry + 0.4)) ** 2))
      r(x - half, y + j, 2 * half + 1, 1, color)
    }
  }
  let seed = 23767
  const rnd = (n: number) => (seed = (seed * 16807) % 2147483647) % n
  function sea(y: number) {
    r(0, y, w, h - y, '#164471')
    for (let i = 0; i < w * 3; i++)
      r(rnd(w), y + rnd(h - y), 2 + rnd(12), 1, ['#245d8c', '#27597b', '#4397ae', '#1e315c'][rnd(4)])
  }
  function lamp(x: number, y: number) {
    oval(x, y, 12, 12, '#ffb33519')
    oval(x, y, 7, 7, '#ffcc6033')
    r(x - 3, y - 5, 7, 11, '#2f2940')
    r(x - 4, y - 3, 9, 7, '#a45342')
    r(x - 3, y - 3, 7, 7, '#ff963b')
    r(x - 2, y - 2, 5, 5, '#fff9ae')
  }
  return { image, r, oval, rnd, sea, lamp }
}
function triple(src: Canvas) {
  const canvas = createCanvas(src.width * 3, src.height * 3)
  const c = canvas.getContext('2d')
  c.imageSmoothingEnabled = false
  c.drawImage(src, 0, 0, canvas.width, canvas.height)
  return canvas.toBuffer('image/png')
}

function skyline() {
  // Slightly larger than the map: neither scaling-to-fit nor centering can
  // produce the intended pixels on the first or last row of this background.
  const { image, r, oval, rnd, sea, lamp } = studio(304, 208)
  const sky = [
    '#161f4c',
    '#272761',
    '#3a3274',
    '#614389',
    '#7c518c',
    '#a06294',
    '#cd7290',
    '#f89684',
    '#ffbc7c',
  ]
  sky.forEach((color, i) => r(0, 12 * i, 304, 12, color))
  for (let i = 0; i < 160; i++) r(rnd(304), rnd(85), 1, 1, '#ffedd0')
  for (const [x, y] of [
    [23, 38],
    [101, 16],
    [138, 51],
    [262, 32],
  ]) {
    r(x - 2, y, 5, 1, '#a9d5ff')
    r(x, y - 2, 1, 5, '#fffed7')
  }
  oval(207, 52, 36, 36, '#ffb67824')
  oval(207, 52, 28, 28, '#ffbc8e44')
  oval(207, 52, 21, 21, '#fff2b7')
  for (let i = 0; i < 49; i++) r(rnd(284), 53 + rnd(45), rnd(38) + 6, 1, '#ffad9566')
  for (let x = 0; x < 304; x++) {
    const y = Math.round(89 + 5 * Math.sin(x / 9) + 4 * Math.sin(x / 17)) + rnd(3)
    r(x, y, 1, 108 - y, '#554677')
    r(x, y + 10, 1, 10, '#2e375e')
  }
  sea(106)
  for (let i = 0; i < 140; i++) r(177 + rnd(58), 106 + rnd(30), 2 + rnd(11), 1, rnd(2) ? '#ffb06d' : '#ffd78a')
  for (const [x, y] of [
    [154, 54],
    [166, 48],
    [179, 57],
    [250, 37],
  ]) {
    r(x - 3, y, 2, 1, '#252448')
    r(x - 1, y + 1, 3, 1, '#252448')
    r(x + 2, y, 2, 1, '#252448')
  }
  for (let i = 0; i < 55; i++) {
    const x = rnd(146),
      y = 109 + rnd(33)
    oval(x, y, 20, 10, '#212942')
    oval(x, y - 3, 18, 8, '#424165')
    oval(x - 2, y - 6, 13, 4, '#625b80')
  }
  // Light beam behind the beacon, a striped tower and an adjoining jetty.
  for (let i = 0; i < 119; i++) {
    const dy = Math.floor(i / 8)
    r(92 + i, 47 - dy * 2, 1, 6 + dy, '#ffcf6550')
  }
  for (let y = 0; y < 78; y++) {
    const half = 12 + Math.floor(y / 11)
    r(80 - half, 52 + y, half * 2, 1, '#192240')
    r(82 - half, 52 + y, half * 2 - 4, 1, y % 34 < 17 ? '#ba414d' : '#a6b5cb')
    r(90 - half, 52 + y, half * 2 - 13, 1, y % 34 < 17 ? '#eb6854' : '#ffe3aa')
  }
  for (const y of [65, 87, 108]) {
    r(76, y, 7, 9, '#402847')
    r(78, y + 1, 3, 5, '#ffcf6b')
  }
  r(62, 54, 36, 5, '#272640')
  r(67, 39, 26, 15, '#242640')
  r(69, 40, 22, 12, '#ffb441')
  r(71, 41, 18, 9, '#fff9a9')
  for (let x = 73; x <= 89; x += 8) r(x, 39, 2, 15, '#684354')
  for (let i = 0; i < 11; i++) r(76 - i, 28 + i, 8 + 2 * i, 1, i % 2 ? '#b64351' : '#e26256')
  r(79, 19, 2, 10, '#252746')
  r(81, 20, 10, 5, '#ff975a')
  lamp(80, 45)
  for (let x = 0; x < 304; x += 13) {
    r(x, 132, 12, 16, '#88505f')
    r(x, 132, 12, 2, '#e8a176')
    r(x + 1, 137 + rnd(6), 9, 1, '#633949')
    r(x, 147, 13, 5, '#382741')
    if (x % 39 === 0) {
      r(x, 118, 4, 47, '#4a3149')
      lamp(x + 2, 115)
    }
  }
  for (let i = 0; i < 36; i++) {
    const x = rnd(183),
      y = 175 + rnd(30)
    oval(x, y, 11, 8, '#10233f')
    oval(x - 1, y - 3, 9, 5, '#1c4860')
    r(x - 6, y - 7, 7, 1, '#418487')
  }
  // Known landmarks immediately inside and outside the logical crop.
  r(0, 0, 2, 2, '#161f4c')
  r(286, 190, 2, 2, '#328aa0')
  r(288, 0, 16, 208, '#c52772')
  r(0, 192, 304, 16, '#c52772')
  return triple(image)
}

function bridge() {
  const { image, r, rnd, sea, lamp } = studio(256, 112)
  sea(0)
  for (let x = 0; x < 256; x += 8) {
    r(x, 33, 7, 47, '#95544d')
    r(x, 33, 1, 47, '#ce8b61')
    r(x, 34, 7, 3, '#d88e59')
    r(x, 76, 7, 4, '#683e44')
    for (let i = 0; i < 6; i++) r(x + 1 + rnd(5), 37 + rnd(30), 1, 3 + rnd(6), '#b36d53')
  }
  for (const y of [32, 75]) {
    r(0, y, 256, 4, '#422c43')
    r(0, y, 256, 1, '#ed9969')
    for (let x = 8; x < 256; x += 16) {
      r(x - 2, y - 5, 5, 15, '#4c2b40')
      r(x - 1, y - 4, 3, 10, '#a25d4a')
      if ((x - 8) % 48 === 0) lamp(x, y - 10)
    }
  }
  for (let x = 0; x < 16; x++) r(x * 16 + 7, 55, 3, 3, x % 2 ? '#e4a670' : '#754651')
  return image
}

function room() {
  const { image, r, rnd, oval, lamp } = studio(256, 192)
  r(0, 0, 256, 192, '#331f3c')
  for (let y = 6; y < 190; y += 8)
    for (let x = 4; x <= 240; x += 16) {
      r(x, y, 15, 7, ['#734148', '#82444c', '#985052'][rnd(3)])
      r(x + 1, y, 12, 1, '#cc805d')
      r(x + 1 + rnd(6), y + 2 + rnd(4), 6, 1, '#633948')
    }
  for (let x = 0; x < 256; x += 16) {
    r(x, 0, 15, 48, '#502f43')
    r(x, 2, 15, 1, '#bd7052')
    r(x + 2, 13, 6, 1, '#783b47')
  }
  for (const x of [23, 111, 199]) {
    r(x, 7, 34, 38, '#271f36')
    r(x + 3, 9, 28, 32, '#4d5992')
    r(x + 3, 27, 28, 12, '#c07889')
    r(x + 3, 37, 28, 4, '#ffb169')
    r(x + 16, 9, 2, 32, '#332038')
    r(x, 22, 34, 3, '#332038')
    r(x - 2, 44, 38, 3, '#cf835b')
    lamp(x + 41, 24)
  }
  r(19, 67, 218, 69, '#3e2841')
  r(21, 69, 214, 65, '#c08452')
  r(24, 72, 208, 59, '#25696c')
  r(27, 76, 202, 51, '#143e56')
  for (let x = 32; x < 235; x += 16) for (const y of [72, 129]) r(x, y, 5, 2, '#e7bc77')
  for (const x of [34, 128, 214]) {
    oval(x, 157, 14, 6, '#382238')
    oval(x, 153, 14, 7, '#99614d')
    oval(x, 150, 14, 7, '#d28754')
    lamp(x, 146)
  }
  return image
}

function sheet(art: Canvas, start: number) {
  const { image, r } = studio(256, 256)
  const ctx = image.getContext('2d')
  for (let index = 0; index < (art.width * art.height) / 256; index++) {
    const id = start + index
    const dx = (id % 8) * 16 + (id >= 128 ? 128 : 0),
      dy = Math.floor((id % 128) / 8) * 16
    ctx.drawImage(art, (index % 16) * 16, Math.floor(index / 16) * 16, 16, 16, dx, dy, 16, 16)
  }
  if (start === 1) {
    // B tile 129 is not present in any map layer. Only a tile event uses it.
    r(144, 1, 16, 15, '#332033')
    r(145, 2, 14, 12, '#b95632')
    r(146, 3, 12, 2, '#ffae35')
    r(145, 7, 14, 3, '#613141')
    r(150, 6, 4, 5, '#ffe066')
    r(146, 11, 2, 3, '#ffc15f')
    r(156, 11, 2, 3, '#ffc15f')
  }
  return triple(image)
}

// Each target frame is drawn at its independent absolute sheet coordinate.
// All unused frames are opaque magenta so a wrong actor or pose is obvious.
function sprites(type: 'door' | 'monster' | 'keeper') {
  const big = type === 'monster'
  const w = big ? 40 : type === 'door' ? 16 : 12,
    h = big ? 32 : 16
  const { image, oval, r } = studio(w * (big ? 3 : 12), h * (big ? 4 : 8))
  r(0, 0, image.width, image.height, '#dd0c80')
  const ctx = image.getContext('2d')
  if (type === 'door') {
    ctx.translate(5 * w, 6 * h)
    r(0, 0, w, h, '#152742')
    r(1, 1, 14, 15, '#c08758')
    r(2, 2, 12, 14, '#498c86')
    r(3, 3, 10, 13, '#2ebfa0')
    r(6, 4, 4, 3, '#ffee83')
    r(3, 10, 10, 1, '#205669')
    r(11, 8, 2, 2, '#ffbe41')
  } else if (big) {
    ctx.translate(2 * w, h)
    ctx.clearRect(0, 0, w, h)
    for (let i = 0; i < 17; i++) {
      r(i, 5 + Math.floor(i / 3), 1, 12, '#396bb6')
      r(39 - i, 5 + Math.floor(i / 3), 1, 12, '#396bb6')
      r(i, 5 + Math.floor(i / 3), 1, 2, '#a2f6ef')
      r(39 - i, 5 + Math.floor(i / 3), 1, 2, '#a2f6ef')
    }
    oval(20, 19, 11, 11, '#192441')
    oval(20, 18, 10, 10, '#438de6')
    oval(20, 21, 7, 6, '#91e8eb')
    oval(20, 10, 10, 8, '#488ce3')
    for (const x of [12, 25]) {
      r(x, 0, 3, 7, '#ffc55c')
      r(x + 1, 8, 3, 5, '#182e4e')
      r(x + 1, 9, 2, 2, '#effafa')
      r(x - 1, 29, 6, 3, '#e7a855')
    }
    r(18, 11, 5, 3, '#ffae35')
    r(18, 23, 4, 4, '#3f86da')
  } else {
    ctx.translate(6 * w, 7 * h)
    ctx.clearRect(0, 0, w, h)
    r(2, 0, 8, 2, '#ffe580')
    r(0, 2, 12, 3, '#ec8856')
    r(2, 5, 8, 4, '#753844')
    r(3, 5, 6, 2, '#a35649')
    r(1, 8, 10, 5, '#df4250')
    r(4, 8, 4, 5, '#fd674d')
    r(2, 13, 8, 2, '#472441')
    r(2, 15, 8, 1, '#ffb560')
  }
  return triple(image)
}

const key = '42e9c1beac83491da0528f4207f6518c'
function encrypt(png: Buffer) {
  const mask = Buffer.from(key, 'hex'),
    body = Buffer.from(png)
  for (let j = 0; j < 16; j++) body[j] ^= mask[j]
  return Buffer.concat([Buffer.from('5250474d560000000003010000000000', 'hex'), body])
}

const command = (code: number, ...parameters: (string | number)[]) => ({ code, indent: 0, parameters })
const transfer = (target: number, x: number, y: number) => command(201, 0, target, x, y, 2, 0)
const picture = (index: number) => command(231, index, 'Story' + index, 0, 0, 0, 0, 100, 100, 255, 0)
const image = (characterName = '', characterIndex = 0, direction = 2, pattern = 1, tileId = 0) => ({
  characterName,
  characterIndex,
  direction,
  pattern,
  tileId,
})
const page = (graphic = image(), commands: ReturnType<typeof command>[] = [], conditional = false) => ({
  image: graphic,
  conditions: { switch1Valid: conditional, switch1Id: 1 },
  priorityType: 1,
  trigger: 0,
  list: [...commands, command(0)],
})
const event = (id: number, name: string, x: number, y: number, ...pages: ReturnType<typeof page>[]) => ({
  id,
  name,
  x,
  y,
  note: '',
  pages,
})
const door = (id: number, label: string, x: number, y: number, to: number, tx: number, ty: number) =>
  event(id, label, x, y, page(image(), [transfer(to, tx, ty)]))

export async function generateVisualFixture(root: string, kind: 'mv' | 'mz') {
  const base = kind === 'mv' ? join(root, 'www') : root
  const db = join(base, 'data')
  await mkdir(db, { recursive: true })
  const save = (file: string, data: unknown) => writeFile(join(db, file + '.json'), JSON.stringify(data))
  const suffix = kind === 'mv' ? '.rpgmvp' : '.png_'
  async function asset(folder: string, name: string, bytes: Buffer, encrypted = true) {
    const directory = join(base, 'img', folder)
    await mkdir(directory, { recursive: true })
    await writeFile(join(directory, name + (encrypted ? suffix : '.PNG')), encrypted ? encrypt(bytes) : bytes)
  }
  await asset('parallaxes', '!sKyLiNe', skyline())
  await asset('tilesets', 'Bridge', sheet(bridge(), 1))
  await asset('tilesets', 'Cabin', sheet(room(), 0), false)
  await asset('characters', '!dOOr', sprites('door'))
  await asset('characters', '$BigMonster', sprites('monster'))
  await asset('characters', 'PeOpLe', sprites('keeper'), false)

  const names = ['星落灯塔', '序章中枢', '潮汐长桥', '守塔人小屋', '空白草稿']
  const flags = new Array<number>(8192).fill(0)
  flags[0] = 16
  flags[1] = 15
  await save('System', {
    gameTitle: '星潮港 ' + kind.toUpperCase(),
    hasEncryptedImages: true,
    encryptionKey: key,
    ...(kind === 'mz' ? { tileSize: 48 } : {}),
  })
  await save('MapInfos', [null, ...names.map((name, i) => ({ name, id: i + 1, order: i + 1, parentId: 0 }))])
  await save('Tilesets', [
    null,
    {
      id: 1,
      name: '海岸',
      mode: 1,
      note: '',
      flags,
      tilesetNames: ['', '', '', '', '', 'Bridge', 'Cabin', '', ''],
    },
  ])
  async function map(
    id: number,
    width: number,
    height: number,
    events: ReturnType<typeof event>[],
    tile?: (x: number, y: number) => number,
  ) {
    const data = new Array<number>(width * height * 6).fill(0)
    if (tile) for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data[y * width + x] = tile(x, y)
    await save('Map' + String(id).padStart(3, '0'), {
      width,
      height,
      tilesetId: 1,
      scrollType: 0,
      data,
      events: [null, ...events],
      parallaxName: id === 1 ? '!Skyline' : '',
      parallaxLoopX: false,
      parallaxLoopY: false,
      parallaxShow: id === 1,
    })
  }
  await map(1, 18, 12, [door(1, '前往长桥', 17, 6, 3, 11, 6)])
  await map(2, 10, 8, [
    event(1, '序章', 2, 3, page(image(), [picture(1), transfer(1, 8, 6)])),
    event(2, '转场', 5, 4, page(image(), [picture(2), transfer(3, 17, 6)])),
    event(3, '终幕', 8, 5, page(image(), [picture(3), transfer(4, 7, 6)])),
  ])
  await map(3, 32, 14, [door(1, '返回灯塔', 12, 6, 1, 16, 6), door(2, '进入小屋', 29, 6, 4, 1, 6)], (x, y) =>
    x >= 13 && x <= 28 && y >= 3 && y <= 9 ? 1 + (y - 3) * 16 + x - 13 : 0,
  )
  await map(
    4,
    16,
    12,
    [
      door(1, '离开小屋', 0, 6, 3, 28, 6),
      event(2, '宝箱', 3, 6, page(image('', 0, 2, 1, 129))),
      event(
        3,
        '碧色门',
        6,
        6,
        page(image('People', 0), [], true),
        page(image('!Door', 5, 6, 2)),
        page(image('People', 2)),
      ),
      event(
        4,
        '星翼兽',
        9,
        6,
        page(image('$BigMonster', 0, 4, 2), [], true),
        page(image('People', 3), [], true),
      ),
      event(5, '守塔人', 12, 6, page(image('People', 6, 8, 0))),
    ],
    (x, y) => 256 + 16 * y + x,
  )
  await map(5, 8, 6, [])
}
