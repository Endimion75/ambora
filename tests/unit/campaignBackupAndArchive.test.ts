import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { open } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { crc32, deflateRawSync } from 'node:zlib'
import type { Campaign, CampaignArchiveProgress } from '../../src/shared/types'
import type { AmboraArchiveManifest, AmboraExportFile } from '../../src/shared/exportTypes'
import {
  AMBORA_ARCHIVE_FORMAT,
  AMBORA_ARCHIVE_VERSION,
  AMBORA_FILE_VERSION,
} from '../../src/shared/exportTypes'
import {
  collectCampaignLocalPaths,
  deserializeCampaignFromImport,
  serializeCampaignForExport,
} from '../../src/renderer/src/lib/campaignExport'
import {
  checkLocalAudioPaths,
  sanitizeArchiveFilename,
  validateCampaignExportPayload,
} from '../../src/main/campaignImportExport'
import { StreamingZipWriter, ZipArchiveReader, isZipMagic } from '../../src/main/zipArchive'

let mockUserDataDir = ''

vi.mock('electron', () => ({
  app: {
    getPath: vi.fn(() => mockUserDataDir),
    getVersion: vi.fn(() => '0.10.0'),
  },
}))

import {
  discardUnregisteredRestoreDir,
  exportCompleteCampaignArchive,
  importCompleteCampaignArchive,
  inspectCampaignArchive,
} from '../../src/main/campaignArchive'
import { useCampaignStore } from '../../src/renderer/src/store/campaignStore'

/** Build a synthetic raw ZIP buffer with customizable fields to test unsafe archive rejection. */
function buildCraftedZip(
  entries: Array<{
    name: string
    data: Buffer
    method?: number
    gpbf?: number
    versionMadeBy?: number
    externalAttrs?: number
    overrideCrc?: number
    overrideUncompressedSize?: number
    rawCompressedData?: Buffer
  }>,
): Buffer {
  const localParts: Buffer[] = []
  const cdParts: Buffer[] = []
  let offset = 0

  for (const entry of entries) {
    const nameBytes = Buffer.from(entry.name, 'utf8')
    const method = entry.method ?? 0
    const gpbf = entry.gpbf ?? 0x0800
    const payload =
      entry.rawCompressedData ?? (method === 8 ? deflateRawSync(entry.data) : entry.data)
    const entryCrc = (entry.overrideCrc ?? crc32(entry.data)) >>> 0
    const uncompSize = entry.overrideUncompressedSize ?? entry.data.length

    const lfh = Buffer.alloc(30)
    lfh.writeUInt32LE(0x04034b50, 0)
    lfh.writeUInt16LE(20, 4)
    lfh.writeUInt16LE(gpbf, 6)
    lfh.writeUInt16LE(method, 8)
    lfh.writeUInt32LE(entryCrc, 14)
    lfh.writeUInt32LE(payload.length, 18)
    lfh.writeUInt32LE(uncompSize, 22)
    lfh.writeUInt16LE(nameBytes.length, 26)
    lfh.writeUInt16LE(0, 28)

    localParts.push(lfh, nameBytes, payload)

    const cdh = Buffer.alloc(46)
    cdh.writeUInt32LE(0x02014b50, 0)
    cdh.writeUInt16LE(entry.versionMadeBy ?? 20, 4)
    cdh.writeUInt16LE(20, 6)
    cdh.writeUInt16LE(gpbf, 8)
    cdh.writeUInt16LE(method, 10)
    cdh.writeUInt32LE(entryCrc, 16)
    cdh.writeUInt32LE(payload.length, 20)
    cdh.writeUInt32LE(uncompSize, 24)
    cdh.writeUInt16LE(nameBytes.length, 28)
    cdh.writeUInt32LE((entry.externalAttrs ?? 0) >>> 0, 38)
    cdh.writeUInt32LE(offset, 42)

    cdParts.push(cdh, nameBytes)
    offset += lfh.length + nameBytes.length + payload.length
  }

  const cdBuf = Buffer.concat(cdParts)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(cdBuf.length, 12)
  eocd.writeUInt32LE(offset, 16)

  return Buffer.concat([...localParts, cdBuf, eocd])
}

function makeRichCampaign(paths: {
  tavernTrack: string
  battleTrack: string
  rainClip: string
  thunderClip: string
  doorSfx: string
  sharedAudio?: string
}): Campaign {
  const shared = paths.sharedAudio ?? paths.rainClip
  return {
    id: 'camp-source-1',
    name: 'Curse of Strahd',
    description: 'Full gothic campaign with presets and sequences',
    climates: [
      {
        id: 'cl-tavern',
        name: 'Blue Water Inn',
        remoteLabel: 'INN',
        color: '#D4943A',
        icon: 'Beer',
        order: 0,
        crossfadeDuration: 5,
        musicVolume: 82,
        tracks: [
          {
            id: 'tr-1',
            title: 'Tavern Lute',
            source: 'local',
            localFilePath: paths.tavernTrack,
            duration: 185,
            enabled: true,
            order: 0,
          },
          {
            id: 'tr-2',
            title: 'Disabled Bard',
            source: 'local',
            localFilePath: shared,
            duration: 120,
            enabled: false,
            order: 1,
          },
          {
            id: 'tr-yt',
            title: 'Dark YouTube Theme',
            source: 'youtube',
            youtubeVideoId: 'dQw4w9WgXcQ',
            youtubeUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
            duration: 212,
            enabled: true,
            order: 2,
          },
        ],
        ambientLayers: [
          {
            id: 'layer-rain',
            name: 'Storm Rain',
            mode: 'loop',
            enabled: true,
            volume: 65,
            pitchVariation: 4,
            clipOrder: 'shuffle',
            minDelaySec: 5,
            maxDelaySec: 15,
            order: 0,
            clips: [
              { id: 'clip-r1', title: 'Heavy Rain', localFilePath: shared, duration: 30, order: 0 },
            ],
          },
          {
            id: 'layer-seq',
            name: 'Thunder Sequence',
            mode: 'sequence',
            enabled: true,
            volume: 88,
            pitchVariation: 8,
            clipOrder: 'sequential',
            minDelaySec: 2,
            maxDelaySec: 6,
            order: 1,
            clips: [
              {
                id: 'clip-s1',
                title: 'Rumble Start',
                localFilePath: paths.thunderClip,
                duration: 4.5,
                order: 0,
              },
              {
                id: 'clip-s2',
                title: 'Rain After',
                localFilePath: shared,
                duration: 12,
                order: 1,
              },
            ],
          },
        ],
        ambientPresets: [
          {
            id: 'preset-storm',
            name: 'Midnight Storm',
            layers: {
              'layer-rain': {
                enabled: true,
                volume: 95,
                mode: 'loop',
                minDelaySec: 5,
                maxDelaySec: 15,
                pitchVariation: 2,
                clipOrder: 'shuffle',
              },
              'layer-seq': {
                enabled: true,
                volume: 100,
                mode: 'sequence',
                minDelaySec: 1,
                maxDelaySec: 3,
                pitchVariation: 10,
                clipOrder: 'sequential',
              },
            },
          },
        ],
      },
      {
        id: 'cl-battle',
        name: 'Castle Battle',
        color: '#DC3545',
        icon: 'Swords',
        order: 1,
        crossfadeDuration: 3,
        musicVolume: 95,
        tracks: [
          {
            id: 'tr-b1',
            title: 'Boss Fight',
            source: 'local',
            localFilePath: paths.battleTrack,
            duration: 240,
            order: 0,
          },
        ],
      },
    ],
    soundboard: [
      {
        id: 'sfx-door',
        name: 'Creaking Door',
        localFilePath: paths.doorSfx,
        volume: 85,
        shortcutKey: 'd',
        icon: 'DoorOpen',
        iconColor: '#D4943A',
        playbackMode: 'restart',
        pitchVariation: 6,
        duration: 2.2,
        order: 0,
      },
      {
        id: 'sfx-rain-shared',
        name: 'Thunder Cue',
        localFilePath: shared,
        volume: 90,
        shortcutKey: 't',
        icon: 'CloudLightning',
        playbackMode: 'multiple',
        pitchVariation: 10,
        duration: 3.1,
        order: 1,
      },
    ],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-02T00:00:00.000Z',
  }
}

