import type { AssetDecoder, IEngineAdapter, MapInfo, UnifiedMap } from '@urm/core'
import { enrichMap } from '@urm/core'
import { listFiles, readJson, exists } from '@urm/core/node'
import { imageFolders, imageRef, loadSheet, resolveSheets, RpgMakerDecoder } from './assets.js'
import { checkFields, natural, object, scanEvents } from './events.js'
import { ParallaxAssets } from './parallax.js'
import { buildGrid } from './tiles.js'

export { RpgMakerDecoder }

const mapPattern = /^map(\d+)\.json$/i
const mapKeys =
  'autoplayBgm autoplayBgs battleback1Name battleback2Name bgm bgs disableDashing displayName encounterList encounterStep height note parallaxLoopX parallaxLoopY parallaxName parallaxShow parallaxSx parallaxSy scrollType specifyBattleback tilesetId width data events'

async function layout(root: string) {
  const candidates = await Promise.all(
    ['', 'www/'].map(async (prefix) => {
      const data = prefix + 'data/'
      const files = await listFiles(root, data).catch(() => [])
      const names = new Map(files.map((file) => [file.toLowerCase(), file]))
      const metadata = ['mapinfos.json', 'tilesets.json', 'system.json'].filter((key) => names.has(key))
      const hasMaps = files.some((name) => mapPattern.test(name))
      const valid = metadata.length >= 2 || (hasMaps && names.has('mapinfos.json'))
      return {
        data,
        prefix,
        names,
        score: valid ? metadata.length + (hasMaps ? 4 : 0) : 0,
      }
    }),
  )
  const best = candidates.sort((a, b) => b.score - a.score)[0]
  return best.score ? best : undefined
}

async function catalog(root: string) {
  const found = await layout(root)
  if (!found) throw new Error('找不到 RPG Maker MV/MZ 的 data 或 www/data 目录')
  const { data, prefix, names } = found
  const warnings: string[] = []
  const load = async (file: string): Promise<unknown> => {
    const name = names.get(file.toLowerCase())
    if (!name) {
      warnings.push('缺失 ' + data + file)
      return
    }
    try {
      return await readJson(root, data + name)
    } catch {
      warnings.push(data + name + ' 读取失败，请核对 JSON 格式与文件权限')
    }
  }
  const [rawInfo, rawSets, system, images] = await Promise.all([
    load('MapInfos.json'),
    load('Tilesets.json'),
    load('System.json'),
    imageFolders(root, prefix, (msg) => warnings.push(msg)),
  ])
  const imageNames = Object.values(images).flatMap((folder) => [...folder.files.values()])
  if (!Array.isArray(rawInfo)) warnings.push('MapInfos 不可用，按地图文件名建立目录')
  if (!Array.isArray(rawSets)) warnings.push('Tilesets 不可用，使用占位符')
  if (!object(system)) warnings.push('System 不可用，采用默认 48 px 格子，无法读取加密密钥')
  const config = object(system) ? system : {}
  const key = typeof config.encryptionKey === 'string' ? config.encryptionKey.trim() : ''
  if (imageNames.some((n) => /\.(?:rpgmvp|png_)$/i.test(n)) && !/^[0-9a-f]{32}$/i.test(key))
    warnings.push('检测到加密图块，但 System.json 中的密钥缺失或格式错误，无法解密的图块将显示占位符')
  const js = data.slice(0, -5) + 'js/'
  const mz =
    (await exists(root, js + 'rmmz_core.js')) ||
    'tileSize' in config ||
    'advanced' in config ||
    imageNames.some((f) => /\.png_$/i.test(f))
  const mv = (await exists(root, js + 'rpg_core.js')) || imageNames.some((f) => /\.rpgmvp$/i.test(f))
  const size = config.tileSize ?? 48
  const tileSize = natural(size) && size > 0 && size <= 512 && size % 4 === 0 ? size : 48
  if (size !== tileSize) warnings.push('非标准 tileSize，按 48 px 解析')

  const fileById = new Map<number, string>()
  for (const file of names.values()) {
    const match = mapPattern.exec(file)
    if (!match) continue
    const id = Number(match[1])
    if (natural(id) && id > 0) fileById.set(id, data + file)
  }
  const infoById = new Map<number, MapInfo>()
  const order = new Map<number, number>()
  if (Array.isArray(rawInfo)) {
    for (const [i, row] of rawInfo.entries()) {
      if (row == null) continue
      if (!object(row)) {
        warnings.push('MapInfos 第 ' + i + ' 项结构无效')
        continue
      }
      const id = natural(row.id) ? row.id : i
      if (!id) continue
      if (!fileById.has(id)) {
        warnings.push('目录中的地图 #' + id + ' 缺少数据文件')
        continue
      }
      infoById.set(id, {
        id,
        name: typeof row.name === 'string' && row.name.trim() ? row.name : 'Map' + id,
        parentId: natural(row.parentId) && row.parentId !== id ? row.parentId : 0,
      })
      order.set(id, natural(row.order) ? row.order : id)
    }
  }
  for (const [id, file] of fileById) {
    if (infoById.has(id)) continue
    if (Array.isArray(rawInfo)) warnings.push('地图 #' + id + ' 未在 MapInfos 中登记')
    infoById.set(id, { id, name: file.slice(data.length, -5), parentId: 0 })
  }
  const maps = [...infoById.values()].sort((a, b) => (order.get(a.id) ?? a.id) - (order.get(b.id) ?? b.id))
  return {
    fileById,
    infoById,
    maps,
    warnings,
    images,
    tileSize,
    parallax: new ParallaxAssets(),
    tilesets: Array.isArray(rawSets) ? (rawSets as unknown[]) : [],
    name: typeof config.gameTitle === 'string' ? config.gameTitle : '',
    label: mz === mv ? 'RPG Maker MV / MZ' : mz ? 'RPG Maker MZ' : 'RPG Maker MV',
    key,
  }
}

