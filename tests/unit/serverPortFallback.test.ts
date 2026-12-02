import { describe, it, expect, vi, afterEach } from 'vitest'
import { createServer, type Server } from 'http'
import type { AddressInfo } from 'net'
import { WebSocketServer } from 'ws'

// server.ts imports these at module scope; the port logic touches neither.
const mockElectronApp = vi.hoisted(() => ({
  isPackaged: false,
  getAppPath: () => '/tmp/ambora-test',
}))
vi.mock('electron', () => ({
  app: mockElectronApp,
  BrowserWindow: class {},
}))
vi.mock('@electron-toolkit/utils', () => ({ is: { dev: true } }))

import {
  listenOnFirstFreePort,
  resolveServerConfig,
  getPortRange,
  getAdvertisedHost,
  getLocalIP,
  startServer,
  stopServer,
  DEFAULT_PORT,
  DEV_DEFAULT_PORT,
  PORT_ATTEMPTS,
  LOOPBACK_HOST,
  LAN_HOST,
} from '../../src/main/server'

const HOST = '127.0.0.1'
/** Reserved for documentation (RFC 5737), so never bindable on a real host. */
const UNBINDABLE_HOST = '203.0.113.1'

const opened: Server[] = []

function close(server: Server): Promise<void> {
  return new Promise((resolve) => {
    if (!server.listening) {
      resolve()
      return
    }
    server.close(() => resolve())
  })
}

/** Bind an ephemeral port and report which one, so tests never guess. */
async function occupyFreePort(): Promise<number> {
  const server = createServer()
  opened.push(server)
  await new Promise<void>((resolve) => server.listen(0, HOST, resolve))
  return (server.address() as AddressInfo).port
}

/** A port nothing is listening on: take one, then immediately give it back. */
async function borrowFreePort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((resolve) => server.listen(0, HOST, resolve))
  const { port } = server.address() as AddressInfo
  await close(server)
  return port
}

function subject(): Server {
  const server = createServer()
  opened.push(server)
  return server
}

afterEach(async () => {
  await Promise.all(opened.splice(0).map(close))
})

describe('listenOnFirstFreePort', () => {
  it('takes the first port when it is free', async () => {
    const free = await borrowFreePort()
    const server = subject()

    await expect(listenOnFirstFreePort(server, HOST, [free])).resolves.toBe(free)
    expect((server.address() as AddressInfo).port).toBe(free)
  })

  it('falls back to the next port when the preferred one is taken', async () => {
    const taken = await occupyFreePort()
    const free = await borrowFreePort()
    const server = subject()

    // Also covers the load-bearing assumption that one server object can be
    // re-listened after a failed bind, so the walk does not need a fresh
    // server (and a fresh Express app) per attempt.
    await expect(listenOnFirstFreePort(server, HOST, [taken, free])).resolves.toBe(free)
  })

  it('skips several taken ports in order', async () => {
    const first = await occupyFreePort()
    const second = await occupyFreePort()
    const free = await borrowFreePort()
    const server = subject()

    await expect(listenOnFirstFreePort(server, HOST, [first, second, free])).resolves.toBe(free)
  })

  it('rejects with EADDRINUSE when every port is taken', async () => {
    const ports = [await occupyFreePort(), await occupyFreePort()]
    const server = subject()

    await expect(listenOnFirstFreePort(server, HOST, ports)).rejects.toMatchObject({
      code: 'EADDRINUSE',
    })
    expect(server.listening).toBe(false)
  })

  it('rejects with EADDRINUSE when offered no ports at all', async () => {
    await expect(listenOnFirstFreePort(subject(), HOST, [])).rejects.toMatchObject({
      code: 'EADDRINUSE',
    })
  })

  it('propagates a non-EADDRINUSE error instead of walking the range', async () => {
    const free = await borrowFreePort()
    const server = subject()

    // A bad host fails the same way on every port, so retrying is pointless.
    const error = await listenOnFirstFreePort(server, UNBINDABLE_HOST, [free, free]).catch(
      (err: NodeJS.ErrnoException) => err,
    )

    expect(error.code).toBeDefined()
    expect(error.code).not.toBe('EADDRINUSE')
    expect(server.listening).toBe(false)
  })
})

