/**
 * Main-process integrated loudness analysis via FFmpeg's ebur128 filter.
 *
 * Runs off the renderer thread as a subprocess. Concurrency is capped at 1;
 * superseded jobs are cancelled by killing the child (or dropping from the queue).
 */

import { spawn, type ChildProcess } from 'node:child_process'
import { LUFS_ANALYSIS_SECONDS, type LufsAnalyzeResult } from '../shared/audioTools'
import { FFMPEG_FORMAT_WHITELIST, FFMPEG_PROTOCOL_WHITELIST, getFfmpegPath } from './ffmpegPaths'

/**
 * Maximum wall-clock runtime for one LUFS analysis (`LUFS_ANALYSIS_SECONDS` = 180s
 * of audio). Generous enough for high-bitrate FLAC/WAV on slow external drives or
 * modest CPUs while ensuring a stalled decode cannot wedge the single-worker queue.
 */
export const LUFS_TIMEOUT_MS = 90_000

/**
 * Maximum pending jobs behind the active analysis. The renderer keeps at most 1
 * live LUFS request (cancelling stale work on track switch); 16 slots absorbs
 * rapid track-switch bursts while rejecting unbounded queue flooding.
 */
export const LUFS_MAX_PENDING = 16

/**
 * Rolling tail cap for FFmpeg stderr. `ebur128=framelog=verbose` over 180s emits
 * ~200–350 KiB with the `Summary:` block at the very end; retaining the latest
 * 1 MiB strictly bounds memory while preserving the summary block.
 */
export const LUFS_MAX_STDERR_BYTES = 1024 * 1024

const KILL_ESCALATION_MS = 2_000
const TERMINATION_CONFIRM_MS = 2_000

/** Build fixed FFmpeg LUFS analysis arguments (no shell execution). */
export function buildFfmpegLufsArgs(filePath: string): string[] {
  return [
    '-hide_banner',
    '-nostats',
    '-protocol_whitelist',
    FFMPEG_PROTOCOL_WHITELIST,
    '-format_whitelist',
    FFMPEG_FORMAT_WHITELIST,
    '-t',
    String(LUFS_ANALYSIS_SECONDS),
    '-i',
    filePath,
    '-af',
    'ebur128=framelog=verbose',
    '-f',
    'null',
    '-',
  ]
}

/** Exported for unit tests — parses ebur128 Summary "I:" line from stderr. */
export function parseEbur128Integrated(stderr: string): number | null {
  // Prefer the Summary block's Integrated loudness I: value. Fall back to the
  // last standalone "I:" LUFS line if Summary framing differs across builds.
  const summaryMatch = /Summary:[\s\S]*?Integrated loudness:\s*I:\s*(-?\d+(?:\.\d+)?)\s*LUFS/i.exec(
    stderr,
  )
  if (summaryMatch) {
    const value = Number(summaryMatch[1])
    return Number.isFinite(value) ? value : null
  }

  let last: number | null = null
  const lineRe = /^\s*I:\s*(-?\d+(?:\.\d+)?)\s*LUFS\s*$/gim
  let m: RegExpExecArray | null
  while ((m = lineRe.exec(stderr)) !== null) {
    const value = Number(m[1])
    if (Number.isFinite(value)) last = value
  }
  return last
}

export interface LufsAnalyzeRuntimeConfig {
  timeoutMs: number
  killEscalationMs: number
  terminationConfirmMs: number
  maxPending: number
  maxStderrBytes: number
  spawnFn: typeof spawn
  getFfmpegPathFn: typeof getFfmpegPath
}

const DEFAULT_CONFIG: LufsAnalyzeRuntimeConfig = {
  timeoutMs: LUFS_TIMEOUT_MS,
  killEscalationMs: KILL_ESCALATION_MS,
  terminationConfirmMs: TERMINATION_CONFIRM_MS,
  maxPending: LUFS_MAX_PENDING,
  maxStderrBytes: LUFS_MAX_STDERR_BYTES,
  spawnFn: spawn,
  getFfmpegPathFn: getFfmpegPath,
}

let runtimeConfig: LufsAnalyzeRuntimeConfig = { ...DEFAULT_CONFIG }

