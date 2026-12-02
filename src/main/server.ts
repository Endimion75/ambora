import { createServer, type IncomingMessage, type Server } from 'http'
import type { Duplex } from 'stream'
import { randomUUID } from 'node:crypto'
import { join } from 'path'
import { networkInterfaces } from 'os'
import express, { type Express } from 'express'
import { WebSocketServer, WebSocket } from 'ws'
import { app, BrowserWindow } from 'electron'
import { is } from '@electron-toolkit/utils'
import type { RemoteClientInfo, RemoteFullState, RemoteStateMessage } from '../shared/types'
import { parseRemoteCommand } from '../shared/remoteCommand'
import {
  validateRemoteFullState,
  validateRemoteStateMessage,
} from '../shared/remoteStateValidation'
import {
  MAX_WS_CLIENTS,
  SlidingWindowRateLimiter,
  WS_HEARTBEAT_INTERVAL_MS,
  WS_MAX_BUFFERED_BYTES,
  WS_RATE_LIMIT_MAX_MESSAGES,
  WS_RATE_LIMIT_WINDOW_MS,
  buildRemoteCspHeader,
  validateLoopbackHostHeader,
  validateWebSocketUpgradeRequest,
} from './remoteSecurity'

/**
 * Preferred port. Tried first on every launch so a local browser bookmark
 * keeps working, rather than chasing an ephemeral port each time.
 */
export const DEFAULT_PORT = 3000
/** Dedicated development port range to avoid colliding with an installed production instance. */
export const DEV_DEFAULT_PORT = 3100
/** Consecutive ports tried, starting at the active default port, before giving up. */
export const PORT_ATTEMPTS = 10
export const LOOPBACK_HOST = '127.0.0.1'
export const LAN_HOST = '0.0.0.0'
/** Drop oversized remote messages (commands are tiny JSON). */
export const WS_MAX_PAYLOAD = 64 * 1024

export interface ServerNetworkConfig {
  host: string
  defaultPort: number
  portAttempts: number
  allowLan: boolean
}

export interface StartedServerInfo {
  port: number
  host: string
  advertisedHost: string
}

interface ClientSession {
  info: RemoteClientInfo
  isAlive: boolean
  rateLimiter: SlidingWindowRateLimiter
}

export function getPortRange(
  config: Pick<ServerNetworkConfig, 'defaultPort' | 'portAttempts'>,
): number[] {
  return Array.from({ length: config.portAttempts }, (_, i) => config.defaultPort + i)
}

/**
 * Determine bind address and port range for the local remote server.
 *
 * Both packaged production (`127.0.0.1` on 3000..3009) and development
 * (`127.0.0.1` on 3100..3109) bind strictly to loopback. LAN access is
 * intentionally disabled across all modes until LAN authentication/pairing
 * security is explicitly designed and approved.
 */
export function resolveServerConfig(options?: {
  isPackaged?: boolean
  env?: NodeJS.ProcessEnv
}): ServerNetworkConfig {
  const isPackaged = options?.isPackaged ?? app.isPackaged
  return {
    host: LOOPBACK_HOST,
    defaultPort: isPackaged ? DEFAULT_PORT : DEV_DEFAULT_PORT,
    portAttempts: PORT_ATTEMPTS,
    allowLan: false,
  }
}

export function getAdvertisedHost(bindHost: string): string {
  return bindHost === LOOPBACK_HOST ? LOOPBACK_HOST : getLocalIP()
}

let httpServer: ReturnType<typeof createServer> | null = null
let wss: WebSocketServer | null = null
let heartbeatTimer: ReturnType<typeof setInterval> | null = null
let cachedState: RemoteFullState | null = null
let cachedFullStateJson: string | null = null
let mainWindow: BrowserWindow | null = null

const clients = new Map<WebSocket, ClientSession>()

function clientLabel(headers: IncomingMessage['headers']): string {
  const userAgent = headers['user-agent']
  if (userAgent) {
    // Check tablets first: Android tablet agents omit "Mobile", while iPad and
    // some older devices advertise their tablet form factor explicitly.
    if (/(iPad|Tablet|PlayBook|Silk)|(Android(?!.*Mobile))/i.test(userAgent)) {
      return 'Tablet'
    }
    if (
      /(Mobile|iPhone|iPod|BlackBerry|Opera Mini|IEMobile|Kindle|Silk-Accelerated)/i.test(userAgent)
    ) {
      return 'Phone'
    }
    return 'Desktop'
  }

  // Chromium's low-entropy Client Hint fills gaps left by reduced user agents.
  return headers['sec-ch-ua-mobile'] === '?1' ? 'Phone' : 'Desktop'
}

