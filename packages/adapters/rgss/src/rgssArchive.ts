import { listFiles, readBytes, withReadOnlyFile } from '@urm/core/node'
import { decodeText } from './marshal.js'

export interface RgssVfs {
  files: string[]
  archives: string[]
  warnings: string[]
  has(path: string): boolean
  read(path: string): Promise<Buffer>
}

type Entry = { path: string; archive: string; offset: number; length: number; key: number }
type ReadRange = (offset: number, length: number) => Promise<Buffer>
type Warn = (message: string) => void
const MAX_ENTRIES = 100_000
const MAX_INDEX = 32 * 1024 * 1024
const MAX_NAME = 4096
const MAX_ASSET = 256 * 1024 * 1024
const step = (key: number) => (Math.imul(key, 7) + 3) >>> 0
const xor = (n: number, key: number) => (n ^ key) >>> 0

// Archive paths are logical keys only. They are never joined onto the host
// path or passed to an extraction command, even if the entry is missing.
function local(path: string) {
  const normalized = path.replace(/\\/g, '/')
  if (
    normalized.length > MAX_NAME ||
    /[:\x00-\x1f]/.test(normalized) ||
    normalized.split('/').some((part) => !part || /^[. ]+$/.test(part))
  )
    return
  return normalized
}
const useful = (path: string) => /^(?:Data\/|Graphics\/|Game\.ini$)/i.test(path)
const lookup = (path: string) => path.normalize('NFC').toLowerCase()

// The page cache is scoped to indexing. V1 skips arbitrary-sized payloads;
// V3 has a contiguous directory, so its pages can be substantially larger.
class Cursor {
  position = 0
  pageSize = 4096
  private page: Buffer = Buffer.alloc(0)
  private start = 0
  private consumed = 0
  constructor(
    readonly size: number,
    private readonly read: ReadRange,
  ) {}
  async take(n: number) {
    if (n < 0 || this.position + n > this.size) throw new Error('归档索引截断')
    if ((this.consumed += n) > MAX_INDEX) throw new Error('归档索引超过 32 MiB')
    if (this.position + n > this.start + this.page.length) {
      this.start = this.position
      this.page = await this.read(this.start, Math.min(this.size - this.start, Math.max(this.pageSize, n)))
    }
    const i = this.position - this.start
    this.position += n
    return this.page.subarray(i, i + n)
  }
  async uint(key = 0) {
    return xor((await this.take(4)).readUInt32LE(), key)
  }
  async name(length: number) {
    if (length < 1 || length > MAX_NAME) throw new Error('归档文件名长度无效')
    return Buffer.from(await this.take(length))
  }
}

async function indexArchive(root: string, archive: string, warn: Warn) {
  return withReadOnlyFile(root, archive, async (size, read) => {
    const cursor = new Cursor(size, read)
    if (size < 8) throw new Error('RGSSAD 文件头截断')
    const header = await cursor.take(8)
    if (header.toString('latin1', 0, 7) !== 'RGSSAD\0' || (header[7] !== 1 && header[7] !== 3)) {
      throw new Error('非标准 RGSSAD 加密头或版本，仅支持 v1 / v3')
    }
    const entries: Entry[] = []
    let count = 0
    function entry(name: Buffer, offset: number, length: number, key: number) {
      if (++count > MAX_ENTRIES) throw new Error('归档条目超过 100000')
      if (offset > size - length) throw new Error('归档条目范围越界')
      const path = local(decodeText(name))
      if (!path) {
        warn(archive + ' 含不安全的归档路径，已跳过')
        return
      }
      if (!useful(path)) return
      if (length > MAX_ASSET) {
        warn(archive + ' 内文件超过 256 MiB，已跳过 ' + path)
        return
      }
      entries.push({ path, archive, offset, length, key })
    }

    if (header[7] === 1) {
      let key = 0xdeadcafe
      while (cursor.position < size) {
        const name = await cursor.name(await cursor.uint(key))
        key = step(key)
        for (let i = 0; i < name.length; i++) {
          name[i] ^= key & 255
          key = step(key)
        }
        const length = await cursor.uint(key)
        key = step(key)
        // The data stream receives a copy of the key. Its state is not
        // carried into the next name, so indexing needs no payload reads.
        entry(name, cursor.position, length, key)
        cursor.position += length
      }
    } else {
      cursor.pageSize = 64 * 1024
      const key = (Math.imul(await cursor.uint(), 9) + 3) >>> 0
      let firstData = size
      for (;;) {
        const offset = await cursor.uint(key)
        if (offset === 0) break
        firstData = Math.min(firstData, offset)
        const length = await cursor.uint(key)
        const streamKey = await cursor.uint(key)
        const name = await cursor.name(await cursor.uint(key))
        for (let i = 0; i < name.length; i++) name[i] ^= key >>> ((i % 4) * 8)
        entry(name, offset, length, streamKey)
        if (cursor.position > firstData) throw new Error('归档文件表与内容重叠')
      }
      if (cursor.position > firstData) throw new Error('归档文件表与内容重叠')
    }
    return entries
  })
}

