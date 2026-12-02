import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Duplex } from 'node:stream'
import { IncomingMessage, ServerResponse } from 'node:http'
import type { Socket } from 'node:net'
import { WebSocket } from 'ws'

const mockElectronApp = vi.hoisted(() => ({
  isPackaged: true,
  getAppPath: () => '/tmp/ambora-test',
}))

vi.mock('electron', () => ({
  app: mockElectronApp,
  BrowserWindow: class {},
}))
vi.mock('@electron-toolkit/utils', () => ({ is: { dev: false } }))

import {
  MAX_WS_CLIENTS,
  SlidingWindowRateLimiter,
  WS_MAX_BUFFERED_BYTES,
  WS_RATE_LIMIT_MAX_MESSAGES,
  buildRemoteCspHeader,
  validateExactSameOrigin,
  validateLoopbackHostHeader,
  validateWebSocketUpgradeRequest,
} from '../../src/main/remoteSecurity'
import {
  broadcastToClients,
  createRemoteExpressApp,
  getConnectedClients,
  handleWebSocketUpgrade,
  registerAcceptedClient,
  runHeartbeatSweep,
  setMainWindow,
  stopServer,
  updateCachedState,
} from '../../src/main/server'
import { toRemoteFullState } from '../../src/shared/remoteDto'
import type { RemoteFullState } from '../../src/shared/types'

function sampleFullState(): RemoteFullState {
  return toRemoteFullState({
    campaigns: [
      {
        id: 'camp-1',
        name: 'Curse of Strahd',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        climates: [
          {
            id: 'clim-1',
            name: 'Barovia',
            color: '#DC3545',
            icon: 'Castle',
            order: 0,
            crossfadeDuration: 4,
            tracks: [
              { id: 't-1', title: 'Theme', source: 'local', localFilePath: '/a.mp3', order: 0 },
            ],
            ambientLayers: [],
          },
        ],
        soundboard: [],
      },
    ],
    activeCampaignId: 'camp-1',
    playback: {
      activeCampaignId: 'camp-1',
      activeClimateId: 'clim-1',
      activeTrackId: 't-1',
      isPlaying: true,
      volume: 80,
      musicVolume: 100,
      ambientVolume: 100,
      sfxVolume: 100,
      isFadingToSilence: false,
      fadeAnimations: [],
      ambientRuntime: {},
    },
  })
}

class MockWebSocket extends EventEmitter {
  readyState = WebSocket.OPEN
  bufferedAmount = 0
  sent: string[] = []
  closedWith: Array<{ code?: number; reason?: string }> = []
  terminated = false
  pingCount = 0

  send(data: string): void {
    this.sent.push(data)
  }

  close(code?: number, reason?: string): void {
    this.closedWith.push({ code, reason })
    this.readyState = WebSocket.CLOSED
    this.emit('close')
  }

  terminate(): void {
    this.terminated = true
    this.readyState = WebSocket.CLOSED
    this.emit('close')
  }

  ping(): void {
    this.pingCount += 1
  }
}

interface MockHttpResult {
  statusCode: number
  headers: Record<string, string | string[] | undefined>
  body: string
}

