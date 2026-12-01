import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type {
  AudioPathCheckEntry,
  Campaign,
  CampaignArchiveProgress,
  LoadCampaignsResult,
  SaveCampaignsResult,
  RemoteCommand,
  RemoteStateMessage,
  RemoteFullState,
  CollectCampaignMediaOptions,
  CollectCampaignMediaResult,
  CollectMediaProgress,
  ExportCampaignArchiveOptions,
  ExportCampaignArchiveResult,
  ImportCampaignArchiveResult,
  InspectedCampaignImport,
  PickAudioFilesOptions,
  PickAudioFolderResult,
  PickedCollectDestination,
  ShowAudioInFolderResult,
  UpdateStatus,
  RemoteClientInfo,
} from '../shared/types'
import type { AudioProbeResult, LufsAnalyzeResult } from '../shared/audioTools'

/**
 * Generate a cryptographically secure RFC 4122 v4 UUID using only Web Crypto
 * APIs so the preload script requires no Node.js built-in modules or shims
 * under `sandbox: true` (including Electron 45+).
 */
function createRequestId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID()
  }

  const bytes = new Uint8Array(16)
  globalThis.crypto.getRandomValues(bytes)
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

// Custom APIs for renderer
const api = {
  platform: process.platform,
  getCampaigns: (): Promise<LoadCampaignsResult> => ipcRenderer.invoke('data:get-campaigns'),
  saveCampaigns: (campaigns: Campaign[]): Promise<SaveCampaignsResult> =>
    ipcRenderer.invoke('data:save-campaigns', campaigns),
  getPathForFile: (file: File): string => webUtils.getPathForFile(file),
  registerAudioPath: (filePath: string): Promise<string> =>
    ipcRenderer.invoke('audio:register-path', filePath),
  getYouTubeTitle: (videoUrl: string): Promise<string | null> =>
    ipcRenderer.invoke('youtube:get-title', videoUrl),
  getLufs: (filePath: string, requestId: string): Promise<LufsAnalyzeResult> =>
    ipcRenderer.invoke('audio:get-lufs', filePath, requestId),
  cancelLufs: (requestId: string): void => {
    ipcRenderer.send('audio:cancel-lufs', requestId)
  },
  probeAudioFile: (filePath: string): Promise<AudioProbeResult> =>
    ipcRenderer.invoke('audio:probe-file', filePath),
  showAudioInFolder: (filePath: string): Promise<ShowAudioInFolderResult> =>
    ipcRenderer.invoke('audio:show-in-folder', filePath),
  pickAudioFiles: (options?: PickAudioFilesOptions): Promise<string[] | null> =>
    ipcRenderer.invoke('audio:pick-files', options),
  pickAudioFolder: (): Promise<PickAudioFolderResult | null> =>
    ipcRenderer.invoke('audio:pick-folder'),

  getAppVersion: (): Promise<string> => ipcRenderer.invoke('app:get-version'),
  exportCampaign: (json: string, suggestedName: string): Promise<boolean> =>
    ipcRenderer.invoke('campaign:export', json, suggestedName),
  importCampaign: (): Promise<string | null> => ipcRenderer.invoke('campaign:import'),
  inspectCampaignImport: (): Promise<InspectedCampaignImport | null> =>
    ipcRenderer.invoke('campaign:inspect-import'),
  exportCampaignArchive: async (
    campaign: Campaign,
    options: ExportCampaignArchiveOptions,
    onProgress: (progress: CampaignArchiveProgress) => void,
  ): Promise<ExportCampaignArchiveResult> => {
    const requestId = createRequestId()
    const handler = (
      _event: Electron.IpcRendererEvent,
      message: { requestId: string; progress: CampaignArchiveProgress },
    ): void => {
      if (message.requestId === requestId) onProgress(message.progress)
    }
    ipcRenderer.on('campaign:archive-progress', handler)
    try {
      const result: ExportCampaignArchiveResult = await ipcRenderer.invoke(
        'campaign:export-archive',
        campaign,
        options,
        requestId,
      )
      if (result.finalProgress) onProgress(result.finalProgress)
      return result
    } finally {
      ipcRenderer.removeListener('campaign:archive-progress', handler)
    }
  },
  importCampaignArchive: async (
    importToken: string,
    onProgress: (progress: CampaignArchiveProgress) => void,
  ): Promise<ImportCampaignArchiveResult> => {
    const requestId = createRequestId()
    const handler = (
      _event: Electron.IpcRendererEvent,
      message: { requestId: string; progress: CampaignArchiveProgress },
    ): void => {
      if (message.requestId === requestId) onProgress(message.progress)
    }
    ipcRenderer.on('campaign:archive-progress', handler)
    try {
      const result: ImportCampaignArchiveResult = await ipcRenderer.invoke(
        'campaign:import-archive',
        importToken,
        requestId,
      )
      if (result.finalProgress) onProgress(result.finalProgress)
      return result
    } finally {
      ipcRenderer.removeListener('campaign:archive-progress', handler)
    }
  },
  discardRestoredArchive: (restoreToken: string): Promise<boolean> =>
    ipcRenderer.invoke('campaign:discard-restored-archive', restoreToken),
  pickMediaFolder: (defaultPath?: string): Promise<string | null> =>
    ipcRenderer.invoke('campaign:pick-folder', defaultPath),
  checkAudioPaths: (paths: string[]): Promise<Record<string, AudioPathCheckEntry>> =>
    ipcRenderer.invoke('campaign:check-audio-paths', paths),
  getCollectMediaDestination: (campaignId: string): Promise<string> =>
    ipcRenderer.invoke('campaign:get-collect-destination', campaignId),
  pickCollectMediaDestination: (
    campaignId: string,
    campaignName: string,
  ): Promise<PickedCollectDestination | null> =>
    ipcRenderer.invoke('campaign:pick-collect-destination', campaignId, campaignName),
  collectCampaignMedia: async (
    campaign: Campaign,
    onProgress: (progress: CollectMediaProgress) => void,
    options?: CollectCampaignMediaOptions,
  ): Promise<CollectCampaignMediaResult> => {
    const requestId = createRequestId()
    const handler = (
      _event: Electron.IpcRendererEvent,
      message: { requestId: string; progress: CollectMediaProgress },
    ): void => {
      if (message.requestId === requestId) onProgress(message.progress)
    }
    ipcRenderer.on('campaign:collect-media-progress', handler)
    try {
      const result: CollectCampaignMediaResult =
        options !== undefined
          ? await ipcRenderer.invoke('campaign:collect-media', campaign, requestId, options)
          : await ipcRenderer.invoke('campaign:collect-media', campaign, requestId)
      onProgress(result.finalProgress)
      return result
    } finally {
      ipcRenderer.removeListener('campaign:collect-media-progress', handler)
    }
  },

  getServerInfo: (): Promise<{ port: number; localIP: string; clients: RemoteClientInfo[] }> =>
    ipcRenderer.invoke('server:get-info'),
  onRemoteCommand: (callback: (command: RemoteCommand) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, command: RemoteCommand): void => {
      callback(command)
    }
    ipcRenderer.on('remote:command', handler)
    return () => {
      ipcRenderer.removeListener('remote:command', handler)
    }
  },
  onConnectionStatus: (
    callback: (status: { connectedClients: number; clients: RemoteClientInfo[] }) => void,
  ): (() => void) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      status: { connectedClients: number; clients: RemoteClientInfo[] },
    ): void => {
      callback(status)
    }
    ipcRenderer.on('server:connection-status', handler)
    return () => {
      ipcRenderer.removeListener('server:connection-status', handler)
    }
  },
  sendStateUpdate: (message: RemoteStateMessage): void => {
    ipcRenderer.send('remote:state-update', message)
  },
  sendFullState: (state: RemoteFullState, broadcast = false): void => {
    ipcRenderer.send('remote:full-state', state, broadcast)
  },

  getUpdateStatus: (): Promise<UpdateStatus> => ipcRenderer.invoke('update:get-status'),
  onUpdateStatus: (callback: (status: UpdateStatus) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, status: UpdateStatus): void => {
      callback(status)
    }
    ipcRenderer.on('update:status', handler)
    return () => {
      ipcRenderer.removeListener('update:status', handler)
    }
  },
  installUpdate: (): void => {
    ipcRenderer.send('update:install')
  },
}

// Expose only the scoped Ambora API and fail closed if context isolation is disabled.
if (!process.contextIsolated) {
  throw new Error('Context isolation must be enabled to expose the Ambora preload API')
}

contextBridge.exposeInMainWorld('api', api)
