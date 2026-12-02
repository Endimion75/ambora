import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'

const {
  events,
  pathStore,
  browserWindowOptions,
  windowEventHandlers,
  ipcHandleMap,
  ipcOnMap,
  appEventHandlers,
  mockApp,
  mockProtocol,
  mockStartServer,
  mockShellOpenExternal,
  mockShellShowItemInFolder,
  mockDialogShowOpenDialog,
  mockSetMainWindow,
  mockInitAutoUpdate,
  mockShowErrorBox,
  mockFlushSave,
  mockCollectCampaignMedia,
  mockPrepareCustomCollectDestination,
} = vi.hoisted(() => {
  const events: string[] = []
  const pathStore = new Map<string, string>()
  const browserWindowOptions: Array<Record<string, unknown>> = []
  const windowEventHandlers = new Map<string, (...args: unknown[]) => void>()
  const ipcHandleMap = new Map<string, (...args: unknown[]) => unknown>()
  const ipcOnMap = new Map<string, (...args: unknown[]) => void>()
  const appEventHandlers = new Map<string, (...args: unknown[]) => void>()
  const mockShowErrorBox = vi.fn()
  const mockFlushSave = vi.fn(() => ({
    ok: true as boolean,
    error: undefined as string | undefined,
  }))
  let appName = 'ambora-personal'

  const mockApp = {
    isPackaged: false,
    isReady: vi.fn(() => false),
    getName: vi.fn(() => appName),
    setName: vi.fn((next: string) => {
      appName = next
      events.push(`setName:${next}`)
    }),
    setAppUserModelId: vi.fn((id: string) => {
      events.push(`setAppUserModelId:${id}`)
    }),
    getPath: vi.fn((name: string) => {
      events.push(`getPath:${name}`)
      return pathStore.get(name) ?? ''
    }),
    setPath: vi.fn((name: string, value: string) => {
      events.push(`setPath:${name}`)
      pathStore.set(name, value)
    }),
    whenReady: vi.fn(() => {
      events.push('whenReady')
      return new Promise<void>(() => {
        // Keep pending during module-bootstrap ordering tests so startup() does not launch windows.
      })
    }),
    on: vi.fn((event: string, listener?: (...args: unknown[]) => void) => {
      events.push(`on:${event}`)
      if (listener) appEventHandlers.set(event, listener)
    }),
    exit: vi.fn((code: number) => {
      events.push(`exit:${code}`)
    }),
    quit: vi.fn(),
    getVersion: vi.fn(() => '0.10.0-personal.1'),
  }

  const mockProtocol = {
    registerSchemesAsPrivileged: vi.fn(() => {
      events.push('registerSchemesAsPrivileged')
    }),
    handle: vi.fn((scheme: string) => {
      events.push(`protocol.handle:${scheme}`)
    }),
  }

  const mockStartServer = vi.fn(async () => {
    events.push('startServer')
    return {
      port: 3100,
      host: '127.0.0.1',
      advertisedHost: '127.0.0.1',
    }
  })

  const mockShellOpenExternal = vi.fn()
  const mockShellShowItemInFolder = vi.fn()
  const mockDialogShowOpenDialog = vi.fn()
  const mockCollectCampaignMedia = vi.fn()
  const mockPrepareCustomCollectDestination = vi.fn()
  const mockSetMainWindow = vi.fn(() => {
    events.push('setMainWindow')
  })
  const mockInitAutoUpdate = vi.fn()

  return {
    events,
    pathStore,
    browserWindowOptions,
    windowEventHandlers,
    ipcHandleMap,
    ipcOnMap,
    appEventHandlers,
    mockApp,
    mockProtocol,
    mockStartServer,
    mockShellOpenExternal,
    mockShellShowItemInFolder,
    mockDialogShowOpenDialog,
    mockSetMainWindow,
    mockInitAutoUpdate,
    mockShowErrorBox,
    mockFlushSave,
    mockCollectCampaignMedia,
    mockPrepareCustomCollectDestination,
  }
})

