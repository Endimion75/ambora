import { app } from 'electron'
import { constants as fsConstants, createReadStream } from 'node:fs'
import { lstat, mkdir, open, realpath, rm, stat } from 'node:fs/promises'
import { basename, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type {
  Campaign,
  CampaignMediaType,
  CollectCampaignMediaResult,
  CollectMediaProgress,
} from '../shared/types'
import { validateSingleCampaign } from './campaignValidation'
import { validateLocalAudioPath } from './localAudioPath'

interface MediaReference {
  mediaType: CampaignMediaType
  /** Exact path string stored on the campaign item (used for `pathUpdates` / `failures`). */
  originalPath: string
  /** Platform-normalized path returned by `validateLocalAudioPath()`. */
  validatedPath: string
}

interface CopyTask extends MediaReference {
  size: number
  typeDir: string
}

export interface CollectMediaFsOps {
  lstat: typeof lstat
  mkdir: typeof mkdir
  open: typeof open
  realpath: typeof realpath
  rm: typeof rm
  stat: typeof stat
}

export const DEFAULT_FS_OPS: CollectMediaFsOps = {
  lstat,
  mkdir,
  open,
  realpath,
  rm,
  stat,
}

const MAX_REQUEST_ID_LENGTH = 128
const MAX_CAMPAIGN_ID_LENGTH = 128
const MAX_CONCURRENT_COLLECTS = 4
const MAX_DESTINATION_ATTEMPTS = 10_000
const MAX_EXCLUSIVE_OPEN_RETRIES = 32

// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\x00-\x1f]/
const WINDOWS_PROHIBITED_SEGMENT_RE = /[<>:"/\\|?*]/
const WINDOWS_RESERVED_DEVICE_RE = /^(?:CON|PRN|AUX|NUL|(?:COM|LPT)[0-9\u00b9\u00b2\u00b3])$/i

const activeCampaignCollects = new Set<string>()

/**
 * Validate a `campaign:collect-media` IPC request identifier.
 */
export function validateCollectRequestId(requestId: unknown): string | null {
  if (
    typeof requestId !== 'string' ||
    requestId.trim().length === 0 ||
    requestId.length > MAX_REQUEST_ID_LENGTH ||
    CONTROL_CHAR_RE.test(requestId)
  ) {
    return null
  }
  return requestId
}

/**
 * Validate a single managed directory/filename segment across platforms
 * (rejecting traversal, separators, Windows reserved device names including
 * superscript COM/LPT forms, NTFS ADS colons, prohibited chars, and trailing
 * dots or spaces).
 */
export function isSafeManagedSegment(segment: string, maxLength = 255): boolean {
  if (
    typeof segment !== 'string' ||
    segment.length === 0 ||
    segment.length > maxLength ||
    segment === '.' ||
    segment === '..' ||
    CONTROL_CHAR_RE.test(segment) ||
    WINDOWS_PROHIBITED_SEGMENT_RE.test(segment) ||
    /[ .]$/.test(segment)
  ) {
    return false
  }
  const baseName = segment.split('.')[0] ?? ''
  if (WINDOWS_RESERVED_DEVICE_RE.test(baseName)) {
    return false
  }
  return true
}

/**
 * Validate a campaign identifier before using it as a managed subdirectory name
 * under `<userData>/ambora-data/campaigns/<id>`.
 */
export function validateManagedCampaignId(campaignId: unknown): string {
  if (typeof campaignId !== 'string' || !isSafeManagedSegment(campaignId, MAX_CAMPAIGN_ID_LENGTH)) {
    throw new Error('Invalid campaign id')
  }
  return campaignId
}

function normalizeLockKey(targetPath: string): string {
  const resolved = resolve(targetPath)
  return process.platform === 'win32' || process.platform === 'darwin'
    ? resolved.toLowerCase()
    : resolved
}

function rawMediaReferences(
  campaign: Campaign,
): Array<{ mediaType: CampaignMediaType; localFilePath: string }> {
  return [
    ...campaign.climates.flatMap((climate) => [
      ...climate.tracks
        .filter(
          (track): track is typeof track & { localFilePath: string } =>
            track.source === 'local' &&
            typeof track.localFilePath === 'string' &&
            track.localFilePath.length > 0,
        )
        .map((track) => ({
          mediaType: 'music' as const,
          localFilePath: track.localFilePath,
        })),
      ...(climate.ambientLayers ?? []).flatMap((layer) =>
        layer.clips
          .filter((clip) => typeof clip.localFilePath === 'string' && clip.localFilePath.length > 0)
          .map((clip) => ({
            mediaType: 'ambient' as const,
            localFilePath: clip.localFilePath,
          })),
      ),
    ]),
    ...(campaign.soundboard ?? [])
      .filter((sound) => typeof sound.localFilePath === 'string' && sound.localFilePath.length > 0)
      .map((sound) => ({
        mediaType: 'sfx' as const,
        localFilePath: sound.localFilePath,
      })),
  ]
}

export function isInside(parent: string, candidate: string): boolean {
  const normalizedParent =
    process.platform === 'win32' ? resolve(parent).toLowerCase() : resolve(parent)
  const normalizedCandidate =
    process.platform === 'win32' ? resolve(candidate).toLowerCase() : resolve(candidate)
  const rel = relative(normalizedParent, normalizedCandidate)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

function numberedName(fileName: string, index: number): string {
  const extension = extname(fileName)
  const stem = basename(fileName, extension)
  return `${stem}-${index}${extension}`
}

export function failureReason(error: unknown): string {
  const code = (error as NodeJS.ErrnoException)?.code
  switch (code) {
    case 'ENOENT':
      return 'File not found'
    case 'EACCES':
    case 'EPERM':
      return 'Permission denied'
    case 'ENOSPC':
      return 'Not enough disk space'
    case 'EISDIR':
      return 'Source is not a file'
    case 'ELOOP':
      return 'Unsafe symbolic link in managed media directory'
    default:
      return error instanceof Error ? error.message : 'Could not copy file'
  }
}

/**
 * Verify (and optionally create one segment at a time) a chain of managed
 * directories beneath `rootDir`. Rejects symbolic links, Windows directory
 * junctions, non-directory entries, and any resolved path escaping its parent.
 *
 * Returns `{ lexicalPath, realPath }` when the chain exists and is verified,
 * or `null` when `ensure` is false and a segment does not yet exist.
 */
export async function verifyManagedDirectoryChain(
  rootDir: string,
  segments: string[],
  ensure: boolean,
  fsOps: CollectMediaFsOps,
): Promise<{ lexicalPath: string; realPath: string } | null> {
  const lexicalRoot = resolve(rootDir)
  try {
    const rootStats = await fsOps.lstat(lexicalRoot)
    if (rootStats.isSymbolicLink()) {
      throw new Error('Unsafe symbolic link or junction in managed userData directory')
    }
    if (!rootStats.isDirectory()) {
      throw new Error('Managed userData path is not a directory')
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
      if (!ensure) return null
      await fsOps.mkdir(lexicalRoot, { recursive: true })
      const createdStats = await fsOps.lstat(lexicalRoot)
      if (createdStats.isSymbolicLink() || !createdStats.isDirectory()) {
        throw new Error('Managed userData path is not a valid directory')
      }
    } else {
      throw error
    }
  }

  let currentLexical = lexicalRoot
  let currentReal = await fsOps.realpath(lexicalRoot)

  for (const segment of segments) {
    if (!isSafeManagedSegment(segment)) {
      throw new Error(`Invalid managed directory segment "${segment}"`)
    }
    const nextLexical = join(currentLexical, segment)
    if (!isInside(currentLexical, nextLexical) || nextLexical === currentLexical) {
      throw new Error('Managed media directory escaped containment')
    }

    let entryStats
    try {
      entryStats = await fsOps.lstat(nextLexical)
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
        if (!ensure) return null
        try {
          await fsOps.mkdir(nextLexical)
        } catch (mkdirError) {
          if ((mkdirError as NodeJS.ErrnoException)?.code !== 'EEXIST') {
            throw mkdirError
          }
        }
        entryStats = await fsOps.lstat(nextLexical)
      } else {
        throw error
      }
    }

    if (entryStats.isSymbolicLink()) {
      throw new Error('Unsafe symbolic link or junction in managed media directory')
    }
    if (!entryStats.isDirectory()) {
      throw new Error('Managed media directory path is not a directory')
    }

    const nextReal = await fsOps.realpath(nextLexical)
    if (!isInside(currentReal, nextReal) || nextReal === currentReal) {
      throw new Error('Resolved managed media directory escaped containment')
    }

    currentLexical = nextLexical
    currentReal = nextReal
  }

  return { lexicalPath: currentLexical, realPath: currentReal }
}

/**
 * Validate a source path that lies lexically inside the campaign's managed
 * `media/` directory. Ensures neither the managed directory chain nor any
 * intermediate segment nor the file itself is a symlink/junction, and that the
 * resolved path stays inside the resolved `media/` directory.
 */
async function verifyAlreadyManagedFile(
  userDataDir: string,
  campaignId: string,
  mediaDir: string,
  candidatePath: string,
  fsOps: CollectMediaFsOps,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const verifiedMediaDir = await verifyManagedDirectoryChain(
    userDataDir,
    ['ambora-data', 'campaigns', campaignId, 'media'],
    false,
    fsOps,
  )
  if (!verifiedMediaDir) {
    return { ok: false, reason: 'File not found' }
  }

  const rel = relative(mediaDir, resolve(candidatePath))
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) {
    return { ok: false, reason: 'Managed media file escaped containment' }
  }

  const parts = rel.split(sep).filter(Boolean)
  if (parts.length === 0) {
    return { ok: false, reason: 'Source is not a file' }
  }

  // Walk every intermediate directory component under media/ with lstat to reject
  // symlinks and Windows directory junctions without following them.
  let walkLexical = mediaDir
  let walkReal = verifiedMediaDir.realPath
  for (let i = 0; i < parts.length - 1; i += 1) {
    walkLexical = join(walkLexical, parts[i])
    const dirStats = await fsOps.lstat(walkLexical)
    if (dirStats.isSymbolicLink()) {
      return { ok: false, reason: 'Unsafe symbolic link or junction in managed media directory' }
    }
    if (!dirStats.isDirectory()) {
      return { ok: false, reason: 'Managed media directory path is not a directory' }
    }
    const nextReal = await fsOps.realpath(walkLexical)
    if (!isInside(walkReal, nextReal) || nextReal === walkReal) {
      return { ok: false, reason: 'Resolved managed media path escaped containment' }
    }
    walkReal = nextReal
  }

  const fileLexical = join(walkLexical, parts[parts.length - 1])
  const fileStats = await fsOps.lstat(fileLexical)
  if (fileStats.isSymbolicLink()) {
    return { ok: false, reason: 'Managed media file cannot be a symbolic link' }
  }
  if (!fileStats.isFile()) {
    return { ok: false, reason: 'Source is not a file' }
  }

  const fileReal = await fsOps.realpath(fileLexical)
  if (!isInside(verifiedMediaDir.realPath, fileReal) || fileReal === verifiedMediaDir.realPath) {
    return { ok: false, reason: 'Resolved managed media file escaped containment' }
  }

  return { ok: true }
}

/**
 * Choose an unused destination filename inside `typeDir` using `lstat()` (so
 * pre-existing symlinks, broken symlinks, directories, or files are never
 * followed or reused).
 */
async function availableDestination(
  typeDir: string,
  safeBaseName: string,
  fsOps: CollectMediaFsOps,
  startIndex = 1,
): Promise<{ path: string; nextIndex: number }> {
  let index = startIndex

  for (let attempts = 0; attempts < MAX_DESTINATION_ATTEMPTS; attempts += 1) {
    const fileName = index === 1 ? safeBaseName : numberedName(safeBaseName, index)
    if (!isSafeManagedSegment(fileName)) {
      throw new Error('Unsafe destination filename')
    }
    const candidate = join(typeDir, fileName)
    if (!isInside(typeDir, candidate) || candidate === typeDir) {
      throw new Error('Destination path escaped managed media directory')
    }

    try {
      await fsOps.lstat(candidate)
      index += 1
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
        return { path: candidate, nextIndex: index + 1 }
      }
      throw error
    }
  }

  throw new Error('Too many filename collisions in managed media directory')
}

