import { app, BrowserWindow, ipcMain, protocol, dialog, desktopCapturer, session } from 'electron'
import { existsSync, statSync, writeFileSync } from 'node:fs'
import { basename, join } from 'path'
import { randomUUID } from 'node:crypto'
import { optimizer, is } from '@electron-toolkit/utils'
import {
  AMBORA_ARCHIVE_FILE_FILTER,
  AMBORA_FILE_FILTER,
  AMBORA_IMPORT_FILE_FILTERS,
} from '../shared/exportTypes'
import icon from '../../resources/icon.png?asset'
import { resolveRuntimeIdentity } from './appIdentity'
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
import { validateLocalAudioPath } from './localAudioPath'
import {
  assertAllowedProgrammaticLoadUrl,
  attachWindowSecurityGuards,
  createTrustedIpcEventGuard,
  registerGuardedIpcHandle,
  registerGuardedIpcOn,
  registerSessionSecurityHandlers,
  type DesktopNavigationPolicy,
  type TrustedIpcEventGuard,
} from './windowSecurity'
import {
  collectCampaignMedia,
  getDefaultCollectMediaDestination,
  prepareCustomCollectDestination,
  validateCollectRequestId,
  validateManagedCampaignId,
  type AuthorizedCollectDestination,
} from './collectCampaignMedia'
import { showAudioInFolder } from './showAudioInFolder'
import { pickAudioFiles, pickAudioFolder } from './audioPicker'
import {
  checkLocalAudioPaths,
  readBoundedImportFile,
  sanitizeArchiveFilename,
  sanitizeExportFilename,
  validateCampaignExportPayload,
} from './campaignImportExport'
import {
  discardUnregisteredRestoreDir,
  exportCompleteCampaignArchive,
  importCompleteCampaignArchive,
  inspectCampaignArchive,
  isCampaignOrMediaReferenced,
  preflightCompleteCampaignExport,
  readFileLeadingBytes,
  validatePreparedExportArchive,
  type OwnedRestoreDirectory,
} from './campaignArchive'
import { isZipMagic } from './zipArchive'
import { fetchYouTubeTitle } from './youtubeMetadata'
import {
  validateRemoteBroadcastFlag,
  validateRemoteFullState,
  validateRemoteStateMessage,
} from '../shared/remoteStateValidation'
import { initAutoUpdate } from './autoUpdate'
import type {
  AudioPathCheckEntry,
  Campaign,
  CampaignArchiveProgress,
  CollectCampaignMediaOptions,
  CollectMediaProgress,
  ExportCampaignArchiveOptions,
  ExportCampaignArchiveResult,
  ImportCampaignArchiveResult,
  InspectedCampaignImport,
  PickAudioFilesOptions,
  PickAudioFolderResult,
  PickedCollectDestination,
  ShowAudioInFolderResult,
} from '../shared/types'

let mainWindow: BrowserWindow | null = null
// token -> absolute file path, and the reverse index so repeated requests for
// the same file reuse one token instead of growing the registry unbounded.
const audioPathRegistry = new Map<string, string>()
const audioTokenByPath = new Map<string, string>()
// Opaque single-use tokens binding user-selected archive files from open dialog
// to subsequent restore requests (prevents arbitrary path extraction via IPC).
const MAX_PENDING_ARCHIVE_IMPORTS = 16
const pendingArchiveImports = new Map<string, string>()
// Ownership tracking for newly extracted archive restore directories until
// final campaign registration + persistence succeeds (or cleanup discards them).
const MAX_PENDING_ARCHIVE_RESTORES = 16
const pendingArchiveRestores = new Map<string, OwnedRestoreDirectory>()
// Opaque single-use tokens binding user-selected custom Collect Media parent
// folders from native directory dialogs to subsequent collect requests.
const MAX_PENDING_COLLECT_DESTINATIONS = 16
const pendingCollectDestinations = new Map<string, AuthorizedCollectDestination>()

function rememberPendingCollectDestination(record: AuthorizedCollectDestination): string {
  while (pendingCollectDestinations.size >= MAX_PENDING_COLLECT_DESTINATIONS) {
    const oldest = pendingCollectDestinations.keys().next().value
    if (oldest === undefined) break
    pendingCollectDestinations.delete(oldest)
  }
  const token = randomUUID()
  pendingCollectDestinations.set(token, record)
  return token
}