function clientInfo(request: IncomingMessage): RemoteClientInfo {
  const address = request.socket?.remoteAddress ?? 'Unknown address'
  return {
    id: randomUUID(),
    label: clientLabel(request.headers),
    address: address.replace(/^::ffff:/, ''),
  }
}

export function getConnectedClients(): RemoteClientInfo[] {
  return Array.from(clients.values(), (session) => session.info)
}

export function setMainWindow(win: BrowserWindow): void {
  mainWindow = win
}

export function getLocalIP(): string {
  const interfaces = networkInterfaces()
  for (const name of Object.keys(interfaces)) {
    const addrs = interfaces[name]
    if (!addrs) continue
    for (const addr of addrs) {
      if (addr.family === 'IPv4' && !addr.internal) {
        return addr.address
      }
    }
  }
  return '127.0.0.1'
}

function safeSendToClient(client: WebSocket, data: string): boolean {
  if (client.readyState !== WebSocket.OPEN) return false
  if (client.bufferedAmount > WS_MAX_BUFFERED_BYTES) {
    console.warn(
      `[server] Terminating stalled remote client (bufferedAmount=${client.bufferedAmount})`,
    )
    client.terminate()
    return false
  }
  try {
    client.send(data)
    return true
  } catch (error) {
    console.warn('[server] Failed to send remote state update to client:', error)
    return false
  }
}

export function broadcastToClients(message: RemoteStateMessage): boolean {
  const validated = validateRemoteStateMessage(message)
  if (!validated.ok) {
    console.warn('[server] Dropped invalid remote state broadcast:', validated.error)
    return false
  }
  const data = validated.serializedJson
  for (const client of [...clients.keys()]) {
    safeSendToClient(client, data)
  }
  return true
}

export function updateCachedState(state: RemoteFullState): boolean {
  const validated = validateRemoteFullState(state)
  if (!validated.ok) {
    console.warn('[server] Ignored invalid remote full-state update:', validated.error)
    return false
  }
  cachedState = validated.value
  cachedFullStateJson = validated.serializedJson
  return true
}

export function getCachedState(): RemoteFullState | null {
  return cachedState
}

/**
 * Bind `server` to the first port in `ports` that is free.
 *
 * A port already taken raises EADDRINUSE and we move on; anything else (a bad
 * host, a privileged port) is a real failure and propagates, because walking
 * the range would only produce the same error ten more times. A Node server
 * can be re-listened after a failed bind, so one server object is reused
 * across attempts.
 */
export function listenOnFirstFreePort(
  server: Server,
  host: string,
  ports: number[],
): Promise<number> {
  return ports.reduce<Promise<number>>(
    (previous, port) =>
      previous.catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'EADDRINUSE') throw error
        return bind(server, host, port)
      }),
    Promise.reject<number>(
      Object.assign(new Error('No ports were offered'), { code: 'EADDRINUSE' }),
    ),
  )
}

function bind(server: Server, host: string, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const onListening = (): void => {
      server.off('error', onError)
      resolve(port)
    }
    const onError = (error: NodeJS.ErrnoException): void => {
      server.off('listening', onListening)
      reject(error)
    }

    server.once('listening', onListening)
    server.once('error', onError)
    server.listen(port, host)
  })
}

/**
 * Build the Express HTTP application with strict loopback Host validation and
 * distinct security policies for the packaged desktop renderer (`/desktop`)
 * versus the browser remote (`/`).
 */
