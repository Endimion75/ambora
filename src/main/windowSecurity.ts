import type {
  BrowserWindow,
  DesktopCapturerSource,
  DisplayMediaRequestHandlerHandlerRequest,
  Event as ElectronEvent,
  IpcMain,
  IpcMainEvent,
  IpcMainInvokeEvent,
  MediaAccessPermissionRequest,
  PermissionCheckHandlerHandlerDetails,
  PermissionRequest,
  Session,
  Streams,
  WebContents,
  WebContentsWillNavigateEventParams,
  WebContentsWillRedirectEventParams,
  WebFrameMain,
} from 'electron'

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]'])

export interface DesktopNavigationPolicy {
  trustedOrigin: string
  isPackaged: boolean
}

export interface DesktopSecurityOptions {
  policy: DesktopNavigationPolicy
  getMainWindow: () => BrowserWindow | null
  platform?: NodeJS.Platform
  getSources?: () => Promise<DesktopCapturerSource[]>
}

/**
 * Parse a strict HTTP origin string (with optional bare trailing slash, as
 * Electron/Chromium may serialize origins with or without `/`). Rejects
 * non-http schemes, credentials, opaque origins, paths, queries, and hashes.
 */
export function parseStrictHttpOrigin(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string' || raw.length === 0) return null
  try {
    const parsed = new URL(raw)
    if (parsed.protocol !== 'http:') return null
    if (parsed.username !== '' || parsed.password !== '') return null
    if (parsed.origin === 'null') return null
    if (parsed.pathname !== '/' || parsed.search !== '' || parsed.hash !== '') return null
    return parsed.origin
  } catch {
    return null
  }
}

/**
 * Validate that the configured trusted desktop origin is a loopback HTTP origin.
 */
function assertTrustedLoopbackOrigin(rawOrigin: string): string {
  const origin = parseStrictHttpOrigin(rawOrigin)
  if (!origin || origin !== rawOrigin) {
    throw new Error(`Invalid trusted desktop origin: "${rawOrigin}"`)
  }
  const parsed = new URL(origin)
  if (!LOOPBACK_HOSTS.has(parsed.hostname)) {
    throw new Error(`Refusing non-loopback trusted desktop origin: "${rawOrigin}"`)
  }
  return origin
}

/**
 * Validate whether a navigation target URL is allowed for the main desktop
 * BrowserWindow frame.
 *
 * Requires HTTP, exact trusted origin, and no embedded credentials. In packaged
 * builds, restricts document routes to `/desktop` or `/desktop/...` so the
 * desktop window (which carries the preload bridge) cannot navigate to the
 * phone remote served at `/` on the same origin.
 */
export function isAllowedDesktopNavigationUrl(
  rawUrl: string,
  policy: DesktopNavigationPolicy,
): boolean {
  if (typeof rawUrl !== 'string' || rawUrl.length === 0) return false
  const trustedOrigin = assertTrustedLoopbackOrigin(policy.trustedOrigin)

  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    return false
  }

  if (parsed.protocol !== 'http:') return false
  if (parsed.username !== '' || parsed.password !== '') return false
  if (parsed.origin !== trustedOrigin) return false

  if (policy.isPackaged) {
    return parsed.pathname === '/desktop' || parsed.pathname.startsWith('/desktop/')
  }

  return true
}

/**
 * Independently validate programmatic `BrowserWindow.loadURL()` targets, since
 * Electron's `will-navigate` event does not fire for programmatic loads.
 */
export function assertAllowedProgrammaticLoadUrl(
  rawUrl: string,
  policy: DesktopNavigationPolicy,
): string {
  if (!isAllowedDesktopNavigationUrl(rawUrl, policy)) {
    throw new Error('Refusing programmatic loadURL to untrusted desktop destination')
  }
  return rawUrl
}

/**
 * Attach popup, webview, navigation, and main-frame redirect guards to the
 * desktop BrowserWindow before `loadURL()` is invoked.
 */
