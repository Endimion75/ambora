import { app } from 'electron'
import { createHash, randomUUID } from 'node:crypto'
import { constants as fsConstants, createReadStream } from 'node:fs'
import { open, rename, rm } from 'node:fs/promises'
import { basename, dirname, extname, join, posix, resolve } from 'node:path'
import { Writable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { crc32 } from 'node:zlib'
import {
  AMBORA_ARCHIVE_FORMAT,
  AMBORA_ARCHIVE_VERSION,
  AMBORA_FILE_VERSION,
  type AmboraArchiveManifest,
  type ArchiveMediaAsset,
} from '../shared/exportTypes'
import type {
  ArchiveImportSummary,
  ArchiveMissingFile,
  Campaign,
  CampaignArchiveProgress,
  CampaignMediaType,
  ExportCampaignArchiveOptions,
  ExportCampaignArchiveResult,
  ImportCampaignArchiveResult,
} from '../shared/types'
import {
  CAMPAIGN_LIMITS,
  assertJsonSerializable,
  createValidationBudget,
  isPlainObject,
  validateSingleCampaign,
} from '../shared/campaignValidation'
import {
  deserializeExportedCampaign,
  exportCampaignToPortableShape,
} from '../shared/campaignSerialization'
import {
  DEFAULT_FS_OPS,
  failureReason,
  isInside,
  isSafeManagedSegment,
  validateManagedCampaignId,
  verifyManagedDirectoryChain,
  type CollectMediaFsOps,
} from './collectCampaignMedia'
import {
  MAX_CAMPAIGN_TRANSFER_BYTES,
  validateExportedCampaignStructure,
} from './campaignImportExport'
import { SUPPORTED_AUDIO_EXTENSIONS, validateLocalAudioPath } from './localAudioPath'
import { StreamingZipWriter, ZipArchiveReader, type ZipReadLimits } from './zipArchive'

const ARCHIVE_MANIFEST_ENTRY = 'manifest.json'
const VALID_MEDIA_TYPES = new Set<CampaignMediaType>(['music', 'ambient', 'sfx'])
const SHA256_HEX_RE = /^[0-9a-f]{64}$/
const ALLOWED_DIRECTORY_ENTRIES = new Set([
  'media/',
  'media/music/',
  'media/ambient/',
  'media/sfx/',
])

interface CampaignMediaOccurrence {
  mediaType: CampaignMediaType
  itemName: string
  contextName?: string
  localFilePath: string
}

interface VerifiedArchiveAsset {
  asset: ArchiveMediaAsset
  sourcePath: string
  crc32: number
  mtime: Date
}

export interface PreflightCompleteExportResult {
  assets: VerifiedArchiveAsset[]
  assetIdByOriginalPath: Map<string, string>
  missingFiles: ArchiveMissingFile[]
  deduplicatedReferences: number
  totalAssetBytes: number
}

function collectMediaOccurrences(campaign: Campaign): CampaignMediaOccurrence[] {
  const list: CampaignMediaOccurrence[] = []

  for (const climate of campaign.climates) {
    for (const track of climate.tracks) {
      if (track.source !== 'local') continue
      list.push({
        mediaType: 'music',
        itemName: track.title,
        contextName: climate.name,
        localFilePath: track.localFilePath ?? '',
      })
    }
    for (const layer of climate.ambientLayers ?? []) {
      for (const clip of layer.clips) {
        list.push({
          mediaType: 'ambient',
          itemName: clip.title,
          contextName: `${climate.name} / ${layer.name}`,
          localFilePath: clip.localFilePath ?? '',
        })
      }
    }
  }

  for (const sound of campaign.soundboard ?? []) {
    list.push({
      mediaType: 'sfx',
      itemName: sound.name,
      contextName: 'Soundboard',
      localFilePath: sound.localFilePath ?? '',
    })
  }

  return list
}

function sanitizeAssetBaseName(
  rawFileName: string,
  validatedExt: string,
  fallbackIndex: number,
): string {
  const safeExt = validatedExt.toLowerCase()
  const rawStem = basename(rawFileName, extname(rawFileName))
  const cleanedStem = rawStem
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x1f<>:"/\\|?*]/g, '_')
    .replace(/^[ .]+|[ .]+$/g, '')
    .slice(0, 120)
    .replace(/[ .]+$/g, '')

  const candidate = `${cleanedStem || `audio-${fallbackIndex}`}${safeExt}`
  if (isSafeManagedSegment(candidate)) {
    return candidate
  }
  return `audio-${fallbackIndex}${safeExt}`
}

function allocateArchiveFileName(
  mediaType: CampaignMediaType,
  preferredBaseName: string,
  usedArchivePathsLower: Set<string>,
): { fileName: string; archivePath: string } {
  const ext = extname(preferredBaseName)
  const stem = basename(preferredBaseName, ext)

  for (let index = 1; index <= 10_000; index += 1) {
    const fileName = index === 1 ? preferredBaseName : `${stem}-${index}${ext}`
    if (!isSafeManagedSegment(fileName)) continue
    const archivePath = `media/${mediaType}/${fileName}`
    const lowerKey = archivePath.toLowerCase()
    if (!usedArchivePathsLower.has(lowerKey)) {
      usedArchivePathsLower.add(lowerKey)
      return { fileName, archivePath }
    }
  }
  throw new Error('Could not allocate a unique archive filename')
}

async function hashAndCrcFile(
  filePath: string,
  onChunk?: (bytes: number) => void,
): Promise<{ sha256: string; crc32: number; bytesRead: number }> {
  const hash = createHash('sha256')
  let runningCrc = 0
  let bytesRead = 0

  const sink = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      bytesRead += chunk.length
      hash.update(chunk)
      runningCrc = crc32(chunk, runningCrc) >>> 0
      onChunk?.(chunk.length)
      callback()
    },
  })

  await pipeline(createReadStream(filePath, { highWaterMark: 64 * 1024 }), sink)
  return {
    sha256: hash.digest('hex'),
    crc32: runningCrc >>> 0,
    bytesRead,
  }
}

