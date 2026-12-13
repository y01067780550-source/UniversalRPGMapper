import { generateMaker } from './maker-fixture.js'
import { generateVisualFixture } from './visual-fixture.js'
import { generateTiled } from './tiled-fixture.js'
import { generateDemo } from './demo.js'
import { generateRgss } from './rgss-fixture.js'
import { generateRm2k } from './rm2k-fixture.js'
import { generateWolf, wolfFiles } from './wolf-fixture.js'
import { wolfArchive } from './wolf-archive-fixture.js'
import { resolve } from 'node:path'
import { mkdir, writeFile } from 'node:fs/promises'

const base = resolve('.local')
await mkdir(base, { recursive: true })
for (const kind of ['mv', 'mz'] as const) {
  await generateMaker(resolve(base, kind), kind)
  await generateVisualFixture(resolve(base, 'visual-' + kind), kind)
}
await generateTiled(resolve(base, 'tiled'))
await generateDemo(resolve(base, 'demo'))
for (const kind of ['ace', 'vx', 'xp'] as const) {
  await generateRgss(resolve(base, kind), kind)
  await generateRgss(resolve(base, kind + '-packed'), kind, true)
}
await generateRm2k(resolve(base, 'rm2k'))
await generateRm2k(resolve(base, 'rm2000'), 2000)
await generateWolf(resolve(base, 'wolf'))
await mkdir(resolve(base, 'wolf-packed'), { recursive: true })
await writeFile(resolve(base, 'wolf-packed', 'Data.wolf'), wolfArchive(wolfFiles()))
console.log('已生成 MV、MZ、VX Ace、VX、XP、2000/2003、Wolf、Tiled、星潮港和青铃镇样例：' + base)