function invokeExpressApp(
  appInstance: ReturnType<typeof createRemoteExpressApp>,
  reqOpts: { method?: string; url: string; headers?: Record<string, string> },
): Promise<MockHttpResult> {
  return new Promise((resolvePromise) => {
    const rawChunks: Buffer[] = []
    const memSocket = new Duplex({
      read() {
        this.push(null)
      },
      write(chunk, _encoding, callback) {
        rawChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)))
        callback()
      },
    }) as unknown as Socket
    Object.defineProperty(memSocket, 'remoteAddress', { value: '127.0.0.1', configurable: true })

    const req = new IncomingMessage(memSocket)
    req.method = reqOpts.method ?? 'GET'
    req.url = reqOpts.url
    req.headers = {}
    for (const [key, value] of Object.entries(reqOpts.headers ?? {})) {
      req.headers[key.toLowerCase()] = value
    }

    const res = new ServerResponse(req)
    res.assignSocket(memSocket)
    res.on('finish', () => {
      const raw = Buffer.concat(rawChunks).toString('utf-8')
      const sepIdx = raw.indexOf('\r\n\r\n')
      const body = sepIdx >= 0 ? raw.slice(sepIdx + 4) : ''
      const headers: Record<string, string | string[] | undefined> = {}
      for (const [key, value] of Object.entries(res.getHeaders())) {
        headers[key.toLowerCase()] = typeof value === 'number' ? String(value) : value
      }
      resolvePromise({
        statusCode: res.statusCode,
        headers,
        body,
      })
    })
    ;(appInstance as unknown as (r: IncomingMessage, s: ServerResponse) => void)(req, res)
  })
}

describe('T01 — HTTP Host & WebSocket upgrade security', () => {
  it('validates Host headers strictly against approved loopback authorities and exact bound port', () => {
    expect(validateLoopbackHostHeader('127.0.0.1:3000', 3000)).toEqual({
      ok: true,
      normalizedHost: '127.0.0.1:3000',
      hostname: '127.0.0.1',
      port: 3000,
    })
    expect(validateLoopbackHostHeader('LOCALHOST:3100', 3100)).toEqual({
      ok: true,
      normalizedHost: 'localhost:3100',
      hostname: 'localhost',
      port: 3100,
    })

    const badHosts: Array<string | string[] | undefined> = [
      undefined,
      '',
      '127.0.0.1',
      'localhost',
      '127.0.0.1:3001',
      'localhost:3001',
      '127.0.0.1:03000',
      'evil.example:3000',
      '127.0.0.1.evil.example:3000',
      'localhost.evil.example:3000',
      '192.168.1.50:3000',
      '0.0.0.0:3000',
      '[::1]:3000',
      '127.0.0.1:3000, evil.example:3000',
      'user@127.0.0.1:3000',
      '127.0.0.1:3000/path',
      ' 127.0.0.1:3000',
      ['127.0.0.1:3000'],
    ]

    for (const host of badHosts) {
      expect(validateLoopbackHostHeader(host, 3000).ok).toBe(false)
    }
  })

  it('requires exact same-origin browser Origin matching http://<validatedHost> for WebSocket upgrades', () => {
    expect(validateExactSameOrigin('http://127.0.0.1:3000', '127.0.0.1:3000')).toEqual({
      ok: true,
      origin: 'http://127.0.0.1:3000',
    })
    expect(validateExactSameOrigin('http://localhost:3100', 'localhost:3100')).toEqual({
      ok: true,
      origin: 'http://localhost:3100',
    })

    const badOrigins: Array<string | string[] | undefined> = [
      undefined,
      '',
      'null',
      'not-a-url',
      'https://127.0.0.1:3000',
      'ws://127.0.0.1:3000',
      'file://',
      'http://evil.example',
      'http://localhost:3000', // mismatched against 127.0.0.1:3000
      'http://127.0.0.1:3001', // wrong port
      'http://127.0.0.1:3000/', // trailing slash not bare origin
      'http://127.0.0.1:3000/remote',
      'http://user:pass@127.0.0.1:3000',
      ['http://127.0.0.1:3000'],
    ]

    for (const origin of badOrigins) {
      expect(validateExactSameOrigin(origin, '127.0.0.1:3000').ok).toBe(false)
    }
  })

  it('rejects DNS rebinding, cross-origin, missing/opaque Origin, wrong endpoint, forwarded headers, and excess connections before WebSocket handshake', () => {
    // Valid exact same-origin upgrade succeeds
    expect(
      validateWebSocketUpgradeRequest({
        url: '/',
        headers: { host: '127.0.0.1:3000', origin: 'http://127.0.0.1:3000' },
        boundPort: 3000,
        activeClientCount: 0,
      }),
    ).toEqual({
      ok: true,
      normalizedHost: '127.0.0.1:3000',
      origin: 'http://127.0.0.1:3000',
    })

    // Spoofed forwarded headers must never rescue a bad Host or Origin
    expect(
      validateWebSocketUpgradeRequest({
        url: '/',
        headers: {
          host: 'rebind.evil.test:3000',
          origin: 'http://rebind.evil.test:3000',
          'x-forwarded-host': '127.0.0.1:3000',
          'x-forwarded-origin': 'http://127.0.0.1:3000',
          referer: 'http://127.0.0.1:3000/',
        },
        boundPort: 3000,
        activeClientCount: 0,
      }),
    ).toMatchObject({ ok: false, statusCode: 403 })

    // Missing Origin (non-browser or stripped) rejected
    expect(
      validateWebSocketUpgradeRequest({
        url: '/',
        headers: { host: '127.0.0.1:3000' },
        boundPort: 3000,
        activeClientCount: 0,
      }),
    ).toMatchObject({ ok: false, statusCode: 403 })

    // Wrong endpoint path rejected with 404
    expect(
      validateWebSocketUpgradeRequest({
        url: '/desktop/',
        headers: { host: 'localhost:3000', origin: 'http://localhost:3000' },
        boundPort: 3000,
        activeClientCount: 0,
      }),
    ).toMatchObject({ ok: false, statusCode: 404 })

    // Connection cap rejected with 503
    expect(
      validateWebSocketUpgradeRequest({
        url: '/',
        headers: { host: '127.0.0.1:3000', origin: 'http://127.0.0.1:3000' },
        boundPort: 3000,
        activeClientCount: MAX_WS_CLIENTS,
      }),
    ).toMatchObject({ ok: false, statusCode: 503 })

    // Prove rejected upgrade writes HTTP rejection, destroys socket, and NEVER invokes handleUpgrade
    const handleUpgrade = vi.fn()
    const emit = vi.fn()
    const written: string[] = []
    const destroy = vi.fn()
    const fakeSocket = {
      write: (chunk: string) => written.push(chunk),
      destroy,
    } as unknown as Duplex

    const accepted = handleWebSocketUpgrade({
      request: {
        url: '/',
        headers: { host: '127.0.0.1:3000', origin: 'http://evil.example' },
      } as IncomingMessage,
      socket: fakeSocket,
      head: Buffer.alloc(0),
      boundPort: 3000,
      socketServer: { handleUpgrade, emit },
      activeClientCount: 0,
    })

    expect(accepted).toBe(false)
    expect(handleUpgrade).not.toHaveBeenCalled()
    expect(emit).not.toHaveBeenCalled()
    expect(written.join('')).toContain('HTTP/1.1 403 Forbidden')
    expect(destroy).toHaveBeenCalledOnce()
  })
})

