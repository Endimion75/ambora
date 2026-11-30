/**
 * Codec/format probe for local audio import validation.
 *
 * Uses the bundled ffmpeg binary (not ffprobe-static): the darwin/arm64
 * ffprobe-static artifact is actually an x86_64 binary, which fails to spawn on
 * Apple Silicon without Rosetta (errno -86) and blocks every local import.
 *
 * Allowlist is tuned to what Chromium's media pipeline typically accepts for
 * Ambora's <audio> / decodeAudioData paths — not every codec FFmpeg can decode.
 */

import { spawn, type ChildProcess } from 'node:child_process'
import { stat } from 'node:fs/promises'
import type { AudioProbeResult } from '../shared/audioTools'
import { FFMPEG_FORMAT_WHITELIST, FFMPEG_PROTOCOL_WHITELIST, getFfmpegPath } from './ffmpegPaths'
import { validateLocalAudioPath } from './localAudioPath'

/**
 * Header-only probe timeout (`-t 0`). 15s allows slow external HDDs or spun-down
 * mapped drives to respond while terminating hung/malformed inputs reliably.
 */
export const PROBE_TIMEOUT_MS = 15_000

/**
 * Up to 4 concurrent probes keep bulk drag-and-drop imports responsive without
 * spawning unbounded simultaneous FFmpeg subprocesses.
 */
export const PROBE_MAX_CONCURRENCY = 4

/**
 * Pending queue cap accommodates bulk imports of large RPG ambience/music
 * folders (up to 260 files in flight + queued) while bounding memory/CPU work.
 */
export const PROBE_MAX_PENDING = 256

/**
 * Cap accumulated probe stderr bytes. Stream headers appear at the start of
 * FFmpeg output (typically 1–3 KiB), so 256 KiB comfortably retains verbose
 * tags without permitting unbounded memory growth.
 */
export const PROBE_MAX_STDERR_BYTES = 256 * 1024

const KILL_ESCALATION_MS = 2_000
const TERMINATION_CONFIRM_MS = 2_000

/** Codecs Chromium is expected to play via local-audio:// for music/ambient. */
export const ALLOWED_AUDIO_CODECS = new Set([
  // MPEG Layer III
  'mp3',
  'mp3float',
  // Lossless / common PCM
  'flac',
  'pcm_s16le',
  'pcm_s16be',
  'pcm_s24le',
  'pcm_s24be',
  'pcm_s32le',
  'pcm_s32be',
  'pcm_f32le',
  'pcm_f32be',
  'pcm_f64le',
  'pcm_u8',
  'pcm_s8',
  // Ogg / WebM family
  'vorbis',
  'opus',
  // AAC in m4a (extension may be filtered by UI, but probe stays honest)
  'aac',
  'aac_latm',
])

/** Explicitly called out — common "looks like mp3" failures. */
const REJECTED_CODEC_REASONS: Record<string, string> = {
  mp1: 'MPEG Audio Layer I is not supported — convert to MP3 (Layer III), FLAC, or WAV',
  mp2: 'MPEG Audio Layer II is not supported — convert to MP3 (Layer III), FLAC, or WAV',
  mpga: 'MPEG Audio Layer I/II is not supported — convert to MP3 (Layer III), FLAC, or WAV',
}

export function reasonForCodec(codec: string): string | null {
  const key = codec.toLowerCase()
  if (ALLOWED_AUDIO_CODECS.has(key)) return null
  if (REJECTED_CODEC_REASONS[key]) return REJECTED_CODEC_REASONS[key]
  if (key.startsWith('adpcm_')) {
    return `WAV codec "${codec}" is not supported — use PCM WAV, FLAC, or MP3`
  }
  if (key.startsWith('pcm_')) {
    return `PCM format "${codec}" is not supported — use 16/24/32-bit or float PCM WAV`
  }
  return `Audio codec "${codec}" is not supported — use MP3, FLAC, OGG/Opus, or PCM WAV`
}

/** Pure allowlist decision for unit tests. */
export function evaluateCodecAllowlist(codec: string | undefined | null): AudioProbeResult {
  if (!codec || codec.trim() === '') {
    return { ok: false, reason: 'No audio stream found in this file' }
  }
  const reason = reasonForCodec(codec)
  if (reason) return { ok: false, reason }
  return { ok: true, codec }
}

export interface FfmpegProbeInfo {
  codec?: string
  channels?: number
  durationSec?: number
}

