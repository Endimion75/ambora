import type { Campaign, CampaignMediaType } from './types'

// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\x00-\x1f]/
const WINDOWS_DRIVE_PREFIX_RE = /^([a-zA-Z]):(?:[\\/]|$)/
const WINDOWS_PROHIBITED_SEGMENT_RE = /[<>:"|?*]/

export type PathStyle = 'win32' | 'posix'

export interface NormalizedFolderPath {
  style: PathStyle
  /** Normalized absolute folder path without trailing slash (except roots `X:\` or `/`). */
  normalized: string
  /** Canonical comparison key (lowercased on Windows and macOS-style win32 matching). */
  matchKey: string
  /** Separator for this path style (`\` or `/`). */
  sep: '\\' | '/'
}

export interface RelocatableMediaReference {
  itemId: string
  itemType: CampaignMediaType
  itemName: string
  contextName?: string
  originalPath: string
}

export interface MediaRelocationMatch extends RelocatableMediaReference {
  replacementPath: string
}

export interface MediaRelocationPreview {
  valid: boolean
  error?: string
  originalFolder: string
  replacementFolder: string
  totalLocalReferences: number
  matchedReferences: MediaRelocationMatch[]
  unchangedCount: number
  /** Exact originalPath -> replacementPath map for applying updates. */
  replacements: Map<string, string>
  /** Unique candidate replacement paths to verify on disk. */
  uniqueReplacementPaths: string[]
}

/**
 * Normalize an absolute Windows (`D:\RPG Audio Library\`) or POSIX (`/mnt/audio/`)
 * folder path for boundary-safe prefix matching and joining.
 *
 * Pure string implementation (no `node:path` dependency) so renderer, main
 * process, and unit tests behave identically across platforms.
 */
export function normalizeFolderPath(
  rawPath: string,
  platform: NodeJS.Platform = 'win32',
): { ok: true; folder: NormalizedFolderPath } | { ok: false; error: string } {
  if (typeof rawPath !== 'string' || rawPath.trim().length === 0) {
    return { ok: false, error: 'Folder path is required' }
  }
  const trimmed = rawPath.trim()
  if (CONTROL_CHAR_RE.test(trimmed)) {
    return { ok: false, error: 'Folder path contains invalid control characters' }
  }
  if (trimmed.startsWith('\\\\') || trimmed.startsWith('//')) {
    return { ok: false, error: 'Network UNC and device paths are not supported' }
  }

  const winMatch = WINDOWS_DRIVE_PREFIX_RE.exec(trimmed)
  if (winMatch) {
    const drive = winMatch[1].toUpperCase()
    const rest = trimmed.slice(2)
    if (rest.includes(':')) {
      return { ok: false, error: 'Invalid Windows folder path' }
    }
    const rawSegments = rest.split(/[\\/]+/).filter(Boolean)
    const segments: string[] = []
    for (const segment of rawSegments) {
      if (segment === '.') continue
      if (segment === '..') {
        return { ok: false, error: 'Folder path cannot contain ".." traversal segments' }
      }
      if (WINDOWS_PROHIBITED_SEGMENT_RE.test(segment)) {
        return { ok: false, error: 'Folder path contains prohibited Windows characters' }
      }
      segments.push(segment)
    }
    const normalized = segments.length === 0 ? `${drive}:\\` : `${drive}:\\${segments.join('\\')}`
    return {
      ok: true,
      folder: {
        style: 'win32',
        normalized,
        matchKey: normalized.toLowerCase(),
        sep: '\\',
      },
    }
  }

  if (trimmed.startsWith('/')) {
    const rawSegments = trimmed.split(/\/+/).filter(Boolean)
    const segments: string[] = []
    for (const segment of rawSegments) {
      if (segment === '.') continue
      if (segment === '..') {
        return { ok: false, error: 'Folder path cannot contain ".." traversal segments' }
      }
      segments.push(segment)
    }
    const normalized = segments.length === 0 ? '/' : `/${segments.join('/')}`
    const caseInsensitive = platform === 'darwin'
    return {
      ok: true,
      folder: {
        style: 'posix',
        normalized,
        matchKey: caseInsensitive ? normalized.toLowerCase() : normalized,
        sep: '/',
      },
    }
  }

  return {
    ok: false,
    error: 'Folder path must be an absolute path (for example, D:\\RPG Audio Library)',
  }
}

function normalizeCandidateFilePath(
  filePath: string,
  expectedStyle: PathStyle,
): { normalized: string; segments: string[]; root: string } | null {
  if (typeof filePath !== 'string' || filePath.trim().length === 0) return null
  if (CONTROL_CHAR_RE.test(filePath)) return null
  if (filePath.startsWith('\\\\') || filePath.startsWith('//')) return null

  if (expectedStyle === 'win32') {
    const winMatch = WINDOWS_DRIVE_PREFIX_RE.exec(filePath)
    if (!winMatch) return null
    const drive = winMatch[1].toUpperCase()
    const rest = filePath.slice(2)
    // Must have a separator immediately after drive letter (`X:\...` or `X:/...`)
    if (!rest.startsWith('\\') && !rest.startsWith('/')) return null
    if (rest.includes(':')) return null

    const rawSegments = rest.split(/[\\/]+/).filter(Boolean)
    const resolved: string[] = []
    for (const segment of rawSegments) {
      if (segment === '.') continue
      if (segment === '..') {
        if (resolved.length === 0) return null
        resolved.pop()
      } else {
        resolved.push(segment)
      }
    }
    if (resolved.length === 0) return null
    return {
      root: `${drive}:\\`,
      segments: resolved,
      normalized: `${drive}:\\${resolved.join('\\')}`,
    }
  }

  if (!filePath.startsWith('/')) return null
  const rawSegments = filePath.split(/\/+/).filter(Boolean)
  const resolved: string[] = []
  for (const segment of rawSegments) {
    if (segment === '.') continue
    if (segment === '..') {
      if (resolved.length === 0) return null
      resolved.pop()
    } else {
      resolved.push(segment)
    }
  }
  if (resolved.length === 0) return null
  return {
    root: '/',
    segments: resolved,
    normalized: `/${resolved.join('/')}`,
  }
}

function joinReplacementPath(
  replacement: NormalizedFolderPath,
  relativeSegments: string[],
): string {
  const joinedRelative = relativeSegments.join(replacement.sep)
  if (replacement.normalized.endsWith(replacement.sep)) {
    return `${replacement.normalized}${joinedRelative}`
  }
  return `${replacement.normalized}${replacement.sep}${joinedRelative}`
}

/**
 * Rewrite a single audio file path if and only if it lies strictly beneath
 * `originalFolder` on an actual directory boundary. Preserves original casing
 * of all relative subfolders and the filename.
 */
export function relocateFilePath(
  filePath: string,
  originalFolder: NormalizedFolderPath,
  replacementFolder: NormalizedFolderPath,
  platform: NodeJS.Platform = 'win32',
): string | null {
  const candidate = normalizeCandidateFilePath(filePath, originalFolder.style)
  if (!candidate) return null

  const caseInsensitive =
    originalFolder.style === 'win32' || platform === 'darwin' || platform === 'win32'

  const origParts =
    originalFolder.style === 'win32'
      ? originalFolder.normalized.slice(3).split('\\').filter(Boolean)
      : originalFolder.normalized.slice(1).split('/').filter(Boolean)

  const origRoot = originalFolder.style === 'win32' ? originalFolder.normalized.slice(0, 3) : '/'

  // Root check (drive letter on Windows, `/` on POSIX)
  if (
    (caseInsensitive ? candidate.root.toLowerCase() : candidate.root) !==
    (caseInsensitive ? origRoot.toLowerCase() : origRoot)
  ) {
    return null
  }

  // Must be strictly inside `originalFolder` (at least one file segment below it)
  if (candidate.segments.length <= origParts.length) {
    return null
  }

  for (let i = 0; i < origParts.length; i += 1) {
    const candidateSeg = caseInsensitive
      ? candidate.segments[i].toLowerCase()
      : candidate.segments[i]
    const origSeg = caseInsensitive ? origParts[i].toLowerCase() : origParts[i]
    if (candidateSeg !== origSeg) {
      return null
    }
  }

  const relativeSegments = candidate.segments.slice(origParts.length)
  if (relativeSegments.length === 0) return null

  return joinReplacementPath(replacementFolder, relativeSegments)
}

/**
 * Enumerate every local audio reference (music track, ambient clip, soundboard
 * sound) in a campaign. YouTube tracks and empty placeholder paths are excluded.
 */
export function listCampaignLocalMediaReferences(campaign: Campaign): RelocatableMediaReference[] {
  const references: RelocatableMediaReference[] = []

  for (const climate of campaign.climates) {
    for (const track of climate.tracks) {
      if (
        track.source === 'local' &&
        track.localFilePath &&
        track.localFilePath.trim().length > 0
      ) {
        references.push({
          itemId: track.id,
          itemType: 'music',
          itemName: track.title,
          contextName: climate.name,
          originalPath: track.localFilePath,
        })
      }
    }

    for (const layer of climate.ambientLayers ?? []) {
      for (const clip of layer.clips) {
        if (clip.localFilePath && clip.localFilePath.trim().length > 0) {
          references.push({
            itemId: clip.id,
            itemType: 'ambient',
            itemName: clip.title,
            contextName: `${climate.name} / ${layer.name}`,
            originalPath: clip.localFilePath,
          })
        }
      }
    }
  }

  for (const sound of campaign.soundboard ?? []) {
    if (sound.localFilePath && sound.localFilePath.trim().length > 0) {
      references.push({
        itemId: sound.id,
        itemType: 'sfx',
        itemName: sound.name,
        contextName: 'Soundboard',
        originalPath: sound.localFilePath,
      })
    }
  }

  return references
}

/**
 * Extract up to a few top-level library root hints currently referenced by the
 * campaign (e.g. `D:\RPG Audio Library`) so the user can quickly select an
 * original folder in the Relocate dialog.
 */
export function detectCampaignMediaFolders(campaign: Campaign): string[] {
  const refs = listCampaignLocalMediaReferences(campaign)
  const dirCounts = new Map<string, { display: string; count: number }>()

  for (const ref of refs) {
    const winMatch = WINDOWS_DRIVE_PREFIX_RE.exec(ref.originalPath)
    let dir: string | null = null
    if (winMatch) {
      const normalized = normalizeCandidateFilePath(ref.originalPath, 'win32')
      if (normalized && normalized.segments.length >= 2) {
        dir = `${normalized.root}${normalized.segments.slice(0, -1).join('\\')}`
      } else if (normalized) {
        dir = normalized.root
      }
    } else if (ref.originalPath.startsWith('/')) {
      const normalized = normalizeCandidateFilePath(ref.originalPath, 'posix')
      if (normalized && normalized.segments.length >= 2) {
        dir = `/${normalized.segments.slice(0, -1).join('/')}`
      } else if (normalized) {
        dir = '/'
      }
    }
    if (!dir) continue
    const key = winMatch ? dir.toLowerCase() : dir
    const existing = dirCounts.get(key)
    if (existing) {
      existing.count += 1
    } else {
      dirCounts.set(key, { display: dir, count: 1 })
    }
  }

  return [...dirCounts.values()]
    .sort((a, b) => b.count - a.count || a.display.localeCompare(b.display))
    .slice(0, 6)
    .map((entry) => entry.display)
}

/**
 * Compute a dry-run preview of relocating all matching local audio paths in a
 * campaign from `rawOriginalFolder` to `rawReplacementFolder`.
 *
 * Never mutates the campaign or touches the filesystem.
 */
export function previewCampaignMediaRelocation(
  campaign: Campaign,
  rawOriginalFolder: string,
  rawReplacementFolder: string,
  platform: NodeJS.Platform = 'win32',
): MediaRelocationPreview {
  const references = listCampaignLocalMediaReferences(campaign)

  const original = normalizeFolderPath(rawOriginalFolder, platform)
  if (!original.ok) {
    return {
      valid: false,
      error: `Original folder: ${original.error}`,
      originalFolder: rawOriginalFolder,
      replacementFolder: rawReplacementFolder,
      totalLocalReferences: references.length,
      matchedReferences: [],
      unchangedCount: references.length,
      replacements: new Map(),
      uniqueReplacementPaths: [],
    }
  }

  const replacement = normalizeFolderPath(rawReplacementFolder, platform)
  if (!replacement.ok) {
    return {
      valid: false,
      error: `Replacement folder: ${replacement.error}`,
      originalFolder: original.folder.normalized,
      replacementFolder: rawReplacementFolder,
      totalLocalReferences: references.length,
      matchedReferences: [],
      unchangedCount: references.length,
      replacements: new Map(),
      uniqueReplacementPaths: [],
    }
  }

  if (
    original.folder.style === replacement.folder.style &&
    original.folder.matchKey === replacement.folder.matchKey
  ) {
    return {
      valid: false,
      error: 'Original and replacement folders are the same',
      originalFolder: original.folder.normalized,
      replacementFolder: replacement.folder.normalized,
      totalLocalReferences: references.length,
      matchedReferences: [],
      unchangedCount: references.length,
      replacements: new Map(),
      uniqueReplacementPaths: [],
    }
  }

  const matchedReferences: MediaRelocationMatch[] = []
  const replacements = new Map<string, string>()
  const uniqueReplacementSet = new Set<string>()

  for (const ref of references) {
    const nextPath = relocateFilePath(
      ref.originalPath,
      original.folder,
      replacement.folder,
      platform,
    )
    if (!nextPath) continue
    matchedReferences.push({
      ...ref,
      replacementPath: nextPath,
    })
    replacements.set(ref.originalPath, nextPath)
    uniqueReplacementSet.add(nextPath)
  }

  return {
    valid: true,
    originalFolder: original.folder.normalized,
    replacementFolder: replacement.folder.normalized,
    totalLocalReferences: references.length,
    matchedReferences,
    unchangedCount: references.length - matchedReferences.length,
    replacements,
    uniqueReplacementPaths: [...uniqueReplacementSet],
  }
}

/**
 * Return a new `Campaign` with matching local file paths rewritten according to
 * `replacements`. Leaves unrelated paths, YouTube tracks, ordering, enabled
 * states, ambience presets, and soundboard settings completely untouched.
 */
export function applyCampaignMediaRelocation(
  campaign: Campaign,
  replacements: ReadonlyMap<string, string>,
): { campaign: Campaign; affectedItemIds: string[] } {
  if (replacements.size === 0) {
    return { campaign, affectedItemIds: [] }
  }

  const affectedItemIds: string[] = []

  const updated: Campaign = {
    ...campaign,
    climates: campaign.climates.map((climate) => ({
      ...climate,
      tracks: climate.tracks.map((track) => {
        if (track.source !== 'local' || !track.localFilePath) return track
        const replacement = replacements.get(track.localFilePath)
        if (!replacement || replacement === track.localFilePath) return track
        affectedItemIds.push(track.id)
        return { ...track, localFilePath: replacement }
      }),
      ...(climate.ambientLayers
        ? {
            ambientLayers: climate.ambientLayers.map((layer) => ({
              ...layer,
              clips: layer.clips.map((clip) => {
                const replacement = replacements.get(clip.localFilePath)
                if (!replacement || replacement === clip.localFilePath) return clip
                affectedItemIds.push(clip.id)
                return { ...clip, localFilePath: replacement }
              }),
            })),
          }
        : {}),
    })),
    ...(campaign.soundboard
      ? {
          soundboard: campaign.soundboard.map((sound) => {
            const replacement = replacements.get(sound.localFilePath)
            if (!replacement || replacement === sound.localFilePath) return sound
            affectedItemIds.push(sound.id)
            return { ...sound, localFilePath: replacement }
          }),
        }
      : {}),
  }

  return { campaign: updated, affectedItemIds }
}