describe('F04-A: configuration export/import with and without preserved paths', () => {
  let tempRoot: string
  let libraryDir: string

  beforeEach(() => {
    tempRoot = mkdtempSync(join(tmpdir(), 'ambora-f04a-'))
    libraryDir = join(tempRoot, 'library')
    mkdirSync(libraryDir, { recursive: true })
  })

  afterEach(() => {
    rmSync(tempRoot, { recursive: true, force: true })
  })

  it('preserves local audio paths and all campaign settings when preserveLocalPaths is enabled', async () => {
    const existingFile = join(libraryDir, 'tavern.mp3')
    const missingFile = join(libraryDir, 'missing-battle.mp3')
    const rainFile = join(libraryDir, 'rain.wav')
    const thunderFile = join(libraryDir, 'thunder.ogg')
    const doorFile = join(libraryDir, 'door.flac')
    writeFileSync(existingFile, Buffer.from('mp3-tavern'))
    writeFileSync(rainFile, Buffer.from('wav-rain'))
    writeFileSync(thunderFile, Buffer.from('ogg-thunder'))
    writeFileSync(doorFile, Buffer.from('flac-door'))

    const campaign = makeRichCampaign({
      tavernTrack: existingFile,
      battleTrack: missingFile,
      rainClip: rainFile,
      thunderClip: thunderFile,
      doorSfx: doorFile,
    })

    const json = serializeCampaignForExport(campaign, '0.10.0', { preserveLocalPaths: true })
    const mainValidation = validateCampaignExportPayload(json)
    expect(mainValidation.ok).toBe(true)

    const parsed = JSON.parse(json) as AmboraExportFile
    expect(parsed.ambora.version).toBe(AMBORA_FILE_VERSION)
    expect(parsed.ambora.preserveLocalPaths).toBe(true)
    expect(parsed.campaign.climates[0].tracks[0].localFilePath).toBe(existingFile)
    expect(parsed.campaign.climates[1].tracks[0].localFilePath).toBe(missingFile)
    expect(parsed.campaign.climates[0].ambientLayers?.[0].clips[0].localFilePath).toBe(rainFile)
    expect(parsed.campaign.soundboard?.[0].localFilePath).toBe(doorFile)

    const imported = deserializeCampaignFromImport(json)
    expect(imported.success).toBe(true)
    if (!imported.success) return

    // Valid AND missing paths are retained (not discarded) so missing files can be relocated later
    expect(imported.campaign.climates[0].tracks[0].localFilePath).toBe(existingFile)
    expect(imported.campaign.climates[1].tracks[0].localFilePath).toBe(missingFile)
    expect(imported.campaign.climates[0].tracks[1].enabled).toBe(false)
    expect(imported.campaign.climates[0].tracks[2].youtubeVideoId).toBe('dQw4w9WgXcQ')
    expect(imported.campaign.climates[0].ambientLayers?.[1].mode).toBe('sequence')
    expect(imported.campaign.climates[0].ambientLayers?.[1].clips.map((c) => c.title)).toEqual([
      'Rumble Start',
      'Rain After',
    ])
    expect(imported.campaign.climates[0].ambientPresets?.[0].name).toBe('Midnight Storm')
    expect(imported.campaign.soundboard?.[0].localFilePath).toBe(doorFile)
    expect(imported.campaign.soundboard?.[0].shortcutKey).toBe('d')
    expect(imported.warnings).toEqual([])

    // Missing file detection reports missing without discarding saved path, and rejects non-audio files
    const pathsToCheck = [...collectCampaignLocalPaths(imported.campaign), 'C:\\Windows\\win.ini']
    const statuses = await checkLocalAudioPaths(pathsToCheck)
    expect(statuses[existingFile]?.exists).toBe(true)
    expect(statuses[missingFile]?.exists).toBe(false)
    expect(statuses['C:\\Windows\\win.ini']?.exists).toBe(false)
  })

  it('strips local paths when preserveLocalPaths is false and remains compatible with legacy .ambora files', () => {
    const campaign = makeRichCampaign({
      tavernTrack: 'D:\\Audio\\tavern.mp3',
      battleTrack: 'D:\\Audio\\battle.mp3',
      rainClip: 'D:\\Audio\\rain.wav',
      thunderClip: 'D:\\Audio\\thunder.ogg',
      doorSfx: 'D:\\Audio\\door.flac',
    })

    const json = serializeCampaignForExport(campaign, '0.10.0', { preserveLocalPaths: false })
    const parsed = JSON.parse(json) as AmboraExportFile
    expect(parsed.ambora.preserveLocalPaths).toBeUndefined()
    expect(parsed.campaign.climates[0].tracks[0].localFilePath).toBeUndefined()
    expect(parsed.campaign.climates[0].ambientLayers?.[0].clips[0].localFilePath).toBeUndefined()
    expect(parsed.campaign.soundboard?.[0].localFilePath).toBeUndefined()

    const imported = deserializeCampaignFromImport(json)
    expect(imported.success).toBe(true)
    if (!imported.success) return
    expect(imported.campaign.climates[0].tracks[0].localFilePath).toBeUndefined()
    expect(imported.campaign.climates[0].ambientLayers?.[0].clips[0].localFilePath).toBe('')
    expect(imported.campaign.soundboard?.[0].localFilePath).toBe('')
    expect(imported.warnings.some((w) => w.includes('not portable'))).toBe(true)

    // Legacy v3 export without preserveLocalPaths, enabled, presets, or sequence mode
    const legacyV3 = JSON.stringify({
      ambora: { version: 3, exportedAt: '2025-05-01T00:00:00.000Z', appVersion: '0.6.0' },
      campaign: {
        name: 'Legacy Adventure',
        climates: [
          {
            name: 'Dungeon',
            color: '#5E6B73',
            icon: 'Skull',
            order: 0,
            crossfadeDuration: 4,
            tracks: [{ title: 'Drip', source: 'local', order: 0 }],
          },
        ],
      },
    })
    const legacyResult = deserializeCampaignFromImport(legacyV3)
    expect(legacyResult.success).toBe(true)
    if (!legacyResult.success) return
    expect(legacyResult.campaign.name).toBe('Legacy Adventure')
    expect(legacyResult.campaign.climates[0].tracks[0].enabled).toBeUndefined()
  })
})