/**
 * Inspect, validate, verify readability, and deduplicate (by both path and
 * SHA-256 content digest) all local audio assets referenced by `campaign`.
 *
 * Does not modify the source campaign or any audio files.
 */
export async function preflightCompleteCampaignExport(
  campaign: Campaign,
  onProgress?: (progress: CampaignArchiveProgress) => void,
  fsOpsOverride?: Partial<CollectMediaFsOps>,
): Promise<PreflightCompleteExportResult> {
  const validatedCampaign = validateSingleCampaign(campaign)
  if (!validatedCampaign.ok) {
    throw new Error(`Invalid campaign data: ${validatedCampaign.error}`)
  }
  const fsOps: CollectMediaFsOps = fsOpsOverride
    ? { ...DEFAULT_FS_OPS, ...fsOpsOverride }
    : DEFAULT_FS_OPS

  const occurrences = collectMediaOccurrences(validatedCampaign.value)
  const missingFiles: ArchiveMissingFile[] = []
  const uniqueOccurrencesByPath = new Map<string, CampaignMediaOccurrence>()
  const occurrenceCountByPath = new Map<string, number>()

  for (const occ of occurrences) {
    if (!occ.localFilePath || occ.localFilePath.trim().length === 0) {
      missingFiles.push({
        itemType: occ.mediaType,
        itemName: occ.itemName,
        contextName: occ.contextName,
        sourcePath: '',
        reason: 'No local audio file path is assigned',
      })
      continue
    }
    occurrenceCountByPath.set(
      occ.localFilePath,
      (occurrenceCountByPath.get(occ.localFilePath) ?? 0) + 1,
    )
    if (!uniqueOccurrencesByPath.has(occ.localFilePath)) {
      uniqueOccurrencesByPath.set(occ.localFilePath, occ)
    }
  }

  // Stat every unique path first so we can report accurate byte progress during verification
  interface StattedCandidate {
    occ: CampaignMediaOccurrence
    validatedPath: string
    extension: string
    size: number
    mtime: Date
  }
  const candidates: StattedCandidate[] = []

  for (const occ of uniqueOccurrencesByPath.values()) {
    const validated = validateLocalAudioPath(occ.localFilePath)
    if (!validated.ok) {
      missingFiles.push({
        itemType: occ.mediaType,
        itemName: occ.itemName,
        contextName: occ.contextName,
        sourcePath: occ.localFilePath,
        reason: validated.reason,
      })
      continue
    }
    try {
      const stats = await fsOps.stat(validated.filePath)
      if (!stats.isFile()) {
        missingFiles.push({
          itemType: occ.mediaType,
          itemName: occ.itemName,
          contextName: occ.contextName,
          sourcePath: occ.localFilePath,
          reason: 'Source is not a file',
        })
        continue
      }
      candidates.push({
        occ,
        validatedPath: validated.filePath,
        extension: validated.extension,
        size: stats.size,
        mtime: stats.mtime,
      })
    } catch (error) {
      missingFiles.push({
        itemType: occ.mediaType,
        itemName: occ.itemName,
        contextName: occ.contextName,
        sourcePath: occ.localFilePath,
        reason: failureReason(error),
      })
    }
  }

  const totalVerifyBytes = candidates.reduce((sum, item) => sum + item.size, 0)
  let verifiedFiles = 0
  let verifiedBytes = 0
  let lastReportedBytes = 0

  const emitVerify = (): void => {
    onProgress?.({
      phase: 'verifying',
      completedFiles: verifiedFiles,
      totalFiles: candidates.length,
      completedBytes: verifiedBytes,
      totalBytes: totalVerifyBytes,
    })
    lastReportedBytes = verifiedBytes
  }
  emitVerify()

  const assets: VerifiedArchiveAsset[] = []
  const assetIdByOriginalPath = new Map<string, string>()
  const assetByContentKey = new Map<string, VerifiedArchiveAsset>()
  const usedArchivePathsLower = new Set<string>()
  let deduplicatedReferences = 0
  let totalAssetBytes = 0

  for (const candidate of candidates) {
    let streamedForCandidate = 0
    try {
      const digest = await hashAndCrcFile(candidate.validatedPath, (bytes) => {
        streamedForCandidate += bytes
        verifiedBytes += bytes
        if (verifiedBytes - lastReportedBytes >= 512 * 1024) emitVerify()
      })
      if (digest.bytesRead !== candidate.size) {
        throw new Error('Source file changed size during verification')
      }

      const contentKey = `${digest.bytesRead}:${digest.sha256}`
      const existing = assetByContentKey.get(contentKey)
      const occurrencesForThisPath = occurrenceCountByPath.get(candidate.occ.localFilePath) ?? 1

      if (existing) {
        assetIdByOriginalPath.set(candidate.occ.localFilePath, existing.asset.id)
        deduplicatedReferences += occurrencesForThisPath
      } else {
        const assetNumber = assets.length + 1
        const assetId = `asset-${String(assetNumber).padStart(4, '0')}`
        const safeBase = sanitizeAssetBaseName(
          basename(candidate.validatedPath),
          candidate.extension,
          assetNumber,
        )
        const { fileName, archivePath } = allocateArchiveFileName(
          candidate.occ.mediaType,
          safeBase,
          usedArchivePathsLower,
        )
        const verified: VerifiedArchiveAsset = {
          asset: {
            id: assetId,
            archivePath,
            mediaType: candidate.occ.mediaType,
            fileName,
            size: digest.bytesRead,
            sha256: digest.sha256,
          },
          sourcePath: candidate.validatedPath,
          crc32: digest.crc32,
          mtime: candidate.mtime,
        }
        assets.push(verified)
        assetByContentKey.set(contentKey, verified)
        assetIdByOriginalPath.set(candidate.occ.localFilePath, assetId)
        totalAssetBytes += digest.bytesRead
        if (occurrencesForThisPath > 1) {
          deduplicatedReferences += occurrencesForThisPath - 1
        }
      }
    } catch (error) {
      verifiedBytes += Math.max(0, candidate.size - streamedForCandidate)
      missingFiles.push({
        itemType: candidate.occ.mediaType,
        itemName: candidate.occ.itemName,
        contextName: candidate.occ.contextName,
        sourcePath: candidate.occ.localFilePath,
        reason: failureReason(error),
      })
    } finally {
      verifiedFiles += 1
      emitVerify()
    }
  }

  return {
    assets,
    assetIdByOriginalPath,
    missingFiles,
    deduplicatedReferences,
    totalAssetBytes,
  }
}

