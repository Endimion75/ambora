import { describe, expect, it } from 'vitest'
import {
  CAMPAIGN_SEARCH_RESULT_KINDS,
  MAX_SEARCH_RESULTS,
  MIN_SEARCH_QUERY_LENGTH,
  createNavigationRequest,
  groupCampaignSearchResults,
  isCampaignSearchShortcut,
  resolveCampaignSearchEscape,
  searchCampaign,
  searchCampaignBounded,
} from '../../src/renderer/src/lib/campaignSearch'
import { shouldSuppressSoundboardShortcut } from '../../src/renderer/src/lib/soundboardShortcuts'
import type { Campaign } from '../../src/shared/types'

const campaignA: Campaign = {
  id: 'campaign-1',
  name: 'The Whispering Mine',
  description: 'A cold underground investigation',
  createdAt: '2026-10-05T00:00:00.000Z',
  updatedAt: '2026-10-05T00:00:00.000Z',
  climates: [
    {
      id: 'climate-1',
      name: 'Flooded tunnel',
      color: '#7B93F5',
      icon: 'waves',
      order: 0,
      crossfadeDuration: 3,
      tracks: [
        {
          id: 'track-0',
          title: 'Abyssal rattling',
          source: 'local',
          localFilePath: 'D:\\Audio\\Mine\\rattling.ogg',
          order: 0,
        },
        {
          id: 'track-1',
          title: 'Distant machinery',
          source: 'local',
          localFilePath: '/audio/mine/water-pump.ogg',
          order: 1,
        },
        {
          id: 'track-dup-1',
          title: 'Tension',
          source: 'local',
          localFilePath: 'D:\\Audio\\Tunnel\\tension.mp3',
          order: 2,
        },
      ],
      ambientLayers: [
        {
          id: 'layer-1',
          name: 'Water drips',
          mode: 'random',
          enabled: true,
          volume: 70,
          clips: [
            {
              id: 'clip-1',
              title: 'Metallic drip',
              localFilePath: '/audio/mine/metal-drip.wav',
              order: 0,
            },
            {
              id: 'clip-dup-1',
              title: 'Echo',
              localFilePath: 'D:\\Audio\\Tunnel\\echo.wav',
              order: 1,
            },
          ],
          clipOrder: 'random',
          minDelaySec: 2,
          maxDelaySec: 5,
          order: 0,
        },
      ],
      ambientPresets: [
        {
          id: 'preset-1',
          name: 'Storm surge',
          layers: {},
        },
      ],
    },
    {
      id: 'climate-2',
      name: 'Ancient vault',
      color: '#F59E0B',
      icon: 'castle',
      order: 1,
      crossfadeDuration: 3,
      tracks: [
        {
          id: 'track-dup-2',
          title: 'Tension',
          source: 'local',
          localFilePath: 'D:\\Audio\\Vault\\tension.mp3',
          order: 0,
        },
      ],
      ambientLayers: [
        {
          id: 'layer-2',
          name: 'Stone hall',
          mode: 'loop',
          enabled: true,
          volume: 60,
          clips: [
            {
              id: 'clip-dup-2',
              title: 'Echo',
              localFilePath: 'D:\\Audio\\Vault\\echo.wav',
              order: 0,
            },
          ],
          clipOrder: 'sequential',
          minDelaySec: 5,
          maxDelaySec: 10,
          order: 0,
        },
      ],
      ambientPresets: [
        {
          id: 'preset-2',
          name: 'Awakened guardian',
          layers: {},
        },
      ],
    },
  ],
  soundboard: [
    {
      id: 'sound-1',
      name: 'Cave collapse',
      localFilePath: '/audio/fx/collapse.wav',
      volume: 100,
      shortcutKey: 'c',
      playbackMode: 'restart',
      order: 0,
    },
  ],
}

