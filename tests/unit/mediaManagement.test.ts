import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync } from 'node:fs'
import { lstat, mkdir, mkdtemp, open, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { IpcMainInvokeEvent, OpenDialogOptions } from 'electron'
import type { Campaign, CollectMediaProgress } from '../../src/shared/types'
import { SUPPORTED_AUDIO_EXTENSIONS } from '../../src/main/localAudioPath'
import { serializeCampaignForExport } from '../../src/renderer/src/lib/campaignExport'
import { registerGuardedIpcHandle } from '../../src/main/windowSecurity'

const electronPaths = vi.hoisted(() => ({
  appData: '',
  userData: '',
  music: '',
  home: '',
  isPackaged: false,
}))

vi.mock('electron', () => ({
  app: {
    get isPackaged() {
      return electronPaths.isPackaged
    },
    getPath: vi.fn((name: string) => {
      switch (name) {
        case 'appData':
          return electronPaths.appData
        case 'userData':
          return electronPaths.userData
        case 'music':
          return electronPaths.music
        case 'home':
          return electronPaths.home
        default:
          return ''
      }
    }),
  },
  dialog: {
    showOpenDialog: vi.fn(),
  },
  shell: {
    showItemInFolder: vi.fn(),
  },
}))

import {
  collectCampaignMedia,
  getDefaultCollectMediaDestination,
  prepareCustomCollectDestination,
  sanitizeCampaignMediaDirName,
} from '../../src/main/collectCampaignMedia'
import { showAudioInFolder } from '../../src/main/showAudioInFolder'
import {
  AUDIO_PICKER_EXTENSIONS,
  enumerateAudioFolder,
  pickAudioFiles,
  pickAudioFolder,
  readLastAudioDirectory,
  resolveAudioPickerDefaultPath,
  saveLastAudioDirectory,
  validatePickAudioFilesOptions,
} from '../../src/main/audioPicker'
import { revealAudioInFolder } from '../../src/renderer/src/lib/showAudioInFolder'

function makeCampaign(paths: {
  id?: string
  name?: string
  track?: string
  secondTrack?: string
  clip?: string
  sound?: string
}): Campaign {
  return {
    id: paths.id ?? 'camp-1',
    name: paths.name ?? 'Curse of Strahd',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    climates: [
      {
        id: 'clim-1',
        name: 'Barovia',
        color: '#DC3545',
        icon: 'Castle',
        order: 0,
        crossfadeDuration: 4,
        tracks: [
          ...(paths.track !== undefined
            ? [
                {
                  id: 'track-1',
                  title: 'Theme',
                  source: 'local' as const,
                  localFilePath: paths.track,
                  order: 0,
                },
              ]
            : []),
          ...(paths.secondTrack !== undefined
            ? [
                {
                  id: 'track-2',
                  title: 'Battle',
                  source: 'local' as const,
                  localFilePath: paths.secondTrack,
                  order: 1,
                },
              ]
            : []),
          {
            id: 'track-yt',
            title: 'YouTube Ambience',
            source: 'youtube' as const,
            youtubeVideoId: 'dQw4w9WgXcQ',
            order: 2,
          },
        ],
        ambientLayers:
          paths.clip !== undefined
            ? [
                {
                  id: 'layer-1',
                  name: 'Rain',
                  mode: 'loop' as const,
                  enabled: true,
                  volume: 60,
                  clips: [
                    {
                      id: 'clip-1',
                      title: 'Rain',
                      localFilePath: paths.clip,
                      order: 0,
                    },
                  ],
                  clipOrder: 'sequential' as const,
                  minDelaySec: 10,
                  maxDelaySec: 30,
                  order: 0,
                },
              ]
            : [],
      },
    ],
    soundboard:
      paths.sound !== undefined
        ? [
            {
              id: 'sound-1',
              name: 'Thunder',
              localFilePath: paths.sound,
              volume: 80,
              playbackMode: 'restart' as const,
              order: 0,
            },
          ]
        : [],
  }
}

describe('F09 — Default and custom Collect Media destinations', () => {
  let tempRoot: string

  beforeEach(async () => {
    tempRoot = await mkdtemp(join(tmpdir(), 'ambora-f09-'))
    electronPaths.appData = join(tempRoot, 'AppData')
    electronPaths.userData = join(electronPaths.appData, 'ambora-dev')
    electronPaths.music = join(tempRoot, 'Music')
    electronPaths.home = join(tempRoot, 'Home')
    electronPaths.isPackaged = false
    await mkdir(electronPaths.userData, { recursive: true })
  })

  afterEach(async () => {
    await rm(tempRoot, { recursive: true, force: true })
  })

  it('collects into default managed destination and returns actual destinationPath', async () => {
    const library = join(tempRoot, 'library')
    await mkdir(library, { recursive: true })
    const musicFile = join(library, 'tavern.mp3')
    const soundFile = join(library, 'bell.wav')
    await writeFile(musicFile, 'music-bytes')
    await writeFile(soundFile, 'bell-bytes')

    const campaign = makeCampaign({ track: musicFile, sound: soundFile })
    const expectedDest = getDefaultCollectMediaDestination(campaign.id)
    const result = await collectCampaignMedia(campaign)

    expect(result.destinationPath).toBe(expectedDest)
    expect(result.copiedFiles).toBe(2)
    expect(result.failures).toEqual([])
    expect(result.pathUpdates).toHaveLength(2)
    expect(result.pathUpdates[0]?.collectedPath).toBe(join(expectedDest, 'music', 'tavern.mp3'))
    expect(result.pathUpdates[1]?.collectedPath).toBe(join(expectedDest, 'sfx', 'bell.wav'))
    // Originals untouched
    expect(await readFile(musicFile, 'utf8')).toBe('music-bytes')
    expect(await readFile(soundFile, 'utf8')).toBe('bell-bytes')
  })

  it('collects into a custom destination with dedicated campaign folder and music/ambient/soundboard subdirs', async () => {
    const library = join(tempRoot, 'library')
    const customParent = join(tempRoot, 'external-usb')
    await mkdir(library, { recursive: true })
    await mkdir(customParent, { recursive: true })

    const sharedMusic = join(library, 'theme.mp3')
    const ambientClip = join(library, 'wind.ogg')
    const soundFile = join(library, 'thunder.wav')
    await writeFile(sharedMusic, 'theme-audio')
    await writeFile(ambientClip, 'wind-audio')
    await writeFile(soundFile, 'thunder-audio')

    const campaign = makeCampaign({
      name: 'Curse of Strahd: Act 1?',
      track: sharedMusic,
      clip: ambientClip,
      sound: soundFile,
    })
    // Also add a duplicate soundboard reference to sharedMusic to verify deduplication
    campaign.soundboard!.push({
      id: 'sound-dup',
      name: 'Shared Theme',
      localFilePath: sharedMusic,
      volume: 70,
      playbackMode: 'restart',
      order: 1,
    })

    const authorized = await prepareCustomCollectDestination(
      campaign.id,
      campaign.name,
      customParent,
    )
    expect(authorized.baseDirName).toBe('Curse of Strahd Act 1 - Media')
    expect(authorized.plannedDirPath).toBe(join(customParent, 'Curse of Strahd Act 1 - Media'))
    // Preparing destination must not create any folders before user confirms
    expect(existsSync(authorized.plannedDirPath)).toBe(false)

    const progressUpdates: CollectMediaProgress[] = []
    const result = await collectCampaignMedia(
      campaign,
      (progress) => progressUpdates.push(progress),
      undefined,
      { customDestination: authorized },
    )

    expect(result.destinationPath).toBe(authorized.plannedDirPath)
    expect(result.copiedFiles).toBe(3)
    expect(result.skippedFiles).toBe(0)
    expect(result.failures).toEqual([])
    expect(result.pathUpdates).toEqual([
      {
        sourcePath: sharedMusic,
        collectedPath: join(authorized.plannedDirPath, 'music', 'theme.mp3'),
      },
      {
        sourcePath: ambientClip,
        collectedPath: join(authorized.plannedDirPath, 'ambient', 'wind.ogg'),
      },
      {
        sourcePath: soundFile,
        collectedPath: join(authorized.plannedDirPath, 'soundboard', 'thunder.wav'),
      },
    ])
    expect(progressUpdates.at(-1)?.copiedFiles).toBe(3)
    // Originals untouched
    expect(await readFile(sharedMusic, 'utf8')).toBe('theme-audio')
    expect(await readFile(ambientClip, 'utf8')).toBe('wind-audio')
    expect(await readFile(soundFile, 'utf8')).toBe('thunder-audio')
  })

  it('handles existing destination folder collisions, concurrent EEXIST, and same-filename collisions safely', async () => {
    const dirA = join(tempRoot, 'src-a')
    const dirB = join(tempRoot, 'src-b')
    const customParent = join(tempRoot, 'target-drive')
    await mkdir(dirA, { recursive: true })
    await mkdir(dirB, { recursive: true })
    await mkdir(customParent, { recursive: true })

    // Pre-existing unrelated folder with the base name must remain untouched
    const existingFolder = join(customParent, 'Strahd - Media')
    await mkdir(existingFolder, { recursive: true })
    await writeFile(join(existingFolder, 'keep-me.txt'), 'precious')

    const rainA = join(dirA, 'rain.wav')
    const rainB = join(dirB, 'rain.wav')
    await writeFile(rainA, 'rain-a')
    await writeFile(rainB, 'rain-b')

    const campaign = makeCampaign({ name: 'Strahd', track: rainA, secondTrack: rainB })
    const authorized = await prepareCustomCollectDestination(
      campaign.id,
      campaign.name,
      customParent,
    )
    expect(authorized.plannedDirPath).toBe(join(customParent, 'Strahd - Media-2'))

    // Simulate someone creating `Strahd - Media-2` concurrently before collect starts
    await mkdir(join(customParent, 'Strahd - Media-2'), { recursive: true })
    await writeFile(join(customParent, 'Strahd - Media-2', 'other.txt'), 'other')

    const result = await collectCampaignMedia(campaign, undefined, undefined, {
      customDestination: authorized,
    })

    expect(result.destinationPath).toBe(join(customParent, 'Strahd - Media-3'))
    expect(result.copiedFiles).toBe(2)
    expect(result.pathUpdates.map((u) => u.collectedPath)).toEqual([
      join(customParent, 'Strahd - Media-3', 'music', 'rain.wav'),
      join(customParent, 'Strahd - Media-3', 'music', 'rain-2.wav'),
    ])
    expect(await readFile(join(existingFolder, 'keep-me.txt'), 'utf8')).toBe('precious')
    expect(await readFile(join(customParent, 'Strahd - Media-2', 'other.txt'), 'utf8')).toBe(
      'other',
    )
  })

  it('handles partial failures and safe partial-file cleanup in custom destinations without updating failed references', async () => {
    const library = join(tempRoot, 'library')
    const customParent = join(tempRoot, 'dest')
    await mkdir(library, { recursive: true })
    await mkdir(customParent, { recursive: true })

    const goodFile = join(library, 'good.mp3')
    const midFailFile = join(library, 'midfail.mp3')
    const missingFile = join(library, 'missing.wav')
    await writeFile(goodFile, 'good-audio')
    await writeFile(midFailFile, 'midfail-audio')

    const campaign = makeCampaign({
      name: 'Partial Test',
      track: goodFile,
      secondTrack: midFailFile,
      sound: missingFile,
    })
    const authorized = await prepareCustomCollectDestination(
      campaign.id,
      campaign.name,
      customParent,
    )

    const result = await collectCampaignMedia(
      campaign,
      undefined,
      {
        open: (async (
          targetPath: Parameters<typeof open>[0],
          flags: Parameters<typeof open>[1],
          mode: Parameters<typeof open>[2],
        ) => {
          const handle = await open(targetPath, flags, mode)
          if (String(targetPath).endsWith('midfail.mp3')) {
            return Object.assign(Object.create(Object.getPrototypeOf(handle)), handle, {
              stat: () => handle.stat(),
              close: () => handle.close(),
              createWriteStream: () => {
                const stream = handle.createWriteStream({ autoClose: true })
                process.nextTick(() => stream.destroy(new Error('Simulated disk error')))
                return stream
              },
            })
          }
          return handle
        }) as typeof open,
      },
      { customDestination: authorized },
    )

    expect(result.copiedFiles).toBe(1)
    expect(result.pathUpdates).toEqual([
      {
        sourcePath: goodFile,
        collectedPath: join(authorized.plannedDirPath, 'music', 'good.mp3'),
      },
    ])
    expect(result.failures).toHaveLength(2)
    expect(result.failures.map((f) => f.sourcePath)).toEqual([missingFile, midFailFile])
    // Owned partial file was cleaned up safely
    expect(existsSync(join(authorized.plannedDirPath, 'music', 'midfail.mp3'))).toBe(false)
    // Good file remains intact
    expect(await readFile(join(authorized.plannedDirPath, 'music', 'good.mp3'), 'utf8')).toBe(
      'good-audio',
    )
  })

  it('does not create empty folders when there are no copyable local files', async () => {
    const customParent = join(tempRoot, 'empty-dest')
    await mkdir(customParent, { recursive: true })
    const campaign = makeCampaign({ name: 'YouTube Only' })
    const authorized = await prepareCustomCollectDestination(
      campaign.id,
      campaign.name,
      customParent,
    )

    const result = await collectCampaignMedia(campaign, undefined, undefined, {
      customDestination: authorized,
    })

    expect(result.copiedFiles).toBe(0)
    expect(result.pathUpdates).toEqual([])
    expect(existsSync(authorized.plannedDirPath)).toBe(false)
  })

  it('enforces containment, symlink/junction checks, campaign binding, and dev/prod profile isolation for custom destinations', async () => {
    const prodProfileDir = join(electronPaths.appData, 'Ambora')
    const prodNestedDir = join(prodProfileDir, 'backups')
    const personalProfileDir = join(electronPaths.appData, 'ambora-personal')
    const personalNestedDir = join(personalProfileDir, 'ambora-data', 'campaigns')
    await mkdir(prodNestedDir, { recursive: true })
    await mkdir(personalNestedDir, { recursive: true })

    // 1. Selecting upstream Ambora or Ambora Personal production profile in dev mode must fail closed
    await expect(
      prepareCustomCollectDestination('camp-1', 'Strahd', prodProfileDir),
    ).rejects.toThrow(/production Ambora profile/i)
    await expect(
      prepareCustomCollectDestination('camp-1', 'Strahd', prodNestedDir),
    ).rejects.toThrow(/production Ambora profile/i)
    await expect(
      prepareCustomCollectDestination('camp-1', 'Strahd', personalProfileDir),
    ).rejects.toThrow(/production Ambora profile/i)
    await expect(
      prepareCustomCollectDestination('camp-1', 'Strahd', personalNestedDir),
    ).rejects.toThrow(/production Ambora profile/i)

    // 1b. In packaged production mode, custom destinations targeting upstream Ambora,
    // ambora-dev, or ambora-personal are also rejected while external libraries work.
    electronPaths.isPackaged = true
    electronPaths.userData = personalProfileDir
    await expect(
      prepareCustomCollectDestination('camp-1', 'Strahd', prodProfileDir),
    ).rejects.toThrow(/Ambora application profile directory/i)
    await expect(
      prepareCustomCollectDestination(
        'camp-1',
        'Strahd',
        join(electronPaths.appData, 'ambora-dev'),
      ),
    ).rejects.toThrow(/Ambora application profile directory/i)
    await expect(
      prepareCustomCollectDestination('camp-1', 'Strahd', personalProfileDir),
    ).rejects.toThrow(/Ambora application profile directory/i)
    electronPaths.isPackaged = false
    electronPaths.userData = join(electronPaths.appData, 'ambora-dev')

    // 2. Selecting a symlink/junction parent directory is rejected
    const customParent = join(tempRoot, 'linked-parent')
    await mkdir(customParent, { recursive: true })
    await expect(
      prepareCustomCollectDestination('camp-1', 'Strahd', customParent, {
        lstat: (async (p: Parameters<typeof lstat>[0]) => {
          if (resolve(String(p)) === resolve(customParent)) {
            return {
              isSymbolicLink: () => true,
              isDirectory: () => false,
              isFile: () => false,
            } as Awaited<ReturnType<typeof lstat>>
          }
          return lstat(p)
        }) as typeof lstat,
      }),
    ).rejects.toThrow(/symbolic link or junction/i)

    // 3. Parent directory realpath redirect into production profile is rejected
    await expect(
      prepareCustomCollectDestination('camp-1', 'Strahd', customParent, {
        realpath: (async (p: Parameters<typeof realpath>[0]) => {
          if (resolve(String(p)) === resolve(customParent)) {
            return prodProfileDir
          }
          return realpath(p)
        }) as typeof realpath,
      }),
    ).rejects.toThrow(/production Ambora profile/i)

    // 4. Token bound to another campaign ID is rejected
    const authorized = await prepareCustomCollectDestination('camp-A', 'Campaign A', customParent)
    await expect(
      collectCampaignMedia(makeCampaign({ id: 'camp-B' }), undefined, undefined, {
        customDestination: authorized,
      }),
    ).rejects.toThrow(/does not match campaign/i)

    // 5. Realpath swap between pick and collect is rejected
    const otherRealDir = join(tempRoot, 'swapped-target')
    await mkdir(otherRealDir, { recursive: true })
    await expect(
      collectCampaignMedia(
        makeCampaign({ id: 'camp-A' }),
        undefined,
        {
          realpath: (async (p: Parameters<typeof realpath>[0]) => {
            if (resolve(String(p)) === resolve(customParent)) {
              return otherRealDir
            }
            return realpath(p)
          }) as typeof realpath,
        },
        { customDestination: authorized },
      ),
    ).rejects.toThrow(/changed before collection started/i)

    // 6. Reserved Windows names & traversal characters sanitize safely
    expect(sanitizeCampaignMediaDirName('CON')).toBe('Ambora Campaign - Media')
    expect(sanitizeCampaignMediaDirName('../../../evil')).toBe('evil - Media')
    expect(sanitizeCampaignMediaDirName('   ')).toBe('Ambora Campaign - Media')
  })
})

describe('F11 — Safe Show in folder validation', () => {
  let tempRoot: string

  beforeEach(async () => {
    tempRoot = await mkdtemp(join(tmpdir(), 'ambora-f11-'))
  })

  afterEach(async () => {
    await rm(tempRoot, { recursive: true, force: true })
  })

  it('reveals an existing regular local audio file via shell.showItemInFolder', async () => {
    const audioFile = join(tempRoot, 'tavern.mp3')
    await writeFile(audioFile, 'audio')
    const showSpy = vi.fn()

    const result = await showAudioInFolder(audioFile, { showItemInFolderFn: showSpy })
    expect(result).toEqual({ ok: true })
    expect(showSpy).toHaveBeenCalledTimes(1)
    expect(showSpy).toHaveBeenCalledWith(resolve(audioFile))
  })

  it('rejects missing files, directories, non-audio files, URIs, UNC paths, reserved names, and unsafe symlinks', async () => {
    const showSpy = vi.fn()
    const missingFile = join(tempRoot, 'missing.wav')
    expect(await showAudioInFolder(missingFile, { showItemInFolderFn: showSpy })).toEqual({
      ok: false,
      reason: 'File not found',
    })

    const fakeDir = join(tempRoot, 'folder.mp3')
    await mkdir(fakeDir)
    expect(await showAudioInFolder(fakeDir, { showItemInFolderFn: showSpy })).toEqual({
      ok: false,
      reason: 'Target path is not a file',
    })

    const txtFile = join(tempRoot, 'notes.txt')
    await writeFile(txtFile, 'text')
    const badInputs: unknown[] = [
      null,
      undefined,
      123,
      '',
      'relative\\track.mp3',
      txtFile,
      'C:\\Windows\\System32\\cmd.exe',
      'https://example.com/song.mp3',
      'file:///C:/music/song.mp3',
      '\\\\evil-host\\share\\song.mp3',
      'C:\\music\\CON.mp3',
      'C:\\music\\song.mp3:ads',
    ]
    for (const input of badInputs) {
      const res = await showAudioInFolder(input, {
        platform: 'win32',
        showItemInFolderFn: showSpy,
      })
      expect(res.ok).toBe(false)
    }

    // Symlink pointing from .mp3 to .exe must be rejected
    const linkedMp3 = join(tempRoot, 'sneaky.mp3')
    const symlinkRes = await showAudioInFolder(linkedMp3, {
      platform: 'win32',
      showItemInFolderFn: showSpy,
      lstatFn: (async () => ({
        isSymbolicLink: () => true,
        isFile: () => false,
      })) as unknown as typeof lstat,
      realpathFn: (async () => 'C:\\Windows\\System32\\cmd.exe') as unknown as typeof realpath,
    })
    expect(symlinkRes.ok).toBe(false)
    expect(symlinkRes.reason).toMatch(/not a permitted local audio file/i)

    expect(showSpy).not.toHaveBeenCalled()
  })

  it('handles missing files gracefully in renderer revealAudioInFolder helper', async () => {
    const prevWindow = globalThis.window
    try {
      const showMock = vi.fn(async () => ({ ok: false, reason: 'File not found' }))
      globalThis.window = {
        api: { showAudioInFolder: showMock },
      } as unknown as Window & typeof globalThis

      expect(await revealAudioInFolder('')).toBe(false)
      expect(showMock).not.toHaveBeenCalled()

      expect(await revealAudioInFolder('C:\\missing\\sfx.wav', { relinkHint: true })).toBe(false)
      expect(showMock).toHaveBeenCalledWith('C:\\missing\\sfx.wav')
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as Record<string, unknown>).window
      } else {
        globalThis.window = prevWindow
      }
    }
  })
})

