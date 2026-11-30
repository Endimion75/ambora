import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  BrowserWindow,
  DesktopCapturerSource,
  DisplayMediaRequestHandlerHandlerRequest,
  MediaAccessPermissionRequest,
  PermissionCheckHandlerHandlerDetails,
  Streams,
  WebContents,
  WebFrameMain,
} from 'electron'
import {
  assertAllowedProgrammaticLoadUrl,
  attachWindowSecurityGuards,
  createDisplayMediaRequestHandler,
  createPermissionCheckHandler,
  createPermissionRequestHandler,
  isAllowedDesktopNavigationUrl,
  registerSessionSecurityHandlers,
  type DesktopNavigationPolicy,
} from '../../src/main/windowSecurity'

const DEV_POLICY: DesktopNavigationPolicy = {
  trustedOrigin: 'http://127.0.0.1:5173',
  isPackaged: false,
}

const PROD_POLICY: DesktopNavigationPolicy = {
  trustedOrigin: 'http://localhost:3000',
  isPackaged: true,
}

function makeMockFrame(overrides: Partial<WebFrameMain> = {}): WebFrameMain {
  const frame = {
    isDestroyed: vi.fn(() => false),
    detached: false,
    origin: DEV_POLICY.trustedOrigin,
    url: `${DEV_POLICY.trustedOrigin}/`,
    parent: null,
    top: null as WebFrameMain | null,
    ...overrides,
  }
  if (!('top' in overrides)) {
    frame.top = frame as unknown as WebFrameMain
  }
  return frame as unknown as WebFrameMain
}

function makeMockWindow(mainFrame = makeMockFrame()): {
  win: BrowserWindow
  wc: WebContents
  mainFrame: WebFrameMain
  listeners: Map<string, Array<(...args: unknown[]) => void>>
  windowOpenHandler: { current: ((details: { url: string }) => { action: string }) | null }
} {
  const listeners = new Map<string, Array<(...args: unknown[]) => void>>()
  const windowOpenHandler: { current: ((details: { url: string }) => { action: string }) | null } =
    {
      current: null,
    }

  const wc = {
    isDestroyed: vi.fn(() => false),
    mainFrame,
    getURL: vi.fn(() => 'http://127.0.0.1:5173/'),
    setWindowOpenHandler: vi.fn((fn: (details: { url: string }) => { action: string }) => {
      windowOpenHandler.current = fn
    }),
    on: vi.fn((event: string, fn: (...args: unknown[]) => void) => {
      const list = listeners.get(event) ?? []
      list.push(fn)
      listeners.set(event, list)
    }),
  } as unknown as WebContents

  const win = {
    isDestroyed: vi.fn(() => false),
    webContents: wc,
  } as unknown as BrowserWindow

  return { win, wc, mainFrame, listeners, windowOpenHandler }
}

describe('desktop navigation URL and programmatic loadURL validation', () => {
  it('allows exact loopback dev URLs and packaged /desktop routes', () => {
    expect(isAllowedDesktopNavigationUrl('http://127.0.0.1:5173/', DEV_POLICY)).toBe(true)
    expect(
      isAllowedDesktopNavigationUrl('http://127.0.0.1:5173/index.html?t=123', DEV_POLICY),
    ).toBe(true)
    expect(isAllowedDesktopNavigationUrl('http://localhost:3000/desktop', PROD_POLICY)).toBe(true)
    expect(isAllowedDesktopNavigationUrl('http://localhost:3000/desktop/', PROD_POLICY)).toBe(true)
    expect(
      isAllowedDesktopNavigationUrl('http://localhost:3000/desktop/index.html', PROD_POLICY),
    ).toBe(true)
    expect(assertAllowedProgrammaticLoadUrl('http://localhost:3000/desktop/', PROD_POLICY)).toBe(
      'http://localhost:3000/desktop/',
    )
  })

  it('rejects malformed URLs, unexpected schemes, embedded credentials, wrong origins, and packaged non-desktop routes', () => {
    const disallowedDev = [
      '',
      'not-a-url',
      'https://127.0.0.1:5173/',
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      'file:///C:/Windows/win.ini',
      'javascript:alert(1)',
      'data:text/html,<h1>hi</h1>',
      'ms-msdt:/id',
      'about:blank',
      'http://user:pass@127.0.0.1:5173/',
      'http://127.0.0.1:5174/',
      'http://localhost:5173/',
      'http://192.168.1.10:5173/',
    ]
    for (const url of disallowedDev) {
      expect(isAllowedDesktopNavigationUrl(url, DEV_POLICY)).toBe(false)
      expect(() => assertAllowedProgrammaticLoadUrl(url, DEV_POLICY)).toThrow()
    }

    const disallowedProd = [
      'http://localhost:3000/',
      'http://localhost:3000/remote.js',
      'http://localhost:3000/desktop2/',
      'http://localhost:3000/desktop/../',
      'http://localhost:3001/desktop/',
      'http://127.0.0.1:3000/desktop/',
      'https://localhost:3000/desktop/',
      'http://user:pass@localhost:3000/desktop/',
    ]
    for (const url of disallowedProd) {
      expect(isAllowedDesktopNavigationUrl(url, PROD_POLICY)).toBe(false)
      expect(() => assertAllowedProgrammaticLoadUrl(url, PROD_POLICY)).toThrow()
    }
  })

  it('refuses non-loopback or non-http trustedOrigin configuration', () => {
    expect(() =>
      isAllowedDesktopNavigationUrl('https://evil.example/', {
        trustedOrigin: 'https://evil.example',
        isPackaged: false,
      }),
    ).toThrow()
  })
})