interface Job {
  id: string
  filePath: string
  resolve: (result: LufsAnalyzeResult) => void
  child: ChildProcess | null
  timeoutTimer: ReturnType<typeof setTimeout> | null
  killTimer: ReturnType<typeof setTimeout> | null
  confirmTimer: ReturnType<typeof setTimeout> | null
  spawned: boolean
  exited: boolean
  closed: boolean
  terminating: boolean
  cancelled: boolean
  timedOut: boolean
  postSpawnError: Error | null
  settled: boolean
  slotReleased: boolean
}

const queue: Job[] = []
let active: Job | null = null

function clearJobTimers(job: Job): void {
  if (job.timeoutTimer) {
    clearTimeout(job.timeoutTimer)
    job.timeoutTimer = null
  }
  if (job.killTimer) {
    clearTimeout(job.killTimer)
    job.killTimer = null
  }
  if (job.confirmTimer) {
    clearTimeout(job.confirmTimer)
    job.confirmTimer = null
  }
}

function isJobChildTerminated(job: Job): boolean {
  const child = job.child
  return !child || job.exited || job.closed || child.exitCode !== null || child.signalCode !== null
}

function safeSignalJobChild(job: Job, signal: NodeJS.Signals): void {
  if (isJobChildTerminated(job) || !job.child) return
  try {
    job.child.kill(signal)
  } catch {
    // ignore: process may have exited or signalling may be denied
  }
}

function settle(job: Job, result: LufsAnalyzeResult): void {
  if (job.settled) return
  job.settled = true
  if (job.cancelled && result.ok) {
    job.resolve({ ok: false, reason: 'cancelled', cancelled: true })
    return
  }
  job.resolve(result)
}

function releaseActiveSlot(job: Job): void {
  if (job.slotReleased) return
  job.slotReleased = true
  clearJobTimers(job)
  job.child = null
  if (active === job) {
    active = null
  }
  pump()
}

function startConfirmationTimer(job: Job): void {
  if (job.confirmTimer || job.closed) return
  job.confirmTimer = setTimeout(() => {
    job.confirmTimer = null
    // Termination could not be confirmed: settle the caller cleanly so it never
    // hangs indefinitely, while keeping `active` occupied until `close` arrives
    // so replacement FFmpeg workers cannot pile up behind a stuck OS process.
    if (job.timedOut) {
      settle(job, { ok: false, reason: 'Timed out analysing audio loudness' })
    } else if (job.cancelled) {
      settle(job, { ok: false, reason: 'cancelled', cancelled: true })
    } else if (job.postSpawnError) {
      settle(job, { ok: false, reason: job.postSpawnError.message })
    } else {
      settle(job, { ok: false, reason: 'Loudness analysis termination could not be confirmed' })
    }
  }, runtimeConfig.terminationConfirmMs)
  job.confirmTimer.unref?.()
}

function requestJobTermination(job: Job): void {
  if (job.terminating || job.closed) return
  job.terminating = true
  if (isJobChildTerminated(job)) {
    startConfirmationTimer(job)
    return
  }
  safeSignalJobChild(job, 'SIGTERM')
  job.killTimer = setTimeout(() => {
    job.killTimer = null
    safeSignalJobChild(job, 'SIGKILL')
    startConfirmationTimer(job)
  }, runtimeConfig.killEscalationMs)
  job.killTimer.unref?.()
}

function pump(): void {
  if (active || queue.length === 0) return
  const job = queue.shift()!
  if (job.cancelled) {
    settle(job, { ok: false, reason: 'cancelled', cancelled: true })
    pump()
    return
  }
  active = job
  runJob(job)
}