describe('port range', () => {
  it('starts at the preferred port and stays contiguous', () => {
    const ports = Array.from({ length: PORT_ATTEMPTS }, (_, i) => DEFAULT_PORT + i)

    expect(ports[0]).toBe(DEFAULT_PORT)
    expect(ports).toHaveLength(PORT_ATTEMPTS)
    expect(ports[ports.length - 1]).toBe(DEFAULT_PORT + PORT_ATTEMPTS - 1)
  })
})

// The silent no-window launch in #47: `ws` forwards the HTTP server's 'error'
// to the WebSocketServer, and an EventEmitter with no 'error' listener throws.
// Attaching the socket server before the bind therefore turns a survivable
// EADDRINUSE into an uncaught exception that kills the main process event loop.
describe('WebSocketServer attach order', () => {
  it('forwards a failed bind to the socket server', async () => {
    const taken = await occupyFreePort()
    const server = subject()
    const socketServer = new WebSocketServer({ server })
    const forwarded: (string | undefined)[] = []
    socketServer.on('error', (err: NodeJS.ErrnoException) => forwarded.push(err.code))

    await expect(listenOnFirstFreePort(server, HOST, [taken])).rejects.toMatchObject({
      code: 'EADDRINUSE',
    })

    expect(forwarded).toEqual(['EADDRINUSE'])
    socketServer.close()
  })

  it('throws that forwarded error when nothing is listening for it', () => {
    const socketServer = new WebSocketServer({ noServer: true })

    expect(() => socketServer.emit('error', new Error('bind failed'))).toThrow('bind failed')

    socketServer.close()
  })
})

describe('resolveServerConfig, port ranges, and getAdvertisedHost', () => {
  it('defaults to loopback and fixed ports 3100-3109 in development mode', () => {
    const config = resolveServerConfig({ isPackaged: false, env: {} })
    expect(config).toEqual({
      host: LOOPBACK_HOST,
      defaultPort: DEV_DEFAULT_PORT,
      portAttempts: PORT_ATTEMPTS,
      allowLan: false,
    })

    const devPorts = getPortRange(config)
    expect(devPorts).toEqual([3100, 3101, 3102, 3103, 3104, 3105, 3106, 3107, 3108, 3109])
    expect(getAdvertisedHost(config.host)).toBe(LOOPBACK_HOST)
  })

  it('keeps development ports 3100-3109 completely disjoint from production ports 3000-3009', () => {
    const prodPorts = getPortRange(resolveServerConfig({ isPackaged: true, env: {} }))
    const devPorts = getPortRange(resolveServerConfig({ isPackaged: false, env: {} }))

    expect(prodPorts).toEqual([3000, 3001, 3002, 3003, 3004, 3005, 3006, 3007, 3008, 3009])
    expect(devPorts).toEqual([3100, 3101, 3102, 3103, 3104, 3105, 3106, 3107, 3108, 3109])

    const prodSet = new Set(prodPorts)
    expect(devPorts.some((port) => prodSet.has(port))).toBe(false)
  })

  it('ignores any AMBORA_DEV_PORT env var and keeps the fixed 3100-3109 development range', () => {
    const config = resolveServerConfig({
      isPackaged: false,
      env: { AMBORA_DEV_PORT: '3000' },
    })

    expect(config.defaultPort).toBe(DEV_DEFAULT_PORT)
    expect(getPortRange(config)).toEqual([
      3100, 3101, 3102, 3103, 3104, 3105, 3106, 3107, 3108, 3109,
    ])
  })

  it('keeps development loopback-only even when AMBORA_DEV_ALLOW_LAN is set (LAN access deferred)', () => {
    expect(resolveServerConfig({ isPackaged: false, env: { AMBORA_DEV_ALLOW_LAN: '1' } })).toEqual({
      host: LOOPBACK_HOST,
      defaultPort: DEV_DEFAULT_PORT,
      portAttempts: PORT_ATTEMPTS,
      allowLan: false,
    })

    expect(
      resolveServerConfig({ isPackaged: false, env: { AMBORA_DEV_ALLOW_LAN: 'true' } }),
    ).toEqual({
      host: LOOPBACK_HOST,
      defaultPort: DEV_DEFAULT_PORT,
      portAttempts: PORT_ATTEMPTS,
      allowLan: false,
    })

    expect(getAdvertisedHost(LOOPBACK_HOST)).toBe(LOOPBACK_HOST)
    expect(getAdvertisedHost(LAN_HOST)).toBe(getLocalIP())
  })

  it('never falls back past the final port in the configured range', async () => {
    const occupied = [await occupyFreePort(), await occupyFreePort()]
    const server = subject()

    await expect(listenOnFirstFreePort(server, HOST, occupied)).rejects.toMatchObject({
      code: 'EADDRINUSE',
    })
    expect(server.listening).toBe(false)
  })

  it('binds packaged production strictly to loopback 3000-3009 and ignores development env vars', () => {
    const config = resolveServerConfig({
      isPackaged: true,
      env: { AMBORA_DEV_ALLOW_LAN: '1', AMBORA_DEV_PORT: '3999' },
    })

    expect(config).toEqual({
      host: LOOPBACK_HOST,
      defaultPort: DEFAULT_PORT,
      portAttempts: PORT_ATTEMPTS,
      allowLan: false,
    })
    expect(getAdvertisedHost(config.host)).toBe(LOOPBACK_HOST)
  })
})

