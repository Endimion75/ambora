import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'

const { events, pathStore, browserWindowOptions, mockApp, mockProtocol, mockStartServer } =
  vi.hoisted(() => {
    const events: string[] = []
    const pathStore = new Map<string, string>()
    const browserWindowOptions: Array<Record<string, unknown>> = []

    const mockApp = {
      isPackaged: false,
      isReady: vi.fn(() => false),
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
      on: vi.fn((event: string) => {
        events.push(`on:${event}`)
      }),
      exit: vi.fn((code: number) => {
        events.push(`exit:${code}`)
      }),
      quit: vi.fn(),
      getVersion: vi.fn(() => '0.10.0'),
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

    return { events, pathStore, browserWindowOptions, mockApp, mockProtocol, mockStartServer }
  })

vi.mock('electron', () => ({
  app: mockApp,
  protocol: mockProtocol,
  shell: { openExternal: vi.fn() },
  BrowserWindow: class {
    webContents = { setWindowOpenHandler: vi.fn(), send: vi.fn() }
    constructor(options: Record<string, unknown>) {
      events.push('BrowserWindow:new')
      browserWindowOptions.push(options)
    }
    on = vi.fn()
    show = vi.fn()
    loadURL = vi.fn((url: string) => {
      events.push(`BrowserWindow:loadURL:${url}`)
    })
    isDestroyed = vi.fn(() => false)
  },
  ipcMain: { handle: vi.fn(), on: vi.fn() },
  net: { fetch: vi.fn() },
  dialog: { showErrorBox: vi.fn(), showSaveDialog: vi.fn(), showOpenDialog: vi.fn() },
  desktopCapturer: { getSources: vi.fn() },
  session: { defaultSession: { setDisplayMediaRequestHandler: vi.fn() } },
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
  setMainWindow: vi.fn(),
  resolveServerConfig: vi.fn(() => ({
    host: '127.0.0.1',
    defaultPort: 3100,
    portAttempts: 10,
    allowLan: false,
  })),
}))

vi.mock('../../src/main/autoUpdate', () => ({
  initAutoUpdate: vi.fn(),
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
  collectCampaignMedia: vi.fn(),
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
      expect.stringContaining('refusing to start without isolated development profile'),
      expect.any(Error),
    )
  })

  it('preserves packaged production startup without modifying profile paths', async () => {
    mockApp.isPackaged = true

    await import('../../src/main/index')

    expect(mockApp.setPath).not.toHaveBeenCalled()
    expect(mockApp.getPath).not.toHaveBeenCalled()
    expect(mockApp.exit).not.toHaveBeenCalled()
    expect(existsSync(join(fakeAppData, 'ambora-dev'))).toBe(false)
    expect(events).toEqual([
      'registerSchemesAsPrivileged',
      'whenReady',
      'on:before-quit',
      'on:window-all-closed',
    ])
  })

  it('configures main BrowserWindow with sandbox, contextIsolation, and nodeIntegration disabled', async () => {
    mockApp.whenReady.mockImplementationOnce(() => {
      events.push('whenReady')
      return Promise.resolve()
    })

    await import('../../src/main/index')
    await new Promise<void>((resolveTick) => setImmediate(resolveTick))

    expect(browserWindowOptions).toHaveLength(1)
    const webPreferences = browserWindowOptions[0].webPreferences as Record<string, unknown>
    expect(webPreferences).toMatchObject({
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    })
    expect(webPreferences.webSecurity).not.toBe(false)
    expect(String(webPreferences.preload)).toMatch(/preload[\\/]index\.js$/)

    // Protocol handler must be registered after startServer() resolves the port
    // and before BrowserWindow is constructed or loads the renderer URL.
    const startServerIdx = events.indexOf('startServer')
    const handleIdx = events.indexOf('protocol.handle:local-audio')
    const windowIdx = events.indexOf('BrowserWindow:new')
    const loadUrlIdx = events.findIndex((entry) => entry.startsWith('BrowserWindow:loadURL:'))
    expect(startServerIdx).toBeGreaterThan(-1)
    expect(handleIdx).toBeGreaterThan(startServerIdx)
    expect(windowIdx).toBeGreaterThan(handleIdx)
    expect(loadUrlIdx).toBeGreaterThan(windowIdx)
  })
})