describe('T01 — Express HTTP Host validation and distinct remote vs desktop CSP', () => {
  let tempRoot: string
  let rendererDir: string
  let remoteDir: string

  beforeEach(() => {
    tempRoot = mkdtempSync(join(tmpdir(), 'ambora-http-sec-'))
    rendererDir = join(tempRoot, 'renderer')
    remoteDir = join(tempRoot, 'remote')
    mkdirSync(rendererDir, { recursive: true })
    mkdirSync(remoteDir, { recursive: true })
    writeFileSync(join(rendererDir, 'index.html'), '<html><body>Desktop</body></html>', 'utf-8')
    writeFileSync(join(remoteDir, 'index.html'), '<html><body>Remote</body></html>', 'utf-8')
  })

  afterEach(() => {
    rmSync(tempRoot, { recursive: true, force: true })
  })

  it('blocks foreign Host headers (including with X-Forwarded-Host) and isolates remote CSP from /desktop/', async () => {
    const expressApp = createRemoteExpressApp({
      getBoundPort: () => 3000,
      isDev: false,
      rendererPath: rendererDir,
      remotePath: remoteDir,
    })

    // 1. DNS rebinding / foreign Host is rejected even with X-Forwarded-Host
    const rebinder = await invokeExpressApp(expressApp, {
      url: '/',
      headers: {
        host: 'attacker.example:3000',
        'x-forwarded-host': '127.0.0.1:3000',
      },
    })
    expect(rebinder.statusCode).toBe(403)
    expect(rebinder.body).toBe('Forbidden')
    expect(rebinder.headers['x-powered-by']).toBeUndefined()

    // 2. Approved loopback remote request gets restrictive CSP and framing headers
    const remoteRes = await invokeExpressApp(expressApp, {
      url: '/index.html',
      headers: { host: '127.0.0.1:3000' },
    })
    expect(remoteRes.statusCode).toBe(200)
    expect(remoteRes.body).toContain('Remote')
    expect(remoteRes.headers['content-security-policy']).toBe(
      buildRemoteCspHeader('127.0.0.1:3000'),
    )
    expect(remoteRes.headers['content-security-policy']).toContain("script-src 'self'")
    expect(remoteRes.headers['content-security-policy']).toContain(
      "style-src 'self' 'unsafe-inline'",
    )
    expect(remoteRes.headers['content-security-policy']).toContain(
      "connect-src 'self' ws://127.0.0.1:3000",
    )
    expect(remoteRes.headers['content-security-policy']).toContain("frame-ancestors 'none'")
    expect(remoteRes.headers['x-frame-options']).toBe('DENY')
    expect(remoteRes.headers['x-content-type-options']).toBe('nosniff')
    expect(remoteRes.headers['referrer-policy']).toBe('no-referrer')
    expect(remoteRes.headers['cache-control']).toBe('no-store')

    // 3. Packaged desktop renderer at /desktop/ does NOT receive the remote's restrictive CSP
    // so YouTube embedding and local-audio:// remain governed by renderer/index.html's CSP.
    const desktopRes = await invokeExpressApp(expressApp, {
      url: '/desktop/index.html',
      headers: { host: 'localhost:3000' },
    })
    expect(desktopRes.statusCode).toBe(200)
    expect(desktopRes.body).toContain('Desktop')
    expect(desktopRes.headers['content-security-policy']).toBeUndefined()
    expect(desktopRes.headers['x-content-type-options']).toBe('nosniff')
  })
})

