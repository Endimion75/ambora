import { createServer, type IncomingMessage, type Server } from 'http'
import { randomUUID } from 'node:crypto'
import { join } from 'path'
import { networkInterfaces } from 'os'
import express from 'express'
import { WebSocketServer, WebSocket } from 'ws'
import { app, BrowserWindow } from 'electron'
import { is } from '@electron-toolkit/utils'
import type { RemoteClientInfo, RemoteFullState, RemoteStateMessage } from '../shared/types'
import { parseRemoteCommand } from '../shared/remoteCommand'
import {
  validateRemoteFullState,
  validateRemoteStateMessage,
} from '../shared/remoteStateValidation'

/**
 * Preferred port. Tried first on every launch so a phone that bookmarked the
 * pairing URL keeps working, rather than chasing an ephemeral port each time.
 */
export const DEFAULT_PORT = 3000
/** Dedicated development port range to avoid colliding with an installed production instance. */
export const DEV_DEFAULT_PORT = 3100
/** Consecutive ports tried, starting at the active default port, before giving up. */
export const PORT_ATTEMPTS = 10
export const LOOPBACK_HOST = '127.0.0.1'
export const LAN_HOST = '0.0.0.0'
/** Drop oversized remote messages (commands are tiny JSON). */
const WS_MAX_PAYLOAD = 64 * 1024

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

function isTruthyEnvFlag(value: string | undefined): boolean {
  if (!value) return false
  const normalized = value.trim().toLowerCase()
  return normalized === '1' || normalized === 'true'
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
 * (`127.0.0.1` on 3100..3109) bind strictly to loopback by default so the
 * initial personal release never exposes the unauthenticated remote server to
 * the LAN while preserving desktop renderer loading and host-browser remote
 * access across disjoint port ranges.
 *
 * Packaged production ignores development environment overrides (`AMBORA_DEV_*`)
 * and does not enable LAN binding. Development retains explicit
 * `AMBORA_DEV_ALLOW_LAN=1` opt-in for controlled LAN testing only.
 */
export function resolveServerConfig(options?: {
  isPackaged?: boolean
  env?: NodeJS.ProcessEnv
}): ServerNetworkConfig {
  const isPackaged = options?.isPackaged ?? app.isPackaged
  if (isPackaged) {
    return {
      host: LOOPBACK_HOST,
      defaultPort: DEFAULT_PORT,
      portAttempts: PORT_ATTEMPTS,
      allowLan: false,
    }
  }

  const env = options?.env ?? process.env
  const allowLan = isTruthyEnvFlag(env.AMBORA_DEV_ALLOW_LAN)
  return {
    host: allowLan ? LAN_HOST : LOOPBACK_HOST,
    defaultPort: DEV_DEFAULT_PORT,
    portAttempts: PORT_ATTEMPTS,
    allowLan,
  }
}

export function getAdvertisedHost(bindHost: string): string {
  return bindHost === LOOPBACK_HOST ? LOOPBACK_HOST : getLocalIP()
}

let httpServer: ReturnType<typeof createServer> | null = null
let wss: WebSocketServer | null = null
let cachedState: RemoteFullState | null = null
let cachedFullStateJson: string | null = null
let mainWindow: BrowserWindow | null = null

const clients = new Map<WebSocket, RemoteClientInfo>()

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
  const address = request.socket.remoteAddress ?? 'Unknown address'
  return {
    id: randomUUID(),
    label: clientLabel(request.headers),
    address: address.replace(/^::ffff:/, ''),
  }
}

export function getConnectedClients(): RemoteClientInfo[] {
  return Array.from(clients.values())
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

export function broadcastToClients(message: RemoteStateMessage): boolean {
  const validated = validateRemoteStateMessage(message)
  if (!validated.ok) {
    console.warn('[server] Dropped invalid remote state broadcast:', validated.error)
    return false
  }
  const data = validated.serializedJson
  for (const client of clients.keys()) {
    if (client.readyState === WebSocket.OPEN) {
      try {
        client.send(data)
      } catch (error) {
        console.warn('[server] Failed to send remote state update to client:', error)
      }
    }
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

/** Resolves with the bound port, bind host, and advertised host for remote URLs. */
export async function startServer(): Promise<StartedServerInfo> {
  const expressApp = express()

  // In production, serve the renderer build at /desktop/ so the
  // BrowserWindow can load from http://localhost:<port>/desktop/ and
  // get a proper HTTP origin that YouTube accepts for embedding.
  if (!is.dev) {
    const rendererPath = join(__dirname, '../renderer')
    expressApp.use('/desktop', express.static(rendererPath))
  }

  // Serve phone remote static files
  const remotePath = is.dev ? join(__dirname, '../../remote') : join(app.getAppPath(), '../remote')

  // The remote is updated together with the desktop app. Avoid leaving a
  // phone on an older HTML/JS shell that cannot render newly-added state.
  expressApp.use(
    express.static(remotePath, {
      setHeaders(response) {
        response.setHeader('Cache-Control', 'no-store')
      },
    }),
  )

  const server = createServer(expressApp)
  httpServer = server

  const config = resolveServerConfig()
  const ports = getPortRange(config)
  const port = await listenOnFirstFreePort(server, config.host, ports)

  // Attached only once the port is ours. `ws` forwards the HTTP server's
  // 'error' to the WebSocketServer, which has no error listener of its own, so
  // attaching it before the bind turns a survivable EADDRINUSE into an uncaught
  // exception: the main process event loop dies, no window is ever created, and
  // nothing is logged. That is the silent no-window launch in #47.
  const socketServer = new WebSocketServer({ server, maxPayload: WS_MAX_PAYLOAD })
  wss = socketServer

  // Past the initial bind there is nowhere to return an error to. Log both,
  // rather than letting an unhandled 'error' event take the process down.
  server.on('error', (err) => {
    console.error('[server] Server error:', err)
  })
  socketServer.on('error', (err) => {
    console.error('[server] WebSocket server error:', err)
  })

  function notifyConnectionCount(): void {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('server:connection-status', {
        connectedClients: clients.size,
        clients: getConnectedClients(),
      })
    }
  }

  socketServer.on('connection', (ws, request) => {
    clients.set(ws, clientInfo(request))
    notifyConnectionCount()

    // Send pre-validated, pre-serialized cached state to new connection
    if (cachedFullStateJson) {
      try {
        ws.send(cachedFullStateJson)
      } catch (error) {
        console.warn('[server] Failed to send cached remote state to new client:', error)
      }
    }

    ws.on('message', (raw) => {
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
      clients.delete(ws)
      notifyConnectionCount()
    })
  })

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
  for (const client of clients.keys()) {
    client.close()
  }
  clients.clear()

  wss?.close()
  wss = null

  httpServer?.close()
  httpServer = null
}
