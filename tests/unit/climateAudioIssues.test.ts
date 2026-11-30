import { describe, expect, it } from 'vitest'
import { climateAudioIssues } from '../../src/renderer/src/lib/climateAudioIssues'
import type { Climate } from '../../src/shared/types'

const climate: Climate = {
  id: 'climate-1',
  name: 'Ruins',
  color: '#7B93F5',
  icon: 'Castle',
  tracks: [{ id: 'track-missing', title: 'Missing', source: 'local', order: 0 }],
  ambientLayers: [
    {
      id: 'layer-1',
      name: 'Wind',
      mode: 'loop',
      enabled: true,
      volume: 50,
      clips: [{ id: 'clip-missing', title: 'Missing', localFilePath: '/gone.wav', order: 0 }],
      clipOrder: 'shuffle',
      minDelaySec: 5,
      maxDelaySec: 10,
      order: 0,
    },
  ],
  order: 0,
  crossfadeDuration: 4,
}

describe('climateAudioIssues', () => {
  it('counts unavailable music tracks and ambient clips', () => {
    const issues = climateAudioIssues(climate, {
      'clip-missing': { source: 'probe', reason: 'File not found' },
    })

    expect(issues).toMatchObject({ trackCount: 1, clipCount: 1, total: 2 })
    expect(issues.summary).toContain('1 unplayable track')
    expect(issues.summary).toContain('1 missing or unplayable ambient clip')
  })

  it('returns zero issues for healthy local and YouTube assets', () => {
    const healthy: Climate = {
      ...climate,
      tracks: [
        {
          id: 'track-local',
          title: 'Local',
          source: 'local',
          localFilePath: '/music/ruins.mp3',
          order: 0,
        },
        {
          id: 'track-yt',
          title: 'YouTube',
          source: 'youtube',
          youtubeVideoId: 'dQw4w9WgXcQ',
          order: 1,
        },
      ],
      ambientLayers: [
        {
          ...climate.ambientLayers![0],
          clips: [{ id: 'clip-ok', title: 'Wind', localFilePath: '/ambient/wind.wav', order: 0 }],
        },
      ],
    }

    expect(climateAudioIssues(healthy, {})).toEqual({
      trackCount: 0,
      clipCount: 0,
      total: 0,
      summary: '',
    })
  })

  it('counts empty-path clips once even when also flagged in diagnostics and pluralizes summaries', () => {
    const broken: Climate = {
      ...climate,
      tracks: [
        { id: 'track-1', title: 'Missing 1', source: 'local', localFilePath: '   ', order: 0 },
        { id: 'track-2', title: 'Missing 2', source: 'local', localFilePath: '/a.mp3', order: 1 },
      ],
      ambientLayers: [
        {
          ...climate.ambientLayers![0],
          clips: [
            { id: 'clip-1', title: 'Blank', localFilePath: '', order: 0 },
            { id: 'clip-2', title: 'Broken', localFilePath: '/b.wav', order: 1 },
          ],
        },
      ],
    }

    const issues = climateAudioIssues(broken, {
      'track-2': { source: 'probe', reason: 'File not found' },
      'clip-1': { source: 'probe', reason: 'No audio file' },
      'clip-2': { source: 'playback', reason: 'Decode failed' },
    })

    expect(issues).toEqual({
      trackCount: 2,
      clipCount: 2,
      total: 4,
      summary: '2 unplayable tracks · 2 missing or unplayable ambient clips',
    })
  })
})
