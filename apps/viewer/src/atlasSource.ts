import {
  assetsOf,
  drawMap,
  enrichMap,
  artRegion,
  includeLandings,
  type UnifiedMap,
  type UnifiedProject,
  type AtlasMap,
} from '@urm/core'
import type { Manifest } from './atlasModel.js'
import type { OpenedProject } from '@urm/core/viewer'

type Warn = (messages: string[]) => void
type Source = { map: UnifiedMap; images: Map<string, ImageBitmap> }
let fallback: ClassicPreview | undefined
let stamp = ''

export function resource(url: string) {
  return stamp ? url + (url.includes('?') ? '&' : '?') + stamp : url
}

export async function readProject(opened?: OpenedProject) {
  const key = (hash: string, version: string | number) =>
    new URLSearchParams({ projectHash: hash, version: String(version) }).toString()
  const response = await fetch('/api/project' + (opened ? '?' + key(opened.projectHash, opened.version) : ''))
  if (!response.ok) throw new Error((await response.json()).error)
  const project: UnifiedProject = await response.json()
  const hash = response.headers.get('X-URM-Project'),
    version = response.headers.get('X-URM-Version')
  stamp = hash && version ? key(hash, version) : ''
  return { project, atlasApi: response.headers.get('X-URM-Atlas') === '1' }
}

// An already running Phase 1 preview serves the updated bundle but only knows
// /api/project, /api/maps and /api/asset. Keep the existing URL and its read-only policy.
export async function loadManifest(project: UnifiedProject, atlasApi: boolean): Promise<Manifest> {
  if (!atlasApi) {
    fallback = new ClassicPreview()
    const maps = await fallback.scan(project)
    return { maps, projectId: await catalogId(project, maps) }
  }
  const response = await fetch(resource('/api/atlas'))
  if (!response.ok) throw new Error((await response.json()).error)
  const manifest: Manifest = await response.json()
  // Accept a Phase 1 preview layout only on explicit import. Auto-restore stays directory-specific.
  manifest.legacyId = await catalogId(project, manifest.maps)
  return manifest
}

async function catalogId(project: UnifiedProject, maps: AtlasMap[]) {
  const catalog = maps.map(({ width, height, tileWidth, tileHeight }, i) => ({
    ...project.maps[i],
    width,
    height,
    tileWidth,
    tileHeight,
  }))
  const signature = JSON.stringify([project.engine, project.name, catalog, project.transfers])
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(signature))
  return Array.from(new Uint8Array(digest), (n) => n.toString(16).padStart(2, '0')).join('')
}

export async function readImage(url: string, warn: Warn, signal?: AbortSignal) {
  if (fallback) return fallback.render(url, warn, signal)
  const response = await fetch(resource(url), { signal })
  if (!response.ok) throw new Error((await response.json()).error ?? '地图图像读取失败')
  const header = response.headers.get('X-Atlas-Warnings')
  const id = url.split('/')[3]
  if (header) warn((JSON.parse(decodeURIComponent(header)) as string[]).map((msg) => '#' + id + ' ' + msg))
  const image = await createImageBitmap(await response.blob())
  if (signal?.aborted) {
    image.close()
    signal.throwIfAborted()
  }
  return image
}

class ClassicPreview {
  private index = new Map<number, AtlasMap>()
  private recent?: Source
  private queue = Promise.resolve()
  private async read(id: number): Promise<UnifiedMap> {
    const res = await fetch('/api/maps/' + id)
    if (!res.ok) throw new Error((await res.json()).error)
    return res.json()
  }
  async scan(project: UnifiedProject) {
    const maps: AtlasMap[] = []
    for (const info of project.maps) {
      try {
        const map = await this.read(info.id)
        if (!map.classification) enrichMap(map)
        const { width, height, tileWidth, tileHeight, classification, stats, contentBounds } = map
        maps.push({
          ...info,
          width,
          height,
          tileWidth,
          tileHeight,
          classification,
          stats,
          contentBounds,
          hasParallax: !!map.parallax,
        })
      } catch {
        maps.push({ ...info, width: 1, height: 1, tileWidth: 32, tileHeight: 32 })
      }
    }
    includeLandings(maps, project.transfers)
    this.index = new Map(maps.map((m) => [m.id, m]))
    return maps
  }
  private async source(id: number, warn: Warn) {
    if (this.recent?.map.id === id) return this.recent
    for (const im of this.recent?.images.values() ?? []) im.close()
    this.recent = undefined
    const map = await this.read(id)
    const images = new Map<string, ImageBitmap>()
    const assets = assetsOf(map)
    while (assets.length)
      await Promise.all(
        assets.splice(0, 4).map(async (ref) => {
          try {
            const data = await fetch('/api/asset?ref=' + encodeURIComponent(ref))
            if (!data.ok) throw new Error((await data.json()).error)
            images.set(ref, await createImageBitmap(await data.blob()))
          } catch (err) {
            warn([ref + ' · ' + String(err)])
          }
        }),
      )
    this.recent = { map, images }
    return this.recent
  }
  render(path: string, warn: Warn, signal?: AbortSignal) {
    const job = this.queue.then(async () => {
      signal?.throwIfAborted()
      const url = new URL(path, location.href)
      const id = Number(url.pathname.split('/')[3])
      const { map, images } = await this.source(id, warn)
      signal?.throwIfAborted()
      const region = artRegion(this.index.get(id) ?? map, url.searchParams.get('trim') === '1')
      const { width: w, height: h } = region
      const size = Number(url.searchParams.get('size'))
      const x = Number(url.searchParams.get('x')) * 512,
        y = Number(url.searchParams.get('y')) * 512
      const width = size ? w : Math.min(512, w - x),
        height = size ? h : Math.min(512, h - y)
      const s = size ? Math.min(1, size / Math.max(w, h)) : 1
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.round(width * s))
      canvas.height = Math.max(1, Math.round(height * s))
      const ctx = canvas.getContext('2d')!
      ctx.scale(canvas.width / width, canvas.height / height)
      ctx.translate(-x - region.x, -y - region.y)
      warn(
        drawMap<ImageBitmap>(ctx, map, images, {
          sprites: url.searchParams.get('sprites') !== '0',
          viewport: { x: x + region.x, y: y + region.y, width, height },
        }),
      )
      return createImageBitmap(canvas)
    })
    this.queue = job.then(
      () => {},
      () => {},
    )
    return job
  }
}
