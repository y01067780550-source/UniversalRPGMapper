/**
 * An original, deterministic MV fixture. Paint in logical pixels (16 per cell),
 * then pack the two planes into MV's B..E pages at 3× with nearest sampling.
 * The viewer doesn't have a special code path for these maps.
 */
import { createCanvas } from '@napi-rs/canvas'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

type Link = [number, number, number, number, number]
type Pin = [string, number, number]
interface Scene {
  name: string
  parentId: number
  links: Link[]
  pins: Pin[]
}
const scenes: Scene[] = [
  {
    name: '青铃镇',
    parentId: 0,
    links: [
      [1, 11, 2, 27, 11],
      [13, 5, 3, 7, 10],
      [28, 11, 4, 2, 11],
    ],
    pins: [
      ['邮差小满', 10, 10],
      ['溪边宝箱', 24, 14],
      ['喷泉许愿', 12, 11],
    ],
  },
  {
    name: '银杏小径',
    parentId: 1,
    links: [
      [28, 11, 1, 2, 11],
      [6, 1, 5, 6, 17],
    ],
    pins: [
      ['树下宝箱', 12, 6],
      ['采药人', 16, 12],
    ],
  },
  {
    name: '青穗旅舍',
    parentId: 1,
    links: [[7, 11, 1, 13, 6]],
    pins: [
      ['店主阿禾', 5, 4],
      ['壁炉取暖', 10, 2],
    ],
  },
  {
    name: '白帆港',
    parentId: 1,
    links: [[1, 11, 1, 27, 11]],
    pins: [
      ['渔夫老樊', 13, 13],
      ['码头宝箱', 21, 9],
    ],
  },
  {
    name: '星落林地',
    parentId: 2,
    links: [[6, 18, 2, 6, 2]],
    pins: [
      ['林间宝箱', 21, 11],
      ['石碑刻字', 14, 7],
    ],
  },
]

const ink = 0x243443,
  bark = 0x694439,
  oak = 0xab6845,
  pine = 0x164f48,
  gold = 0xffce56
const apricot = 0xe89a51,
  light = 0xffefbb,
  white = 0xfff8df
const moss = [0x124646, 0x176053, 0x278655, 0x59ac54, 0x9acf56, 0xd7eb76]
const dark = [0x143844, 0x165050, 0x16695b, 0x2a8c5f, 0x62b25b, 0x99cf5d]
const autumn = [0x553d40, 0x904436, 0xcf5a36, 0xee8f3d, 0xffbf43, 0xffe975]
const sky = [0x293748, 0x2b495f, 0x326782, 0x438fb1, 0x60bbcb, 0x96ede6]
const clay = [0x422939, 0x793137, 0xa64235, 0xcf5030, 0xec7040, 0xffab54]
const stone = [0x2c3741, 0x4c5759, 0x7f8380, 0xb6b3a4, 0xe3dcbf, 0xffedcc]
const wood = [0x402b34, 0x644238, 0x96533a, 0xbd764a, 0xe9a363, 0xfbd389]

