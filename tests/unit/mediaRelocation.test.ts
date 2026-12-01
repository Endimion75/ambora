import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Campaign } from '../../src/shared/types'
import {
  applyCampaignMediaRelocation,
  detectCampaignMediaFolders,
  normalizeFolderPath,
  previewCampaignMediaRelocation,
  relocateFilePath,
} from '../../src/shared/mediaRelocation'
import { checkLocalAudioPaths } from '../../src/main/campaignImportExport'
import { useCampaignStore } from '../../src/renderer/src/store/campaignStore'
import { useDiagnosticsStore } from '../../src/renderer/src/store/diagnosticsStore'

function makeMultiLibraryCampaign(): Campaign {
  return {
    id: 'camp-relocate-1',
    name: 'Icewind Dale',
    description: 'Multiple audio library folders',
    climates: [
      {
        id: 'cl-1',
        name: 'Tundra',
        remoteLabel: 'TUN',
        color: '#3B8DD4',
        icon: 'Mountain',
        order: 0,
        crossfadeDuration: 6,
        musicVolume: 75,
        tracks: [
          {
            id: 'tr-match-1',
            title: 'Blizzard Theme',
            source: 'local',
            localFilePath: 'D:\\RPG Audio Library\\Music\\Winter\\blizzard.mp3',
            duration: 210,
            enabled: false,
            order: 0,
          },
          {
            id: 'tr-match-mixed-slashes',
            title: 'Mixed Slash Theme',
            source: 'local',
            localFilePath: 'd:/rpg audio library/Music/Inn/warmth.ogg',
            duration: 150,
            enabled: true,
            order: 1,
          },
          {
            id: 'tr-boundary-trap',
            title: 'Similar Prefix Trap',
            source: 'local',
            localFilePath: 'D:\\RPG Audio Library 2\\Music\\trap.mp3',
            duration: 180,
            order: 2,
          },
          {
            id: 'tr-other-lib',
            title: 'Other Drive Track',
            source: 'local',
            localFilePath: 'F:\\SFX Pack\\Music\\other.flac',
            duration: 160,
            order: 3,
          },
          {
            id: 'tr-youtube',
            title: 'YouTube Ambience',
            source: 'youtube',
            youtubeVideoId: 'abc12345678',
            youtubeUrl: 'https://www.youtube.com/watch?v=abc12345678',
            order: 4,
          },
        ],
        ambientLayers: [
          {
            id: 'layer-wind',
            name: 'Howling Wind',
            mode: 'sequence',
            enabled: true,
            volume: 70,
            pitchVariation: 5,
            clipOrder: 'sequential',
            minDelaySec: 4,
            maxDelaySec: 12,
            order: 0,
            clips: [
              {
                id: 'clip-1',
                title: 'Gust 1',
                localFilePath: 'D:\\RPG Audio Library\\Ambient\\Wind\\gust1.wav',
                duration: 8,
                order: 0,
              },
              {
                id: 'clip-2',
                title: 'Gust 2',
                localFilePath: 'F:\\SFX Pack\\Wind\\gust2.wav',
                duration: 9,
                order: 1,
              },
            ],
          },
        ],
        ambientPresets: [
          {
            id: 'preset-whiteout',
            name: 'Whiteout',
            layers: {
              'layer-wind': {
                enabled: true,
                volume: 100,
                mode: 'sequence',
                minDelaySec: 2,
                maxDelaySec: 5,
                pitchVariation: 10,
                clipOrder: 'sequential',
              },
            },
          },
        ],
      },
    ],
    soundboard: [
      {
        id: 'sfx-1',
        name: 'Wolf Howl',
        localFilePath: 'D:\\RPG Audio Library\\SFX\\Animals\\wolf.wav',
        volume: 85,
        shortcutKey: 'w',
        icon: 'PawPrint',
        playbackMode: 'restart',
        pitchVariation: 8,
        order: 0,
      },
      {
        id: 'sfx-2',
        name: 'Horn Blast',
        localFilePath: 'F:\\SFX Pack\\Horns\\horn.mp3',
        volume: 95,
        shortcutKey: 'h',
        playbackMode: 'multiple',
        order: 1,
      },
    ],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }
}