vi.mock('electron', () => ({
  app: mockApp,
  protocol: mockProtocol,
  shell: {
    openExternal: mockShellOpenExternal,
    showItemInFolder: mockShellShowItemInFolder,
  },
  BrowserWindow: class {
    webContents = {
      setWindowOpenHandler: vi.fn(() => {
        events.push('webContents.setWindowOpenHandler')
      }),
      on: vi.fn((event: string) => {
        events.push(`webContents.on:${event}`)
      }),
      send: vi.fn(),
      isDestroyed: vi.fn(() => false),
      mainFrame: {
        isDestroyed: vi.fn(() => false),
        detached: false,
        origin: 'http://localhost:3100',
        url: 'http://localhost:3100/desktop/',
      },
    }
    constructor(options: Record<string, unknown>) {
      events.push('BrowserWindow:new')
      browserWindowOptions.push(options)
    }
    on = vi.fn((event: string, listener?: (...args: unknown[]) => void) => {
      if (listener) windowEventHandlers.set(event, listener)
    })
    show = vi.fn()
    loadURL = vi.fn((url: string) => {
      events.push(`BrowserWindow:loadURL:${url}`)
    })
    isDestroyed = vi.fn(() => false)
  },
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      ipcHandleMap.set(channel, handler)
    }),
    on: vi.fn((channel: string, listener: (...args: unknown[]) => void) => {
      ipcOnMap.set(channel, listener)
    }),
  },
  net: { fetch: vi.fn() },
  dialog: {
    showErrorBox: mockShowErrorBox,
    showSaveDialog: vi.fn(),
    showOpenDialog: mockDialogShowOpenDialog,
  },
  desktopCapturer: { getSources: vi.fn() },
  session: {
    defaultSession: {
      setPermissionCheckHandler: vi.fn(() => {
        events.push('session.setPermissionCheckHandler')
      }),
      setPermissionRequestHandler: vi.fn(() => {
        events.push('session.setPermissionRequestHandler')
      }),
      setDisplayMediaRequestHandler: vi.fn(() => {
        events.push('session.setDisplayMediaRequestHandler')
      }),
    },
  },
}))

vi.mock('@electron-toolkit/utils', () => ({
  electronApp: { setAppUserModelId: vi.fn() },
  optimizer: { watchWindowShortcuts: vi.fn() },
  is: { dev: true },
}))

vi.mock('../../resources/icon.png?asset', () => ({
  default: '/mock/icon.png',
}))

vi.mock('../../src/main/server', () => ({
  startServer: mockStartServer,
  stopServer: vi.fn(),
  broadcastToClients: vi.fn(),
  updateCachedState: vi.fn(),
  getConnectedClients: vi.fn(() => []),
  setMainWindow: mockSetMainWindow,
  resolveServerConfig: vi.fn(() => ({
    host: '127.0.0.1',
    defaultPort: 3100,
    portAttempts: 10,
    allowLan: false,
  })),
}))

vi.mock('../../src/main/autoUpdate', () => ({
  initAutoUpdate: mockInitAutoUpdate,
}))

vi.mock('../../src/main/lufsCache', () => ({
  cancelLufsRequest: vi.fn(),
  flushLufsCache: vi.fn(),
  getLufs: vi.fn(),
}))

vi.mock('../../src/main/audioProbe', () => ({
  probeAudioFile: vi.fn(),
}))

vi.mock('../../src/main/collectCampaignMedia', () => ({
  collectCampaignMedia: mockCollectCampaignMedia,
  getDefaultCollectMediaDestination: vi.fn((id: string) => `/mock/managed/${id}/media`),
  prepareCustomCollectDestination: mockPrepareCustomCollectDestination,
  validateCollectRequestId: vi.fn((id: unknown) => (typeof id === 'string' && id ? id : null)),
  DEFAULT_FS_OPS: {},
  isSafeManagedSegment: vi.fn(() => true),
  validateManagedCampaignId: vi.fn((id: unknown) => String(id)),
  verifyManagedDirectoryChain: vi.fn(),
  isInside: vi.fn(() => true),
  failureReason: vi.fn(() => 'error'),
}))

