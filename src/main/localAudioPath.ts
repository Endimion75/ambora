import { posix, win32 } from 'node:path'

/**
 * Single source of truth for supported local audio extensions and their
 * corresponding MIME types served by `local-audio://`.
 */
export const SUPPORTED_AUDIO_MIME_BY_EXTENSION = {
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.opus': 'audio/opus',
  '.flac': 'audio/flac',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/mp4',
  '.mp4': 'audio/mp4',
  '.webm': 'audio/webm',
} as const

export type SupportedAudioExtension = keyof typeof SUPPORTED_AUDIO_MIME_BY_EXTENSION

export const SUPPORTED_AUDIO_EXTENSIONS: ReadonlySet<string> = new Set(
  Object.keys(SUPPORTED_AUDIO_MIME_BY_EXTENSION),
)

/**
 * Maximum accepted path length (generous for deep media libraries on external
 * drives while rejecting pathological IPC payloads).
 */
const MAX_AUDIO_PATH_LENGTH = 4096

/** Matches URI/protocol prefixes such as `http:`, `https:`, `file:`, `concat:`, `pipe:`. */
const URI_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/

/** Matches an absolute Windows drive-rooted path such as `C:\...` or `D:/...`. */
const WINDOWS_DRIVE_ROOT_RE = /^[a-zA-Z]:[\\/]/

/**
 * Matches Microsoft's documented Windows reserved DOS device names (case-
 * insensitive, including superscript digits ¹²³ for COM/LPT, ignoring any
 * extension or trailing dots/spaces).
 */
const WINDOWS_RESERVED_DEVICE_RE = /^(?:CON|PRN|AUX|NUL|(?:COM|LPT)[0-9\u00b9\u00b2\u00b3])$/i

/**
 * Matches prohibited Windows filename characters (`< > : " | ? *`). Path
 * separators (`\` and `/`) are split prior to per-segment validation, and ASCII
 * control characters (`0x00–0x1f`) are rejected by `CONTROL_CHAR_RE`.
 */
const WINDOWS_PROHIBITED_CHAR_RE = /[<>:"|?*]/

/** Matches ASCII control characters including NUL (`\x00`–`\x1f`). */
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\x00-\x1f]/

export type LocalAudioPathValidationResult =
  | { ok: true; filePath: string; extension: SupportedAudioExtension }
  | { ok: false; reason: string }

/**
 * Map a file extension to a media MIME type so Chromium's `<audio>` element
 * and FFmpeg demuxer receive an accurate Content-Type header.
 */
export function audioMimeForPath(filePath: string): string {
  const ext = (
    filePath.includes('\\') ? win32.extname(filePath) : posix.extname(filePath)
  ).toLowerCase()
  return (
    (SUPPORTED_AUDIO_MIME_BY_EXTENSION as Record<string, string>)[ext] ?? 'application/octet-stream'
  )
}

/**
 * Validate and normalize a local audio file path without touching the
 * filesystem (so saved campaigns referencing temporarily disconnected drives
 * still register cleanly and fail gracefully at read/playback time).
 *
 * Security notes:
 * - Rejects FFmpeg protocol URIs, relative paths, NUL/control chars, direct
 *   UNC network paths (`\\server\share`, `//server/share`), Windows device
 *   namespaces (`\\.\`, `\\?\`), Windows reserved device names, NTFS Alternate
 *   Data Stream (`:`) syntax, and unsupported file extensions.
 * - Extension validation limits accidental/abusive exposure of non-audio files
 *   but does NOT prove file-content authenticity or user authorisation.
 * - Mapped drive letters and user-created filesystem links may still resolve
 *   to network-backed storage at the OS layer.
 */
