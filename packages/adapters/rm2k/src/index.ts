import { basename } from 'node:path'
import type { IEngineAdapter, MapInfo, UnifiedMap } from '@urm/core'
import { listFiles, readBytes, withReadOnlyFile } from '@urm/core/node'
import { decodeText } from '@urm/rgss/marshal'
import { chipsetFiles } from './images.js'
import { Lcf, checkFields, markers, message, numberAt, type Decode, type Warn } from './lcf.js'
import { chipGrid, type Chipset } from './tiles.js'

const mapFile = /^map(\d+)\.lmu$/i
const mapFields = [
  1, 2, 3, 11, 31, 32, 33, 34, 35, 36, 37, 38, 40, 41, 42, 48, 49, 50, 51, 52, 53, 54, 55, 56, 60, 61, 62, 71,
  72, 81, 90, 91,
]

function warnings() {
  const issues = new Set<string>()
  const warn = (msg: string) => {
    if (issues.size < 100) issues.add(msg)
    else if (!issues.has(msg)) issues.add('其余 LCF 告警已省略')
  }
  return { issues, warn }
}

function decoder(encoding: string, warn: Warn): Decode {
  const aliases: Record<string, string> = {
    '932': 'shift_jis',
    '936': 'gbk',
    '949': 'euc-kr',
    '950': 'big5',
    '65001': 'utf-8',
    '1250': 'windows-1250',
    '1251': 'windows-1251',
    '1252': 'windows-1252',
  }
  let explicit: TextDecoder | undefined
  if (encoding) {
    const code = encoding.toLowerCase().replace(/^(?:cp|windows-?)/, '')
    try {
      explicit = new TextDecoder(aliases[code] || encoding, { fatal: true })
    } catch {
      warn('不支持的字符集 ' + encoding + '，尝试 UTF-8、CP932 或 GBK')
    }
  }
  return (bytes) => {
    if (!bytes?.length) return ''
    if (bytes.length > 8192) throw new Error('LCF 名称字段过长')
    if (explicit) {
      try {
        return explicit.decode(bytes).trim()
      } catch {
        /* fall back to auto-detection */
      }
    }
    return decodeText(bytes).trim()
  }
}

async function catalog(root: string) {
  const files = await listFiles(root)
  const file = (name: string) => files.find((path) => path.toLowerCase() === name)
  const lmt = file('rpg_rt.lmt'),
    ldb = file('rpg_rt.ldb'),
    ini = file('rpg_rt.ini')
  const mapFiles = new Map<number, string>()
  const { issues, warn } = warnings()
  for (const name of files) {
    const id = Number(mapFile.exec(name)?.[1])
    if (!Number.isSafeInteger(id) || id <= 0) continue
    if (mapFiles.has(id)) warn('重复 LMU 地图编号 #' + id + '，跳过 ' + name)
    else mapFiles.set(id, name)
  }
  if (!lmt && !ldb && !mapFiles.size) return
  let title = '',
    decode = decoder('', warn)
  if (ini)
    try {
      const bytes = await withReadOnlyFile(root, ini, (size, read) => read(0, Math.min(size, 1 << 20)))
      // Parse ASCII INI keys before decoding the title. Preserve the raw
      // title bytes until the optional EasyRPG Encoding hint is available.
      const wide = bytes.length >= 2 && bytes.readUInt16LE() === 0xfeff
      const text = (wide ? bytes.toString('utf16le') : bytes.toString('latin1')).replace(
        /^(?:\uFEFF|\xef\xbb\xbf)/,
        '',
      )
      const encoding = /^[ \t]*Encoding[ \t]*=[ \t]*([a-z\d_-]{1,64})[ \t]*\r?$/im.exec(text)?.[1] ?? ''
      decode = decoder(encoding, warn)
      const rawTitle = /^[ \t]*GameTitle[ \t]*=[ \t]*(.*)$/im.exec(text)?.[1] ?? ''
      title = wide ? rawTitle.trim() : decode(Buffer.from(rawTitle, 'latin1'))
    } catch (err) {
      warn('RPG_RT.ini 读取失败：' + message(err))
    }
  const mapsById = new Map<number, MapInfo>(),
    order = new Map<number, number>()
  if (lmt)
    try {
      const tree = new Lcf(await readBytes(root, lmt), 'LcfMapTree')
      for (const [id, info] of tree.records()) {
        if (!id || numberAt(info, 4, 1) === 2) continue // editor root and encounter areas
        checkFields(info, [1, 2, 3, 4, 5, 6, 7, 11, 12, 21, 22, 31, 32, 33, 41, 44, 51], 'LMT 地图目录', warn)
        if (!mapFiles.has(id)) {
          warn('LMT 地图 #' + id + ' 缺少 LMU 文件')
          continue
        }
        const parent = numberAt(info, 2)
        mapsById.set(id, { id, name: decode(info.get(1)) || 'Map' + id, parentId: parent === id ? 0 : parent })
      }
      if (tree.remaining) {
        const entries = tree.uint()
        if (entries > 65536 || entries > tree.remaining) throw new Error('LMT 树顺序表长度异常')
        for (let i = 0; i < entries; i++) order.set(tree.uint(), i)
      }
    } catch (err) {
      warn('RPG_RT.lmt 读取失败，按 LMU 文件补齐目录：' + message(err))
    }
  else warn('缺失 RPG_RT.lmt，按 LMU 文件生成地图目录')
  for (const [id, path] of mapFiles)
    if (!mapsById.has(id)) {
      if (lmt) warn('地图 #' + id + ' 未在 LMT 中登记，使用文件名')
      mapsById.set(id, { id, name: path.slice(0, -4), parentId: 0 })
    }
  const maps = [...mapsById.values()].sort(
    (a, b) => (order.get(a.id) ?? Infinity) - (order.get(b.id) ?? Infinity) || a.id - b.id,
  )
  for (const map of maps) if (!mapsById.has(map.parentId)) map.parentId = 0
  const sets = new Map<number, Chipset>()
  let label = 'RPG Maker 2000/2003'
  if (ldb)
    try {
      const db = new Lcf(await readBytes(root, ldb), 'LcfDataBase').fields()
      checkFields(
        db,
        Array.from({ length: 22 }, (_, i) => 11 + i),
        'LDB',
        warn,
      )
      const system = db.get(0x16)
      const version = system ? numberAt(new Lcf(system).fields(), 0x0a) : 0
      label =
        version === 2003 || (!version && [0x1d, 0x1e, 0x20].some((key) => db.has(key)))
          ? 'RPG Maker 2003'
          : 'RPG Maker 2000'
      const raw = db.get(0x14)
      if (!raw) throw new Error('无 ChipSet 字段 0x14')
      for (const [id, chip] of new Lcf(raw).records()) {
        checkFields(chip, [1, 2, 3, 4, 5, 11, 12], 'LDB ChipSet', warn)
        const lower = chip.get(4),
          upper = chip.get(5)
        if ((lower && lower.length !== 162) || (upper && upper.length !== 144))
          warn('ChipSet #' + id + ' 的通行度表长度异常，缺失部分按默认值处理')
        sets.set(id, {
          name: decode(chip.get(1)),
          filename: decode(chip.get(2)),
          lower: lower && Buffer.from(lower.subarray(0, 162)),
          upper: upper && Buffer.from(upper.subarray(0, 144)),
          cyclic: !!numberAt(chip, 11),
          fast: !!numberAt(chip, 12),
        })
      }
    } catch (err) {
      warn('RPG_RT.ldb 读取失败：' + message(err))
    }
  else warn('缺失 RPG_RT.ldb，图块使用占位符')
  const images = await chipsetFiles(root, warn)
  return {
    title: title || basename(root),
    label,
    sets,
    mapsById,
    maps,
    mapFiles,
    warnings: [...issues],
    decode,
    images,
  }
}

