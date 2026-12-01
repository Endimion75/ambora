import { app, dialog, type BrowserWindow, type OpenDialogOptions } from 'electron'
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { lstat, readdir, realpath, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import type { PickAudioFilesOptions, PickAudioFolderResult } from '../shared/types'
import { SUPPORTED_AUDIO_EXTENSIONS, validateLocalAudioPath } from './localAudioPath'

/**
 * Dialog extension filters derived from the single-source-of-truth supported
 * local audio extension policy (`SUPPORTED_AUDIO_EXTENSIONS`).
 */
export const AUDIO_PICKER_EXTENSIONS: readonly string[] = [...SUPPORTED_AUDIO_EXTENSIONS].map(
  (ext) => ext.slice(1),
)

export const AUDIO_FOLDER_LIMITS = {
  maxDepth: 16,
  maxEntriesVisited: 10_000,
  maxFiles: 500,
} as const

const MAX_PREF_FILE_BYTES = 8 * 1024
const MAX_DIR_PATH_LENGTH = 4096
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\x00-\x1f]/

export interface AudioFolderEnumerateFsOps {
  lstat: typeof lstat
  readdir: typeof readdir
  realpath: typeof realpath
  stat: typeof stat
}

const DEFAULT_ENUMERATE_FS_OPS: AudioFolderEnumerateFsOps = {
  lstat,
  readdir,
  realpath,
  stat,
}

export interface AudioPickerDeps {
  platform?: NodeJS.Platform
  showOpenDialog?: (
    options: OpenDialogOptions,
  ) => Promise<{ canceled: boolean; filePaths: string[] }>
  getAppPath?: (name: 'userData' | 'music' | 'home') => string
  fsOps?: Partial<AudioFolderEnumerateFsOps>
  limits?: Partial<typeof AUDIO_FOLDER_LIMITS>
}

function getPreferencePaths(getAppPath: (name: 'userData' | 'music' | 'home') => string): {
  dataDir: string
  prefFile: string
  prefTmp: string
} {
  const dataDir = join(getAppPath('userData'), 'ambora-data')
  return {
    dataDir,
    prefFile: join(dataDir, 'last-audio-directory.txt'),
    prefTmp: join(dataDir, 'last-audio-directory.txt.tmp'),
  }
}

function isExistingDirectory(candidate: string | undefined): candidate is string {
  if (
    typeof candidate !== 'string' ||
    candidate.trim().length === 0 ||
    candidate.length > MAX_DIR_PATH_LENGTH ||
    CONTROL_CHAR_RE.test(candidate) ||
    !isAbsolute(candidate)
  ) {
    return false
  }
  try {
    return existsSync(candidate) && statSync(candidate).isDirectory()
  } catch {
    return false
  }
}

function normalizeDirKey(targetPath: string, platform: NodeJS.Platform): string {
  const resolved = resolve(targetPath)
  return platform === 'win32' || platform === 'darwin' ? resolved.toLowerCase() : resolved
}

