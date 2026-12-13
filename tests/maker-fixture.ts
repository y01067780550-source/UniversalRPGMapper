import { createCanvas } from '@napi-rs/canvas'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const key = 'f12345a789bcd0ef10f23456789abcde'
const names = ['A1', 'A2', 'A3', 'A4', 'A5', 'B', 'C', 'D', 'E']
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

// Each quarter has unique RGB components identifying the sheet, column and row.
export function quarterColor(slot: number, qx: number, qy: number): [number, number, number, number] {
  return [20 + slot * 24, 4 + qx * 7, 6 + qy * 7, 255]
}

async function texture(slot: number) {
  const [w, h] = sizes[slot]
  const canvas = createCanvas(w * 48, h * 48)
  const ctx = canvas.getContext('2d')
  for (let y = 0; y < h * 2; y++) {
    for (let x = 0; x < w * 2; x++) {
      const [r, g, b] = quarterColor(slot, x, y)
      ctx.fillStyle = `rgb(${r},${g},${b})`
      ctx.fillRect(24 * x, 24 * y, 24, 24)
    }
  }
  const png = await canvas.encode('png')
  if (slot !== 0) return png
  const mask = Buffer.from(key, 'hex')
  for (let i = 0; i < mask.length; i++) png[i] ^= mask[i]
  return Buffer.concat([Buffer.from('5250474d560000000003010000000000', 'hex'), png])
}

function event(id: number, name: string, x: number, y: number, image: string, target?: number[]) {
  const list = target ? [{ code: 201, indent: 0, parameters: [0, ...target, 2, 0] }] : []
  list.push({ code: 0, indent: 0, parameters: [] })
  return {
    id,
    name,
    note: '',
    x,
    y,
    pages: [
      {
        conditions: {},
        image: { characterIndex: 0, characterName: image, direction: 2, pattern: 1, tileId: 0 },
        priorityType: image ? 1 : 0,
        trigger: target ? 1 : 0,
        list,
      },
    ],
  }
}

/** Synthetic map database and original coordinate textures. No game assets required. */
export async function generateMaker(root: string, kind: 'mv' | 'mz') {
  const dir = kind === 'mv' ? join(root, 'www') : root
  const db = join(dir, 'data'),
    images = join(dir, 'img', 'tilesets')
  await mkdir(db, { recursive: true })
  await mkdir(images, { recursive: true })
  const save = (file: string, value: unknown) => writeFile(join(db, file + '.json'), JSON.stringify(value))
  for (const [slot, name] of names.entries()) {
    const ext = slot === 0 ? (kind === 'mv' ? '.rpgmvp' : '.png_') : '.png'
    await writeFile(join(images, name + ext), await texture(slot))
  }

  const flags = new Array<number>(8192).fill(0)
  flags[0] = 16
  flags[1] = 10
  flags[257] = 16
  flags[514] = 5
  flags[771] = 6
  flags[2862] = 128
  await save('System', {
    gameTitle: '坐标色 ' + kind.toUpperCase(),
    hasEncryptedImages: true,
    encryptionKey: key,
    ...(kind === 'mz' ? { tileSize: 48 } : {}),
  })
  await save('MapInfos', [
    null,
    { id: 1, name: '图块图鉴', order: 1, parentId: 0 },
    { id: 2, name: '侧室', order: 2, parentId: 1 },
  ])
  await save('Tilesets', [null, { id: 1, name: '坐标图集', flags, mode: 1, note: '', tilesetNames: names }])
  const cells = 8 * 3
  const data = new Array<number>(cells * 6).fill(0)
  data.splice(
    0,
    cells,
    2048,
    2290,
    2817,
    4367,
    5912,
    6272,
    1545,
    129,
    266,
    640,
    895,
    1,
    1,
    1,
    1,
    1,
    2191,
    2192,
    2340,
    1,
    1,
    1,
    1,
    1,
  )
  data[cells + 12] = 2862 // Table; the lip extends to cell 20.
  data[cells + 13] = 2816
  data[2 * cells + 13] = 257 // Star must render above the following regular tile.
  data[3 * cells + 13] = 514
  data[2 * cells + 14] = 514
  data[3 * cells + 14] = 771
  data[4 * cells + 11] = 9
  data[4 * cells + 13] = 15
  await save('Map001', {
    width: 8,
    height: 3,
    tilesetId: 1,
    scrollType: 0,
    data,
    events: [
      null,
      event(1, '侧门', 7, 1, '', [2, 1, 1]),
      event(2, '向导', 0, 2, 'People1'),
      event(3, '储物柜', 1, 2, '!Chest'),
      event(4, '机关', 2, 2, ''),
    ],
  })
  await save('Map002', {
    width: 3,
    height: 2,
    tilesetId: 1,
    scrollType: 0,
    data: new Array<number>(36).fill(0).fill(1, 0, 6),
    events: [null, event(1, '回廊', 1, 1, '', [1, 7, 1])],
  })
}
