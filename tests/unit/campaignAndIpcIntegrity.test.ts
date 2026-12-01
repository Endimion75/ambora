import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { lstat, mkdir, open, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import type { Campaign, RemoteFullState, RemoteStateMessage } from '../../src/shared/types'
import { AMBORA_FILE_VERSION } from '../../src/shared/exportTypes'
import {
  CAMPAIGN_LIMITS,
  validateCampaignsForPersistence,
  validateSingleCampaign,
} from '../../src/main/campaignValidation'
import {
  MAX_CAMPAIGN_TRANSFER_BYTES,
  readBoundedImportFile,
  sanitizeExportFilename,
  validateCampaignExportPayload,
} from '../../src/main/campaignImportExport'
import {
  deserializeCampaignFromImport,
  serializeCampaignForExport,
  validateCampaignImportAgainstLibrary,
} from '../../src/renderer/src/lib/campaignExport'
import { buildCanonicalYouTubeWatchUrl, parseYouTubeVideoId } from '../../src/shared/youtubeUrl'
import { fetchYouTubeTitle } from '../../src/main/youtubeMetadata'
import {
  MAX_REMOTE_STATE_BYTES,
  validateRemoteBroadcastFlag,
  validateRemoteFullState,
  validateRemoteStateMessage,
} from '../../src/shared/remoteStateValidation'

const electronState = vi.hoisted(() => ({ userData: '' }))

vi.mock('electron', () => ({
  app: {
    getPath: vi.fn(() => electronState.userData),
    isPackaged: false,
    getAppPath: vi.fn(() => ''),
  },
  net: {
    fetch: vi.fn(),
  },
  BrowserWindow: class {},
}))

vi.mock('@electron-toolkit/utils', () => ({
  is: { dev: true },
}))

import {
  MAX_PENDING_SAVE_WAITERS,
  SAVE_MAX_WAIT_MS,
  flushSave,
  loadCampaigns,
  saveCampaigns,
} from '../../src/main/data'
import {
  collectCampaignMedia,
  validateCollectRequestId,
  validateManagedCampaignId,
} from '../../src/main/collectCampaignMedia'
import { broadcastToClients, getCachedState, updateCachedState } from '../../src/main/server'

function makeCampaign(overrides: Partial<Campaign> = {}): Campaign {
  return {
    id: 'campaign-1',
    name: 'Curse of Strahd',
    climates: [
      {
        id: 'climate-1',
        name: 'Barovia',
        color: '#DC3545',
        icon: 'Castle',
        order: 0,
        crossfadeDuration: 4,
        tracks: [
          {
            id: 'track-1',
            title: 'Tavern',
            source: 'local',
            localFilePath: 'C:\\Audio\\tavern.mp3',
            duration: 180,
            order: 0,
          },
        ],
      },
    ],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  }
}

function makeValidRemoteFullState(): RemoteFullState {
  return {
    campaigns: [
      {
        id: 'camp-1',
        name: 'Strahd',
        climates: [
          {
            id: 'clim-1',
            name: 'Tavern',
            remoteLabel: 'TAV',
            color: '#D4943A',
            icon: 'Beer',
            order: 0,
            tracks: [{ id: 'tr-1', title: 'Hearth', order: 0 }],
            ambientLayers: [
              {
                id: 'lay-1',
                name: 'Fire',
                mode: 'loop',
                enabled: true,
                volume: 60,
                order: 0,
              },
            ],
          },
        ],
        soundboard: [{ id: 'sfx-1', name: 'Thunder', order: 0 }],
      },
    ],
    activeCampaignId: 'camp-1',
    playback: {
      activeCampaignId: 'camp-1',
      activeClimateId: 'clim-1',
      activeTrackId: 'tr-1',
      isPlaying: true,
      volume: 80,
      musicVolume: 100,
      ambientVolume: 100,
      sfxVolume: 100,
      isFadingToSilence: false,
      isShuffled: true,
      fadeAnimations: [{ climateId: 'clim-1', direction: 'in', durationMs: 4000, startedAt: 1000 }],
      ambientRuntime: {
        'lay-1': { enabled: true, volume: 60, sounding: true, triggeredAt: 1000 },
      },
    },
  }
}

describe('1. Campaign persistence validation & backup preservation', () => {
  let tempRoot: string
  let errorSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    tempRoot = mkdtempSync(join(tmpdir(), 'ambora-persist-sec-'))
    electronState.userData = join(tempRoot, 'user-data')
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    flushSave()
    errorSpy.mockRestore()
    rmSync(tempRoot, { recursive: true, force: true })
  })

  it('accepts empty lists, older campaigns without optional fields, missing-media placeholders, and large synthetic RPG libraries', () => {
    expect(validateCampaignsForPersistence([]).ok).toBe(true)

    // Historical v1 campaign: no description, no soundboard, no ambientLayers,
    // no remoteLabel, no createdAt/updatedAt, imported placeholders with empty paths.
    const historicalAndPlaceholder = [
      {
        id: 'legacy-1',
        name: 'Old Campaign',
        climates: [
          {
            id: 'cl-1',
            name: 'Forest',
            color: '#2D9A5D',
            icon: 'TreePine',
            order: 0,
            crossfadeDuration: 4,
            tracks: [
              { id: 't-1', title: 'Imported Local Placeholder', source: 'local', order: 0 },
              {
                id: 't-2',
                title: 'Empty Local Path',
                source: 'local',
                localFilePath: '',
                order: 1,
              },
            ],
            ambientLayers: [
              {
                id: 'l-1',
                name: 'Rain',
                mode: 'loop',
                enabled: true,
                volume: 55,
                clips: [{ id: 'c-1', title: 'rain.wav', localFilePath: '', order: 0 }],
                clipOrder: 'shuffle',
                minDelaySec: 10,
                maxDelaySec: 30,
                order: 0,
              },
            ],
          },
        ],
        soundboard: [
          {
            id: 's-1',
            name: 'Thunder Placeholder',
            localFilePath: '',
            volume: 70,
            playbackMode: 'restart',
            order: 0,
          },
        ],
      },
    ]
    expect(validateCampaignsForPersistence(historicalAndPlaceholder).ok).toBe(true)

    // Representative large RPG library: 5 campaigns × 10 climates × 40 tracks (2,000 tracks)
    // plus 50 soundboard items per campaign — well within 16 MiB limit.
    const largeLibrary: Campaign[] = Array.from({ length: 5 }, (_, ci) => ({
      id: `camp-${ci}`,
      name: `Campaign ${ci}`,
      climates: Array.from({ length: 10 }, (_, kli) => ({
        id: `clim-${ci}-${kli}`,
        name: `Climate ${kli}`,
        color: '#2D9A5D',
        icon: 'Swords',
        order: kli,
        crossfadeDuration: 4,
        tracks: Array.from({ length: 40 }, (_, ti) => ({
          id: `track-${ci}-${kli}-${ti}`,
          title: `RPG Track Number ${ti}`,
          source: 'local',
          localFilePath: `D:\\RPG-Audio\\Campaign${ci}\\Climate${kli}\\track-${ti}.mp3`,
          duration: 215,
          order: ti,
        })),
      })),
      soundboard: Array.from({ length: 50 }, (_, si) => ({
        id: `sfx-${ci}-${si}`,
        name: `SFX ${si}`,
        localFilePath: `D:\\RPG-Audio\\SFX\\sound-${si}.wav`,
        volume: 80,
        playbackMode: 'restart',
        order: si,
      })),
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    }))

    const largeRes = validateCampaignsForPersistence(largeLibrary)
    expect(largeRes.ok).toBe(true)
    if (largeRes.ok && largeRes.serializedJson) {
      expect(Buffer.byteLength(largeRes.serializedJson, 'utf8')).toBeLessThan(
        CAMPAIGN_LIMITS.maxPersistBytes,
      )
    }
  })

  it('rejects malformed structures, invalid required fields, non-serializable values, and oversized payloads', () => {
    expect(validateCampaignsForPersistence({ not: 'array' }).ok).toBe(false)
    expect(validateCampaignsForPersistence([null]).ok).toBe(false)
    expect(validateCampaignsForPersistence([{ ...makeCampaign(), name: '   ' }]).ok).toBe(false)
    expect(validateCampaignsForPersistence([{ ...makeCampaign(), id: '' }]).ok).toBe(false)
    expect(
      validateCampaignsForPersistence([
        {
          ...makeCampaign(),
          climates: [
            {
              ...makeCampaign().climates[0],
              crossfadeDuration: Number.NaN,
            },
          ],
        },
      ]).ok,
    ).toBe(false)
    expect(
      validateCampaignsForPersistence([
        {
          ...makeCampaign(),
          climates: [
            {
              ...makeCampaign().climates[0],
              tracks: [
                {
                  id: 't1',
                  title: 'Bad',
                  source: 'ftp' as unknown as 'local',
                  order: 0,
                },
              ],
            },
          ],
        },
      ]).ok,
    ).toBe(false)

    // Circular reference
    const circular: Record<string, unknown> = { ...makeCampaign() }
    circular.self = circular
    expect(validateCampaignsForPersistence([circular]).ok).toBe(false)

    // BigInt / function
    const withBigInt = { ...makeCampaign(), extra: BigInt(42) }
    expect(validateCampaignsForPersistence([withBigInt]).ok).toBe(false)
    const withFn = { ...makeCampaign(), extra: () => 'bad' }
    expect(validateCampaignsForPersistence([withFn]).ok).toBe(false)

    // Oversized byte payload (using small explicit cap to stay fast)
    const oversizedRes = validateCampaignsForPersistence([makeCampaign()], 64)
    expect(oversizedRes.ok).toBe(false)
    if (!oversizedRes.ok) {
      expect(oversizedRes.error).toMatch(/exceeds maximum size/i)
    }
  })

  it('preserves primary campaigns.json and .bak intact when a rejected save occurs and reports failure honestly', async () => {
    const dataDir = join(electronState.userData, 'ambora-data')
    const primaryPath = join(dataDir, 'campaigns.json')
    const backupPath = join(dataDir, 'campaigns.json.bak')

    // Write two valid versions so both primary and backup exist on disk.
    const first = [makeCampaign({ name: 'First Good' })]
    const second = [makeCampaign({ name: 'Second Good' })]

    const firstPromise = saveCampaigns(first)
    expect(flushSave()).toEqual({ ok: true })
    expect(await firstPromise).toEqual({ ok: true })

    const secondPromise = saveCampaigns(second)
    expect(flushSave()).toEqual({ ok: true })
    expect(await secondPromise).toEqual({ ok: true })

    const primaryBefore = readFileSync(primaryPath, 'utf8')
    const backupBefore = readFileSync(backupPath, 'utf8')
    expect(primaryBefore).toContain('Second Good')
    expect(backupBefore).toContain('First Good')

    // Attempt malformed save — must fail immediately without touching primary or backup.
    const rejectedResult = await saveCampaigns([{ id: '', name: '' } as unknown as Campaign])
    expect(rejectedResult.ok).toBe(false)
    expect(rejectedResult.error).toBeTruthy()
    expect(readFileSync(primaryPath, 'utf8')).toBe(primaryBefore)
    expect(readFileSync(backupPath, 'utf8')).toBe(backupBefore)

    // Also ensure a valid pending save is NOT clobbered by an intervening rejected save.
    const third = [makeCampaign({ name: 'Third Good' })]
    const thirdPromise = saveCampaigns(third)
    const badBetween = await saveCampaigns('not-an-array')
    expect(badBetween.ok).toBe(false)
    expect(flushSave()).toEqual({ ok: true })
    expect(await thirdPromise).toEqual({ ok: true })

    const reloaded = loadCampaigns()
    expect(reloaded.error).toBeUndefined()
    expect(reloaded.campaigns[0]?.name).toBe('Third Good')
    expect(readFileSync(backupPath, 'utf8')).toContain('Second Good')
  })

  it('reports disk write failure as ok: false without corrupting primary or backup', async () => {
    const dataDir = join(electronState.userData, 'ambora-data')
    const primaryPath = join(dataDir, 'campaigns.json')
    const backupPath = join(dataDir, 'campaigns.json.bak')
    const tmpPath = join(dataDir, 'campaigns.json.tmp')

    const firstPromise = saveCampaigns([makeCampaign({ name: 'Good Primary' })])
    flushSave()
    await firstPromise

    const secondPromise = saveCampaigns([makeCampaign({ name: 'Latest Primary' })])
    flushSave()
    await secondPromise

    const primaryBefore = readFileSync(primaryPath, 'utf8')
    const backupBefore = readFileSync(backupPath, 'utf8')

    // Block writing campaigns.json.tmp by making it a directory.
    mkdirSync(tmpPath)
    const failingPromise = saveCampaigns([makeCampaign({ name: 'Cannot Write' })])
    const flushResult = flushSave()
    const saveResult = await failingPromise

    expect(flushResult.ok).toBe(false)
    expect(saveResult.ok).toBe(false)
    expect(saveResult.error).toMatch(/Could not save campaigns/i)
    expect(readFileSync(primaryPath, 'utf8')).toBe(primaryBefore)
    expect(readFileSync(backupPath, 'utf8')).toBe(backupBefore)
  })

  it('enforces incremental traversal budgets on unknown fields and validateSingleCampaign while preserving benign historical fields', () => {
    // Benign unknown/historical field is preserved without rewriting
    const withHistoricalField = { ...makeCampaign(), legacySchemaTag: 'v0-preserved' }
    const validRes = validateCampaignsForPersistence([withHistoricalField])
    expect(validRes.ok).toBe(true)
    if (validRes.ok && validRes.serializedJson) {
      expect(validRes.serializedJson).toContain('legacySchemaTag')
      expect(validRes.serializedJson).toContain('v0-preserved')
    }

    // Key-flood DoS on a single object rejected before serialization
    const keyFlood: Record<string, unknown> = { ...makeCampaign() }
    for (let i = 0; i < CAMPAIGN_LIMITS.maxKeysPerObject + 5; i += 1) {
      keyFlood[`unknownKey_${i}`] = i
    }
    expect(validateSingleCampaign(keyFlood).ok).toBe(false)
    expect(validateCampaignsForPersistence([keyFlood]).ok).toBe(false)

    // Giant unknown string inside validateSingleCampaign rejected incrementally
    const hugeUnknownBlob = { ...makeCampaign(), unknownBlob: 'x'.repeat(2048) }
    expect(validateSingleCampaign(hugeUnknownBlob, 512).ok).toBe(false)
    expect(validateCampaignsForPersistence([hugeUnknownBlob], 512).ok).toBe(false)
  })

  it('bounds continuous-edit debounce starvation with SAVE_MAX_WAIT_MS and bounds pending save waiters', async () => {
    vi.useFakeTimers()
    try {
      const primaryPath = join(electronState.userData, 'ambora-data', 'campaigns.json')

      // Continuous edits every 300ms (< 500ms debounce) must still flush by SAVE_MAX_WAIT_MS (2000ms)
      const continuousPromises: Array<ReturnType<typeof saveCampaigns>> = []
      for (let step = 0; step < 8; step += 1) {
        continuousPromises.push(saveCampaigns([makeCampaign({ name: `Edit ${step}` })]))
        vi.advanceTimersByTime(300)
      }

      // 7 * 300ms = 2100ms >= SAVE_MAX_WAIT_MS: the batch must already have flushed to disk
      expect(existsSync(primaryPath)).toBe(true)
      const firstBatchResults = await Promise.all(continuousPromises.slice(0, 7))
      expect(firstBatchResults.every((r) => r.ok)).toBe(true)

      // Flush the remaining final edit
      vi.advanceTimersByTime(500)
      expect(await continuousPromises[7]).toEqual({ ok: true })
      expect(readFileSync(primaryPath, 'utf8')).toContain('Edit 7')

      // Firing MAX_PENDING_SAVE_WAITERS rapid valid saves forces immediate flush and settles all waiters
      const burstPromises: Array<ReturnType<typeof saveCampaigns>> = []
      for (let i = 0; i < MAX_PENDING_SAVE_WAITERS; i += 1) {
        burstPromises.push(saveCampaigns([makeCampaign({ name: `Burst ${i}` })]))
      }
      const burstResults = await Promise.all(burstPromises)
      expect(burstResults).toHaveLength(MAX_PENDING_SAVE_WAITERS)
      expect(burstResults.every((r) => r.ok)).toBe(true)
      expect(readFileSync(primaryPath, 'utf8')).toContain(`Burst ${MAX_PENDING_SAVE_WAITERS - 1}`)
      expect(SAVE_MAX_WAIT_MS).toBe(2_000)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('2. Campaign import & export validation', () => {
  let tempRoot: string

  beforeEach(() => {
    tempRoot = mkdtempSync(join(tmpdir(), 'ambora-impexp-sec-'))
  })

  afterEach(() => {
    rmSync(tempRoot, { recursive: true, force: true })
  })

  it('sanitizes suggested export filenames against traversal, separators, prohibited chars, and Windows reserved names', () => {
    expect(sanitizeExportFilename('Curse of Strahd.ambora')).toBe('Curse of Strahd.ambora')
    expect(sanitizeExportFilename('../../Windows/System32/evil.ambora')).toBe('evil.ambora')
    expect(sanitizeExportFilename('C:\\Windows\\win.ini')).toBe('win.ini.ambora')
    expect(sanitizeExportFilename('CON.ambora')).toBe('campaign.ambora')
    expect(sanitizeExportFilename('COM\u00b9.ambora')).toBe('campaign.ambora')
    expect(sanitizeExportFilename('LPT0')).toBe('campaign.ambora')
    expect(sanitizeExportFilename('foo:ads*.ambora')).toBe('fooads.ambora')
    expect(sanitizeExportFilename('   ...   ')).toBe('campaign.ambora')
    expect(sanitizeExportFilename(null)).toBe('campaign.ambora')
    expect(sanitizeExportFilename('a'.repeat(300))).toBe(`${'a'.repeat(100)}.ambora`)
  })

  it('validates export payloads before saving', () => {
    const valid = JSON.stringify({
      ambora: { version: AMBORA_FILE_VERSION, exportedAt: '2026-01-01', appVersion: '0.11.0' },
      campaign: { name: 'Strahd', climates: [] },
    })
    expect(validateCampaignExportPayload(valid).ok).toBe(true)
    expect(validateCampaignExportPayload('').ok).toBe(false)
    expect(validateCampaignExportPayload('not json').ok).toBe(false)
    expect(validateCampaignExportPayload('[]').ok).toBe(false)
    expect(validateCampaignExportPayload(JSON.stringify({ campaign: { name: 'No Env' } })).ok).toBe(
      false,
    )
    expect(
      validateCampaignExportPayload(
        JSON.stringify({ ambora: { version: 999 }, campaign: { name: 'Future' } }),
      ).ok,
    ).toBe(false)
    expect(
      validateCampaignExportPayload(
        JSON.stringify({ ambora: { version: 1 }, campaign: { name: '   ' } }),
      ).ok,
    ).toBe(false)
  })

  it('enforces regular-file check and bounded size limit on import file reads', () => {
    const validPath = join(tempRoot, 'ok.ambora')
    writeFileSync(validPath, '{"ok":true}', 'utf8')
    expect(readBoundedImportFile(validPath)).toBe('{"ok":true}')

    const dirPath = join(tempRoot, 'folder.ambora')
    mkdirSync(dirPath)
    expect(() => readBoundedImportFile(dirPath)).toThrow(/regular file|EISDIR|EPERM/i)

    const bigPath = join(tempRoot, 'huge.ambora')
    writeFileSync(bigPath, 'x'.repeat(2048), 'utf8')
    expect(() => readBoundedImportFile(bigPath, 1024)).toThrow(/exceeds maximum allowed size/i)
    expect(MAX_CAMPAIGN_TRANSFER_BYTES).toBe(8 * 1024 * 1024)
  })

  it('gracefully rejects malformed nested import data (null entries, invalid types, unsupported versions) without throwing', () => {
    const baseEnvelope = { version: AMBORA_FILE_VERSION, exportedAt: '', appVersion: '0.11.0' }

    const malformedPayloads: unknown[] = [
      // Root array
      [],
      // Invalid versions (0, negative, float, future)
      { ambora: { ...baseEnvelope, version: 0 }, campaign: { name: 'Bad', climates: [] } },
      { ambora: { ...baseEnvelope, version: -1 }, campaign: { name: 'Bad', climates: [] } },
      { ambora: { ...baseEnvelope, version: 1.5 }, campaign: { name: 'Bad', climates: [] } },
      // Non-array lists
      { ambora: baseEnvelope, campaign: { name: 'Bad', climates: 'not-array' } },
      { ambora: baseEnvelope, campaign: { name: 'Bad', climates: [], soundboard: 'not-array' } },
      // Null / primitive nested entries (previously caused TypeError crashes)
      { ambora: baseEnvelope, campaign: { name: 'Bad', climates: [null] } },
      { ambora: baseEnvelope, campaign: { name: 'Bad', climates: ['str'] } },
      {
        ambora: baseEnvelope,
        campaign: { name: 'Bad', climates: [{ name: 'C', tracks: [null] }] },
      },
      {
        ambora: baseEnvelope,
        campaign: { name: 'Bad', climates: [{ name: 'C', tracks: [], ambientLayers: [null] }] },
      },
      {
        ambora: baseEnvelope,
        campaign: {
          name: 'Bad',
          climates: [{ name: 'C', tracks: [], ambientLayers: [{ name: 'L', clips: [null] }] }],
        },
      },
      {
        ambora: baseEnvelope,
        campaign: { name: 'Bad', climates: [], soundboard: [null] },
      },
    ]

    for (const payload of malformedPayloads) {
      const result = deserializeCampaignFromImport(JSON.stringify(payload))
      expect(result.success).toBe(false)
    }
  })

  it('rejects malformed nested export payloads before displaying the save dialog', () => {
    const baseEnvelope = {
      version: AMBORA_FILE_VERSION,
      exportedAt: '2026-01-01T00:00:00.000Z',
      appVersion: '0.11.0',
    }
    const validClimate = {
      name: 'Tavern',
      color: '#D4943A',
      icon: 'Beer',
      order: 0,
      crossfadeDuration: 4,
      tracks: [],
    }

    const malformedExports: unknown[] = [
      { ambora: baseEnvelope, campaign: { name: 'Bad', climates: 'not-array' } },
      { ambora: baseEnvelope, campaign: { name: 'Bad', climates: [null] } },
      {
        ambora: baseEnvelope,
        campaign: { name: 'Bad', climates: [{ ...validClimate, tracks: [null] }] },
      },
      {
        ambora: baseEnvelope,
        campaign: {
          name: 'Bad',
          climates: [{ ...validClimate, tracks: [{ title: 'T', source: 'ftp', order: 0 }] }],
        },
      },
      {
        ambora: baseEnvelope,
        campaign: {
          name: 'Bad',
          climates: [
            {
              ...validClimate,
              ambientLayers: [
                {
                  name: 'Wind',
                  mode: 'invalid-mode',
                  enabled: true,
                  volume: 50,
                  clipOrder: 'shuffle',
                  minDelaySec: 5,
                  maxDelaySec: 10,
                  order: 0,
                  clips: [],
                },
              ],
            },
          ],
        },
      },
      {
        ambora: baseEnvelope,
        campaign: { name: 'Bad', climates: [], soundboard: [null] },
      },
      {
        ambora: baseEnvelope,
        campaign: { name: 'x'.repeat(CAMPAIGN_LIMITS.maxNameLength + 1), climates: [] },
      },
    ]

    for (const bad of malformedExports) {
      expect(validateCampaignExportPayload(JSON.stringify(bad)).ok).toBe(false)
    }

    // Valid serialized export passes validation cleanly
    const goodExport = serializeCampaignForExport(makeCampaign(), '0.11.0')
    expect(validateCampaignExportPayload(goodExport).ok).toBe(true)
  })

  it('guarantees accepted imports can be persisted and rejects overlong or library-overflowing imports before store insertion', async () => {
    const dataRoot = mkdtempSync(join(tmpdir(), 'ambora-imp-persist-'))
    const prevUserData = electronState.userData
    electronState.userData = join(dataRoot, 'user-data')
    try {
      // 1. Round-trip exported campaign (with local placeholder + soundboard + ambient) persists cleanly
      const richCampaign = makeCampaign({
        description: 'Gothic horror',
        climates: [
          {
            id: 'c1',
            name: 'Forest',
            color: '#2D9A5D',
            icon: 'TreePine',
            order: 0,
            crossfadeDuration: 4,
            tracks: [
              {
                id: 't1',
                title: 'Local Placeholder',
                source: 'local',
                localFilePath: 'C:\\audio\\forest.mp3',
                order: 0,
              },
            ],
            ambientLayers: [
              {
                id: 'l1',
                name: 'Wind',
                mode: 'loop',
                enabled: true,
                volume: 50,
                clips: [
                  { id: 'cl1', title: 'wind.wav', localFilePath: 'C:\\audio\\wind.wav', order: 0 },
                ],
                clipOrder: 'shuffle',
                minDelaySec: 5,
                maxDelaySec: 15,
                order: 0,
              },
            ],
          },
        ],
        soundboard: [
          {
            id: 's1',
            name: 'Thunder',
            localFilePath: 'C:\\audio\\thunder.wav',
            volume: 80,
            playbackMode: 'restart',
            order: 0,
          },
        ],
      })

      const exported = serializeCampaignForExport(richCampaign, '0.11.0')
      const imported = deserializeCampaignFromImport(exported, [])
      expect(imported.success).toBe(true)
      if (!imported.success) return

      expect(validateCampaignsForPersistence([imported.campaign]).ok).toBe(true)
      const savePromise = saveCampaigns([imported.campaign])
      expect(flushSave()).toEqual({ ok: true })
      expect(await savePromise).toEqual({ ok: true })

      // 2. Overlong string fields fail import rather than passing import and failing persistence
      const baseEnvelope = { version: AMBORA_FILE_VERSION, exportedAt: '', appVersion: '0.11.0' }
      const overlongName = deserializeCampaignFromImport(
        JSON.stringify({
          ambora: baseEnvelope,
          campaign: { name: 'A'.repeat(CAMPAIGN_LIMITS.maxNameLength + 1), climates: [] },
        }),
      )
      expect(overlongName.success).toBe(false)

      const overlongDescription = deserializeCampaignFromImport(
        JSON.stringify({
          ambora: baseEnvelope,
          campaign: {
            name: 'Valid Name',
            description: 'D'.repeat(CAMPAIGN_LIMITS.maxDescriptionLength + 1),
            climates: [],
          },
        }),
      )
      expect(overlongDescription.success).toBe(false)

      const overlongTrackTitle = deserializeCampaignFromImport(
        JSON.stringify({
          ambora: baseEnvelope,
          campaign: {
            name: 'Valid Name',
            climates: [
              {
                name: 'C',
                color: '#000',
                icon: 'Swords',
                order: 0,
                crossfadeDuration: 4,
                tracks: [
                  {
                    title: 'T'.repeat(CAMPAIGN_LIMITS.maxNameLength + 1),
                    source: 'local',
                    order: 0,
                  },
                ],
              },
            ],
          },
        }),
      )
      expect(overlongTrackTitle.success).toBe(false)

      // 3. Aggregate persistence limit checked against existing campaign collection
      const fullLibrary = Array.from({ length: CAMPAIGN_LIMITS.maxCampaigns }, (_, idx) =>
        makeCampaign({ id: `existing-${idx}`, name: `Existing ${idx}` }),
      )
      const overflowImport = deserializeCampaignFromImport(exported, fullLibrary)
      expect(overflowImport.success).toBe(false)
      if (!overflowImport.success) {
        expect(overflowImport.error).toMatch(/maximum count/i)
      }
      expect(validateCampaignImportAgainstLibrary(fullLibrary, imported.campaign).ok).toBe(false)
    } finally {
      flushSave()
      electronState.userData = prevUserData
      rmSync(dataRoot, { recursive: true, force: true })
    }
  })
})

describe('3. Collect Media filesystem safety', () => {
  let tempRoot: string

  beforeEach(() => {
    tempRoot = mkdtempSync(join(tmpdir(), 'ambora-collect-sec-'))
    electronState.userData = join(tempRoot, 'user-data')
  })

  afterEach(() => {
    rmSync(tempRoot, { recursive: true, force: true })
  })

  it('rejects unsafe campaign IDs, invalid request IDs, and malformed campaign structures', async () => {
    expect(validateCollectRequestId('req-123')).toBe('req-123')
    expect(validateCollectRequestId('')).toBeNull()
    expect(validateCollectRequestId('   ')).toBeNull()
    expect(validateCollectRequestId('a'.repeat(129))).toBeNull()
    expect(validateCollectRequestId('bad\nid')).toBeNull()

    for (const badId of [
      '../outside',
      'a/b',
      'a\\b',
      'CON',
      'NUL',
      'COM1',
      'COM\u00b9',
      'LPT0',
      'camp:stream',
      'camp.',
      'camp ',
      'camp<1>',
      '.',
      '..',
    ]) {
      expect(() => validateManagedCampaignId(badId)).toThrow('Invalid campaign id')
    }

    expect(validateSingleCampaign(null).ok).toBe(false)
    await expect(
      collectCampaignMedia({
        id: 'ok-id',
        name: 'Bad',
        climates: 'not-array',
      } as unknown as Campaign),
    ).rejects.toThrow(/Invalid campaign data/i)
  })

  it('rejects unsafe source paths individually while still collecting valid audio files', async () => {
    const libraryDir = join(tempRoot, 'library')
    await mkdir(libraryDir, { recursive: true })
    const validFile = join(libraryDir, 'tavern.mp3')
    await writeFile(validFile, 'mp3-data')
    const txtFile = join(libraryDir, 'notes.txt')
    await writeFile(txtFile, 'not audio')

    const campaign = makeCampaign({
      climates: [
        {
          id: 'c1',
          name: 'Mixed',
          color: '#000',
          icon: 'Swords',
          order: 0,
          crossfadeDuration: 4,
          tracks: [
            { id: 't1', title: 'Valid', source: 'local', localFilePath: validFile, order: 0 },
            { id: 't2', title: 'Unsupported', source: 'local', localFilePath: txtFile, order: 1 },
            {
              id: 't3',
              title: 'Remote URL',
              source: 'local',
              localFilePath: 'https://example.com/song.mp3',
              order: 2,
            },
            {
              id: 't4',
              title: 'Relative',
              source: 'local',
              localFilePath: '..\\secret.mp3',
              order: 3,
            },
          ],
        },
      ],
    })

    const result = await collectCampaignMedia(campaign)
    expect(result.copiedFiles).toBe(1)
    expect(result.pathUpdates).toHaveLength(1)
    expect(result.failures).toHaveLength(3)
    expect(result.failures.map((f) => f.sourcePath)).toEqual([
      txtFile,
      'https://example.com/song.mp3',
      '..\\secret.mp3',
    ])
    // Original source file untouched
    expect(await readFile(validFile, 'utf8')).toBe('mp3-data')
  })

  it('rejects destination symlinks/junctions, realpath escapes, and unsafe already-managed links, and preserves pre-existing files on EEXIST race', async () => {
    const libraryDir = join(tempRoot, 'library')
    const outsideTarget = join(tempRoot, 'outside-escape')
    await mkdir(libraryDir, { recursive: true })
    await mkdir(outsideTarget, { recursive: true })
    const realSong = join(libraryDir, 'battle.wav')
    await writeFile(realSong, 'battle-audio')

    const managedMediaDir = resolve(
      electronState.userData,
      'ambora-data',
      'campaigns',
      'camp-escaped',
      'media',
    )
    await mkdir(managedMediaDir, { recursive: true })

    const escapedCampaign = makeCampaign({
      id: 'camp-escaped',
      climates: [
        {
          id: 'c1',
          name: 'Escape',
          color: '#000',
          icon: 'Swords',
          order: 0,
          crossfadeDuration: 4,
          tracks: [
            { id: 't1', title: 'Battle', source: 'local', localFilePath: realSong, order: 0 },
          ],
        },
      ],
    })

    // A) Destination media/ is a symlink/junction (lstat.isSymbolicLink() === true)
    const symlinkRejectRes = await collectCampaignMedia(escapedCampaign, undefined, {
      lstat: (async (targetPath: Parameters<typeof lstat>[0]) => {
        if (resolve(String(targetPath)) === managedMediaDir) {
          return {
            isSymbolicLink: () => true,
            isDirectory: () => false,
            isFile: () => false,
          } as Awaited<ReturnType<typeof lstat>>
        }
        return lstat(targetPath)
      }) as typeof lstat,
    })
    expect(symlinkRejectRes.copiedFiles).toBe(0)
    expect(symlinkRejectRes.failures).toHaveLength(1)
    expect(symlinkRejectRes.failures[0]?.reason).toMatch(/symbolic link|junction/i)
    expect(existsSync(join(outsideTarget, 'music', 'battle.wav'))).toBe(false)

    // B) Destination realpath escapes containment even if isSymbolicLink() returned false
    const realpathEscapeRes = await collectCampaignMedia(escapedCampaign, undefined, {
      realpath: (async (targetPath: Parameters<typeof realpath>[0]) => {
        if (resolve(String(targetPath)) === managedMediaDir) {
          return outsideTarget
        }
        return realpath(targetPath)
      }) as typeof realpath,
    })
    expect(realpathEscapeRes.copiedFiles).toBe(0)
    expect(realpathEscapeRes.failures).toHaveLength(1)
    expect(realpathEscapeRes.failures[0]?.reason).toMatch(/escaped containment/i)

    // C) Existing-file reuse: a symlink planted inside managed media/ must be rejected, not skipped
    const managedMusicDir = join(managedMediaDir, 'music')
    await mkdir(managedMusicDir, { recursive: true })
    const sneakyManagedFile = resolve(join(managedMusicDir, 'sneaky.wav'))
    await writeFile(sneakyManagedFile, 'sneaky')

    const reuseCampaign = makeCampaign({
      id: 'camp-escaped',
      climates: [
        {
          id: 'c1',
          name: 'Sneaky',
          color: '#000',
          icon: 'Swords',
          order: 0,
          crossfadeDuration: 4,
          tracks: [
            {
              id: 't1',
              title: 'Sneaky',
              source: 'local',
              localFilePath: sneakyManagedFile,
              order: 0,
            },
          ],
        },
      ],
    })

    const reuseRes = await collectCampaignMedia(reuseCampaign, undefined, {
      lstat: (async (targetPath: Parameters<typeof lstat>[0]) => {
        if (resolve(String(targetPath)) === sneakyManagedFile) {
          return {
            isSymbolicLink: () => true,
            isDirectory: () => false,
            isFile: () => false,
          } as Awaited<ReturnType<typeof lstat>>
        }
        return lstat(targetPath)
      }) as typeof lstat,
    })
    expect(reuseRes.skippedFiles).toBe(0)
    expect(reuseRes.copiedFiles).toBe(0)
    expect(reuseRes.failures).toHaveLength(1)
    expect(reuseRes.failures[0]?.reason).toMatch(/symbolic link/i)

    // D) Concurrent EEXIST on exclusive open must retry next numbered name and NEVER delete the winner
    const raceCampaign = makeCampaign({
      id: 'camp-eexist-race',
      climates: [
        {
          id: 'c1',
          name: 'Race',
          color: '#000',
          icon: 'Swords',
          order: 0,
          crossfadeDuration: 4,
          tracks: [
            { id: 't1', title: 'Battle', source: 'local', localFilePath: realSong, order: 0 },
          ],
        },
      ],
    })
    const rmSpy = vi.fn(rm)
    let firstOpenSimulatedRace = true
    const raceRes = await collectCampaignMedia(raceCampaign, undefined, {
      rm: rmSpy as unknown as typeof rm,
      open: (async (
        targetPath: Parameters<typeof open>[0],
        flags: Parameters<typeof open>[1],
        mode: Parameters<typeof open>[2],
      ) => {
        if (firstOpenSimulatedRace) {
          firstOpenSimulatedRace = false
          const err: NodeJS.ErrnoException = new Error('EEXIST: file already exists')
          err.code = 'EEXIST'
          throw err
        }
        return open(targetPath, flags, mode)
      }) as typeof open,
    })
    expect(raceRes.copiedFiles).toBe(1)
    expect(raceRes.pathUpdates[0]?.collectedPath).toMatch(/battle-2\.wav$/)
    expect(rmSpy).not.toHaveBeenCalled()

    // D2) Containment failure AFTER exclusive file creation must NEVER call rm() on unverified destination
    const postOpenEscapeCampaign = makeCampaign({
      id: 'camp-post-open-escape',
      climates: [
        {
          id: 'c1',
          name: 'PostOpenEscape',
          color: '#000',
          icon: 'Swords',
          order: 0,
          crossfadeDuration: 4,
          tracks: [
            { id: 't1', title: 'Battle', source: 'local', localFilePath: realSong, order: 0 },
          ],
        },
      ],
    })
    const postOpenRmSpy = vi.fn(rm)
    const expectedEscapedDest = resolve(
      electronState.userData,
      'ambora-data',
      'campaigns',
      'camp-post-open-escape',
      'media',
      'music',
      'battle.wav',
    )
    const postOpenEscapeRes = await collectCampaignMedia(postOpenEscapeCampaign, undefined, {
      rm: postOpenRmSpy as unknown as typeof rm,
      realpath: (async (targetPath: Parameters<typeof realpath>[0]) => {
        if (resolve(String(targetPath)) === expectedEscapedDest) {
          return join(outsideTarget, 'battle.wav')
        }
        return realpath(targetPath)
      }) as typeof realpath,
    })
    expect(postOpenEscapeRes.copiedFiles).toBe(0)
    expect(postOpenEscapeRes.failures).toHaveLength(1)
    expect(postOpenEscapeRes.failures[0]?.reason).toMatch(/escaped managed media directory/i)
    expect(postOpenRmSpy).not.toHaveBeenCalled()

    // D3) Identity change before partial cleanup must skip rm() and report refusal safely
    const identitySwapCampaign = makeCampaign({
      id: 'camp-identity-swap',
      climates: [
        {
          id: 'c1',
          name: 'IdentitySwap',
          color: '#000',
          icon: 'Swords',
          order: 0,
          crossfadeDuration: 4,
          tracks: [
            { id: 't1', title: 'Battle', source: 'local', localFilePath: realSong, order: 0 },
          ],
        },
      ],
    })
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const swapRmSpy = vi.fn(rm)
    const swapDest = resolve(
      electronState.userData,
      'ambora-data',
      'campaigns',
      'camp-identity-swap',
      'media',
      'music',
      'battle.wav',
    )
    let destLstatCalls = 0
    try {
      const swapRes = await collectCampaignMedia(identitySwapCampaign, undefined, {
        rm: swapRmSpy as unknown as typeof rm,
        open: (async (
          targetPath: Parameters<typeof open>[0],
          flags: Parameters<typeof open>[1],
          mode: Parameters<typeof open>[2],
        ) => {
          const handle = await open(targetPath, flags, mode)
          return Object.assign(Object.create(Object.getPrototypeOf(handle)), handle, {
            stat: () => handle.stat(),
            close: () => handle.close(),
            createWriteStream: () => {
              const stream = handle.createWriteStream({ autoClose: true })
              process.nextTick(() => stream.destroy(new Error('Simulated mid-copy write failure')))
              return stream
            },
          })
        }) as typeof open,
        lstat: (async (targetPath: Parameters<typeof lstat>[0]) => {
          if (resolve(String(targetPath)) === swapDest) {
            destLstatCalls += 1
            const realStats = await lstat(targetPath)
            // Call 1 is availableDestination (ENOENT before open),
            // Call 2 is post-open verification (matches handle),
            // Call 3 is pre-cleanup revalidation — simulate a replaced file with a different ino.
            if (destLstatCalls >= 3) {
              return {
                isSymbolicLink: () => false,
                isFile: () => true,
                isDirectory: () => false,
                dev: realStats.dev,
                ino:
                  typeof realStats.ino === 'bigint'
                    ? realStats.ino + 999n
                    : Number(realStats.ino) + 999,
              } as Awaited<ReturnType<typeof lstat>>
            }
            return realStats
          }
          return lstat(targetPath)
        }) as typeof lstat,
      })
      expect(swapRes.copiedFiles).toBe(0)
      expect(swapRes.failures).toHaveLength(1)
      expect(swapRes.failures[0]?.reason).toMatch(/cleanup skipped/i)
      expect(swapRmSpy).not.toHaveBeenCalled()
    } finally {
      warnSpy.mockRestore()
    }

    // E) Real OS Windows junction / POSIX symlink check when permitted by host policy
    const realExternalDir = join(tempRoot, 'real-external-audio')
    const linkedExternalDir = join(tempRoot, 'linked-external-audio')
    await mkdir(realExternalDir, { recursive: true })
    await writeFile(join(realExternalDir, 'linked.wav'), 'linked-audio')

    const linkType = process.platform === 'win32' ? 'junction' : 'dir'
    let canCreateRealLinks = false
    try {
      await symlink(realExternalDir, linkedExternalDir, linkType)
      canCreateRealLinks = true
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code
      if (code !== 'EPERM' && code !== 'EACCES') throw err
    }

    if (canCreateRealLinks) {
      const sourceLinkCampaign = makeCampaign({
        id: 'camp-real-source-link',
        climates: [
          {
            id: 'c1',
            name: 'External Link',
            color: '#000',
            icon: 'Swords',
            order: 0,
            crossfadeDuration: 4,
            tracks: [
              {
                id: 't1',
                title: 'Linked',
                source: 'local',
                localFilePath: join(linkedExternalDir, 'linked.wav'),
                order: 0,
              },
            ],
          },
        ],
      })
      const sourceLinkRes = await collectCampaignMedia(sourceLinkCampaign)
      expect(sourceLinkRes.copiedFiles).toBe(1)
      expect(await readFile(sourceLinkRes.pathUpdates[0]!.collectedPath, 'utf8')).toBe(
        'linked-audio',
      )

      const realEscapedDir = join(
        electronState.userData,
        'ambora-data',
        'campaigns',
        'camp-real-junction',
      )
      await mkdir(realEscapedDir, { recursive: true })
      await symlink(outsideTarget, join(realEscapedDir, 'media'), linkType)
      const realJunctionRes = await collectCampaignMedia(
        makeCampaign({
          id: 'camp-real-junction',
          climates: [
            {
              id: 'c1',
              name: 'Junction Escape',
              color: '#000',
              icon: 'Swords',
              order: 0,
              crossfadeDuration: 4,
              tracks: [
                { id: 't1', title: 'Battle', source: 'local', localFilePath: realSong, order: 0 },
              ],
            },
          ],
        }),
      )
      expect(realJunctionRes.copiedFiles).toBe(0)
      expect(realJunctionRes.failures[0]?.reason).toMatch(/symbolic link|junction/i)
      expect(existsSync(join(outsideTarget, 'music', 'battle.wav'))).toBe(false)
    }
  })

  it('does not overwrite or delete pre-existing entries on destination collisions and rejects overlapping collects for the same campaign', async () => {
    const libraryDir = join(tempRoot, 'library')
    await mkdir(libraryDir, { recursive: true })
    const sourcePath = join(libraryDir, 'rain.wav')
    await writeFile(sourcePath, 'fresh-rain')

    // Pre-create a directory named rain.wav in destination music/ to verify it is
    // neither followed nor deleted, and copy allocates rain-2.wav cleanly.
    const musicDir = join(
      electronState.userData,
      'ambora-data',
      'campaigns',
      'camp-collide',
      'media',
      'music',
    )
    await mkdir(join(musicDir, 'rain.wav'), { recursive: true })

    const campaign = makeCampaign({
      id: 'camp-collide',
      climates: [
        {
          id: 'c1',
          name: 'Storm',
          color: '#000',
          icon: 'Swords',
          order: 0,
          crossfadeDuration: 4,
          tracks: [
            { id: 't1', title: 'Rain', source: 'local', localFilePath: sourcePath, order: 0 },
          ],
        },
      ],
    })

    const res = await collectCampaignMedia(campaign)
    expect(res.copiedFiles).toBe(1)
    expect(res.pathUpdates[0]?.collectedPath).toMatch(/rain-2\.wav$/)
    expect(existsSync(join(musicDir, 'rain.wav'))).toBe(true)

    // Overlapping Collect Media requests for the same campaign must reject cleanly.
    const bigSource = join(libraryDir, 'big.mp3')
    await writeFile(bigSource, Buffer.alloc(4 * 1024 * 1024))
    const overlapCampaign = makeCampaign({
      id: 'camp-overlap',
      climates: [
        {
          id: 'c1',
          name: 'Big',
          color: '#000',
          icon: 'Swords',
          order: 0,
          crossfadeDuration: 4,
          tracks: [{ id: 't1', title: 'Big', source: 'local', localFilePath: bigSource, order: 0 }],
        },
      ],
    })

    const firstRun = collectCampaignMedia(overlapCampaign)
    await expect(collectCampaignMedia(overlapCampaign)).rejects.toThrow(/already in progress/i)
    const firstRes = await firstRun
    expect(firstRes.copiedFiles).toBe(1)
    await rm(bigSource, { force: true })
  })
})

describe('4. YouTube metadata validation, canonical requests, and bounds', () => {
  it('parses all supported YouTube URL formats and rejects spoofed/malformed/credentialed URLs', () => {
    expect(parseYouTubeVideoId('https://www.youtube.com/watch?v=dQw4w9WgXcQ')).toBe('dQw4w9WgXcQ')
    expect(parseYouTubeVideoId('https://youtube.com/watch?feature=share&v=dQw4w9WgXcQ&t=30')).toBe(
      'dQw4w9WgXcQ',
    )
    expect(parseYouTubeVideoId('https://m.youtube.com/watch?v=dQw4w9WgXcQ')).toBe('dQw4w9WgXcQ')
    expect(parseYouTubeVideoId('https://music.youtube.com/watch?v=dQw4w9WgXcQ')).toBe('dQw4w9WgXcQ')
    expect(parseYouTubeVideoId('https://www.youtube.com/embed/dQw4w9WgXcQ')).toBe('dQw4w9WgXcQ')
    expect(parseYouTubeVideoId('https://www.youtube.com/shorts/dQw4w9WgXcQ')).toBe('dQw4w9WgXcQ')
    expect(parseYouTubeVideoId('https://www.youtube.com/live/dQw4w9WgXcQ')).toBe('dQw4w9WgXcQ')
    expect(parseYouTubeVideoId('https://youtu.be/dQw4w9WgXcQ?si=abc')).toBe('dQw4w9WgXcQ')
    expect(buildCanonicalYouTubeWatchUrl('dQw4w9WgXcQ')).toBe(
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    )

    for (const invalid of [
      null,
      undefined,
      '',
      'not a url',
      'https://evil.com/youtube.com/watch?v=dQw4w9WgXcQ',
      'https://youtube.com.evil.com/watch?v=dQw4w9WgXcQ',
      'https://notyoutu.be/dQw4w9WgXcQ',
      'https://user:pass@www.youtube.com/watch?v=dQw4w9WgXcQ',
      'https://www.youtube.com:8443/watch?v=dQw4w9WgXcQ',
      'javascript:https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      'file:///youtube.com/watch?v=dQw4w9WgXcQ',
      'https://www.youtube.com/watch?v=short',
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ&v=other123456',
      `https://www.youtube.com/watch?v=dQw4w9WgXcQ&pad=${'a'.repeat(3000)}`,
    ]) {
      expect(parseYouTubeVideoId(invalid)).toBeNull()
    }
  })

  it('never issues an external request for invalid URLs and constructs a canonical oEmbed URL for valid inputs', async () => {
    const mockFetch = vi.fn()

    expect(
      await fetchYouTubeTitle('https://evil.com/youtube.com/watch?v=dQw4w9WgXcQ', {
        fetchFn: mockFetch,
      }),
    ).toBeNull()
    expect(mockFetch).not.toHaveBeenCalled()

    mockFetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ title: '  Tavern Ambience  ' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    )

    const title = await fetchYouTubeTitle('https://youtu.be/dQw4w9WgXcQ?si=trackme&t=12', {
      fetchFn: mockFetch,
    })
    expect(title).toBe('Tavern Ambience')
    expect(mockFetch).toHaveBeenCalledOnce()
    expect(mockFetch.mock.calls[0]?.[0]).toBe(
      'https://www.youtube.com/oembed?url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3DdQw4w9WgXcQ&format=json',
    )
    expect(mockFetch.mock.calls[0]?.[1]).toMatchObject({
      method: 'GET',
      redirect: 'error',
      bypassCustomProtocolHandlers: true,
    })
  })

  it('returns null on HTTP errors, redirects, oversized responses, bad titles, and timeouts', async () => {
    // Non-200
    expect(
      await fetchYouTubeTitle('https://youtu.be/dQw4w9WgXcQ', {
        fetchFn: vi.fn().mockResolvedValue(new Response('not found', { status: 404 })),
      }),
    ).toBeNull()

    // Redirect failure
    expect(
      await fetchYouTubeTitle('https://youtu.be/dQw4w9WgXcQ', {
        fetchFn: vi.fn().mockRejectedValue(new TypeError('redirect mode is error')),
      }),
    ).toBeNull()

    // Oversized body
    expect(
      await fetchYouTubeTitle('https://youtu.be/dQw4w9WgXcQ', {
        maxBytes: 128,
        fetchFn: vi
          .fn()
          .mockResolvedValue(
            new Response(JSON.stringify({ title: 'a'.repeat(400) }), { status: 200 }),
          ),
      }),
    ).toBeNull()

    // Control characters / empty title
    expect(
      await fetchYouTubeTitle('https://youtu.be/dQw4w9WgXcQ', {
        fetchFn: vi
          .fn()
          .mockResolvedValue(
            new Response(JSON.stringify({ title: 'bad\x00title' }), { status: 200 }),
          ),
      }),
    ).toBeNull()

    // Timeout aborts in-flight fetch cleanly
    vi.useFakeTimers()
    try {
      const slowFetch = vi.fn(
        (_url: string, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              reject(new DOMException('Aborted', 'AbortError'))
            })
          }),
      )
      const promise = fetchYouTubeTitle('https://youtu.be/dQw4w9WgXcQ', {
        fetchFn: slowFetch,
        timeoutMs: 100,
      })
      await vi.advanceTimersByTimeAsync(120)
      expect(await promise).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('5. Remote state IPC validation & safe serialization', () => {
  let warnSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    warnSpy.mockRestore()
  })

  it('validates all four RemoteStateMessage types and strips unexpected fields', () => {
    const fullState = makeValidRemoteFullState()
    const pollutedTrack = {
      id: 'tr-1',
      title: 'Hearth',
      order: 0,
      localFilePath: 'C:\\secret\\path.mp3',
    }
    const pollutedState = {
      ...fullState,
      campaigns: [
        {
          ...fullState.campaigns[0],
          climates: [
            {
              ...fullState.campaigns[0].climates[0],
              tracks: [pollutedTrack],
            },
          ],
        },
      ],
    }

    const res = validateRemoteFullState(pollutedState)
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.serializedJson).not.toContain('localFilePath')
      expect(res.serializedJson).not.toContain('secret')
    }

    expect(
      validateRemoteStateMessage({ type: 'playback-update', payload: fullState.playback }).ok,
    ).toBe(true)
    expect(
      validateRemoteStateMessage({
        type: 'campaigns-update',
        payload: { campaigns: fullState.campaigns },
      }).ok,
    ).toBe(true)
    expect(
      validateRemoteStateMessage({
        type: 'soundboard-activity',
        payload: {
          soundId: 'sfx-1',
          playing: true,
          voiceCount: 1,
          startedAtMs: 123,
          durationMs: 500,
        },
      }).ok,
    ).toBe(true)

    expect(validateRemoteBroadcastFlag(undefined)).toBe(false)
    expect(validateRemoteBroadcastFlag(true)).toBe(true)
    expect(validateRemoteBroadcastFlag(false)).toBe(false)
    expect(validateRemoteBroadcastFlag('true')).toBeNull()
    expect(validateRemoteBroadcastFlag(1)).toBeNull()
  })

  it('rejects malformed, non-serializable, oversized messages without crashing or corrupting cached state', () => {
    const goodState = makeValidRemoteFullState()
    expect(updateCachedState(goodState)).toBe(true)
    expect(getCachedState()).toEqual(goodState)

    // Unknown type
    expect(
      broadcastToClients({ type: 'evil-type', payload: {} } as unknown as RemoteStateMessage),
    ).toBe(false)

    // Circular reference & BigInt & NaN
    const circular: Record<string, unknown> = { type: 'playback-update', payload: {} }
    ;(circular.payload as Record<string, unknown>).self = circular
    expect(broadcastToClients(circular as unknown as RemoteStateMessage)).toBe(false)

    const withBigInt = {
      ...goodState,
      playback: { ...goodState.playback, volume: BigInt(50) as unknown as number },
    }
    expect(updateCachedState(withBigInt)).toBe(false)

    const withNaN = {
      ...goodState,
      playback: { ...goodState.playback, volume: Number.NaN },
    }
    expect(updateCachedState(withNaN)).toBe(false)

    const withBadMixerVolume = {
      ...goodState,
      playback: { ...goodState.playback, musicVolume: Number.POSITIVE_INFINITY },
    }
    expect(updateCachedState(withBadMixerVolume)).toBe(false)

    // Prototype pollution key in ambientRuntime
    const protoAttack = {
      ...goodState,
      playback: {
        ...goodState.playback,
        ambientRuntime: JSON.parse('{"__proto__":{"enabled":true,"volume":50}}'),
      },
    }
    expect(validateRemoteFullState(protoAttack).ok).toBe(false)

    // Oversized payload
    expect(validateRemoteFullState(goodState, 32).ok).toBe(false)
    expect(MAX_REMOTE_STATE_BYTES).toBe(4 * 1024 * 1024)

    // Previously valid cached state remains completely intact!
    expect(getCachedState()).toEqual(goodState)
  })
})