describe('T01 — WebSocket rate-limiting, heartbeat pruning, and outgoing buffer bounds', () => {
  const sendIpc = vi.fn()

  beforeEach(() => {
    vi.clearAllMocks()
    stopServer()
    setMainWindow({
      isDestroyed: () => false,
      webContents: { send: sendIpc },
    } as never)
    updateCachedState(sampleFullState())
  })

  afterEach(() => {
    stopServer()
  })

  it('enforces per-connection message rate limits and stops excess commands from reaching desktop', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const limiter = new SlidingWindowRateLimiter(3, 1000)
      expect(limiter.allow(1000)).toBe(true)
      expect(limiter.allow(1010)).toBe(true)
      expect(limiter.allow(1020)).toBe(true)
      expect(limiter.allow(1030)).toBe(false)
      expect(limiter.allow(2001)).toBe(true)

      const ws = new MockWebSocket()
      registerAcceptedClient(
        ws as unknown as WebSocket,
        {
          headers: { 'user-agent': 'Mozilla/5.0' },
          socket: { remoteAddress: '127.0.0.1' },
        } as IncomingMessage,
        { maxMessages: 2, windowMs: 1000 },
      )

      // Accepted client receives cached full state immediately.
      expect(ws.sent).toHaveLength(1)
      expect(ws.sent[0]).toContain('Curse of Strahd')

      const validCmd = JSON.stringify({ type: 'play-pause' })
      ws.emit('message', Buffer.from(validCmd))
      ws.emit('message', Buffer.from(validCmd))
      expect(sendIpc.mock.calls.filter(([ch]) => ch === 'remote:command')).toHaveLength(2)

      // Third message within window violates rate limit -> closes with 1008 and drops command
      ws.emit('message', Buffer.from(validCmd))
      expect(sendIpc.mock.calls.filter(([ch]) => ch === 'remote:command')).toHaveLength(2)
      expect(ws.closedWith).toContainEqual({ code: 1008, reason: 'Rate limit exceeded' })
      expect(getConnectedClients()).toHaveLength(0)
      expect(WS_RATE_LIMIT_MAX_MESSAGES).toBe(40)
    } finally {
      warnSpy.mockRestore()
    }
  })

  it('prunes unresponsive clients on heartbeat sweep and terminates clients exceeding outgoing buffer limit', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const responsive = new MockWebSocket()
      const dead = new MockWebSocket()
      const stalled = new MockWebSocket()

      const fakeReq = {
        headers: { 'user-agent': 'Mozilla/5.0' },
        socket: { remoteAddress: '127.0.0.1' },
      } as IncomingMessage

      registerAcceptedClient(responsive as unknown as WebSocket, fakeReq)
      registerAcceptedClient(dead as unknown as WebSocket, fakeReq)
      registerAcceptedClient(stalled as unknown as WebSocket, fakeReq)
      expect(getConnectedClients()).toHaveLength(3)

      // First heartbeat pings everyone; only responsive & stalled reply with pong
      runHeartbeatSweep()
      expect(responsive.pingCount).toBe(1)
      expect(dead.pingCount).toBe(1)
      responsive.emit('pong')
      stalled.emit('pong')

      // Second sweep terminates the silent/half-open client
      runHeartbeatSweep()
      expect(dead.terminated).toBe(true)
      expect(responsive.terminated).toBe(false)
      expect(getConnectedClients()).toHaveLength(2)

      // Exceeding WS_MAX_BUFFERED_BYTES terminates stalled client without queuing more data
      stalled.bufferedAmount = WS_MAX_BUFFERED_BYTES + 1
      const sentBefore = stalled.sent.length
      broadcastToClients({
        type: 'soundboard-activity',
        payload: { soundId: 's-1', playing: false, voiceCount: 0 },
      })
      expect(stalled.terminated).toBe(true)
      expect(stalled.sent.length).toBe(sentBefore)
      expect(responsive.sent.length).toBeGreaterThan(sentBefore)
      expect(getConnectedClients()).toHaveLength(1)
    } finally {
      warnSpy.mockRestore()
    }
  })
})

