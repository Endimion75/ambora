import { createReadStream, statSync } from 'node:fs'
import { extname } from 'node:path'
import { Readable } from 'node:stream'
import { tokenFromLocalAudioUrl } from '../shared/localAudioUrl'

const ALLOWED_METHODS = 'GET, HEAD, OPTIONS'
const EXPOSED_CORS_HEADERS = 'Accept-Ranges, Content-Range, Content-Length, Content-Type'
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]'])

export interface DesktopRendererTarget {
  url: string
  origin: string
}

export interface LocalAudioFsOps {
  statSync: typeof statSync
  createReadStream: typeof createReadStream
}

/**
 * Electron 45+ attaches browser-provided `initiatorOrigin` to `protocol.handle`
 * Request objects (`https://example.com`, `'null'` for opaque origins, or absent
 * for browser-initiated requests).
 */
export type LocalAudioProtocolRequest = Request & {
  initiatorOrigin?: string | null
}

export interface LocalAudioProtocolOptions {
  trustedOrigin: string
  resolveFilePath: (token: string) => string | undefined
  fsOps?: LocalAudioFsOps
}

/**
 * Validate that a URL uses http: on a loopback host with no embedded credentials.
 */
function parseLoopbackHttpUrl(rawUrl: string, label: string): URL {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    throw new Error(`Invalid ${label}: "${rawUrl}"`)
  }

  if (parsed.protocol !== 'http:') {
    throw new Error(`Unsupported ${label} protocol "${parsed.protocol}"; expected "http:"`)
  }
  if (!LOOPBACK_HOSTS.has(parsed.hostname)) {
    throw new Error(`Refusing non-loopback ${label} host "${parsed.hostname}"`)
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new Error(`Refusing ${label} containing embedded credentials`)
  }

  return parsed
}

/**
 * Resolve the single authoritative desktop renderer URL and its exact origin.
 *
 * Development uses Vite's ELECTRON_RENDERER_URL (validated to stay on loopback
 * http:); packaged builds load from the local Express server at
 * `http://localhost:<port>/desktop/`.
 */
export function resolveDesktopRendererTarget(options: {
  isDev: boolean
  rendererUrlEnv?: string
  serverPort: number
}): DesktopRendererTarget {
  if (options.isDev && options.rendererUrlEnv) {
    const parsed = parseLoopbackHttpUrl(options.rendererUrlEnv, 'ELECTRON_RENDERER_URL')
    return {
      url: parsed.toString(),
      origin: parsed.origin,
    }
  }

  if (
    !Number.isInteger(options.serverPort) ||
    options.serverPort < 1 ||
    options.serverPort > 65535
  ) {
    throw new Error(`Invalid local server port: ${String(options.serverPort)}`)
  }

  const url = `http://localhost:${options.serverPort}/desktop/`
  return {
    url,
    origin: `http://localhost:${options.serverPort}`,
  }
}

/**
 * Map a file extension to a media MIME type so the renderer's <audio>
 * element / FFmpeg demuxer gets an accurate content type.
 */
export function audioMimeForPath(filePath: string): string {
  switch (extname(filePath).toLowerCase()) {
    case '.mp3':
      return 'audio/mpeg'
    case '.m4a':
    case '.aac':
    case '.mp4':
      return 'audio/mp4'
    case '.flac':
      return 'audio/flac'
    case '.ogg':
    case '.oga':
      return 'audio/ogg'
    case '.opus':
      return 'audio/opus'
    case '.wav':
      return 'audio/wav'
    case '.webm':
      return 'audio/webm'
    default:
      return 'application/octet-stream'
  }
}

/**
 * Build the `protocol.handle('local-audio', ...)` request handler.
 *
 * Security invariants:
 * - Validates Electron's browser-provided `request.initiatorOrigin` against the
 *   exact configured trusted desktop origin before any token lookup or
 *   filesystem access (missing, opaque, null, or untrusted initiators receive
 *   403 with no ACAO).
 * - Rejects any conflicting HTTP `Origin` header when present, without requiring
 *   the HTTP `Origin` header when the trusted `initiatorOrigin` is verified.
 * - Never derives trust from `Referer`, HTTP `Origin`, or renderer-supplied
 *   values, and never emits wildcard `Access-Control-Allow-Origin: *`.
 * - Explicitly restricts HTTP methods to GET, HEAD, and OPTIONS; preflight
 *   requests return 204 without touching the filesystem.
 * - Origin checks complement — and do not replace — opaque token registration
 *   (`resolveFilePath`).
 */