describe('F12 — Native audio picker, remembered directory, and bounded folder import', () => {
  let tempRoot: string

  beforeEach(async () => {
    tempRoot = await mkdtemp(join(tmpdir(), 'ambora-f12-'))
    electronPaths.appData = join(tempRoot, 'AppData')
    electronPaths.userData = join(electronPaths.appData, 'ambora-dev')
    electronPaths.music = join(tempRoot, 'Music')
    electronPaths.home = join(tempRoot, 'Home')
    electronPaths.isPackaged = false
    await mkdir(electronPaths.userData, { recursive: true })
    await mkdir(electronPaths.music, { recursive: true })
    await mkdir(electronPaths.home, { recursive: true })
  })

  afterEach(async () => {
    await rm(tempRoot, { recursive: true, force: true })
  })

  it('remembers and restores picker directory across restart, preserves on cancel, and supports multi-selection', async () => {
    const folderA = join(tempRoot, 'LibraryA')
    const folderB = join(tempRoot, 'LibraryB')
    await mkdir(folderA, { recursive: true })
    await mkdir(folderB, { recursive: true })
    const file1 = join(folderA, 'track1.mp3')
    const file2 = join(folderA, 'track2.flac')
    const nonAudio = join(folderA, 'readme.txt')
    await writeFile(file1, 'a')
    await writeFile(file2, 'b')
    await writeFile(nonAudio, 'c')

    const seenOptions: OpenDialogOptions[] = []

    // 1. Initial pick falls back to OS music dir and supports multiSelections
    const picked = await pickAudioFiles({ multiple: true }, null, {
      showOpenDialog: async (opts) => {
        seenOptions.push(opts)
        return { canceled: false, filePaths: [file1, file2, nonAudio] }
      },
    })
    expect(picked).toEqual([file1, file2])
    expect(seenOptions[0]?.defaultPath).toBe(electronPaths.music)
    expect(seenOptions[0]?.properties).toEqual(['openFile', 'multiSelections'])
    expect(seenOptions[0]?.filters?.[0]?.extensions).toEqual([...AUDIO_PICKER_EXTENSIONS])
    expect(AUDIO_PICKER_EXTENSIONS).toEqual(
      [...SUPPORTED_AUDIO_EXTENSIONS].map((ext) => ext.slice(1)),
    )

    // Persisted inside isolated dev userData/ambora-data/last-audio-directory.txt
    const prefFile = join(electronPaths.userData, 'ambora-data', 'last-audio-directory.txt')
    expect(await readFile(prefFile, 'utf-8')).toBe(folderA)
    expect(readLastAudioDirectory()).toBe(folderA)

    // 2. Subsequent pick (including single-file relink) restores folderA
    const singleFile = join(folderB, 'relinked.wav')
    await writeFile(singleFile, 'wav')
    const relinkCancel = await pickAudioFiles({ multiple: false }, null, {
      showOpenDialog: async (opts) => {
        seenOptions.push(opts)
        return { canceled: true, filePaths: [] }
      },
    })
    expect(relinkCancel).toBeNull()
    expect(seenOptions[1]?.defaultPath).toBe(folderA)
    expect(seenOptions[1]?.properties).toEqual(['openFile'])
    // Cancellation must NOT change remembered directory
    expect(readLastAudioDirectory()).toBe(folderA)

    // 3. Successful single-file pick updates remembered directory to folderB
    const relinkOk = await pickAudioFiles({ multiple: false }, null, {
      showOpenDialog: async (opts) => {
        seenOptions.push(opts)
        return { canceled: false, filePaths: [singleFile, file1] }
      },
    })
    expect(relinkOk).toEqual([singleFile])
    expect(readLastAudioDirectory()).toBe(folderB)

    // 4. Collecting media to a custom folder does NOT overwrite remembered source audio directory
    const collectParent = join(tempRoot, 'CollectOut')
    await mkdir(collectParent, { recursive: true })
    await prepareCustomCollectDestination('camp-1', 'Strahd', collectParent)
    expect(readLastAudioDirectory()).toBe(folderB)

    // 5. Campaign export does NOT include remembered directory preference
    const exportedJson = serializeCampaignForExport(makeCampaign({ track: file1 }), '0.10.0')
    expect(exportedJson).not.toContain('last-audio-directory')
    expect(exportedJson).not.toContain(folderB)
  })

  it('falls back to existing music or home directory when remembered directory is missing or invalid', async () => {
    const vanishedDir = join(tempRoot, 'RemovedUSB')
    await mkdir(vanishedDir, { recursive: true })
    expect(saveLastAudioDirectory(vanishedDir)).toBe(true)
    expect(resolveAudioPickerDefaultPath()).toBe(vanishedDir)

    // Remove remembered directory -> falls back to music
    await rm(vanishedDir, { recursive: true, force: true })
    expect(readLastAudioDirectory()).toBeUndefined()
    expect(resolveAudioPickerDefaultPath()).toBe(electronPaths.music)

    // Remove music directory -> falls back to home
    await rm(electronPaths.music, { recursive: true, force: true })
    expect(resolveAudioPickerDefaultPath()).toBe(electronPaths.home)

    // Remove home directory -> returns undefined cleanly
    await rm(electronPaths.home, { recursive: true, force: true })
    expect(resolveAudioPickerDefaultPath()).toBeUndefined()

    // Invalid picker options are rejected
    expect(() => validatePickAudioFilesOptions('bad')).toThrow(/Invalid audio picker options/)
    expect(() => validatePickAudioFilesOptions({ multiple: 'yes' })).toThrow(
      /Invalid audio picker options/,
    )
    expect(() => validatePickAudioFilesOptions({ defaultPath: 'C:\\evil' })).toThrow(
      /Invalid audio picker options/,
    )
  })

  it('recursively enumerates audio folders with bounds, local-path validation, and directory-link safety', async () => {
    const sfxRoot = join(tempRoot, 'SFXPack')
    const subDir = join(sfxRoot, 'Combat')
    const deepDir = join(subDir, 'Swords', 'Heavy')
    await mkdir(deepDir, { recursive: true })

    const rootWav = join(sfxRoot, 'horn.wav')
    const combatMp3 = join(subDir, 'clash.mp3')
    const deepOgg = join(deepDir, 'cleave.ogg')
    const ignoredTxt = join(subDir, 'credits.txt')
    await writeFile(rootWav, 'horn')
    await writeFile(combatMp3, 'clash')
    await writeFile(deepOgg, 'cleave')
    await writeFile(ignoredTxt, 'credits')

    // 1. Native pickAudioFolder saves remembered directory and returns sorted supported audio files
    const folderResult = await pickAudioFolder(null, {
      showOpenDialog: async () => ({ canceled: false, filePaths: [sfxRoot] }),
    })
    expect(folderResult).toEqual({
      folderPath: resolve(sfxRoot),
      filePaths: [combatMp3, deepOgg, rootWav],
      truncated: false,
    })
    expect(readLastAudioDirectory()).toBe(sfxRoot)

    // 2. Cancellation preserves remembered directory
    const canceled = await pickAudioFolder(null, {
      showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
    })
    expect(canceled).toBeNull()
    expect(readLastAudioDirectory()).toBe(sfxRoot)

    // 3. Max files / max depth bounds set truncated = true
    const cappedFiles = await enumerateAudioFolder(sfxRoot, { limits: { maxFiles: 2 } })
    expect(cappedFiles.filePaths).toHaveLength(2)
    expect(cappedFiles.truncated).toBe(true)

    const cappedDepth = await enumerateAudioFolder(sfxRoot, { limits: { maxDepth: 1 } })
    expect(cappedDepth.filePaths).toEqual([combatMp3, rootWav])
    expect(cappedDepth.truncated).toBe(true)

    // 4. Directory symlinks / junctions are skipped safely without recursing or escaping
    const outsideDir = join(tempRoot, 'OutsideSecrets')
    await mkdir(outsideDir, { recursive: true })
    await writeFile(join(outsideDir, 'secret.mp3'), 'secret')

    const linkedRes = await enumerateAudioFolder(sfxRoot, {
      fsOps: {
        lstat: (async (p: Parameters<typeof lstat>[0]) => {
          if (resolve(String(p)) === resolve(subDir)) {
            return {
              isSymbolicLink: () => true,
              isDirectory: () => false,
              isFile: () => false,
            } as Awaited<ReturnType<typeof lstat>>
          }
          return lstat(p)
        }) as typeof lstat,
      },
    })
    expect(linkedRes.filePaths).toEqual([rootWav])

    // Also test realpath escape even if lstat reports non-symlink
    const escapeRes = await enumerateAudioFolder(sfxRoot, {
      fsOps: {
        realpath: (async (p: Parameters<typeof realpath>[0]) => {
          if (resolve(String(p)) === resolve(subDir)) {
            return outsideDir
          }
          return realpath(p)
        }) as typeof realpath,
      },
    })
    expect(escapeRes.filePaths).toEqual([rootWav])
  })
})

describe('Unauthorized IPC guard regression for F09/F11/F12 channels', () => {
  it('blocks unauthorized callers on all media-management IPC channels without side effects', () => {
    const handles = new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown>()
    const mockIpc = {
      handle: (ch: string, fn: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown) =>
        handles.set(ch, fn),
    }

    const sideEffect = vi.fn()
    const deny = (): boolean => false
    const channels = [
      'audio:show-in-folder',
      'audio:pick-files',
      'audio:pick-folder',
      'campaign:get-collect-destination',
      'campaign:pick-collect-destination',
      'campaign:collect-media',
    ]

    for (const ch of channels) {
      registerGuardedIpcHandle(mockIpc, ch, deny, sideEffect)
    }

    const untrustedEvent = { sender: {}, senderFrame: null } as unknown as IpcMainInvokeEvent
    for (const ch of channels) {
      expect(() => handles.get(ch)?.(untrustedEvent)).toThrow(/Unauthorized IPC invoke/)
    }
    expect(sideEffect).not.toHaveBeenCalled()
  })
})
