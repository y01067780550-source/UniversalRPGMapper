import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { DesktopBridge } from '../../../packages/core/src/desktop.js'

// No generic invoke, Node objects or path-based filesystem access in the page.
const bridge: DesktopBridge = {
  pickDirectory: () => ipcRenderer.invoke('urm:pick'),
  directoryForDrop: async (file) => {
    const path = webUtils.getPathForFile(file)
    if (!path) throw new Error('请从文件资源管理器拖入本机游戏目录或游戏程序')
    return ipcRenderer.invoke('urm:drop', path)
  },
  loadLayout: (id) => ipcRenderer.invoke('urm:layout:read', id),
  saveLayout: (id, text) => ipcRenderer.invoke('urm:layout:write', id, text),
  saveAtlas: (png) => ipcRenderer.invoke('urm:save-png', png),
}
contextBridge.exposeInMainWorld('desktopBridge', bridge)
