import type { Campaign } from '@/lib/types'

/**
 * Active-campaign search index, matching, grouping, and keyboard shortcut helpers.
 * Selectively adapted from Elettrico's campaign search contribution
 * (`elettrico/feature/general-controls-and-mixer`, commit `d957bda`).
 */

export type CampaignSearchResultKind =
  | 'Climate'
  | 'Track'
  | 'Ambient layer'
  | 'Ambient clip'
  | 'Ambience preset'
  | 'Soundboard'

export type ClimateSearchTab = 'music' | 'ambient'

export type CampaignSearchNavigationTarget =
  | {
      type: 'climate'
      climateId: string
      tab: ClimateSearchTab
      trackId?: string
      layerId?: string
      clipId?: string
      presetId?: string
    }
  | {
      type: 'soundboard'
      soundId: string
    }

export interface ClimateNavigationRequest {
  requestId: number
  climateId: string
  tab: ClimateSearchTab
  trackId?: string
  layerId?: string
  clipId?: string
  presetId?: string
}

export interface SoundboardNavigationRequest {
  requestId: number
  soundId: string
}

export interface CampaignSearchResult {
  id: string
  kind: CampaignSearchResultKind
  title: string
  detail?: string
  fullPath?: string
  target: CampaignSearchNavigationTarget
  searchableText: string
}

export interface CampaignSearchGroup {
  kind: CampaignSearchResultKind
  results: CampaignSearchResult[]
}

export interface CampaignSearchResponse {
  results: CampaignSearchResult[]
  totalMatches: number
  truncated: boolean
}

export interface SearchShortcutEventLike {
  key: string
  ctrlKey: boolean
  metaKey: boolean
  altKey: boolean
  shiftKey: boolean
}

export const MIN_SEARCH_QUERY_LENGTH = 3
export const MAX_SEARCH_RESULTS = 40

export const CAMPAIGN_SEARCH_RESULT_KINDS: CampaignSearchResultKind[] = [
  'Climate',
  'Track',
  'Ambient layer',
  'Ambient clip',
  'Ambience preset',
  'Soundboard',
]

function compactLocalFileLabel(filePath: string | undefined): string | undefined {
  if (!filePath) return undefined
  const parts = filePath.split(/[\\/]+/).filter(Boolean)
  if (parts.length === 0) return undefined
  const name = parts[parts.length - 1]
  if (parts.length === 1) return name
  const parent = parts[parts.length - 2]
  if (/^[a-zA-Z]:$/.test(parent)) return name
  return `${parent}/${name}`
}

function climateSummaryDetail(trackCount: number, layerCount: number, presetCount: number): string {
  const parts: string[] = [
    `${String(trackCount)} track${trackCount === 1 ? '' : 's'}`,
    `${String(layerCount)} ambient layer${layerCount === 1 ? '' : 's'}`,
  ]
  if (presetCount > 0) {
    parts.push(`${String(presetCount)} preset${presetCount === 1 ? '' : 's'}`)
  }
  return parts.join(' · ')
}

/**
 * Creates a flat, searchable index scoped strictly to one campaign.
 * Filesystem paths are included so local filenames and folders remain
 * searchable and identically named assets can be distinguished in context.
 */
export function indexCampaignSearch(campaign: Campaign): CampaignSearchResult[] {
  const results: CampaignSearchResult[] = []

  for (const climate of campaign.climates) {
    const layers = climate.ambientLayers ?? []
    const presets = climate.ambientPresets ?? []

    results.push({
      id: `climate:${climate.id}`,
      kind: 'Climate',
      title: climate.name,
      detail: climateSummaryDetail(climate.tracks.length, layers.length, presets.length),
      target: {
        type: 'climate',
        climateId: climate.id,
        tab: 'music',
      },
      searchableText: climate.name,
    })

    for (const track of climate.tracks) {
      const sourceLabel =
        track.source === 'youtube'
          ? 'YouTube'
          : (compactLocalFileLabel(track.localFilePath) ?? 'Local file')

      results.push({
        id: `track:${climate.id}:${track.id}`,
        kind: 'Track',
        title: track.title,
        detail: `${climate.name} · ${sourceLabel}`,
        fullPath: track.localFilePath,
        target: {
          type: 'climate',
          climateId: climate.id,
          tab: 'music',
          trackId: track.id,
        },
        searchableText: [track.title, track.localFilePath, track.youtubeUrl, track.youtubeVideoId]
          .filter(Boolean)
          .join(' '),
      })
    }

    for (const layer of layers) {
      results.push({
        id: `ambient-layer:${climate.id}:${layer.id}`,
        kind: 'Ambient layer',
        title: layer.name,
        detail: climate.name,
        target: {
          type: 'climate',
          climateId: climate.id,
          tab: 'ambient',
          layerId: layer.id,
        },
        searchableText: layer.name,
      })

      for (const clip of layer.clips) {
        results.push({
          id: `ambient-clip:${climate.id}:${layer.id}:${clip.id}`,
          kind: 'Ambient clip',
          title: clip.title,
          detail: `${climate.name} · ${layer.name} · ${compactLocalFileLabel(clip.localFilePath) ?? 'Local file'}`,
          fullPath: clip.localFilePath,
          target: {
            type: 'climate',
            climateId: climate.id,
            tab: 'ambient',
            layerId: layer.id,
            clipId: clip.id,
          },
          searchableText: [clip.title, clip.localFilePath].filter(Boolean).join(' '),
        })
      }
    }

    for (const preset of presets) {
      results.push({
        id: `ambient-preset:${climate.id}:${preset.id}`,
        kind: 'Ambience preset',
        title: preset.name,
        detail: climate.name,
        target: {
          type: 'climate',
          climateId: climate.id,
          tab: 'ambient',
          presetId: preset.id,
        },
        searchableText: preset.name,
      })
    }
  }

  for (const sound of campaign.soundboard ?? []) {
    const fileLabel = compactLocalFileLabel(sound.localFilePath) ?? 'Local file'
    const detailParts = [
      sound.shortcutKey ? `Key ${sound.shortcutKey.toLocaleUpperCase()}` : null,
      fileLabel,
    ].filter(Boolean)

    results.push({
      id: `soundboard:${sound.id}`,
      kind: 'Soundboard',
      title: sound.name,
      detail: detailParts.join(' · '),
      fullPath: sound.localFilePath,
      target: {
        type: 'soundboard',
        soundId: sound.id,
      },
      searchableText: [sound.name, sound.localFilePath].filter(Boolean).join(' '),
    })
  }

  return results
}