interface OwnedFileIdentity {
  dev: number | bigint
  ino: number | bigint
}

function hasValidIdentity(stats: {
  dev?: number | bigint
  ino?: number | bigint
}): stats is OwnedFileIdentity {
  const { dev, ino } = stats
  const validDev = typeof dev === 'number' || typeof dev === 'bigint'
  const validIno = (typeof ino === 'number' && ino !== 0) || (typeof ino === 'bigint' && ino !== 0n)
  return validDev && validIno
}

function sameFileIdentity(a: OwnedFileIdentity, b: OwnedFileIdentity): boolean {
  return a.dev === b.dev && a.ino === b.ino
}

/**
 * Remove a partially written destination file ONLY after re-verifying managed
 * directory containment, non-symlink file type, resolved realpath containment,
 * and file identity (`dev`/`ino`). Refuses deletion rather than risking removal
 * of an unrelated or replaced file.
 *
 * Residual OS limitation: Node.js userland cannot combine path revalidation
 * and unlink into a single kernel-atomic `unlinkat` call.
 */
async function safeRemoveOwnedPartialFile(
  userDataDir: string,
  campaignId: string,
  mediaType: CampaignMediaType,
  destination: string,
  expectedIdentity: OwnedFileIdentity,
  fsOps: CollectMediaFsOps,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  try {
    const reverifiedTypeDir = await verifyManagedDirectoryChain(
      userDataDir,
      ['ambora-data', 'campaigns', campaignId, 'media', mediaType],
      false,
      fsOps,
    )
    if (!reverifiedTypeDir) {
      return { ok: false, reason: 'Managed media directory could not be reverified for cleanup' }
    }
    if (
      !isInside(reverifiedTypeDir.lexicalPath, destination) ||
      destination === reverifiedTypeDir.lexicalPath
    ) {
      return { ok: false, reason: 'Partial destination escaped lexical containment before cleanup' }
    }

    let currentStats: Awaited<ReturnType<typeof lstat>>
    try {
      currentStats = await fsOps.lstat(destination)
    } catch (statError) {
      if ((statError as NodeJS.ErrnoException)?.code === 'ENOENT') {
        return { ok: true }
      }
      return { ok: false, reason: 'Could not inspect partial destination before cleanup' }
    }

    if (currentStats.isSymbolicLink() || !currentStats.isFile()) {
      return { ok: false, reason: 'Partial destination is no longer a regular file' }
    }
    if (!hasValidIdentity(currentStats) || !sameFileIdentity(currentStats, expectedIdentity)) {
      return { ok: false, reason: 'Partial destination identity changed before cleanup' }
    }

    const currentReal = await fsOps.realpath(destination)
    if (
      !isInside(reverifiedTypeDir.realPath, currentReal) ||
      currentReal === reverifiedTypeDir.realPath
    ) {
      return {
        ok: false,
        reason: 'Partial destination escaped resolved containment before cleanup',
      }
    }

    await fsOps.rm(destination, { force: false })
    return { ok: true }
  } catch (cleanupError) {
    return {
      ok: false,
      reason:
        cleanupError instanceof Error
          ? cleanupError.message
          : 'Could not safely remove partial destination file',
    }
  }
}

