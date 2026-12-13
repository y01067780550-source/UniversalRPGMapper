import type { IncomingMessage } from 'node:http'
import type { ProjectSession } from '@urm/core/node'
import type { UnifiedMap } from '@urm/core'
import type { OpenedProject, ProjectList, DirectoryChoice, DirectoryDiagnostics } from '@urm/core/viewer'
import { AtlasError, AtlasRaster } from './atlasRaster.js'
import { cleanDirectory, detectProject, openProject, summary, supportHint } from './project.js'
import { canPick, pickDirectory } from './picker.js'
import { RecentProjects } from './recent.js'
import { DetectionError, failedProbe } from './diagnostics.js'

export interface ViewerOptions {
  recentFile?: string
  pick?: () => Promise<DirectoryChoice>
  viewerDir?: string
  onActivate?: (root: string, projectId: string) => void
}

interface ActiveGame {
  session: ProjectSession
  atlas: AtlasRaster
  version: number
  allowed: Set<string>
  lastMap?: UnifiedMap
}

export const commands = new Set([
  '/api/project/detect',
  '/api/project/open',
  '/api/project/recent/remove',
  '/api/system/pick-directory',
])

async function readBody(req: IncomingMessage, picker: boolean) {
  const max = 64 * 1024
  const declared = Number(req.headers['content-length'])
  if (declared > max) throw new AtlasError(413, '请求过大')
  if (picker && !req.headers['transfer-encoding'] && !declared) return ''
  if (req.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/json')
    throw new AtlasError(415, '请使用 application/json')
  const parts: Buffer[] = []
  let size = 0
  for await (const part of req.iterator({ destroyOnReturn: false })) {
    size += part.length
    if (size > max) throw new AtlasError(413, '请求过大')
    parts.push(part)
  }
  if (picker) return ''
  let data
  try {
    data = JSON.parse(Buffer.concat(parts).toString('utf8'))
  } catch {
    throw new AtlasError(400, 'JSON 请求格式不正确')
  }
  if (typeof data?.dirPath !== 'string' || !data.dirPath.trim()) throw new AtlasError(400, '请输入游戏目录')
  return data.dirPath as string
}

export class ProjectHost {
  active?: ActiveGame
  failure = '支持 RPG Maker MV、MZ、VX Ace、VX、XP、2000/2003、Wolf RPG Editor 和 Tiled。只读加载本地地图。'
  private initial?: ProjectList['initial']
  private recent: RecentProjects
  private busy = false
  private pickerSupported: boolean
  constructor(private options: ViewerOptions) {
    this.recent = new RecentProjects(options.recentFile)
    this.pickerSupported = !!options.pick || canPick
  }
  async start(root?: string) {
    await this.recent.read()
    if (!root) return
    try {
      const session = await openProject(root)
      await this.activate(session, false)
      this.initial = {
        dirPath: session.root,
        title: session.project.name,
        engineLabel: session.project.engineLabel ?? session.project.engine,
      }
    } catch (error) {
      this.failure = (error as Error).message
      console.warn(this.failure)
    }
  }
  list(): ProjectList {
    return {
      projects: this.recent.projects,
      initial: this.initial,
      activePath: this.active?.session.root,
      pickerSupported: this.pickerSupported,
      warning: this.recent.warning,
    }
  }
  private async activate(
    session: ProjectSession,
    remember: boolean,
    diagnostics?: DirectoryDiagnostics,
  ): Promise<OpenedProject> {
    // Build the entire candidate off to the side. Existing requests keep their
    // own snapshot, including that snapshot's asset allow-list and raster caches.
    const atlas = await AtlasRaster.open(session, remember)
    const info = await summary(session, diagnostics)
    const version = (this.active?.version ?? 0) + 1
    this.options.onActivate?.(session.root, atlas.manifest.projectId)
    this.recent.protect(session.root)
    this.active = { session, atlas, version, allowed: new Set() }
    if (remember) {
      await this.recent.update(session.root, {
        dirPath: session.root,
        title: info.gameTitle,
        engineLabel: info.engineLabel,
        lastOpenedAt: new Date().toISOString(),
      })
      if (this.recent.warning) info.warnings.push(this.recent.warning)
    }
    return { ...info, version, projectHash: atlas.manifest.projectId }
  }

  async command(req: IncomingMessage, key: string) {
    const picker = key === '/api/system/pick-directory'
    const path = await readBody(req, picker)
    if (this.busy) throw new AtlasError(409, '正在处理另一个游戏请求，请稍后重试')
    this.busy = true
    try {
      if (picker) {
        const choice = await (this.options.pick ?? pickDirectory)()
        this.pickerSupported = choice.supported
        return choice
      }
      if (key === '/api/project/recent/remove') {
        await this.recent.update(cleanDirectory(path))
        return this.list()
      }
      try {
        const { session, diagnostics } = await detectProject(path)
        if (key === '/api/project/detect') return await summary(session, diagnostics)
        try {
          return await this.activate(session, true, diagnostics)
        } catch (error) {
          const reason = (error as Error).message
          const row = diagnostics.probes.find((p) => p.adapterId === session.adapter.id)
          if (row) failedProbe(row, reason)
          throw new DetectionError(reason, diagnostics, session.root)
        }
      } catch (err) {
        if (err instanceof DetectionError) throw err
        throw new AtlasError(422, (err as Error).message + '\n' + supportHint)
      }
    } finally {
      this.busy = false
    }
  }
}
