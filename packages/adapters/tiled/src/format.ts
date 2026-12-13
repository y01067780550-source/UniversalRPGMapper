import { gunzipSync, inflateSync } from 'node:zlib'
import { XMLParser, XMLValidator } from 'fast-xml-parser'
import { readText } from '@urm/core/node'

/** TMJ and TMX converge here. Keep unknown fields opaque, including plugin properties. */
export type Entry = Record<string, unknown>
export class OtherDocument extends Error {}

export function entries(value: unknown): Entry[] {
  return Array.isArray(value) ? value.filter(isEntry) : []
}

function isEntry(value: unknown): value is Entry {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function num(value: unknown, fallback = 0): number {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return fallback
  const n = Number(value)
  return Number.isFinite(n) ? n : fallback
}

export function int(value: unknown, fallback = 0): number {
  const n = num(value, NaN)
  return Number.isSafeInteger(n) ? n : fallback
}

const known = new Set([
  'mapid',
  'parentid',
  'name',
  'layerkind',
  'kind',
  'type',
  'targetmapid',
  'targetx',
  'targety',
  'blocked',
  'solid',
  'collision',
  'passable',
  'passability',
])

export function props(node: Entry, warn?: (message: string) => void): Entry {
  const pairs = entries(node.properties).map((p) => {
    const key = String(p.name).toLowerCase()
    if (!known.has(key) && key !== 'x' && key !== 'y') warn?.(`自定义属性 ${key || '（无名称）'} 不参与绘制`)
    return [key, p.value]
  })
  return Object.fromEntries(pairs)
}

const parser = new XMLParser({
  preserveOrder: true,
  attributeNamePrefix: '',
  ignoreAttributes: false,
  parseTagValue: false,
  parseAttributeValue: false,
  ignoreDeclaration: true,
  ignorePiTags: true,
  processEntities: false,
})

function unescapeXml(value: string): string {
  const names: Record<string, string> = { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' }
  return value.replace(
    /&(lt|gt|amp|apos|quot|#x[0-9a-fA-F]+|#\d+);/g,
    (_, key: string) =>
      names[key] ?? String.fromCodePoint(parseInt(key.slice(key[1] === 'x' ? 2 : 1), key[1] === 'x' ? 16 : 10)),
  )
}

function attrs(node: Entry): Entry {
  const data = node[':@']
  if (!isEntry(data)) return {}
  return Object.fromEntries(Object.entries(data).map(([k, v]) => [k, unescapeXml(String(v))]))
}

function content(nodes: Entry[]): string {
  return unescapeXml(
    nodes
      .map((n) => n['#text'] ?? '')
      .join('')
      .trim(),
  )
}

function tileData(children: Entry[]): string | number[] {
  if (children.some((n) => n.tile)) return children.filter((n) => n.tile).map((n) => int(attrs(n).gid))
  return content(children)
}

// A grouped XML object would lose the relative order of <group>, <layer> and <objectgroup>.
function fromXml(tag: string, node: Entry, depth = 0): Entry {
  if (depth > 64) throw new Error('XML 图层嵌套过深')
  const out = attrs(node)
  const layers: Entry[] = [],
    tilesets: Entry[] = [],
    tiles: Entry[] = [],
    objects: Entry[] = []
  for (const child of entries(node[tag])) {
    const key = Object.keys(child)[0]
    if (!key) continue
    const children = entries(child[key])
    switch (key) {
      case 'properties':
        out.properties = children
          .filter((n) => n.property)
          .map((n) => {
            const p = attrs(n)
            return { ...p, value: p.value ?? content(entries(n.property)) }
          })
        break
      case 'layer':
      case 'objectgroup':
      case 'imagelayer':
      case 'group':
        layers.push({ ...fromXml(key, child, depth + 1), type: key === 'layer' ? 'tilelayer' : key })
        break
      case 'object':
        objects.push(fromXml(key, child, depth + 1))
        break
      case 'tileset':
        tilesets.push(fromXml(key, child, depth + 1))
        break
      case 'tile':
        tiles.push(fromXml(key, child, depth + 1))
        break
      case 'animation':
        out.animation = children.filter((n) => n.frame).map(attrs)
        break
      case 'tileoffset':
        out.tileoffset = attrs(child)
        break
      case 'image': {
        const image = attrs(child)
        out.image = image.source
        out.imagewidth = image.width
        out.imageheight = image.height
        out.transparentcolor = image.trans
        break
      }
      case 'data': {
        const { encoding, compression } = attrs(child)
        out.encoding = encoding
        out.compression = compression
        const chunks = children.filter((n) => n.chunk)
        if (chunks.length) out.chunks = chunks.map((n) => ({ ...attrs(n), data: tileData(entries(n.chunk)) }))
        else out.data = tileData(children)
        break
      }
    }
  }
  if (layers.length) out.layers = layers
  if (tilesets.length) out.tilesets = tilesets
  if (tiles.length) out.tiles = tiles
  if (objects.length) out.objects = objects
  return out
}

export async function documentAt(root: string, path: string, tag: 'map' | 'tileset'): Promise<Entry> {
  const text = (await readText(root, path)).replace(/^\uFEFF/, '')
  if (!text.trimStart().startsWith('<')) {
    const doc: unknown = JSON.parse(text)
    if (
      !isEntry(doc) ||
      (doc.type && doc.type !== tag) ||
      (tag === 'map' && !('layers' in doc || 'tilewidth' in doc || doc.type === 'map'))
    ) {
      throw new OtherDocument('无效的 Tiled JSON 文档')
    }
    return doc
  }
  // Translation Memory eXchange also uses .tmx, but its root is <tmx>, not <map>.
  if (tag === 'map' && /<tmx(?:\s|>)/i.test(text)) throw new OtherDocument('不是 Tiled 地图')
  if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw new Error('TMX/TSX 不支持 DTD 或外部实体')
  // Legacy TMX can have millions of empty tile elements. Compact only pure GID
  // lists before constructing the XML tree, leaving chunks and metadata intact.
  const compact = text.replace(/<data\s*>([\s\S]*?)<\/data>/g, (block, body: string) => {
    if (body.length < 8192 || body.replace(/<tile\s+gid="\d+"\s*\/>/g, '').trim()) return block
    return (
      '<data encoding="csv">' + Array.from(body.matchAll(/gid="(\d+)"/g), (m) => m[1]).join(',') + '</data>'
    )
  })
  const validation = XMLValidator.validate(compact)
  if (validation !== true) throw new Error(`XML 行 ${validation.err.line}: ${validation.err.msg}`)
  const doc = entries(parser.parse(compact)).find((n) => Array.isArray(n[tag]))
  if (!doc) throw new OtherDocument(`缺少 <${tag}> 根元素`)
  return fromXml(tag, doc)
}

/** The expected grid size also bounds decompression of untrusted map data. */
export function decodeGids(layer: Entry, data: unknown, count: number): unknown[] | Uint32Array {
  if (Array.isArray(data)) return data
  if (typeof data !== 'string') throw new Error('缺少图层数据')
  if (layer.encoding === 'csv')
    return data
      .trim()
      .replace(/,\s*$/, '')
      .split(',', count + 1)
  if (layer.encoding !== 'base64') throw new Error(`不支持编码 ${String(layer.encoding)}`)
  let bytes: Buffer = Buffer.from(data, 'base64')
  const options = { maxOutputLength: count * 4 }
  switch (layer.compression || '') {
    case '':
      break
    case 'zlib':
      bytes = inflateSync(bytes, options)
      break
    case 'gzip':
      bytes = gunzipSync(bytes, options)
      break
    default:
      throw new Error(`不支持压缩格式 ${String(layer.compression)}`)
  }
  if (bytes.length % 4 !== 0) throw new Error('图层数据不是完整的 32 位 GID 序列')
  const ids = new Uint32Array(Math.min(bytes.length / 4, count + 1))
  for (let i = 0; i < ids.length; i++) ids[i] = bytes.readUInt32LE(i * 4)
  return ids
}
