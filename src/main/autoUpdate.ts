import { app, ipcMain, type BrowserWindow } from 'electron'
import { autoUpdater } from 'electron-updater'
import type { UpdateStatus } from '../shared/types'
import {
  registerGuardedIpcHandle,
  registerGuardedIpcOn,
  type TrustedIpcEventGuard,
} from './windowSecurity'

/**
 * Automatic application updates are intentionally disabled for the initial
 * personal release (`Ambora Personal`) so no runtime path ever contacts the
 * upstream repository, populates an updater cache, or downloads/installs
 * external packages.
 *
 * To enable a deliberate fork-specific updater in a future release, configure
 * an explicit fork `publish` target in `electron-builder.yml` and flip this
 * gate after verifying signing and update-channel behaviour.
 */
export const AUTO_UPDATE_ENABLED = false

// Long enough that future update checks never compete with startup work.
const FIRST_CHECK_DELAY_MS = 10_000
const CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000

let status: UpdateStatus = { state: 'idle' }
let getWindow: () => BrowserWindow | null = () => null

/**
 * Determine whether automatic updates are enabled and supported in place.
 *
 * Always returns `false` while `AUTO_UPDATE_ENABLED` is `false`, ensuring
 * `electron-updater`'s lazy `autoUpdater` getter is never instantiated at
 * runtime in either packaged production or unpackaged development builds.
 */
export function isAutoUpdateSupported(): boolean {
  if (!AUTO_UPDATE_ENABLED) return false
  if (!app.isPackaged) return false
  if (process.platform === 'darwin' || process.platform === 'win32') return true
  return process.platform === 'linux' && Boolean(process.env.APPIMAGE)
}

function setStatus(next: UpdateStatus): void {
  status = next
  const window = getWindow()
  if (window && !window.isDestroyed()) {
    window.webContents.send('update:status', status)
  }
}

function check(): void {
  // Once an update is downloaded there is nothing more to do until restart.
  if (!isAutoUpdateSupported() || status.state !== 'idle') return
  autoUpdater.checkForUpdates().catch((error: unknown) => {
    // Offline at the table is normal. Say nothing; the next check retries.
    console.warn('[auto-update] check failed:', error instanceof Error ? error.message : error)
  })
}

/**
 * Register the guarded update status IPC handlers and (only when
 * `AUTO_UPDATE_ENABLED` is true on a supported packaged platform) schedule
 * background update checks.
 */
export function initAutoUpdate(
  windowGetter: () => BrowserWindow | null,
  isTrustedIpc: TrustedIpcEventGuard = () => false,
): void {
  getWindow = windowGetter

  registerGuardedIpcHandle(ipcMain, 'update:get-status', isTrustedIpc, () => status)
  registerGuardedIpcOn(ipcMain, 'update:install', isTrustedIpc, () => {
    if (!isAutoUpdateSupported()) return
    if (status.state === 'ready') autoUpdater.quitAndInstall()
  })

  if (!isAutoUpdateSupported()) return

  autoUpdater.autoDownload = true
  autoUpdater.autoInstallOnAppQuit = true

  autoUpdater.on('update-available', (info) => {
    setStatus({ state: 'downloading', version: info.version })
  })
  autoUpdater.on('update-downloaded', (info) => {
    setStatus({ state: 'ready', version: info.version })
  })
  autoUpdater.on('error', (error) => {
    console.warn('[auto-update]', error.message)
    if (status.state !== 'idle') setStatus({ state: 'idle' })
  })

  setTimeout(check, FIRST_CHECK_DELAY_MS)
  setInterval(check, CHECK_INTERVAL_MS)
}

export function __resetAutoUpdateForTests(): void {
  status = { state: 'idle' }
  getWindow = () => null
}