function isInsideDir(parent: string, candidate: string, platform: NodeJS.Platform): boolean {
  const normalizedParent = normalizeDirKey(parent, platform)
  const normalizedCandidate = normalizeDirKey(candidate, platform)
  const rel = relative(normalizedParent, normalizedCandidate)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

/**
 * Read the persisted remembered source audio directory from
 * `<userData>/ambora-data/last-audio-directory.txt` (lazily resolved so
 * development profile isolation is always respected).
 *
 * Adapted from Elettrico's `feature/general-controls-and-mixer`.
 */
export function readLastAudioDirectory(
  getAppPath: (name: 'userData' | 'music' | 'home') => string = (name) => app.getPath(name),
): string | undefined {
  try {
    const { prefFile } = getPreferencePaths(getAppPath)
    if (!existsSync(prefFile)) return undefined
    const stats = statSync(prefFile)
    if (!stats.isFile() || stats.size === 0 || stats.size > MAX_PREF_FILE_BYTES) {
      return undefined
    }
    const raw = readFileSync(prefFile, 'utf-8').trim()
    return isExistingDirectory(raw) ? raw : undefined
  } catch {
    return undefined
  }
}

/**
 * Persist the last successfully selected source audio directory inside the
 * isolated application profile (`<userData>/ambora-data/last-audio-directory.txt`).
 * Never included in campaign exports or portable backups.
 */
export function saveLastAudioDirectory(
  directoryPath: string,
  getAppPath: (name: 'userData' | 'music' | 'home') => string = (name) => app.getPath(name),
): boolean {
  const trimmed = typeof directoryPath === 'string' ? directoryPath.trim() : ''
  if (!isExistingDirectory(trimmed)) return false

  try {
    const { dataDir, prefFile, prefTmp } = getPreferencePaths(getAppPath)
    if (!existsSync(dataDir)) {
      mkdirSync(dataDir, { recursive: true })
    }
    writeFileSync(prefTmp, trimmed, 'utf-8')
    renameSync(prefTmp, prefFile)
    return true
  } catch (error) {
    console.warn('[audio-picker] Failed to persist last audio directory:', error)
    return false
  }
}

/**
 * Resolve the starting directory for native source-audio pickers:
 * 1. Persisted remembered audio directory (if it still exists on disk).
 * 2. OS Music directory (if available and exists).
 * 3. OS Home directory (if available and exists).
 * 4. `undefined` (let the OS dialog pick its default).
 */
export function resolveAudioPickerDefaultPath(
  getAppPath: (name: 'userData' | 'music' | 'home') => string = (name) => app.getPath(name),
): string | undefined {
  const remembered = readLastAudioDirectory(getAppPath)
  if (remembered) return remembered

  for (const fallbackName of ['music', 'home'] as const) {
    try {
      const candidate = getAppPath(fallbackName)
      if (isExistingDirectory(candidate)) {
        return candidate
      }
    } catch {
      // Electron may throw if an OS special folder is unavailable; continue to next fallback.
    }
  }
  return undefined
}

export function validatePickAudioFilesOptions(rawOptions: unknown): { multiple: boolean } {
  if (rawOptions === undefined) {
    return { multiple: true }
  }
  if (typeof rawOptions !== 'object' || rawOptions === null || Array.isArray(rawOptions)) {
    throw new Error('Invalid audio picker options')
  }
  const obj = rawOptions as Record<string, unknown>
  const keys = Object.keys(obj)
  if (keys.some((key) => key !== 'multiple')) {
    throw new Error('Invalid audio picker options')
  }
  if (obj.multiple !== undefined && typeof obj.multiple !== 'boolean') {
    throw new Error('Invalid audio picker options')
  }
  return { multiple: obj.multiple !== false }
}

function defaultDialogOpener(
  parentWindow: BrowserWindow | null,
): (options: OpenDialogOptions) => Promise<{ canceled: boolean; filePaths: string[] }> {
  return (options) =>
    parentWindow && !parentWindow.isDestroyed()
      ? dialog.showOpenDialog(parentWindow, options)
      : dialog.showOpenDialog(options)
}

async function isValidRegularAudioFile(
  rawPath: string,
  platform: NodeJS.Platform,
  fsOps: AudioFolderEnumerateFsOps,
): Promise<string | null> {
  const validated = validateLocalAudioPath(rawPath, platform)
  if (!validated.ok) return null
  try {
    const entryStats = await fsOps.lstat(validated.filePath)
    if (entryStats.isSymbolicLink()) {
      const resolvedTarget = await fsOps.realpath(validated.filePath)
      if (!validateLocalAudioPath(resolvedTarget, platform).ok) return null
      const targetStats = await fsOps.stat(resolvedTarget)
      return targetStats.isFile() ? validated.filePath : null
    }
    return entryStats.isFile() ? validated.filePath : null
  } catch {
    return null
  }
}

/**
 * Open the native file picker for local audio selection (music tracks, ambient
 * clips, soundboard sounds, and single-file relinking).
 */
export async function pickAudioFiles(
  rawOptions: PickAudioFilesOptions | undefined,
  parentWindow: BrowserWindow | null = null,
  deps: AudioPickerDeps = {},
): Promise<string[] | null> {
  const { multiple } = validatePickAudioFilesOptions(rawOptions)
  const platform = deps.platform ?? process.platform
  const getAppPath = deps.getAppPath ?? ((name) => app.getPath(name))
  const showOpenDialog = deps.showOpenDialog ?? defaultDialogOpener(parentWindow)
  const fsOps: AudioFolderEnumerateFsOps = deps.fsOps
    ? { ...DEFAULT_ENUMERATE_FS_OPS, ...deps.fsOps }
    : DEFAULT_ENUMERATE_FS_OPS

  const defaultPath = resolveAudioPickerDefaultPath(getAppPath)
  const { canceled, filePaths } = await showOpenDialog({
    title: multiple ? 'Select audio files' : 'Select audio file',
    ...(defaultPath ? { defaultPath } : {}),
    filters: [{ name: 'Audio Files', extensions: [...AUDIO_PICKER_EXTENSIONS] }],
    properties: multiple ? ['openFile', 'multiSelections'] : ['openFile'],
  })

  if (canceled || filePaths.length === 0) {
    return null
  }

  const selected = multiple ? filePaths : filePaths.slice(0, 1)
  const validPaths: string[] = []
  for (const candidate of selected) {
    const valid = await isValidRegularAudioFile(candidate, platform, fsOps)
    if (valid) {
      validPaths.push(valid)
    }
  }

  if (validPaths.length > 0) {
    saveLastAudioDirectory(dirname(validPaths[0]), getAppPath)
  }

  return validPaths
}

/**
 * Recursively enumerate supported local audio files inside a user-selected
 * folder with bounded depth/entry/file caps, strict local-path validation,
 * and safe handling of symbolic links / Windows directory junctions (directory
 * links are skipped and realpath containment + cycle detection are enforced).
 */
export async function enumerateAudioFolder(
  folderPath: string,
  options: {
    platform?: NodeJS.Platform
    fsOps?: Partial<AudioFolderEnumerateFsOps>
    limits?: Partial<typeof AUDIO_FOLDER_LIMITS>
  } = {},
): Promise<PickAudioFolderResult> {
  const platform = options.platform ?? process.platform
  const fsOps: AudioFolderEnumerateFsOps = options.fsOps
    ? { ...DEFAULT_ENUMERATE_FS_OPS, ...options.fsOps }
    : DEFAULT_ENUMERATE_FS_OPS
  const maxDepth = options.limits?.maxDepth ?? AUDIO_FOLDER_LIMITS.maxDepth
  const maxEntriesVisited =
    options.limits?.maxEntriesVisited ?? AUDIO_FOLDER_LIMITS.maxEntriesVisited
  const maxFiles = options.limits?.maxFiles ?? AUDIO_FOLDER_LIMITS.maxFiles

  const resolvedRoot = resolve(folderPath)
  const rootStats = await fsOps.stat(resolvedRoot)
  if (!rootStats.isDirectory()) {
    throw new Error('Selected path is not a directory')
  }
  const rootRealPath = await fsOps.realpath(resolvedRoot)

  const visitedRealDirs = new Set<string>([normalizeDirKey(rootRealPath, platform)])
  const filePaths: string[] = []
  let entriesVisited = 0
  let truncated = false
  let stopWalk = false

  const walk = async (currentDir: string, depth: number): Promise<void> => {
    if (stopWalk) return

    let entries
    try {
      entries = await fsOps.readdir(currentDir, { withFileTypes: true })
    } catch {
      return
    }

    entries.sort((a, b) => a.name.localeCompare(b.name))

    for (const entry of entries) {
      if (stopWalk) return
      entriesVisited += 1
      if (entriesVisited > maxEntriesVisited) {
        truncated = true
        stopWalk = true
        return
      }

      // Skip all symbolic links / Windows directory junctions to avoid symlink
      // loops and escaping the selected directory tree.
      if (entry.isSymbolicLink()) {
        continue
      }

      const entryPath = join(currentDir, entry.name)

      if (entry.isDirectory()) {
        if (depth >= maxDepth) {
          truncated = true
          continue
        }
        try {
          const dirLstat = await fsOps.lstat(entryPath)
          if (dirLstat.isSymbolicLink() || !dirLstat.isDirectory()) {
            continue
          }
          const dirReal = await fsOps.realpath(entryPath)
          const dirKey = normalizeDirKey(dirReal, platform)
          if (visitedRealDirs.has(dirKey) || !isInsideDir(rootRealPath, dirReal, platform)) {
            continue
          }
          visitedRealDirs.add(dirKey)
          await walk(entryPath, depth + 1)
        } catch {
          continue
        }
        continue
      }

      if (entry.isFile()) {
        const validated = validateLocalAudioPath(entryPath, platform)
        if (!validated.ok) continue
        if (filePaths.length >= maxFiles) {
          truncated = true
          stopWalk = true
          return
        }
        filePaths.push(validated.filePath)
      }
    }
  }

  await walk(resolvedRoot, 0)

  return {
    folderPath: resolvedRoot,
    filePaths,
    truncated,
  }
}

/**
 * Open the native folder picker for soundboard "Add folder" using the
 * remembered source audio directory, persist the chosen directory on success,
 * and return bounded, validated recursive local audio file paths.
 */
export async function pickAudioFolder(
  parentWindow: BrowserWindow | null = null,
  deps: AudioPickerDeps = {},
): Promise<PickAudioFolderResult | null> {
  const platform = deps.platform ?? process.platform
  const getAppPath = deps.getAppPath ?? ((name) => app.getPath(name))
  const showOpenDialog = deps.showOpenDialog ?? defaultDialogOpener(parentWindow)

  const defaultPath = resolveAudioPickerDefaultPath(getAppPath)
  const { canceled, filePaths } = await showOpenDialog({
    title: 'Add soundboard folder',
    ...(defaultPath ? { defaultPath } : {}),
    properties: ['openDirectory'],
  })

  if (canceled || filePaths.length === 0) {
    return null
  }

  const selectedDir = filePaths[0]
  saveLastAudioDirectory(selectedDir, getAppPath)

  return enumerateAudioFolder(selectedDir, {
    platform,
    fsOps: deps.fsOps,
    limits: deps.limits,
  })
}
