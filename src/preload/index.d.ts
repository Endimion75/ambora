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
  showAudioInFolder(filePath: string): Promise<ShowAudioInFolderResult>
  pickAudioFiles(options?: PickAudioFilesOptions): Promise<string[] | null>
  pickAudioFolder(): Promise<PickAudioFolderResult | null>
  getAppVersion(): Promise<string>
  exportCampaign(json: string, suggestedName: string): Promise<boolean>
  importCampaign(): Promise<string | null>
  inspectCampaignImport(): Promise<InspectedCampaignImport | null>
  exportCampaignArchive(
    campaign: Campaign,
    options: ExportCampaignArchiveOptions,
    onProgress: (progress: CampaignArchiveProgress) => void,
  ): Promise<ExportCampaignArchiveResult>
  importCampaignArchive(
    importToken: string,
    onProgress: (progress: CampaignArchiveProgress) => void,
  ): Promise<ImportCampaignArchiveResult>
  discardRestoredArchive(restoreToken: string): Promise<boolean>
  pickMediaFolder(defaultPath?: string): Promise<string | null>
  checkAudioPaths(paths: string[]): Promise<Record<string, AudioPathCheckEntry>>
  getCollectMediaDestination(campaignId: string): Promise<string>
  pickCollectMediaDestination(
    campaignId: string,
    campaignName: string,
  ): Promise<PickedCollectDestination | null>
  collectCampaignMedia(
    campaign: Campaign,
    onProgress: (progress: CollectMediaProgress) => void,
    options?: CollectCampaignMediaOptions,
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