describe('F04-C: media library path relocation', () => {
  it('enforces strict directory boundaries and Windows normalization/case rules', () => {
    const orig = normalizeFolderPath('D:\\RPG Audio Library', 'win32')
    const repl = normalizeFolderPath('E:\\RPG Audio Library\\', 'win32')
    expect(orig.ok && repl.ok).toBe(true)
    if (!orig.ok || !repl.ok) return

    // Exact subfolder match preserves relative casing
    expect(
      relocateFilePath(
        'D:\\RPG Audio Library\\Combat\\Boss\\Theme.MP3',
        orig.folder,
        repl.folder,
        'win32',
      ),
    ).toBe('E:\\RPG Audio Library\\Combat\\Boss\\Theme.MP3')

    // Case-insensitive & forward-slash match on Windows
    expect(
      relocateFilePath('d:/rpg audio library/Sub/track.wav', orig.folder, repl.folder, 'win32'),
    ).toBe('E:\\RPG Audio Library\\Sub\\track.wav')

    // Directory boundary traps MUST NOT match
    expect(
      relocateFilePath(
        'D:\\RPG Audio Library 2\\Combat\\theme.mp3',
        orig.folder,
        repl.folder,
        'win32',
      ),
    ).toBeNull()
    expect(
      relocateFilePath('D:\\RPG Audio LibraryBackup\\theme.mp3', orig.folder, repl.folder, 'win32'),
    ).toBeNull()
    expect(relocateFilePath('D:\\RPG Audio Library', orig.folder, repl.folder, 'win32')).toBeNull()

    // Drive-root relocation (`D:\` -> `E:\MovedDrive`)
    const rootOrig = normalizeFolderPath('D:\\', 'win32')
    const movedRepl = normalizeFolderPath('E:\\MovedDrive', 'win32')
    expect(rootOrig.ok && movedRepl.ok).toBe(true)
    if (!rootOrig.ok || !movedRepl.ok) return
    expect(
      relocateFilePath('D:\\Music\\tavern.mp3', rootOrig.folder, movedRepl.folder, 'win32'),
    ).toBe('E:\\MovedDrive\\Music\\tavern.mp3')

    // Cross-OS POSIX -> Windows relocation (e.g. macOS config backup imported on Windows)
    const posixOrig = normalizeFolderPath('/Users/dm/Audio', 'win32')
    expect(posixOrig.ok).toBe(true)
    if (!posixOrig.ok) return
    expect(
      relocateFilePath('/Users/dm/Audio/Forest/birds.ogg', posixOrig.folder, repl.folder, 'win32'),
    ).toBe('E:\\RPG Audio Library\\Forest\\birds.ogg')

    // Linux POSIX paths are case-sensitive
    const linuxOrig = normalizeFolderPath('/mnt/Audio', 'linux')
    const linuxRepl = normalizeFolderPath('/srv/Audio', 'linux')
    expect(linuxOrig.ok && linuxRepl.ok).toBe(true)
    if (!linuxOrig.ok || !linuxRepl.ok) return
    expect(
      relocateFilePath('/mnt/audio/a.mp3', linuxOrig.folder, linuxRepl.folder, 'linux'),
    ).toBeNull()
    expect(relocateFilePath('/mnt/Audio/a.mp3', linuxOrig.folder, linuxRepl.folder, 'linux')).toBe(
      '/srv/Audio/a.mp3',
    )
  })

  it('previews and applies repeated relocations across multiple folders while preserving all settings', () => {
    const original = makeMultiLibraryCampaign()
    const snapshot = structuredClone(original)

    // First relocation: D:\RPG Audio Library -> E:\RPG Audio Library\
    const preview1 = previewCampaignMediaRelocation(
      original,
      'D:\\RPG Audio Library',
      'E:\\RPG Audio Library\\',
      'win32',
    )
    expect(preview1.valid).toBe(true)
    // Matches: tr-match-1, tr-match-mixed-slashes, clip-1, sfx-1 (4 references)
    // Does NOT match: tr-boundary-trap, tr-other-lib, clip-2, sfx-2 (4 unchanged local refs)
    expect(preview1.matchedReferences).toHaveLength(4)
    expect(preview1.unchangedCount).toBe(4)

    // Dry-run preview must not mutate original campaign
    expect(original).toEqual(snapshot)

    const { campaign: afterFirst, affectedItemIds: ids1 } = applyCampaignMediaRelocation(
      original,
      preview1.replacements,
    )
    expect(ids1).toEqual(['tr-match-1', 'tr-match-mixed-slashes', 'clip-1', 'sfx-1'])
    expect(afterFirst.climates[0].tracks[0].localFilePath).toBe(
      'E:\\RPG Audio Library\\Music\\Winter\\blizzard.mp3',
    )
    expect(afterFirst.climates[0].tracks[1].localFilePath).toBe(
      'E:\\RPG Audio Library\\Music\\Inn\\warmth.ogg',
    )
    // Boundary trap, unrelated drive, and YouTube track remain untouched
    expect(afterFirst.climates[0].tracks[2].localFilePath).toBe(
      'D:\\RPG Audio Library 2\\Music\\trap.mp3',
    )
    expect(afterFirst.climates[0].tracks[3].localFilePath).toBe('F:\\SFX Pack\\Music\\other.flac')
    expect(afterFirst.climates[0].tracks[4].youtubeVideoId).toBe('abc12345678')
    expect(afterFirst.climates[0].ambientLayers![0].clips[0].localFilePath).toBe(
      'E:\\RPG Audio Library\\Ambient\\Wind\\gust1.wav',
    )
    expect(afterFirst.soundboard![0].localFilePath).toBe(
      'E:\\RPG Audio Library\\SFX\\Animals\\wolf.wav',
    )

    // Second relocation on the same campaign: F:\SFX Pack -> G:\Shared SFX
    const preview2 = previewCampaignMediaRelocation(
      afterFirst,
      'F:\\SFX Pack',
      'G:\\Shared SFX',
      'win32',
    )
    expect(preview2.valid).toBe(true)
    expect(preview2.matchedReferences).toHaveLength(3) // tr-other-lib, clip-2, sfx-2
    const { campaign: afterSecond } = applyCampaignMediaRelocation(
      afterFirst,
      preview2.replacements,
    )
    expect(afterSecond.climates[0].tracks[3].localFilePath).toBe(
      'G:\\Shared SFX\\Music\\other.flac',
    )
    expect(afterSecond.climates[0].ambientLayers![0].clips[1].localFilePath).toBe(
      'G:\\Shared SFX\\Wind\\gust2.wav',
    )
    expect(afterSecond.soundboard![1].localFilePath).toBe('G:\\Shared SFX\\Horns\\horn.mp3')
    // Earlier relocated paths remain intact
    expect(afterSecond.climates[0].tracks[0].localFilePath).toBe(
      'E:\\RPG Audio Library\\Music\\Winter\\blizzard.mp3',
    )

    // Preserves presets, sequence mode, track toggles, remote label, and soundboard settings
    expect(afterSecond.climates[0].tracks[0].enabled).toBe(false)
    expect(afterSecond.climates[0].remoteLabel).toBe('TUN')
    expect(afterSecond.climates[0].musicVolume).toBe(75)
    expect(afterSecond.climates[0].ambientLayers![0].mode).toBe('sequence')
    expect(afterSecond.climates[0].ambientPresets![0].name).toBe('Whiteout')
    expect(afterSecond.soundboard![0].shortcutKey).toBe('w')

    // Detected folders helper lists referenced directories
    expect(detectCampaignMediaFolders(original).length).toBeGreaterThan(0)
  })

  describe('real filesystem existence checks & store diagnostics refresh', () => {
    let tempRoot: string
    let oldLib: string
    let newLib: string

    beforeEach(() => {
      tempRoot = mkdtempSync(join(tmpdir(), 'ambora-relocate-fs-'))
      oldLib = join(tempRoot, 'OldLib')
      newLib = join(tempRoot, 'NewLib')
      mkdirSync(join(oldLib, 'Music'), { recursive: true })
      mkdirSync(join(newLib, 'Music'), { recursive: true })

      writeFileSync(join(oldLib, 'Music', 'a.mp3'), Buffer.from('original-a'))
      writeFileSync(join(newLib, 'Music', 'a.mp3'), Buffer.from('relocated-a'))
      // `b.wav` intentionally missing in NewLib so preview reports 1 found, 1 missing
      writeFileSync(join(oldLib, 'Music', 'b.wav'), Buffer.from('original-b'))

      vi.stubGlobal('window', {
        api: {
          platform: process.platform,
          saveCampaigns: vi.fn(async () => ({ ok: true })),
        },
      })
      useCampaignStore.setState({ campaigns: [], activeCampaignId: null, isLoaded: true })
      useDiagnosticsStore.getState().clearAll()
    })

    afterEach(() => {
      vi.unstubAllGlobals()
      rmSync(tempRoot, { recursive: true, force: true })
    })

    it('reports found vs missing replacement files, leaves files on disk untouched, and clears diagnostics on apply', async () => {
      const oldA = join(oldLib, 'Music', 'a.mp3')
      const oldB = join(oldLib, 'Music', 'b.wav')
      const campaign: Campaign = {
        id: 'camp-fs',
        name: 'FS Test',
        climates: [
          {
            id: 'cl-fs',
            name: 'Hall',
            color: '#7B93F5',
            icon: 'Castle',
            order: 0,
            crossfadeDuration: 4,
            tracks: [
              { id: 't-a', title: 'Track A', source: 'local', localFilePath: oldA, order: 0 },
              { id: 't-b', title: 'Track B', source: 'local', localFilePath: oldB, order: 1 },
            ],
          },
        ],
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      }

      useCampaignStore.setState({ campaigns: [campaign], activeCampaignId: campaign.id })
      // Seed stale unplayable diagnostics that must be cleared upon relocation
      const diag = useDiagnosticsStore.getState()
      diag.markProbed('t-a')
      diag.setUnplayable('t-a', { source: 'probe', reason: 'File not found' })
      diag.markProbed('t-b')
      diag.setUnplayable('t-b', { source: 'probe', reason: 'File not found' })

      const preview = previewCampaignMediaRelocation(campaign, oldLib, newLib, process.platform)
      expect(preview.valid).toBe(true)
      expect(preview.matchedReferences).toHaveLength(2)

      const checks = await checkLocalAudioPaths(preview.uniqueReplacementPaths, process.platform)
      const newA = join(newLib, 'Music', 'a.mp3')
      const newB = join(newLib, 'Music', 'b.wav')
      expect(checks[newA]?.exists).toBe(true)
      expect(checks[newB]?.exists).toBe(false)

      const updatedCount = useCampaignStore
        .getState()
        .relocateCampaignMedia(campaign.id, preview.replacements)
      expect(updatedCount).toBe(2)

      // Diagnostics for relocated tracks are cleared so UI re-probes fresh paths
      const refreshedDiag = useDiagnosticsStore.getState()
      expect(refreshedDiag.hasProbed('t-a')).toBe(false)
      expect(refreshedDiag.unplayable['t-a']).toBeUndefined()
      expect(refreshedDiag.hasProbed('t-b')).toBe(false)
      expect(refreshedDiag.unplayable['t-b']).toBeUndefined()

      // Original audio files on disk remain completely untouched (not moved, renamed, or deleted)
      expect(readFileSync(oldA)).toEqual(Buffer.from('original-a'))
      expect(readFileSync(oldB)).toEqual(Buffer.from('original-b'))
      expect(readFileSync(newA)).toEqual(Buffer.from('relocated-a'))
    })
  })
})
