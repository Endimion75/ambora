import type { IncomingHttpHeaders } from 'http'

/** Expected WebSocket endpoint path used by `remote/remote.js` (`ws://${location.host}`). */
export const REMOTE_WS_PATH = '/'

/**
 * Maximum concurrent WebSocket remote connections.
 * Personal local browser remote usage normally uses 1–2 tabs; 8 provides
 * comfortable multi-tab headroom while bounding memory and broadcast work.
 */
export const MAX_WS_CLIENTS = 8

/**
 * Per-connection message rate limit.
 * Remote sliders throttle `input` to 10 msgs/sec per slider plus `change` on
 * release; 40 messages per 1-second window accommodates simultaneous slider
 * drags and rapid soundboard/pad taps while stopping command floods.
 */
export const WS_RATE_LIMIT_MAX_MESSAGES = 40
export const WS_RATE_LIMIT_WINDOW_MS = 1_000

/**
 * Heartbeat interval for pruning dead/half-open WebSocket connections so stale
 * tabs cannot permanently occupy connection slots.
 */
export const WS_HEARTBEAT_INTERVAL_MS = 30_000

/**
 * Maximum queued outbound bytes per WebSocket client before terminating a
 * stalled reader so slow/unresponsive clients cannot cause unbounded heap growth.
 */
export const WS_MAX_BUFFERED_BYTES = 1024 * 1024

const LOOPBACK_HOSTNAMES = new Set(['127.0.0.1', 'localhost'])

export type HostValidationResult =
  | { ok: true; normalizedHost: string; hostname: string; port: number }
  | { ok: false; reason: string }

export type WebSocketUpgradeValidationResult =
  | { ok: true; normalizedHost: string; origin: string }
  | { ok: false; statusCode: 403 | 404 | 503; reason: string }

/**
 * Validate an HTTP `Host` header against approved IPv4 loopback authorities
 * (`127.0.0.1:<boundPort>` and `localhost:<boundPort>`) matching the actual
 * bound server port. Never consults forwarded headers (`X-Forwarded-Host`, etc.).
 */