function runJob(job: Job): void {
  const cfg = runtimeConfig
  let ffmpegPath: string
  try {
    ffmpegPath = cfg.getFfmpegPathFn()
  } catch (error) {
    settle(job, {
      ok: false,
      reason: error instanceof Error ? error.message : 'ffmpeg unavailable',
    })
    releaseActiveSlot(job)
    return
  }

  const args = buildFfmpegLufsArgs(job.filePath)

  let stderr = ''
  let child: ChildProcess
  try {
    child = cfg.spawnFn(ffmpegPath, args, {
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'pipe'],
    })
  } catch (error) {
    settle(job, {
      ok: false,
      reason: error instanceof Error ? error.message : 'failed to spawn ffmpeg',
    })
    releaseActiveSlot(job)
    return
  }

  job.child = child
  job.spawned = typeof child.pid === 'number'

  const hasSpawned = (): boolean => job.spawned || typeof child.pid === 'number'

  job.timeoutTimer = setTimeout(() => {
    job.timeoutTimer = null
    job.timedOut = true
    requestJobTermination(job)
  }, cfg.timeoutMs)
  job.timeoutTimer.unref?.()

  child.on('spawn', () => {
    job.spawned = true
  })

  if (child.stderr) {
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk
      if (stderr.length > cfg.maxStderrBytes) {
        // Keep the rolling tail so memory stays strictly bounded while
        // preserving the ebur128 `Summary:` block emitted at the end.
        stderr = stderr.slice(-cfg.maxStderrBytes)
      }
    })
  }

  child.on('error', (error) => {
    const err = error instanceof Error ? error : new Error(String(error))
    if (!hasSpawned()) {
      // Spawn failed — no OS child exists, so settle and release worker slot.
      job.exited = true
      job.closed = true
      settle(job, { ok: false, reason: err.message })
      releaseActiveSlot(job)
      return
    }

    // Process already spawned (e.g. kill/stdio error): keep worker slot
    // occupied until `close` confirms termination.
    if (!job.postSpawnError) job.postSpawnError = err
    requestJobTermination(job)
  })

  child.on('exit', () => {
    job.exited = true
    if (job.killTimer) {
      clearTimeout(job.killTimer)
      job.killTimer = null
    }
    if (job.terminating) {
      startConfirmationTimer(job)
    }
  })

  child.on('close', (code, signal) => {
    job.exited = true
    job.closed = true

    if (job.timedOut) {
      settle(job, { ok: false, reason: 'Timed out analysing audio loudness' })
    } else if (job.cancelled || signal === 'SIGTERM' || signal === 'SIGKILL') {
      settle(job, { ok: false, reason: 'cancelled', cancelled: true })
    } else if (job.postSpawnError) {
      settle(job, { ok: false, reason: job.postSpawnError.message })
    } else {
      const integrated = parseEbur128Integrated(stderr)
      if (integrated === null) {
        settle(job, {
          ok: false,
          reason:
            code === 0
              ? 'Could not parse loudness from ffmpeg output'
              : `ffmpeg exited with code ${String(code ?? '?')}`,
        })
      } else {
        settle(job, { ok: true, integratedLufs: integrated })
      }
    }

    releaseActiveSlot(job)
  })
}

export function analyzeLufs(filePath: string, requestId: string): Promise<LufsAnalyzeResult> {
  if (active && queue.length >= runtimeConfig.maxPending) {
    return Promise.resolve({
      ok: false,
      reason: 'Loudness analysis queue is full',
    })
  }

  return new Promise((resolve) => {
    const job: Job = {
      id: requestId,
      filePath,
      resolve,
      child: null,
      timeoutTimer: null,
      killTimer: null,
      confirmTimer: null,
      spawned: false,
      exited: false,
      closed: false,
      terminating: false,
      cancelled: false,
      timedOut: false,
      postSpawnError: null,
      settled: false,
      slotReleased: false,
    }
    queue.push(job)
    pump()
  })
}

export function cancelLufs(requestId: string): void {
  // Cancel any queued jobs matching this requestId immediately.
  for (let i = queue.length - 1; i >= 0; i -= 1) {
    if (queue[i].id === requestId) {
      const [removed] = queue.splice(i, 1)
      removed.cancelled = true
      settle(removed, { ok: false, reason: 'cancelled', cancelled: true })
    }
  }
  if (active?.id === requestId) {
    active.cancelled = true
    requestJobTermination(active)
  }
}

/** Test helper — override runtime limits/hooks for deterministic unit tests. */
export function __setLufsAnalyzeConfigForTests(
  overrides?: Partial<LufsAnalyzeRuntimeConfig>,
): void {
  runtimeConfig = overrides ? { ...DEFAULT_CONFIG, ...overrides } : { ...DEFAULT_CONFIG }
}

/** Test helper — drain queue state between unit tests that exercise the queue. */
export function __resetLufsQueueForTests(): void {
  for (const job of queue) {
    job.cancelled = true
    settle(job, { ok: false, reason: 'cancelled', cancelled: true })
  }
  queue.length = 0
  if (active) {
    active.cancelled = true
    safeSignalJobChild(active, 'SIGKILL')
    clearJobTimers(active)
    settle(active, { ok: false, reason: 'cancelled', cancelled: true })
    active.slotReleased = true
    active.child = null
    active = null
  }
  runtimeConfig = { ...DEFAULT_CONFIG }
}