/**
 * Write a complete portable campaign archive (`.ambora.zip`) atomically via a
 * sibling temporary file, streaming deduplicated audio files directly from disk.
 *
 * By default (`allowIncomplete: false`), any missing or unreadable source file
 * aborts before writing the archive so an incomplete backup is never silently
 * presented as complete.
 */
export async function exportCompleteCampaignArchive(
  campaign: Campaign,
  destinationPath: string,
  appVersion: string,
  options: ExportCampaignArchiveOptions = {},
  onProgress?: (progress: CampaignArchiveProgress) => void,
  preflightOverride?: PreflightCompleteExportResult,
): Promise<ExportCampaignArchiveResult> {
  const preflight =
    preflightOverride ?? (await preflightCompleteCampaignExport(campaign, onProgress))

  const complete = preflight.missingFiles.length === 0
  if (!complete && !options.allowIncomplete) {
    return {
      ok: false,
      complete: false,
      exportedAssets: 0,
      deduplicatedReferences: preflight.deduplicatedReferences,
      totalAssetBytes: 0,
      missingFiles: preflight.missingFiles,
      error: `${String(preflight.missingFiles.length)} audio file${preflight.missingFiles.length === 1 ? '' : 's'} could not be read`,
    }
  }

  const portableCampaign = exportCampaignToPortableShape(campaign, {
    resolveAssetId: (originalPath) => preflight.assetIdByOriginalPath.get(originalPath),
  })

  const manifest: AmboraArchiveManifest = {
    ambora: {
      format: AMBORA_ARCHIVE_FORMAT,
      archiveVersion: AMBORA_ARCHIVE_VERSION,
      version: AMBORA_FILE_VERSION,
      exportedAt: new Date().toISOString(),
      appVersion,
      complete,
      ...(complete ? {} : { missingFilesCount: preflight.missingFiles.length }),
    },
    assets: preflight.assets.map((entry) => entry.asset),
    campaign: portableCampaign,
  }

  const manifestJson = JSON.stringify(manifest, null, 2)
  const manifestBytes = Buffer.from(manifestJson, 'utf8')
  if (manifestBytes.byteLength > MAX_CAMPAIGN_TRANSFER_BYTES) {
    return {
      ok: false,
      complete: false,
      exportedAssets: 0,
      deduplicatedReferences: preflight.deduplicatedReferences,
      totalAssetBytes: 0,
      missingFiles: preflight.missingFiles,
      error: 'Campaign manifest exceeds maximum export size',
    }
  }

  const tempPath = join(
    dirname(destinationPath),
    `.${basename(destinationPath)}.${randomUUID()}.tmp`,
  )
  let writer: StreamingZipWriter | null = null

  try {
    writer = await StreamingZipWriter.create(tempPath, 'wx')

    const totalFiles = preflight.assets.length
    const totalBytes = preflight.totalAssetBytes
    let completedFiles = 0
    let completedBytes = 0
    let lastReportedBytes = 0

    const emitWrite = (phase: CampaignArchiveProgress['phase'] = 'writing'): void => {
      onProgress?.({
        phase,
        completedFiles,
        totalFiles,
        completedBytes,
        totalBytes,
        deduplicatedFiles: preflight.deduplicatedReferences,
      })
      lastReportedBytes = completedBytes
    }
    emitWrite('writing')

    await writer.addBufferEntry(ARCHIVE_MANIFEST_ENTRY, manifestBytes, { compress: true })

    for (const item of preflight.assets) {
      await writer.addStoredFileEntry(
        item.asset.archivePath,
        item.sourcePath,
        item.asset.size,
        item.crc32,
        (chunkBytes) => {
          completedBytes += chunkBytes
          if (completedBytes - lastReportedBytes >= 512 * 1024) {
            emitWrite('writing')
          }
        },
        item.mtime,
      )
      completedFiles += 1
      emitWrite('writing')
    }

    await writer.finalize()
    writer = null

    await rename(tempPath, destinationPath)

    const finalProgress: CampaignArchiveProgress = {
      phase: 'complete',
      completedFiles: totalFiles,
      totalFiles,
      completedBytes: totalBytes,
      totalBytes,
      deduplicatedFiles: preflight.deduplicatedReferences,
    }
    onProgress?.(finalProgress)

    return {
      ok: true,
      complete,
      exportedAssets: preflight.assets.length,
      deduplicatedReferences: preflight.deduplicatedReferences,
      totalAssetBytes: preflight.totalAssetBytes,
      missingFiles: preflight.missingFiles,
      finalProgress,
    }
  } catch (error) {
    if (writer) {
      await writer.abort()
    }
    await rm(tempPath, { force: true }).catch(() => undefined)
    return {
      ok: false,
      complete: false,
      exportedAssets: 0,
      deduplicatedReferences: preflight.deduplicatedReferences,
      totalAssetBytes: 0,
      missingFiles: preflight.missingFiles,
      error: error instanceof Error ? error.message : 'Failed to create campaign archive',
    }
  }
}