describe('attachWindowSecurityGuards', () => {
  it('denies all popup requests via setWindowOpenHandler without launching OS handlers', () => {
    const { win, windowOpenHandler } = makeMockWindow()
    attachWindowSecurityGuards(win, DEV_POLICY)

    expect(windowOpenHandler.current).not.toBeNull()
    for (const url of [
      'https://www.youtube.com/watch?v=abc',
      'file:///C:/Windows/System32/calc.exe',
      'ms-msdt:/id',
      'http://127.0.0.1:5173/',
    ]) {
      expect(windowOpenHandler.current!({ url })).toEqual({ action: 'deny' })
    }
  })

  it('unconditionally blocks will-attach-webview', () => {
    const { win, listeners } = makeMockWindow()
    attachWindowSecurityGuards(win, DEV_POLICY)

    const preventDefault = vi.fn()
    const handlers = listeners.get('will-attach-webview') ?? []
    expect(handlers).toHaveLength(1)
    handlers[0]({ preventDefault })
    expect(preventDefault).toHaveBeenCalledOnce()
  })

  it('blocks untrusted will-navigate targets while allowing same-origin desktop reloads', () => {
    const { win, listeners } = makeMockWindow()
    attachWindowSecurityGuards(win, PROD_POLICY)

    const handler = (listeners.get('will-navigate') ?? [])[0]
    expect(handler).toBeDefined()

    const allowedPrevent = vi.fn()
    handler({ url: 'http://localhost:3000/desktop/', preventDefault: allowedPrevent })
    expect(allowedPrevent).not.toHaveBeenCalled()

    for (const badUrl of [
      'https://evil.example',
      'file:///C:/music.mp3',
      'http://localhost:3000/',
    ]) {
      const preventDefault = vi.fn()
      handler({ url: badUrl, preventDefault })
      expect(preventDefault).toHaveBeenCalledOnce()
    }
  })

  it('restricts main-frame will-redirect while preserving YouTube subframe redirects', () => {
    const { win, listeners } = makeMockWindow()
    attachWindowSecurityGuards(win, DEV_POLICY)

    const handler = (listeners.get('will-redirect') ?? [])[0]
    expect(handler).toBeDefined()

    // Subframe redirect (e.g., YouTube embed 302) must NOT be blocked
    const subframePrevent = vi.fn()
    handler({
      url: 'https://www.youtube.com/embed/dQw4w9WgXcQ',
      isMainFrame: false,
      preventDefault: subframePrevent,
    })
    expect(subframePrevent).not.toHaveBeenCalled()

    // Main-frame redirect to trusted origin allowed
    const trustedMainPrevent = vi.fn()
    handler({
      url: 'http://127.0.0.1:5173/index.html',
      isMainFrame: true,
      preventDefault: trustedMainPrevent,
    })
    expect(trustedMainPrevent).not.toHaveBeenCalled()

    // Main-frame redirect to foreign origin blocked
    const foreignMainPrevent = vi.fn()
    handler({
      url: 'https://evil.example/phish',
      isMainFrame: true,
      preventDefault: foreignMainPrevent,
    })
    expect(foreignMainPrevent).toHaveBeenCalledOnce()
  })
})

