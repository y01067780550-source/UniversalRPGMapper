import type {
  DirectoryChoice,
  OpenedProject,
  ProjectList,
  ProjectSummary,
  DirectoryDiagnostics,
  EngineProbe,
} from '@urm/core/viewer'
import { button, el, icon, notice } from './ui.js'
import { bindDesktopDrop } from './desktopDrop.js'

class ImportError extends Error {
  constructor(
    message: string,
    readonly diagnostics: Partial<DirectoryDiagnostics>,
  ) {
    super(message)
  }
}

const states: Record<EngineProbe['status'], string> = {
  matched: '已匹配',
  partial: '缺少文件',
  absent: '未发现',
  blocked: '无法解密',
  error: '无法读取',
}

function displayProbes(report?: Partial<DirectoryDiagnostics>) {
  const section = el<HTMLDetailsElement>('inspection')
  const list = el('probes')
  list.replaceChildren()
  section.hidden = !report?.probes?.length
  if (!report?.probes?.length) return
  const matches = report.probes.filter((p) => p.status === 'matched').length
  el('probe-count').textContent = matches + ' / ' + report.probes.length + ' 匹配'
  const extra = el('other-formats')
  extra.hidden = !matches || !report.unsupported?.length
  extra.textContent = report.unsupported?.join(' ') ?? ''
  // Keep the registry order. Use textContent even for untrusted filenames.
  for (const probe of report.probes) {
    const row = document.createElement('li')
    const label = document.createElement('span')
    const state = document.createElement('span')
    const hint = document.createElement('span')
    row.dataset.adapter = probe.adapterId
    row.dataset.status = probe.status
    label.textContent = probe.engineLabel
    state.textContent = states[probe.status]
    const missing = probe.missing.length
      ? (probe.status === 'absent' ? '需要 ' : '缺少 ') + probe.missing.join('、')
      : ''
    hint.textContent = [probe.detail, missing].filter(Boolean).join(' · ')
    row.append(label, state, hint)
    list.append(row)
  }
  section.open = true
}

async function request<T>(action: string, dirPath?: string): Promise<T> {
  const response = await fetch(
    '/api/' + action,
    dirPath === undefined
      ? {}
      : {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ dirPath }),
        },
  )
  if (response.status === 404 && action === 'project/recent')
    throw new Error(
      '当前服务版本较早。请在项目目录运行 npm.cmd run viewer -- --port 0，打开终端显示的新地址后即可切换游戏。',
    )
  const body = await response.json()
  if (action === 'project/detect' && !body.probes && (response.ok || /未发现受支持/.test(body.error ?? '')))
    throw new Error(
      '当前服务缺少新版引擎诊断。请在项目目录运行 npm.cmd run viewer -- --port 0，再打开终端显示的新地址。',
    )
  if (!response.ok) throw new ImportError(body.reason || body.error || '无法读取游戏，请检查本地服务。', body)
  return body
}

