import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import { createCanvas } from '@napi-rs/canvas'

const width = 16,
  height = 12,
  size = 32,
  spacing = 2,
  margin = 1
const columns = 4,
  count = 8
const imagewidth = 136,
  imageheight = 68

/** Original pixel-art test sheet, with cyan gutters to reveal any margin/spacing errors. */
function atlas(): Buffer {
  const image = createCanvas(imagewidth, imageheight)
  const ctx = image.getContext('2d')
  const rect = (color: string, x: number, y: number, w: number, h: number) => {
    ctx.fillStyle = color
    ctx.fillRect(x, y, w, h)
  }
  rect('#00ffff', 0, 0, imagewidth, imageheight)
  for (let id = 1; id <= count; id++) {
    ctx.save()
    ctx.translate(
      margin + ((id - 1) % columns) * (size + spacing),
      margin + Math.floor((id - 1) / columns) * (size + spacing),
    )
    ctx.clearRect(0, 0, size, size)
    if (id === 1) {
      rect('#ef4444', 0, 0, 16, 16)
      rect('#22c55e', 16, 0, 16, 16)
      rect('#3b82f6', 0, 16, 16, 16)
      rect('#facc15', 16, 16, 16, 16)
    } else if (id === 2) {
      rect('#79aa62', 0, 0, size, size)
      rect('#8bbd71', 6, 9, 4, 3)
      rect('#8bbd71', 11, 7, 3, 4)
      rect('#639354', 22, 25, 4, 2)
      rect('#639354', 26, 23, 2, 3)
    } else if (id === 3) {
      rect('#d4aa6f', 0, 0, size, size)
      rect('#edc687', 2, 2, 28, 12)
      rect('#edc687', 0, 17, 13, 13)
      rect('#edc687', 16, 17, 16, 13)
      rect('#f7d89d', 7, 4, 14, 2)
      rect('#f7d89d', 18, 19, 9, 2)
    } else if (id === 4 || id === 8) {
      rect('#287895', 0, 0, size, size)
      const d = id === 4 ? 0 : 4
      rect('#4a9bb3', 4 + d, 8, 20, 4)
      rect('#7fc4cf', 7 + d, 7, 9, 2)
      rect('#3989a6', 0, 25, 7 + d, 3)
      rect('#3989a6', 22 + d, 25, 10 - d, 3)
    } else if (id === 5) {
      rect('#52636a', 3, 15, 26, 13)
      rect('#748589', 6, 9, 20, 14)
      rect('#98a6a0', 9, 6, 14, 9)
      rect('#c6cec0', 11, 7, 9, 3)
    } else if (id === 6) {
      for (const [x, y] of [
        [9, 12],
        [22, 19],
      ]) {
        rect('#467448', x - 1, y, 3, 8)
        rect('#fff0c3', x - 5, y - 2, 10, 4)
        rect('#fff0c3', x - 2, y - 5, 4, 10)
        rect('#ef9535', x - 2, y - 2, 4, 4)
      }
    } else {
      rect('#4c7044', 7, 26, 19, 4)
      rect('#765135', 12, 13, 8, 17)
      rect('#23644c', 3, 9, 26, 14)
      rect('#357e4e', 6, 5, 20, 14)
      rect('#61a960', 9, 1, 14, 11)
      rect('#a4c971', 11, 3, 8, 4)
    }
    ctx.restore()
  }
  return image.toBuffer('image/png')
}

function terrain(island: boolean) {
  const base: number[] = [],
    upper: number[] = []
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const water = island ? x < 2 || x > 13 || y < 2 || y > 9 : x > 11
      const path = island
        ? (x >= 2 && x <= 9 && y === 4) || (x === 9 && y >= 4 && y <= 8)
        : (y === 7 && x < 15) || (x === 5 && y >= 2 && y < 7)
      base.push(path ? 3 : water ? 4 : 2)
      const seed = (x * 17 + y * 29) % 31
      upper.push(water || path ? 0 : seed < 4 ? 7 : seed < 7 ? 6 : seed === 8 ? 5 : 0)
    }
  base.splice(0, 4, 1, 0x80000001, 0x40000001, 0x20000001)
  upper.fill(0, 0, 4)
  upper[width * 3 + 3] = 5
  return { base, upper }
}

function base64(data: number[]): string {
  const bytes = Buffer.alloc(data.length * 4)
  data.forEach((id, i) => bytes.writeUInt32LE(id, i * 4))
  return deflateSync(bytes).toString('base64')
}