async function copyExclusiveWithProgress(
  sourcePath: string,
  userDataDir: string,
  campaignId: string,
  mediaType: CampaignMediaType,
  safeBaseName: string,
  fsOps: CollectMediaFsOps,
  onChunk: (bytes: number) => void,
): Promise<string> {
  const openFlags =
    fsConstants.O_WRONLY |
    fsConstants.O_CREAT |
    fsConstants.O_EXCL |
    (typeof fsConstants.O_NOFOLLOW === 'number' ? fsConstants.O_NOFOLLOW : 0)

  let nextIndex = 1

  for (let retry = 0; retry < MAX_EXCLUSIVE_OPEN_RETRIES; retry += 1) {
    const verifiedTypeDir = await verifyManagedDirectoryChain(
      userDataDir,
      ['ambora-data', 'campaigns', campaignId, 'media', mediaType],
      true,
      fsOps,
    )
    if (!verifiedTypeDir) {
      throw new Error('Could not verify managed media directory')
    }

    const picked = await availableDestination(
      verifiedTypeDir.lexicalPath,
      safeBaseName,
      fsOps,
      nextIndex,
    )
    nextIndex = picked.nextIndex
    const destination = picked.path

    let handle: Awaited<ReturnType<typeof open>>
    try {
      handle = await fsOps.open(destination, openFlags, 0o666)
    } catch (openError) {
      const code = (openError as NodeJS.ErrnoException)?.code
      // Never delete a pre-existing file or symlink when exclusive creation fails;
      // advance to the next numbered candidate instead.
      if (code === 'EEXIST' || code === 'ELOOP') {
        continue
      }
      throw openError
    }

    // Track whether both managed containment and file ownership/identity were
    // established before streaming. If verification fails, never delete
    // `destination` because its containment/ownership cannot be trusted.
    let containmentAndOwnershipVerified = false
    let ownedIdentity: OwnedFileIdentity | null = null

    try {
      const handleStats = await handle.stat()
      if (!handleStats.isFile() || !hasValidIdentity(handleStats)) {
        throw new Error('Could not verify created destination file identity')
      }

      const destLstat = await fsOps.lstat(destination)
      if (destLstat.isSymbolicLink() || !destLstat.isFile()) {
        throw new Error('Destination path is not a regular managed file')
      }
      if (!hasValidIdentity(destLstat) || !sameFileIdentity(handleStats, destLstat)) {
        throw new Error('Destination file identity mismatch after creation')
      }

      const realDest = await fsOps.realpath(destination)
      if (!isInside(verifiedTypeDir.realPath, realDest) || realDest === verifiedTypeDir.realPath) {
        throw new Error('Destination path escaped managed media directory')
      }

      ownedIdentity = { dev: handleStats.dev, ino: handleStats.ino }
      containmentAndOwnershipVerified = true

      const meter = new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          onChunk(chunk.length)
          callback(null, chunk)
        },
      })

      await pipeline(
        createReadStream(sourcePath),
        meter,
        handle.createWriteStream({ autoClose: true }),
      )
      return destination
    } catch (error) {
      await handle.close().catch(() => undefined)
      if (containmentAndOwnershipVerified && ownedIdentity) {
        const cleanup = await safeRemoveOwnedPartialFile(
          userDataDir,
          campaignId,
          mediaType,
          destination,
          ownedIdentity,
          fsOps,
        )
        if (!cleanup.ok) {
          console.warn(`[collect-media] Refused unsafe cleanup after copy error: ${cleanup.reason}`)
          const baseMessage = error instanceof Error ? error.message : 'Could not copy file'
          throw new Error(`${baseMessage} (cleanup skipped: ${cleanup.reason})`)
        }
      }
      throw error
    }
  }

  throw new Error('Could not allocate an exclusive destination file')
}

