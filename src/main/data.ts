import { app } from 'electron'
import { join } from 'path'
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs'
import type { Campaign, LoadCampaignsResult, SaveCampaignsResult } from '../shared/types'
import { createStarterCampaign } from './starterCampaign'
import { validateCampaignsForPersistence } from './campaignValidation'

export type { LoadCampaignsResult, SaveCampaignsResult }

interface DataPaths {
  dataDir: string
  campaignsFile: string
  campaignsTmp: string
  campaignsBak: string
  lufsCacheFile: string
  lufsCacheTmp: string
  starterSeededFile: string
}

export const SAVE_DEBOUNCE_MS = 500
/**
 * Maximum time a continuous stream of edits may postpone writing the latest
 * valid snapshot to disk (prevents indefinite debounce starvation).
 */
export const SAVE_MAX_WAIT_MS = 2_000
/**
 * Maximum number of pending save promises coalesced before forcing an immediate
 * flush of the latest valid snapshot (bounds memory under rapid IPC bursts).
 */
export const MAX_PENDING_SAVE_WAITERS = 64

let saveTimer: ReturnType<typeof setTimeout> | null = null
let pendingJson: string | null = null
let pendingSinceMs: number | null = null
let pendingWaiters: Array<(result: SaveCampaignsResult) => void> = []

/**
 * Resolve persistence paths lazily from Electron's current `userData` path so
 * module import order can never freeze paths before dev profile isolation runs.
 */
function getDataPaths(): DataPaths {
  const dataDir = join(app.getPath('userData'), 'ambora-data')
  return {
    dataDir,
    campaignsFile: join(dataDir, 'campaigns.json'),
    campaignsTmp: join(dataDir, 'campaigns.json.tmp'),
    campaignsBak: join(dataDir, 'campaigns.json.bak'),
    lufsCacheFile: join(dataDir, 'lufs-cache.json'),
    lufsCacheTmp: join(dataDir, 'lufs-cache.json.tmp'),
    starterSeededFile: join(dataDir, '.starter-seeded'),
  }
}

function ensureDataDir(dataDir: string): void {
  if (!existsSync(dataDir)) {
    mkdirSync(dataDir, { recursive: true })
  }
}

function needsStarterSeed(campaigns: Campaign[], starterSeededFile: string): boolean {
  return campaigns.length === 0 && !existsSync(starterSeededFile)
}

function markStarterSeeded(starterSeededFile: string): void {
  writeFileSync(starterSeededFile, '', 'utf-8')
}

function parseCampaignsJson(raw: string): Campaign[] | null {
  const data: unknown = JSON.parse(raw)
  if (!Array.isArray(data)) {
    return null
  }
  return data as Campaign[]
}

function readCampaignsFile(path: string): Campaign[] | null {
  const raw = readFileSync(path, 'utf-8')
  return parseCampaignsJson(raw)
}

/**
 * Atomically replace `target` with a pre-serialized JSON string via a temp file.
 * Keeps a `.bak` of the previous good file when one exists.
 *
 * Writing `tmp` completes before `bak` or `target` are touched, so a failed
 * write leaves both the primary file and its backup intact.
 */
function atomicWriteSerializedJson(
  dataDir: string,
  target: string,
  tmp: string,
  bak: string | null,
  json: string,
): void {
  ensureDataDir(dataDir)
  writeFileSync(tmp, json, 'utf-8')
  if (bak && existsSync(target)) {
    copyFileSync(target, bak)
  }
  renameSync(tmp, target)
}

function atomicWriteJson(
  dataDir: string,
  target: string,
  tmp: string,
  bak: string | null,
  value: unknown,
): void {
  const json = JSON.stringify(value, null, 2)
  atomicWriteSerializedJson(dataDir, target, tmp, bak, json)
}

function writeSerializedCampaignsToDisk(json: string): SaveCampaignsResult {
  try {
    const paths = getDataPaths()
    atomicWriteSerializedJson(
      paths.dataDir,
      paths.campaignsFile,
      paths.campaignsTmp,
      paths.campaignsBak,
      json,
    )
    return { ok: true }
  } catch (error) {
    console.error('[data] Failed to persist campaigns.json:', error)
    const detail = error instanceof Error ? error.message : 'Unknown write error'
    return { ok: false, error: `Could not save campaigns to disk: ${detail}` }
  }
}

function settlePendingWaiters(result: SaveCampaignsResult): void {
  const waiters = pendingWaiters
  pendingWaiters = []
  for (const resolve of waiters) {
    resolve(result)
  }
}

function commitPendingSave(): SaveCampaignsResult {
  if (saveTimer) {
    clearTimeout(saveTimer)
    saveTimer = null
  }
  pendingSinceMs = null
  if (pendingJson === null) {
    settlePendingWaiters({ ok: true })
    return { ok: true }
  }
  const json = pendingJson
  pendingJson = null
  const result = writeSerializedCampaignsToDisk(json)
  settlePendingWaiters(result)
  return result
}

