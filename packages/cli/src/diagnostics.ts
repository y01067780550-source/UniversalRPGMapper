import { listDirectories, listFiles, type AdapterProbe } from '@urm/core/node'
import type { DirectoryDiagnostics, EngineProbe } from '@urm/core/viewer'
import { cocosDiagnostic } from './cocosDiagnostics.js'

// Directory hints only explain the actual plug-in results. They never choose
// the active adapter, parse a game or imply that an archive was decrypted.
const names: Record<string, string> = {
  'rpg-maker-mv-mz': 'RPG Maker MV / MZ',
  rgss: 'RPG Maker VX Ace / VX / XP',
  rm2k: 'RPG Maker 2000 / 2003',
  wolf: 'Wolf RPG Editor',
  tiled: 'Tiled',
}

type Evidence = { found: string[]; missing: string[]; note?: string }
type EvidenceTable = Record<string, Evidence>
const wolfLocked = '检测到自定义加密的 Wolf 归档，需先解包 Data 目录后导入'

function requirements(files: string[], checks: [string, RegExp][]): Evidence {
  const found: string[] = [],
    missing: string[] = []
  for (const [pattern, match] of checks) {
    const hit = files.find((name) => match.test(name))
    if (hit) found.push(hit)
    else missing.push(pattern)
  }
  return { found, missing }
}
async function files(root: string, dir: string) {
  return listFiles(root, dir).catch(() => [] as string[])
}

export async function unsupportedEngines(root: string, top?: string[], directories?: string[]) {
  const contents = top ?? (await files(root, '.'))
  const dirs = directories ?? (await listDirectories(root).catch(() => []))
  const detected: string[] = []
  const unity =
    dirs.find((d) => /^.+_Data$/i.test(d)) ??
    contents.find((n) => /^UnityPlayer\.dll$|^globalgamemanagers$/i.test(n))
  if (unity) detected.push('发现 Unity 游戏特征（' + unity + '）。暂不支持 Unity 的原生资源包。')
  const unreal = contents.find((n) => /\.uproject$|-Win(?:32|64)-Shipping\.exe$|\.(?:utoc|ucas)$/i.test(n))
  const hasEngine = dirs.some((d) => /^Engine$/i.test(d))
  const packages = async (dir: string) => (await files(root, dir)).some((n) => /\.(pak|ucas|utoc)$/i.test(n))
  let ue =
    !!unreal ||
    (await packages('Content/Paks')) ||
    (await packages('Paks')) ||
    (hasEngine &&
      (await listDirectories(root, 'Engine/Binaries').catch(() => [])).some((d) => /^Win(?:32|64)$/i.test(d)))
  if (!ue && hasEngine) {
    for (const d of dirs.slice(0, 32)) {
      if (await packages(d + '/Content/Paks')) {
        ue = true
        break
      }
    }
  }
  if (ue || (hasEngine && dirs.some((n) => /^(Binaries|EngineData)$/i.test(n))))
    detected.push('发现 Unreal Engine 游戏特征。暂不支持 Unreal 工程及其打包地图。')
  if (
    dirs.some((d) => /^renpy$/i.test(d)) ||
    [...contents, ...(await files(root, 'game'))].some((n) => /\.(?:rpyc?|rpa)$/i.test(n))
  )
    detected.push("发现 Ren'Py 脚本或归档。暂不支持将其场景解析为图块地图。")
  if (contents.some((n) => /^project\.godot$|\.pck$/i.test(n)))
    detected.push('发现 Godot 工程或 PCK 资源包。暂不支持直接读取 Godot 原生场景。')
  const cocos = await cocosDiagnostic(root, contents, dirs)
  if (cocos) detected.push(cocos)
  return detected
}