export function attachWindowSecurityGuards(
  win: Pick<BrowserWindow, 'webContents'>,
  policy: DesktopNavigationPolicy,
): void {
  assertTrustedLoopbackOrigin(policy.trustedOrigin)

  // Option A: deny all popup / new-window requests without invoking shell.openExternal.
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))

  // Defense-in-depth alongside explicit `webviewTag: false` in webPreferences.
  win.webContents.on('will-attach-webview', (event: ElectronEvent) => {
    event.preventDefault()
  })

  // Restrict main-frame navigations (e.g. script redirects, accidental file drops).
  win.webContents.on(
    'will-navigate',
    (details: ElectronEvent<WebContentsWillNavigateEventParams>) => {
      if (!isAllowedDesktopNavigationUrl(details.url, policy)) {
        details.preventDefault()
      }
    },
  )

  // Restrict main-frame server/client redirects while preserving subframe
  // redirects (required by embedded YouTube iframes).
  win.webContents.on(
    'will-redirect',
    (details: ElectronEvent<WebContentsWillRedirectEventParams>) => {
      if (!details.isMainFrame) return
      if (!isAllowedDesktopNavigationUrl(details.url, policy)) {
        details.preventDefault()
      }
    },
  )
}

function getTrustedDesktopWebContents(
  getMainWindow: () => BrowserWindow | null,
): WebContents | null {
  try {
    const win = getMainWindow()
    if (!win || win.isDestroyed()) return null
    const wc = win.webContents
    if (!wc || wc.isDestroyed()) return null
    return wc
  } catch {
    return null
  }
}

function getValidatedTrustedMainFrame(
  frame: WebFrameMain | null | undefined,
  getMainWindow: () => BrowserWindow | null,
): WebFrameMain | null {
  const wc = getTrustedDesktopWebContents(getMainWindow)
  if (!wc) return null

  const mainFrame = wc.mainFrame
  if (!mainFrame || mainFrame.isDestroyed()) return null

  if (!frame) return null
  if (frame.isDestroyed()) return null
  if (frame.detached === true) return null
  if (frame !== mainFrame) return null

  return mainFrame
}

/**
 * Create a default-deny `session.setPermissionCheckHandler` callback with a
 * tightly scoped Windows-only `display-capture` exception for YouTube AGC.
 */
export function createPermissionCheckHandler(
  options: Pick<DesktopSecurityOptions, 'policy' | 'getMainWindow' | 'platform'>,
): (
  webContents: WebContents | null,
  permission: string,
  requestingOrigin: string,
  details: PermissionCheckHandlerHandlerDetails,
) => boolean {
  const trustedOrigin = assertTrustedLoopbackOrigin(options.policy.trustedOrigin)
  const platform = options.platform ?? process.platform

  return (webContents, permission, requestingOrigin, details): boolean => {
    if (permission !== 'display-capture') return false
    if (platform !== 'win32') return false

    const trustedWc = getTrustedDesktopWebContents(options.getMainWindow)
    if (!webContents || !trustedWc || webContents !== trustedWc) return false

    if (!details || typeof details !== 'object') return false
    if (details.isMainFrame !== true) return false
    if (details.embeddingOrigin !== undefined && details.embeddingOrigin !== '') return false

    const parsedRequestingOrigin = parseStrictHttpOrigin(requestingOrigin)
    if (!parsedRequestingOrigin || parsedRequestingOrigin !== trustedOrigin) return false

    if (details.securityOrigin !== undefined) {
      const parsedSecurityOrigin = parseStrictHttpOrigin(details.securityOrigin)
      if (!parsedSecurityOrigin || parsedSecurityOrigin !== trustedOrigin) return false
    }

    if (details.requestingUrl !== undefined) {
      if (!isAllowedDesktopNavigationUrl(details.requestingUrl, options.policy)) return false
    }

    return true
  }
}

/**
 * Create a default-deny `session.setPermissionRequestHandler` callback with a
 * tightly scoped Windows-only `display-capture` exception for YouTube AGC.
 */
