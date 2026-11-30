import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'

const { events, pathStore, mockApp, mockProtocol } = vi.hoisted(() => {
  const events: string[] = []
  const pathStore = new Map<string, string>()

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
    handle: vi.fn(),
  }

  return { events, pathStore, mockApp, mockProtocol }
})

vi.mock('electron', () => ({
  app: mockApp,
  protocol: mockProtocol,
  shell: { openExternal: vi.fn() },
  BrowserWindow: class {},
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
  startServer: vi.fn(),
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
})