interface ValidatedArchiveManifest {
  manifest: AmboraArchiveManifest
  assetById: Map<string, ArchiveMediaAsset>
  totalAssetBytes: number
}

function validateManifestObject(
  parsed: unknown,
  reader: ZipArchiveReader,
): { ok: true; value: ValidatedArchiveManifest } | { ok: false; error: string } {
  const budgetError = assertJsonSerializable(
    parsed,
    new WeakSet(),
    0,
    createValidationBudget(MAX_CAMPAIGN_TRANSFER_BYTES),
  )
  if (budgetError) {
    return { ok: false, error: `Invalid archive manifest: ${budgetError}` }
  }
  if (!isPlainObject(parsed)) {
    return { ok: false, error: 'Invalid archive manifest: root must be an object' }
  }
  if (!isPlainObject(parsed.ambora)) {
    return { ok: false, error: 'Not a valid Ambora campaign archive (missing envelope)' }
  }
  if (parsed.ambora.format !== AMBORA_ARCHIVE_FORMAT) {
    return { ok: false, error: 'Not a valid Ambora campaign archive (unknown format)' }
  }
  const archiveVersion = parsed.ambora.archiveVersion
  if (
    typeof archiveVersion !== 'number' ||
    !Number.isInteger(archiveVersion) ||
    archiveVersion < 1
  ) {
    return { ok: false, error: 'Invalid archive version' }
  }
  if (archiveVersion > AMBORA_ARCHIVE_VERSION) {
    return {
      ok: false,
      error: `This backup archive was created with a newer version of Ambora (archive v${String(archiveVersion)}). Please update the app to import it.`,
    }
  }
  const version = parsed.ambora.version
  if (
    typeof version !== 'number' ||
    !Number.isInteger(version) ||
    version < 1 ||
    version > AMBORA_FILE_VERSION
  ) {
    return { ok: false, error: 'Invalid campaign version inside archive manifest' }
  }
  if (typeof parsed.ambora.complete !== 'boolean') {
    return { ok: false, error: 'Invalid archive manifest: missing completion flag' }
  }
  if (
    parsed.ambora.missingFilesCount !== undefined &&
    (typeof parsed.ambora.missingFilesCount !== 'number' ||
      !Number.isInteger(parsed.ambora.missingFilesCount) ||
      parsed.ambora.missingFilesCount < 0)
  ) {
    return { ok: false, error: 'Invalid archive manifest: invalid missingFilesCount' }
  }
  if (!Array.isArray(parsed.assets)) {
    return { ok: false, error: 'Invalid archive manifest: assets must be a list' }
  }
  if (parsed.assets.length > CAMPAIGN_LIMITS.maxTotalMediaEntries) {
    return { ok: false, error: 'Archive manifest exceeds maximum asset count' }
  }
  if (!isPlainObject(parsed.campaign)) {
    return { ok: false, error: 'Invalid archive manifest: missing campaign data' }
  }

  const structureError = validateExportedCampaignStructure(parsed.campaign)
  if (structureError) {
    return { ok: false, error: `Invalid archive manifest: ${structureError}` }
  }

  const assetById = new Map<string, ArchiveMediaAsset>()
  const expectedArchivePaths = new Set<string>([ARCHIVE_MANIFEST_ENTRY])
  let totalAssetBytes = 0

  for (let i = 0; i < parsed.assets.length; i += 1) {
    const raw = parsed.assets[i]
    if (!isPlainObject(raw)) {
      return { ok: false, error: `Invalid archive manifest: asset[${i}] must be an object` }
    }
    if (
      typeof raw.id !== 'string' ||
      raw.id.length === 0 ||
      raw.id.length > CAMPAIGN_LIMITS.maxShortFieldLength
    ) {
      return { ok: false, error: `Invalid archive manifest: asset[${i}].id is invalid` }
    }
    if (assetById.has(raw.id)) {
      return { ok: false, error: `Invalid archive manifest: duplicate asset id "${raw.id}"` }
    }
    if (
      typeof raw.mediaType !== 'string' ||
      !VALID_MEDIA_TYPES.has(raw.mediaType as CampaignMediaType)
    ) {
      return { ok: false, error: `Invalid archive manifest: asset[${i}].mediaType is invalid` }
    }
    if (typeof raw.fileName !== 'string' || !isSafeManagedSegment(raw.fileName)) {
      return { ok: false, error: `Invalid archive manifest: asset[${i}].fileName is unsafe` }
    }
    const ext = posix.extname(raw.fileName).toLowerCase()
    if (!SUPPORTED_AUDIO_EXTENSIONS.has(ext)) {
      return {
        ok: false,
        error: `Invalid archive manifest: asset[${i}] has unsupported audio extension "${ext || '(none)'}"`,
      }
    }
    const expectedPath = `media/${raw.mediaType}/${raw.fileName}`
    if (typeof raw.archivePath !== 'string' || raw.archivePath !== expectedPath) {
      return {
        ok: false,
        error: `Invalid archive manifest: asset[${i}].archivePath must be "${expectedPath}"`,
      }
    }
    if (typeof raw.size !== 'number' || !Number.isInteger(raw.size) || raw.size < 0) {
      return { ok: false, error: `Invalid archive manifest: asset[${i}].size is invalid` }
    }
    if (typeof raw.sha256 !== 'string' || !SHA256_HEX_RE.test(raw.sha256)) {
      return { ok: false, error: `Invalid archive manifest: asset[${i}].sha256 is invalid` }
    }

    const zipEntry = reader.getEntry(raw.archivePath)
    if (!zipEntry || zipEntry.isDirectory) {
      return {
        ok: false,
        error: `Archive is missing declared audio asset "${raw.archivePath}"`,
      }
    }
    if (zipEntry.uncompressedSize !== raw.size) {
      return {
        ok: false,
        error: `Archive audio asset "${raw.archivePath}" size does not match manifest`,
      }
    }
    if (expectedArchivePaths.has(raw.archivePath)) {
      return {
        ok: false,
        error: `Archive manifest maps multiple assets to "${raw.archivePath}"`,
      }
    }
    expectedArchivePaths.add(raw.archivePath)
    totalAssetBytes += raw.size

    assetById.set(raw.id, {
      id: raw.id,
      archivePath: raw.archivePath,
      mediaType: raw.mediaType as CampaignMediaType,
      fileName: raw.fileName,
      size: raw.size,
      sha256: raw.sha256,
    })
  }

  // Reject any unexpected or unreferenced entries inside the ZIP archive
  for (const zipEntry of reader.listEntries()) {
    if (zipEntry.isDirectory) {
      if (!ALLOWED_DIRECTORY_ENTRIES.has(zipEntry.name)) {
        return {
          ok: false,
          error: `Archive contains unexpected directory entry "${zipEntry.name}"`,
        }
      }
      continue
    }
    if (!expectedArchivePaths.has(zipEntry.name)) {
      return {
        ok: false,
        error: `Archive contains unexpected file entry "${zipEntry.name}"`,
      }
    }
  }

  return {
    ok: true,
    value: {
      manifest: parsed as unknown as AmboraArchiveManifest,
      assetById,
      totalAssetBytes,
    },
  }
}