export function loadCampaigns(): LoadCampaignsResult {
  try {
    const paths = getDataPaths()
    ensureDataDir(paths.dataDir)

    if (existsSync(paths.campaignsFile)) {
      try {
        const campaigns = readCampaignsFile(paths.campaignsFile)
        if (campaigns === null) {
          throw new Error('campaigns.json root is not an array')
        }
        if (needsStarterSeed(campaigns, paths.starterSeededFile)) {
          const seeded = [createStarterCampaign()]
          const validated = validateCampaignsForPersistence(seeded)
          if (!validated.ok || validated.serializedJson === undefined) {
            throw new Error(validated.ok ? 'Could not serialize starter campaign' : validated.error)
          }
          const writeResult = writeSerializedCampaignsToDisk(validated.serializedJson)
          if (!writeResult.ok) {
            throw new Error(writeResult.error ?? 'Failed to write starter campaign')
          }
          markStarterSeeded(paths.starterSeededFile)
          return { campaigns: seeded }
        }
        if (!existsSync(paths.starterSeededFile)) {
          markStarterSeeded(paths.starterSeededFile)
        }
        return { campaigns }
      } catch (primaryError) {
        // Primary exists but is unreadable/corrupt — try last-known-good backup.
        // Never silently present this as an empty library (and never seed over it).
        console.error('[data] Failed to load campaigns.json:', primaryError)
        if (existsSync(paths.campaignsBak)) {
          try {
            const backup = readCampaignsFile(paths.campaignsBak)
            if (backup !== null) {
              if (!existsSync(paths.starterSeededFile)) {
                markStarterSeeded(paths.starterSeededFile)
              }
              return {
                campaigns: backup,
                warning:
                  'Campaign data looked corrupt; restored the last good backup. Recent edits may be missing.',
              }
            }
          } catch (backupError) {
            console.error('[data] Failed to load campaigns.json.bak:', backupError)
          }
        }
        if (!existsSync(paths.starterSeededFile)) {
          markStarterSeeded(paths.starterSeededFile)
        }
        return {
          campaigns: [],
          error:
            'Could not read saved campaigns. Your data file may be corrupt — check Help or restore from a backup.',
        }
      }
    }

    // No campaigns file yet.
    let campaigns: Campaign[] = []
    if (needsStarterSeed(campaigns, paths.starterSeededFile)) {
      campaigns = [createStarterCampaign()]
      const validated = validateCampaignsForPersistence(campaigns)
      if (!validated.ok || validated.serializedJson === undefined) {
        throw new Error(validated.ok ? 'Could not serialize starter campaign' : validated.error)
      }
      const writeResult = writeSerializedCampaignsToDisk(validated.serializedJson)
      if (!writeResult.ok) {
        throw new Error(writeResult.error ?? 'Failed to write starter campaign')
      }
      markStarterSeeded(paths.starterSeededFile)
    } else if (!existsSync(paths.starterSeededFile)) {
      markStarterSeeded(paths.starterSeededFile)
    }
    return { campaigns }
  } catch (error) {
    console.error('[data] Unexpected load failure:', error)
    return {
      campaigns: [],
      error: 'Could not load campaigns from disk.',
    }
  }
}

/**
 * Validate campaign data at the persistence boundary and schedule a debounced
 * atomic write.
 *
 * Coalesced save acknowledgement semantics:
 * - Multiple valid `saveCampaigns()` calls arriving within the 500 ms debounce
 *   window are coalesced into a single atomic write of the **latest** valid
 *   snapshot. All coalesced callers' promises settle together with the real
 *   disk outcome of that write (`{ ok: true }` only after `campaigns.json` is
 *   atomically replaced, or `{ ok: false, error }` on disk failure).
 * - Continuous editing cannot postpone persistence indefinitely: writes are
 *   bounded by `SAVE_MAX_WAIT_MS` (2 s from the first unflushed edit in the
 *   batch) and `MAX_PENDING_SAVE_WAITERS` (64 waiters), either of which flushes
 *   the latest valid snapshot immediately and settles all pending waiters.
 * - Invalid payloads settle immediately with `{ ok: false, error }` without
 *   joining the coalesced batch or disturbing `campaigns.json`, `.bak`, or any
 *   previously queued valid snapshot.
 */
export function saveCampaigns(campaigns: unknown): Promise<SaveCampaignsResult> {
  const validated = validateCampaignsForPersistence(campaigns)
  if (!validated.ok || validated.serializedJson === undefined) {
    const error = validated.ok ? 'Invalid campaigns payload' : validated.error
    console.error('[data] Rejected invalid campaigns save:', error)
    return Promise.resolve({ ok: false, error })
  }

  const now = Date.now()
  if (pendingSinceMs === null) {
    pendingSinceMs = now
  }
  pendingJson = validated.serializedJson

  if (saveTimer) {
    clearTimeout(saveTimer)
    saveTimer = null
  }

  return new Promise<SaveCampaignsResult>((resolve) => {
    pendingWaiters.push(resolve)

    const elapsedMs = now - (pendingSinceMs ?? now)
    const remainingMaxWaitMs = Math.max(0, SAVE_MAX_WAIT_MS - elapsedMs)

    if (pendingWaiters.length >= MAX_PENDING_SAVE_WAITERS || remainingMaxWaitMs === 0) {
      commitPendingSave()
      return
    }

    const delayMs = Math.min(SAVE_DEBOUNCE_MS, remainingMaxWaitMs)
    saveTimer = setTimeout(() => {
      saveTimer = null
      commitPendingSave()
    }, delayMs)
  })
}

export function flushSave(): SaveCampaignsResult {
  return commitPendingSave()
}

export function loadLufsCache(): Record<string, number> {
  try {
    const paths = getDataPaths()
    ensureDataDir(paths.dataDir)
    if (!existsSync(paths.lufsCacheFile)) {
      return {}
    }
    const raw = readFileSync(paths.lufsCacheFile, 'utf-8')
    const data: unknown = JSON.parse(raw)
    if (typeof data !== 'object' || data === null || Array.isArray(data)) {
      return {}
    }
    return data as Record<string, number>
  } catch {
    return {}
  }
}

export function saveLufsCache(cache: Record<string, number>): void {
  const paths = getDataPaths()
  atomicWriteJson(paths.dataDir, paths.lufsCacheFile, paths.lufsCacheTmp, null, cache)
}