export async function collectCampaignMedia(
  campaign: Campaign,
  onProgress?: (progress: CollectMediaProgress) => void,
  fsOpsOverride?: Partial<CollectMediaFsOps>,
): Promise<CollectCampaignMediaResult> {
  const fsOps: CollectMediaFsOps = fsOpsOverride
    ? { ...DEFAULT_FS_OPS, ...fsOpsOverride }
    : DEFAULT_FS_OPS
  // Validate campaign ID first so callers receive the explicit `Invalid campaign id`
  // error when a campaign ID attempts path traversal or uses unsafe Windows names.
  const rawId =
    campaign && typeof campaign === 'object' ? (campaign as { id?: unknown }).id : undefined
  const campaignId = validateManagedCampaignId(rawId)

  const validatedCampaign = validateSingleCampaign(campaign)
  if (!validatedCampaign.ok) {
    throw new Error(`Invalid campaign data: ${validatedCampaign.error}`)
  }

  const userDataDir = resolve(app.getPath('userData'))
  const campaignsDir = resolve(userDataDir, 'ambora-data', 'campaigns')
  const campaignDir = resolve(campaignsDir, campaignId)
  if (!isInside(campaignsDir, campaignDir) || campaignDir === campaignsDir) {
    throw new Error('Invalid campaign id')
  }

  const lockKey = normalizeLockKey(campaignDir)
  if (activeCampaignCollects.has(lockKey)) {
    throw new Error('Media collection is already in progress for this campaign')
  }
  if (activeCampaignCollects.size >= MAX_CONCURRENT_COLLECTS) {
    throw new Error('Too many media collection operations are already in progress')
  }

  activeCampaignCollects.add(lockKey)
  try {
    const mediaDir = join(campaignDir, 'media')
    const result: Omit<CollectCampaignMediaResult, 'finalProgress'> = {
      copiedFiles: 0,
      skippedFiles: 0,
      copiedBytes: 0,
      failures: [],
      pathUpdates: [],
    }

    const referencesByOriginalPath = new Map<
      string,
      { mediaType: CampaignMediaType; localFilePath: string }
    >()
    for (const reference of rawMediaReferences(validatedCampaign.value)) {
      // Store each source once. Its first role only decides which human-readable
      // type directory receives the copy; the directory has no semantic meaning.
      if (!referencesByOriginalPath.has(reference.localFilePath)) {
        referencesByOriginalPath.set(reference.localFilePath, reference)
      }
    }
    const uniqueReferences = [...referencesByOriginalPath.values()]
    let completedFiles = 0
    let completedBytes = 0
    let copiedBytes = 0
    onProgress?.({
      completedFiles,
      totalFiles: uniqueReferences.length,
      copiedFiles: result.copiedFiles,
      skippedFiles: result.skippedFiles,
      failedFiles: result.failures.length,
      completedBytes,
      copiedBytes,
      totalBytes: 0,
      failures: [...result.failures],
    })

    const copyTasks: CopyTask[] = []

    for (const { mediaType, localFilePath } of uniqueReferences) {
      try {
        const validatedPathResult = validateLocalAudioPath(localFilePath)
        if (!validatedPathResult.ok) {
          result.failures.push({
            sourcePath: localFilePath,
            reason: validatedPathResult.reason,
          })
          completedFiles += 1
          continue
        }

        const validatedPath = validatedPathResult.filePath
        const typeDir = join(mediaDir, mediaType)

        // Any location below media/ is checked with lstat + realpath so symlinks
        // or junctions planted inside the managed tree are rejected rather than
        // trusted as already-managed media.
        if (isInside(mediaDir, resolve(validatedPath))) {
          const managedCheck = await verifyAlreadyManagedFile(
            userDataDir,
            campaignId,
            mediaDir,
            validatedPath,
            fsOps,
          )
          if (!managedCheck.ok) {
            result.failures.push({
              sourcePath: localFilePath,
              reason: managedCheck.reason,
            })
            completedFiles += 1
            continue
          }
          result.skippedFiles += 1
          completedFiles += 1
          continue
        }

        // Source paths outside managed media/ intentionally use `stat()` so
        // legitimate external libraries and user-managed source links keep working.
        const sourceStats = await fsOps.stat(validatedPath)
        if (!sourceStats.isFile()) {
          result.failures.push({ sourcePath: localFilePath, reason: 'Source is not a file' })
          completedFiles += 1
          continue
        }

        copyTasks.push({
          mediaType,
          originalPath: localFilePath,
          validatedPath,
          size: sourceStats.size,
          typeDir,
        })
      } catch (error) {
        result.failures.push({
          sourcePath: localFilePath,
          reason: failureReason(error),
        })
        completedFiles += 1
      }
    }

    const totalBytes = copyTasks.reduce((total, task) => total + task.size, 0)
    let lastReportedBytes = 0
    const reportProgress = (): void => {
      onProgress?.({
        completedFiles,
        totalFiles: uniqueReferences.length,
        copiedFiles: result.copiedFiles,
        skippedFiles: result.skippedFiles,
        failedFiles: result.failures.length,
        completedBytes,
        copiedBytes,
        totalBytes,
        failures: [...result.failures],
      })
      lastReportedBytes = completedBytes
    }
    reportProgress()

    for (const task of copyTasks) {
      let taskBytes = 0
      try {
        const safeBaseName = basename(task.validatedPath)
        if (!isSafeManagedSegment(safeBaseName)) {
          throw new Error('Source filename is not permitted in managed media directory')
        }
        const destination = await copyExclusiveWithProgress(
          task.validatedPath,
          userDataDir,
          campaignId,
          task.mediaType,
          safeBaseName,
          fsOps,
          (bytes) => {
            taskBytes += bytes
            completedBytes += bytes
            copiedBytes += bytes
            if (completedBytes - lastReportedBytes >= 1024 * 1024) reportProgress()
          },
        )
        result.copiedFiles += 1
        result.copiedBytes += task.size
        result.pathUpdates.push({
          sourcePath: task.originalPath,
          collectedPath: destination,
        })
      } catch (error) {
        result.failures.push({ sourcePath: task.originalPath, reason: failureReason(error) })
        completedBytes += task.size - taskBytes
        copiedBytes -= taskBytes
      } finally {
        completedFiles += 1
        reportProgress()
      }
    }

    return {
      ...result,
      finalProgress: {
        completedFiles,
        totalFiles: uniqueReferences.length,
        copiedFiles: result.copiedFiles,
        skippedFiles: result.skippedFiles,
        failedFiles: result.failures.length,
        completedBytes,
        copiedBytes,
        totalBytes,
        failures: [...result.failures],
      },
    }
  } finally {
    activeCampaignCollects.delete(lockKey)
  }
}
