import { AdapterRegistry, ProjectSession, listDirectories, listFiles } from '@urm/core/node'
import { RpgMakerAdapter } from '@urm/mv-mz'
import { RgssAdapter } from '@urm/rgss'
import { Rm2kAdapter } from '@urm/rm2k'
import { WolfAdapter } from '@urm/wolf'
import { TiledAdapter } from '@urm/tiled'
import path from 'node:path'
import { realpath, stat } from 'node:fs/promises'
import type { DirectoryDiagnostics, ProjectSummary } from '@urm/core/viewer'
import {
  describeProbes,
  DetectionError,
  failedProbe,
  failureReason,
  unsupportedEngines,
} from './diagnostics.js'

export function registry() {
  return new AdapterRegistry()
    .register(new RpgMakerAdapter())
    .register(new RgssAdapter())
    .register(new Rm2kAdapter())
    .register(new WolfAdapter())
    .register(new TiledAdapter())
}

export async function openProject(root: string) {
  try {
    return await ProjectSession.open(registry(), root)
  } catch (err) {
    const error = err as NodeJS.ErrnoException
    if (error.code === 'ENOENT') throw new Error('找不到目录 ' + path.basename(root))
    if (error.message?.startsWith('未发现受支持')) {
      const hints = await unsupportedEngines(root)
      if (hints.length) throw new Error(hints.join('\n'))
    }
    throw err
  }
}

export const supportHint =
  '请选择含 data 或 www/data（MV、MZ）、Data/MapInfos（VX Ace、VX、XP）、Game.rgss3a、Game.rgss2a、Game.rgssad、RPG_RT.lmt 与 .lmu、Data/MapData 与 TileSetData.dat、.wolf 或 .tmj / .tmx 地图的目录。'

export function cleanDirectory(raw: string) {
  let value = raw.trim()
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))
    value = value.slice(1, -1).trim()
  if (!value || /[\x00-\x1f]/.test(value)) throw new Error('请输入有效的游戏目录')
  if (/^[\\/]{2}/.test(value)) throw new Error('仅支持本地目录，请使用本机磁盘路径')
  return path.resolve(value.replace(/[\\/]/g, path.sep))
}

async function directory(value: string) {
  const requested = cleanDirectory(value)
  try {
    const root = await realpath(requested)
    if (!(await stat(root)).isDirectory()) throw new Error('请选择文件夹，不能选择文件')
    if (path.parse(root).root === root) throw new Error('请选择具体游戏目录，避免扫描整个磁盘')
    return root
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') throw new Error('目录不存在，请检查路径')
    if (code === 'EACCES' || code === 'EPERM') throw new Error('没有权限读取该目录')
    throw e
  }
}

// Check only names when locating the root. A full RGSS probe indexes the archive
// and reads databases, which we only need to do once for the chosen directory.
async function makerRoot(dir: string) {
  if (await new RpgMakerAdapter().detect(dir)) return true
  const data = await listFiles(dir, 'Data').catch(() => [])
  if (data.some((name) => /^Map(?:Infos|\d+)\.(?:rvdata2?|rxdata)$|\.wolf$/i.test(name))) return true
  if ((await listFiles(dir, 'Data/MapData').catch(() => [])).some((name) => /\.mps$/i.test(name))) return true
  if ((await listFiles(dir, 'Data/BasicData').catch(() => [])).some((name) => /^TileSetData\.dat$/i.test(name)))
    return true
  const files = await listFiles(dir).catch(() => [])
  return files.some((name) =>
    /\.(?:rgssad|rgss2a|rgss3a)$|^Data\.wolf$|^RPG_RT\.l(?:mt|db)$|^Map\d+\.lmu$/i.test(name),
  )
}

// Don't recursively probe arbitrary ancestors for Tiled projects. That would
// include unrelated siblings (for example all games in a library).
async function gameRoot(selected: string) {
  // Some Windows launchers keep the MV/MZ project one level below the EXE.
  // Only accept an actual bin directory with matching metadata, never a link.
  const bin = (await listDirectories(selected)).find((name) => /^bin$/i.test(name))
  if (
    bin &&
    (await listFiles(selected)).some((file) => /\.exe$/i.test(file)) &&
    !(await makerRoot(selected)) &&
    (await new RpgMakerAdapter().detect(path.join(selected, bin)))
  )
    return path.join(selected, bin)
  const leaf = path.basename(selected).toLowerCase()
  if (!/^(www|data|maps|img|graphics|tilesets|autotiles|system|chipset|mapdata|basicdata|mapchip)$/.test(leaf))
    return selected
  const parent = path.dirname(selected)
  const above = path.dirname(parent)
  if (parent === above) return selected
  if (leaf === 'www' && (await new RpgMakerAdapter().detect(parent))) return parent
  if (await makerRoot(selected)) return selected
  const nested = /^(www|data|maps|img|graphics)$/i.test(path.basename(parent))
  if (
    nested &&
    above !== path.dirname(above) &&
    path.basename(parent).toLowerCase() === 'www' &&
    (await new RpgMakerAdapter().detect(above))
  )
    return above
  if (await makerRoot(parent)) return parent
  if (nested && above !== path.dirname(above) && (await makerRoot(above))) return above
  if (
    /^(maps|data|www)$/.test(leaf) &&
    (await listFiles(selected, '.', true)).some((file) => /\.tm[jx]$/i.test(file))
  )
    return parent
  return selected
}

export async function detectProject(dirPath: string) {
  const selected = await directory(dirPath)
  const root = await gameRoot(selected)
  const engines = registry()
  const results = []
  for await (const result of engines.probe(root)) results.push(result)
  const diagnostics = await describeProbes(root, results)
  let session: ProjectSession | undefined
  for (const [index, { adapter, matched }] of results.entries()) {
    if (!matched) continue
    const row = diagnostics.probes[index]
    try {
      const info = await adapter.probeInfo?.(root)
      if (info?.missing) row.missing = info.missing
      const candidate = await ProjectSession.fromAdapter(adapter, root)
      const { engineLabel, maps, warnings } = candidate.project
      row.engineLabel = engineLabel ?? row.engineLabel
      const archive = await adapter.encryptedArchive?.(root)
      const issue = warnings.find((w) => /加密|密钥/.test(w))
      row.detail = [
        maps.length + ' 张地图',
        archive,
        info?.detail,
        issue ?? (row.detail.includes('加密') ? row.detail : ''),
      ]
        .filter(Boolean)
        .join(' · ')
      session ??= candidate
    } catch (e) {
      failedProbe(row, (e as Error).message)
      if (row.status === 'blocked') row.missing = []
    }
  }
  if (!session) throw new DetectionError(failureReason(diagnostics), diagnostics, root)
  if (selected !== root) {
    const note =
      path.dirname(root) === selected
        ? '已定位启动器下的游戏目录：'
        : '选中了子目录，已自动向上定位游戏根目录：'
    session.project.warnings.unshift(note + root)
  }
  return { session, diagnostics }
}

export async function summary(
  session: ProjectSession,
  diagnostics?: DirectoryDiagnostics,
): Promise<ProjectSummary> {
  const { project, root, adapter } = session
  return {
    ok: true,
    ...diagnostics,
    resolvedPath: root,
    adapterId: adapter.id,
    engineLabel: project.engineLabel ?? adapter.id,
    gameTitle: project.name,
    mapCount: project.maps.length,
    encryptedArchive: await adapter.encryptedArchive?.(root),
    warnings: [...project.warnings],
  }
}