describe('session permission check and request handlers', () => {
  it('default-denies all non-display-capture permissions even for trusted Windows main frame', () => {
    const { win, wc } = makeMockWindow()
    const check = createPermissionCheckHandler({
      policy: DEV_POLICY,
      getMainWindow: () => win,
      platform: 'win32',
    })
    const request = createPermissionRequestHandler({
      policy: DEV_POLICY,
      getMainWindow: () => win,
      platform: 'win32',
    })

    const deniedPermissions = [
      'media',
      'geolocation',
      'notifications',
      'clipboard-read',
      'clipboard-sanitized-write',
      'openExternal',
      'fullscreen',
      'midi',
      'hid',
      'usb',
      'serial',
      'local-network-access',
      'loopback-network',
      'mediaKeySystem',
    ]

    for (const perm of deniedPermissions) {
      expect(
        check(wc, perm, DEV_POLICY.trustedOrigin, {
          isMainFrame: true,
          securityOrigin: DEV_POLICY.trustedOrigin,
          requestingUrl: `${DEV_POLICY.trustedOrigin}/`,
        } as PermissionCheckHandlerHandlerDetails),
      ).toBe(false)

      const cb = vi.fn()
      request(wc, perm, cb, {
        isMainFrame: true,
        requestingUrl: `${DEV_POLICY.trustedOrigin}/`,
        securityOrigin: DEV_POLICY.trustedOrigin,
      } as MediaAccessPermissionRequest)
      expect(cb).toHaveBeenCalledWith(false)
    }
  })

  it('allows Windows display-capture only for trusted desktop WebContents, main frame, and exact origin', () => {
    const { win, wc } = makeMockWindow()
    const check = createPermissionCheckHandler({
      policy: PROD_POLICY,
      getMainWindow: () => win,
      platform: 'win32',
    })
    const request = createPermissionRequestHandler({
      policy: PROD_POLICY,
      getMainWindow: () => win,
      platform: 'win32',
    })

    // Exact origin (with or without trailing slash) succeeds
    expect(
      check(wc, 'display-capture', `${PROD_POLICY.trustedOrigin}/`, {
        isMainFrame: true,
        securityOrigin: PROD_POLICY.trustedOrigin,
        requestingUrl: 'http://localhost:3000/desktop/',
      } as PermissionCheckHandlerHandlerDetails),
    ).toBe(true)

    const allowCb = vi.fn()
    request(wc, 'display-capture', allowCb, {
      isMainFrame: true,
      requestingUrl: 'http://localhost:3000/desktop/',
      securityOrigin: `${PROD_POLICY.trustedOrigin}/`,
      mediaTypes: ['video', 'audio'],
    } as MediaAccessPermissionRequest)
    expect(allowCb).toHaveBeenCalledWith(true)
  })

  it('rejects display-capture on non-Windows, foreign WebContents, subframes, and missing/malformed/conflicting origins', () => {
    const { win, wc } = makeMockWindow()
    const otherWin = makeMockWindow()

    // Non-Windows platform rejected
    const macCheck = createPermissionCheckHandler({
      policy: DEV_POLICY,
      getMainWindow: () => win,
      platform: 'darwin',
    })
    expect(
      macCheck(wc, 'display-capture', DEV_POLICY.trustedOrigin, {
        isMainFrame: true,
        requestingUrl: `${DEV_POLICY.trustedOrigin}/`,
      } as PermissionCheckHandlerHandlerDetails),
    ).toBe(false)

    const linuxReq = createPermissionRequestHandler({
      policy: DEV_POLICY,
      getMainWindow: () => win,
      platform: 'linux',
    })
    const linuxCb = vi.fn()
    linuxReq(wc, 'display-capture', linuxCb, {
      isMainFrame: true,
      requestingUrl: `${DEV_POLICY.trustedOrigin}/`,
    } as MediaAccessPermissionRequest)
    expect(linuxCb).toHaveBeenCalledWith(false)

    // Windows handler rejects every invalid case
    const winCheck = createPermissionCheckHandler({
      policy: PROD_POLICY,
      getMainWindow: () => win,
      platform: 'win32',
    })
    const winReq = createPermissionRequestHandler({
      policy: PROD_POLICY,
      getMainWindow: () => win,
      platform: 'win32',
    })

    const badCheckCases: Array<[WebContents | null, string, PermissionCheckHandlerHandlerDetails]> =
      [
        // Foreign or null WebContents
        [null, PROD_POLICY.trustedOrigin, { isMainFrame: true }],
        [otherWin.wc, PROD_POLICY.trustedOrigin, { isMainFrame: true }],
        // Subframe / embeddingOrigin present
        [wc, PROD_POLICY.trustedOrigin, { isMainFrame: false }],
        [
          wc,
          PROD_POLICY.trustedOrigin,
          { isMainFrame: true, embeddingOrigin: 'https://www.youtube.com' },
        ],
        // Missing / malformed / foreign requestingOrigin
        [wc, '', { isMainFrame: true }],
        [wc, 'not-a-url', { isMainFrame: true }],
        [wc, 'https://www.youtube.com', { isMainFrame: true }],
        // Conflicting securityOrigin or requestingUrl
        [
          wc,
          PROD_POLICY.trustedOrigin,
          { isMainFrame: true, securityOrigin: 'https://www.youtube.com' },
        ],
        [wc, PROD_POLICY.trustedOrigin, { isMainFrame: true, securityOrigin: '' }],
        [
          wc,
          PROD_POLICY.trustedOrigin,
          { isMainFrame: true, requestingUrl: 'http://localhost:3000/' },
        ],
        [
          wc,
          PROD_POLICY.trustedOrigin,
          { isMainFrame: true, requestingUrl: 'https://evil.example/' },
        ],
      ]

    for (const [targetWc, origin, details] of badCheckCases) {
      expect(winCheck(targetWc, 'display-capture', origin, details)).toBe(false)
    }

    // Even though wc.getURL() returns a trusted URL, missing requestingUrl MUST be rejected
    // (never infer frame trust from top-level WebContents URL).
    const badReqCases: Array<[WebContents, MediaAccessPermissionRequest]> = [
      [otherWin.wc, { isMainFrame: true, requestingUrl: 'http://localhost:3000/desktop/' }],
      [wc, { isMainFrame: false, requestingUrl: 'http://localhost:3000/desktop/' }],
      [wc, { isMainFrame: true, requestingUrl: '' }],
      [wc, { isMainFrame: true, requestingUrl: 'http://localhost:3000/' }],
      [wc, { isMainFrame: true, requestingUrl: 'https://www.youtube.com/embed/123' }],
      [
        wc,
        {
          isMainFrame: true,
          requestingUrl: 'http://localhost:3000/desktop/',
          securityOrigin: 'https://www.youtube.com',
        },
      ],
      [
        wc,
        {
          isMainFrame: true,
          requestingUrl: 'http://localhost:3000/desktop/',
          securityOrigin: '',
        },
      ],
    ]

    for (const [targetWc, details] of badReqCases) {
      const cb = vi.fn()
      winReq(targetWc, 'display-capture', cb, details)
      expect(cb).toHaveBeenCalledWith(false)
    }
  })

  it('denies defensively without throwing when permission details are absent', () => {
    const { win, wc } = makeMockWindow()
    const check = createPermissionCheckHandler({
      policy: DEV_POLICY,
      getMainWindow: () => win,
      platform: 'win32',
    })
    const request = createPermissionRequestHandler({
      policy: DEV_POLICY,
      getMainWindow: () => win,
      platform: 'win32',
    })

    expect(
      check(
        wc,
        'display-capture',
        DEV_POLICY.trustedOrigin,
        undefined as unknown as PermissionCheckHandlerHandlerDetails,
      ),
    ).toBe(false)
    expect(
      check(
        wc,
        'display-capture',
        DEV_POLICY.trustedOrigin,
        null as unknown as PermissionCheckHandlerHandlerDetails,
      ),
    ).toBe(false)

    const cbUndefined = vi.fn()
    expect(() =>
      request(
        wc,
        'display-capture',
        cbUndefined,
        undefined as unknown as MediaAccessPermissionRequest,
      ),
    ).not.toThrow()
    expect(cbUndefined).toHaveBeenCalledOnce()
    expect(cbUndefined).toHaveBeenCalledWith(false)

    const cbNull = vi.fn()
    expect(() =>
      request(wc, 'display-capture', cbNull, null as unknown as MediaAccessPermissionRequest),
    ).not.toThrow()
    expect(cbNull).toHaveBeenCalledOnce()
    expect(cbNull).toHaveBeenCalledWith(false)
  })
})

