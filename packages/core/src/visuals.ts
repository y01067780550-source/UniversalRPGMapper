import type { AtlasMap, ContentBounds, MapVisuals, Transfer, UnifiedMap } from './index.js'

export function isStory(map: MapVisuals) {
  return map.classification === 'event-only' || map.classification === 'empty'
}

// Inclusive tile coordinates. Only the view uses this rectangle. Indexing a
// layer and looking up a transfer always use the original, uncropped grid.
function extend(bounds: ContentBounds, map: AtlasMap, x: number, y: number) {
  if (
    !Number.isSafeInteger(x) ||
    !Number.isSafeInteger(y) ||
    x < 0 ||
    y < 0 ||
    x >= map.width ||
    y >= map.height
  )
    return
  bounds.minX = Math.min(bounds.minX, Math.max(0, x - 1))
  bounds.minY = Math.min(bounds.minY, Math.max(0, y - 1))
  bounds.maxX = Math.max(bounds.maxX, Math.min(map.width - 1, x + 1))
  bounds.maxY = Math.max(bounds.maxY, Math.min(map.height - 1, y + 1))
}

export function enrichMap(
  map: UnifiedMap,
  showPictureCount?: number,
  transferCount = map.transfers.length,
): UnifiedMap {
  let count = 0
  const { width, height, tileWidth, tileHeight } = map
  const b = { minX: width, minY: height, maxX: -1, maxY: -1 }
  for (const layer of map.layers) {
    const ox = layer.offsetX ?? 0,
      oy = layer.offsetY ?? 0
    for (let i = 0; i < layer.data.length; i++) {
      const id = layer.data[i]
      if (!id) continue
      if (layer.kind !== 'shadow') count++
      if (map.parallax) continue
      const x = i % width,
        y = Math.floor(i / width)
      extend(b, map, x, y)
      // A non-grid-aligned layer can move the painted cell away from its anchor.
      if (ox || oy) {
        extend(b, map, x + Math.floor(ox / tileWidth), y + Math.floor(oy / tileHeight))
        extend(b, map, x + Math.ceil(ox / tileWidth), y + Math.ceil(oy / tileHeight))
      }
    }
  }
  map.stats = { nonEmptyTileCount: count, eventCount: map.events.length, transferCount }
  if (showPictureCount !== undefined) map.stats.showPictureCount = showPictureCount
  map.classification = count
    ? 'playable'
    : map.parallax
      ? 'parallax'
      : map.events.length || transferCount || map.transfers.length
        ? 'event-only'
        : 'empty'
  if (count && !map.parallax) {
    for (const e of map.events) extend(b, map, e.x, e.y)
    for (const t of map.transfers) {
      extend(b, map, t.sourceX, t.sourceY)
      if (t.targetMapId === map.id) extend(b, map, t.targetX, t.targetY)
    }
    map.contentBounds = b
  } else delete map.contentBounds
  return map
}

// Incoming transfers are only known after the project-wide scan. Include
// even landings from hidden maps, so filtering never changes the crop.
export function includeLandings(maps: AtlasMap[], transfers: Transfer[]) {
  const byId = new Map(maps.map((m) => [m.id, m]))
  for (const t of transfers) {
    const target = byId.get(t.targetMapId)
    if (target?.contentBounds) extend(target.contentBounds, target, t.targetX, t.targetY)
  }
}

export function artRegion(map: AtlasMap, trim: boolean) {
  const b = map.contentBounds
  const { tileWidth: w, tileHeight: h } = map
  if (
    trim &&
    b &&
    !map.hasParallax &&
    !('parallax' in map && map.parallax) &&
    map.classification === 'playable' &&
    [b.minX, b.minY, b.maxX, b.maxY].every(Number.isSafeInteger) &&
    b.minX >= 0 &&
    b.minY >= 0 &&
    b.maxX < map.width &&
    b.maxY < map.height &&
    b.maxX >= b.minX &&
    b.maxY >= b.minY
  )
    return { x: b.minX * w, y: b.minY * h, width: (b.maxX - b.minX + 1) * w, height: (b.maxY - b.minY + 1) * h }
  return { x: 0, y: 0, width: map.width * w, height: map.height * h }
}