export function searchCampaign(campaign: Campaign, query: string): CampaignSearchResult[] {
  const normalizedQuery = query.trim().toLocaleLowerCase()
  if (normalizedQuery.length < MIN_SEARCH_QUERY_LENGTH) return []
  const terms = normalizedQuery.split(/\s+/).filter(Boolean)
  if (terms.length === 0) return []

  return indexCampaignSearch(campaign)
    .filter((result) => {
      const haystack = result.searchableText.toLocaleLowerCase()
      return terms.every((term) => haystack.includes(term))
    })
    .sort((left, right) => {
      const kindDifference =
        CAMPAIGN_SEARCH_RESULT_KINDS.indexOf(left.kind) -
        CAMPAIGN_SEARCH_RESULT_KINDS.indexOf(right.kind)
      if (kindDifference !== 0) return kindDifference
      const titleDifference = left.title.localeCompare(right.title, undefined, {
        sensitivity: 'base',
      })
      if (titleDifference !== 0) return titleDifference
      return (left.detail ?? '').localeCompare(right.detail ?? '', undefined, {
        sensitivity: 'base',
      })
    })
}

export function searchCampaignBounded(
  campaign: Campaign,
  query: string,
  limit = MAX_SEARCH_RESULTS,
): CampaignSearchResponse {
  const allMatches = searchCampaign(campaign, query)
  const boundedLimit = Math.max(0, limit)
  const results = allMatches.slice(0, boundedLimit)
  return {
    results,
    totalMatches: allMatches.length,
    truncated: allMatches.length > results.length,
  }
}

export function groupCampaignSearchResults(results: CampaignSearchResult[]): CampaignSearchGroup[] {
  return CAMPAIGN_SEARCH_RESULT_KINDS.map((kind) => ({
    kind,
    results: results.filter((result) => result.kind === kind),
  })).filter((group) => group.results.length > 0)
}

/** Matches Ctrl+F (Windows/Linux) or Cmd+F (macOS) without Alt or Shift. */
export function isCampaignSearchShortcut(event: SearchShortcutEventLike): boolean {
  return (
    (event.ctrlKey || event.metaKey) &&
    !event.altKey &&
    !event.shiftKey &&
    event.key.toLocaleLowerCase() === 'f'
  )
}

/**
 * First Escape clears a non-empty query while keeping search focused; pressing
 * Escape on an empty query closes the search panel.
 */
export function resolveCampaignSearchEscape(query: string): 'clear' | 'close' {
  return query.length > 0 ? 'clear' : 'close'
}

export function createNavigationRequest(
  requestId: number,
  result: CampaignSearchResult,
):
  | { kind: 'climate'; request: ClimateNavigationRequest }
  | { kind: 'soundboard'; request: SoundboardNavigationRequest } {
  if (result.target.type === 'soundboard') {
    return {
      kind: 'soundboard',
      request: {
        requestId,
        soundId: result.target.soundId,
      },
    }
  }
  return {
    kind: 'climate',
    request: {
      requestId,
      climateId: result.target.climateId,
      tab: result.target.tab,
      trackId: result.target.trackId,
      layerId: result.target.layerId,
      clipId: result.target.clipId,
      presetId: result.target.presetId,
    },
  }
}