/**
 * Parse stream metadata from `ffmpeg -i` stderr.
 * Exported for unit tests.
 */
export function parseFfmpegProbeStderr(stderr: string): FfmpegProbeInfo {
  // Stream #0:0: Audio: pcm_s24le ([1][0][0][0] / 0x0001), 48000 Hz, 2 channels, ...
  // Stream #0:0[0x1](eng): Audio: aac (LC), 44100 Hz, stereo, fltp
  const audioMatch = /Stream #\d+:\d+(?:\[[^\]]*\])?(?:\([^)]*\))?: Audio:\s*([a-zA-Z0-9_]+)/.exec(
    stderr,
  )
  const codec = audioMatch?.[1]

  let channels: number | undefined
  const channelsMatch = /,\s*(\d+)\s+channels?/.exec(stderr)
  if (channelsMatch) {
    channels = Number(channelsMatch[1])
  } else if (/,\s*mono,/i.test(stderr)) {
    channels = 1
  } else if (/,\s*stereo,/i.test(stderr)) {
    channels = 2
  }

  let durationSec: number | undefined
  const durationMatch = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(stderr)
  if (durationMatch) {
    const hours = Number(durationMatch[1])
    const minutes = Number(durationMatch[2])
    const seconds = Number(durationMatch[3])
    const total = hours * 3600 + minutes * 60 + seconds
    if (Number.isFinite(total) && total > 0) durationSec = total
  }

  return { codec, channels, durationSec }
}

/** Build fixed FFmpeg probe arguments (no shell execution). */
export function buildFfmpegProbeArgs(filePath: string): string[] {
  // -t 0 avoids decoding the whole file; we only need container/stream headers.
  return [
    '-hide_banner',
    '-protocol_whitelist',
    FFMPEG_PROTOCOL_WHITELIST,
    '-format_whitelist',
    FFMPEG_FORMAT_WHITELIST,
    '-i',
    filePath,
    '-t',
    '0',
    '-f',
    'null',
    '-',
  ]
}

export interface AudioProbeRuntimeConfig {
  timeoutMs: number
  killEscalationMs: number
  terminationConfirmMs: number
  maxConcurrency: number
  maxPending: number
  maxStderrBytes: number
  spawnFn: typeof spawn
  statFn: typeof stat
  getFfmpegPathFn: typeof getFfmpegPath
  platform?: NodeJS.Platform
}

const DEFAULT_CONFIG: AudioProbeRuntimeConfig = {
  timeoutMs: PROBE_TIMEOUT_MS,
  killEscalationMs: KILL_ESCALATION_MS,
  terminationConfirmMs: TERMINATION_CONFIRM_MS,
  maxConcurrency: PROBE_MAX_CONCURRENCY,
  maxPending: PROBE_MAX_PENDING,
  maxStderrBytes: PROBE_MAX_STDERR_BYTES,
  spawnFn: spawn,
  statFn: stat,
  getFfmpegPathFn: getFfmpegPath,
}

let runtimeConfig: AudioProbeRuntimeConfig = { ...DEFAULT_CONFIG }

interface PendingProbe {
  filePath: string
  resolve: (result: AudioProbeResult) => void
}

let activeProbes = 0
const pendingProbes: PendingProbe[] = []
const activeCleanupCallbacks = new Set<() => void>()

function isChildTerminated(child: ChildProcess, exited: boolean, closed: boolean): boolean {
  return exited || closed || child.exitCode !== null || child.signalCode !== null
}

function safeSignalChild(
  child: ChildProcess,
  signal: NodeJS.Signals,
  exited: boolean,
  closed: boolean,
): void {
  if (isChildTerminated(child, exited, closed)) return
  try {
    child.kill(signal)
  } catch {
    // ignore: process may have exited or signalling may be denied
  }
}

