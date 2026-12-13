export interface MapInfo {
  id: number
  name: string
  parentId: number
}
export interface Transfer {
  sourceMapId: number
  sourceX: number
  sourceY: number
  targetMapId: number
  targetX: number
  targetY: number
}
export interface MapEvent {
  id: number
  name: string
  x: number
  y: number
  kind: 'npc' | 'chest' | 'trigger' | 'transfer' | 'other'
  graphic?: EventGraphic
}
export interface EventGraphic {
  kind: 'tile' | 'character'
  tileId?: number
  assetRef?: string
  characterIndex?: number
  direction?: number
  pattern?: number
  isBig?: boolean
  isObject?: boolean
}
export interface MapParallax {
  assetRef: string
  zeroOrigin?: boolean
  loopX?: boolean
  loopY?: boolean
  showInEditor?: boolean
}
export interface ContentBounds {
  minX: number
  minY: number
  maxX: number
  maxY: number
}
export interface MapStats {
  nonEmptyTileCount: number
  eventCount: number
  transferCount: number
  showPictureCount?: number
}
export interface MapVisuals {
  classification?: 'playable' | 'parallax' | 'event-only' | 'empty'
  stats?: MapStats
  contentBounds?: ContentBounds
}
export interface Slice {
  asset: string
  sx: number
  sy: number
  sw: number
  sh: number
  dx: number
  dy: number
  dw: number
  dh: number
}
export interface Tile {
  frames: { duration: number; parts: Slice[] }[]
  flipH?: boolean
  flipV?: boolean
  flipD?: boolean
}
export interface Layer {
  kind: 'ground' | 'auto' | 'upper' | 'shadow'
  data: number[]
  opacity?: number
  offsetX?: number
  offsetY?: number
  name?: string
}
export interface UnifiedMap extends MapInfo, MapVisuals {
  parallax?: MapParallax
  width: number
  height: number
  tileWidth: number
  tileHeight: number
  layers: Layer[]
  tiles: Record<string, Tile>
  passability: number[]
  events: MapEvent[]
  transfers: Transfer[]
  warnings: string[]
}
export interface UnifiedProject {
  engine: string
  engineLabel?: string
  name: string
  maps: MapInfo[]
  transfers: Transfer[]
  warnings: string[]
}
export interface IEngineAdapter {
  readonly id: string
  detect(gameDir: string): Promise<boolean>
  listMaps(gameDir: string): Promise<MapInfo[]>
  parseMap(gameDir: string, mapId: number): Promise<UnifiedMap>
  loadTilesetAsset(gameDir: string, assetRef: string): Promise<Uint8Array>
  projectName?(gameDir: string): Promise<string>
  engineLabel?(gameDir: string): Promise<string>
  encryptedArchive?(gameDir: string): Promise<string | undefined>
  // After detection the adapter can refine loose-file hints using its
  // read-only archive index. Do not expose keys or member data here.
  probeInfo?(gameDir: string): Promise<{ detail?: string; missing?: string[] }>
  isPlaceholder?(map: UnifiedMap): boolean
  warnings?(gameDir: string): Promise<string[]>
}
export interface AssetDecoder {
  decode(input: Uint8Array, key: string): Uint8Array
}
export * from './draw.js'
export * from './atlasLayout.js'
export * from './visuals.js'