function illustrate(id: number) {
  // Little-endian RGBA pixels. All other drawing operations are integer spans.
  const width = id === 3 ? 15 : 30,
    height = id === 3 ? 12 : 20
  const W = width * 16,
    H = height * 16
  const ground = new Uint32Array(W * H),
    upper = new Uint32Array(W * H)
  const blocked = Array<boolean>(width * height).fill(false)
  const shadow = Array<number>(width * height).fill(0)
  const glints = Array<number>(width * height).fill(0)
  let layer = ground,
    seed = id * 137
  function rand(n: number) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return Math.floor((seed / 4294967296) * n)
  }
  const choose = (p: number[]) => p[rand(p.length)]!
  function rect(x: number, y: number, w: number, h: number, c: number) {
    x = Math.round(x)
    y = Math.round(y)
    const col = (0xff000000 | ((c & 255) << 16) | (c & 65280) | (c >> 16)) >>> 0
    const a = Math.max(0, x),
      b = Math.min(W, x + w)
    if (a >= b) return
    for (let j = Math.max(y, 0); j < Math.min(y + h, H); j++) layer.fill(col, j * W + a, j * W + b)
  }
  function spot(x: number, y: number, r: number, h: number, c: number) {
    for (let j = -h; j <= h; j++) {
      const dx = Math.round(r * Math.sqrt(1 - (j / (h + 0.25)) ** 2))
      rect(x - dx, y + j, dx * 2 + 1, 1, c)
    }
  }
  function line(x: number, y: number, x2: number, y2: number, c: number, size = 1) {
    const n = Math.max(1, Math.abs(x2 - x), Math.abs(y2 - y))
    for (let i = 0; i <= n; i++) rect(x + ((x2 - x) * i) / n, y + ((y2 - y) * i) / n, size, size, c)
  }
  function collision(x: number, y: number, w: number, h: number, value = true) {
    for (let j = 0; j < height; j++)
      for (let i = 0; i < width; i++)
        if (i * 16 + 8 >= x && i * 16 + 8 < x + w && j * 16 + 8 >= y && j * 16 + 8 < y + h)
          blocked[j * width + i] = value
  }
  function box(x: number, y: number, w: number, h: number, p: number[]) {
    rect(x, y, w, h, p[0]!)
    rect(x + 1, y + 1, w - 2, h - 2, p[2]!)
    rect(x + 1, y + 1, w - 2, h - 4, p[3]!)
    rect(x + 1, y + 1, w - 2, 1, p[5]!)
    rect(x + 1, y + 2, 1, h - 5, p[4]!)
    rect(x + w - 2, y + 2, 1, h - 5, p[1]!)
  }
  function flower(x: number, y: number, c: number) {
    rect(x, y, 1, 4, 0x397342)
    rect(x + 1, y + 2, 1, 1, 0x509149)
    rect(x - 1, y, 3, 1, c)
    rect(x, y - 1, 1, 3, c)
    rect(x, y, 1, 1, gold)
  }
  function leaves(x: number, y: number, r: number, p: number[]) {
    // Overlapping, faceted tufts keep dark undersides and sunlit upper-left rims.
    const h = Math.ceil(r * 0.77)
    spot(x, y, r, h, p[0]!)
    spot(x, y - 1, r - 1, h - 1, p[1]!)
    spot(x - 1, y - 2, r - 2, h - 2, p[2]!)
    for (let i = 0; i < r + 3; i++) {
      const a = (rand(360) * Math.PI) / 180
      const dx = Math.round((r - 2) * Math.cos(a)),
        dy = Math.round((h - 2) * Math.sin(a))
      const k = dy + dx * 0.3 < -1 ? 3 : dy + dx * 0.3 < h * 0.5 ? 2 : 1
      spot(x + dx, y + dy, 3, 2, p[k - 1]!)
      rect(x + dx - 2, y + dy - 2, 4, 2, p[k]!)
    }
    for (let i = 0; i < (r * r) / 2; i++) {
      const dx = rand(r * 2 - 1) - r,
        dy = rand(h * 2 - 1) - h - 1
      if ((dx * dx) / r / r + (dy * dy) / h / h > 0.8) continue
      const k = dy + 0.35 * dx < -h * 0.42 ? 4 : dy + 0.35 * dx < 2 ? 3 : 2
      rect(x + dx, y + dy, 2 + rand(3), 2, p[k]!)
      rect(x + dx + 1, y + dy - 1, 2, 1, p[k + rand(2)]!)
    }
  }
  function tree(x: number, y: number, p = moss, r = 16) {
    spot(x + 5, y, r + 2, 5, 0x427542)
    spot(x + 2, y, r - 4, 4, pine)
    rect(x - 4, y - 22, 9, 22, ink)
    rect(x - 3, y - 21, 6, 20, bark)
    rect(x - 3, y - 8, 2, 7, oak)
    line(x - 4, y - 8, x - 7, y - 1, bark, 2)
    line(x + 2, y - 7, x + 6, y, bark, 2)
    leaves(x, y - r, r, p)
    leaves(x + r * 0.55, y - r * 1.4, Math.round(r * 0.64), p)
    leaves(x - r * 0.55, y - r * 1.28, Math.ceil(r * 0.7), p)
    leaves(x - 1, y - r * 1.88, Math.ceil(r * 0.7), p)
    collision(x - 8, y - 14, 16, 18)
  }
  function fence(x: number, y: number, n: number) {
    for (const j of [-9, -5]) {
      rect(x, y + j, 12 * n, 4, bark)
      rect(x, y + j, 12 * n, 1, wood[5]!)
      rect(x, y + j + 1, 12 * n, 1, oak)
    }
    for (let i = 0; i <= n; i++) {
      box(x + i * 12 - 2, y - 13, 5, 14, wood)
      rect(x + i * 12 - 2, y - 12, 5, 2, wood[5]!)
    }
    collision(x - 3, y - 9, 12 * n + 6, 13)
  }
  function windowPane(x: number, y: number) {
    rect(x - 8, y - 7, 17, 16, bark)
    rect(x - 6, y - 7, 13, 16, ink)
    for (const a of [-4, 1])
      for (const b of [-5, 1]) {
        rect(x + a, y + b, 4, 5, apricot)
        rect(x + a, y + b + 1, 4, 3, gold)
        rect(x + a, y + b + 1, 2, 3, light)
      }
    rect(x - 8, y + 7, 17, 3, bark)
    rect(x - 8, y + 7, 17, 1, wood[5]!)
    for (let i = -6; i < 7; i += 3) flower(x + i, y + 5, i % 2 ? white : 0xf45455)
  }
  function roofTile(x: number, y: number, n: number, p: number[], j: number) {
    rect(x, y, n, 5, p[1]!)
    for (let i = 0; i < n;) {
      const w = Math.min(i === 0 && j % 2 ? 3 : 6 + rand(3), n - i)
      rect(x + i, y, w, 4, p[2]!)
      rect(x + i, y, w - 1, 3, p[3 + rand(2)]!)
      rect(x + i, y, w - 1, 1, p[4]!)
      rect(x + i, y, 1, 3, p[5]!)
      i += w
    }
  }
  function house(x: number, y: number, r: number, p: number[]) {
    const b = y - 31,
      h = b - 30
    collision(x - r, y - 52, r * 2, 54)
    spot(x + 5, y + 1, r + 7, 6, 0x487344)
    // Stone footing, plaster, beams.
    rect(x - r - 1, b, 2 * r + 2, 33, ink)
    rect(x - r, b, r * 2, 30, 0xe0a56a)
    rect(x - r, b + 5, r * 2, 19, 0xffdb90)
    for (let i = -r; i < r; i += 8) box(x + i, y - 5, 8, 6, stone)
    for (const i of [-r, -12, 9, r - 4]) box(x + i, b, 5, 31, wood)
    rect(x - r + 3, b + 7, r * 2 - 6, 2, 0xc58154)
    for (const side of [-1, 1]) {
      line(x + side * (r - 5), b + 15, x + side * (r - 11), b + 9, bark, 2)
      for (let j = 0; j < 3; j++) rect(x + side * (r - 2), y - 18 + j * 4, 2, 1, wood[4]!)
    }
    for (const i of [-r + 6, r - 8]) windowPane(x + i * 0.8, y - 15)
    // Brick chimney with staggered courses.
    const flue = x + r - 21
    box(flue, h - 10, 12, 24, stone)
    for (let i = 0; i < 5; i++) {
      rect(flue + 1, h - 10 + i * 4, 10, 1, stone[1]!)
      rect(flue + 3 + (i % 2) * 4, h - 10 + i * 4, 1, 4, stone[1]!)
    }
    box(flue - 2, h - 12, 16, 6, stone)
    rect(flue, h - 11, 12, 2, stone[1]!)
    for (let i = 0; i < 4; i++) {
      const a = flue + 6 + Math.sin(i) * 5 + i * 3,
        b = h - 16 - i * 5
      spot(a, b, 3, 2, 0xbecabd)
      spot(a - 1, b - 1, 2, 1, 0xfff7dd)
    }
    // Hipped roof and heavy eaves.
    rect(x - r - 5, b - 2, 2 * r + 10, 7, ink)
    for (let j = 0; j < 8; j++) {
      const w = r - 9 + j * 2
      rect(x - w - 2, h + j * 4 - 1, 2 * w + 4, 6, p[0]!)
      roofTile(x - w, h + j * 4, w * 2, p, j)
    }
    box(x - r + 5, h - 4, 2 * r - 10, 6, p)
    rect(x - r - 4, b + 3, 2 * r + 8, 2, p[1]!)
    for (let i = -r; i < r; i += 8) rect(x + i, b + 4, 3, 3, bark)
    if (r > 40) {
      // A small bell tower distinguishes the inn from the other cottages.
      box(x - 10, h - 14, 21, 22, wood)
      rect(x - 7, h - 12, 15, 17, ink)
      for (let j = 0; j < 9; j++) {
        const w = j > 6 ? 5 : 3
        rect(x - w, h - 8 + j, w * 2 + 1, 1, j === 7 ? apricot : gold)
      }
      rect(x - 3, h - 7, 2, 5, light)
      rect(x - 1, h + 1, 3, 2, gold)
      for (let j = 0; j < 12; j++) {
        rect(x - j - 2, h - 25 + j, j * 2 + 5, 1, p[0]!)
        rect(x - j, h - 25 + j, j * 2 + 1, 1, p[3]!)
        rect(x - j, h - 25 + j, 1, 1, p[5]!)
      }
      rect(x - 13, h - 14, 27, 2, p[0]!)
    }
    // Timber-framed front gable and dormer.
    for (let i = 0; i <= 21; i++) {
      rect(x - i, b - 21 + i, i * 2 + 1, 2, 0xffd790)
      if (i >= 3) rect(x, b - 21 + i, 2, 2, bark)
    }
    for (const sign of [-1, 1]) {
      line(x - 3, b - 27, x + sign * 22 - 3, b - 5, ink, 7)
      line(x - 2, b - 27, x + sign * 22 - 2, b - 5, p[3]!, 5)
      line(x - 1, b - 27, x + sign * 22 - 1, b - 5, p[5]!, 2)
    }
    spot(x, b - 8, 6, 6, bark)
    spot(x, b - 8, 4, 4, gold)
    rect(x, b - 12, 1, 9, bark)
    rect(x - 4, b - 8, 9, 1, bark)
    box(x - 17, b, 35, 5, wood)
    box(x - 9, y - 22, 19, 23, wood)
    rect(x - 7, y - 20, 15, 20, ink)
    for (let i = -6; i < 7; i += 3) rect(x + i, y - 18, 2, 17, bark)
    rect(x + 4, y - 10, 2, 2, gold)
    box(x - 12, y, 25, 5, stone)
    box(x - 14, y + 4, 29, 4, stone)
    for (const i of [-11, -4, 6, 11]) rect(x + i, y + 1, 1, 2, stone[2]!)
    for (const side of [-1, 1]) {
      leaves(x + side * r, y - 3, 8, moss)
      for (let i = 0; i < 4; i++)
        flower(x + r * side + rand(11) - 5, y - 6 + rand(5), rand(2) ? white : 0xf2818e)
    }
    if (r > 40) {
      // Swinging mug sign just to the right of the entrance.
      line(x + 26, y - 19, x + 52, y - 19, bark, 2)
      rect(x + 47, y - 18, 1, 5, ink)
      rect(x + 39, y - 18, 1, 5, ink)
      box(x + 35, y - 15, 18, 14, wood)
      rect(x + 39, y - 13, 7, 8, bark)
      rect(x + 40, y - 12, 5, 6, gold)
      rect(x + 39, y - 13, 7, 2, light)
      rect(x + 46, y - 11, 2, 4, gold)
    }
  }
  function lantern(x: number, y: number) {
    box(x - 2, y - 21, 5, 22, wood)
    box(x - 4, y - 26, 9, 11, wood)
    rect(x - 3, y - 24, 7, 7, apricot)
    rect(x - 2, y - 23, 5, 5, gold)
    rect(x - 1, y - 22, 3, 3, white)
    rect(x - 5, y - 27, 11, 3, ink)
    rect(x - 3, y - 29, 7, 2, sky[2]!)
  }
  function fountain(x: number, y: number) {
    spot(x + 2, y + 4, 35, 20, 0x9c865e)
    for (let i = 0; i < 20; i++) {
      const t = (i * Math.PI) / 10
      const a = x + Math.cos(t) * 29,
        b = y + Math.sin(t) * 17
      spot(a, b, 6, 5, stone[1]!)
      spot(a, b - 2, 5, 4, stone[3]!)
      spot(a, b - 4, 4, 2, stone[4]!)
    }
    spot(x, y - 2, 26, 15, stone[1]!)
    spot(x, y, 25, 13, 0x227497)
    spot(x, y + 2, 24, 11, 0x4cc4ca)
    for (let j = 0; j < 55; j++) {
      const t = rand(100) * 0.063
      rect(x + Math.cos(t) * 20, y + Math.sin(t) * 9, 2, 1, 0x9eeee2)
    }
    box(x - 6, y - 22, 13, 26, stone)
    spot(x, y - 19, 17, 9, stone[1]!)
    spot(x, y - 22, 17, 8, stone[4]!)
    spot(x, y - 22, 14, 6, 0x2d99ba)
    for (const dx of [-13, -6, 6, 13]) {
      const yy = y - 20 + (Math.abs(dx) === 6 ? 4 : 1)
      rect(x + dx - 1, yy, 3, 20, 0x82e1e3)
      rect(x + dx - 1, yy, 1, 17, white)
      spot(x + dx, yy + 20, 4, 2, white)
      spot(x + dx, yy + 20, 2, 1, 0x9aebf0)
    }
    for (let dx = -11; dx < 12; dx++) rect(x + dx, y - 34 + (dx * dx) / 11, 1, 2, white)
    spot(x, y - 27, 4, 9, 0x9aebf0)
    rect(x - 2, y - 35, 2, 11, white)
    collision(x - 25, y - 12, 50, 24)
  }
  function pier(x: number, y: number, w: number, h: number, rails: boolean) {
    rect(x, y + 4, w, h + 3, ink)
    rect(x, y, w, h + 4, bark)
    for (let i = 0; i < w; i += 6) {
      const a = y + rand(2)
      rect(x + i, a, 5, h, wood[3 + rand(2)]!)
      rect(x + i, a, 1, h, wood[5]!)
      rect(x + i + 2, a + rand(h - 7), 1, 6, wood[2]!)
      for (const b of [3, h - 4]) rect(x + i + 2, y + b, 1, 1, bark)
    }
    if (rails) {
      fence(x, y + 1, w / 12)
      fence(x, y + h, w / 12)
    }
    collision(x, y + 3, w, h - 6, false)
  }
  function boat(x: number, y: number) {
    spot(x + 3, y + 3, 26, 6, 0x14608a)
    for (let i = 0; i < 16; i++) rect(x - 28 + i * 4, y + 4 + ((i * 7) % 5), 3, 1, 0x298dad)
    line(x - 26, y - 7, x, y - 49, bark)
    line(x + 24, y - 7, x, y - 48, bark)
    for (let i = 0; i < 10; i++)
      rect(
        x - 26 + i,
        y - 8 + i,
        53 - i * 2,
        1,
        [ink, light, oak, oak, bark, bark, clay[2], clay[3], ink, ink][i]!,
      )
    rect(x - 1, y - 49, 3, 42, bark)
    for (let j = 0; j < 33; j++) {
      const r = Math.floor(j * 0.65)
      rect(x + 2, y - 45 + j, r + 1, 1, j > 28 ? 0xeac998 : white)
      rect(x - r - 1, y - 45 + j, r, 1, j > 28 ? clay[2]! : clay[4]!)
      rect(x + r + 2, y - 45 + j, 1, 1, 0xdba86c)
      if (j % 8 === 0) {
        rect(x - r - 1, y - 45 + j, r, 1, clay[3]!)
        rect(x + 2, y - 45 + j, r, 1, 0xffe2ac)
      }
    }
    rect(x - 10, y - 51, 12, 5, clay[3]!)
    for (const side of [-1, 1]) {
      line(x + side * 20, y + 2, x + side * 26, y, 0x90ede7, 2)
      rect(x + side * 16, y + 4, 6, 1, white)
    }
    for (let i = -12; i <= 12; i += 6) rect(x + i, y - 5, 2, 2, ink)
  }
  function market(x: number, y: number, p: number[]) {
    spot(x + 3, y + 2, 24, 4, 0x617536)
    for (const dx of [-21, 18]) box(x + dx, y - 30, 4, 31, wood)
    box(x - 22, y - 12, 45, 14, wood)
    rect(x - 23, y - 17, 46, 9, ink)
    rect(x - 24, y - 37, 48, 19, bark)
    for (let i = 0; i < 9; i++) {
      const a = x - 22 + i * 5,
        c = i % 2 ? light : p[4]!
      rect(a, y - 35, 5, 17, c)
      rect(a, y - 19, 5, 4, i % 2 ? 0xf7ca96 : p[3]!)
      rect(a, y - 34, 5, 2, i % 2 ? white : p[5]!)
      rect(a, y - 28, 5, 1, i % 2 ? 0xffd193 : p[3]!)
      rect(a + 1, y - 15, 3, 1, i % 2 ? 0xe7a251 : p[2]!)
      rect(a, y - 8, 1, 8, bark)
      rect(a + 1, y - 6, 2, 1, wood[4]!)
      const fruit = [0xee5645, 0xffbd35, 0x98cb42][Math.floor(i / 3)]!
      spot(a + 2, y - 11, 2, 2, fruit)
      rect(a + 1, y - 12, 1, 1, light)
      rect(a + 2, y - 14, 1, 1, 0x559334)
    }
    rect(x - 22, y - 9, 45, 1, wood[5]!)
    collision(x - 20, y - 16, 40, 16)
  }
  function herbPatch(x: number, y: number, w: number, h: number) {
    rect(x - 2, y - 2, w * 8 + 4, h * 8 + 4, 0x658636)
    rect(x, y, w * 8, h * 8, 0x83543c)
    for (let j = 0; j < h; j++)
      for (let i = 0; i < w; i++) {
        const a = x + i * 8,
          b = y + j * 8
        rect(a, b + 1, 8, 6, oak)
        spot(a + 4, b + 4, 3, 2, bark)
        spot(a + 2, b + 2, 2, 1, 0x569d35)
        spot(a + 5, b + 1, 2, 2, 0xa3d238)
        rect(a + 4, b + 2, 1, 3, 0x367438)
        if (rand(3)) spot(a + 4, b + 4, 1, 1, rand(2) ? gold : clay[4]!)
      }
  }
  function lily(x: number, y: number) {
    spot(x, y + 1, 5, 3, 0x176864)
    spot(x, y, 5, 3, 0x479953)
    rect(x - 3, y - 2, 5, 1, 0x9ed454)
    rect(x + 2, y, 4, 1, 0x216f79)
    if (!rand(3)) {
      spot(x - 1, y - 3, 3, 2, 0xf692a6)
      rect(x - 2, y - 5, 3, 2, 0xffecd0)
      rect(x - 1, y - 4, 1, 1, white)
    }
  }
  function barrow(x: number, y: number) {
    box(x - 10, y - 13, 21, 9, wood)
    box(x - 8, y - 17, 17, 6, wood)
    rect(x - 7, y - 12, 15, 3, ink)
    spot(x - 5, y - 3, 5, 5, ink)
    spot(x + 5, y - 3, 5, 5, ink)
    for (let i = -1; i <= 1; i += 2) {
      spot(x + i * 5, y - 3, 3, 3, oak)
      spot(x + i * 5, y - 3, 1, 1, bark)
    }
    for (let i = 0; i < 23; i++)
      spot(x - 7 + rand(15), y - 14 - rand(6), 2, 2, choose([apricot, gold, clay[4]!, 0xb9cd38]))
  }
  function outdoors() {
    // Signed distances for banks, waterfalls, paths and the plaza.
    function bank(x: number, y: number) {
      if (id === 1) {
        const bend = 323 + Math.sin(y / 38) * 19 + Math.cos(y / 15) * 4
        return Math.abs(x - bend) - 29 - Math.pow(Math.max(0, y - 202) / 12, 2)
      }
      if (id === 4) return Math.min(321 - x + Math.sin(y / 28) * 18, 208 - y + Math.sin(x / 42) * 10)
      if (id === 5) return Math.hypot(x - 244, (y - 164) * 1.57) - 69
      return Math.abs(y - 89 - Math.sin(x / 52) * 23) - 16
    }
    function road(x: number, y: number) {
      if (id === 1) {
        const path = 184 + Math.sin((x - 20) / 53) * 5
        const sq = Math.hypot((x - 200) * 0.76, y - 184) - 40
        const center = Math.abs(x - 214 - Math.sin(y / 19) * 5) - 14
        return Math.min(
          Math.abs(y - path) - 12,
          sq,
          center,
          y < 93 || y > 190 ? 999 : Math.abs(x - 84 - Math.sin(y / 17) * 5) - 10,
          y < 130 || y > 190 ? 999 : Math.abs(x - 421) - 10,
        )
      }
      if (id === 2)
        return Math.min(
          x < 156 ? 999 : Math.abs(y - 184 - Math.sin((x - 26) / 33) * 18) - 13,
          y > 197 ? 999 : Math.abs(x - 113 - 50 * Math.max(0, Math.min(1, (y - 126) / 62))) - 15,
        )
      if (id === 4)
        return Math.min(
          Math.abs(y - 184 + Math.sin(x / 48) * 5) - 19,
          y < 92 ? 999 : Math.abs(x - 94) - 12,
          y < 95 ? 999 : Math.abs(x - 236) - 15,
        )
      return Math.min(
        y > 194 ? Math.abs(x - 100 - Math.sin(y / 24) * 9) - 12 : 999,
        Math.abs(Math.hypot(x - 244, (y - 164) * 1.4) - 116) - 16,
      )
    }
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        const d = bank(x, y) + Math.sin(x / 9) * 2 + Math.sin(y / 7) * 2 + rand(3) * 0.5
        const a = road(x, y) + Math.sin(x / 4) * Math.cos(y / 6) * 1.7 + rand(2)
        const v = Math.sin(x / 12) + Math.sin((x + y) / 15) + Math.sin(y / 6) * 0.62 + rand(5) * 0.09
        const b = Math.sin(y / 2.4 + x / 13) + 0.6 * Math.sin(x / 10 + y / 5) + rand(3) * 0.07
        let c = 0
        if (d < 0) {
          c =
            d > -2
              ? 0x99f0da
              : d > -5
                ? 0x50d4c6
                : d > -10
                  ? 0x2ab6bc
                  : d > -17
                    ? 0x249eb4
                    : b < 0
                      ? 0x197fa1
                      : 0x208eaa
          if (!rand(52)) {
            const size = rand(7) + 1
            if (d < -6 && size > 4) c = 0x5abac5
          }
        } else if (d < 6) c = d < 2 ? 0x475847 : d < 4 ? 0x907058 : 0xd7a662
        else if (d < 8) c = 0x638139
        else if (a < 0)
          c = a > -1.7 ? 0xc1a250 : a > -3 ? 0xd9ac61 : v > 1.1 ? 0xffdb8c : v < -0.95 ? 0xeabb70 : 0xf3c97c
        else if (a < 2) c = 0xafb649
        else if (id === 2) c = v > 1 ? 0xb3bb40 : v < -0.55 ? 0x80a241 : 0x9fb440
        else c = v > 1 ? 0xa7cd50 : v < -0.55 ? 0x7cb647 : 0x93c54c
        rect(x, y, 1, 1, c)
        if (x % 16 === 8 && y % 16 === 8 && d < 5) {
          const k = Math.floor(y / 16) * width + Math.floor(x / 16)
          blocked[k] = true
          if (d < -13 && (x * y + k) % 7 < 4) glints[k] = k % 3 === 1 ? 2048 : 2095
        }
      }
    for (let i = 0; i < 8700; i++) {
      const x = rand(W),
        y = rand(H),
        d = bank(x, y),
        a = road(x, y)
      if (d < -5) {
        if (!rand(4)) {
          const c = choose([0x4fc4cc, 0x4fc4cc, 0x2faaba, 0x8fefdf, white])
          rect(x, y, 1 + rand(8), 1, c)
          if (!rand(3)) rect(x - 2, y + 1, 2, 1, c)
        }
      } else if (d < 6) {
        if (d > 0) rect(x, y, 2, 1, choose([0xffce8b, bark, oak]))
      } else if (a < 0) {
        if (!rand(4)) {
          const n = rand(4) + 1
          rect(x, y, n, 1, 0xc6925a)
          rect(x, y - 1, n, 1, 0xffe0a2)
        }
      } else if (!rand(3)) {
        const c = choose([0x68a343, 0x6fa640, 0xb0d457, 0xbcdc5a, 0xd5e96c])
        rect(x, y, 2, 1, c)
        rect(x - 1, y - 1, 1, 1, c)
        rect(x + 2, y - 2, 1, 2, c)
      }
    }
    for (let i = 0; i < 160; i++) {
      const x = rand(W),
        y = rand(H)
      if (bank(x, y) > 8 && road(x, y) > 5) {
        const c = choose([white, 0xffde4f, 0xfc8162, 0xffedf5])
        for (let k = 0; k < rand(4) + 2; k++) flower(x + rand(12), y + rand(6), c)
      }
      if (bank(x, y) < -10 && bank(x, y) > -20 && rand(2)) lily(x, y)
    }
    // Two continuous rows of canopies overlapping the edge of the map.
    for (let y = 4; y < 365; y += 20)
      for (let x = 0; x <= W; x += 20) {
        const a = x + rand(10) - 5,
          b = y + rand(8) - 4
        const edge = Math.min(a, W - a, b * 0.57, H - b + 37)
        if (edge > (id === 2 || id === 5 ? 56 : 22) + rand(15)) continue
        if (bank(a, b) < 10 || road(a, b) < 14 || road(a, b - 32) < 8) continue
        const p = id === 2 ? (rand(4) ? autumn : moss) : rand(3) ? dark : moss
        tree(a, b, p, 14 + rand(7))
      }
    if (id === 1) {
      herbPatch(51, 243, 11, 5)
      for (let j = 0; j < 6; j++) leaves(144 + rand(5), 230 + j * 11, 8, moss)
      layer = upper
      fence(36, 127, 3)
      fence(100, 127, 4)
      fence(241, 108, 3)
      house(86, 105, 36, clay)
      house(216, 91, 44, clay)
      house(413, 121, 36, sky)
      // Laundry drying on a sagging rope next to the cottage.
      for (let i = 0; i < 43; i++) rect(368 + i, 135 + Math.sin((i / 43) * Math.PI) * 4, 1, 1, bark)
      box(408, 134, 4, 22, wood)
      box(367, 132, 4, 21, wood)
      for (let i = 0; i < 4; i++) {
        const a = 373 + i * 8,
          b = 137 + Math.sin((i * Math.PI) / 3) * 2
        rect(a, b, 6, 9, i % 2 ? white : sky[4]!)
        rect(a, b + 7, 6, 1, i % 2 ? 0xc1ccd6 : sky[3]!)
        rect(a + 1, b - 1, 1, 2, oak)
      }
      tree(142, 103, dark, 18)
      tree(157, 115, moss, 15)
      tree(271, 139, moss, 17)
      tree(377, 154, dark, 15)
      tree(39, 159, moss, 16)
      pier(251, 164, 108, 40, true)
      lantern(249, 170)
      lantern(361, 170)
      fence(41, 233, 8)
      fence(43, 292, 8)
      market(168, 258, clay)
      market(255, 249, sky)
      barrow(153, 281)
      tree(44, 279, moss, 16)
      tree(117, 311, dark, 17)
      lantern(128, 205)
      lantern(227, 229)
      fountain(200, 184)
      boat(329, 281)
      tree(444, 289, moss, 17)
      // Some genuine MV half-cell shadows below structures.
      for (const [x, y] of [
        [5, 6],
        [13, 5],
        [25, 7],
        [10, 15],
        [15, 15],
      ]) {
        shadow[y * width + x] = 15
        shadow[y * width + x + 1] = 5
      }
      // Under the bridge, the visible strip beyond its fascia is entirely
      // the engine's half-cell shadow. Hide the shadow layer to compare.
      for (let i = 16; i <= 21; i++) shadow[13 * width + i] = 3
      for (let i = 4; i <= 6; i++) shadow[i * width + 8] = [4, 5, 1][i - 4]!
    } else if (id === 2) {
      for (let y = 18; y < H + 10; y += 28)
        for (let x = 47; x < W - 20; x += 26) {
          const a = x + rand(23),
            b = y + rand(12)
          if (bank(a, b) > 9 && road(a, b) > 22 && road(a, b - 26) > 17 && rand(4))
            tree(a, b, rand(4) ? autumn : dark, 14 + rand(6))
        }
      layer = upper
      pier(89, 70, 48, 80, false)
      for (let i = 6; i <= 7; i++) shadow[9 * width + i] = 12
      for (const x of [90, 135]) {
        box(x, 62, 5, 88, wood)
        for (let y = 71; y < 160; y += 24) box(x - 1, y - 12, 7, 14, wood)
      }
      lantern(84, 152)
      lantern(143, 152)
      fence(259, 148, 6)
      fence(185, 211, 5)
      tree(255, 141, autumn, 20)
      tree(315, 138, moss, 17)
      for (let i = 0; i < 170; i++) {
        const x = rand(W),
          y = rand(H)
        if (road(x, y) < 10) {
          rect(x, y, 3, 1, oak)
          rect(x + 1, y - 1, 2, 1, choose([gold, apricot, clay[4]!]))
        }
      }
    } else if (id === 4) {
      layer = upper
      pier(182, 174, 48, 134, false)
      pier(266, 136, 108, 40, false)
      for (let i = 17; i <= 22; i++) shadow[11 * width + i] = 12
      for (const x of [182, 224]) for (const y of [208, 250, 294]) box(x, y, 7, 14, wood)
      house(94, 98, 36, sky)
      house(237, 95, 36, clay)
      market(148, 145, sky)
      boat(404, 130)
      boat(121, 276)
      boat(290, 277)
      for (let j = 0; j < 8; j++) {
        const x = 241 + (j % 4) * 17,
          y = 199 - Math.floor(j / 4) * 16
        box(x, y, 17, 17, wood)
        line(x + 2, y + 2, x + 13, y + 13, wood[4]!, 2)
        line(x + 2, y + 13, x + 13, y + 2, wood[4]!, 2)
        rect(x + 2, y + 2, 2, 2, bark)
        rect(x + 12, y + 12, 2, 2, bark)
      }
      lantern(172, 207)
      lantern(239, 207)
    } else {
      for (let i = 0; i < 65; i++) {
        const a = rand(W),
          b = rand(H)
        if (bank(a, b) > 15 && road(a, b) > 26 && road(a, b - 34) > 12) tree(a, b, dark, 17)
      }
      layer = upper
      for (const x of [155, 315]) {
        box(x, 128, 17, 52, stone)
        box(x - 3, 125, 23, 9, stone)
        box(x - 2, 172, 21, 9, stone)
        for (let j = 0; j < 5; j++) {
          rect(x + 1, 135 + j * 8, 14, 1, stone[2]!)
          rect(x + 3 + (j % 2) * 5, 136 + j * 8, 1, 7, stone[2]!)
        }
        leaves(x + 4, 124, 9, moss)
        leaves(x + 15, 175, 6, moss)
      }
      pier(217, 94, 48, 43, false)
      shadow[9 * width + 14] = shadow[9 * width + 15] = 3
      spot(235, 126, 11, 4, bark)
      box(226, 103, 19, 24, stone)
      for (let i = 0; i < 4; i++) rect(229, 108 + i * 4, 12 - rand(5), 1, stone[1]!)
      for (let i = 0; i < 48; i++) {
        const a = rand(100) * Math.PI * 0.02
        const x = 244 + Math.cos(a) * 52,
          y = 164 + Math.sin(a) * 25
        if (y > 143) lily(x, y)
      }
    }
  }
  function inn() {
    rect(0, 0, W, H, ink)
    blocked.fill(true)
    collision(17, 51, 206, 120, false)
    for (let y = 48; y < 176; y += 8)
      for (let x = 0; x < W; x += 32) {
        const a = x + (y % 16 ? 16 : 0)
        rect(a, y, 32, 8, bark)
        rect(a, y, 31, 7, choose([0xaa6743, 0xc78150, 0xbc734a]))
        rect(a + rand(20), y + 2, 7, 1, 0xdf9759)
      }
    for (let j = 0; j < 2; j++) {
      const x = 99 + j * 5,
        y = 70 + j * 5
      rect(x, y, 42 - j * 10, 106 - j * 5, j ? 0xca4144 : 0x802f3c)
      rect(x + 2, y + 2, 38 - j * 10, 102 - j * 5, gold)
      rect(x + 3, y + 3, 36 - j * 10, 102 - j * 5, clay[2]!)
    }
    for (let x = 0; x < W; x += 16) box(x, 0, 16, 51, wood)
    for (let x = 16; x < W - 16; x += 16) {
      for (let j = 0; j < 5; j++) rect(x + 3 + rand(8), rand(35), 1, rand(8) + 4, wood[2]!)
    }
    box(13, 0, W - 26, 9, wood)
    box(13, 42, W - 26, 9, wood)
    for (const x of [0, 224]) box(x, 0, 16, 178, wood)
    for (const x of [0, 133]) box(x, 170, 107, 22, wood)
    for (const x of [42, 88, 204]) windowPane(x, 25)
    layer = upper
    box(138, 4, 51, 52, stone)
    box(134, 20, 59, 9, wood)
    for (let i = 0; i < 4; i++) {
      rect(139, 6 + i * 12, 49, 1, stone[2]!)
      for (let j = 0; j < 3; j++) rect(142 + j * 16 + (i % 2) * 7, 7 + i * 12, 1, 10, stone[2]!)
    }
    for (const x of [142, 177]) {
      rect(x, 13, 4, 7, white)
      spot(x + 1, 11, 1, 2, gold)
    }
    rect(146, 34, 35, 21, ink)
    for (let j = 0; j < 22; j++) {
      const x = 149 + rand(29),
        h = rand(14) + 3
      rect(x, 54 - h, 3, h, choose([gold, apricot, clay[4]!]))
    }
    box(19, 77, 76, 22, wood)
    box(18, 68, 78, 15, wood)
    for (let i = 1; i <= 5; i++) shadow[6 * width + i] = 3
    for (let x = 22; x < 92; x += 8) rect(x, 83, 1, 12, bark)
    for (const x of [32, 43, 66]) {
      rect(x - 2, 68, 6, 7, light)
      rect(x - 1, 67, 4, 2, apricot)
      rect(x + 4, 70, 2, 3, wood[5]!)
    }
    collision(19, 69, 75, 29)
    for (const x of [31, 63, 199, 170]) {
      box(x - 6, 110, 12, 13, wood)
      box(x - 6, 145, 12, 13, wood)
    }
    for (const x of [24, 163]) {
      box(x, 117, 49, 29, wood)
      for (let j = 1; j <= 3; j++) rect(x + 2, 117 + j * 6, 45, 1, wood[2]!)
      collision(x, 110, 49, 48)
      for (const k of [11, 35]) {
        spot(x + k, 128, 6, 4, white)
        spot(x + k, 127, 4, 2, apricot)
        rect(x + k - 3, 126, 2, 1, white)
        rect(x + k, 125, 2, 2, 0xafcc4a)
      }
      rect(x + 23, 119, 4, 14, bark)
      rect(x + 22, 118, 5, 11, light)
      spot(x + 24, 116, 1, 3, gold)
    }
    for (const x of [23, 212]) leaves(x, 62, 8, moss)
    lantern(92, 174)
    lantern(148, 174)
  }
  if (id === 3) inn()
  else outdoors()
  // A small cast designed to read as landmarks even without the annotation overlay.
  for (const [label, col, row] of scenes[id - 1]!.pins) {
    const x = col * 16 + 8,
      y = row * 16 + 13
    if (label.includes('宝箱')) {
      spot(x, y, 8, 2, 0x57443c)
      box(x - 7, y - 11, 15, 12, clay)
      rect(x - 6, y - 7, 13, 2, bark)
      rect(x - 5, y - 10, 2, 9, gold)
      rect(x + 4, y - 10, 2, 9, gold)
      rect(x - 1, y - 7, 3, 4, light)
    } else if (/邮差|采药|店主|渔夫/.test(label)) {
      spot(x, y, 6, 2, bark)
      rect(x - 3, y - 7, 7, 7, ink)
      rect(x - 4, y - 11, 9, 8, sky[2]!)
      rect(x - 3, y - 10, 7, 6, sky[4]!)
      line(x - 3, y - 4, x + 3, y - 10, oak)
      rect(x - 5, y - 17, 11, 8, bark)
      rect(x - 4, y - 16, 9, 7, 0xffc180)
      for (const dx of [-2, 2]) rect(x + dx, y - 14, 1, 2, ink)
      rect(x - 6, y - 19, 13, 4, clay[3]!)
      rect(x - 4, y - 21, 9, 3, clay[4]!)
      rect(x - 5, y - 16, 11, 1, gold)
    }
  }
  for (const [x, y] of scenes[id - 1]!.links) blocked[y * width + x] = false
  // Walkable bridges interrupt the water animation and its collision mask.
  for (let i = 0; i < blocked.length; i++) if (!blocked[i]) glints[i] = 0
  return { width, height, ground, upper, shadow, blocked, glints }
}

