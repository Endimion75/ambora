import { loadLufsCache, saveLufsCache } from './data'
import { analyzeLufs, cancelLufs } from './lufsAnalyze'
import { fingerprintAudioFile } from './lufsFingerprint'
import { validateLocalAudioPath } from './localAudioPath'
import type { LufsAnalyzeResult } from '../shared/audioTools'
import { stat } from 'node:fs/promises'

const SAVE_DEBOUNCE_MS = 2000

/**
 * Maximum accepted request ID length (UUIDs are 36 chars; 128 allows human-
 * readable test/caller IDs while rejecting oversized IPC strings).
 */
export const MAX_LUFS_REQUEST_ID_LENGTH = 128

/**
 * Full-lifecycle concurrency bound covering `stat`, fingerprinting, and FFmpeg
 * analysis (aligned with 1 active worker + 16 pending analysis slots).
 *
 * Note: Node.js/libuv filesystem syscalls (`stat`, file reads) on disconnected
 * or unresponsive mapped drives cannot be forcibly aborted by a JS timeout or
 * cancellation flag. Holding the admission slot until the underlying I/O call
 * settles prevents unbounded libuv threadpool exhaustion under retry floods.
 */
export const MAX_INFLIGHT_LUFS_REQUESTS = 17

// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\x00-\x1f]/

export interface LufsCacheRuntimeConfig {
  maxInFlight: number
}

const DEFAULT_CONFIG: LufsCacheRuntimeConfig = {
  maxInFlight: MAX_INFLIGHT_LUFS_REQUESTS,
}

let runtimeConfig: LufsCacheRuntimeConfig = { ...DEFAULT_CONFIG }

interface PathFingerprint {
  fingerprint: string
  size: number
  mtimeMs: number
  dev: number
  ino: number
}

const pathFingerprintCache = new Map<string, PathFingerprint>()
const cancelledRequestIds = new Set<string>()
const inFlightRequestIds = new Set<string>()
let cache: Map<string, number> | null = null
let saveTimer: ReturnType<typeof setTimeout> | null = null
let dirty = false

function validateLufsRequestId(requestId: unknown): string | null {
  if (typeof requestId !== 'string') return null
  if (requestId.trim().length === 0) return null
  if (requestId.length > MAX_LUFS_REQUEST_ID_LENGTH) return null
  if (CONTROL_CHAR_RE.test(requestId)) return null
  return requestId
}

function getCache(): Map<string, number> {
  if (cache) return cache

  const persisted = loadLufsCache()
  const entries = Object.entries(persisted).filter(
    ([key, value]) => key.startsWith('v1:') && typeof value === 'number' && Number.isFinite(value),
  )
  cache = new Map(entries)
  // Path-keyed entries from older versions are intentionally not migrated.
  // Rewrite once so the next launch no longer has to parse dead cache data.
  if (entries.length !== Object.keys(persisted).length) {
    dirty = true
    scheduleSave()
  }
  return cache
}

function persist(): void {
  if (!cache || !dirty) return
  saveLufsCache(Object.fromEntries(cache))
  dirty = false
}

function scheduleSave(): void {
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    saveTimer = null
    persist()
  }, SAVE_DEBOUNCE_MS)
}

async function fingerprintForPath(filePath: string): Promise<string> {
  const fileStat = await stat(filePath)
  if (!fileStat.isFile()) {
    throw new Error('Audio path is not a regular file')
  }
  const existing = pathFingerprintCache.get(filePath)
  if (
    existing &&
    existing.size === fileStat.size &&
    existing.mtimeMs === fileStat.mtimeMs &&
    existing.dev === fileStat.dev &&
    existing.ino === fileStat.ino
  ) {
    return existing.fingerprint
  }

  const fingerprint = await fingerprintAudioFile(filePath)
  pathFingerprintCache.set(filePath, {
    fingerprint,
    size: fileStat.size,
    mtimeMs: fileStat.mtimeMs,
    dev: fileStat.dev,
    ino: fileStat.ino,
  })
  return fingerprint
}

/**
 * Looks up or measures loudness entirely in the main process. This keeps file
 * access and the persistent, content-addressed cache in the same owner.
 */
export async function getLufs(filePath: string, requestId: string): Promise<LufsAnalyzeResult> {
  const validatedRequestId = validateLufsRequestId(requestId)
  if (!validatedRequestId) {
    return { ok: false, reason: 'Invalid loudness request id' }
  }

  const validated = validateLocalAudioPath(filePath)
  if (!validated.ok) {
    return { ok: false, reason: validated.reason }
  }

  if (inFlightRequestIds.has(validatedRequestId)) {
    return { ok: false, reason: 'Duplicate active loudness request id' }
  }

  if (inFlightRequestIds.size >= runtimeConfig.maxInFlight) {
    return { ok: false, reason: 'Too many loudness analysis requests in flight' }
  }

  const targetPath = validated.filePath
  inFlightRequestIds.add(validatedRequestId)
  try {
    const fingerprint = await fingerprintForPath(targetPath)
    if (cancelledRequestIds.has(validatedRequestId)) {
      return { ok: false, reason: 'cancelled', cancelled: true }
    }

    const cached = getCache().get(fingerprint)
    if (cached !== undefined) return { ok: true, integratedLufs: cached, cached: true }

    // The renderer maintains one live LUFS request and cancels it before
    // starting another. Sharing the subprocess here therefore brings little
    // benefit, but it can make a new request inherit a just-cancelled owner's
    // result during a rapid A → B → A switch.
    const result = await analyzeLufs(targetPath, validatedRequestId)
    if (cancelledRequestIds.has(validatedRequestId)) {
      return { ok: false, reason: 'cancelled', cancelled: true }
    }
    if (
      result.ok &&
      Number.isFinite(result.integratedLufs) &&
      !cancelledRequestIds.has(validatedRequestId)
    ) {
      getCache().set(fingerprint, result.integratedLufs)
      dirty = true
      scheduleSave()
    }
    return result
  } catch (error) {
    if (cancelledRequestIds.has(validatedRequestId)) {
      return { ok: false, reason: 'cancelled', cancelled: true }
    }
    return {
      ok: false,
      reason: error instanceof Error ? error.message : 'Could not fingerprint audio file',
    }
  } finally {
    cancelledRequestIds.delete(validatedRequestId)
    inFlightRequestIds.delete(validatedRequestId)
  }
}

export function cancelLufsRequest(requestId: string): void {
  const validatedRequestId = validateLufsRequestId(requestId)
  if (!validatedRequestId || !inFlightRequestIds.has(validatedRequestId)) return
  cancelledRequestIds.add(validatedRequestId)
  cancelLufs(validatedRequestId)
}

export function flushLufsCache(): void {
  if (saveTimer) {
    clearTimeout(saveTimer)
    saveTimer = null
  }
  persist()
}

/** Test helper — override full-lifecycle admission limits for unit tests. */
export function __setLufsCacheConfigForTests(overrides?: Partial<LufsCacheRuntimeConfig>): void {
  runtimeConfig = overrides ? { ...DEFAULT_CONFIG, ...overrides } : { ...DEFAULT_CONFIG }
}

/** Test helper to avoid retaining session state across isolated tests. */
export function __resetLufsCacheForTests(): void {
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = null
  cache = null
  dirty = false
  pathFingerprintCache.clear()
  cancelledRequestIds.clear()
  inFlightRequestIds.clear()
  runtimeConfig = { ...DEFAULT_CONFIG }
}