describe('T01 — remote/remote.js attribute, CSS, and selector escaping checks', () => {
  it('escapes ambient aria-label attributes with escapeAttr, escapes querySelector values, and sanitizes CSS color/duration interpolations', () => {
    const remoteJs = readFileSync(resolve(__dirname, '../../remote/remote.js'), 'utf-8')

    // The two ambient-control aria-label attributes must use escapeAttr, not escapeHtml.
    expect(remoteJs).toContain("'aria-label=\"Toggle ' +\n        escapeAttr(layer.name)")
    expect(remoteJs).toContain('\'" aria-label="\' +\n        escapeAttr(layer.name)')
    expect(remoteJs).not.toMatch(/aria-label="[^"]*' \+\s*escapeHtml\(/)

    // Dynamic querySelector attribute selectors must escape IDs via escapeCssValue.
    expect(remoteJs).not.toMatch(
      /querySelector\(\s*'\[data-(?:layer|sound)-id="' \+\s*(?:layer\.id|layerId|soundId)\s*\+/,
    )
    expect(remoteJs).toContain('function escapeCssValue(')

    // Colors and fade durations interpolated into inline styles must pass through safeColor / finite bounds.
    expect(remoteJs).toContain(
      'dom.nowPlayingDot.style.background = activeClimate ? safeColor(activeClimate.color)',
    )
    expect(remoteJs).not.toContain('bar.style.cssText =')
    expect(remoteJs).toContain('Object.prototype.hasOwnProperty.call(ICONS, name)')
  })
})