export function createPermissionRequestHandler(
  options: Pick<DesktopSecurityOptions, 'policy' | 'getMainWindow' | 'platform'>,
): (
  webContents: WebContents,
  permission: string,
  callback: (permissionGranted: boolean) => void,
  details: PermissionRequest | MediaAccessPermissionRequest,
) => void {
  const trustedOrigin = assertTrustedLoopbackOrigin(options.policy.trustedOrigin)
  const platform = options.platform ?? process.platform

  return (webContents, permission, callback, details): void => {
    if (permission !== 'display-capture' || platform !== 'win32') {
      callback(false)
      return
    }

    const trustedWc = getTrustedDesktopWebContents(options.getMainWindow)
    if (!webContents || !trustedWc || webContents !== trustedWc) {
      callback(false)
      return
    }

    if (!details || typeof details !== 'object') {
      callback(false)
      return
    }
    if (details.isMainFrame !== true) {
      callback(false)
      return
    }

    // Never infer requesting-frame trust from webContents.getURL(); validate the
    // documented requestingUrl and optional securityOrigin fields supplied for
    // the request.
    if (typeof details.requestingUrl !== 'string' || details.requestingUrl.length === 0) {
      callback(false)
      return
    }
    if (!isAllowedDesktopNavigationUrl(details.requestingUrl, options.policy)) {
      callback(false)
      return
    }

    const mediaDetails = details as Partial<MediaAccessPermissionRequest>
    const securityOriginRaw = 'securityOrigin' in details ? mediaDetails.securityOrigin : undefined
    if (securityOriginRaw !== undefined) {
      const parsedSecurityOrigin = parseStrictHttpOrigin(securityOriginRaw)
      if (!parsedSecurityOrigin || parsedSecurityOrigin !== trustedOrigin) {
        callback(false)
        return
      }
    }

    callback(true)
  }
}

/**
 * Create a hardened `session.setDisplayMediaRequestHandler` callback for
 * Windows YouTube AGC loopback capture.
 */
export function createDisplayMediaRequestHandler(
  options: Required<Pick<DesktopSecurityOptions, 'policy' | 'getMainWindow' | 'getSources'>> &
    Pick<DesktopSecurityOptions, 'platform'>,
): (
  request: DisplayMediaRequestHandlerHandlerRequest,
  callback: (streams: Streams | null) => void,
) => Promise<void> {
  const trustedOrigin = assertTrustedLoopbackOrigin(options.policy.trustedOrigin)
  const platform = options.platform ?? process.platform

  return async (request, callback): Promise<void> => {
    let responded = false
    const respondOnce = (streams: Streams | null): void => {
      if (responded) return
      responded = true
      try {
        callback(streams)
      } catch (error) {
        console.warn(
          '[display-media] callback failed (frame likely destroyed):',
          error instanceof Error ? error.message : String(error),
        )
      }
    }

    const isValidLiveRequest = (): boolean => {
      if (platform !== 'win32') return false
      if (!request || typeof request !== 'object') return false

      const mainFrame = getValidatedTrustedMainFrame(request.frame, options.getMainWindow)
      if (!mainFrame) return false

      const parsedSecurityOrigin = parseStrictHttpOrigin(request.securityOrigin)
      if (!parsedSecurityOrigin || parsedSecurityOrigin !== trustedOrigin) return false

      // Require valid live frame origin and URL both before and after async
      // source enumeration so destroyed/blank/navigated frames fail closed.
      const parsedFrameOrigin = parseStrictHttpOrigin(mainFrame.origin)
      if (!parsedFrameOrigin || parsedFrameOrigin !== trustedOrigin) return false
      if (!isAllowedDesktopNavigationUrl(mainFrame.url, options.policy)) return false

      if (request.videoRequested !== true || request.audioRequested !== true) return false

      return true
    }

    try {
      if (!isValidLiveRequest()) {
        respondOnce(null)
        return
      }

      let sources: DesktopCapturerSource[]
      try {
        sources = await options.getSources()
      } catch (error) {
        console.error('[display-media] could not enumerate screen sources:', error)
        respondOnce(null)
        return
      }

      if (!isValidLiveRequest() || sources.length === 0) {
        respondOnce(null)
        return
      }

      respondOnce({ video: sources[0], audio: 'loopback' })
    } catch (error) {
      console.warn(
        '[display-media] unexpected validation error; denying capture:',
        error instanceof Error ? error.message : String(error),
      )
      respondOnce(null)
    }
  }
}

/**
 * Configure session-level permission and Windows display-media handlers before
 * creating any BrowserWindow.
 */
