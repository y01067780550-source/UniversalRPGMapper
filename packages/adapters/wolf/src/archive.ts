import { listFiles, readBytes } from '@urm/core/node'
import { indexDxArchive, readDxEntry } from './dxArchive.js'

export interface WolfVfs {
  files: string[]
  archives: string[]
  indexed: { version: number; encrypted: boolean }[]
  warnings: string[]
  has(path: string): boolean
  read(path: string): Promise<Buffer>
}

type Source = { path: string; read: () => Promise<Buffer> }
const lookup = (path: string) => path.replace(/\\/g, '/').normalize('NFC').toLowerCase()
function safe(path: string) {
  return (
    path.length <= 4096 &&
    !/[:\x00-\x1f]/.test(path) &&
    !path.split(/[\\/]/).some((part) => !part || /^[. ]+$/.test(part))
  )
}
// A split package can contain either its children or its wrapper directory.
// Its mount point always comes from the trusted filesystem enumeration.
function mounted(archive: string, entry: string) {
  const mount = archive.slice(0, -5)
  const dir = mount.split('/').at(-1)!
  if (lookup(entry).startsWith(lookup(mount) + '/')) return entry
  if (lookup(entry).startsWith(lookup(dir) + '/')) return mount.slice(0, -dir.length) + entry
  return mount + '/' + entry
}

export async function openVfs(gameDir: string): Promise<WolfVfs> {
  const warnings: string[] = []
  const warn = (message: string) => {
    if (warnings.length < 64) warnings.push(message.slice(0, 512))
    else if (warnings.length === 64) warnings.push('其余 Wolf 归档告警已省略')
  }
  const entries = new Map<string, Source>()
  let total = 0
  function register(path: string, read: Source['read']) {
    if (!safe(path)) return true
    const key = lookup(path)
    if (entries.has(key)) return true
    if (entries.size >= 100_000 || total + path.length > 32 * 1024 * 1024) {
      warn('Wolf 虚拟文件索引超限，已停止加载')
      return false
    }
    total += path.length
    entries.set(key, { path, read })
    return true
  }
  const root = await listFiles(gameDir)
  const archives = root.filter((name) => /^data\.wolf$/i.test(name))
  const indexed: WolfVfs['indexed'] = []
  let physical: string[] = []
  try {
    physical =
      process.platform === 'win32'
        ? (await listFiles(gameDir, 'Data', true)).map((path) => 'Data/' + path)
        : (await listFiles(gameDir, '.', true)).filter((path) => /^data\//i.test(path))
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') warn('无法枚举 Data 散落资源')
  }
  for (const path of physical) {
    if (!safe(path)) continue
    if (/^data\/[^/]+\.wolf$/i.test(path)) archives.push(path)
    else if (!register(path, () => readBytes(gameDir, path))) break
  }
  if (archives.length > 64) warn('Wolf 归档超过 64 个，仅检查前 64 个')
  outer: for (const archive of archives.slice(0, 64)) {
    try {
      const index = await indexDxArchive(gameDir, archive)
      indexed.push({ version: index.version, encrypted: index.encrypted })
      for (const issue of index.issues) warn(archive + '：' + issue)
      for (const entry of index.entries) {
        const path = mounted(archive, entry.path)
        if (!register(path, () => readDxEntry(gameDir, archive, entry))) break outer
      }
    } catch (e) {
      warn(
        '检测到自定义加密的 Wolf 归档，需先解包 Data 目录后导入（' +
          archive +
          '，也可能文件已损坏：' +
          (e instanceof Error ? e.message : String(e)) +
          '）',
      )
    }
  }

  function resolve(path: string) {
    return safe(path) ? entries.get(lookup(path)) : undefined
  }
  return {
    files: [...entries.values()].map((entry) => entry.path),
    archives,
    indexed,
    warnings,
    has: (path) => !!resolve(path),
    async read(path) {
      const source = resolve(path)
      if (!source) throw new Error('Wolf 资源缺失或路径越界：' + path)
      return source.read()
    },
  }
}