describe('F10 — Active campaign search', () => {
  it('matches climates, tracks, ambient layers, ambient clips, ambience presets, soundboard sounds, and local paths', () => {
    expect(searchCampaign(campaignA, 'tunnel')[0]).toMatchObject({
      kind: 'Climate',
      title: 'Flooded tunnel',
      target: { type: 'climate', climateId: 'climate-1', tab: 'music' },
    })
    expect(searchCampaign(campaignA, 'machinery')[0]).toMatchObject({
      kind: 'Track',
      title: 'Distant machinery',
      target: { type: 'climate', climateId: 'climate-1', tab: 'music', trackId: 'track-1' },
    })
    expect(searchCampaign(campaignA, 'drips')[0]).toMatchObject({
      kind: 'Ambient layer',
      title: 'Water drips',
      target: { type: 'climate', climateId: 'climate-1', tab: 'ambient', layerId: 'layer-1' },
    })
    expect(searchCampaign(campaignA, 'metallic')[0]).toMatchObject({
      kind: 'Ambient clip',
      title: 'Metallic drip',
      target: {
        type: 'climate',
        climateId: 'climate-1',
        tab: 'ambient',
        layerId: 'layer-1',
        clipId: 'clip-1',
      },
    })
    expect(searchCampaign(campaignA, 'storm')[0]).toMatchObject({
      kind: 'Ambience preset',
      title: 'Storm surge',
      detail: 'Flooded tunnel',
      target: {
        type: 'climate',
        climateId: 'climate-1',
        tab: 'ambient',
        presetId: 'preset-1',
      },
    })
    expect(searchCampaign(campaignA, 'collapse')[0]).toMatchObject({
      kind: 'Soundboard',
      title: 'Cave collapse',
      detail: 'Key C · fx/collapse.wav',
      target: { type: 'soundboard', soundId: 'sound-1' },
    })
    // Local filename / path matching (Windows & POSIX)
    expect(searchCampaign(campaignA, 'water-pump.ogg')[0]).toMatchObject({
      kind: 'Track',
      title: 'Distant machinery',
    })
    expect(searchCampaign(campaignA, 'Mine rattling')[0]).toMatchObject({
      kind: 'Track',
      title: 'Abyssal rattling',
    })
  })

  it('is case-insensitive, supports multiple search terms, and enforces minimum query length of 3', () => {
    expect(MIN_SEARCH_QUERY_LENGTH).toBe(3)
    expect(searchCampaign(campaignA, '')).toEqual([])
    expect(searchCampaign(campaignA, 'mi')).toEqual([])
    expect(searchCampaign(campaignA, '   mi   ')).toEqual([])

    expect(searchCampaign(campaignA, 'WATER PUMP')[0]).toMatchObject({
      kind: 'Track',
      title: 'Distant machinery',
    })
    expect(searchCampaign(campaignA, 'GUARDIAN AWAKENED')[0]).toMatchObject({
      kind: 'Ambience preset',
      title: 'Awakened guardian',
    })
    // All terms must match the same item
    expect(searchCampaign(campaignA, 'mine collapse')).toEqual([])
  })

  it('provides disambiguating context for identically named assets across climates and layers', () => {
    const tracks = searchCampaign(campaignA, 'tension')
    expect(tracks).toHaveLength(2)
    expect(tracks.map((item) => item.detail)).toEqual([
      'Ancient vault · Vault/tension.mp3',
      'Flooded tunnel · Tunnel/tension.mp3',
    ])

    const clips = searchCampaign(campaignA, 'echo')
    expect(clips).toHaveLength(2)
    expect(clips.map((item) => item.detail)).toEqual([
      'Ancient vault · Stone hall · Vault/echo.wav',
      'Flooded tunnel · Water drips · Tunnel/echo.wav',
    ])
  })

  it('groups results in category order and bounds large result sets', () => {
    const matches = searchCampaign(campaignA, 'audio')
    const grouped = groupCampaignSearchResults(matches)
    expect(grouped.map((g) => g.kind)).toEqual(['Track', 'Ambient clip', 'Soundboard'])

    // Verify bounded truncation against a campaign with > MAX_SEARCH_RESULTS tracks
    const largeCampaign: Campaign = {
      ...campaignA,
      climates: [
        {
          ...campaignA.climates[0],
          tracks: Array.from({ length: MAX_SEARCH_RESULTS + 12 }, (_, index) => ({
            id: `bulk-track-${String(index)}`,
            title: `Dungeon Theme ${String(index).padStart(2, '0')}`,
            source: 'local' as const,
            localFilePath: `D:\\Audio\\dungeon-${String(index)}.mp3`,
            order: index,
          })),
          ambientLayers: [],
          ambientPresets: [],
        },
      ],
      soundboard: [],
    }
    const bounded = searchCampaignBounded(largeCampaign, 'dungeon')
    expect(bounded.results).toHaveLength(MAX_SEARCH_RESULTS)
    expect(bounded.totalMatches).toBe(MAX_SEARCH_RESULTS + 12)
    expect(bounded.truncated).toBe(true)
    expect(CAMPAIGN_SEARCH_RESULT_KINDS).toEqual([
      'Climate',
      'Track',
      'Ambient layer',
      'Ambient clip',
      'Ambience preset',
      'Soundboard',
    ])
  })

  it('maps each result kind to the right climate tab or soundboard navigation target without mutating state', () => {
    const snapshot = structuredClone(campaignA)

    const climateMatch = searchCampaign(campaignA, 'Flooded')[0]
    expect(createNavigationRequest(1, climateMatch)).toEqual({
      kind: 'climate',
      request: {
        requestId: 1,
        climateId: 'climate-1',
        tab: 'music',
        trackId: undefined,
        layerId: undefined,
        clipId: undefined,
        presetId: undefined,
      },
    })

    const trackMatch = searchCampaign(campaignA, 'Abyssal')[0]
    expect(createNavigationRequest(2, trackMatch)).toEqual({
      kind: 'climate',
      request: {
        requestId: 2,
        climateId: 'climate-1',
        tab: 'music',
        trackId: 'track-0',
        layerId: undefined,
        clipId: undefined,
        presetId: undefined,
      },
    })

    const layerMatch = searchCampaign(campaignA, 'Water drips')[0]
    expect(createNavigationRequest(3, layerMatch)).toEqual({
      kind: 'climate',
      request: {
        requestId: 3,
        climateId: 'climate-1',
        tab: 'ambient',
        trackId: undefined,
        layerId: 'layer-1',
        clipId: undefined,
        presetId: undefined,
      },
    })

    const clipMatch = searchCampaign(campaignA, 'Metallic drip')[0]
    expect(createNavigationRequest(4, clipMatch)).toEqual({
      kind: 'climate',
      request: {
        requestId: 4,
        climateId: 'climate-1',
        tab: 'ambient',
        trackId: undefined,
        layerId: 'layer-1',
        clipId: 'clip-1',
        presetId: undefined,
      },
    })

    const presetMatch = searchCampaign(campaignA, 'Storm surge')[0]
    expect(createNavigationRequest(5, presetMatch)).toEqual({
      kind: 'climate',
      request: {
        requestId: 5,
        climateId: 'climate-1',
        tab: 'ambient',
        trackId: undefined,
        layerId: undefined,
        clipId: undefined,
        presetId: 'preset-1',
      },
    })

    const soundMatch = searchCampaign(campaignA, 'Cave collapse')[0]
    expect(createNavigationRequest(6, soundMatch)).toEqual({
      kind: 'soundboard',
      request: {
        requestId: 6,
        soundId: 'sound-1',
      },
    })

    expect(campaignA).toEqual(snapshot)
  })

  it('handles Ctrl+F / Cmd+F, Escape clearing/closing, and protects soundboard shortcuts while searching or in dialogs', () => {
    expect(
      isCampaignSearchShortcut({
        key: 'f',
        ctrlKey: true,
        metaKey: false,
        altKey: false,
        shiftKey: false,
      }),
    ).toBe(true)
    expect(
      isCampaignSearchShortcut({
        key: 'F',
        ctrlKey: false,
        metaKey: true,
        altKey: false,
        shiftKey: false,
      }),
    ).toBe(true)
    expect(
      isCampaignSearchShortcut({
        key: 'f',
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
      }),
    ).toBe(false)
    expect(
      isCampaignSearchShortcut({
        key: 'f',
        ctrlKey: true,
        metaKey: false,
        altKey: false,
        shiftKey: true,
      }),
    ).toBe(false)
    expect(
      isCampaignSearchShortcut({
        key: 'f',
        ctrlKey: true,
        metaKey: false,
        altKey: true,
        shiftKey: false,
      }),
    ).toBe(false)

    expect(resolveCampaignSearchEscape('rain')).toBe('clear')
    expect(resolveCampaignSearchEscape('')).toBe('close')

    // Soundboard shortcut suppression while typing or navigating search / dialogs
    expect(shouldSuppressSoundboardShortcut({ tagName: 'INPUT', type: 'text' })).toBe(true)
    expect(shouldSuppressSoundboardShortcut({ tagName: 'INPUT', type: 'search' })).toBe(true)
    expect(shouldSuppressSoundboardShortcut({ tagName: 'TEXTAREA' })).toBe(true)
    expect(shouldSuppressSoundboardShortcut({ tagName: 'SELECT' })).toBe(true)
    expect(shouldSuppressSoundboardShortcut({ tagName: 'DIV', isContentEditable: true })).toBe(true)
    expect(
      shouldSuppressSoundboardShortcut({
        tagName: 'BUTTON',
        closest: (selector: string) => (selector === '[data-campaign-search]' ? {} : null),
      }),
    ).toBe(true)
    expect(
      shouldSuppressSoundboardShortcut({
        tagName: 'BUTTON',
        closest: (selector: string) => (selector.includes('[role="alertdialog"]') ? {} : null),
      }),
    ).toBe(true)

    // Non-editable elements outside search/dialogs still allow soundboard shortcuts
    expect(
      shouldSuppressSoundboardShortcut({
        tagName: 'BODY',
        closest: () => null,
      }),
    ).toBe(false)
    expect(
      shouldSuppressSoundboardShortcut({
        tagName: 'INPUT',
        type: 'checkbox',
        closest: () => null,
      }),
    ).toBe(false)
  })
})