function rememberPendingArchiveImport(filePath: string): string {
  while (pendingArchiveImports.size >= MAX_PENDING_ARCHIVE_IMPORTS) {
    const oldest = pendingArchiveImports.keys().next().value
    if (oldest === undefined) break
    pendingArchiveImports.delete(oldest)
  }
  const token = randomUUID()
  pendingArchiveImports.set(token, filePath)
  return token
}

function rememberPendingArchiveRestore(record: OwnedRestoreDirectory): string {
  while (pendingArchiveRestores.size >= MAX_PENDING_ARCHIVE_RESTORES) {
    const oldest = pendingArchiveRestores.keys().next().value
    if (oldest === undefined) break
    pendingArchiveRestores.delete(oldest)
  }
  const token = randomUUID()
  pendingArchiveRestores.set(token, record)
  return token
}

function acknowledgePersistedCampaigns(campaigns: readonly Campaign[]): void {
  if (pendingArchiveRestores.size === 0) return
  for (const [token, record] of pendingArchiveRestores.entries()) {
    const campaignDir = join(record.userDataDir, 'ambora-data', 'campaigns', record.campaignId)
    if (isCampaignOrMediaReferenced(campaigns, record.campaignId, campaignDir)) {
      pendingArchiveRestores.delete(token)
    }
  }
}

function createWindow(navPolicy: DesktopNavigationPolicy): BrowserWindow {
  const identity = resolveRuntimeIdentity({
    isPackaged: app.isPackaged,
    version: app.getVersion(),
  })

  // Create the browser window.
  const win = new BrowserWindow({
    title: identity.windowTitle,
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
      webviewTag: false,
      backgroundThrottling: false,
    },
  })

  // Keep the native window title authoritative so the HTML <title> tag cannot
  // overwrite the distinct production or development window title.
  win.on('page-title-updated', (event) => {
    event.preventDefault()
  })

  win.on('ready-to-show', () => {
    win.show()
  })

  win.on('closed', () => {
    if (mainWindow === win) {
      mainWindow = null
    }
  })

  // Attach popup, webview, navigation, and main-frame redirect guards before
  // any content is loaded into the window.
  attachWindowSecurityGuards(win, navPolicy)

  return win
}

function openMainWindow(rendererUrl: string, navPolicy: DesktopNavigationPolicy): void {
  // Independently validate programmatic loadURL target (will-navigate does not
  // fire for programmatic webContents.loadURL calls).
  const validatedUrl = assertAllowedProgrammaticLoadUrl(rendererUrl, navPolicy)
  const win = createWindow(navPolicy)
  // Establish trusted desktop window identity before renderer loading begins.
  mainWindow = win
  setMainWindow(win)
  // Load the validated loopback dev URL or the local Express /desktop/ URL
  // so the renderer gets a proper HTTP origin that YouTube accepts for embedding.
  win.loadURL(validatedUrl)
}

