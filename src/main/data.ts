import { app } from 'electron'
import { join } from 'path'
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs'
import type { Campaign, LoadCampaignsResult } from '../shared/types'
import { createStarterCampaign } from './starterCampaign'

export type { LoadCampaignsResult }

interface DataPaths {
  dataDir: string
  campaignsFile: string
  campaignsTmp: string
  campaignsBak: string
  lufsCacheFile: string
  lufsCacheTmp: string
  starterSeededFile: string
}

const SAVE_DEBOUNCE_MS = 500

let saveTimer: ReturnType<typeof setTimeout> | null = null
let pendingData: Campaign[] | null = null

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
 * Atomically replace `target` with the contents of a temp file.
 * Keeps a `.bak` of the previous good file when one exists.
 */
function atomicWriteJson(
  dataDir: string,
  target: string,
  tmp: string,
  bak: string | null,
  value: unknown,
): void {
  ensureDataDir(dataDir)
  const json = JSON.stringify(value, null, 2)
  writeFileSync(tmp, json, 'utf-8')
  if (bak && existsSync(target)) {
    copyFileSync(target, bak)
  }
  renameSync(tmp, target)
}

function writeToDisk(campaigns: Campaign[]): void {
  const paths = getDataPaths()
  atomicWriteJson(
    paths.dataDir,
    paths.campaignsFile,
    paths.campaignsTmp,
    paths.campaignsBak,
    campaigns,
  )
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
          writeToDisk(seeded)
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
      writeToDisk(campaigns)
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

export function saveCampaigns(campaigns: Campaign[]): void {
  pendingData = campaigns
  if (saveTimer) {
    clearTimeout(saveTimer)
  }
  saveTimer = setTimeout(() => {
    if (pendingData) {
      writeToDisk(pendingData)
      pendingData = null
    }
    saveTimer = null
  }, SAVE_DEBOUNCE_MS)
}

export function flushSave(): void {
  if (saveTimer) {
    clearTimeout(saveTimer)
    saveTimer = null
  }
  if (pendingData) {
    writeToDisk(pendingData)
    pendingData = null
  }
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
