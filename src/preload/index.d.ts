import type {
  Campaign,
  LoadCampaignsResult,
  SaveCampaignsResult,
  RemoteCommand,
  RemoteStateMessage,
  RemoteFullState,
  CollectCampaignMediaResult,
  CollectMediaProgress,
  UpdateStatus,
  RemoteClientInfo,
} from '../shared/types'
import type { AudioProbeResult, LufsAnalyzeResult } from '../shared/audioTools'

interface AmboraAPI {
  platform: NodeJS.Platform
  getCampaigns(): Promise<LoadCampaignsResult>
  saveCampaigns(campaigns: Campaign[]): Promise<SaveCampaignsResult>
  getPathForFile(file: File): string
  registerAudioPath(filePath: string): Promise<string>
  getYouTubeTitle(videoUrl: string): Promise<string | null>
  getLufs(filePath: string, requestId: string): Promise<LufsAnalyzeResult>
  cancelLufs(requestId: string): void
  probeAudioFile(filePath: string): Promise<AudioProbeResult>
  getAppVersion(): Promise<string>
  exportCampaign(json: string, suggestedName: string): Promise<boolean>
  importCampaign(): Promise<string | null>
  collectCampaignMedia(
    campaign: Campaign,
    onProgress: (progress: CollectMediaProgress) => void,
  ): Promise<CollectCampaignMediaResult>
  getServerInfo(): Promise<{ port: number; localIP: string; clients: RemoteClientInfo[] }>
  onRemoteCommand(callback: (command: RemoteCommand) => void): () => void
  onConnectionStatus(
    callback: (status: { connectedClients: number; clients: RemoteClientInfo[] }) => void,
  ): () => void
  sendStateUpdate(message: RemoteStateMessage): void
  sendFullState(state: RemoteFullState, broadcast?: boolean): void
  getUpdateStatus(): Promise<UpdateStatus>
  onUpdateStatus(callback: (status: UpdateStatus) => void): () => void
  installUpdate(): void
}

declare global {
  interface Window {
    api: AmboraAPI
  }
}