async function readAndValidateArchiveManifest(
  reader: ZipArchiveReader,
): Promise<{ ok: true; value: ValidatedArchiveManifest } | { ok: false; error: string }> {
  const manifestEntry = reader.getEntry(ARCHIVE_MANIFEST_ENTRY)
  if (!manifestEntry || manifestEntry.isDirectory) {
    return { ok: false, error: 'Archive is missing manifest.json' }
  }
  const manifestBuf = await reader.readEntryBuffer(manifestEntry, MAX_CAMPAIGN_TRANSFER_BYTES)
  let parsed: unknown
  try {
    parsed = JSON.parse(manifestBuf.toString('utf8'))
  } catch {
    return { ok: false, error: 'Archive manifest.json is not valid JSON' }
  }
  return validateManifestObject(parsed, reader)
}

export interface InspectedArchiveResult {
  ok: true
  summary: ArchiveImportSummary
  previewCampaign: Campaign
  warnings: string[]
}

/**
 * Inspect and fully validate a complete campaign archive without extracting any
 * files to disk. Returns a preview campaign, asset counts/size, and warnings.
 */
export async function inspectCampaignArchive(
  archivePath: string,
  limitsOverride?: Partial<ZipReadLimits>,
): Promise<InspectedArchiveResult | { ok: false; error: string }> {
  let reader: ZipArchiveReader | null = null
  try {
    reader = await ZipArchiveReader.open(archivePath, limitsOverride)
    const validated = await readAndValidateArchiveManifest(reader)
    if (!validated.ok) return validated

    const { manifest, assetById, totalAssetBytes } = validated.value
    const previewDeserialized = deserializeExportedCampaign(
      manifest.campaign as unknown as Record<string, unknown>,
      {
        resolveAssetPath: (assetId) => {
          const asset = assetById.get(assetId)
          return asset ? asset.archivePath : undefined
        },
      },
    )
    if (!previewDeserialized.success) {
      return { ok: false, error: previewDeserialized.error }
    }

    const previewCampaign = previewDeserialized.campaign
    const warnings = [...previewDeserialized.warnings]
    const missingFilesCount = manifest.ambora.missingFilesCount ?? 0
    if (!manifest.ambora.complete) {
      warnings.unshift(
        missingFilesCount > 0
          ? `This backup archive is incomplete: ${String(missingFilesCount)} source audio file${missingFilesCount === 1 ? '' : 's'} could not be included when it was exported.`
          : 'This backup archive was marked incomplete when it was exported.',
      )
    }

    const trackCount = previewCampaign.climates.reduce((sum, cl) => sum + cl.tracks.length, 0)
    const ambientClipCount = previewCampaign.climates.reduce(
      (sum, cl) => sum + (cl.ambientLayers ?? []).reduce((s, l) => s + l.clips.length, 0),
      0,
    )
    const soundboardCount = previewCampaign.soundboard?.length ?? 0

    return {
      ok: true,
      summary: {
        campaignName: previewCampaign.name,
        description: previewCampaign.description,
        climateCount: previewCampaign.climates.length,
        trackCount,
        ambientClipCount,
        soundboardCount,
        assetCount: manifest.assets.length,
        totalAssetBytes,
        complete: manifest.ambora.complete,
        missingFilesCount,
        exportedAt: manifest.ambora.exportedAt,
        appVersion: manifest.ambora.appVersion,
      },
      previewCampaign,
      warnings,
    }
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : 'Could not inspect campaign archive',
    }
  } finally {
    if (reader) await reader.close()
  }
}