function registerIpcHandlers(
  serverInfo: StartedServerInfo,
  isTrustedIpc: TrustedIpcEventGuard,
): void {
  registerGuardedIpcHandle(ipcMain, 'data:get-campaigns', isTrustedIpc, () => {
    return loadCampaigns() // LoadCampaignsResult
  })

  registerGuardedIpcHandle(
    ipcMain,
    'data:save-campaigns',
    isTrustedIpc,
    async (_event, campaigns: Campaign[]) => {
      const result = await saveCampaigns(campaigns)
      if (result.ok && Array.isArray(campaigns)) {
        acknowledgePersistedCampaigns(campaigns)
      }
      return result
    },
  )

  registerGuardedIpcHandle(ipcMain, 'server:get-info', isTrustedIpc, () => {
    return {
      port: serverInfo.port,
      localIP: serverInfo.advertisedHost,
      clients: getConnectedClients(),
    }
  })

  registerGuardedIpcOn(ipcMain, 'remote:state-update', isTrustedIpc, (_event, message) => {
    const validated = validateRemoteStateMessage(message)
    if (!validated.ok) {
      console.warn('[ipc] Rejected invalid remote:state-update payload:', validated.error)
      return
    }
    broadcastToClients(validated.value)
  })

  registerGuardedIpcOn(
    ipcMain,
    'remote:full-state',
    isTrustedIpc,
    (_event, state, broadcast = false) => {
      const broadcastFlag = validateRemoteBroadcastFlag(broadcast)
      if (broadcastFlag === null) {
        console.warn('[ipc] Rejected invalid remote:full-state broadcast flag')
        return
      }
      const validated = validateRemoteFullState(state)
      if (!validated.ok) {
        console.warn('[ipc] Rejected invalid remote:full-state payload:', validated.error)
        return
      }
      updateCachedState(validated.value)
      if (broadcastFlag) {
        broadcastToClients({
          type: 'full-state',
          payload: validated.value,
        })
      }
    },
  )

  registerGuardedIpcHandle(
    ipcMain,
    'audio:register-path',
    isTrustedIpc,
    (_event, filePath: string) => {
      const validated = validateLocalAudioPath(filePath)
      if (!validated.ok) {
        throw new Error(validated.reason)
      }
      const existing = audioTokenByPath.get(validated.filePath)
      if (existing) return existing
      const token = randomUUID()
      audioPathRegistry.set(token, validated.filePath)
      audioTokenByPath.set(validated.filePath, token)
      return token
    },
  )

  registerGuardedIpcHandle(
    ipcMain,
    'audio:get-lufs',
    isTrustedIpc,
    (_event, filePath: string, requestId: string) => {
      if (typeof filePath !== 'string' || filePath.length === 0) {
        return { ok: false, reason: 'Missing file path' }
      }
      if (typeof requestId !== 'string' || requestId.length === 0) {
        return { ok: false, reason: 'Missing request id' }
      }
      return getLufs(filePath, requestId)
    },
  )

  registerGuardedIpcOn(ipcMain, 'audio:cancel-lufs', isTrustedIpc, (_event, requestId: string) => {
    if (typeof requestId === 'string' && requestId.length > 0) {
      cancelLufsRequest(requestId)
    }
  })

  registerGuardedIpcHandle(
    ipcMain,
    'audio:probe-file',
    isTrustedIpc,
    (_event, filePath: string) => {
      if (typeof filePath !== 'string' || filePath.length === 0) {
        return { ok: false, reason: 'Missing file path' }
      }
      return probeAudioFile(filePath)
    },
  )

  registerGuardedIpcHandle(
    ipcMain,
    'audio:show-in-folder',
    isTrustedIpc,
    (_event, filePath: string): Promise<ShowAudioInFolderResult> => {
      return showAudioInFolder(filePath)
    },
  )

  registerGuardedIpcHandle(
    ipcMain,
    'audio:pick-files',
    isTrustedIpc,
    (_event, options?: PickAudioFilesOptions): Promise<string[] | null> => {
      return pickAudioFiles(options, mainWindow)
    },
  )

  registerGuardedIpcHandle(
    ipcMain,
    'audio:pick-folder',
    isTrustedIpc,
    (): Promise<PickAudioFolderResult | null> => {
      return pickAudioFolder(mainWindow)
    },
  )

  registerGuardedIpcHandle(ipcMain, 'app:get-version', isTrustedIpc, () => {
    return app.getVersion()
  })

  registerGuardedIpcHandle(
    ipcMain,
    'campaign:export',
    isTrustedIpc,
    async (_event, json: string, suggestedName: string): Promise<boolean> => {
      const validated = validateCampaignExportPayload(json)
      if (!validated.ok) {
        throw new Error(validated.error)
      }
      const safeSuggestedName = sanitizeExportFilename(suggestedName)
      const { canceled, filePath } = await dialog.showSaveDialog({
        defaultPath: safeSuggestedName,
        filters: [AMBORA_FILE_FILTER],
      })
      if (canceled || !filePath) return false
      writeFileSync(filePath, validated.json, 'utf-8')
      return true
    },
  )

  registerGuardedIpcHandle(
    ipcMain,
    'campaign:import',
    isTrustedIpc,
    async (): Promise<string | null> => {
      const { canceled, filePaths } = await dialog.showOpenDialog({
        filters: [AMBORA_FILE_FILTER],
        properties: ['openFile'],
      })
      if (canceled || filePaths.length === 0) return null
      return readBoundedImportFile(filePaths[0])
    },
  )

  registerGuardedIpcHandle(
    ipcMain,
    'campaign:get-collect-destination',
    isTrustedIpc,
    (_event, campaignId: string): string => {
      return getDefaultCollectMediaDestination(campaignId)
    },
  )

  registerGuardedIpcHandle(
    ipcMain,
    'campaign:pick-collect-destination',
    isTrustedIpc,
    async (
      _event,
      campaignId: string,
      campaignName: string,
    ): Promise<PickedCollectDestination | null> => {
      const validatedId = validateManagedCampaignId(campaignId)
      if (typeof campaignName !== 'string' || campaignName.length > 200) {
        throw new Error('Invalid campaign name')
      }
      const openOptions = {
        title: 'Choose Collect Media destination',
        properties: ['openDirectory', 'createDirectory'] as Array<
          'openDirectory' | 'createDirectory'
        >,
      }
      const { canceled, filePaths } =
        mainWindow && !mainWindow.isDestroyed()
          ? await dialog.showOpenDialog(mainWindow, openOptions)
          : await dialog.showOpenDialog(openOptions)
      if (canceled || filePaths.length === 0) return null

      const authorized = await prepareCustomCollectDestination(
        validatedId,
        campaignName,
        filePaths[0],
      )
      const destinationToken = rememberPendingCollectDestination(authorized)
      return {
        destinationToken,
        parentDir: authorized.parentDir,
        destinationPath: authorized.plannedDirPath,
      }
    },
  )

  registerGuardedIpcHandle(
    ipcMain,
    'campaign:collect-media',
    isTrustedIpc,
    (event, campaign: Campaign, requestId: string, options?: CollectCampaignMediaOptions) => {
      const validatedRequestId = validateCollectRequestId(requestId)
      if (!validatedRequestId) {
        throw new Error('Invalid collect-media request id')
      }
      let customDestination: AuthorizedCollectDestination | undefined
      if (options !== undefined) {
        if (typeof options !== 'object' || options === null || Array.isArray(options)) {
          throw new Error('Invalid collect-media options')
        }
        const optionKeys = Object.keys(options)
        if (optionKeys.some((key) => key !== 'destinationToken')) {
          throw new Error('Invalid collect-media options')
        }
        if (options.destinationToken !== undefined) {
          const validatedToken = validateCollectRequestId(options.destinationToken)
          if (!validatedToken) {
            throw new Error('Invalid collect-media destination token')
          }
          const record = pendingCollectDestinations.get(validatedToken)
          if (!record) {
            throw new Error('Collect destination expired — please choose the folder again')
          }
          pendingCollectDestinations.delete(validatedToken)
          customDestination = record
        }
      }
      return collectCampaignMedia(
        campaign,
        (progress: CollectMediaProgress) => {
          if (!event.sender.isDestroyed()) {
            event.sender.send('campaign:collect-media-progress', {
              requestId: validatedRequestId,
              progress,
            })
          }
        },
        undefined,
        customDestination ? { customDestination } : undefined,
      )
    },
  )

  registerGuardedIpcHandle(
    ipcMain,
    'campaign:export-archive',
    isTrustedIpc,
    async (
      event,
      campaign: Campaign,
      options: ExportCampaignArchiveOptions | undefined,
      requestId: string,
    ): Promise<ExportCampaignArchiveResult> => {
      const validatedRequestId = validateCollectRequestId(requestId)
      if (!validatedRequestId) {
        throw new Error('Invalid archive export request id')
      }
      if (
        options !== undefined &&
        (typeof options !== 'object' ||
          options === null ||
          Array.isArray(options) ||
          (options.allowIncomplete !== undefined && typeof options.allowIncomplete !== 'boolean'))
      ) {
        throw new Error('Invalid archive export options')
      }
      const allowIncomplete = options?.allowIncomplete === true
      const sendProgress = (progress: CampaignArchiveProgress): void => {
        if (!event.sender.isDestroyed()) {
          event.sender.send('campaign:archive-progress', {
            requestId: validatedRequestId,
            progress,
          })
        }
      }

      const preflight = await preflightCompleteCampaignExport(campaign, sendProgress)
      if (preflight.missingFiles.length > 0 && !allowIncomplete) {
        return {
          ok: false,
          complete: false,
          exportedAssets: 0,
          deduplicatedReferences: preflight.deduplicatedReferences,
          totalAssetBytes: 0,
          missingFiles: preflight.missingFiles,
          error: `${String(preflight.missingFiles.length)} audio file${preflight.missingFiles.length === 1 ? '' : 's'} could not be read`,
        }
      }

      const appVersion = app.getVersion()
      const limitCheck = validatePreparedExportArchive(campaign, preflight, appVersion, {
        allowIncomplete,
      })
      if (!limitCheck.ok) {
        return {
          ok: false,
          complete: false,
          exportedAssets: 0,
          deduplicatedReferences: preflight.deduplicatedReferences,
          totalAssetBytes: 0,
          missingFiles: preflight.missingFiles,
          error: limitCheck.error,
        }
      }

      const safeSuggestedName = sanitizeArchiveFilename(campaign.name)
      const { canceled, filePath } = await dialog.showSaveDialog({
        defaultPath: safeSuggestedName,
        filters: [AMBORA_ARCHIVE_FILE_FILTER],
      })
      if (canceled || !filePath) {
        return {
          ok: false,
          canceled: true,
          complete: preflight.missingFiles.length === 0,
          exportedAssets: 0,
          deduplicatedReferences: preflight.deduplicatedReferences,
          totalAssetBytes: 0,
          missingFiles: preflight.missingFiles,
        }
      }

      return exportCompleteCampaignArchive(
        campaign,
        filePath,
        appVersion,
        { allowIncomplete },
        sendProgress,
        preflight,
      )
    },
  )

  registerGuardedIpcHandle(
    ipcMain,
    'campaign:inspect-import',
    isTrustedIpc,
    async (): Promise<InspectedCampaignImport | null> => {
      const { canceled, filePaths } = await dialog.showOpenDialog({
        filters: AMBORA_IMPORT_FILE_FILTERS,
        properties: ['openFile'],
      })
      if (canceled || filePaths.length === 0) return null
      const selectedPath = filePaths[0]
      const fileName = basename(selectedPath)

      const leading = await readFileLeadingBytes(selectedPath, 4)
      if (isZipMagic(leading)) {
        const inspected = await inspectCampaignArchive(selectedPath)
        if (!inspected.ok) {
          throw new Error(inspected.error)
        }
        const importToken = rememberPendingArchiveImport(selectedPath)
        return {
          kind: 'archive',
          fileName,
          importToken,
          summary: inspected.summary,
          previewCampaign: inspected.previewCampaign,
          warnings: inspected.warnings,
        }
      }

      const rawJson = readBoundedImportFile(selectedPath)
      return {
        kind: 'config',
        fileName,
        rawJson,
      }
    },
  )

  registerGuardedIpcHandle(
    ipcMain,
    'campaign:import-archive',
    isTrustedIpc,
    async (event, importToken: string, requestId: string): Promise<ImportCampaignArchiveResult> => {
      const validatedRequestId = validateCollectRequestId(requestId)
      if (!validatedRequestId) {
        throw new Error('Invalid archive import request id')
      }
      const validatedToken = validateCollectRequestId(importToken)
      if (!validatedToken) {
        throw new Error('Invalid archive import token')
      }
      const archivePath = pendingArchiveImports.get(validatedToken)
      if (!archivePath) {
        throw new Error('Import session expired — please select the archive again')
      }
      pendingArchiveImports.delete(validatedToken)

      const internalResult = await importCompleteCampaignArchive(
        archivePath,
        (progress: CampaignArchiveProgress) => {
          if (!event.sender.isDestroyed()) {
            event.sender.send('campaign:archive-progress', {
              requestId: validatedRequestId,
              progress,
            })
          }
        },
      )
      const { ownedRestoreDir, ...publicResult } = internalResult
      if (publicResult.ok && ownedRestoreDir) {
        const restoreToken = rememberPendingArchiveRestore(ownedRestoreDir)
        return { ...publicResult, restoreToken }
      }
      return publicResult
    },
  )

  registerGuardedIpcHandle(
    ipcMain,
    'campaign:discard-restored-archive',
    isTrustedIpc,
    async (_event, restoreToken: string): Promise<boolean> => {
      const validatedToken = validateCollectRequestId(restoreToken)
      if (!validatedToken) {
        throw new Error('Invalid archive restore token')
      }
      const record = pendingArchiveRestores.get(validatedToken)
      if (!record) return false
      pendingArchiveRestores.delete(validatedToken)
      const cleanup = await discardUnregisteredRestoreDir(record)
      return cleanup.cleaned
    },
  )

  registerGuardedIpcHandle(
    ipcMain,
    'campaign:pick-folder',
    isTrustedIpc,
    async (_event, defaultPath?: string): Promise<string | null> => {
      let safeDefaultPath: string | undefined
      if (
        typeof defaultPath === 'string' &&
        defaultPath.trim().length > 0 &&
        defaultPath.length <= 4096 &&
        // eslint-disable-next-line no-control-regex
        !/[\x00-\x1f]/.test(defaultPath)
      ) {
        try {
          if (existsSync(defaultPath) && statSync(defaultPath).isDirectory()) {
            safeDefaultPath = defaultPath
          }
        } catch {
          safeDefaultPath = undefined
        }
      }
      const { canceled, filePaths } = await dialog.showOpenDialog({
        ...(safeDefaultPath ? { defaultPath: safeDefaultPath } : {}),
        properties: ['openDirectory'],
      })
      if (canceled || filePaths.length === 0) return null
      return filePaths[0]
    },
  )

  registerGuardedIpcHandle(
    ipcMain,
    'campaign:check-audio-paths',
    isTrustedIpc,
    (_event, paths: string[]): Promise<Record<string, AudioPathCheckEntry>> => {
      return checkLocalAudioPaths(paths)
    },
  )

  registerGuardedIpcHandle(
    ipcMain,
    'youtube:get-title',
    isTrustedIpc,
    (_event, videoUrl: string) => {
      return fetchYouTubeTitle(videoUrl)
    },
  )
}