async function readEntry(root: string, entry: Entry) {
  return withReadOnlyFile(root, entry.archive, async (_, read) => {
    const data = await read(entry.offset, entry.length)
    let key = entry.key,
      i = 0
    for (; i + 4 <= data.length; i += 4) {
      data.writeUInt32LE(xor(data.readUInt32LE(i), key), i)
      key = step(key)
    }
    for (; i < data.length; i++) data[i] ^= key >>> (8 * (i % 4))
    return data
  })
}

export async function openVfs(gameDir: string): Promise<RgssVfs> {
  const warnings: string[] = []
  const warn = (s: string) => {
    if (warnings.length < 64) warnings.push(s.slice(0, 512))
    else if (warnings.length === 64) warnings.push('其余归档告警已省略')
  }
  const top = await listFiles(gameDir)
  const archives = top
    .filter((name) => /\.(?:rgssad|rgss2a|rgss3a)$/i.test(name))
    .sort((a, b) => Number(/^game\./i.test(b)) - Number(/^game\./i.test(a)) || a.localeCompare(b))
  const files = new Map<string, string | Entry>()
  async function loose(dir: string) {
    try {
      const names = await listFiles(gameDir, dir, true)
      return names.map((name) => (dir === '.' ? name : dir + '/' + name))
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') warn('无法枚举散落资源目录 ' + dir)
      return []
    }
  }
  // Restrict enumeration on Windows to the two resource trees. On case-
  // sensitive systems retain the actual spelling of even the top-level dirs.
  const physical =
    process.platform === 'win32'
      ? [...top, ...(await loose('Data')), ...(await loose('Graphics'))]
      : await loose('.')
  for (const path of physical) {
    if (local(path) && useful(path)) files.set(lookup(path), path)
  }
  if (archives.length > 32) warn('归档超过 32 个，仅检查前 32 个')
  for (const archive of archives.slice(0, 32)) {
    try {
      const entries = await indexArchive(gameDir, archive, warn)
      for (const e of entries) {
        if (files.size >= MAX_ENTRIES) {
          warn('虚拟文件索引已达 100000 个条目')
          break
        }
        if (!files.has(lookup(e.path))) files.set(lookup(e.path), e)
      }
    } catch (e) {
      warn(archive + ' 无法读取：' + (e instanceof Error ? e.message : String(e)))
    }
  }
  function resolve(path: string) {
    const normalized = local(path)
    return normalized ? files.get(lookup(normalized)) : undefined
  }
  return {
    files: [...files.values()].map((e) => (typeof e === 'string' ? e : e.path)),
    archives,
    warnings,
    has(path) {
      return resolve(path) !== undefined
    },
    async read(path) {
      const entry = resolve(path)
      if (!entry) throw new Error('RGSS 资源缺失或路径越界：' + path)
      return typeof entry === 'string' ? readBytes(gameDir, entry) : readEntry(gameDir, entry)
    },
  }
}