export function validateLocalAudioPath(
  rawPath: unknown,
  platform: NodeJS.Platform = process.platform,
): LocalAudioPathValidationResult {
  if (typeof rawPath !== 'string' || rawPath.trim().length === 0) {
    return { ok: false, reason: 'Missing audio file path' }
  }

  if (rawPath.length > MAX_AUDIO_PATH_LENGTH) {
    return { ok: false, reason: 'Audio file path is too long' }
  }

  if (CONTROL_CHAR_RE.test(rawPath)) {
    return { ok: false, reason: 'Audio file path contains invalid control characters' }
  }

  const isWindows = platform === 'win32'

  // Reject FFmpeg protocol/URI schemes on every platform (on Windows, allow
  // only a single-letter drive prefix followed immediately by `\` or `/`).
  if (URI_SCHEME_RE.test(rawPath)) {
    if (!isWindows || !WINDOWS_DRIVE_ROOT_RE.test(rawPath)) {
      return { ok: false, reason: 'Protocol URLs are not permitted for local audio files' }
    }
  }

  if (isWindows) {
    // Reject direct UNC shares (`\\host\share`, `//host/share`) and Windows
    // device/extended namespaces (`\\.\...`, `\\?\...`).
    if (rawPath.startsWith('\\\\') || rawPath.startsWith('//')) {
      return { ok: false, reason: 'Network UNC and device paths are not permitted' }
    }

    if (!WINDOWS_DRIVE_ROOT_RE.test(rawPath)) {
      return { ok: false, reason: 'Local audio path must be an absolute drive path' }
    }

    // Reject NTFS Alternate Data Streams (`C:\dir\file.mp3:stream` or any
    // colon after the drive prefix `X:`).
    if (rawPath.slice(2).includes(':')) {
      return { ok: false, reason: 'Alternate data stream syntax is not permitted' }
    }

    const normalized = win32.normalize(rawPath)
    if (!WINDOWS_DRIVE_ROOT_RE.test(normalized) || normalized.startsWith('\\\\')) {
      return { ok: false, reason: 'Invalid local audio file path' }
    }

    // Reject prohibited Windows characters, reserved device names (including
    // superscript COM/LPT forms), and trailing dots/spaces in ALL path segments.
    const segments = normalized.slice(3).split('\\').filter(Boolean)
    if (segments.length === 0) {
      return { ok: false, reason: 'Audio file path must point to a file' }
    }

    for (const segment of segments) {
      if (WINDOWS_PROHIBITED_CHAR_RE.test(segment)) {
        return { ok: false, reason: 'Audio file path contains prohibited Windows characters' }
      }
      if (/[ .]$/.test(segment)) {
        return { ok: false, reason: 'Windows path components cannot end with a dot or space' }
      }
      const baseName = segment.split('.')[0]
      if (WINDOWS_RESERVED_DEVICE_RE.test(baseName)) {
        return { ok: false, reason: 'Reserved Windows device names are not permitted' }
      }
    }

    const filename = segments[segments.length - 1]
    const ext = win32.extname(filename).toLowerCase()
    if (!SUPPORTED_AUDIO_EXTENSIONS.has(ext)) {
      return { ok: false, reason: `Unsupported audio file extension "${ext || '(none)'}"` }
    }

    return { ok: true, filePath: normalized, extension: ext as SupportedAudioExtension }
  }

  // POSIX platforms (macOS / Linux): reject leading `//` (implementation-defined
  // network prefix) and require an absolute rooted path.
  if (rawPath.startsWith('//')) {
    return { ok: false, reason: 'Network paths are not permitted' }
  }
  if (!rawPath.startsWith('/')) {
    return { ok: false, reason: 'Local audio path must be absolute' }
  }

  const normalized = posix.normalize(rawPath)
  if (!normalized.startsWith('/') || normalized.startsWith('//') || normalized === '/') {
    return { ok: false, reason: 'Invalid local audio file path' }
  }

  const filename = posix.basename(normalized)
  const ext = posix.extname(filename).toLowerCase()
  if (!SUPPORTED_AUDIO_EXTENSIONS.has(ext)) {
    return { ok: false, reason: `Unsupported audio file extension "${ext || '(none)'}"` }
  }

  return { ok: true, filePath: normalized, extension: ext as SupportedAudioExtension }
}