function reportFatalStartupError(error: unknown): void {
  const { appName } = resolveRuntimeIdentity({ isPackaged: app.isPackaged })
  console.error(`[startup] ${appName} could not start:`, error)

  const { defaultPort, portAttempts } = resolveServerConfig()
  const lastPort = defaultPort + portAttempts - 1
  const detail = error instanceof Error ? error.message : String(error)
  const message =
    (error as NodeJS.ErrnoException | null)?.code === 'EADDRINUSE'
      ? `${appName} needs a local port to serve its own window and the browser remote, ` +
        `but every port from ${defaultPort} to ${lastPort} is already taken.\n\n` +
        `A development server or another instance is the usual cause. Quit whatever is holding those ` +
        `ports and open ${appName} again.`
      : `${appName}'s local server did not start, so there is nothing for the app to load.` +
        `\n\n${detail}`

  dialog.showErrorBox(`${appName} could not start`, message)
  app.quit()
}

// Runs once Electron has finished initialization and is ready to create
// browser windows. Some APIs can only be used after that point.
async function startup(): Promise<void> {
  const identity = resolveRuntimeIdentity({
    isPackaged: app.isPackaged,
    version: app.getVersion(),
  })

  // Set explicit Windows AppUserModelID: matches electron-builder.yml appId in
  // packaged production (`io.github.endimion75.ambora`) and uses a separate
  // development ID (`io.github.endimion75.ambora.dev`) when unpackaged.
  if (process.platform === 'win32') {
    app.setAppUserModelId(identity.appUserModelId)
  }

  // Default open or close DevTools by F12 in development
  // and ignore CommandOrControl + R in production.
  // see https://github.com/alex8088/electron-toolkit/tree/master/packages/utils
  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window)
  })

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
  const navPolicy: DesktopNavigationPolicy = {
    trustedOrigin: rendererTarget.origin,
    isPackaged: !is.dev,
  }

  // Register custom protocol and session permission/display-media handlers
  // before creating any BrowserWindow so every renderer request is governed by
  // the authoritative desktop origin policy from initial load.
  protocol.handle(
    'local-audio',
    createLocalAudioProtocolHandler({
      trustedOrigin: rendererTarget.origin,
      resolveFilePath: (token) => audioPathRegistry.get(token),
    }),
  )

  const isTrustedIpc = createTrustedIpcEventGuard({
    policy: navPolicy,
    getMainWindow: () => mainWindow,
  })

  registerSessionSecurityHandlers(session.defaultSession, {
    policy: navPolicy,
    getMainWindow: () => mainWindow,
    getSources: () => desktopCapturer.getSources({ types: ['screen'] }),
  })

  registerIpcHandlers(serverInfo, isTrustedIpc)

  openMainWindow(rendererTarget.url, navPolicy)
  initAutoUpdate(() => mainWindow, isTrustedIpc)

  app.on('activate', function () {
    // On macOS it's common to re-create a window in the app when the
    // dock icon is clicked and there are no other windows open.
    if (BrowserWindow.getAllWindows().length === 0) {
      openMainWindow(rendererTarget.url, navPolicy)
    }
  })
}

// Configure isolated runtime profile synchronously before Electron becomes ready
// and before any custom protocol, session, or persistence access can occur.
// Fail closed if profile isolation cannot be guaranteed so neither original
// upstream Ambora nor sibling dev/prod profiles can ever be touched.
let profileConfigured = false
try {
  configureRuntimeProfile()
  profileConfigured = true
} catch (error) {
  console.error('[profile] Fatal: refusing to start without isolated runtime profile:', error)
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
    const saveResult = flushSave()
    if (!saveResult.ok) {
      console.error('[shutdown] Final campaign save failed during quit:', saveResult.error)
      dialog.showErrorBox(
        'Failed to save campaigns',
        saveResult.error ??
          'Your latest campaign changes could not be written to disk before Ambora exited.',
      )
    }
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
