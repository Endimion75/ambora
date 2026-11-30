import {
  app,
  shell,
  BrowserWindow,
  ipcMain,
  protocol,
  net,
  dialog,
  desktopCapturer,
  session,
} from 'electron'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'path'
import { randomUUID } from 'node:crypto'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import { AMBORA_FILE_FILTER } from '../shared/exportTypes'
import icon from '../../resources/icon.png?asset'
import { configureRuntimeProfile } from './profile'
import { loadCampaigns, saveCampaigns, flushSave } from './data'
import {
  startServer,
  stopServer,
  broadcastToClients,
  updateCachedState,
  getConnectedClients,
  setMainWindow,
  resolveServerConfig,
  type StartedServerInfo,
} from './server'
import { cancelLufsRequest, flushLufsCache, getLufs } from './lufsCache'
import { probeAudioFile } from './audioProbe'
import { createLocalAudioProtocolHandler, resolveDesktopRendererTarget } from './localAudioProtocol'
import { collectCampaignMedia } from './collectCampaignMedia'
import { initAutoUpdate } from './autoUpdate'
import type { Campaign, CollectMediaProgress } from '../shared/types'

let mainWindow: BrowserWindow | null = null
// token -> absolute file path, and the reverse index so repeated requests for
// the same file reuse one token instead of growing the registry unbounded.
const audioPathRegistry = new Map<string, string>()
const audioTokenByPath = new Map<string, string>()

function createWindow(rendererUrl: string): BrowserWindow {
  // Create the browser window.
  const win = new BrowserWindow({
    title: `Ambora ${is.dev ? '(dev)' : `v${app.getVersion()}`}`,
    width: 900,
    height: 670,
    minWidth: 900,
    minHeight: 600,
    show: false,
    autoHideMenuBar: true,
    ...(process.platform === 'linux' ? { icon } : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  })

  win.on('ready-to-show', () => {
    win.show()
  })

  win.webContents.setWindowOpenHandler((details) => {
    shell.openExternal(details.url)
    return { action: 'deny' }
  })

  // HMR for renderer base on electron-vite cli.
  // Load the validated loopback dev URL or the local Express /desktop/ URL
  // so the renderer gets a proper HTTP origin that YouTube accepts for embedding.
  win.loadURL(rendererUrl)

  return win
}

function registerIpcHandlers(serverInfo: StartedServerInfo): void {
  ipcMain.handle('data:get-campaigns', () => {
    return loadCampaigns() // LoadCampaignsResult
  })

  ipcMain.on('data:save-campaigns', (_event, campaigns) => {
    saveCampaigns(campaigns)
  })

  ipcMain.handle('server:get-info', () => {
    return {
      port: serverInfo.port,
      localIP: serverInfo.advertisedHost,
      clients: getConnectedClients(),
    }
  })

  ipcMain.on('remote:state-update', (_event, message) => {
    broadcastToClients(message)
  })

  ipcMain.on('remote:full-state', (_event, state, broadcast = false) => {
    updateCachedState(state)
    if (broadcast) {
      broadcastToClients({ type: 'full-state', payload: state })
    }
  })

  ipcMain.handle('audio:register-path', (_event, filePath: string) => {
    const existing = audioTokenByPath.get(filePath)
    if (existing) return existing
    const token = randomUUID()
    audioPathRegistry.set(token, filePath)
    audioTokenByPath.set(filePath, token)
    return token
  })

  ipcMain.handle('audio:get-lufs', (_event, filePath: string, requestId: string) => {
    if (typeof filePath !== 'string' || filePath.length === 0) {
      return { ok: false, reason: 'Missing file path' }
    }
    if (typeof requestId !== 'string' || requestId.length === 0) {
      return { ok: false, reason: 'Missing request id' }
    }
    return getLufs(filePath, requestId)
  })

  ipcMain.on('audio:cancel-lufs', (_event, requestId: string) => {
    if (typeof requestId === 'string' && requestId.length > 0) {
      cancelLufsRequest(requestId)
    }
  })

  ipcMain.handle('audio:probe-file', (_event, filePath: string) => {
    if (typeof filePath !== 'string' || filePath.length === 0) {
      return { ok: false, reason: 'Missing file path' }
    }
    return probeAudioFile(filePath)
  })

  ipcMain.handle('app:get-version', () => {
    return app.getVersion()
  })

  ipcMain.handle(
    'campaign:export',
    async (_event, json: string, suggestedName: string): Promise<boolean> => {
      const { canceled, filePath } = await dialog.showSaveDialog({
        defaultPath: suggestedName,
        filters: [AMBORA_FILE_FILTER],
      })
      if (canceled || !filePath) return false
      writeFileSync(filePath, json, 'utf-8')
      return true
    },
  )

  ipcMain.handle('campaign:import', async (): Promise<string | null> => {
    const { canceled, filePaths } = await dialog.showOpenDialog({
      filters: [AMBORA_FILE_FILTER],
      properties: ['openFile'],
    })
    if (canceled || filePaths.length === 0) return null
    return readFileSync(filePaths[0], 'utf-8')
  })

  ipcMain.handle('campaign:collect-media', (event, campaign: Campaign, requestId: string) =>
    collectCampaignMedia(campaign, (progress: CollectMediaProgress) => {
      if (!event.sender.isDestroyed()) {
        event.sender.send('campaign:collect-media-progress', { requestId, progress })
      }
    }),
  )

  ipcMain.handle('youtube:get-title', async (_event, videoUrl: string) => {
    try {
      const response = await net.fetch(
        `https://www.youtube.com/oembed?url=${encodeURIComponent(videoUrl)}&format=json`,
      )
      if (!response.ok) return null
      const data = (await response.json()) as { title?: string }
      return data.title ?? null
    } catch {
      return null
    }
  })
}

function reportFatalStartupError(error: unknown): void {
  console.error('[startup] Ambora could not start:', error)

  const { defaultPort, portAttempts } = resolveServerConfig()
  const lastPort = defaultPort + portAttempts - 1
  const detail = error instanceof Error ? error.message : String(error)
  const message =
    (error as NodeJS.ErrnoException | null)?.code === 'EADDRINUSE'
      ? `Ambora needs a local port to serve its own window and the phone remote, ` +
        `but every port from ${defaultPort} to ${lastPort} is already taken.\n\n` +
        `A development server is the usual cause. Quit whatever is holding those ` +
        `ports and open Ambora again.`
      : `Ambora's local server did not start, so there is nothing for the app to load.` +
        `\n\n${detail}`

  dialog.showErrorBox('Ambora could not start', message)
  app.quit()
}

// Runs once Electron has finished initialization and is ready to create
// browser windows. Some APIs can only be used after that point.
async function startup(): Promise<void> {
  // Set app user model id for windows
  electronApp.setAppUserModelId('com.electron')

  // Default open or close DevTools by F12 in development
  // and ignore CommandOrControl + R in production.
  // see https://github.com/alex8088/electron-toolkit/tree/master/packages/utils
  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window)
  })

  // System-audio capture backs the YouTube AGC, and Electron supports
  // `audio: 'loopback'` on Windows only. Registering this handler anywhere else
  // would let the renderer trigger an OS screen-recording prompt for a capture
  // that can never return an audio track — a scary permission dialog in exchange
  // for nothing. With no handler registered, Electron denies getDisplayMedia
  // outright, so the prompt cannot appear at all.
  if (process.platform === 'win32') {
    session.defaultSession.setDisplayMediaRequestHandler(async (_request, callback) => {
      try {
        const sources = await desktopCapturer.getSources({ types: ['screen'] })
        if (sources.length === 0) {
          callback({})
          return
        }
        callback({ video: sources[0], audio: 'loopback' })
      } catch (error) {
        // Previously swallowed, which made a failure here look like a mystery
        // "no video stream was provided" rejection further down.
        console.error('[display-media] could not enumerate screen sources:', error)
        callback({})
      }
    })
  }

  // Start the Express server first: in production the renderer loads from
  // http://localhost:<port>/desktop/, and the port it settled on has to reach
  // the local-audio CORS allowlist, the window, the pairing URL, and the QR code
  // from one authoritative source.
  const serverInfo = await startServer()
  const rendererTarget = resolveDesktopRendererTarget({
    isDev: is.dev,
    rendererUrlEnv: process.env['ELECTRON_RENDERER_URL'],
    serverPort: serverInfo.port,
  })

  // Register custom protocol handler before creating any BrowserWindow so all
  // renderer audio requests are served and strictly scoped to the desktop origin.
  protocol.handle(
    'local-audio',
    createLocalAudioProtocolHandler({
      trustedOrigin: rendererTarget.origin,
      resolveFilePath: (token) => audioPathRegistry.get(token),
    }),
  )

  registerIpcHandlers(serverInfo)

  mainWindow = createWindow(rendererTarget.url)
  setMainWindow(mainWindow)
  initAutoUpdate(() => mainWindow)

  app.on('activate', function () {
    // On macOS it's common to re-create a window in the app when the
    // dock icon is clicked and there are no other windows open.
    if (BrowserWindow.getAllWindows().length === 0) {
      mainWindow = createWindow(rendererTarget.url)
      setMainWindow(mainWindow)
    }
  })
}

