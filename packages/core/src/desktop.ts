import type { DirectoryChoice } from './viewer.js'

export interface DesktopBridge {
  pickDirectory(): Promise<DirectoryChoice>
  directoryForDrop(file: File): Promise<string>
  loadLayout(projectId: string): Promise<string | null>
  saveLayout(projectId: string, text: string): Promise<void>
  saveAtlas(png: ArrayBuffer): Promise<string | null>
}

declare global {
  interface Window {
    desktopBridge?: DesktopBridge
  }
}
