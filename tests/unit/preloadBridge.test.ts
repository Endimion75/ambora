import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  Campaign,
  CollectCampaignMediaResult,
  CollectMediaProgress,
  RemoteClientInfo,
  RemoteCommand,
  UpdateStatus,
} from '../../src/shared/types'

type IpcListener = (event: Electron.IpcRendererEvent, ...args: unknown[]) => void

const { exposedApis, listeners, mockContextBridge, mockIpcRenderer, mockWebUtils } = vi.hoisted(
  () => {
    const exposedApis = new Map<string, Record<string, unknown>>()
    const listeners = new Map<string, Set<IpcListener>>()

    const mockContextBridge = {
      exposeInMainWorld: vi.fn((key: string, value: Record<string, unknown>) => {
        exposedApis.set(key, value)
      }),
    }

    const mockIpcRenderer = {
      invoke: vi.fn(),
      send: vi.fn(),
      on: vi.fn((channel: string, listener: IpcListener) => {
        let set = listeners.get(channel)
        if (!set) {
          set = new Set()
          listeners.set(channel, set)
        }
        set.add(listener)
      }),
      removeListener: vi.fn((channel: string, listener: IpcListener) => {
        listeners.get(channel)?.delete(listener)
      }),
    }

    const mockWebUtils = {
      getPathForFile: vi.fn((file: { name?: string }) => `/resolved/${file.name ?? 'file.mp3'}`),
    }

    return { exposedApis, listeners, mockContextBridge, mockIpcRenderer, mockWebUtils }
  },
)

vi.mock('electron', () => ({
  contextBridge: mockContextBridge,
  ipcRenderer: mockIpcRenderer,
  webUtils: mockWebUtils,
}))

function emitIpc(channel: string, ...args: unknown[]): void {
  const fakeEvent = { sender: { id: 1 }, senderId: 1 } as unknown as Electron.IpcRendererEvent
  for (const listener of listeners.get(channel) ?? []) {
    listener(fakeEvent, ...args)
  }
}

const EXPECTED_API_KEYS = [
  'platform',
  'getCampaigns',
  'saveCampaigns',
  'getPathForFile',
  'registerAudioPath',
  'getYouTubeTitle',
  'getLufs',
  'cancelLufs',
  'probeAudioFile',
  'showAudioInFolder',
  'pickAudioFiles',
  'pickAudioFolder',
  'getAppVersion',
  'exportCampaign',
  'importCampaign',
  'inspectCampaignImport',
  'exportCampaignArchive',
  'importCampaignArchive',
  'discardRestoredArchive',
  'pickMediaFolder',
  'checkAudioPaths',
  'getCollectMediaDestination',
  'pickCollectMediaDestination',
  'collectCampaignMedia',
  'getServerInfo',
  'onRemoteCommand',
  'onConnectionStatus',
  'sendStateUpdate',
  'sendFullState',
  'getUpdateStatus',
  'onUpdateStatus',
  'installUpdate',
]