/**
 * Safely remove a newly created campaign directory under
 * `<userData>/ambora-data/campaigns/<campaignId>` after verifying symlink/junction
 * safety and resolved containment. Never touches any other campaign directory.
 */
async function safeCleanupFailedRestoreDir(
  userDataDir: string,
  campaignId: string,
  fsOps: CollectMediaFsOps,
): Promise<void> {
  try {
    const verifiedCampaignsDir = await verifyManagedDirectoryChain(
      userDataDir,
      ['ambora-data', 'campaigns'],
      false,
      fsOps,
    )
    if (!verifiedCampaignsDir) return

    const campaignDir = join(verifiedCampaignsDir.lexicalPath, campaignId)
    if (
      !isInside(verifiedCampaignsDir.lexicalPath, campaignDir) ||
      campaignDir === verifiedCampaignsDir.lexicalPath
    ) {
      return
    }
    let stats
    try {
      stats = await fsOps.lstat(campaignDir)
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return
      return
    }
    if (stats.isSymbolicLink() || !stats.isDirectory()) return

    const realCampaignDir = await fsOps.realpath(campaignDir)
    if (
      !isInside(verifiedCampaignsDir.realPath, realCampaignDir) ||
      realCampaignDir === verifiedCampaignsDir.realPath
    ) {
      return
    }

    await fsOps.rm(campaignDir, { recursive: true, force: true })
  } catch (error) {
    console.warn('[campaign-archive] Failed to clean up incomplete restore directory:', error)
  }
}