describe('createDisplayMediaRequestHandler', () => {
  const fakeSource = { id: 'screen:0:0', name: 'Entire Screen' } as DesktopCapturerSource
  let warnSpy: ReturnType<typeof vi.spyOn>
  let errorSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    warnSpy.mockRestore()
    errorSpy.mockRestore()
  })

  it('grants Windows loopback capture for live trusted main frame with video+audio regardless of userGesture', async () => {
    const { win, mainFrame } = makeMockWindow()
    const getSources = vi.fn(async () => [fakeSource])
    const handler = createDisplayMediaRequestHandler({
      policy: DEV_POLICY,
      getMainWindow: () => win,
      getSources,
      platform: 'win32',
    })

    const callback = vi.fn<(streams: Streams | null) => void>()
    await handler(
      {
        frame: mainFrame,
        securityOrigin: `${DEV_POLICY.trustedOrigin}/`,
        videoRequested: true,
        audioRequested: true,
        userGesture: false,
      } as DisplayMediaRequestHandlerHandlerRequest,
      callback,
    )

    expect(getSources).toHaveBeenCalledOnce()
    expect(callback).toHaveBeenCalledOnce()
    expect(callback).toHaveBeenCalledWith({ video: fakeSource, audio: 'loopback' })
  })

  it('rejects with callback(null) before getSources for non-Windows, subframes, missing/destroyed/detached frames, untrusted origins, and mismatched flags', async () => {
    const { win, mainFrame } = makeMockWindow()
    const subframe = makeMockFrame({
      origin: 'https://www.youtube.com',
      url: 'https://www.youtube.com/embed/abc',
      parent: mainFrame,
      top: mainFrame,
    })
    const destroyedFrame = makeMockFrame({ isDestroyed: vi.fn(() => true) })
    const detachedFrame = makeMockFrame({ detached: true })
    const getSources = vi.fn(async () => [fakeSource])

    const handler = createDisplayMediaRequestHandler({
      policy: DEV_POLICY,
      getMainWindow: () => win,
      getSources,
      platform: 'win32',
    })

    const rejectedRequests: DisplayMediaRequestHandlerHandlerRequest[] = [
      {
        frame: null,
        securityOrigin: DEV_POLICY.trustedOrigin,
        videoRequested: true,
        audioRequested: true,
        userGesture: true,
      },
      {
        frame: subframe,
        securityOrigin: 'https://www.youtube.com',
        videoRequested: true,
        audioRequested: true,
        userGesture: true,
      },
      {
        // Even if securityOrigin somehow matched, subframe !== mainFrame must reject
        frame: subframe,
        securityOrigin: DEV_POLICY.trustedOrigin,
        videoRequested: true,
        audioRequested: true,
        userGesture: true,
      },
      {
        frame: destroyedFrame,
        securityOrigin: DEV_POLICY.trustedOrigin,
        videoRequested: true,
        audioRequested: true,
        userGesture: true,
      },
      {
        frame: detachedFrame,
        securityOrigin: DEV_POLICY.trustedOrigin,
        videoRequested: true,
        audioRequested: true,
        userGesture: true,
      },
      {
        frame: mainFrame,
        securityOrigin: 'https://www.youtube.com',
        videoRequested: true,
        audioRequested: true,
        userGesture: true,
      },
      {
        frame: mainFrame,
        securityOrigin: '',
        videoRequested: true,
        audioRequested: true,
        userGesture: true,
      },
      {
        // Video-only (no audioRequested)
        frame: mainFrame,
        securityOrigin: DEV_POLICY.trustedOrigin,
        videoRequested: true,
        audioRequested: false,
        userGesture: true,
      },
      {
        // Audio-only (no videoRequested)
        frame: mainFrame,
        securityOrigin: DEV_POLICY.trustedOrigin,
        videoRequested: false,
        audioRequested: true,
        userGesture: true,
      },
    ]

    for (const req of rejectedRequests) {
      const cb = vi.fn()
      await handler(req, cb)
      expect(cb).toHaveBeenCalledOnce()
      expect(cb).toHaveBeenCalledWith(null)
    }

    expect(getSources).not.toHaveBeenCalled()

    // Non-Windows platform also rejects before getSources
    const macHandler = createDisplayMediaRequestHandler({
      policy: DEV_POLICY,
      getMainWindow: () => win,
      getSources,
      platform: 'darwin',
    })
    const macCb = vi.fn()
    await macHandler(
      {
        frame: mainFrame,
        securityOrigin: DEV_POLICY.trustedOrigin,
        videoRequested: true,
        audioRequested: true,
        userGesture: true,
      },
      macCb,
    )
    expect(macCb).toHaveBeenCalledWith(null)
    expect(getSources).not.toHaveBeenCalled()
  })

  it('revalidates window, frame, and origin after async getSources and rejects on destruction or navigation', async () => {
    // 1. Frame destroyed during async getSources
    const frameDestroyedMidFlight = makeMockFrame()
    const win1 = makeMockWindow(frameDestroyedMidFlight)
    const handler1 = createDisplayMediaRequestHandler({
      policy: DEV_POLICY,
      getMainWindow: () => win1.win,
      getSources: async () => {
        vi.mocked(frameDestroyedMidFlight.isDestroyed).mockReturnValue(true)
        return [fakeSource]
      },
      platform: 'win32',
    })
    const cb1 = vi.fn()
    await handler1(
      {
        frame: frameDestroyedMidFlight,
        securityOrigin: DEV_POLICY.trustedOrigin,
        videoRequested: true,
        audioRequested: true,
        userGesture: false,
      },
      cb1,
    )
    expect(cb1).toHaveBeenCalledOnce()
    expect(cb1).toHaveBeenCalledWith(null)

    // 2. Frame navigated to untrusted origin during async getSources
    const mutableFrame = makeMockFrame() as unknown as {
      isDestroyed: () => boolean
      detached: boolean
      origin: string
      url: string
      top: unknown
    }
    const win2 = makeMockWindow(mutableFrame as unknown as WebFrameMain)
    const handler2 = createDisplayMediaRequestHandler({
      policy: DEV_POLICY,
      getMainWindow: () => win2.win,
      getSources: async () => {
        mutableFrame.origin = 'https://evil.example'
        mutableFrame.url = 'https://evil.example/'
        return [fakeSource]
      },
      platform: 'win32',
    })
    const cb2 = vi.fn()
    await handler2(
      {
        frame: mutableFrame as unknown as WebFrameMain,
        securityOrigin: DEV_POLICY.trustedOrigin,
        videoRequested: true,
        audioRequested: true,
        userGesture: false,
      },
      cb2,
    )
    expect(cb2).toHaveBeenCalledOnce()
    expect(cb2).toHaveBeenCalledWith(null)

    // 3. Main window closed during async getSources
    let currentWin: BrowserWindow | null = makeMockWindow().win
    const frame3 = currentWin.webContents.mainFrame
    const handler3 = createDisplayMediaRequestHandler({
      policy: DEV_POLICY,
      getMainWindow: () => currentWin,
      getSources: async () => {
        currentWin = null
        return [fakeSource]
      },
      platform: 'win32',
    })
    const cb3 = vi.fn()
    await handler3(
      {
        frame: frame3,
        securityOrigin: DEV_POLICY.trustedOrigin,
        videoRequested: true,
        audioRequested: true,
        userGesture: false,
      },
      cb3,
    )
    expect(cb3).toHaveBeenCalledOnce()
    expect(cb3).toHaveBeenCalledWith(null)
  })

  it('handles empty sources, enumeration errors, and callback exceptions safely without double invocation', async () => {
    const { win, mainFrame } = makeMockWindow()

    // Empty sources
    const emptyHandler = createDisplayMediaRequestHandler({
      policy: DEV_POLICY,
      getMainWindow: () => win,
      getSources: async () => [],
      platform: 'win32',
    })
    const emptyCb = vi.fn()
    await emptyHandler(
      {
        frame: mainFrame,
        securityOrigin: DEV_POLICY.trustedOrigin,
        videoRequested: true,
        audioRequested: true,
        userGesture: false,
      },
      emptyCb,
    )
    expect(emptyCb).toHaveBeenCalledOnce()
    expect(emptyCb).toHaveBeenCalledWith(null)

    // Enumeration failure
    const errorHandler = createDisplayMediaRequestHandler({
      policy: DEV_POLICY,
      getMainWindow: () => win,
      getSources: async () => {
        throw new Error('WGC unavailable')
      },
      platform: 'win32',
    })
    const errCb = vi.fn()
    await errorHandler(
      {
        frame: mainFrame,
        securityOrigin: DEV_POLICY.trustedOrigin,
        videoRequested: true,
        audioRequested: true,
        userGesture: false,
      },
      errCb,
    )
    expect(errCb).toHaveBeenCalledOnce()
    expect(errCb).toHaveBeenCalledWith(null)

    // Callback throwing (e.g. frame destroyed in Electron C++ bridge) does not reject
    const throwingCb = vi.fn(() => {
      throw new Error('Frame destroyed')
    })
    const okHandler = createDisplayMediaRequestHandler({
      policy: DEV_POLICY,
      getMainWindow: () => win,
      getSources: async () => [fakeSource],
      platform: 'win32',
    })
    await expect(
      okHandler(
        {
          frame: mainFrame,
          securityOrigin: DEV_POLICY.trustedOrigin,
          videoRequested: true,
          audioRequested: true,
          userGesture: false,
        },
        throwingCb,
      ),
    ).resolves.toBeUndefined()
    expect(throwingCb).toHaveBeenCalledOnce()
  })

  it('requires valid live frame origin and URL both before and after async source enumeration', async () => {
    const getSources = vi.fn(async () => [fakeSource])

    // 1. Missing live frame origin before getSources
    const missingOriginFrame = makeMockFrame({ origin: undefined as unknown as string })
    const winMissingOrigin = makeMockWindow(missingOriginFrame)
    const handlerMissingOrigin = createDisplayMediaRequestHandler({
      policy: DEV_POLICY,
      getMainWindow: () => winMissingOrigin.win,
      getSources,
      platform: 'win32',
    })
    const cbMissingOrigin = vi.fn()
    await handlerMissingOrigin(
      {
        frame: missingOriginFrame,
        securityOrigin: DEV_POLICY.trustedOrigin,
        videoRequested: true,
        audioRequested: true,
        userGesture: false,
      },
      cbMissingOrigin,
    )
    expect(cbMissingOrigin).toHaveBeenCalledOnce()
    expect(cbMissingOrigin).toHaveBeenCalledWith(null)
    expect(getSources).not.toHaveBeenCalled()

    // 2. Missing live frame URL before getSources
    const missingUrlFrame = makeMockFrame({ url: undefined as unknown as string })
    const winMissingUrl = makeMockWindow(missingUrlFrame)
    const handlerMissingUrl = createDisplayMediaRequestHandler({
      policy: DEV_POLICY,
      getMainWindow: () => winMissingUrl.win,
      getSources,
      platform: 'win32',
    })
    const cbMissingUrl = vi.fn()
    await handlerMissingUrl(
      {
        frame: missingUrlFrame,
        securityOrigin: DEV_POLICY.trustedOrigin,
        videoRequested: true,
        audioRequested: true,
        userGesture: false,
      },
      cbMissingUrl,
    )
    expect(cbMissingUrl).toHaveBeenCalledOnce()
    expect(cbMissingUrl).toHaveBeenCalledWith(null)
    expect(getSources).not.toHaveBeenCalled()

    // 3. Live frame URL becomes empty/missing during async getSources
    const mutableFrame = makeMockFrame() as unknown as {
      isDestroyed: () => boolean
      detached: boolean
      origin: string
      url: string | undefined
      top: unknown
    }
    const winMidFlight = makeMockWindow(mutableFrame as unknown as WebFrameMain)
    const handlerMidFlight = createDisplayMediaRequestHandler({
      policy: DEV_POLICY,
      getMainWindow: () => winMidFlight.win,
      getSources: async () => {
        mutableFrame.url = undefined
        return [fakeSource]
      },
      platform: 'win32',
    })
    const cbMidFlight = vi.fn()
    await handlerMidFlight(
      {
        frame: mutableFrame as unknown as WebFrameMain,
        securityOrigin: DEV_POLICY.trustedOrigin,
        videoRequested: true,
        audioRequested: true,
        userGesture: false,
      },
      cbMidFlight,
    )
    expect(cbMidFlight).toHaveBeenCalledOnce()
    expect(cbMidFlight).toHaveBeenCalledWith(null)
  })

  it('fails closed without unhandled rejections or duplicate callbacks when frame validation throws unexpectedly', async () => {
    const getSources = vi.fn(async () => [fakeSource])

    // 1. Frame getter throws before getSources
    const throwingBeforeFrame = makeMockFrame()
    Object.defineProperty(throwingBeforeFrame, 'origin', {
      get: () => {
        throw new Error('Object has been destroyed')
      },
    })
    const winBefore = makeMockWindow(throwingBeforeFrame)
    const handlerBefore = createDisplayMediaRequestHandler({
      policy: DEV_POLICY,
      getMainWindow: () => winBefore.win,
      getSources,
      platform: 'win32',
    })
    const cbBefore = vi.fn()
    await expect(
      handlerBefore(
        {
          frame: throwingBeforeFrame,
          securityOrigin: DEV_POLICY.trustedOrigin,
          videoRequested: true,
          audioRequested: true,
          userGesture: false,
        },
        cbBefore,
      ),
    ).resolves.toBeUndefined()
    expect(cbBefore).toHaveBeenCalledOnce()
    expect(cbBefore).toHaveBeenCalledWith(null)
    expect(getSources).not.toHaveBeenCalled()

    // 2. Frame validation throws after async getSources
    let shouldThrow = false
    const throwingAfterFrame = makeMockFrame()
    Object.defineProperty(throwingAfterFrame, 'url', {
      get: () => {
        if (shouldThrow) throw new Error('Object has been destroyed')
        return `${DEV_POLICY.trustedOrigin}/`
      },
    })
    const winAfter = makeMockWindow(throwingAfterFrame)
    const handlerAfter = createDisplayMediaRequestHandler({
      policy: DEV_POLICY,
      getMainWindow: () => winAfter.win,
      getSources: async () => {
        shouldThrow = true
        return [fakeSource]
      },
      platform: 'win32',
    })
    const cbAfter = vi.fn()
    await expect(
      handlerAfter(
        {
          frame: throwingAfterFrame,
          securityOrigin: DEV_POLICY.trustedOrigin,
          videoRequested: true,
          audioRequested: true,
          userGesture: false,
        },
        cbAfter,
      ),
    ).resolves.toBeUndefined()
    expect(cbAfter).toHaveBeenCalledOnce()
    expect(cbAfter).toHaveBeenCalledWith(null)
  })

  it('registers display-media handler only on win32 while always registering permission handlers', () => {
    const { win } = makeMockWindow()
    const winSession = {
      setPermissionCheckHandler: vi.fn(),
      setPermissionRequestHandler: vi.fn(),
      setDisplayMediaRequestHandler: vi.fn(),
    }
    registerSessionSecurityHandlers(winSession, {
      policy: DEV_POLICY,
      getMainWindow: () => win,
      getSources: async () => [fakeSource],
      platform: 'win32',
    })
    expect(winSession.setPermissionCheckHandler).toHaveBeenCalledOnce()
    expect(winSession.setPermissionRequestHandler).toHaveBeenCalledOnce()
    expect(winSession.setDisplayMediaRequestHandler).toHaveBeenCalledOnce()

    const macSession = {
      setPermissionCheckHandler: vi.fn(),
      setPermissionRequestHandler: vi.fn(),
      setDisplayMediaRequestHandler: vi.fn(),
    }
    registerSessionSecurityHandlers(macSession, {
      policy: DEV_POLICY,
      getMainWindow: () => win,
      getSources: async () => [fakeSource],
      platform: 'darwin',
    })
    expect(macSession.setPermissionCheckHandler).toHaveBeenCalledOnce()
    expect(macSession.setPermissionRequestHandler).toHaveBeenCalledOnce()
    expect(macSession.setDisplayMediaRequestHandler).not.toHaveBeenCalled()
  })
})