// Configure isolated dev profile synchronously before Electron becomes ready
// and before any custom protocol, session, or persistence access can occur.
// Fail closed if dev isolation cannot be guaranteed so production data is never touched.
let profileConfigured = false
try {
  configureRuntimeProfile()
  profileConfigured = true
} catch (error) {
  console.error('[profile] Fatal: refusing to start without isolated development profile:', error)
  app.exit(1)
}

if (profileConfigured) {
  // Register custom protocol for serving local audio files.
  // Must be called before app is ready.
  // `corsEnabled` is required for both fetch() consumers (ambient/soundboard
  // decoding) and CORS-mode <audio crossOrigin="anonymous"> music playback via
  // MediaElementAudioSourceNode: the renderer has an http:// origin, so reads
  // against local-audio:// are cross-origin and must pass CORS checks.
  protocol.registerSchemesAsPrivileged([
    {
      scheme: 'local-audio',
      privileges: {
        // `standard` + `secure` are required for reliable Chromium media loads on
        // custom schemes (without them, some files intermittently fail to demux
        // with MEDIA_ERR_SRC_NOT_SUPPORTED). See electron#51442.
        standard: true,
        secure: true,
        stream: true,
        supportFetchAPI: true,
        corsEnabled: true,
      },
    },
  ])

  // Without this catch the rejection is unhandled, createWindow() never runs, and
  // on macOS the process stays alive with no window at all — indistinguishable
  // from a crash or a broken install. Whatever goes wrong, say so.
  app.whenReady().then(startup).catch(reportFatalStartupError)

  // Flush pending data writes and stop server before quitting
  app.on('before-quit', () => {
    stopServer()
    flushSave()
    flushLufsCache()
  })

  // Quit when all windows are closed, except on macOS. There, it's common
  // for applications and their menu bar to stay active until the user quits
  // explicitly with Cmd + Q.
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit()
    }
  })
}
