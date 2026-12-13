import type { EventGraphic, MapEvent, Transfer } from '@urm/core'

export function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

export function natural(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

type Warn = (message: string) => void

export function checkFields(record: Record<string, unknown>, expected: string, scope: string, warn: Warn) {
  const known = new Set(expected.split(' '))
  const extra = Object.keys(record).filter((k) => !known.has(k))
  if (extra.length) warn(scope + ' 含扩展字段，按标准格式解析，忽略 ' + extra.slice(0, 6).join(', '))
}

function classify(label: string, hasTransfer: boolean, npc: boolean, pages: boolean): MapEvent['kind'] {
  if (hasTransfer) return 'transfer'
  if (/chest|treasure|宝箱|寶箱|箱子|たからばこ|トレジャー/i.test(label)) return 'chest'
  if (/trigger|触发|觸發|开关|開關|トリガー/i.test(label)) return 'trigger'
  if (npc || /npc|村人|村民|店员|店員|商人/i.test(label)) return 'npc'
  return pages ? 'trigger' : 'other'
}

type CharacterRef = (name: string) => string | undefined

function initialGraphic(pages: unknown[], character: CharacterRef, warn: Warn): EventGraphic | undefined {
  // Event pages are conditional. Select a reproducible initial appearance
  // without evaluating switches, party contents, self-switches or scripts.
  const candidates = pages.filter(object).filter((page) => object(page.image))
  const page =
    candidates.find(
      ({ conditions }) =>
        !object(conditions) ||
        !Object.entries(conditions).some(([key, value]) => key.endsWith('Valid') && !!value),
    ) ?? candidates[0]
  if (!object(page?.image)) return
  const { tileId, characterName, characterIndex, direction, pattern } = page.image
  if (natural(tileId) && tileId > 0) {
    if (tileId < 1024) return { kind: 'tile', tileId }
    warn('事件图块 #' + tileId + ' 超出 B–E 图块范围，已跳过外观')
    return
  }
  if (typeof characterName !== 'string' || !characterName.trim()) return
  const name = characterName.trim()
  const assetRef = character(name)
  if (!assetRef) return
  const filename = name.split(/[\\/]/).at(-1) ?? name
  const signs = /^[!$]+/.exec(filename)?.[0] ?? ''
  const isBig = signs.includes('$')
  return {
    kind: 'character',
    assetRef,
    characterIndex: !isBig && natural(characterIndex) && characterIndex < 8 ? characterIndex : 0,
    direction: direction === 4 || direction === 6 || direction === 8 ? direction : 2,
    pattern: pattern === 0 || pattern === 2 ? pattern : 1,
    isBig,
    isObject: signs.includes('!'),
  }
}

export function scanEvents(
  raw: unknown,
  mapId: number,
  width: number,
  height: number,
  warn: Warn,
  character?: CharacterRef,
) {
  const events: MapEvent[] = [],
    transfers: Transfer[] = []
  let transferCount = 0,
    showPictureCount = 0
  const seen = new Set<string>()
  if (!Array.isArray(raw)) {
    if (raw != null) warn('events 不是事件数组，跳过事件解析')
    return { events, transfers, transferCount, showPictureCount }
  }
  for (const [index, event] of raw.entries()) {
    if (event == null) continue
    if (!object(event)) {
      warn('事件 #' + index + ' 的坐标或结构无效，已跳过')
      continue
    }
    // A parallel process can still contain commands when the editor has
    // placed its anchor outside the map. Count them, but emit no invalid points.
    const { x, y } = event
    const positioned = natural(x) && natural(y) && x < width && y < height
    if (!positioned) warn('事件 #' + index + ' 的坐标或结构无效，已跳过')
    checkFields(event, 'id name note pages x y', '事件', warn)
    const id = natural(event.id) && event.id ? event.id : index || 1
    const name = typeof event.name === 'string' && event.name.trim() ? event.name : 'EV' + id
    let label = name + ' ' + (typeof event.note === 'string' ? event.note : '')
    let hasTransfer = false,
      npc = false
    const pages = Array.isArray(event.pages) ? event.pages : []
    if (!Array.isArray(event.pages)) warn('事件 #' + id + ' 没有有效的事件页')
    for (const page of pages) {
      if (!object(page)) {
        warn('事件 #' + id + ' 含无效事件页')
        continue
      }
      checkFields(
        page,
        'conditions directionFix image list moveFrequency moveRoute moveSpeed moveType priorityType stepAnime through trigger walkAnime',
        '事件页',
        warn,
      )
      if (object(page.image) && typeof page.image.characterName === 'string') {
        const image = page.image.characterName
        label += ' ' + image
        if (image && !/^[!$]*!/.test(image)) npc = true
      }
      if (!Array.isArray(page.list)) {
        warn('事件 #' + id + ' 的命令列表无效')
        continue
      }
      for (const command of page.list) {
        if (!object(command)) {
          warn('事件命令格式异常，已忽略')
          continue
        }
        // Dialogue and shop commands are useful hints for invisible actors.
        if (command.code === 101 || command.code === 302) npc = true
        if (command.code === 356 || command.code === 357) {
          warn('存在插件命令，离线解析不执行插件，可能遗漏动态传送')
        }
        if (command.code === 231) showPictureCount++
        if (command.code !== 201) continue
        transferCount++
        if (!positioned) continue
        hasTransfer = true
        const p = Array.isArray(command.parameters) ? command.parameters : []
        if (p[0] === 1) {
          warn('事件 #' + id + ' 使用变量指定传送目的地，无法静态确定')
          continue
        }
        if (p[0] !== 0 || !natural(p[1]) || !p[1] || !natural(p[2]) || !natural(p[3])) {
          warn('事件 #' + id + ' 的 201 传送参数无效')
          continue
        }
        // Map pages are conditional. Include all direct possibilities once.
        const key = [x, y, p[1], p[2], p[3]].join('/')
        if (seen.has(key)) continue
        seen.add(key)
        transfers.push({
          sourceMapId: mapId,
          sourceX: x,
          sourceY: y,
          targetMapId: p[1],
          targetX: p[2],
          targetY: p[3],
        })
      }
    }
    if (!positioned) continue
    const graphic = character && initialGraphic(pages, character, warn)
    events.push({
      id,
      name,
      x,
      y,
      kind: classify(label, hasTransfer, npc, !!pages.length),
      ...(graphic ? { graphic } : {}),
    })
  }
  return { events, transfers, transferCount, showPictureCount }
}
