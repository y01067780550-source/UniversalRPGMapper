import { basename } from 'node:path'
import { listDirectories, listFiles, withReadOnlyFile } from '@urm/core/node'

const unsupported = '检测到 Cocos Creator 引擎，当前版本暂不支持该引擎的地图解析'
const wrapped =
  '检测到 Cocos Creator 引擎（资源已加密或经过自定义封装，当前工具仅支持读取明文/标准归档的 2D 瓦片 RPG）'
const pngSignature = Buffer.from('89504e470d0a1a0a', 'hex')
const marker = /^cocos2d-js(?:-min)?(?:\.[\w-]+)?\.js$|^cocos2d\.dll$/i
const settings = /^settings.*\.(?:js|json)$/i
const config = /^config.*\.json$/i

type Directory = { path: string; files: string[]; dirs: string[] }
const relative = (dir: string, file: string) => (dir ? dir + '/' : '') + file

// Never navigate a guessed child path. Dirent-based nonrecursive lists from
// core omit symlinks, including links that point back into the project.
async function directory(root: string, path: string): Promise<Directory> {
  const [files, dirs] = await Promise.all([
    listFiles(root, path).catch(() => [] as string[]),
    listDirectories(root, path).catch(() => [] as string[]),
  ])
  return { path, files, dirs }
}

async function child(root: string, parent: Directory, name: string) {
  const entry = parent.dirs.find((dir) => dir.toLowerCase() === name)
  return entry ? directory(root, relative(parent.path, entry)) : undefined
}

// Creator stores native textures directly or one UUID shard below native/.
// Bound directory visits even for a huge bundle with no sampled textures.
async function pngNames(root: string, native: Directory, budget: { shards: number }) {
  const pngs = (files: string[], path: string) =>
    files
      .filter((file) => /\.png$/i.test(file))
      .sort()
      .slice(0, 2)
      .map((file) => relative(path, file))
  const found = pngs(native.files, native.path)
  for (const name of native.dirs.sort().slice(0, 16)) {
    if (found.length >= 2 || !budget.shards) break
    budget.shards--
    const path = relative(native.path, name)
    found.push(...pngs(await listFiles(root, path).catch(() => [] as string[]), path))
  }
  return found.slice(0, 2)
}

async function invalidConfig(root: string, file: string) {
  return withReadOnlyFile(root, file, async (size, read) => {
    // A very large or unreadable config is inconclusive, not evidence of encryption.
    if (size > 16 * 1024 * 1024) return false
    const bytes = await read(0, size)
    try {
      JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
      return false
    } catch {
      return true
    }
  }).catch(() => false)
}

async function invalidPng(root: string, file: string) {
  return withReadOnlyFile(
    root,
    file,
    async (size, read) => !(await read(0, Math.min(8, size))).equals(pngSignature),
  ).catch(() => false)
}

const priority = (name: string) => Number(/^(main|resources)$/i.test(name))

export async function cocosDiagnostic(root: string, files: string[], dirs: string[]) {
  const top = { path: '', files, dirs }
  const candidates = [top]
  // Accept a selected build, a packaged desktop application or a directory
  // partway along its resources/app/game path. No arbitrary tree walk.
  let current = top
  for (const name of ['resources', 'app', 'game']) {
    const next = await child(root, current, name)
    if (next) {
      current = next
      candidates.push(current)
    }
  }
  const budget = { bundles: 32, shards: 32 }
  let identified = false
  const configs: string[][] = [],
    textures: string[][] = []
  for (const base of candidates.reverse()) {
    const scriptName = base.files.some((file) => marker.test(file))
    identified ||= scriptName
    const assets =
      base === top && basename(root).toLowerCase() === 'assets' ? base : await child(root, base, 'assets')
    if (!assets) continue
    const src = await child(root, base, 'src')
    const hasSettings = src?.files.some((file) => settings.test(file))
    // Prefer the application bundles over the internal engine bundle.
    const names = [...assets.dirs].sort((a, b) => priority(b) - priority(a) || a.localeCompare(b, 'en'))
    const paths = names.slice(0, budget.bundles).map((dir) => relative(assets.path, dir))
    if (assets.files.some((name) => config.test(name))) paths.unshift(assets.path)
    for (const path of paths) {
      if (!budget.bundles || (configs.length >= 2 && textures.length >= 2)) break
      budget.bundles--
      const bundle = path === assets.path ? assets : await directory(root, path)
      const configsHere = bundle.files
        .filter((name) => config.test(name))
        .sort()
        .slice(0, 2)
      const hasImport = bundle.dirs.some((name) => /^import$/i.test(name))
      const hasNative = bundle.dirs.some((name) => /^native$/i.test(name))
      const complete = hasImport && hasNative && configsHere.length > 0
      const partial = (hasSettings || scriptName) && (configsHere.length || (hasImport && hasNative))
      if (!complete && !partial) continue
      identified = true
      if (configs.length < 2 && configsHere.length)
        configs.push(configsHere.map((name) => relative(path, name)))
      if (textures.length < 2 && hasNative) {
        const native = await child(root, bundle, 'native')
        const pngs = native ? await pngNames(root, native, budget) : []
        if (pngs.length) textures.push(pngs)
      }
    }
  }
  if (!identified) return
  // Prefer two different bundles. Budget is per diagnostic, never per folder.
  const sample = (groups: string[][]) =>
    groups.length === 2 ? groups.map((group) => group[0]) : (groups[0] ?? [])
  let invalid = false
  for (const file of sample(configs)) invalid ||= await invalidConfig(root, file)
  for (const file of sample(textures)) if (await invalidPng(root, file)) return wrapped
  return invalid ? wrapped : unsupported
}