function runFfmpegProbe(filePath: string, releaseSlot: () => void): Promise<FfmpegProbeInfo> {
  const cfg = runtimeConfig
  return new Promise((resolve, reject) => {
    let ffmpegPath: string
    try {
      ffmpegPath = cfg.getFfmpegPathFn()
    } catch (error) {
      releaseSlot()
      reject(error instanceof Error ? error : new Error('ffmpeg unavailable'))
      return
    }

    const args = buildFfmpegProbeArgs(filePath)
    let child: ChildProcess
    try {
      child = cfg.spawnFn(ffmpegPath, args, {
        windowsHide: true,
        stdio: ['ignore', 'ignore', 'pipe'],
      })
    } catch (error) {
      releaseSlot()
      reject(error instanceof Error ? error : new Error('failed to spawn ffmpeg'))
      return
    }

    let settled = false
    let spawned = typeof child.pid === 'number'
    let exited = false
    let closed = false
    let terminating = false
    let timedOut = false
    let postSpawnError: Error | null = null
    let stderr = ''
    let stderrBytes = 0
    let killTimer: ReturnType<typeof setTimeout> | null = null
    let confirmTimer: ReturnType<typeof setTimeout> | null = null

    const hasSpawned = (): boolean => spawned || typeof child.pid === 'number'

    const clearAllTimers = (): void => {
      clearTimeout(timeoutTimer)
      if (killTimer) {
        clearTimeout(killTimer)
        killTimer = null
      }
      if (confirmTimer) {
        clearTimeout(confirmTimer)
        confirmTimer = null
      }
    }

    const cleanupForTestReset = (): void => {
      clearAllTimers()
      safeSignalChild(child, 'SIGKILL', exited, closed)
      activeCleanupCallbacks.delete(cleanupForTestReset)
    }
    activeCleanupCallbacks.add(cleanupForTestReset)

    const settleResolve = (info: FfmpegProbeInfo): void => {
      if (settled) return
      settled = true
      resolve(info)
    }

    const settleReject = (error: Error): void => {
      if (settled) return
      settled = true
      reject(error)
    }

    const startConfirmationTimer = (): void => {
      if (confirmTimer || closed) return
      confirmTimer = setTimeout(() => {
        confirmTimer = null
        // Termination could not be confirmed: settle the caller so it never
        // hangs indefinitely, but intentionally keep the concurrency slot
        // occupied until `close` fires so stuck OS processes cannot accumulate.
        const reason = timedOut
          ? 'Timed out probing audio file'
          : postSpawnError
            ? postSpawnError.message
            : 'Audio probe termination could not be confirmed'
        settleReject(new Error(reason))
      }, cfg.terminationConfirmMs)
      confirmTimer.unref?.()
    }

    const requestTermination = (): void => {
      if (terminating || closed) return
      terminating = true
      if (isChildTerminated(child, exited, closed)) {
        startConfirmationTimer()
        return
      }
      safeSignalChild(child, 'SIGTERM', exited, closed)
      killTimer = setTimeout(() => {
        killTimer = null
        safeSignalChild(child, 'SIGKILL', exited, closed)
        startConfirmationTimer()
      }, cfg.killEscalationMs)
      killTimer.unref?.()
    }

    const timeoutTimer = setTimeout(() => {
      timedOut = true
      requestTermination()
    }, cfg.timeoutMs)
    timeoutTimer.unref?.()

    child.on('spawn', () => {
      spawned = true
    })

    if (child.stderr) {
      child.stderr.setEncoding('utf8')
      child.stderr.on('data', (chunk: string) => {
        if (stderrBytes >= cfg.maxStderrBytes) return
        const chunkBytes = Buffer.byteLength(chunk, 'utf8')
        const remaining = cfg.maxStderrBytes - stderrBytes
        if (chunkBytes <= remaining) {
          stderr += chunk
          stderrBytes += chunkBytes
        } else {
          stderr += Buffer.from(chunk, 'utf8').subarray(0, remaining).toString('utf8')
          stderrBytes = cfg.maxStderrBytes
        }
      })
    }

    child.on('error', (error) => {
      const err = error instanceof Error ? error : new Error(String(error))
      if (!hasSpawned()) {
        // Spawn itself failed — no child process exists, so release capacity.
        exited = true
        closed = true
        clearAllTimers()
        activeCleanupCallbacks.delete(cleanupForTestReset)
        releaseSlot()
        settleReject(err)
        return
      }

      // Process already spawned (e.g. kill/stdio error): do not assume it has
      // terminated or release the concurrency slot until `close` arrives.
      if (!postSpawnError) postSpawnError = err
      requestTermination()
    })

    child.on('exit', () => {
      exited = true
      if (killTimer) {
        clearTimeout(killTimer)
        killTimer = null
      }
      if (terminating) {
        startConfirmationTimer()
      }
    })

    child.on('close', () => {
      exited = true
      closed = true
      clearAllTimers()
      activeCleanupCallbacks.delete(cleanupForTestReset)
      releaseSlot()

      if (timedOut) {
        settleReject(new Error('Timed out probing audio file'))
        return
      }
      if (postSpawnError) {
        settleReject(postSpawnError)
        return
      }
      // ffmpeg often exits non-zero when probing; stderr still has the metadata.
      if (
        /Invalid data found|No such file|Permission denied|Error opening|Invalid argument/i.test(
          stderr,
        )
      ) {
        settleReject(new Error(stderr.trim().split('\n').pop() || 'ffmpeg could not open file'))
        return
      }
      const info = parseFfmpegProbeStderr(stderr)
      if (!info.codec) {
        settleReject(new Error(stderr.trim() || 'ffmpeg produced no audio stream info'))
        return
      }
      settleResolve(info)
    })
  })
}