/**
 * Restore a complete portable campaign archive into a brand-new independent
 * campaign under the current Ambora application profile's managed media storage.
 *
 * - Never overwrites existing campaigns.
 * - Preserves shared asset references (each deduplicated asset is extracted once).
 * - Verifies ZIP structure, entry containment, exclusive file creation, CRC-32,
 *   and SHA-256 content hashes.
 * - Safely removes the newly created campaign directory if anything fails.
 */
export async function importCompleteCampaignArchive(
  archivePath: string,
  onProgress?: (progress: CampaignArchiveProgress) => void,
  options?: {
    limits?: Partial<ZipReadLimits>
    fsOps?: Partial<CollectMediaFsOps>
    /** Optional test hook called after each extracted asset to simulate mid-import failures. */
    onAfterExtractAsset?: (asset: ArchiveMediaAsset, index: number) => void | Promise<void>
  },
): Promise<ImportCampaignArchiveResult> {
  const fsOps: CollectMediaFsOps = options?.fsOps
    ? { ...DEFAULT_FS_OPS, ...options.fsOps }
    : DEFAULT_FS_OPS

  const userDataDir = resolve(app.getPath('userData'))
  const newCampaignId = validateManagedCampaignId(randomUUID())
  let createdCampaignDir = false
  let reader: ZipArchiveReader | null = null

  try {
    reader = await ZipArchiveReader.open(archivePath, options?.limits)
    const validated = await readAndValidateArchiveManifest(reader)
    if (!validated.ok) {
      return {
        ok: false,
        warnings: [],
        restoredAssets: 0,
        restoredBytes: 0,
        error: validated.error,
      }
    }

    const { manifest, assetById, totalAssetBytes } = validated.value

    // Ensure `<userData>/ambora-data/campaigns` is a safe managed directory chain,
    // then exclusively create `<newCampaignId>` so we can never collide with an
    // existing campaign directory.
    const verifiedCampaignsDir = await verifyManagedDirectoryChain(
      userDataDir,
      ['ambora-data', 'campaigns'],
      true,
      fsOps,
    )
    if (!verifiedCampaignsDir) {
      throw new Error('Could not prepare managed campaigns directory')
    }

    const campaignDirPath = join(verifiedCampaignsDir.lexicalPath, newCampaignId)
    if (!isInside(verifiedCampaignsDir.lexicalPath, campaignDirPath)) {
      throw new Error('Campaign restore directory escaped managed storage')
    }
    await fsOps.mkdir(campaignDirPath)
    createdCampaignDir = true

    const totalFiles = manifest.assets.length
    let completedFiles = 0
    let completedBytes = 0
    let lastReportedBytes = 0

    const emitProgress = (phase: CampaignArchiveProgress['phase'] = 'extracting'): void => {
      onProgress?.({
        phase,
        completedFiles,
        totalFiles,
        completedBytes,
        totalBytes: totalAssetBytes,
      })
      lastReportedBytes = completedBytes
    }
    emitProgress('extracting')

    const openFlags =
      fsConstants.O_WRONLY |
      fsConstants.O_CREAT |
      fsConstants.O_EXCL |
      (typeof fsConstants.O_NOFOLLOW === 'number' ? fsConstants.O_NOFOLLOW : 0)

    const restoredPathByAssetId = new Map<string, string>()

    for (let i = 0; i < manifest.assets.length; i += 1) {
      const asset = manifest.assets[i]
      const zipEntry = reader.getEntry(asset.archivePath)
      if (!zipEntry || zipEntry.isDirectory) {
        throw new Error(`Archive is missing audio asset "${asset.archivePath}"`)
      }

      const verifiedTypeDir = await verifyManagedDirectoryChain(
        userDataDir,
        ['ambora-data', 'campaigns', newCampaignId, 'media', asset.mediaType],
        true,
        fsOps,
      )
      if (!verifiedTypeDir) {
        throw new Error('Could not prepare managed media directory for restore')
      }

      const destination = join(verifiedTypeDir.lexicalPath, asset.fileName)
      if (
        !isInside(verifiedTypeDir.lexicalPath, destination) ||
        destination === verifiedTypeDir.lexicalPath
      ) {
        throw new Error('Restored audio destination escaped managed media directory')
      }

      const destHandle = await fsOps.open(destination, openFlags, 0o666)
      try {
        const destLstat = await fsOps.lstat(destination)
        if (destLstat.isSymbolicLink() || !destLstat.isFile()) {
          throw new Error('Restored audio destination is not a regular file')
        }
        const realDest = await fsOps.realpath(destination)
        if (
          !isInside(verifiedTypeDir.realPath, realDest) ||
          realDest === verifiedTypeDir.realPath
        ) {
          throw new Error('Restored audio destination escaped resolved containment')
        }

        const sha256 = createHash('sha256')
        const writeStream = destHandle.createWriteStream({ autoClose: true })

        await reader.extractEntryToStream(zipEntry, writeStream, {
          onChunk: (chunk) => {
            sha256.update(chunk)
            completedBytes += chunk.length
            if (completedBytes - lastReportedBytes >= 512 * 1024) {
              emitProgress('extracting')
            }
          },
        })

        const actualSha256 = sha256.digest('hex')
        if (actualSha256 !== asset.sha256) {
          throw new Error(`Audio asset "${asset.fileName}" failed SHA-256 integrity verification`)
        }
      } catch (extractError) {
        await destHandle.close().catch(() => undefined)
        throw extractError
      }

      restoredPathByAssetId.set(asset.id, destination)
      completedFiles += 1
      emitProgress('extracting')

      if (options?.onAfterExtractAsset) {
        await options.onAfterExtractAsset(asset, i)
      }
    }

    // Reconstruct the independent Campaign bound to `newCampaignId` and its restored paths
    const deserialized = deserializeExportedCampaign(
      manifest.campaign as unknown as Record<string, unknown>,
      {
        campaignId: newCampaignId,
        resolveAssetPath: (assetId) => {
          if (!assetById.has(assetId)) return undefined
          return restoredPathByAssetId.get(assetId)
        },
      },
    )
    if (!deserialized.success) {
      throw new Error(deserialized.error)
    }

    const warnings = [...deserialized.warnings]
    const missingFilesCount = manifest.ambora.missingFilesCount ?? 0
    if (!manifest.ambora.complete) {
      warnings.unshift(
        missingFilesCount > 0
          ? `Imported from an incomplete backup: ${String(missingFilesCount)} source audio file${missingFilesCount === 1 ? '' : 's'} were missing when it was exported.`
          : 'Imported from an archive that was marked incomplete when it was exported.',
      )
    }

    const finalProgress: CampaignArchiveProgress = {
      phase: 'complete',
      completedFiles: totalFiles,
      totalFiles,
      completedBytes: totalAssetBytes,
      totalBytes: totalAssetBytes,
    }
    onProgress?.(finalProgress)

    return {
      ok: true,
      campaign: deserialized.campaign,
      warnings,
      restoredAssets: manifest.assets.length,
      restoredBytes: totalAssetBytes,
      complete: manifest.ambora.complete,
      finalProgress,
    }
  } catch (error) {
    if (reader) {
      await reader.close()
      reader = null
    }
    if (createdCampaignDir) {
      await safeCleanupFailedRestoreDir(userDataDir, newCampaignId, fsOps)
    }
    return {
      ok: false,
      warnings: [],
      restoredAssets: 0,
      restoredBytes: 0,
      error: error instanceof Error ? error.message : 'Failed to import campaign archive',
    }
  } finally {
    if (reader) {
      await reader.close()
    }
  }
}

/**
 * Inspect the leading 4 bytes of a regular file to determine whether it is a
 * ZIP archive or a JSON configuration export.
 */
export async function readFileLeadingBytes(filePath: string, length = 4): Promise<Buffer> {
  const handle = await open(filePath, 'r')
  try {
    const stats = await handle.stat()
    if (!stats.isFile()) {
      throw new Error('Selected import file is not a regular file')
    }
    const buf = Buffer.alloc(Math.min(length, stats.size))
    if (buf.length === 0) return buf
    const { bytesRead } = await handle.read(buf, 0, buf.length, 0)
    return bytesRead === buf.length ? buf : buf.subarray(0, bytesRead)
  } finally {
    await handle.close()
  }
}