describe('preload bridge least-privilege and sandbox compatibility', () => {
  const originalContextIsolated = Object.getOwnPropertyDescriptor(process, 'contextIsolated')
  const originalCrypto = Object.getOwnPropertyDescriptor(globalThis, 'crypto')

  beforeEach(() => {
    vi.clearAllMocks()
    vi.resetModules()
    exposedApis.clear()
    listeners.clear()
    Object.defineProperty(process, 'contextIsolated', {
      value: true,
      configurable: true,
    })
  })

  afterEach(() => {
    if (originalContextIsolated) {
      Object.defineProperty(process, 'contextIsolated', originalContextIsolated)
    } else {
      Reflect.deleteProperty(process, 'contextIsolated')
    }

    if (originalCrypto) {
      Object.defineProperty(globalThis, 'crypto', originalCrypto)
    }
  })

  it('exposes only window.api and never exposes window.electron or raw Electron primitives', async () => {
    await import('../../src/preload/index')

    expect(mockContextBridge.exposeInMainWorld).toHaveBeenCalledTimes(1)
    expect(mockContextBridge.exposeInMainWorld).toHaveBeenCalledWith('api', expect.any(Object))
    expect(exposedApis.has('electron')).toBe(false)
    expect(exposedApis.has('api')).toBe(true)

    const api = exposedApis.get('api')!
    expect(Object.keys(api).sort()).toEqual([...EXPECTED_API_KEYS].sort())
    expect(api.platform).toBe(process.platform)
    expect('ipcRenderer' in api).toBe(false)
    expect('process' in api).toBe(false)
    expect('env' in api).toBe(false)
    expect('webFrame' in api).toBe(false)
  })

  it('fails closed without assigning globals when context isolation is disabled', async () => {
    Object.defineProperty(process, 'contextIsolated', {
      value: false,
      configurable: true,
    })

    await expect(import('../../src/preload/index')).rejects.toThrow(
      /Context isolation must be enabled/,
    )
    expect(mockContextBridge.exposeInMainWorld).not.toHaveBeenCalled()
    expect(Reflect.get(globalThis, 'electron')).toBeUndefined()
    expect(Reflect.get(globalThis, 'api')).toBeUndefined()
  })

  it('forwards scoped API methods without leaking Electron IPC event objects', async () => {
    await import('../../src/preload/index')
    const api = exposedApis.get('api') as Window['api']

    // Direct invoke/send/webUtils forwarding
    api.getCampaigns()
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('data:get-campaigns')

    api.saveCampaigns([])
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('data:save-campaigns', [])

    const fakeFile = { name: 'tavern.mp3' } as unknown as File
    expect(api.getPathForFile(fakeFile)).toBe('/resolved/tavern.mp3')
    expect(mockWebUtils.getPathForFile).toHaveBeenCalledWith(fakeFile)

    api.registerAudioPath('/audio/tavern.mp3')
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('audio:register-path', '/audio/tavern.mp3')

    api.getYouTubeTitle('https://www.youtube.com/watch?v=dQw4w9WgXcQ')
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith(
      'youtube:get-title',
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    )

    api.getLufs('/audio/tavern.mp3', 'req-1')
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith(
      'audio:get-lufs',
      '/audio/tavern.mp3',
      'req-1',
    )

    api.cancelLufs('req-1')
    expect(mockIpcRenderer.send).toHaveBeenCalledWith('audio:cancel-lufs', 'req-1')

    api.probeAudioFile('/audio/tavern.mp3')
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('audio:probe-file', '/audio/tavern.mp3')

    api.showAudioInFolder('/audio/tavern.mp3')
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('audio:show-in-folder', '/audio/tavern.mp3')

    api.pickAudioFiles({ multiple: false })
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('audio:pick-files', { multiple: false })

    api.pickAudioFolder()
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('audio:pick-folder')

    api.getAppVersion()
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('app:get-version')

    api.exportCampaign('{}', 'campaign.ambora')
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('campaign:export', '{}', 'campaign.ambora')

    api.importCampaign()
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('campaign:import')

    api.inspectCampaignImport()
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('campaign:inspect-import')

    api.discardRestoredArchive('restore-tok-1')
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith(
      'campaign:discard-restored-archive',
      'restore-tok-1',
    )

    api.pickMediaFolder('D:\\Audio')
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('campaign:pick-folder', 'D:\\Audio')

    api.checkAudioPaths(['D:\\Audio\\a.mp3'])
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('campaign:check-audio-paths', [
      'D:\\Audio\\a.mp3',
    ])

    api.getCollectMediaDestination('camp-1')
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith(
      'campaign:get-collect-destination',
      'camp-1',
    )

    api.pickCollectMediaDestination('camp-1', 'Curse of Strahd')
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith(
      'campaign:pick-collect-destination',
      'camp-1',
      'Curse of Strahd',
    )

    api.getServerInfo()
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('server:get-info')

    api.sendStateUpdate({ type: 'campaigns-update', payload: { campaigns: [] } })
    expect(mockIpcRenderer.send).toHaveBeenCalledWith('remote:state-update', {
      type: 'campaigns-update',
      payload: { campaigns: [] },
    })

    api.sendFullState(
      {
        campaigns: [],
        activeCampaignId: null,
        playback: {
          activeCampaignId: null,
          activeClimateId: null,
          activeTrackId: null,
          isPlaying: false,
          volume: 80,
          isFadingToSilence: false,
          fadeAnimations: [],
          ambientRuntime: {},
        },
      },
      true,
    )
    expect(mockIpcRenderer.send).toHaveBeenCalledWith('remote:full-state', expect.any(Object), true)

    api.getUpdateStatus()
    expect(mockIpcRenderer.invoke).toHaveBeenCalledWith('update:get-status')

    api.installUpdate()
    expect(mockIpcRenderer.send).toHaveBeenCalledWith('update:install')
  })

  it('delivers listener payloads without Electron events and unregisters cleanly', async () => {
    await import('../../src/preload/index')
    const api = exposedApis.get('api') as Window['api']

    const remoteCmdCb = vi.fn()
    const unsubCmd = api.onRemoteCommand(remoteCmdCb)
    const cmd: RemoteCommand = { type: 'play-pause' }
    emitIpc('remote:command', cmd)
    expect(remoteCmdCb).toHaveBeenCalledTimes(1)
    expect(remoteCmdCb).toHaveBeenCalledWith(cmd)
    unsubCmd()
    emitIpc('remote:command', cmd)
    expect(remoteCmdCb).toHaveBeenCalledTimes(1)

    const connCb = vi.fn()
    const unsubConn = api.onConnectionStatus(connCb)
    const connStatus: { connectedClients: number; clients: RemoteClientInfo[] } = {
      connectedClients: 1,
      clients: [{ id: 'c1', label: 'Phone', address: '127.0.0.1' }],
    }
    emitIpc('server:connection-status', connStatus)
    expect(connCb).toHaveBeenCalledTimes(1)
    expect(connCb).toHaveBeenCalledWith(connStatus)
    unsubConn()
    emitIpc('server:connection-status', connStatus)
    expect(connCb).toHaveBeenCalledTimes(1)

    const updateCb = vi.fn()
    const unsubUpdate = api.onUpdateStatus(updateCb)
    const updateStatus: UpdateStatus = { state: 'ready', version: '0.11.0' }
    emitIpc('update:status', updateStatus)
    expect(updateCb).toHaveBeenCalledTimes(1)
    expect(updateCb).toHaveBeenCalledWith(updateStatus)
    unsubUpdate()
    emitIpc('update:status', updateStatus)
    expect(updateCb).toHaveBeenCalledTimes(1)
  })

  it('generates Web Crypto UUIDs, filters collectCampaignMedia progress by requestId, and cleans up', async () => {
    await import('../../src/preload/index')
    const api = exposedApis.get('api') as Window['api']

    const midProgress: CollectMediaProgress = {
      completedFiles: 1,
      totalFiles: 2,
      copiedFiles: 1,
      skippedFiles: 0,
      failedFiles: 0,
      completedBytes: 100,
      copiedBytes: 100,
      totalBytes: 200,
      failures: [],
    }
    const finalProgress: CollectMediaProgress = {
      ...midProgress,
      completedFiles: 2,
      copiedFiles: 2,
      completedBytes: 200,
      copiedBytes: 200,
    }
    const mockResult: CollectCampaignMediaResult = {
      copiedFiles: 2,
      skippedFiles: 0,
      copiedBytes: 200,
      failures: [],
      pathUpdates: [],
      destinationPath: '/managed/camp-1/media',
      finalProgress,
    }

    let capturedRequestId = ''
    mockIpcRenderer.invoke.mockImplementationOnce(
      async (_channel: string, _campaign: Campaign, requestId: string) => {
        capturedRequestId = requestId
        // Mismatched requestId must be ignored
        emitIpc('campaign:collect-media-progress', {
          requestId: 'other-request',
          progress: { ...midProgress, completedFiles: 99 },
        })
        // Matching requestId must be delivered without the Electron event object
        emitIpc('campaign:collect-media-progress', { requestId, progress: midProgress })
        return mockResult
      },
    )

    const onProgress = vi.fn()
    const fakeCampaign = { id: 'camp-1', name: 'Test', climates: [] } as unknown as Campaign
    const result = await api.collectCampaignMedia(fakeCampaign, onProgress)

    expect(capturedRequestId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    )
    expect(result).toEqual(mockResult)
    expect(onProgress).toHaveBeenCalledTimes(2)
    expect(onProgress).toHaveBeenNthCalledWith(1, midProgress)
    expect(onProgress).toHaveBeenNthCalledWith(2, finalProgress)
    expect(listeners.get('campaign:collect-media-progress')?.size ?? 0).toBe(0)

    // Custom destination token option is forwarded cleanly
    mockIpcRenderer.invoke.mockResolvedValueOnce(mockResult)
    await api.collectCampaignMedia(fakeCampaign, vi.fn(), { destinationToken: 'dest-tok-1' })
    expect(mockIpcRenderer.invoke).toHaveBeenLastCalledWith(
      'campaign:collect-media',
      fakeCampaign,
      expect.any(String),
      { destinationToken: 'dest-tok-1' },
    )
  })

  it('cleans up collectCampaignMedia listener on error and supports getRandomValues UUID fallback', async () => {
    const getRandomValues = vi.fn((arr: Uint8Array) => {
      for (let i = 0; i < arr.length; i += 1) arr[i] = i + 1
      return arr
    })
    Object.defineProperty(globalThis, 'crypto', {
      value: { getRandomValues },
      configurable: true,
    })

    await import('../../src/preload/index')
    const api = exposedApis.get('api') as Window['api']

    let capturedRequestId = ''
    mockIpcRenderer.invoke.mockImplementationOnce(
      async (_channel: string, _campaign: Campaign, requestId: string) => {
        capturedRequestId = requestId
        throw new Error('disk full')
      },
    )

    const fakeCampaign = { id: 'camp-1', name: 'Test', climates: [] } as unknown as Campaign
    await expect(api.collectCampaignMedia(fakeCampaign, vi.fn())).rejects.toThrow('disk full')

    expect(getRandomValues).toHaveBeenCalledTimes(1)
    expect(capturedRequestId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    )
    expect(listeners.get('campaign:collect-media-progress')?.size ?? 0).toBe(0)
  })

  it('filters campaign:archive-progress by requestId and cleans up listeners for export and import', async () => {
    await import('../../src/preload/index')
    const api = exposedApis.get('api') as Window['api']

    const midProgress = {
      phase: 'writing' as const,
      completedFiles: 1,
      totalFiles: 2,
      completedBytes: 50,
      totalBytes: 100,
    }
    const finalProgress = {
      phase: 'complete' as const,
      completedFiles: 2,
      totalFiles: 2,
      completedBytes: 100,
      totalBytes: 100,
    }

    mockIpcRenderer.invoke.mockImplementationOnce(
      async (_channel: string, _campaign: Campaign, _opts: unknown, requestId: string) => {
        emitIpc('campaign:archive-progress', {
          requestId: 'other-req',
          progress: { ...midProgress, completedFiles: 99 },
        })
        emitIpc('campaign:archive-progress', { requestId, progress: midProgress })
        return {
          ok: true,
          complete: true,
          exportedAssets: 2,
          deduplicatedReferences: 0,
          totalAssetBytes: 100,
          missingFiles: [],
          finalProgress,
        }
      },
    )

    const onExportProgress = vi.fn()
    const fakeCampaign = { id: 'camp-1', name: 'Test', climates: [] } as unknown as Campaign
    await api.exportCampaignArchive(fakeCampaign, { allowIncomplete: false }, onExportProgress)
    expect(onExportProgress).toHaveBeenCalledTimes(2)
    expect(onExportProgress).toHaveBeenNthCalledWith(1, midProgress)
    expect(onExportProgress).toHaveBeenNthCalledWith(2, finalProgress)
    expect(listeners.get('campaign:archive-progress')?.size ?? 0).toBe(0)

    mockIpcRenderer.invoke.mockImplementationOnce(
      async (_channel: string, _token: string, requestId: string) => {
        emitIpc('campaign:archive-progress', { requestId, progress: midProgress })
        throw new Error('corrupt archive')
      },
    )
    const onImportProgress = vi.fn()
    await expect(api.importCampaignArchive('tok-1', onImportProgress)).rejects.toThrow(
      'corrupt archive',
    )
    expect(onImportProgress).toHaveBeenCalledTimes(1)
    expect(listeners.get('campaign:archive-progress')?.size ?? 0).toBe(0)
  })
})