export class RpgMakerAdapter implements IEngineAdapter {
  readonly id = 'rpg-maker-mv-mz'
  private readonly placeholders = new WeakSet<UnifiedMap>()
  isPlaceholder(map: UnifiedMap) {
    return this.placeholders.has(map)
  }
  private readonly decoder: AssetDecoder
  private current?: { root: string; value: ReturnType<typeof catalog> }

  constructor(decoder: AssetDecoder = new RpgMakerDecoder()) {
    this.decoder = decoder
  }

  async detect(gameDir: string) {
    return !!(await layout(gameDir))
  }

  // Share database reads across a batch. Opening a new project via listMaps
  // refreshes the catalog; individual MapNNN.json files are always read live.
  private open(root: string, refresh = false) {
    if (refresh || this.current?.root !== root) this.current = { root, value: catalog(root) }
    return this.current.value
  }
  async listMaps(gameDir: string) {
    return (await this.open(gameDir, true)).maps.map((info) => ({ ...info }))
  }
  async projectName(gameDir: string) {
    return (await this.open(gameDir)).name
  }
  async engineLabel(gameDir: string) {
    return (await this.open(gameDir)).label
  }
  async warnings(gameDir: string) {
    return [...(await this.open(gameDir)).warnings]
  }
  async loadTilesetAsset(gameDir: string, assetRef: string) {
    const db = await this.open(gameDir)
    return loadSheet(gameDir, assetRef, db.key, this.decoder, db.images)
  }

  async parseMap(gameDir: string, mapId: number): Promise<UnifiedMap> {
    const db = await this.open(gameDir)
    const info = db.infoById.get(mapId),
      file = db.fileById.get(mapId)
    if (!info || !file) throw new Error('地图编号不存在 #' + mapId)
    const source = await readJson(gameDir, file)
    if (!object(source)) throw new Error(file + ' 地图结构无效')
    const { width, height, tilesetId } = source
    if (
      !natural(width) ||
      !natural(height) ||
      !width ||
      !height ||
      Math.max(width, height) > 65535 ||
      width * height > 4_194_304
    ) {
      throw new Error(file + ' 地图尺寸非法或超过 4194304 格')
    }
    const issues = new Set<string>()
    function warn(message: string) {
      if (issues.size < 100) issues.add(message)
      else if (!issues.has(message)) issues.add('本地图告警过多，已省略后续内容')
    }
    checkFields(source, mapKeys, '地图', warn)
    const raw = natural(tilesetId) ? db.tilesets[tilesetId] : undefined
    if (!object(raw)) warn('对应图块集未找到，使用占位符')
    const set = object(raw) ? raw : {}
    checkFields(set, 'flags id mode name note tilesetNames', '图块集', warn)
    const { tilesets, characters, parallaxes } = db.images
    const sheet = resolveSheets(
      tilesets.directory,
      tilesets.files,
      Array.isArray(set.tilesetNames) ? set.tilesetNames : [],
      warn,
    )
    const { events, transfers, showPictureCount, transferCount } = scanEvents(
      source.events,
      mapId,
      width,
      height,
      warn,
      (name) => {
        const ref = imageRef(characters.directory, characters.files, name)
        // A tile-only project may carry actor names solely as map metadata.
        if (!ref && characters.present)
          warn('缺失事件贴图或路径无效 ' + characters.directory + name + '，保留事件标注')
        return ref
      },
    )
    const grid = buildGrid(
      {
        width,
        height,
        size: db.tileSize,
        loopY: source.scrollType === 1 || source.scrollType === 3,
        data: Array.isArray(source.data) ? source.data : [],
        flags: Array.isArray(set.flags) ? set.flags : [],
        eventTileIds: events.flatMap((event) => (event.graphic?.tileId ? [event.graphic.tileId] : [])),
      },
      sheet,
      warn,
    )
    let parallax: UnifiedMap['parallax']
    const name = typeof source.parallaxName === 'string' ? source.parallaxName.trim() : ''
    if (name) {
      const ref = imageRef(parallaxes.directory, parallaxes.files, name)
      if (ref)
        parallax = await db.parallax.resolve(
          ref,
          name,
          source.parallaxLoopX,
          source.parallaxLoopY,
          source.parallaxShow,
          (asset) => loadSheet(gameDir, asset, db.key, this.decoder, db.images),
          warn,
        )
      else warn('缺失远景图或路径无效 ' + parallaxes.directory + name + '，使用默认底色')
    }
    const map = enrichMap(
      {
        ...info,
        width,
        height,
        tileWidth: db.tileSize,
        tileHeight: db.tileSize,
        ...grid,
        events,
        transfers,
        ...(parallax ? { parallax } : {}),
        warnings: [...issues],
      },
      showPictureCount,
      transferCount,
    )
    if (!parallax && (!Array.isArray(source.data) || !source.data.length)) this.placeholders.add(map)
    return map
  }
}
