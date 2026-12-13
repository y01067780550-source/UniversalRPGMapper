import { build } from 'esbuild'
import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import { copyFile, cp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { generateDemo } from '../../tests/demo.js'
import { generateIcons } from './scripts/generate-icons.js'

const require = createRequire(import.meta.url)
const base = dirname(fileURLToPath(import.meta.url))
const out = join(base, 'dist')
const manifest = JSON.parse(await readFile(join(base, 'package.json'), 'utf8'))
if (process.platform !== 'win32' || process.arch !== 'x64')
  throw new Error('请在 Windows x64 上安装依赖并构建桌面版')
const binary = require.resolve('@napi-rs/canvas-win32-x64-msvc')
const native = join(out, 'native')
await mkdir(out, { recursive: true })
if ((await realpath(out)) !== join(await realpath(base), 'dist')) throw new Error('桌面构建目录不能是链接')
// Discard only generated subdirectories, including old Vite asset hashes.
for (const directory of ['viewer', 'demo', 'native']) {
  const target = join(out, directory)
  const actual = await realpath(target).catch((error) => {
    if (error.code !== 'ENOENT') throw error
  })
  if (actual && actual !== target) throw new Error('构建子目录不能是链接')
  if (actual) await rm(target, { recursive: true })
}
await mkdir(native, { recursive: true })
await copyFile(binary, join(native, 'skia.win32-x64-msvc.node'))
await copyFile(join(dirname(binary), 'icudtl.dat'), join(native, 'icudtl.dat'))
await copyFile(join(dirname(require.resolve('@napi-rs/canvas')), 'LICENSE'), join(native, 'LICENSE-canvas'))

// Bundle the CLI and all JS dependencies. Resolve only Skia's platform binding
// outside the bundle, so the packaged app never needs a workspace node_modules.
const common = {
  bundle: true,
  target: 'node22',
  platform: 'node',
  format: 'cjs',
  external: ['electron'],
  legalComments: 'eof',
} as const
const main = await build({
  ...common,
  metafile: true,
  external: [...common.external],
  entryPoints: [join(base, 'src/main.ts')],
  outfile: join(out, 'main.cjs'),
  define: { 'import.meta.url': 'entryURL' },
  banner: { js: "const entryURL = require('node:url').pathToFileURL(__filename).href;" },
  plugins: [
    {
      name: 'canvas-win32-x64',
      setup(b) {
        b.onResolve({ filter: /^\.\/js-binding$/ }, (args) => {
          if (/[\\/]@napi-rs[\\/]canvas$/.test(args.resolveDir))
            return { path: './native/skia.win32-x64-msvc.node', external: true }
        })
      },
    },
  ],
})
// Keep the license notices for code bundled into main.cjs and the Viewer even
// though the production app does not ship a node_modules tree.
const packages = new Set<string>()
for (const file of [...Object.keys(main.metafile.inputs), require.resolve('lucide')]) {
  const folder = resolve(file).match(/^(.+[\\/]node_modules[\\/](?:@[^\\/]+[\\/])?[^\\/]+)/)?.[1]
  if (folder) packages.add(folder)
}
const notices = []
for (const folder of [...packages].sort()) {
  const pkg = JSON.parse(await readFile(join(folder, 'package.json'), 'utf8'))
  // @nodable/entities publishes the MIT identifier and author but no LICENSE file.
  const license =
    pkg.name === '@nodable/entities' && pkg.license === 'MIT'
      ? 'Author: ' + pkg.author + '\nMIT license terms as reproduced for fast-xml-parser in this file.'
      : await readFile(join(folder, 'LICENSE'), 'utf8')
  notices.push(pkg.name + ' ' + pkg.version + ' (' + pkg.license + ')\n\n' + license.trim())
}
await writeFile(join(out, 'THIRD-PARTY-NOTICES.txt'), notices.join('\n\n--------------------------------\n\n'))
await build({
  ...common,
  external: [...common.external],
  entryPoints: [join(base, 'src/preload.ts')],
  outfile: join(out, 'preload.cjs'),
})
await writeFile(
  join(out, 'package.json'),
  JSON.stringify({
    name: 'universal-rpg-mapper',
    productName: 'UniversalRPGMapper',
    version: manifest.version,
    description: manifest.description,
    author: manifest.author,
    private: true,
    main: 'main.cjs',
  }),
)
await cp(resolve(base, '../viewer/dist'), join(out, 'viewer'), { recursive: true })
await generateDemo(join(out, 'demo'))

// Copy the multi-resolution Windows icon generated from assets/icon.svg.
const iconSource = join(base, 'assets/icon.ico')
if (!existsSync(iconSource)) await generateIcons()
await rm(join(out, 'app.ico'), { force: true })
await copyFile(iconSource, join(out, 'icon.ico'))
console.log('桌面端已构建 · ' + out)