export function createLocalAudioProtocolHandler(
  options: LocalAudioProtocolOptions,
): (request: LocalAudioProtocolRequest) => Response {
  const parsedTrusted = parseLoopbackHttpUrl(options.trustedOrigin, 'trusted renderer origin')
  if (parsedTrusted.origin !== options.trustedOrigin) {
    throw new Error(`Trusted renderer origin must be an origin only: "${options.trustedOrigin}"`)
  }
  const trustedOrigin = parsedTrusted.origin
  const fsOps: LocalAudioFsOps = options.fsOps ?? { statSync, createReadStream }

  return (request: LocalAudioProtocolRequest): Response => {
    const initiatorOrigin =
      typeof request.initiatorOrigin === 'string' ? request.initiatorOrigin : null
    const requestOrigin = request.headers.get('origin')

    if (
      initiatorOrigin === null ||
      initiatorOrigin.length === 0 ||
      initiatorOrigin === 'null' ||
      initiatorOrigin !== trustedOrigin ||
      (requestOrigin !== null && requestOrigin !== trustedOrigin)
    ) {
      return new Response('Forbidden', {
        status: 403,
        headers: {
          'Cache-Control': 'no-store',
          Vary: 'Origin',
        },
      })
    }

    // Present on every authorised response, including errors: without it a
    // fetch() caller sees a generic "Failed to fetch" instead of the status.
    // no-store: concurrent HTMLAudio / fetch consumers share a token path;
    // caching by URL can poison a load after another consumer aborts.
    const corsHeaders: Record<string, string> = {
      'Access-Control-Allow-Origin': trustedOrigin,
      'Access-Control-Expose-Headers': EXPOSED_CORS_HEADERS,
      Vary: 'Origin',
      'Cache-Control': 'no-store',
    }

    const method = (request.method || 'GET').toUpperCase()
    if (method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: {
          ...corsHeaders,
          'Access-Control-Allow-Methods': ALLOWED_METHODS,
          'Access-Control-Allow-Headers': 'Range',
        },
      })
    }

    if (method !== 'GET' && method !== 'HEAD') {
      return new Response('Method Not Allowed', {
        status: 405,
        headers: {
          ...corsHeaders,
          Allow: ALLOWED_METHODS,
        },
      })
    }

    // Ignore ?r= nonce (and any other query) — identity is the path token only.
    // See tokenFromLocalAudioUrl: with standard:true, Chromium may place the
    // token in hostname for legacy /// URLs; canonical form is //media/<token>.
    const token = tokenFromLocalAudioUrl(request.url)
    const filePath = token ? options.resolveFilePath(token) : undefined
    if (!filePath) {
      return new Response(method === 'HEAD' ? null : 'Not found', {
        status: 404,
        headers: corsHeaders,
      })
    }

    let fileSize: number
    try {
      const stats = fsOps.statSync(filePath)
      if (!stats.isFile()) {
        return new Response(method === 'HEAD' ? null : 'Not found', {
          status: 404,
          headers: corsHeaders,
        })
      }
      fileSize = stats.size
    } catch {
      return new Response(method === 'HEAD' ? null : 'Not found', {
        status: 404,
        headers: corsHeaders,
      })
    }

    const contentType = audioMimeForPath(filePath)
    const toWebStream = (start: number, end: number): ReadableStream =>
      Readable.toWeb(fsOps.createReadStream(filePath, { start, end })) as unknown as ReadableStream

    // Honor HTTP Range requests. Chromium's <audio> element / FFmpeg demuxer
    // relies on range requests to seek and to progressively read the file;
    // returning the whole file (200) for a range request causes intermittent
    // PIPELINE_ERROR_READ ("data source error") on some files.
    const rangeHeader = request.headers.get('range')
    if (rangeHeader) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim())
      if (match && (match[1] !== '' || match[2] !== '')) {
        let start: number
        let end: number
        if (match[1] === '') {
          // Suffix range: last N bytes.
          start = Math.max(0, fileSize - Number(match[2]))
          end = fileSize - 1
        } else {
          start = Number(match[1])
          end = match[2] === '' ? fileSize - 1 : Math.min(Number(match[2]), fileSize - 1)
        }

        if (start > end || start >= fileSize) {
          return new Response(method === 'HEAD' ? null : 'Range Not Satisfiable', {
            status: 416,
            headers: { ...corsHeaders, 'Content-Range': `bytes */${fileSize}` },
          })
        }

        return new Response(method === 'HEAD' ? null : toWebStream(start, end), {
          status: 206,
          headers: {
            ...corsHeaders,
            'Content-Type': contentType,
            'Content-Length': String(end - start + 1),
            'Content-Range': `bytes ${start}-${end}/${fileSize}`,
            'Accept-Ranges': 'bytes',
          },
        })
      }
    }

    // No (or unparseable) range: return the whole file, but advertise range
    // support so the media pipeline knows it may seek on later requests.
    const body = method === 'HEAD' || fileSize === 0 ? null : toWebStream(0, fileSize - 1)
    return new Response(body, {
      status: 200,
      headers: {
        ...corsHeaders,
        'Content-Type': contentType,
        'Content-Length': String(fileSize),
        'Accept-Ranges': 'bytes',
      },
    })
  }
}