/** The caller provides a fresh or disposable fixture directory. */
export async function generateTiled(root: string) {
  const maps = join(root, 'maps'),
    assets = join(root, 'assets')
  await Promise.all([mkdir(maps, { recursive: true }), mkdir(assets, { recursive: true })])
  const prop = (name: string, value: number | boolean | string) => ({
    name,
    value,
    type: typeof value === 'number' ? 'int' : typeof value === 'boolean' ? 'bool' : 'string',
  })
  const tileset = {
    type: 'tileset',
    name: 'archipelago',
    tilewidth: size,
    tileheight: size,
    margin,
    spacing,
    columns,
    tilecount: count,
    image: 'atlas.png',
    imagewidth,
    imageheight,
    tiles: [
      { id: 0, properties: [prop('passability', 2)] },
      {
        id: 3,
        properties: [prop('blocked', true)],
        animation: [
          { tileid: 3, duration: 250 },
          { tileid: 7, duration: 400 },
        ],
      },
      { id: 4, properties: [prop('passable', false)] },
      { id: 6, properties: [prop('blocked', true)] },
    ],
  }
  const tsx = `<?xml version="1.0" encoding="UTF-8"?>
<tileset version="1.10" name="archipelago" tilewidth="32" tileheight="32" tilecount="8" columns="4" margin="1" spacing="2">
 <image source="atlas.png" width="136" height="68"/>
 <tile id="0"><properties><property name="passability" type="int" value="2"/></properties></tile>
 <tile id="3">
  <properties><property name="blocked" type="bool" value="true"/></properties>
  <animation><frame tileid="3" duration="250"/><frame tileid="7" duration="400"/></animation>
 </tile>
 <tile id="4"><properties><property name="passable" type="bool" value="false"/></properties></tile>
 <tile id="6"><properties><property name="blocked" type="bool" value="true"/></properties></tile>
</tileset>`
  const harbor = terrain(false),
    island = terrain(true)
  const tmj = {
    type: 'map',
    version: '1.10',
    orientation: 'orthogonal',
    renderorder: 'right-down',
    width,
    height,
    tilewidth: size,
    tileheight: size,
    infinite: false,
    properties: [prop('mapId', 11), prop('name', '渡口')],
    tilesets: [{ firstgid: 1, source: '../assets/archipelago.tsj' }],
    layers: [
      { id: 1, type: 'tilelayer', name: 'ground', width, height, data: harbor.base },
      {
        id: 2,
        type: 'group',
        name: 'Tree line',
        offsetx: 2,
        layers: [{ id: 3, type: 'tilelayer', name: 'upper', offsetx: -2, width, height, data: harbor.upper }],
      },
      {
        id: 4,
        type: 'objectgroup',
        name: 'Events',
        objects: [
          {
            id: 1,
            class: 'transfer',
            name: '往小岛',
            point: true,
            x: 416,
            y: 224,
            properties: [prop('targetMapId', 12), prop('targetX', 2), prop('targetY', 4)],
          },
          { id: 2, type: 'npc', name: '摆渡人', point: true, x: 320, y: 192 },
        ],
      },
    ],
  }
  const tmx = `<?xml version="1.0" encoding="UTF-8"?>
<map version="1.10" orientation="orthogonal" renderorder="right-down" width="16" height="12" tilewidth="32" tileheight="32">
 <properties>
  <property name="mapId" type="int" value="12"/>
  <property name="name" value="小岛"/>
  <property name="parentId" type="int" value="11"/>
 </properties>
 <tileset firstgid="1" source="../assets/archipelago.tsx"/>
 <layer id="1" name="ground" width="16" height="12"><data encoding="csv">
  ${island.base.join(',')}
 </data></layer>
 <layer id="2" name="upper" width="16" height="12">
  <data encoding="base64" compression="zlib">${base64(island.upper)}</data>
 </layer>
 <objectgroup id="3" name="Events">
  <object id="1" name="回渡口" type="transfer" x="64" y="128">
   <properties>
    <property name="targetMapId" type="int" value="11"/>
    <property name="targetX" type="int" value="13"/>
    <property name="targetY" type="int" value="7"/>
   </properties>
   <point/>
  </object>
  <object id="2" name="宝箱" class="chest" x="288" y="256"><point/></object>
 </objectgroup>
</map>`
  await Promise.all([
    writeFile(join(assets, 'atlas.png'), atlas()),
    writeFile(join(assets, 'archipelago.tsj'), JSON.stringify(tileset)),
    writeFile(join(assets, 'archipelago.tsx'), tsx),
    writeFile(join(maps, 'harbor.tmj'), JSON.stringify(tmj)),
    writeFile(join(maps, 'island.tmx'), tmx),
  ])
}