export function validateLoopbackHostHeader(
  rawHost: string | string[] | undefined,
  boundPort: number,
): HostValidationResult {
  if (!Number.isInteger(boundPort) || boundPort < 1 || boundPort > 65535) {
    return { ok: false, reason: 'Invalid bound server port' }
  }
  if (typeof rawHost !== 'string' || rawHost.length === 0) {
    return { ok: false, reason: 'Missing Host header' }
  }
  // Reject whitespace, credentials, path/query separators, comma-joined lists, or control chars.
  // eslint-disable-next-line no-control-regex
  if (/[\s,/@?#\\]|[\x00-\x1f\x7f]/.test(rawHost)) {
    return { ok: false, reason: 'Malformed Host header' }
  }

  const colonIdx = rawHost.indexOf(':')
  if (colonIdx <= 0 || colonIdx !== rawHost.lastIndexOf(':')) {
    return { ok: false, reason: 'Host header must specify host:port' }
  }

  const hostname = rawHost.slice(0, colonIdx).toLowerCase()
  const portText = rawHost.slice(colonIdx + 1)

  if (!LOOPBACK_HOSTNAMES.has(hostname)) {
    return { ok: false, reason: 'Host header is not an approved loopback authority' }
  }
  if (!/^\d{1,5}$/.test(portText) || (portText.length > 1 && portText.startsWith('0'))) {
    return { ok: false, reason: 'Malformed port in Host header' }
  }

  const port = Number(portText)
  if (port !== boundPort) {
    return { ok: false, reason: 'Host header port does not match bound server port' }
  }

  return {
    ok: true,
    normalizedHost: `${hostname}:${port}`,
    hostname,
    port,
  }
}

/**
 * Validate a browser `Origin` header as an exact match for `http://<normalizedHost>`.
 * Rejects missing, multi-value, opaque (`null`), malformed, HTTPS/non-HTTP,
 * foreign, or host/port-mismatched origins.
 */
export function validateExactSameOrigin(
  rawOrigin: string | string[] | undefined,
  normalizedHost: string,
): { ok: true; origin: string } | { ok: false; reason: string } {
  if (typeof rawOrigin !== 'string' || rawOrigin.length === 0) {
    return { ok: false, reason: 'Missing Origin header' }
  }
  if (rawOrigin === 'null') {
    return { ok: false, reason: 'Opaque Origin header is not allowed' }
  }
  // Reject whitespace or control characters before URL parsing.
  // eslint-disable-next-line no-control-regex
  if (/[\s\x00-\x1f\x7f]/.test(rawOrigin)) {
    return { ok: false, reason: 'Malformed Origin header' }
  }

  let parsed: URL
  try {
    parsed = new URL(rawOrigin)
  } catch {
    return { ok: false, reason: 'Malformed Origin header' }
  }

  if (parsed.protocol !== 'http:') {
    return { ok: false, reason: 'Unsupported Origin protocol' }
  }
  if (parsed.username !== '' || parsed.password !== '') {
    return { ok: false, reason: 'Origin header must not contain credentials' }
  }
  if (parsed.pathname !== '/' || parsed.search !== '' || parsed.hash !== '') {
    return { ok: false, reason: 'Origin header must not contain path, query, or hash' }
  }
  if (rawOrigin.toLowerCase() !== parsed.origin) {
    return { ok: false, reason: 'Origin header must be a bare canonical origin' }
  }

  const expectedOrigin = `http://${normalizedHost}`
  if (parsed.origin !== expectedOrigin) {
    return { ok: false, reason: 'Origin does not match approved Host authority' }
  }

  return { ok: true, origin: parsed.origin }
}

/**
 * Validate a WebSocket HTTP upgrade request before handing off to `ws`.
 *
 * Enforces:
 * 1. Approved loopback `Host` matching the actual bound port.
 * 2. Exact expected endpoint path (`/`).
 * 3. Exact same-origin browser `Origin` (`http://<normalizedHost>`).
 * 4. Active connection limit (`maxClients`).
 *
 * Ignores `X-Forwarded-Host`, `X-Forwarded-Proto`, `X-Forwarded-For`,
 * `Forwarded`, and `Referer`.
 */
export function validateWebSocketUpgradeRequest(options: {
  url: string | undefined
  headers: IncomingHttpHeaders
  boundPort: number
  activeClientCount: number
  maxClients?: number
}): WebSocketUpgradeValidationResult {
  const hostResult = validateLoopbackHostHeader(options.headers.host, options.boundPort)
  if (!hostResult.ok) {
    return { ok: false, statusCode: 403, reason: hostResult.reason }
  }

  if (options.url !== REMOTE_WS_PATH) {
    return { ok: false, statusCode: 404, reason: 'Unexpected WebSocket endpoint' }
  }

  const originResult = validateExactSameOrigin(options.headers.origin, hostResult.normalizedHost)
  if (!originResult.ok) {
    return { ok: false, statusCode: 403, reason: originResult.reason }
  }

  const limit = options.maxClients ?? MAX_WS_CLIENTS
  if (options.activeClientCount >= limit) {
    return { ok: false, statusCode: 503, reason: 'Too many remote connections' }
  }

  return {
    ok: true,
    normalizedHost: hostResult.normalizedHost,
    origin: originResult.origin,
  }
}

/**
 * Build a restrictive Content-Security-Policy for the browser remote interface
 * (kept strictly separate from the desktop renderer's YouTube/local-audio CSP).
 *
 * Preserves remote.js's inline styling (`style-src 'self' 'unsafe-inline'`)
 * and same-host WebSocket connectivity (`connect-src 'self' ws://<host>`),
 * while blocking inline scripts, framing, plugins, and external resources.
 */
export function buildRemoteCspHeader(normalizedHost: string): string {
  return [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    `connect-src 'self' ws://${normalizedHost}`,
    "font-src 'none'",
    "media-src 'none'",
    "object-src 'none'",
    "frame-src 'none'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ')
}

/**
 * Simple sliding-window message rate limiter per WebSocket connection.
 */
export class SlidingWindowRateLimiter {
  private readonly timestamps: number[] = []

  constructor(
    private readonly maxMessages: number = WS_RATE_LIMIT_MAX_MESSAGES,
    private readonly windowMs: number = WS_RATE_LIMIT_WINDOW_MS,
  ) {}

  allow(nowMs: number = Date.now()): boolean {
    const cutoff = nowMs - this.windowMs
    while (this.timestamps.length > 0 && this.timestamps[0] <= cutoff) {
      this.timestamps.shift()
    }
    if (this.timestamps.length >= this.maxMessages) {
      return false
    }
    this.timestamps.push(nowMs)
    return true
  }
}