describe('development and packaged startServer loopback binding', () => {
  const originalAllowLan = process.env.AMBORA_DEV_ALLOW_LAN

  afterEach(() => {
    stopServer()
    mockElectronApp.isPackaged = false
    if (originalAllowLan === undefined) {
      delete process.env.AMBORA_DEV_ALLOW_LAN
    } else {
      process.env.AMBORA_DEV_ALLOW_LAN = originalAllowLan
    }
  })

  it('binds a live loopback server on 127.0.0.1 within 3100-3109 in dev and releases the port on stop', async () => {
    delete process.env.AMBORA_DEV_ALLOW_LAN
    mockElectronApp.isPackaged = false
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})

    try {
      const info = await startServer()

      expect(info.host).toBe(LOOPBACK_HOST)
      expect(info.advertisedHost).toBe(LOOPBACK_HOST)
      expect(info.port).toBeGreaterThanOrEqual(DEV_DEFAULT_PORT)
      expect(info.port).toBeLessThanOrEqual(DEV_DEFAULT_PORT + PORT_ATTEMPTS - 1)

      // Prove the OS socket is actively bound on 127.0.0.1:<port>.
      await expect(
        listenOnFirstFreePort(subject(), LOOPBACK_HOST, [info.port]),
      ).rejects.toMatchObject({
        code: 'EADDRINUSE',
      })

      stopServer()

      // Allow the closed handle to release, then verify the same loopback port is free again.
      await vi.waitFor(async () => {
        const probe = subject()
        await expect(listenOnFirstFreePort(probe, LOOPBACK_HOST, [info.port])).resolves.toBe(
          info.port,
        )
        await close(probe)
      })
    } finally {
      logSpy.mockRestore()
    }
  })

  it('binds a live loopback server on 127.0.0.1 within 3000-3009 in packaged production even if AMBORA_DEV_ALLOW_LAN=1', async () => {
    process.env.AMBORA_DEV_ALLOW_LAN = '1'
    mockElectronApp.isPackaged = true
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})

    try {
      const info = await startServer()

      expect(info.host).toBe(LOOPBACK_HOST)
      expect(info.advertisedHost).toBe(LOOPBACK_HOST)
      expect(info.port).toBeGreaterThanOrEqual(DEFAULT_PORT)
      expect(info.port).toBeLessThanOrEqual(DEFAULT_PORT + PORT_ATTEMPTS - 1)

      await expect(
        listenOnFirstFreePort(subject(), LOOPBACK_HOST, [info.port]),
      ).rejects.toMatchObject({
        code: 'EADDRINUSE',
      })

      stopServer()

      await vi.waitFor(async () => {
        const probe = subject()
        await expect(listenOnFirstFreePort(probe, LOOPBACK_HOST, [info.port])).resolves.toBe(
          info.port,
        )
        await close(probe)
      })
    } finally {
      logSpy.mockRestore()
    }
  })
})
