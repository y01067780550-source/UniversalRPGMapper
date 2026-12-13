import { createServer, type Server } from 'node:http'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { assetsOf } from '@urm/core'
import { commands, ProjectHost, type ViewerOptions } from './projectHost.js'
import { AtlasError } from './atlasRaster.js'
import { DetectionError } from './diagnostics.js'
import { supportHint } from './project.js'

const types: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
}

function indexParam(params: URLSearchParams, key: string) {
  const values = params.getAll(key)
  if (values.length !== 1 || !/^\d+$/.test(values[0]) || !Number.isSafeInteger(Number(values[0])))
    throw new AtlasError(400, key + ' 必须是一个非负整数')
  return Number(values[0])
}

function flagParam(params: URLSearchParams, key: string, fallback: boolean) {
  const values = params.getAll(key)
  if (!values.length) return fallback
  if (values.length !== 1 || !['0', '1'].includes(values[0])) throw new AtlasError(400, key + ' 必须为 0 或 1')
  return values[0] === '1'
}

// Headers are ASCII and bounded even when errors include long, localized asset names.
function warningHeader(warnings: string[]) {
  const sample: string[] = []
  for (const item of warnings.slice(0, 8)) {
    sample.push(item.length > 150 ? item.slice(0, 149) + '…' : item)
    if (encodeURIComponent(JSON.stringify(sample)).length > 3500) {
      sample.pop()
      break
    }
  }
  return encodeURIComponent(JSON.stringify(sample))
}

export async function serve(root?: string, port = 5173, options: ViewerOptions = {}): Promise<Server> {
  const dist = options.viewerDir ?? fileURLToPath(new URL('../../../apps/viewer/dist/', import.meta.url))
  await readFile(path.join(dist, 'index.html')).catch(() => {
    throw new Error('请先执行 npm run build 构建查看器')
  })
  const projects = new ProjectHost(options)
  await projects.start(root)
  const server = createServer(async (req, res) => {
    const send = (code: number, data: Uint8Array | string, type = 'application/json; charset=utf-8') => {
      res.writeHead(code, {
        'Content-Type': type,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Cross-Origin-Resource-Policy': 'same-origin',
        'Content-Security-Policy':
          "default-src 'self'; img-src 'self' blob:; style-src 'self' 'unsafe-inline'; object-src 'none'; frame-ancestors 'none'",
      })
      res.end(data)
    }
    const error = (code: number, message: string) =>
      send(code, JSON.stringify({ ok: false, error: message, warnings: [] }))
    const host = '127.0.0.1:' + req.socket.localPort
    if (
      !['GET', 'POST'].includes(req.method ?? '') ||
      req.headers.host !== host ||
      (req.headers['sec-fetch-site'] &&
        !['same-origin', 'none'].includes(String(req.headers['sec-fetch-site']))) ||
      (req.headers.origin && req.headers.origin !== 'http://' + host)
    )
      return error(403, '仅允许本机同源访问')
    try {
      const url = new URL(req.url ?? '/', 'http://' + host)
      const key = url.pathname
      if (req.method === 'POST') {
        if (!commands.has(key)) return error(403, '不允许向此接口提交数据')
        return send(200, JSON.stringify(await projects.command(req, key)))
      }
      if (key.startsWith('/api/')) {
        if (key === '/api/project/recent') return send(200, JSON.stringify(projects.list()))
        const active = projects.active
        if (!active) return error(422, projects.failure)
        const { session, atlas, allowed, version } = active
        const params = url.searchParams
        if (
          (params.has('version') && params.get('version') !== String(version)) ||
          (params.has('projectHash') && params.get('projectHash') !== atlas.manifest.projectId)
        )
          return error(409, '当前游戏已切换，请刷新页面。')
        res.setHeader('X-URM-Project', atlas.manifest.projectId)
        res.setHeader('X-URM-Version', version)
        if (key === '/api/project') {
          res.setHeader('X-URM-Atlas', '1')
          return send(200, JSON.stringify(session.project))
        }
        if (key === '/api/atlas') return send(200, JSON.stringify(atlas.manifest))
        const image = /^\/api\/atlas\/(\d+)\/(thumb|tile)\.png$/.exec(key)
        if (image) {
          const id = Number(image[1])
          const flags = { sprites: flagParam(params, 'sprites', true), trim: flagParam(params, 'trim', false) }
          const result =
            image[2] === 'thumb'
              ? await atlas.thumbnail(id, indexParam(params, 'size'), flags)
              : await atlas.tile(id, indexParam(params, 'x'), indexParam(params, 'y'), flags)
          if (res.destroyed) return
          res.setHeader('X-Atlas-Warning-Count', result.warnings.length)
          if (result.warnings.length) res.setHeader('X-Atlas-Warnings', warningHeader(result.warnings))
          return send(200, result.png, 'image/png')
        }
        const match = /^\/api\/maps\/(\d+)$/.exec(key)
        if (match) {
          const id = Number(match[1])
          const map = active.lastMap?.id === id ? active.lastMap : await session.read(id)
          active.lastMap = map
          for (const asset of assetsOf(map)) allowed.add(asset)
          return send(200, JSON.stringify(map))
        }
        if (key === '/api/asset') {
          const ref = url.searchParams.get('ref') ?? ''
          if (!allowed.has(ref)) return error(404, '未登记的纹理')
          const bytes = await session.asset(ref)
          const mime =
            bytes[0] === 0xff
              ? 'image/jpeg'
              : bytes[0] === 0x52
                ? 'image/webp'
                : bytes[0] === 0x47
                  ? 'image/gif'
                  : 'image/png'
          return send(200, bytes, mime)
        }
      }
      const file = key === '/' ? 'index.html' : key.slice(1)
      if (!/^(?:index\.html|favicon\.svg|assets\/[a-zA-Z0-9_.-]+)$/.test(file) || !types[path.extname(file)])
        return error(404, '资源不存在')
      return send(200, await readFile(path.join(dist, file)), types[path.extname(file)])
    } catch (err) {
      if (err instanceof DetectionError) {
        return send(
          422,
          JSON.stringify({
            ok: false,
            error: err.message + '\n' + supportHint,
            reason: err.message,
            resolvedPath: err.resolvedPath,
            warnings: [],
            ...err.diagnostics,
          }),
        )
      }
      if (err instanceof AtlasError) {
        if (err.status === 429) res.setHeader('Retry-After', '1')
        return error(err.status, err.message)
      }
      return error(422, (err as Error).message)
    }
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () => {
      server.off('error', reject)
      resolve()
    })
  })
  return server
}