export class Rm2kAdapter implements IEngineAdapter {
  readonly id = 'rm2k'
  private readonly placeholders = new WeakSet<UnifiedMap>()
  private current?: { root: string; result: ReturnType<typeof catalog> }
  private async open(root: string) {
    if (this.current?.root !== root) this.current = { root, result: catalog(root) }
    const db = await this.current.result
    if (!db) throw new Error('未找到 RPG Maker 2000/2003 地图文件')
    return db
  }
  async detect(root: string) {
    this.current = { root, result: catalog(root) }
    return !!(await this.current.result)
  }
  async listMaps(root: string) {
    const db = await this.open(root)
    if (!db.maps.length)
      throw new Error('RPG Maker 2000/2003 工程缺少 MapNNNN.lmu 地图文件。' + db.warnings.join('；'))
    return db.maps.map((info) => ({ ...info }))
  }
  async projectName(root: string) {
    return (await this.open(root)).title
  }
  async engineLabel(root: string) {
    return (await this.open(root)).label
  }
  async warnings(root: string) {
    return [...(await this.open(root)).warnings]
  }
  async loadTilesetAsset(root: string, asset: string) {
    return Buffer.from(await (await this.open(root)).images.read(asset))
  }
  isPlaceholder(map: UnifiedMap) {
    return this.placeholders.has(map)
  }
  async parseMap(root: string, id: number): Promise<UnifiedMap> {
    const db = await this.open(root)
    const info = db.mapsById.get(id),
      path = db.mapFiles.get(id)
    if (!info || !path) throw new Error('未知 LMU 地图 #' + id)
    const { issues, warn } = warnings()
    let map: UnifiedMap
    try {
      const unit = new Lcf(await readBytes(root, path), 'LcfMapUnit').fields()
      checkFields(unit, mapFields, 'LMU', warn)
      const width = numberAt(unit, 2, 20),
        height = numberAt(unit, 3, 15)
      if (!width || !height || Math.max(width, height) > 65535 || width * height > 4194304)
        throw new Error('LMU 尺寸非法或地图超过 4194304 格')
      const setId = numberAt(unit, 1, 1)
      const chip = db.sets.get(setId)
      if (!chip) warn('缺失 ChipSet #' + setId + '，使用占位符')
      const asset =
        chip &&
        (await db.images.resolve(chip.filename, (msg) =>
          warn('图块集 #' + setId + (chip.name ? '「' + chip.name + '」' : '') + '：' + msg),
        ))
      const lower = unit.get(0x47),
        upper = unit.get(0x48)
      const grid = chipGrid(width * height, lower, upper, chip ?? { filename: '' }, asset, warn)
      const marks = markers(unit.get(0x51), id, width, height, db.decode, warn)
      map = { ...info, width, height, tileWidth: 16, tileHeight: 16, ...grid, ...marks, warnings: [...issues] }
      if (!lower?.length && !upper?.length) this.placeholders.add(map)
    } catch (err) {
      warn(path + ' 读取失败，显示占位符：' + message(err))
      map = {
        ...info,
        width: 1,
        height: 1,
        tileWidth: 16,
        tileHeight: 16,
        layers: [{ kind: 'ground', data: [1] }],
        tiles: {},
        passability: [15],
        events: [],
        transfers: [],
        warnings: [...issues],
      }
      this.placeholders.add(map)
    }
    return map
  }
}