describe('F04-B: complete portable campaign export, restore, deduplication, and safety', () => {
  let tempRoot: string
  let sourceDir: string
  let archiveDir: string

  beforeEach(() => {
    tempRoot = mkdtempSync(join(tmpdir(), 'ambora-f04b-'))
    mockUserDataDir = join(tempRoot, 'profile')
    sourceDir = join(tempRoot, 'source-audio')
    archiveDir = join(tempRoot, 'archives')
    mkdirSync(mockUserDataDir, { recursive: true })
    mkdirSync(sourceDir, { recursive: true })
    mkdirSync(archiveDir, { recursive: true })
  })

  afterEach(() => {
    rmSync(tempRoot, { recursive: true, force: true })
  })

  it('round-trips a complete campaign archive, deduplicating shared & identical files without modifying sources', async () => {
    const dirA = join(sourceDir, 'music')
    const dirB = join(sourceDir, 'duplicates')
    mkdirSync(dirA, { recursive: true })
    mkdirSync(dirB, { recursive: true })

    const tavernPath = join(dirA, 'tavern.mp3')
    const battleDupPath = join(dirB, 'tavern-copy.mp3') // Identical bytes to tavern.mp3!
    const rainPath = join(dirA, 'rain.wav')
    const thunderPath = join(dirA, 'thunder.ogg')
    const doorPath = join(dirB, 'door.flac')
    const sameNameDifferentBytes = join(dirB, 'rain.wav') // Same basename, different bytes!

    const tavernBytes = Buffer.from('FAKE-MP3-TAVERN-CONTENT-1234567890')
    const rainBytes = Buffer.from('FAKE-WAV-RAIN-CONTENT-ABCDEF')
    const thunderBytes = Buffer.from('FAKE-OGG-THUNDER-CONTENT-987654')
    const doorBytes = Buffer.from('FAKE-FLAC-DOOR-CONTENT-XYZ')
    const otherRainBytes = Buffer.from('DIFFERENT-WAV-RAIN-CONTENT-000000')

    writeFileSync(tavernPath, tavernBytes)
    writeFileSync(battleDupPath, tavernBytes) // Byte-identical duplicate at a different path
    writeFileSync(rainPath, rainBytes)
    writeFileSync(thunderPath, thunderBytes)
    writeFileSync(doorPath, doorBytes)
    writeFileSync(sameNameDifferentBytes, otherRainBytes)

    const sourceCampaign = makeRichCampaign({
      tavernTrack: tavernPath,
      battleTrack: battleDupPath,
      rainClip: rainPath,
      thunderClip: thunderPath,
      doorSfx: doorPath,
      sharedAudio: rainPath,
    })
    // Add another clip with the same basename (`rain.wav`) but distinct audio bytes
    sourceCampaign.climates[0].ambientLayers![0].clips.push({
      id: 'clip-r2',
      title: 'Different Rain',
      localFilePath: sameNameDifferentBytes,
      duration: 15,
      order: 1,
    })

    const sourceSnapshot = structuredClone(sourceCampaign)
    const origMtime = statSync(tavernPath).mtimeMs

    const archivePath = join(archiveDir, sanitizeArchiveFilename(sourceCampaign.name))
    const exportPhases: string[] = []
    const exportRes = await exportCompleteCampaignArchive(
      sourceCampaign,
      archivePath,
      '0.10.0',
      { allowIncomplete: false },
      (p: CampaignArchiveProgress) => {
        if (exportPhases[exportPhases.length - 1] !== p.phase) exportPhases.push(p.phase)
      },
    )

    expect(exportRes.ok).toBe(true)
    expect(exportRes.complete).toBe(true)
    expect(exportRes.missingFiles).toEqual([])
    // Unique content assets: tavern (dedups battleDupPath), rain (shared across 4 refs), thunder, door, otherRain = 5 assets
    expect(exportRes.exportedAssets).toBe(5)
    expect(exportRes.deduplicatedReferences).toBe(4)
    expect(exportPhases).toContain('verifying')
    expect(exportPhases).toContain('writing')
    expect(exportPhases[exportPhases.length - 1]).toBe('complete')

    // Source campaign and original audio files are completely untouched
    expect(sourceCampaign).toEqual(sourceSnapshot)
    expect(readFileSync(tavernPath)).toEqual(tavernBytes)
    expect(statSync(tavernPath).mtimeMs).toBe(origMtime)

    // Verify archive magic, manifest purity (zero absolute paths), and collision-safe naming
    const archiveHeader = readFileSync(archivePath).subarray(0, 4)
    expect(isZipMagic(archiveHeader)).toBe(true)

    const reader = await ZipArchiveReader.open(archivePath)
    try {
      const manifestEntry = reader.getEntry('manifest.json')
      expect(manifestEntry).toBeDefined()
      const manifestRaw = (await reader.readEntryBuffer(manifestEntry!, 8 * 1024 * 1024)).toString(
        'utf8',
      )
      expect(manifestRaw).not.toContain(sourceDir)
      expect(manifestRaw).not.toContain('localFilePath')

      const manifest = JSON.parse(manifestRaw) as AmboraArchiveManifest
      expect(manifest.ambora.format).toBe(AMBORA_ARCHIVE_FORMAT)
      expect(manifest.ambora.archiveVersion).toBe(AMBORA_ARCHIVE_VERSION)
      expect(manifest.ambora.complete).toBe(true)
      expect(manifest.assets).toHaveLength(5)
      // Two distinct `rain.wav` files get collision-safe archive names
      const rainEntries = manifest.assets.filter((a) => a.fileName.startsWith('rain'))
      expect(rainEntries).toHaveLength(2)
      expect(new Set(rainEntries.map((a) => a.archivePath)).size).toBe(2)
    } finally {
      await reader.close()
    }

    // Inspect without writing to disk
    const inspected = await inspectCampaignArchive(archivePath)
    expect(inspected.ok).toBe(true)
    if (!inspected.ok) return
    expect(inspected.summary.assetCount).toBe(5)
    expect(inspected.summary.complete).toBe(true)
    expect(existsSync(join(mockUserDataDir, 'ambora-data', 'campaigns'))).toBe(false)

    // Restore twice to verify independent non-overwriting campaigns
    const importPhases: string[] = []
    const import1 = await importCompleteCampaignArchive(archivePath, (p) => {
      if (importPhases[importPhases.length - 1] !== p.phase) importPhases.push(p.phase)
    })
    const import2 = await importCompleteCampaignArchive(archivePath)

    expect(import1.ok).toBe(true)
    expect(import2.ok).toBe(true)
    if (!import1.campaign || !import2.campaign) return

    expect(importPhases).toContain('extracting')
    expect(importPhases[importPhases.length - 1]).toBe('complete')
    expect(import1.restoredAssets).toBe(5)
    expect(import1.campaign.id).not.toBe(sourceCampaign.id)
    expect(import1.campaign.id).not.toBe(import2.campaign.id)

    // Restored files live inside managed profile storage and match original bytes
    const managedRoot1 = join(
      mockUserDataDir,
      'ambora-data',
      'campaigns',
      import1.campaign.id,
      'media',
    )
    const restoredTavern = import1.campaign.climates[0].tracks[0].localFilePath!
    const restoredBattle = import1.campaign.climates[1].tracks[0].localFilePath!
    const restoredDisabledTrack = import1.campaign.climates[0].tracks[1].localFilePath!
    const restoredRainClip = import1.campaign.climates[0].ambientLayers![0].clips[0].localFilePath
    const restoredOtherRainClip =
      import1.campaign.climates[0].ambientLayers![0].clips[1].localFilePath
    const restoredSeqSecondClip =
      import1.campaign.climates[0].ambientLayers![1].clips[1].localFilePath
    const restoredSharedSfx = import1.campaign.soundboard![1].localFilePath

    expect(restoredTavern.startsWith(managedRoot1)).toBe(true)
    expect(readFileSync(restoredTavern)).toEqual(tavernBytes)
    // Identical content duplicates share the single restored file
    expect(restoredBattle).toBe(restoredTavern)
    // Shared audio references across music, ambient, sequence, and soundboard remain shared!
    expect(restoredDisabledTrack).toBe(restoredRainClip)
    expect(restoredSeqSecondClip).toBe(restoredRainClip)
    expect(restoredSharedSfx).toBe(restoredRainClip)
    expect(readFileSync(restoredRainClip)).toEqual(rainBytes)
    // Distinct same-basename asset restored separately with its own bytes
    expect(restoredOtherRainClip).not.toBe(restoredRainClip)
    expect(readFileSync(restoredOtherRainClip)).toEqual(otherRainBytes)

    // Preserved settings: YouTube, track enabled toggle, presets, sequence mode, clip order, soundboard
    expect(import1.campaign.climates[0].tracks[1].enabled).toBe(false)
    expect(import1.campaign.climates[0].tracks[2].youtubeVideoId).toBe('dQw4w9WgXcQ')
    expect(import1.campaign.climates[0].musicVolume).toBe(82)
    expect(import1.campaign.climates[0].remoteLabel).toBe('INN')
    expect(import1.campaign.climates[0].ambientLayers![1].mode).toBe('sequence')
    expect(import1.campaign.climates[0].ambientLayers![1].clips.map((c) => c.title)).toEqual([
      'Rumble Start',
      'Rain After',
    ])
    const preset = import1.campaign.climates[0].ambientPresets![0]
    expect(preset.name).toBe('Midnight Storm')
    const seqLayerId = import1.campaign.climates[0].ambientLayers![1].id
    expect(preset.layers[seqLayerId].mode).toBe('sequence')
    expect(preset.layers[seqLayerId].volume).toBe(100)
    expect(import1.campaign.soundboard![0].shortcutKey).toBe('d')
    expect(import1.campaign.soundboard![0].iconColor).toBe('#D4943A')
  })

  it('reports missing source files before completing export and marks opt-in partial exports incomplete', async () => {
    const goodPath = join(sourceDir, 'good.mp3')
    const missingPath = join(sourceDir, 'gone.wav')
    writeFileSync(goodPath, Buffer.from('good-audio'))

    const campaign = makeRichCampaign({
      tavernTrack: goodPath,
      battleTrack: missingPath,
      rainClip: goodPath,
      thunderClip: goodPath,
      doorSfx: goodPath,
    })

    const archivePath = join(archiveDir, 'incomplete-test.ambora.zip')

    // Default refuses to silently create an incomplete archive
    const blocked = await exportCompleteCampaignArchive(campaign, archivePath, '0.10.0', {
      allowIncomplete: false,
    })
    expect(blocked.ok).toBe(false)
    expect(blocked.complete).toBe(false)
    expect(blocked.missingFiles).toHaveLength(1)
    expect(blocked.missingFiles[0].sourcePath).toBe(missingPath)
    expect(existsSync(archivePath)).toBe(false)

    // Explicit opt-in exports with complete: false and warns clearly on inspect & import
    const partial = await exportCompleteCampaignArchive(campaign, archivePath, '0.10.0', {
      allowIncomplete: true,
    })
    expect(partial.ok).toBe(true)
    expect(partial.complete).toBe(false)
    expect(partial.missingFiles).toHaveLength(1)
    expect(existsSync(archivePath)).toBe(true)

    const inspected = await inspectCampaignArchive(archivePath)
    expect(inspected.ok).toBe(true)
    if (!inspected.ok) return
    expect(inspected.summary.complete).toBe(false)
    expect(inspected.summary.missingFilesCount).toBe(1)
    expect(inspected.warnings.some((w) => /incomplete/i.test(w))).toBe(true)

    const restored = await importCompleteCampaignArchive(archivePath)
    expect(restored.ok).toBe(true)
    expect(restored.complete).toBe(false)
    expect(restored.warnings.some((w) => /incomplete/i.test(w))).toBe(true)
    expect(restored.campaign?.climates[1].tracks[0].localFilePath).toBeUndefined()
  })

  it('cleans up newly created restore directory safely on mid-import failure or corrupt payload', async () => {
    const file1 = join(sourceDir, 'one.mp3')
    const file2 = join(sourceDir, 'two.wav')
    writeFileSync(file1, Buffer.from('audio-one-content'))
    writeFileSync(file2, Buffer.from('audio-two-content'))

    // Seed an existing campaign directory to ensure failed restores never touch existing data
    const existingCampaignDir = join(mockUserDataDir, 'ambora-data', 'campaigns', 'existing-camp')
    mkdirSync(existingCampaignDir, { recursive: true })
    writeFileSync(join(existingCampaignDir, 'keep.txt'), 'precious')

    const campaign = makeRichCampaign({
      tavernTrack: file1,
      battleTrack: file2,
      rainClip: file1,
      thunderClip: file2,
      doorSfx: file1,
    })

    const archivePath = join(archiveDir, 'fail-midway.ambora.zip')
    const exp = await exportCompleteCampaignArchive(campaign, archivePath, '0.10.0')
    expect(exp.ok).toBe(true)

    // Simulate an ENOSPC error halfway through extraction
    const failed = await importCompleteCampaignArchive(archivePath, undefined, {
      onAfterExtractAsset: () => {
        throw new Error('ENOSPC: no space left on device')
      },
    })
    expect(failed.ok).toBe(false)
    expect(failed.error).toMatch(/ENOSPC/)

    // Only the pre-existing campaign directory should remain under campaigns/
    const campaignsRoot = join(mockUserDataDir, 'ambora-data', 'campaigns')
    const remainingDirs = (await import('node:fs')).readdirSync(campaignsRoot)
    expect(remainingDirs).toEqual(['existing-camp'])
    expect(readFileSync(join(existingCampaignDir, 'keep.txt'), 'utf8')).toBe('precious')

    // Corrupt a byte inside the archive's stored audio payload (fails CRC check)
    const tamperedPath = join(archiveDir, 'tampered.ambora.zip')
    const rawZip = Buffer.from(readFileSync(archivePath))
    const markerOffset = rawZip.indexOf(Buffer.from('audio-one-content'))
    expect(markerOffset).toBeGreaterThan(0)
    rawZip[markerOffset] ^= 0xff
    writeFileSync(tamperedPath, rawZip)

    const corruptResult = await importCompleteCampaignArchive(tamperedPath)
    expect(corruptResult.ok).toBe(false)
    expect(corruptResult.error).toMatch(/CRC|integrity/i)
    expect((await import('node:fs')).readdirSync(campaignsRoot)).toEqual(['existing-camp'])
  })

  it('rejects unsafe archive entries, symlinks, encrypted entries, unexpected files, and resource bombs', async () => {
    const validManifest = Buffer.from(
      JSON.stringify({
        ambora: {
          format: AMBORA_ARCHIVE_FORMAT,
          archiveVersion: AMBORA_ARCHIVE_VERSION,
          version: AMBORA_FILE_VERSION,
          exportedAt: '2026-01-01T00:00:00.000Z',
          appVersion: '0.10.0',
          complete: true,
        },
        assets: [],
        campaign: { name: 'Safe Test', climates: [] },
      }),
      'utf8',
    )

    const cases: Array<{ label: string; buf: Buffer; expectedError: RegExp }> = [
      {
        label: 'Zip Slip path traversal',
        buf: buildCraftedZip([
          { name: 'manifest.json', data: validManifest },
          { name: '../escape.mp3', data: Buffer.from('bad') },
        ]),
        expectedError: /unsafe path segment/i,
      },
      {
        label: 'Absolute POSIX path',
        buf: buildCraftedZip([
          { name: 'manifest.json', data: validManifest },
          { name: '/etc/passwd', data: Buffer.from('bad') },
        ]),
        expectedError: /cannot be absolute/i,
      },
      {
        label: 'Windows drive letter path',
        buf: buildCraftedZip([
          { name: 'manifest.json', data: validManifest },
          { name: 'C:/Windows/evil.mp3', data: Buffer.from('bad') },
        ]),
        expectedError: /drive letter/i,
      },
      {
        label: 'Backslash separator',
        buf: buildCraftedZip([
          { name: 'manifest.json', data: validManifest },
          { name: 'media\\music\\a.mp3', data: Buffer.from('bad') },
        ]),
        expectedError: /backslash/i,
      },
      {
        label: 'Windows reserved device name',
        buf: buildCraftedZip([
          { name: 'manifest.json', data: validManifest },
          { name: 'media/music/CON.mp3', data: Buffer.from('bad') },
        ]),
        expectedError: /unsafe entry name/i,
      },
      {
        label: 'Unix symbolic link entry',
        buf: buildCraftedZip([
          { name: 'manifest.json', data: validManifest },
          {
            name: 'media/music/link.mp3',
            data: Buffer.from('/etc/passwd'),
            versionMadeBy: (3 << 8) | 20,
            externalAttrs: 0o120777 << 16,
          },
        ]),
        expectedError: /symbolic link/i,
      },
      {
        label: 'Encrypted entry',
        buf: buildCraftedZip([{ name: 'manifest.json', data: validManifest, gpbf: 0x0801 }]),
        expectedError: /Encrypted/i,
      },
      {
        label: 'Unsupported compression method',
        buf: buildCraftedZip([{ name: 'manifest.json', data: validManifest, method: 99 }]),
        expectedError: /Unsupported ZIP compression/i,
      },
      {
        label: 'Case-colliding duplicate entries',
        buf: buildCraftedZip([
          { name: 'manifest.json', data: validManifest },
          { name: 'media/music/Track.mp3', data: Buffer.from('a') },
          { name: 'media/music/track.mp3', data: Buffer.from('b') },
        ]),
        expectedError: /duplicate entry/i,
      },
      {
        label: 'Unexpected unreferenced extra file',
        buf: buildCraftedZip([
          { name: 'manifest.json', data: validManifest },
          { name: 'media/music/unlisted.mp3', data: Buffer.from('sneaky') },
        ]),
        expectedError: /unexpected file entry/i,
      },
      {
        label: 'DEFLATE zip bomb declaring smaller size than actual stream',
        buf: buildCraftedZip([
          {
            name: 'manifest.json',
            data: Buffer.alloc(1024 * 64, 0x41),
            method: 8,
            overrideUncompressedSize: 16,
          },
        ]),
        expectedError: /decompressed larger than declared size/i,
      },
    ]

    for (let i = 0; i < cases.length; i += 1) {
      const testCase = cases[i]
      const zipPath = join(archiveDir, `unsafe-${i}.zip`)
      writeFileSync(zipPath, testCase.buf)

      const inspected = await inspectCampaignArchive(zipPath)
      expect(inspected.ok, `Expected "${testCase.label}" to be rejected`).toBe(false)
      if (!inspected.ok) {
        expect(inspected.error).toMatch(testCase.expectedError)
      }
    }

    // Resource bound: enforce maxTotalUncompressedBytes limit on streaming read
    const bigArchivePath = join(archiveDir, 'bound-check.zip')
    const writer = await StreamingZipWriter.create(bigArchivePath, 'wx')
    await writer.addBufferEntry('manifest.json', validManifest, { compress: true })
    await writer.addBufferEntry('media/music/big.mp3', Buffer.alloc(4096, 1))
    await writer.finalize()

    const bounded = await inspectCampaignArchive(bigArchivePath, {
      maxTotalUncompressedBytes: 1024,
    })
    expect(bounded.ok).toBe(false)
    if (!bounded.ok) {
      expect(bounded.error).toMatch(/maximum allowed total extracted size/i)
    }

    // Ensure non-ZIP garbage is rejected cleanly
    const garbagePath = join(archiveDir, 'garbage.zip')
    writeFileSync(garbagePath, 'not a zip file at all')
    const garbageRes = await inspectCampaignArchive(garbagePath)
    expect(garbageRes.ok).toBe(false)
  })

  it('rejects extraction when managed destination chain contains a symlink/junction', async () => {
    const file1 = join(sourceDir, 'safe.mp3')
    writeFileSync(file1, Buffer.from('safe-audio'))

    const campaign = makeRichCampaign({
      tavernTrack: file1,
      battleTrack: file1,
      rainClip: file1,
      thunderClip: file1,
      doorSfx: file1,
    })
    const archivePath = join(archiveDir, 'symlink-check.ambora.zip')
    const exp = await exportCompleteCampaignArchive(campaign, archivePath, '0.10.0')
    expect(exp.ok).toBe(true)

    const res = await importCompleteCampaignArchive(archivePath, undefined, {
      fsOps: {
        lstat: vi.fn(async () => ({
          isSymbolicLink: () => true,
          isDirectory: () => false,
          isFile: () => false,
        })) as unknown as typeof import('node:fs/promises').lstat,
      },
    })
    expect(res.ok).toBe(false)
    expect(res.error).toMatch(/symbolic link|junction/i)
  })

  it('verifies real ZIP readability with open FileHandle positional streaming on compressed and stored entries', async () => {
    const zipPath = join(archiveDir, 'stream-check.zip')
    const dataA = Buffer.from('hello-compressed-'.repeat(200))
    const dataB = Buffer.from('raw-stored-audio-'.repeat(300))
    const srcB = join(sourceDir, 'stored.mp3')
    writeFileSync(srcB, dataB)

    const writer = await StreamingZipWriter.create(zipPath, 'wx')
    await writer.addBufferEntry('manifest.json', dataA, { compress: true })
    await writer.addStoredFileEntry(
      'media/music/stored.mp3',
      srcB,
      dataB.length,
      crc32(dataB) >>> 0,
    )
    await writer.finalize()

    const reader = await ZipArchiveReader.open(zipPath)
    try {
      const readA = await reader.readEntryBuffer(reader.getEntry('manifest.json')!, 1024 * 1024)
      const readB = await reader.readEntryBuffer(
        reader.getEntry('media/music/stored.mp3')!,
        1024 * 1024,
      )
      expect(readA).toEqual(dataA)
      expect(readB).toEqual(dataB)
    } finally {
      await reader.close()
    }

    // Sanity check file handle closes cleanly
    const fh = await open(zipPath, 'r')
    await fh.close()

    // On Windows, verify independent ZIP interoperability via .NET System.IO.Compression.ZipFile
    if (process.platform === 'win32') {
      const extractDir = join(tempRoot, 'dotnet-extracted')
      const psScript = [
        'Add-Type -AssemblyName System.IO.Compression.FileSystem;',
        `[System.IO.Compression.ZipFile]::ExtractToDirectory('${zipPath.replace(/'/g, "''")}', '${extractDir.replace(/'/g, "''")}');`,
      ].join(' ')
      execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psScript], {
        timeout: 15_000,
      })
      expect(readFileSync(join(extractDir, 'manifest.json'))).toEqual(dataA)
      expect(readFileSync(join(extractDir, 'media', 'music', 'stored.mp3'))).toEqual(dataB)
    }
  })

  describe('review finding 1: export/import consistency, write-pass SHA-256, and destination preservation', () => {
    it('enforces importer size, entry count, central-directory, and manifest limits during export and preserves existing destination backups', async () => {
      const file1 = join(sourceDir, 'one.mp3')
      const file2 = join(sourceDir, 'two.wav')
      writeFileSync(file1, Buffer.alloc(64, 0x11))
      writeFileSync(file2, Buffer.alloc(64, 0x22))

      const campaign = makeRichCampaign({
        tavernTrack: file1,
        battleTrack: file2,
        rainClip: file1,
        thunderClip: file2,
        doorSfx: file1,
      })

      const existingDest = join(archiveDir, 'existing-backup.ambora.zip')
      const existingBytes = Buffer.from('PREVIOUS-GOOD-BACKUP-BYTES')
      writeFileSync(existingDest, existingBytes)

      // 1. Single entry byte limit exceeded
      const singleExceeded = await exportCompleteCampaignArchive(campaign, existingDest, '0.10.0', {
        limits: { maxSingleEntryBytes: 32 },
      })
      expect(singleExceeded.ok).toBe(false)
      expect(singleExceeded.error).toMatch(/maximum allowed archive file size/i)
      expect(readFileSync(existingDest)).toEqual(existingBytes)

      // 2. Total uncompressed archive limit exceeded (manifest + audio > limit)
      const totalExceeded = await exportCompleteCampaignArchive(campaign, existingDest, '0.10.0', {
        limits: { maxTotalUncompressedBytes: 256 },
      })
      expect(totalExceeded.ok).toBe(false)
      expect(totalExceeded.error).toMatch(/maximum allowed total archive size/i)
      expect(readFileSync(existingDest)).toEqual(existingBytes)

      // 3. Entry count limit exceeded (manifest.json + 2 assets = 3 > 2)
      const entryCountExceeded = await exportCompleteCampaignArchive(
        campaign,
        existingDest,
        '0.10.0',
        { limits: { maxEntries: 2 } },
      )
      expect(entryCountExceeded.ok).toBe(false)
      expect(entryCountExceeded.error).toMatch(/maximum allowed entry count/i)
      expect(readFileSync(existingDest)).toEqual(existingBytes)

      // 4. Central directory byte limit exceeded
      const cdExceeded = await exportCompleteCampaignArchive(campaign, existingDest, '0.10.0', {
        limits: { maxCentralDirectoryBytes: 32 },
      })
      expect(cdExceeded.ok).toBe(false)
      expect(cdExceeded.error).toMatch(/central directory exceeds maximum/i)
      expect(readFileSync(existingDest)).toEqual(existingBytes)

      // 5. Manifest JSON byte limit exceeded
      const manifestExceeded = await exportCompleteCampaignArchive(
        campaign,
        existingDest,
        '0.10.0',
        { maxManifestBytes: 64 },
      )
      expect(manifestExceeded.ok).toBe(false)
      expect(manifestExceeded.error).toMatch(/maximum/i)
      expect(readFileSync(existingDest)).toEqual(existingBytes)

      // No stray temp files left alongside existingDest
      const remaining = (await import('node:fs')).readdirSync(archiveDir)
      expect(remaining).toEqual(['existing-backup.ambora.zip'])
    })

    it('verifies SHA-256 as well as CRC-32 and byte length during the archive-writing pass and preserves destination on failure', async () => {
      const audioPath = join(sourceDir, 'mutable.mp3')
      writeFileSync(audioPath, Buffer.from('original-audio-bytes-123456'))

      const campaign = makeRichCampaign({
        tavernTrack: audioPath,
        battleTrack: audioPath,
        rainClip: audioPath,
        thunderClip: audioPath,
        doorSfx: audioPath,
      })

      const existingDest = join(archiveDir, 'keep-existing.ambora.zip')
      const existingBytes = Buffer.from('EXISTING-BACKUP-MUST-SURVIVE')
      writeFileSync(existingDest, existingBytes)

      // Mutate source file to same byte length between preflight and write pass
      const writeFailed = await exportCompleteCampaignArchive(campaign, existingDest, '0.10.0', {
        onBeforeWriteAsset: () => {
          writeFileSync(audioPath, Buffer.from('TAMPERED-audio-bytes-123456'))
        },
      })
      expect(writeFailed.ok).toBe(false)
      expect(writeFailed.error).toMatch(/changed while creating archive/i)
      expect(readFileSync(existingDest)).toEqual(existingBytes)

      // Independently prove SHA-256 mismatch is rejected even when byte length and CRC-32 match
      const directZip = join(archiveDir, 'sha256-direct.zip')
      const payload = Buffer.from('exact-matching-crc-and-size')
      writeFileSync(audioPath, payload)
      const writer = await StreamingZipWriter.create(directZip, 'wx')
      try {
        await expect(
          writer.addStoredFileEntry(
            'media/music/mutable.mp3',
            audioPath,
            payload.length,
            crc32(payload) >>> 0,
            undefined,
            undefined,
            '0'.repeat(64), // wrong SHA-256 while size & CRC-32 are exact
          ),
        ).rejects.toThrow(/changed while creating archive/i)
      } finally {
        await writer.abort()
      }
    })
  })

  describe('review finding 2: archive completeness and unused asset rejection', () => {
    function sha256Hex(buf: Buffer): string {
      return createHash('sha256').update(buf).digest('hex')
    }

    it('rejects archives marked complete when any required local media reference is absent or unresolved', async () => {
      const audioA = Buffer.from('valid-audio-a')
      const assetA = {
        id: 'asset-0001',
        archivePath: 'media/music/a.mp3',
        mediaType: 'music' as const,
        fileName: 'a.mp3',
        size: audioA.length,
        sha256: sha256Hex(audioA),
      }

      const invalidCases: Array<{
        label: string
        manifest: Record<string, unknown>
        files: Array<{ name: string; data: Buffer }>
        expected: RegExp
      }> = [
        {
          label: 'complete archive with local track missing mediaAssetId',
          manifest: {
            ambora: {
              format: AMBORA_ARCHIVE_FORMAT,
              archiveVersion: AMBORA_ARCHIVE_VERSION,
              version: AMBORA_FILE_VERSION,
              exportedAt: '2026-01-01T00:00:00.000Z',
              appVersion: '0.10.0',
              complete: true,
            },
            assets: [assetA],
            campaign: {
              name: 'Broken Complete',
              climates: [
                {
                  name: 'Hall',
                  color: '#7B93F5',
                  icon: 'Castle',
                  order: 0,
                  crossfadeDuration: 4,
                  tracks: [
                    { title: 'Good', source: 'local', mediaAssetId: 'asset-0001', order: 0 },
                    { title: 'Missing Asset Ref', source: 'local', order: 1 },
                  ],
                },
              ],
            },
          },
          files: [{ name: 'media/music/a.mp3', data: audioA }],
          expected: /marked complete.*missing/i,
        },
        {
          label: 'complete archive with ambient clip missing mediaAssetId',
          manifest: {
            ambora: {
              format: AMBORA_ARCHIVE_FORMAT,
              archiveVersion: AMBORA_ARCHIVE_VERSION,
              version: AMBORA_FILE_VERSION,
              exportedAt: '2026-01-01T00:00:00.000Z',
              appVersion: '0.10.0',
              complete: true,
            },
            assets: [assetA],
            campaign: {
              name: 'Broken Clip Complete',
              climates: [
                {
                  name: 'Forest',
                  color: '#2D9A5D',
                  icon: 'TreePine',
                  order: 0,
                  crossfadeDuration: 4,
                  tracks: [
                    { title: 'Good', source: 'local', mediaAssetId: 'asset-0001', order: 0 },
                  ],
                  ambientLayers: [
                    {
                      name: 'Wind',
                      mode: 'loop',
                      enabled: true,
                      volume: 60,
                      clipOrder: 'shuffle',
                      minDelaySec: 5,
                      maxDelaySec: 15,
                      order: 0,
                      clips: [{ title: 'Missing Clip', order: 0 }],
                    },
                  ],
                },
              ],
            },
          },
          files: [{ name: 'media/music/a.mp3', data: audioA }],
          expected: /marked complete.*missing/i,
        },
        {
          label: 'complete archive with soundboard item missing mediaAssetId',
          manifest: {
            ambora: {
              format: AMBORA_ARCHIVE_FORMAT,
              archiveVersion: AMBORA_ARCHIVE_VERSION,
              version: AMBORA_FILE_VERSION,
              exportedAt: '2026-01-01T00:00:00.000Z',
              appVersion: '0.10.0',
              complete: true,
            },
            assets: [assetA],
            campaign: {
              name: 'Broken SFX Complete',
              climates: [
                {
                  name: 'Hall',
                  color: '#7B93F5',
                  icon: 'Castle',
                  order: 0,
                  crossfadeDuration: 4,
                  tracks: [
                    { title: 'Good', source: 'local', mediaAssetId: 'asset-0001', order: 0 },
                  ],
                },
              ],
              soundboard: [{ name: 'Missing SFX', volume: 70, playbackMode: 'restart', order: 0 }],
            },
          },
          files: [{ name: 'media/music/a.mp3', data: audioA }],
          expected: /marked complete.*missing/i,
        },
        {
          label: 'dangling mediaAssetId even on incomplete archive',
          manifest: {
            ambora: {
              format: AMBORA_ARCHIVE_FORMAT,
              archiveVersion: AMBORA_ARCHIVE_VERSION,
              version: AMBORA_FILE_VERSION,
              exportedAt: '2026-01-01T00:00:00.000Z',
              appVersion: '0.10.0',
              complete: false,
              missingFilesCount: 1,
            },
            assets: [],
            campaign: {
              name: 'Dangling Ref',
              climates: [
                {
                  name: 'Hall',
                  color: '#7B93F5',
                  icon: 'Castle',
                  order: 0,
                  crossfadeDuration: 4,
                  tracks: [
                    { title: 'Broken', source: 'local', mediaAssetId: 'asset-9999', order: 0 },
                  ],
                },
              ],
            },
          },
          files: [],
          expected: /unknown audio asset "asset-9999"/i,
        },
        {
          label: 'complete archive with contradicting missingFilesCount > 0',
          manifest: {
            ambora: {
              format: AMBORA_ARCHIVE_FORMAT,
              archiveVersion: AMBORA_ARCHIVE_VERSION,
              version: AMBORA_FILE_VERSION,
              exportedAt: '2026-01-01T00:00:00.000Z',
              appVersion: '0.10.0',
              complete: true,
              missingFilesCount: 1,
            },
            assets: [assetA],
            campaign: {
              name: 'Contradictory Complete',
              climates: [
                {
                  name: 'Hall',
                  color: '#7B93F5',
                  icon: 'Castle',
                  order: 0,
                  crossfadeDuration: 4,
                  tracks: [
                    { title: 'Good', source: 'local', mediaAssetId: 'asset-0001', order: 0 },
                  ],
                },
              ],
            },
          },
          files: [{ name: 'media/music/a.mp3', data: audioA }],
          expected: /marked complete but declares missing/i,
        },
        {
          label: 'unused declared asset in manifest.assets',
          manifest: {
            ambora: {
              format: AMBORA_ARCHIVE_FORMAT,
              archiveVersion: AMBORA_ARCHIVE_VERSION,
              version: AMBORA_FILE_VERSION,
              exportedAt: '2026-01-01T00:00:00.000Z',
              appVersion: '0.10.0',
              complete: true,
            },
            assets: [assetA],
            campaign: {
              name: 'Unused Asset',
              climates: [
                {
                  name: 'Hall',
                  color: '#7B93F5',
                  icon: 'Castle',
                  order: 0,
                  crossfadeDuration: 4,
                  tracks: [
                    {
                      title: 'YouTube Only',
                      source: 'youtube',
                      youtubeVideoId: 'dQw4w9WgXcQ',
                      order: 0,
                    },
                  ],
                },
              ],
            },
          },
          files: [{ name: 'media/music/a.mp3', data: audioA }],
          expected: /not referenced by the campaign/i,
        },
        {
          label: 'YouTube track carrying stray mediaAssetId',
          manifest: {
            ambora: {
              format: AMBORA_ARCHIVE_FORMAT,
              archiveVersion: AMBORA_ARCHIVE_VERSION,
              version: AMBORA_FILE_VERSION,
              exportedAt: '2026-01-01T00:00:00.000Z',
              appVersion: '0.10.0',
              complete: true,
            },
            assets: [assetA],
            campaign: {
              name: 'Bad YouTube Ref',
              climates: [
                {
                  name: 'Hall',
                  color: '#7B93F5',
                  icon: 'Castle',
                  order: 0,
                  crossfadeDuration: 4,
                  tracks: [
                    {
                      title: 'YouTube With Asset',
                      source: 'youtube',
                      youtubeVideoId: 'dQw4w9WgXcQ',
                      mediaAssetId: 'asset-0001',
                      order: 0,
                    },
                  ],
                },
              ],
            },
          },
          files: [{ name: 'media/music/a.mp3', data: audioA }],
          expected: /YouTube.*cannot reference a local media asset/i,
        },
      ]

      for (let i = 0; i < invalidCases.length; i += 1) {
        const tc = invalidCases[i]
        const zipPath = join(archiveDir, `completeness-${i}.ambora.zip`)
        writeFileSync(
          zipPath,
          buildCraftedZip([
            { name: 'manifest.json', data: Buffer.from(JSON.stringify(tc.manifest), 'utf8') },
            ...tc.files,
          ]),
        )

        const inspected = await inspectCampaignArchive(zipPath)
        expect(inspected.ok, `inspect should reject: ${tc.label}`).toBe(false)
        if (!inspected.ok) expect(inspected.error).toMatch(tc.expected)

        const imported = await importCompleteCampaignArchive(zipPath)
        expect(imported.ok, `import should reject: ${tc.label}`).toBe(false)
        expect(imported.error).toMatch(tc.expected)
      }
    })
  })

  describe('review finding 3: restoration handoff, persistence acknowledgement, and safe cleanup', () => {
    afterEach(() => {
      vi.unstubAllGlobals()
      useCampaignStore.setState({ campaigns: [], activeCampaignId: null, isLoaded: true })
    })

    it('rolls back store state and cleans up unregistered media directory when persistence fails', async () => {
      const audioPath = join(sourceDir, 'restore-fail.mp3')
      writeFileSync(audioPath, Buffer.from('restore-fail-audio-content'))
      const sourceCampaign = makeRichCampaign({
        tavernTrack: audioPath,
        battleTrack: audioPath,
        rainClip: audioPath,
        thunderClip: audioPath,
        doorSfx: audioPath,
      })

      const archivePath = join(archiveDir, 'handoff-test.ambora.zip')
      const exported = await exportCompleteCampaignArchive(sourceCampaign, archivePath, '0.10.0')
      expect(exported.ok).toBe(true)

      // Seed an existing campaign directory that must remain untouched
      const existingDir = join(mockUserDataDir, 'ambora-data', 'campaigns', 'camp-existing')
      mkdirSync(existingDir, { recursive: true })
      writeFileSync(join(existingDir, 'keep.txt'), 'existing-data')

      const restored = await importCompleteCampaignArchive(archivePath)
      expect(restored.ok).toBe(true)
      expect(restored.campaign).toBeDefined()
      expect(restored.ownedRestoreDir).toBeDefined()
      if (!restored.campaign || !restored.ownedRestoreDir) return

      const restoredDir = join(mockUserDataDir, 'ambora-data', 'campaigns', restored.campaign.id)
      expect(existsSync(restoredDir)).toBe(true)

      // Simulate persistence failure (ENOSPC) when registering the restored campaign
      vi.stubGlobal('window', {
        api: {
          platform: process.platform,
          saveCampaigns: vi.fn(async () => ({
            ok: false,
            error: 'ENOSPC: no space left on device',
          })),
        },
      })
      useCampaignStore.setState({ campaigns: [], activeCampaignId: null, isLoaded: true })

      const regResult = await useCampaignStore.getState().importCampaign(restored.campaign)
      expect(regResult.ok).toBe(false)
      expect(regResult.error).toMatch(/ENOSPC/)
      // Campaign was rolled back from store state
      expect(useCampaignStore.getState().campaigns).toEqual([])

      // Discard unregistered restore directory cleanly (persisted campaigns list does not include it)
      const cleanup = await discardUnregisteredRestoreDir(restored.ownedRestoreDir, {
        loadPersistedCampaigns: () => ({ campaigns: [] }),
      })
      expect(cleanup.cleaned).toBe(true)
      expect(existsSync(restoredDir)).toBe(false)
      // Pre-existing campaign directory is completely untouched
      expect(readFileSync(join(existingDir, 'keep.txt'), 'utf8')).toBe('existing-data')
    })

    it('awaits persistence before succeeding and never deletes media referenced by a registered campaign', async () => {
      const audioPath = join(sourceDir, 'restore-ok.mp3')
      writeFileSync(audioPath, Buffer.from('restore-ok-audio-content'))
      const sourceCampaign = makeRichCampaign({
        tavernTrack: audioPath,
        battleTrack: audioPath,
        rainClip: audioPath,
        thunderClip: audioPath,
        doorSfx: audioPath,
      })

      const archivePath = join(archiveDir, 'handoff-ok.ambora.zip')
      const exported = await exportCompleteCampaignArchive(sourceCampaign, archivePath, '0.10.0')
      expect(exported.ok).toBe(true)

      const restored = await importCompleteCampaignArchive(archivePath)
      expect(restored.ok).toBe(true)
      if (!restored.campaign || !restored.ownedRestoreDir) return

      const restoredDir = join(mockUserDataDir, 'ambora-data', 'campaigns', restored.campaign.id)

      // Prove importCampaign does NOT resolve until saveCampaigns settles
      let resolveSave!: (value: { ok: boolean }) => void
      const savePromise = new Promise<{ ok: boolean }>((resolve) => {
        resolveSave = resolve
      })
      vi.stubGlobal('window', {
        api: {
          platform: process.platform,
          saveCampaigns: vi.fn(() => savePromise),
        },
      })
      useCampaignStore.setState({ campaigns: [], activeCampaignId: null, isLoaded: true })

      let settled = false
      const pendingImport = useCampaignStore
        .getState()
        .importCampaign(restored.campaign)
        .then((res) => {
          settled = true
          return res
        })

      await Promise.resolve()
      expect(settled).toBe(false)

      resolveSave({ ok: true })
      const finalRes = await pendingImport
      expect(finalRes.ok).toBe(true)
      expect(useCampaignStore.getState().campaigns).toHaveLength(1)

      // 1. Refuse cleanup when campaign ID is registered in persisted campaigns
      const refusedById = await discardUnregisteredRestoreDir(restored.ownedRestoreDir, {
        loadPersistedCampaigns: () => ({ campaigns: [restored.campaign!] }),
      })
      expect(refusedById.cleaned).toBe(false)
      expect(existsSync(restoredDir)).toBe(true)

      // 2. Refuse cleanup when another existing campaign references a media file inside restoredDir
      const otherReferencingCampaign: Campaign = {
        ...restored.campaign,
        id: 'camp-other-owner',
      }
      const refusedByPath = await discardUnregisteredRestoreDir(restored.ownedRestoreDir, {
        loadPersistedCampaigns: () => ({ campaigns: [otherReferencingCampaign] }),
      })
      expect(refusedByPath.cleaned).toBe(false)
      expect(existsSync(restoredDir)).toBe(true)

      // 3. Fail closed when persisted campaigns.json cannot be read
      const refusedOnCorrupt = await discardUnregisteredRestoreDir(restored.ownedRestoreDir, {
        loadPersistedCampaigns: () => ({ campaigns: [], error: 'Corrupt campaigns.json' }),
      })
      expect(refusedOnCorrupt.cleaned).toBe(false)
      expect(existsSync(restoredDir)).toBe(true)

      // 4. Refuse cleanup when directory identity (dev/ino) changed
      const refusedOnIdentity = await discardUnregisteredRestoreDir(
        {
          ...restored.ownedRestoreDir,
          ownedIdentity: { dev: 999_999, ino: 999_999 },
        },
        { loadPersistedCampaigns: () => ({ campaigns: [] }) },
      )
      expect(refusedOnIdentity.cleaned).toBe(false)
      expect(refusedOnIdentity.reason).toMatch(/identity changed/i)
      expect(existsSync(restoredDir)).toBe(true)
    })
  })
})