vi.mock('../../src/main/data', () => ({
  loadCampaigns: vi.fn(() => ({ campaigns: [] })),
  saveCampaigns: vi.fn(async () => ({ ok: true })),
  flushSave: mockFlushSave,
}))

describe('main entry bootstrap order and fail-closed startup', () => {
  let tempRoot: string
  let fakeAppData: string
  let infoSpy: ReturnType<typeof vi.spyOn>
  let errorSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    vi.clearAllMocks()
    vi.resetModules()
    events.length = 0
    browserWindowOptions.length = 0
    windowEventHandlers.clear()
    ipcHandleMap.clear()
    ipcOnMap.clear()
    appEventHandlers.clear()
    mockFlushSave.mockReturnValue({ ok: true, error: undefined })

    tempRoot = mkdtempSync(join(tmpdir(), 'ambora-bootstrap-test-'))
    fakeAppData = join(tempRoot, 'AppData')
    mkdirSync(fakeAppData, { recursive: true })

    pathStore.clear()
    pathStore.set('appData', fakeAppData)
    pathStore.set('userData', join(fakeAppData, 'Ambora'))
    pathStore.set('sessionData', join(fakeAppData, 'Ambora'))
    mockApp.isPackaged = false
    mockApp.isReady.mockReturnValue(false)

    infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {})
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    infoSpy.mockRestore()
    errorSpy.mockRestore()
    rmSync(tempRoot, { recursive: true, force: true })
  })

  it('configures dev userData and sessionData before registering protocols or awaiting ready', async () => {
    await import('../../src/main/index')

    const setUserIdx = events.indexOf('setPath:userData')
    const setSessionIdx = events.indexOf('setPath:sessionData')
    const firstGetUserIdx = events.indexOf('getPath:userData')
    const protocolIdx = events.indexOf('registerSchemesAsPrivileged')
    const readyIdx = events.indexOf('whenReady')

    expect(setUserIdx).toBeGreaterThan(-1)
    expect(setSessionIdx).toBeGreaterThan(setUserIdx)
    // data.ts must not read userData before setPath:userData runs.
    expect(firstGetUserIdx).toBeGreaterThan(setUserIdx)
    expect(protocolIdx).toBeGreaterThan(setSessionIdx)
    expect(readyIdx).toBeGreaterThan(protocolIdx)
    expect(mockApp.exit).not.toHaveBeenCalled()
    expect(pathStore.get('userData')).toBe(resolve(join(fakeAppData, 'ambora-dev')))
    expect(pathStore.get('sessionData')).toBe(
      resolve(join(fakeAppData, 'ambora-dev', 'session-data')),
    )
  })

  it('fails closed via app.exit(1) without registering lifecycle handlers when isolation fails', async () => {
    writeFileSync(join(fakeAppData, 'ambora-dev'), 'blocking-file', 'utf-8')

    await import('../../src/main/index')

    expect(mockApp.exit).toHaveBeenCalledOnce()
    expect(mockApp.exit).toHaveBeenCalledWith(1)
    expect(mockApp.setPath).not.toHaveBeenCalled()
    expect(mockProtocol.registerSchemesAsPrivileged).not.toHaveBeenCalled()
    expect(mockApp.whenReady).not.toHaveBeenCalled()
    expect(mockApp.on).not.toHaveBeenCalled()
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('refusing to start without isolated runtime profile'),
      expect.any(Error),
    )
  })

  it('isolates packaged production startup under ambora-personal before registering protocols or awaiting ready', async () => {
    mockApp.isPackaged = true
    mockApp.whenReady.mockImplementationOnce(() => {
      events.push('whenReady')
      return Promise.resolve()
    })

    await import('../../src/main/index')
    await new Promise<void>((resolveTick) => setImmediate(resolveTick))

    const setNameIdx = events.indexOf('setName:Ambora Personal')
    const setUserIdx = events.indexOf('setPath:userData')
    const setSessionIdx = events.indexOf('setPath:sessionData')
    const protocolIdx = events.indexOf('registerSchemesAsPrivileged')
    const readyIdx = events.indexOf('whenReady')

    expect(setNameIdx).toBeGreaterThan(-1)
    expect(setUserIdx).toBeGreaterThan(setNameIdx)
    expect(setSessionIdx).toBeGreaterThan(setUserIdx)
    expect(protocolIdx).toBeGreaterThan(setSessionIdx)
    expect(readyIdx).toBeGreaterThan(protocolIdx)
    expect(mockApp.exit).not.toHaveBeenCalled()
    expect(existsSync(join(fakeAppData, 'ambora-dev'))).toBe(false)
    expect(existsSync(join(fakeAppData, 'Ambora'))).toBe(false)
    expect(pathStore.get('userData')).toBe(resolve(join(fakeAppData, 'ambora-personal')))
    expect(pathStore.get('sessionData')).toBe(
      resolve(join(fakeAppData, 'ambora-personal', 'session-data')),
    )

    if (process.platform === 'win32') {
      expect(mockApp.setAppUserModelId).toHaveBeenCalledWith('io.github.endimion75.ambora')
    }
    expect(browserWindowOptions).toHaveLength(1)
    expect(browserWindowOptions[0].title).toBe('Ambora Personal v0.10.0-personal.1')

    const preventDefault = vi.fn()
    windowEventHandlers.get('page-title-updated')?.({ preventDefault })
    expect(preventDefault).toHaveBeenCalledOnce()
  })

  it('fails closed in packaged production when ambora-personal profile isolation cannot be guaranteed', async () => {
    mockApp.isPackaged = true
    writeFileSync(join(fakeAppData, 'ambora-personal'), 'blocking-file', 'utf-8')

    await import('../../src/main/index')

    expect(mockApp.exit).toHaveBeenCalledOnce()
    expect(mockApp.exit).toHaveBeenCalledWith(1)
    expect(mockApp.setPath).not.toHaveBeenCalled()
    expect(mockProtocol.registerSchemesAsPrivileged).not.toHaveBeenCalled()
    expect(mockApp.whenReady).not.toHaveBeenCalled()
    expect(mockApp.on).not.toHaveBeenCalled()
  })

  it('configures main BrowserWindow with sandbox, contextIsolation, and nodeIntegration disabled', async () => {
    mockApp.whenReady.mockImplementationOnce(() => {
      events.push('whenReady')
      return Promise.resolve()
    })

    await import('../../src/main/index')
    await new Promise<void>((resolveTick) => setImmediate(resolveTick))

    expect(browserWindowOptions).toHaveLength(1)
    expect(browserWindowOptions[0].title).toBe('Ambora Personal (DEV)')
    if (process.platform === 'win32') {
      expect(mockApp.setAppUserModelId).toHaveBeenCalledWith('io.github.endimion75.ambora.dev')
    }
    const preventTitleUpdate = vi.fn()
    windowEventHandlers.get('page-title-updated')?.({ preventDefault: preventTitleUpdate })
    expect(preventTitleUpdate).toHaveBeenCalledOnce()

    const webPreferences = browserWindowOptions[0].webPreferences as Record<string, unknown>
    expect(webPreferences).toMatchObject({
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
      backgroundThrottling: false,
    })
    expect(webPreferences.webSecurity).not.toBe(false)
    expect(String(webPreferences.preload)).toMatch(/preload[\\/]index\.js$/)
    expect(mockShellOpenExternal).not.toHaveBeenCalled()

    // Protocol and session security handlers must be registered after
    // startServer() resolves the port and before BrowserWindow is constructed.
    // Window guards and trusted window identity must be established before
    // loadURL begins.
    const startServerIdx = events.indexOf('startServer')
    const handleIdx = events.indexOf('protocol.handle:local-audio')
    const permCheckIdx = events.indexOf('session.setPermissionCheckHandler')
    const permReqIdx = events.indexOf('session.setPermissionRequestHandler')
    const displayMediaIdx = events.indexOf('session.setDisplayMediaRequestHandler')
    const windowIdx = events.indexOf('BrowserWindow:new')
    const openHandlerIdx = events.indexOf('webContents.setWindowOpenHandler')
    const webviewIdx = events.indexOf('webContents.on:will-attach-webview')
    const navIdx = events.indexOf('webContents.on:will-navigate')
    const redirectIdx = events.indexOf('webContents.on:will-redirect')
    const setMainWinIdx = events.indexOf('setMainWindow')
    const loadUrlIdx = events.findIndex((entry) => entry.startsWith('BrowserWindow:loadURL:'))

    expect(startServerIdx).toBeGreaterThan(-1)
    expect(handleIdx).toBeGreaterThan(startServerIdx)
    expect(permCheckIdx).toBeGreaterThan(startServerIdx)
    expect(permReqIdx).toBeGreaterThan(startServerIdx)
    if (process.platform === 'win32') {
      expect(displayMediaIdx).toBeGreaterThan(startServerIdx)
      expect(windowIdx).toBeGreaterThan(displayMediaIdx)
    }
    expect(windowIdx).toBeGreaterThan(handleIdx)
    expect(windowIdx).toBeGreaterThan(permCheckIdx)
    expect(windowIdx).toBeGreaterThan(permReqIdx)
    expect(openHandlerIdx).toBeGreaterThan(windowIdx)
    expect(webviewIdx).toBeGreaterThan(windowIdx)
    expect(navIdx).toBeGreaterThan(windowIdx)
    expect(redirectIdx).toBeGreaterThan(windowIdx)
    expect(setMainWinIdx).toBeGreaterThan(windowIdx)
    expect(loadUrlIdx).toBeGreaterThan(openHandlerIdx)
    expect(loadUrlIdx).toBeGreaterThan(webviewIdx)
    expect(loadUrlIdx).toBeGreaterThan(navIdx)
    expect(loadUrlIdx).toBeGreaterThan(redirectIdx)
    expect(loadUrlIdx).toBeGreaterThan(setMainWinIdx)

    // Verify all main IPC channels are registered and guarded against
    // unauthorized senders, and that initAutoUpdate receives the IPC guard.
    const expectedHandles = [
      'data:get-campaigns',
      'data:save-campaigns',
      'server:get-info',
      'audio:register-path',
      'audio:get-lufs',
      'audio:probe-file',
      'audio:show-in-folder',
      'audio:pick-files',
      'audio:pick-folder',
      'app:get-version',
      'campaign:export',
      'campaign:import',
      'campaign:inspect-import',
      'campaign:export-archive',
      'campaign:import-archive',
      'campaign:discard-restored-archive',
      'campaign:pick-folder',
      'campaign:check-audio-paths',
      'campaign:get-collect-destination',
      'campaign:pick-collect-destination',
      'campaign:collect-media',
      'youtube:get-title',
    ]
    const expectedOns = ['remote:state-update', 'remote:full-state', 'audio:cancel-lufs']
    expect([...ipcHandleMap.keys()].sort()).toEqual(expectedHandles.sort())
    expect([...ipcOnMap.keys()].sort()).toEqual(expectedOns.sort())
    expect(mockShellShowItemInFolder).not.toHaveBeenCalled()

    const untrustedEvent = { sender: {}, senderFrame: null }
    for (const channel of expectedHandles) {
      expect(() => ipcHandleMap.get(channel)?.(untrustedEvent)).toThrow(/Unauthorized IPC invoke/)
    }
    for (const channel of expectedOns) {
      expect(() => ipcOnMap.get(channel)?.(untrustedEvent)).not.toThrow()
    }
    expect(mockInitAutoUpdate).toHaveBeenCalledWith(expect.any(Function), expect.any(Function))

    // Shutdown-time flushSave() failure must be logged and reported via dialog.showErrorBox
    mockFlushSave.mockReturnValueOnce({ ok: false, error: 'ENOSPC: no space left on device' })
    appEventHandlers.get('before-quit')?.()
    expect(mockShowErrorBox).toHaveBeenCalledWith(
      'Failed to save campaigns',
      expect.stringContaining('ENOSPC'),
    )
  })

  it('binds custom Collect Media destinations to native picker tokens and rejects unrestricted renderer paths or replayed tokens', async () => {
    mockApp.whenReady.mockImplementationOnce(() => {
      events.push('whenReady')
      return Promise.resolve()
    })

    await import('../../src/main/index')
    await new Promise<void>((resolveTick) => setImmediate(resolveTick))

    const mainWinInstance = mockSetMainWindow.mock.calls[0]?.[0] as {
      webContents: { mainFrame: unknown }
    }
    const trustedEvent = {
      sender: mainWinInstance.webContents,
      senderFrame: mainWinInstance.webContents.mainFrame,
    }

    const pickHandler = ipcHandleMap.get('campaign:pick-collect-destination')!
    const collectHandler = ipcHandleMap.get('campaign:collect-media')!
    const fakeCampaign = { id: 'camp-1', name: 'Strahd', climates: [] }

    // 1. Native picker cancellation returns null without authorizing anything
    mockDialogShowOpenDialog.mockResolvedValueOnce({ canceled: true, filePaths: [] })
    await expect(pickHandler(trustedEvent, 'camp-1', 'Strahd')).resolves.toBeNull()
    expect(mockPrepareCustomCollectDestination).not.toHaveBeenCalled()

    // 2. Arbitrary renderer-supplied destinationPath or forged token is rejected
    expect(() =>
      collectHandler(trustedEvent, fakeCampaign, 'req-1', {
        destinationPath: 'C:\\Windows\\System32',
      }),
    ).toThrow(/Invalid collect-media options/)
    expect(() =>
      collectHandler(trustedEvent, fakeCampaign, 'req-2', {
        destinationToken: 'forged-token',
      }),
    ).toThrow(/Collect destination expired/)
    expect(mockCollectCampaignMedia).not.toHaveBeenCalled()

    // 3. Picker selection mints a single-use token forwarded to collectCampaignMedia
    const authorizedRecord = {
      campaignId: 'camp-1',
      parentDir: 'E:\\Backups',
      parentRealPath: 'E:\\Backups',
      baseDirName: 'Strahd - Media',
      plannedDirPath: 'E:\\Backups\\Strahd - Media',
    }
    mockDialogShowOpenDialog.mockResolvedValueOnce({
      canceled: false,
      filePaths: ['E:\\Backups'],
    })
    mockPrepareCustomCollectDestination.mockResolvedValueOnce(authorizedRecord)

    const picked = (await pickHandler(trustedEvent, 'camp-1', 'Strahd')) as {
      destinationToken: string
      parentDir: string
      destinationPath: string
    }
    expect(picked.parentDir).toBe('E:\\Backups')
    expect(picked.destinationPath).toBe('E:\\Backups\\Strahd - Media')
    expect(typeof picked.destinationToken).toBe('string')

    mockCollectCampaignMedia.mockResolvedValueOnce({ copiedFiles: 1 })
    await collectHandler(trustedEvent, fakeCampaign, 'req-3', {
      destinationToken: picked.destinationToken,
    })
    expect(mockCollectCampaignMedia).toHaveBeenCalledWith(
      fakeCampaign,
      expect.any(Function),
      undefined,
      { customDestination: authorizedRecord },
    )

    // 4. Reusing the consumed token fails closed
    expect(() =>
      collectHandler(trustedEvent, fakeCampaign, 'req-4', {
        destinationToken: picked.destinationToken,
      }),
    ).toThrow(/Collect destination expired/)
  })
})
