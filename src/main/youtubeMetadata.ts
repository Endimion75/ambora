import { net } from 'electron'
import { buildCanonicalYouTubeWatchUrl, parseYouTubeVideoId } from '../shared/youtubeUrl'

/** Bounded timeout for YouTube oEmbed metadata lookups. */
export const YOUTUBE_OEMBED_TIMEOUT_MS = 5_000
/** Maximum accepted oEmbed JSON response size (typical response is ~0.5–2 KiB). */
export const MAX_YOUTUBE_OEMBED_BYTES = 64 * 1024
/** Maximum accepted title string length (YouTube titles are capped at 100 chars). */
export const MAX_YOUTUBE_TITLE_LENGTH = 500

// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/

export type YouTubeFetchFn = (
  input: string,
  init?: RequestInit & { bypassCustomProtocolHandlers?: boolean },
) => Promise<Response>

export interface FetchYouTubeTitleOptions {
  fetchFn?: YouTubeFetchFn
  timeoutMs?: number
  maxBytes?: number
}

function parseContentLength(header: string | null): number | null {
  if (!header) return null
  if (!/^\d+$/.test(header.trim())) return null
  const parsed = Number.parseInt(header.trim(), 10)
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null
}

async function readBoundedResponseText(
  response: Response,
  maxBytes: number,
  controller: AbortController,
): Promise<string | null> {
  const declaredLength = parseContentLength(response.headers?.get?.('content-length') ?? null)
  if (declaredLength !== null && declaredLength > maxBytes) {
    try {
      await response.body?.cancel()
    } catch {
      // Ignore cancellation errors
    }
    return null
  }

  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let totalBytes = 0
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (!value) continue
        totalBytes += value.byteLength
        if (totalBytes > maxBytes) {
          controller.abort()
          await reader.cancel().catch(() => undefined)
          return null
        }
        chunks.push(value)
      }
    } finally {
      reader.releaseLock()
    }
    return Buffer.concat(chunks, totalBytes).toString('utf8')
  }

  // Fallback for minimal Response mocks without a ReadableStream body.
  const text = await response.text()
  if (Buffer.byteLength(text, 'utf8') > maxBytes) {
    return null
  }
  return text
}

function validateOEmbedTitle(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (trimmed.length === 0 || trimmed.length > MAX_YOUTUBE_TITLE_LENGTH) return null
  if (CONTROL_CHAR_RE.test(trimmed)) return null
  return trimmed
}

/**
 * Validate a YouTube URL, construct a canonical oEmbed request from the
 * validated video ID, and fetch the video title with strict duration,
 * redirect, response-size, and output validation.
 *
 * Invalid inputs return `null` immediately without issuing any network request.
 */
export async function fetchYouTubeTitle(
  videoUrl: unknown,
  options?: FetchYouTubeTitleOptions,
): Promise<string | null> {
  const videoId = parseYouTubeVideoId(videoUrl)
  if (!videoId) {
    return null
  }

  const canonicalWatchUrl = buildCanonicalYouTubeWatchUrl(videoId)
  const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(canonicalWatchUrl)}&format=json`

  const fetchFn: YouTubeFetchFn = options?.fetchFn ?? ((input, init) => net.fetch(input, init))
  const timeoutMs = options?.timeoutMs ?? YOUTUBE_OEMBED_TIMEOUT_MS
  const maxBytes = options?.maxBytes ?? MAX_YOUTUBE_OEMBED_BYTES

  const controller = new AbortController()
  const timer = setTimeout(() => {
    controller.abort()
  }, timeoutMs)

  try {
    const response = await fetchFn(oembedUrl, {
      method: 'GET',
      signal: controller.signal,
      redirect: 'error',
      headers: { Accept: 'application/json' },
      bypassCustomProtocolHandlers: true,
    })

    if (!response.ok || response.status < 200 || response.status >= 300) {
      try {
        await response.body?.cancel()
      } catch {
        // Ignore body cancel errors
      }
      return null
    }

    const rawBody = await readBoundedResponseText(response, maxBytes, controller)
    if (rawBody === null) return null

    const parsed: unknown = JSON.parse(rawBody)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return null
    }
    return validateOEmbedTitle((parsed as Record<string, unknown>).title)
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}
