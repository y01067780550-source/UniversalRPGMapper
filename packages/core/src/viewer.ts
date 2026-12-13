// Transport metadata stays outside UnifiedProject, which is also the CLI graph format.
export interface EngineProbe {
  adapterId: string
  engineLabel: string
  status: 'matched' | 'partial' | 'absent' | 'blocked' | 'error'
  missing: string[]
  detail: string
}

export interface DirectoryDiagnostics {
  probes: EngineProbe[]
  unsupported: string[]
}

export interface ProjectSummary extends Partial<DirectoryDiagnostics> {
  ok: true
  resolvedPath: string
  adapterId: string
  engineLabel: string
  gameTitle: string
  mapCount: number
  encryptedArchive?: string
  warnings: string[]
}
export interface OpenedProject extends ProjectSummary {
  version: number
  projectHash: string
}
export interface RecentProject {
  title: string
  engineLabel: string
  dirPath: string
  lastOpenedAt: string
}
export interface ProjectList {
  projects: RecentProject[]
  initial?: Omit<RecentProject, 'lastOpenedAt'>
  activePath?: string
  pickerSupported: boolean
  warning?: string
}
export interface DirectoryChoice {
  supported: boolean
  dirPath?: string
  error?: string
}