export function createRemoteExpressApp(options: {
  getBoundPort: () => number | null
  isDev: boolean
  rendererPath: string
  remotePath: string
}): Express {
  const expressApp = express()
  expressApp.disable('x-powered-by')
  // Never trust X-Forwarded-Host / X-Forwarded-For / Forwarded headers.
  expressApp.set('trust proxy', false)

  // Validate Host header on every HTTP request against approved loopback
  // authorities (`127.0.0.1:<port>` or `localhost:<port>`) to block DNS rebinding.
  expressApp.use((req, res, next) => {
    const boundPort = options.getBoundPort()
    if (boundPort === null) {
      res
        .status(503)
        .set('Cache-Control', 'no-store')
        .type('text/plain')
        .send('Service Unavailable')
      return
    }
    const hostCheck = validateLoopbackHostHeader(req.headers.host, boundPort)
    if (!hostCheck.ok) {
      res.status(403).set('Cache-Control', 'no-store').type('text/plain').send('Forbidden')
      return
    }
    res.locals.validatedHost = hostCheck.normalizedHost
    res.setHeader('X-Content-Type-Options', 'nosniff')
    next()
  })

  // In production, serve the renderer build at /desktop/ so the
  // BrowserWindow can load from http://localhost:<port>/desktop/ and
  // get a proper HTTP origin that YouTube accepts for embedding.
  // Keep /desktop separate from the remote CSP so YouTube embedding and
  // local-audio:// playback remain governed by renderer/index.html's CSP.
  if (!options.isDev) {
    expressApp.use('/desktop', express.static(options.rendererPath, { dotfiles: 'ignore' }))
  }

  // Apply restrictive remote CSP and framing protections strictly to non-/desktop routes.
  expressApp.use((req, res, next) => {
    if (req.path === '/desktop' || req.path.startsWith('/desktop/')) {
      next()
      return
    }
    const validatedHost = String(res.locals.validatedHost ?? '')
    res.setHeader('Content-Security-Policy', buildRemoteCspHeader(validatedHost))
    res.setHeader('X-Frame-Options', 'DENY')
    res.setHeader('Referrer-Policy', 'no-referrer')
    // The remote is updated together with the desktop app. Avoid leaving a
    // browser tab on an older HTML/JS shell that cannot render newly-added state.
    res.setHeader('Cache-Control', 'no-store')
    next()
  })

  // Serve browser remote static files
  expressApp.use(express.static(options.remotePath, { dotfiles: 'ignore' }))

  return expressApp
}

function rejectUpgradeSocket(socket: Duplex, statusCode: 403 | 404 | 503): void {
  const statusText =
    statusCode === 404 ? 'Not Found' : statusCode === 503 ? 'Service Unavailable' : 'Forbidden'
  try {
    socket.write(
      `HTTP/1.1 ${statusCode} ${statusText}\r\n` +
        'Connection: close\r\n' +
        'Cache-Control: no-store\r\n' +
        'Content-Type: text/plain; charset=utf-8\r\n' +
        `Content-Length: ${Buffer.byteLength(statusText)}\r\n` +
        '\r\n' +
        statusText,
    )
  } catch {
    // Socket may already be closed.
  }
  socket.destroy()
}

/**
 * Validate and dispatch an incoming HTTP upgrade request to `socketServer`.
 * Rejected requests are terminated before `handleUpgrade` runs, so they never
 * receive cached state or execute commands.
 */
export function handleWebSocketUpgrade(options: {
  request: IncomingMessage
  socket: Duplex
  head: Buffer
  boundPort: number
  socketServer: Pick<WebSocketServer, 'handleUpgrade' | 'emit'>
  activeClientCount: number
  maxClients?: number
}): boolean {
  const result = validateWebSocketUpgradeRequest({
    url: options.request.url,
    headers: options.request.headers,
    boundPort: options.boundPort,
    activeClientCount: options.activeClientCount,
    maxClients: options.maxClients,
  })
  if (!result.ok) {
    rejectUpgradeSocket(options.socket, result.statusCode)
    return false
  }

  options.socketServer.handleUpgrade(options.request, options.socket, options.head, (ws) => {
    options.socketServer.emit('connection', ws, options.request)
  })
  return true
}

function notifyConnectionCount(): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('server:connection-status', {
      connectedClients: clients.size,
      clients: getConnectedClients(),
    })
  }
}

/**
 * Attach lifecycle, rate-limiting, heartbeat-pong, and validated command
 * handling for an accepted WebSocket remote client.
 */