export function bindImport(refresh: (opened: OpenedProject) => Promise<void>) {
  const desktop = window.desktopBridge
  const panel = el<HTMLDialogElement>('import-dialog')
  const trigger = button('switch-game')
  const dir = el<HTMLInputElement>('game-dir')
  const form = el<HTMLFormElement>('game-form')
  const result = el('detect-result')
  const pick = button('pick-dir'),
    detect = button('detect-game'),
    open = button('open-game')
  const initial = button('initial-game'),
    list = el('recent-list')
  const close = button('import-close')
  let busy = false,
    available = false,
    verified = ''
  let pendingDrop: File[] | undefined
  function sync() {
    panel.setAttribute('aria-busy', String(busy))
    dir.readOnly = busy || !available
    for (const btn of panel.querySelectorAll('button')) btn.disabled = busy || (!available && btn !== close)
    detect.disabled = open.disabled = busy || !available || !dir.value.trim()
  }
  function status(state: 'hint' | 'error' | 'busy' | 'ok', message: string) {
    displayProbes()
    result.dataset.state = state
    result.replaceChildren()
    if (state === 'error') result.append(icon('TriangleAlert'))
    if (message) result.append(message)
  }
  function reset() {
    verified = ''
    status(
      'hint',
      desktop
        ? '也可粘贴目录路径，按 Enter 检测引擎和缺少的文件。'
        : '选择包含地图和图块的游戏目录。按 Enter 检测引擎和缺少的文件。',
    )
    sync()
  }
  async function task(action: () => Promise<void>) {
    if (busy) return
    busy = true
    sync()
    try {
      await action()
    } catch (e) {
      status(
        'error',
        e instanceof TypeError
          ? '无法连接本地服务，请检查服务是否仍在运行。'
          : e instanceof Error
            ? e.message
            : String(e),
      )
      if (e instanceof ImportError) displayProbes(e.diagnostics)
    } finally {
      busy = false
      open.querySelector('span')!.textContent = '读取游戏地图'
      sync()
      consumeDrop()
    }
  }
  function showInfo(info: ProjectSummary) {
    verified = dir.value
    status('ok', '')
    const group = document.createElement('div')
    const name = document.createElement('strong')
    name.textContent = info.gameTitle
    const sub = document.createElement('div')
    sub.textContent = [
      info.engineLabel,
      info.mapCount + ' 张地图',
      info.encryptedArchive ? '归档 ' + info.encryptedArchive : '独立文件',
    ].join('  ·  ')
    group.append(name, sub)
    if (!info.warnings[0]?.includes(info.resolvedPath)) {
      const path = document.createElement('small')
      path.textContent = info.resolvedPath
      group.append(path)
    }
    if (info.warnings.length) {
      const issues = document.createElement('small')
      issues.textContent =
        info.warnings[0] + (info.warnings.length > 1 ? '（共 ' + info.warnings.length + ' 条提示）' : '')
      group.append(issues)
    }
    result.append(icon('CircleCheck'), group)
    displayProbes(info)
  }
  async function inspect() {
    status('busy', '正在检测游戏目录…')
    showInfo(await request<ProjectSummary>('project/detect', dir.value))
  }
  async function openProject(path: string) {
    dir.value = path
    status('busy', '正在读取地图、索引传送点并生成全景…')
    open.querySelector('span')!.textContent = '读取中…'
    const game = await request<OpenedProject>('project/open', path)
    await refresh(game)
    document.body.classList.remove('sidebar')
    panel.close()
    notice('已打开 ' + game.gameTitle + ' · ' + game.mapCount + ' 张地图')
  }
  function load(path: string) {
    if (path.trim()) void task(() => openProject(path))
  }
  function history(data: ProjectList) {
    pick.hidden = !desktop && !data.pickerSupported
    const first = data.initial
    initial.hidden = !first
    initial.title = first?.title ?? ''
    initial.onclick = () => {
      if (first) load(first.dirPath)
    }
    list.replaceChildren()
    for (const game of data.projects) {
      const row = document.createElement('div')
      row.className = 'recent-row'
      const item = document.createElement('button'),
        text = document.createElement('span')
      const title = document.createElement('strong'),
        path = document.createElement('small'),
        label = document.createElement('em')
      const current = game.dirPath === data.activePath
      item.className = 'recent-entry'
      item.setAttribute('aria-current', String(current))
      item.title =
        game.dirPath + '\n' + game.engineLabel + ' · ' + new Date(game.lastOpenedAt).toLocaleString('zh-CN')
      item.dataset.path = game.dirPath
      title.textContent = game.title
      path.textContent = game.dirPath
      label.textContent = current ? '当前游戏' : game.engineLabel.replace('RPG Maker ', '')
      text.append(title, path)
      item.append(icon(current ? 'CircleCheck' : 'FolderOpen', 16), text, label)
      item.onclick = () => load(game.dirPath)
      const remove = document.createElement('button')
      remove.className = 'icon remove-game'
      remove.title = '从最近打开中移除'
      remove.setAttribute('aria-label', '从最近打开中移除 ' + game.title)
      remove.append(icon('X', 15))
      remove.onclick = () =>
        void task(async () => {
          history(await request<ProjectList>('project/recent/remove', game.dirPath))
        })
      row.append(item, remove)
      list.append(row)
    }
    if (!data.projects.length) {
      const empty = document.createElement('p')
      empty.textContent = '读取游戏后，可在这里一键重新打开。'
      list.append(empty)
    }
    el('history-issue').hidden = !data.warning
    el('history-issue').textContent = data.warning ?? ''
  }

  function showPanel() {
    dir.value = ''
    list.replaceChildren()
    initial.hidden = el('history-issue').hidden = true
    pick.hidden = !desktop
    available = !!desktop
    reset()
    panel.showModal()
    trigger.setAttribute('aria-expanded', 'true')
  }
  async function recent() {
    try {
      history(await request<ProjectList>('project/recent'))
      available = true
    } catch (error) {
      if (!desktop) throw error
      el('history-issue').hidden = false
      el('history-issue').textContent = '暂时无法读取最近打开的游戏。可直接选择文件夹。'
    }
  }
  // The initial project and a pending detection both update the shared view.
  // Finish those first, then import the last drop, including drops over a modal.
  function consumeDrop() {
    if (!desktop || !pendingDrop || busy || trigger.disabled) return
    const files = pendingDrop
    pendingDrop = undefined
    const fresh = !panel.open
    if (fresh) {
      document.querySelector<HTMLDialogElement>('dialog[open]')?.close()
      showPanel()
    }
    panel.scrollTop = 0
    verified = ''
    dir.value = ''
    void task(async () => {
      status('busy', '正在读取拖入的游戏目录…')
      if (fresh) await recent()
      if (files.length !== 1) throw new Error('请一次拖入一个游戏文件夹或 Game.exe。')
      const path = await desktop.directoryForDrop(files[0]).catch((error: unknown) => {
        const detail = error instanceof Error ? error.message : String(error)
        throw new Error(detail + '\n请拖入游戏文件夹或 Game.exe，或点击「浏览文件夹…」。')
      })
      if (!path?.trim()) throw new Error('无法获取游戏目录，请点击「浏览文件夹…」或粘贴目录路径。')
      dir.value = path
      await inspect()
      await openProject(path)
    })
  }
  if (desktop) {
    el('desktop-drop-hint').hidden = false
    bindDesktopDrop((files) => {
      pendingDrop = files
      consumeDrop()
    })
  }

  button('choose-game').onclick = () => trigger.click()
  trigger.onclick = () => {
    if (panel.open || busy) return
    showPanel()
    void task(async () => {
      await recent()
      dir.focus()
    })
  }
  close.onclick = () => panel.close()
  panel.onclose = () => trigger.setAttribute('aria-expanded', String(panel.open))
  panel.oncancel = (e) => {
    if (busy) e.preventDefault()
  }
  dir.oninput = reset
  dir.onblur = (e) => {
    if (
      !busy &&
      panel.open &&
      dir.value.trim() &&
      verified !== dir.value &&
      !(e.relatedTarget instanceof HTMLButtonElement)
    )
      void task(inspect)
  }
  form.onsubmit = (e) => {
    e.preventDefault()
    if (dir.value.trim()) void task(inspect)
  }
  open.onclick = () => load(dir.value)
  pick.onclick = () =>
    void task(async () => {
      status('busy', '请在系统窗口中选择游戏文件夹…')
      const selection = desktop
        ? await desktop.pickDirectory()
        : await request<DirectoryChoice>('system/pick-directory', '')
      if (!selection.supported) {
        pick.hidden = true
        status('hint', selection.error ?? '当前环境不支持选择框，请粘贴目录路径。')
      } else if (selection.error) {
        status('error', selection.error)
      } else if (selection.dirPath) {
        dir.value = selection.dirPath
        await inspect()
      } else reset()
    })
  return consumeDrop
}