export function registerSessionSecurityHandlers(
  targetSession: Pick<
    Session,
    'setPermissionCheckHandler' | 'setPermissionRequestHandler' | 'setDisplayMediaRequestHandler'
  >,
  options: Required<Pick<DesktopSecurityOptions, 'policy' | 'getMainWindow' | 'getSources'>> &
    Pick<DesktopSecurityOptions, 'platform'>,
): void {
  const platform = options.platform ?? process.platform

  targetSession.setPermissionCheckHandler(
    createPermissionCheckHandler({
      policy: options.policy,
      getMainWindow: options.getMainWindow,
      platform,
    }),
  )

  targetSession.setPermissionRequestHandler(
    createPermissionRequestHandler({
      policy: options.policy,
      getMainWindow: options.getMainWindow,
      platform,
    }),
  )

  // System-audio capture backs the YouTube AGC, and Electron supports
  // `audio: 'loopback'` on Windows only. Registering this handler anywhere else
  // would let the renderer trigger an OS screen-recording prompt for a capture
  // that can never return an audio track. With no handler registered on non-win32,
  // Electron denies getDisplayMedia outright.
  if (platform === 'win32') {
    const displayMediaHandler = createDisplayMediaRequestHandler({
      policy: options.policy,
      getMainWindow: options.getMainWindow,
      getSources: options.getSources,
      platform,
    })
    targetSession.setDisplayMediaRequestHandler((request, callback) => {
      void displayMediaHandler(request, callback)
    })
  }
}

export type TrustedIpcEventGuard = (event: IpcMainEvent | IpcMainInvokeEvent) => boolean

/**
 * Create a reusable IPC sender/frame validator backed by the desktop window
 * security policy. Requires the current trusted desktop WebContents, a live
 * non-detached `senderFrame` identical to the desktop main frame, and exact
 * origin + desktop route compliance. Fails closed on any Electron object-access
 * exception.
 */
export function createTrustedIpcEventGuard(
  options: Pick<DesktopSecurityOptions, 'policy' | 'getMainWindow'>,
): TrustedIpcEventGuard {
  const trustedOrigin = assertTrustedLoopbackOrigin(options.policy.trustedOrigin)

  return (event): boolean => {
    try {
      if (!event || typeof event !== 'object') return false
      const trustedWc = getTrustedDesktopWebContents(options.getMainWindow)
      if (!trustedWc || event.sender !== trustedWc) return false

      const mainFrame = getValidatedTrustedMainFrame(event.senderFrame, options.getMainWindow)
      if (!mainFrame) return false

      const parsedOrigin = parseStrictHttpOrigin(mainFrame.origin)
      if (!parsedOrigin || parsedOrigin !== trustedOrigin) return false
      if (!isAllowedDesktopNavigationUrl(mainFrame.url, options.policy)) return false

      return true
    } catch {
      return false
    }
  }
}

/**
 * Register an `ipcMain.handle` handler guarded by `isTrustedIpc`. Unauthorized
 * invoke calls reject safely without running the underlying handler.
 */
export function registerGuardedIpcHandle<TArgs extends unknown[], TResult>(
  targetIpcMain: Pick<IpcMain, 'handle'>,
  channel: string,
  isTrustedIpc: TrustedIpcEventGuard,
  handler: (event: IpcMainInvokeEvent, ...args: TArgs) => TResult,
): void {
  targetIpcMain.handle(channel, (event: IpcMainInvokeEvent, ...args: unknown[]) => {
    if (!isTrustedIpc(event)) {
      throw new Error(`Unauthorized IPC invoke on channel "${channel}"`)
    }
    return handler(event, ...(args as TArgs))
  })
}

/**
 * Register an `ipcMain.on` listener guarded by `isTrustedIpc`. Unauthorized
 * event messages are ignored silently without side effects.
 */
export function registerGuardedIpcOn<TArgs extends unknown[]>(
  targetIpcMain: Pick<IpcMain, 'on'>,
  channel: string,
  isTrustedIpc: TrustedIpcEventGuard,
  listener: (event: IpcMainEvent, ...args: TArgs) => void,
): void {
  targetIpcMain.on(channel, (event: IpcMainEvent, ...args: unknown[]) => {
    if (!isTrustedIpc(event)) return
    listener(event, ...(args as TArgs))
  })
}