// A1 transparent ripples use two shapes. Their quarter samples occupy distinct
// parts of the same 2×3 bank, so the fixture exercises real animation playback.
async function ripples(images: string) {
  const canvas = createCanvas(768, 576),
    ctx = canvas.getContext('2d')
  for (let t = 0; t < 3; t++) {
    const origin = t * 96
    ctx.fillStyle = '#c7fff4'
    ctx.fillRect(origin + 9 + t * 6, 15, 18 - 3 * t, 3)
    ctx.fillRect(origin + 30 - 3 * t, 36, 6 + 3 * t, 3)
    ctx.fillStyle = '#69d5d8'
    ctx.fillRect(origin + 12 + t * 6, 18, 15 - 3 * t, 3)
    // Shape 0 uses (2,4), (1,4), (2,3), (1,3) in half-cell units.
    ctx.fillRect(origin + 51 + t * 3, 102, 9 + t * 3, 3)
    ctx.fillStyle = '#f1fff1'
    ctx.fillRect(origin + 27 + t * 3, 81, 6 + t * 3, 3)
    if (t === 1) ctx.fillRect(origin + 33, 78, 3, 9)
  }
  await writeFile(join(images, 'Glints_A1.png'), await canvas.encode('png'))
}

export async function generateDemo(root: string) {
  const dataDir = join(root, 'www', 'data'),
    images = join(root, 'www', 'img', 'tilesets')
  await mkdir(dataDir, { recursive: true })
  await mkdir(images, { recursive: true })
  await ripples(images)
  const save = (key: string, value: unknown) => writeFile(join(dataDir, key + '.json'), JSON.stringify(value))
  const tilesets: unknown[] = [null],
    infos: unknown[] = [null]
  for (const [idx, scene] of scenes.entries()) {
    const id = idx + 1,
      { name, parentId } = scene
    const { width, height, ground, upper, shadow, blocked, glints } = illustrate(id)
    const area = width * height
    const data = Array<number>(area * 6).fill(0)
    const flags = Array<number>(8192).fill(0)
    flags[0] = 16
    const pages: Uint32Array[] = []
    let next = 1
    for (const [z, plane] of [
      [0, ground],
      [2, upper],
    ] as const) {
      for (let k = 0; k < area; k++) {
        const x = (k % width) * 16,
          y = Math.floor(k / width) * 16
        const src = y * width * 16 + x
        let visible = false
        for (let j = 0; j < 16 && !visible; j++) {
          const a = src + j * width * 16
          visible = plane.subarray(a, a + 16).some(Boolean)
        }
        if (!visible) continue
        if (next >= 1024) throw new Error('Demo exceeded MV B–E capacity: ' + name)
        const tile = next++,
          sheet = tile >> 8
        const sx = ((Math.floor(tile / 128) % 2) * 8 + (tile % 8)) * 16,
          sy = (Math.floor(tile / 8) % 16) * 16
        const dest = (pages[sheet] ??= new Uint32Array(256 * 256))
        for (let j = 0; j < 16; j++) {
          const a = src + j * width * 16
          dest.set(plane.subarray(a, a + 16), (sy + j) * 256 + sx)
        }
        data[z * area + k] = tile
        flags[tile] = z === 2 ? 16 : blocked[k] ? 15 : 0
      }
    }
    data.splice(area * 4, area, ...shadow)
    data.splice(area, area, ...glints)
    flags[2048] = flags[2095] = 15
    const tilesetNames = Array<string>(9).fill('')
    if (glints.some(Boolean)) tilesetNames[0] = 'Glints_A1'
    for (const [i, pixels] of pages.entries()) {
      const tileName = 'Meadow_' + id + '_' + i
      tilesetNames[i + 5] = tileName
      const small = createCanvas(256, 256),
        ctx = small.getContext('2d')
      const img = ctx.createImageData(256, 256)
      img.data.set(new Uint8Array(pixels.buffer))
      ctx.putImageData(img, 0, 0)
      const sheet = createCanvas(768, 768),
        draw = sheet.getContext('2d')
      draw.imageSmoothingEnabled = false
      draw.drawImage(small, 0, 0, 768, 768)
      await writeFile(join(images, tileName + '.png'), await sheet.encode('png'))
    }
    const events: unknown[] = [null]
    function addEvent(name: string, x: number, y: number, commands: unknown[], note = '') {
      events.push({
        id: events.length,
        name,
        x,
        y,
        note,
        pages: [{ conditions: {}, trigger: 0, list: [...commands, { code: 0, indent: 0, parameters: [] }] }],
      })
    }
    for (const [x, y, to, tx, ty] of scene.links) {
      addEvent('前往' + scenes[to - 1]!.name, x, y, [
        { code: 201, indent: 0, parameters: [0, to, tx, ty, 0, 0] },
      ])
    }
    for (const [label, x, y] of scene.pins) {
      const code = label.includes('宝箱') ? 126 : /邮差|采药|店主|渔夫/.test(label) ? 101 : 123
      const parameters = code === 126 ? [1, 0, 0, 1] : code === 101 ? ['', 0, 0, 2] : ['A', 0]
      addEvent(label, x, y, [{ code, indent: 0, parameters }], code === 101 ? '<NPC>' : '')
    }
    await save('Map' + String(id).padStart(3, '0'), {
      width,
      height,
      tilesetId: id,
      displayName: name,
      scrollType: 0,
      data,
      events,
      note: '',
    })
    tilesets.push({ id, name, tilesetNames, flags, mode: 1, note: '' })
    infos.push({ id, name, parentId, order: id, expanded: true })
  }
  await save('Tilesets', tilesets)
  await save('MapInfos', infos)
  await save('System', {
    gameTitle: '青铃镇物语',
    versionId: 1,
    hasEncryptedImages: false,
    encryptionKey: '',
    startMapId: 1,
  })
}
