/** Maximum accepted YouTube URL length (generous for playlist/tracking query params). */
export const MAX_YOUTUBE_URL_LENGTH = 2048

const YOUTUBE_VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/

// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\x00-\x1f]/

const STANDARD_YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
])

const SHORT_YOUTUBE_HOSTS = new Set(['youtu.be'])

/**
 * Strictly validate a YouTube URL and extract its 11-character video ID.
 *
 * Supported formats:
 * - `https://www.youtube.com/watch?v=<id>` (and `youtube.com`, `m.youtube.com`, `music.youtube.com`)
 * - `https://www.youtube.com/embed/<id>`
 * - `https://www.youtube.com/shorts/<id>`
 * - `https://www.youtube.com/live/<id>`
 * - `https://youtu.be/<id>`
 * (`http:` is also accepted on input; outbound oEmbed requests always use canonical `https://www.youtube.com/watch?v=<id>`.)
 *
 * Rejects non-strings, overly long URLs, control chars, non-HTTP(S) schemes,
 * embedded credentials, explicit custom ports, spoofed hostnames, and invalid IDs.
 */
export function parseYouTubeVideoId(rawUrl: unknown): string | null {
  if (typeof rawUrl !== 'string') return null
  const trimmed = rawUrl.trim()
  if (trimmed.length === 0 || trimmed.length > MAX_YOUTUBE_URL_LENGTH) return null
  if (CONTROL_CHAR_RE.test(trimmed)) return null

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return null
  }

  // Reject embedded credentials (`user:pass@youtube.com`) and explicit custom ports.
  if (parsed.username !== '' || parsed.password !== '' || parsed.port !== '') {
    return null
  }

  const host = parsed.hostname.toLowerCase()

  if (SHORT_YOUTUBE_HOSTS.has(host)) {
    const match = parsed.pathname.match(/^\/([A-Za-z0-9_-]{11})\/?$/)
    return match ? match[1] : null
  }

  if (STANDARD_YOUTUBE_HOSTS.has(host)) {
    if (parsed.pathname === '/watch' || parsed.pathname === '/watch/') {
      const values = parsed.searchParams.getAll('v')
      if (values.length === 0) return null
      const candidate = values[0]
      if (!YOUTUBE_VIDEO_ID_RE.test(candidate)) return null
      // Reject conflicting duplicate `v` parameters.
      if (values.some((v) => v !== candidate)) return null
      return candidate
    }

    const pathMatch = parsed.pathname.match(/^\/(?:embed|shorts|live)\/([A-Za-z0-9_-]{11})\/?$/)
    return pathMatch ? pathMatch[1] : null
  }

  return null
}

/**
 * Construct a canonical YouTube watch URL from a validated 11-char video ID.
 */
export function buildCanonicalYouTubeWatchUrl(videoId: string): string {
  if (!YOUTUBE_VIDEO_ID_RE.test(videoId)) {
    throw new Error('Invalid YouTube video ID')
  }
  return `https://www.youtube.com/watch?v=${videoId}`
}
