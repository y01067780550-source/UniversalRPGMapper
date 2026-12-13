import { app, BrowserWindow, dialog, ipcMain, Menu, screen, type IpcMainInvokeEvent } from 'electron'
import { mkdirSync, readFileSync, writeFileSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createDesktopSession } from './index.js'
import { DesktopStorage, dropDirectory, portableDirectory } from './portable.js'

const name = 'UniversalRPGMapper'
app.setName(name)
const base = dirname(app.isPackaged ? process.execPath : app.getAppPath())
const home = portableDirectory(base, app.getPath('userData'))
mkdirSync(home, { recursive: true })
app.setPath('userData', home)
app.setPath('sessionData', home)
const stateFile = join(home, 'window.json')
const appDir = app.getAppPath()
let session: Awaited<ReturnType<typeof createDesktopSession>> | undefined
let window: BrowserWindow | undefined
let storage: DesktopStorage | undefined
let quitting = false

function readState() {
  const { width, height } = screen.getPrimaryDisplay().workAreaSize
  let state
  try {
    state = JSON.parse(readFileSync(stateFile, 'utf8'))
  } catch {
    /* first run or malformed state */
  }
  const clamp = (n: unknown, pre: number, min: number, max: number) =>
    Math.min(max, Math.max(min, typeof n === 'number' && Number.isInteger(n) ? n : pre))
  return {
    width: clamp(state?.width, 1360, 840, width),
    height: clamp(state?.height, 880, 560, height),
    maximized: state?.maximized === true,
  }
}

function saveState(win: BrowserWindow) {
  const { width, height } = win.getNormalBounds()
  try {
    writeFileSync(stateFile, JSON.stringify({ width, height, maximized: win.isMaximized() }))
  } catch {
    /* Keep exit available even when removable media was ejected. */
  }
}

function focusWindow() {
  if (!window || window.isDestroyed()) return
  if (window.isMinimized()) window.restore()
  window.show()
  window.focus()
}

function registerIPC(win: BrowserWindow, url: string, data: DesktopStorage) {
  function handle(name: string, fn: (...args: any[]) => Promise<unknown>) {
    ipcMain.handle(name, (event: IpcMainInvokeEvent, ...args: unknown[]) => {
      if (
        win.isDestroyed() ||
        event.sender !== win.webContents ||
        event.senderFrame !== win.webContents.mainFrame ||
        event.senderFrame.url !== url
      )
        throw new Error('拒绝非主窗口调用')
      return fn(...args)
    })
  }
  handle('urm:drop', dropDirectory)
  handle('urm:layout:read', (id: string) => data.loadLayout(id))
  handle('urm:layout:write', (id: string, text: string) => data.saveLayout(id, text))
  let choosing = false
  async function exclusive<T>(action: () => Promise<T>) {
    if (choosing) throw new Error('请先关闭当前系统对话框')
    choosing = true
    try {
      return await action()
    } finally {
      choosing = false
    }
  }
  handle('urm:pick', () =>
    exclusive(async () => {
      const { canceled, filePaths } = await dialog.showOpenDialog(win, {
        title: '选择 RPG 游戏文件夹',
        properties: ['openDirectory', 'dontAddToRecent'],
      })
      return { supported: true, dirPath: canceled ? undefined : filePaths[0] }
    }),
  )
  handle('urm:save-png', (png: ArrayBuffer) =>
    exclusive(async () => {
      if (
        !(png instanceof ArrayBuffer) ||
        png.byteLength < 24 ||
        png.byteLength > 256 * 1024 * 1024 ||
        !Buffer.from(png, 0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
      )
        throw new Error('PNG 文件无效或过大')
      const { canceled, filePath } = await dialog.showSaveDialog(win, {
        title: '保存全景 PNG',
        defaultPath: 'world_atlas.png',
        filters: [{ name: 'PNG 图片', extensions: ['png'] }],
        properties: ['showOverwriteConfirmation', 'dontAddToRecent'],
      })
      if (canceled || !filePath) return null
      await data.savePng(filePath, new Uint8Array(png))
      return filePath
    }),
  )
}

function shortcuts(win: BrowserWindow) {
  win.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || input.alt) return
    const key = input.key.toLowerCase(),
      web = win.webContents
    if (key === 'f12' || (input.control && input.shift && key === 'i')) web.toggleDevTools()
    else if (key === 'f5' || (input.control && key === 'r')) web.reload()
    else if (input.control && ['-', '+', '=', '0'].includes(key)) {
      web.zoomLevel = key === '0' ? 0 : Math.min(4, Math.max(-3, web.zoomLevel + (key === '-' ? -0.5 : 0.5)))
    } else return
    event.preventDefault()
  })
}

async function start() {
  Menu.setApplicationMenu(null)
  const demo = realpathSync(join(app.isPackaged ? process.resourcesPath : appDir, 'demo'))
  const data = (storage = new DesktopStorage(realpathSync(home), demo))
  session = await createDesktopSession(demo, {
    viewerDir: join(appDir, 'viewer'),
    recentFile: join(home, 'recent-projects.json'),
    // Desktop dialogs require an authenticated IPC sender. Never launch PowerShell over HTTP.
    pick: async () => ({ supported: false }),
    onActivate: (root, id) => data.activate(root, id),
  })
  if (quitting) {
    await session.close()
    return
  }
  const state = readState()
  const win = (window = new BrowserWindow({
    title: name,
    icon: join(appDir, 'icon.ico'),
    backgroundColor: '#e7eef1',
    show: false,
    width: state.width,
    height: state.height,
    minWidth: 840,
    minHeight: 560,
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(appDir, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      webviewTag: false,
      partition: 'urm-viewer',
    },
  }))
  win.removeMenu()
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  win.webContents.on('will-redirect', (e) => e.preventDefault())
  win.webContents.on('will-attach-webview', (e) => e.preventDefault())
  win.webContents.session.setPermissionRequestHandler((_web, _permission, callback) => callback(false))
  win.webContents.session.setPermissionCheckHandler(() => false)
  registerIPC(win, session.url, data)
  shortcuts(win)
  win.once('ready-to-show', () => {
    if (state.maximized) win.maximize()
    win.show()
  })
  win.on('close', () => saveState(win))
  win.on('closed', () => {
    window = undefined
  })
  await win.loadURL(session.url)
}

if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', focusWindow)
  app.on('window-all-closed', () => app.quit())
  app.on('before-quit', (event) => {
    if (quitting) return
    quitting = true
    event.preventDefault()
    void Promise.allSettled([session?.close(), storage?.flush()]).then(() => app.quit())
  })
  app
    .whenReady()
    .then(start)
    .catch((err) => {
      dialog.showErrorBox(name + ' 启动失败', err instanceof Error ? err.message : String(err))
      app.quit()
    })
}