export function registerAcceptedClient(
  ws: WebSocket,
  request: IncomingMessage,
  rateLimitOptions?: { maxMessages?: number; windowMs?: number },
): void {
  const session: ClientSession = {
    info: clientInfo(request),
    isAlive: true,
    rateLimiter: new SlidingWindowRateLimiter(
      rateLimitOptions?.maxMessages ?? WS_RATE_LIMIT_MAX_MESSAGES,
      rateLimitOptions?.windowMs ?? WS_RATE_LIMIT_WINDOW_MS,
    ),
  }
  clients.set(ws, session)
  notifyConnectionCount()

  ws.on('pong', () => {
    session.isAlive = true
  })

  // Send pre-validated, pre-serialized cached state to new connection
  if (cachedFullStateJson) {
    safeSendToClient(ws, cachedFullStateJson)
  }

  ws.on('message', (raw) => {
    if (!session.rateLimiter.allow()) {
      console.warn(`[server] Closing remote client for exceeding message rate limit`)
      ws.close(1008, 'Rate limit exceeded')
      return
    }
    try {
      const parsed: unknown = JSON.parse(raw.toString())
      const command = parseRemoteCommand(parsed)
      if (!command) return
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('remote:command', command)
      }
    } catch {
      // Ignore malformed messages
    }
  })

  ws.on('close', () => {
    if (clients.delete(ws)) {
      notifyConnectionCount()
    }
  })

  ws.on('error', () => {
    if (clients.delete(ws)) {
      notifyConnectionCount()
    }
  })
}

/** Run one heartbeat sweep: terminate unresponsive clients and ping active ones. */
export function runHeartbeatSweep(): void {
  for (const [client, session] of [...clients.entries()]) {
    if (!session.isAlive) {
      clients.delete(client)
      client.terminate()
      notifyConnectionCount()
      continue
    }
    session.isAlive = false
    try {
      client.ping()
    } catch {
      clients.delete(client)
      client.terminate()
      notifyConnectionCount()
    }
  }
}

/** Resolves with the bound port, bind host, and advertised host for remote URLs. */
export async function startServer(): Promise<StartedServerInfo> {
  let boundPort: number | null = null
  const rendererPath = join(__dirname, '../renderer')
  const remotePath = is.dev ? join(__dirname, '../../remote') : join(app.getAppPath(), '../remote')

  const expressApp = createRemoteExpressApp({
    getBoundPort: () => boundPort,
    isDev: is.dev,
    rendererPath,
    remotePath,
  })

  const server = createServer(expressApp)
  httpServer = server

  const config = resolveServerConfig()
  const ports = getPortRange(config)
  const port = await listenOnFirstFreePort(server, config.host, ports)
  boundPort = port

  // Attached only once the port is ours, using `noServer: true` so every
  // WebSocket upgrade passes strict Host, endpoint, Origin, and client-limit
  // validation before `ws` completes the handshake.
  const socketServer = new WebSocketServer({ noServer: true, maxPayload: WS_MAX_PAYLOAD })
  wss = socketServer

  server.on('upgrade', (request, socket, head) => {
    handleWebSocketUpgrade({
      request,
      socket,
      head,
      boundPort: port,
      socketServer,
      activeClientCount: clients.size,
      maxClients: MAX_WS_CLIENTS,
    })
  })

  // Past the initial bind there is nowhere to return an error to. Log both,
  // rather than letting an unhandled 'error' event take the process down.
  server.on('error', (err) => {
    console.error('[server] Server error:', err)
  })
  socketServer.on('error', (err) => {
    console.error('[server] WebSocket server error:', err)
  })

  socketServer.on('connection', (ws, request) => {
    registerAcceptedClient(ws, request)
  })

  heartbeatTimer = setInterval(runHeartbeatSweep, WS_HEARTBEAT_INTERVAL_MS)
  heartbeatTimer.unref?.()

  if (port !== config.defaultPort) {
    console.log(`[server] Port ${config.defaultPort} was in use, fell back to ${port}`)
  }
  console.log(`[server] Listening on http://${config.host}:${port}`)
  return {
    port,
    host: config.host,
    advertisedHost: getAdvertisedHost(config.host),
  }
}

export function stopServer(): void {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer)
    heartbeatTimer = null
  }

  for (const client of clients.keys()) {
    client.close()
  }
  clients.clear()

  wss?.close()
  wss = null

  httpServer?.close()
  httpServer = null
}