async function evidence(root: string, top: string[]) {
  const [data, www, basic, mapData] = await Promise.all(
    ['Data', 'www/data', 'Data/BasicData', 'Data/MapData'].map((d) => files(root, d)),
  )
  const json = process.platform === 'win32' ? data : await files(root, 'data')
  const mvChecks: [string, RegExp][] = [
    ['MapInfos.json', /^MapInfos\.json$/i],
    ['Tilesets.json', /^Tilesets\.json$/i],
    ['System.json', /^System\.json$/i],
    ['MapNNN.json', /^Map\d+\.json$/i],
  ]
  const mv = requirements(json, mvChecks),
    web = requirements(www, mvChecks)
  const isWeb = web.found.length > mv.found.length
  const maker = isWeb ? web : mv
  const textures = await files(root, (isWeb ? 'www/' : '') + 'img/tilesets')
  if (textures.some((n) => /\.(?:rpgmvp|png_)$/i.test(n)))
    maker.note = '检测到加密图块，使用对应 System.json 中的密钥读取。'
  if (!maker.found.length) maker.missing = ['data/ 或 www/data/ 下的 MapInfos.json、MapNNN.json 等']
  else if (!textures.length) maker.missing.push((isWeb ? 'www/' : '') + 'img/tilesets/ 图块')

  const rgssArchive = top.find((n) => /\.(?:rgssad|rgss[23]a)$/i.test(n))
  const rgss = requirements(data, [
    ['Data/MapInfos.*', /^MapInfos\.(rvdata2?|rxdata)$/i],
    ['Data/MapNNN.*', /^Map\d+\.(rvdata2?|rxdata)$/i],
  ])
  if (rgssArchive) {
    rgss.found.unshift(rgssArchive)
    rgss.missing = []
  }
  if (!rgss.found.length) rgss.missing = ['Data/MapInfos.rvdata2、.rvdata、.rxdata 或 RGSS 归档']

  const rm2k = requirements(top, [
    ['RPG_RT.lmt', /^RPG_RT\.lmt$/i],
    ['RPG_RT.ldb', /^RPG_RT\.ldb$/i],
    ['MapXXXX.lmu', /^Map\d+\.lmu$/i],
  ])
  if (rm2k.found.length && !(await files(root, 'ChipSet')).some((n) => /\.(png|bmp|xyz)$/i.test(n)))
    rm2k.missing.push('ChipSet/ 图块')

  const wolfArchive = top.find((n) => /^Data\.wolf$/i.test(n)) ?? data.find((n) => /\.wolf$/i.test(n))
  const wolf = requirements(
    [...basic, ...mapData],
    [
      ['Data/BasicData/TileSetData.dat', /^TileSetData\.dat$/i],
      ['Data/MapData/*.mps', /\.mps$/i],
    ],
  )
  if (wolfArchive) {
    wolf.found.unshift(wolfArchive)
    wolf.missing = []
  }
  if (!wolf.found.length) wolf.missing = ['Data/MapData/*.mps 与 TileSetData.dat，或 .wolf 归档']
  const tiled: Evidence = { found: [], missing: ['*.tmj 或 *.tmx 地图文件'] }
  return { 'rpg-maker-mv-mz': maker, rgss, rm2k, wolf, tiled } satisfies EvidenceTable
}

export function failedProbe(row: EngineProbe, reason: string) {
  row.status = /自定义加密|加密头|无法解密|不支持的加密|密钥|非标准 RGSSAD/.test(reason) ? 'blocked' : 'error'
  row.detail = reason.includes(wolfLocked) ? wolfLocked + '。也请检查归档是否完整。' : reason.slice(0, 360)
}

export async function describeProbes(root: string, results: AdapterProbe[]): Promise<DirectoryDiagnostics> {
  const top = await listFiles(root)
  const [hints, unsupported] = await Promise.all([evidence(root, top), unsupportedEngines(root, top)])
  const categories: EvidenceTable = hints
  const probes = results.map(({ adapter: { id }, matched, error }): EngineProbe => {
    const info = categories[id] ?? { found: [], missing: [] }
    const status = matched ? 'matched' : info.found.length ? 'partial' : 'absent'
    const missing = matched && id === 'tiled' ? [] : info.missing
    const row: EngineProbe = {
      adapterId: id,
      engineLabel: names[id] ?? id,
      status,
      missing,
      detail:
        info.note ??
        (matched
          ? info.found.length
            ? info.found.slice(0, 2).join(' · ')
            : '找到地图文件'
          : info.found.length
            ? '已找到 ' + info.found.join('、')
            : ''),
    }
    if (error) failedProbe(row, error)
    return row
  })
  return { probes, unsupported }
}

export function failureReason(report: DirectoryDiagnostics) {
  const failure =
    report.probes.find((r) => r.status === 'blocked') ?? report.probes.find((r) => r.status === 'error')
  if (failure) return failure.detail
  if (report.unsupported.length)
    return report.unsupported.join('\n') + '\n如有单独的 Tiled 地图，请选择包含 TMJ / TMX 和图块素材的目录。'
  const partial = report.probes.find((r) => r.status === 'partial')
  if (partial) return partial.engineLabel + ' 目录不完整。请检查 ' + partial.missing.join('、') + '。'
  return '未发现可读取的地图。请确认选择了游戏根目录，或查看下方所需文件。'
}

export class DetectionError extends Error {
  constructor(
    message: string,
    readonly diagnostics: DirectoryDiagnostics,
    readonly resolvedPath: string,
  ) {
    super(message)
  }
}
