import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Listener = (...args: unknown[]) => void

const { mockApp, ipcHandlers, ipcListeners, mockUpdater, getterStats } = vi.hoisted(() => {
  const getterStats = { accessCount: 0 }
  return {
    mockApp: { isPackaged: true },
    ipcHandlers: new Map<string, Listener>(),
    ipcListeners: new Map<string, Listener>(),
    getterStats,
    mockUpdater: {
      autoDownload: false,
      autoInstallOnAppQuit: false,
      checkForUpdates: vi.fn(),
      quitAndInstall: vi.fn(),
      on: vi.fn(),
    },
  }
})

vi.mock('electron', () => ({
  app: mockApp,
  ipcMain: {
    handle: (channel: string, handler: Listener) => ipcHandlers.set(channel, handler),
    on: (channel: string, listener: Listener) => ipcListeners.set(channel, listener),
  },
}))
vi.mock('electron-updater', () => ({
  get autoUpdater() {
    getterStats.accessCount += 1
    return mockUpdater
  },
}))

import {
  AUTO_UPDATE_ENABLED,
  __resetAutoUpdateForTests,
  initAutoUpdate,
  isAutoUpdateSupported,
} from '../../src/main/autoUpdate'

const realPlatform = process.platform

function setPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { value: platform })
}

const allowTrustedIpc = (): boolean => true
const fakeEvent = {} as never

describe('auto-update (disabled for initial Ambora Personal release)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    __resetAutoUpdateForTests()
    ipcHandlers.clear()
    ipcListeners.clear()
    getterStats.accessCount = 0
    mockApp.isPackaged = true
    mockUpdater.checkForUpdates.mockResolvedValue(null)
    setPlatform('win32')
    delete process.env.APPIMAGE
  })

  afterEach(() => {
    vi.useRealTimers()
    setPlatform(realPlatform)
    delete process.env.APPIMAGE
  })

  it('keeps automatic updates disabled across both packaged and development builds on all platforms', () => {
    expect(AUTO_UPDATE_ENABLED).toBe(false)

    for (const isPackaged of [true, false]) {
      mockApp.isPackaged = isPackaged
      setPlatform('win32')
      expect(isAutoUpdateSupported()).toBe(false)
      setPlatform('darwin')
      expect(isAutoUpdateSupported()).toBe(false)
      setPlatform('linux')
      expect(isAutoUpdateSupported()).toBe(false)
      process.env.APPIMAGE = '/home/gm/AmboraPersonal.AppImage'
      expect(isAutoUpdateSupported()).toBe(false)
      delete process.env.APPIMAGE
    }
  })

  it('never instantiates electron-updater, never checks or installs, and still answers idle status in packaged builds', async () => {
    mockApp.isPackaged = true
    setPlatform('win32')
    initAutoUpdate(() => null, allowTrustedIpc)

    ipcListeners.get('update:install')?.(fakeEvent)
    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000)

    expect(getterStats.accessCount).toBe(0)
    expect(mockUpdater.on).not.toHaveBeenCalled()
    expect(mockUpdater.checkForUpdates).not.toHaveBeenCalled()
    expect(mockUpdater.quitAndInstall).not.toHaveBeenCalled()
    expect(ipcHandlers.get('update:get-status')?.(fakeEvent)).toEqual({ state: 'idle' })
  })

  it('never instantiates electron-updater or schedules checks in development builds', async () => {
    mockApp.isPackaged = false
    setPlatform('win32')
    initAutoUpdate(() => null, allowTrustedIpc)

    ipcListeners.get('update:install')?.(fakeEvent)
    await vi.advanceTimersByTimeAsync(5 * 60 * 60 * 1000)

    expect(getterStats.accessCount).toBe(0)
    expect(mockUpdater.checkForUpdates).not.toHaveBeenCalled()
    expect(mockUpdater.quitAndInstall).not.toHaveBeenCalled()
    expect(ipcHandlers.get('update:get-status')?.(fakeEvent)).toEqual({ state: 'idle' })
  })

  it('rejects unauthorized IPC senders and fails closed when no guard is provided', () => {
    initAutoUpdate(() => null)

    expect(() => ipcHandlers.get('update:get-status')?.(fakeEvent)).toThrow(
      /Unauthorized IPC invoke/,
    )
    ipcListeners.get('update:install')?.(fakeEvent)
    expect(getterStats.accessCount).toBe(0)
    expect(mockUpdater.quitAndInstall).not.toHaveBeenCalled()
  })
})