async function executeProbe(filePath: string, releaseSlot: () => void): Promise<AudioProbeResult> {
  // Verify regular file before spawning FFmpeg.
  try {
    const stats = await runtimeConfig.statFn(filePath)
    if (!stats.isFile()) {
      releaseSlot()
      return { ok: false, reason: 'Audio file is not a regular file' }
    }
  } catch (error) {
    releaseSlot()
    const code = (error as NodeJS.ErrnoException | null)?.code
    if (code === 'ENOENT') {
      return { ok: false, reason: 'No such file or directory' }
    }
    if (code === 'EACCES' || code === 'EPERM') {
      return { ok: false, reason: 'Permission denied' }
    }
    const detail = error instanceof Error ? error.message : String(error)
    return { ok: false, reason: `Could not access audio file: ${detail}` }
  }

  let info: FfmpegProbeInfo
  try {
    info = await runFfmpegProbe(filePath, releaseSlot)
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    return {
      ok: false,
      reason: detail.includes('Invalid data')
        ? 'Could not read this audio file — it may be corrupt or an unsupported container'
        : `Could not probe audio file: ${detail}`,
    }
  }

  const base = evaluateCodecAllowlist(info.codec)
  if (!base.ok) return base

  return {
    ok: true,
    codec: base.codec,
    channels: info.channels,
    durationSec: info.durationSec,
  }
}

function pumpProbeQueue(): void {
  while (activeProbes < runtimeConfig.maxConcurrency && pendingProbes.length > 0) {
    const next = pendingProbes.shift()!
    activeProbes += 1
    let slotReleased = false
    const releaseSlot = (): void => {
      if (slotReleased) return
      slotReleased = true
      activeProbes = Math.max(0, activeProbes - 1)
      pumpProbeQueue()
    }

    void executeProbe(next.filePath, releaseSlot)
      .then((result) => next.resolve(result))
      .catch((error) => {
        releaseSlot()
        next.resolve({
          ok: false,
          reason: error instanceof Error ? error.message : 'Could not probe audio file',
        })
      })
  }
}

export async function probeAudioFile(filePath: string): Promise<AudioProbeResult> {
  const validated = validateLocalAudioPath(filePath, runtimeConfig.platform)
  if (!validated.ok) {
    return { ok: false, reason: validated.reason }
  }

  if (
    activeProbes >= runtimeConfig.maxConcurrency &&
    pendingProbes.length >= runtimeConfig.maxPending
  ) {
    return {
      ok: false,
      reason: 'Too many audio probe requests queued — try importing fewer files at once',
    }
  }

  return new Promise<AudioProbeResult>((resolve) => {
    pendingProbes.push({ filePath: validated.filePath, resolve })
    pumpProbeQueue()
  })
}

/** Test helper — override runtime limits/hooks for deterministic unit tests. */
export function __setAudioProbeConfigForTests(overrides?: Partial<AudioProbeRuntimeConfig>): void {
  runtimeConfig = overrides ? { ...DEFAULT_CONFIG, ...overrides } : { ...DEFAULT_CONFIG }
}

/** Test helper — reset queue state between tests. */
export function __resetAudioProbeForTests(): void {
  for (const cleanup of [...activeCleanupCallbacks]) {
    cleanup()
  }
  activeCleanupCallbacks.clear()
  while (pendingProbes.length > 0) {
    const item = pendingProbes.shift()!
    item.resolve({ ok: false, reason: 'cancelled' })
  }
  activeProbes = 0
  runtimeConfig = { ...DEFAULT_CONFIG }
}
