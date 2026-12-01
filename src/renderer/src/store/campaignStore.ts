import { create } from 'zustand'
import { toast } from 'sonner'
import type {
  AmbientClip,
  AmbientLayer,
  AmbientLayerPresetSettings,
  AmbientPreset,
  Campaign,
  CollectCampaignMediaOptions,
  CollectCampaignMediaResult,
  CollectMediaProgress,
  Climate,
  LoadCampaignsResult,
  SoundboardSound,
  Track,
} from '@/lib/types'
import { DEFAULTS, CLIMATE_COLORS, CLIMATE_ICONS, AMBIENT_DEFAULTS } from '@/lib/constants'
import { AmbientEngine } from '@/audio/AmbientEngine'
import { clampPitchVariation } from '@/audio/playbackVariation'
import { useAmbientPresetStore } from '@/store/ambientPresetStore'
import { useDiagnosticsStore } from '@/store/diagnosticsStore'
import {
  CAMPAIGN_LIMITS,
  validateCampaignsForPersistence,
} from '../../../shared/campaignValidation'
import { applyCampaignMediaRelocation } from '../../../shared/mediaRelocation'
import {
  extractLayerPresetSettings,
  mergeLayerPresetSettings,
  validateAmbientPresetName,
} from '../../../shared/ambientPresets'
import {
  SOUNDBOARD_DUCKING_DEFAULTS,
  clampDuckFadeSec,
  clampDuckLevel,
} from '../../../shared/soundboardDucking'

export type SaveAmbientPresetResult =
  | { ok: true; preset: AmbientPreset; updated: boolean }
  | { ok: false; error: string; existingPreset?: AmbientPreset }

interface CampaignStore {
  campaigns: Campaign[]
  activeCampaignId: string | null
  isLoaded: boolean

  // Init
  loadCampaigns: () => Promise<LoadCampaignsResult>

  // Campaign CRUD
  importCampaign: (campaign: Campaign) => Promise<{ ok: boolean; error?: string }>
  createCampaign: (name: string, description?: string) => Campaign
  updateCampaign: (id: string, updates: Partial<Pick<Campaign, 'name' | 'description'>>) => void
  deleteCampaign: (id: string) => void
  collectCampaignMedia: (
    id: string,
    onProgress: (progress: CollectMediaProgress) => void,
    options?: CollectCampaignMediaOptions,
  ) => Promise<CollectCampaignMediaResult | null>
  relocateCampaignMedia: (id: string, replacements: ReadonlyMap<string, string>) => number
  setActiveCampaign: (id: string | null) => void

  // Climate CRUD
  createClimate: (campaignId: string, name: string) => Climate | null
  duplicateClimate: (campaignId: string, climateId: string) => Climate | null
  updateClimate: (
    campaignId: string,
    climateId: string,
    updates: Partial<
      Pick<
        Climate,
        | 'name'
        | 'remoteLabel'
        | 'color'
        | 'icon'
        | 'crossfadeDuration'
        | 'musicVolume'
        | 'musicPlaybackMode'
        | 'musicTrackOrder'
      >
    >,
  ) => void
  deleteClimate: (campaignId: string, climateId: string) => void
  reorderClimates: (campaignId: string, climateIds: string[]) => void

  // Track CRUD
  addTrack: (campaignId: string, climateId: string, track: Omit<Track, 'id' | 'order'>) => void
  removeTrack: (campaignId: string, climateId: string, trackId: string) => void
  reorderTracks: (campaignId: string, climateId: string, trackIds: string[]) => void
  setTrackEnabled: (
    campaignId: string,
    climateId: string,
    trackId: string,
    enabled: boolean,
  ) => void
  updateTrackDuration: (
    campaignId: string,
    climateId: string,
    trackId: string,
    duration: number,
  ) => void

  // Ambient layer CRUD
  createAmbientLayer: (
    campaignId: string,
    climateId: string,
    name: string,
    clips?: Omit<AmbientClip, 'id' | 'order'>[],
  ) => AmbientLayer | null
  updateAmbientLayer: (
    campaignId: string,
    climateId: string,
    layerId: string,
    updates: Partial<Omit<AmbientLayer, 'id' | 'clips' | 'order'>>,
  ) => void
  deleteAmbientLayer: (campaignId: string, climateId: string, layerId: string) => void
  reorderAmbientLayers: (campaignId: string, climateId: string, layerIds: string[]) => void
  addAmbientClips: (
    campaignId: string,
    climateId: string,
    layerId: string,
    clips: Omit<AmbientClip, 'id' | 'order'>[],
  ) => void
  removeAmbientClip: (
    campaignId: string,
    climateId: string,
    layerId: string,
    clipId: string,
  ) => void
  reorderAmbientClips: (
    campaignId: string,
    climateId: string,
    layerId: string,
    clipIds: string[],
  ) => void
  copyAmbientLayer: (
    campaignId: string,
    fromClimateId: string,
    layerId: string,
    toClimateId: string,
  ) => void
  /**
   * Fills in the length of every clip pointing at `localFilePath` that doesn't
   * have one yet. Keyed by path rather than clip id because the duration comes
   * from decoding the file, which is shared across clips and campaigns.
   */
  fillAmbientClipDurations: (localFilePath: string, duration: number) => void

  // Ambient preset CRUD
  saveAmbientPreset: (
    campaignId: string,
    climateId: string,
    name: string,
    layers: Record<string, AmbientLayerPresetSettings>,
    options?: { allowOverwrite?: boolean },
  ) => SaveAmbientPresetResult
  deleteAmbientPreset: (campaignId: string, climateId: string, presetId: string) => void

  // Campaign soundboard CRUD
  addSoundboardSound: (
    campaignId: string,
    sound: Omit<SoundboardSound, 'id' | 'order'>,
  ) => SoundboardSound | null
  updateSoundboardSound: (
    campaignId: string,
    soundId: string,
    updates: Partial<
      Pick<
        SoundboardSound,
        | 'name'
        | 'volume'
        | 'shortcutKey'
        | 'icon'
        | 'iconColor'
        | 'playbackMode'
        | 'pitchVariation'
        | 'duckBackground'
        | 'duckMusicLevel'
        | 'duckAmbientLevel'
        | 'duckFadeSec'
      >
    >,
  ) => void
  relinkSoundboardSound: (
    campaignId: string,
    soundId: string,
    localFilePath: string,
    duration?: number,
  ) => void
  deleteSoundboardSound: (campaignId: string, soundId: string) => void

  // Helpers
  getActiveCampaign: () => Campaign | undefined
  getCampaign: (id: string) => Campaign | undefined
}

function layersOf(climate: Climate): AmbientLayer[] {
  return climate.ambientLayers ?? []
}

/** Fresh ids and orders, so a copied layer is fully independent of its source. */
function cloneLayer(layer: AmbientLayer, order: number): AmbientLayer {
  return {
    ...layer,
    id: crypto.randomUUID(),
    order,
    clips: [...layer.clips]
      .sort((a, b) => a.order - b.order)
      .map((clip, i) => ({ ...clip, id: crypto.randomUUID(), order: i })),
  }
}

function persist(campaigns: Campaign[]): void {
  void Promise.resolve(window.api.saveCampaigns(campaigns))
    .then((result) => {
      if (result && !result.ok) {
        toast.error(result.error ?? 'Could not save campaigns to disk.')
      }
    })
    .catch(() => {
      toast.error('Could not save campaigns to disk.')
    })
}

function now(): string {
  return new Date().toISOString()
}

function duplicateClimateName(sourceName: string, climates: Climate[]): string {
  const copyMatch = sourceName.match(/^(.*) \(copy\)(?: \(\d+\))?$/)
  const baseName = copyMatch?.[1] ?? sourceName
  const existingNames = new Set(climates.map((climate) => climate.name))
  const firstCopyName = `${baseName} (copy)`
  if (!existingNames.has(firstCopyName)) return firstCopyName

  let copyNumber = 2
  while (existingNames.has(`${firstCopyName} (${String(copyNumber)})`)) {
    copyNumber++
  }
  return `${firstCopyName} (${String(copyNumber)})`
}

function mapClimate(
  campaigns: Campaign[],
  campaignId: string,
  climateId: string,
  fn: (climate: Climate) => Climate,
): Campaign[] {
  return campaigns.map((c) =>
    c.id === campaignId
      ? {
          ...c,
          climates: c.climates.map((cl) => (cl.id === climateId ? fn(cl) : cl)),
          updatedAt: now(),
        }
      : c,
  )
}

function mapLayer(
  climate: Climate,
  layerId: string,
  fn: (layer: AmbientLayer) => AmbientLayer,
): Climate {
  return {
    ...climate,
    ambientLayers: layersOf(climate).map((l) => (l.id === layerId ? fn(l) : l)),
  }
}

function normalizePresetLayers(
  layers: Record<string, AmbientLayerPresetSettings>,
): Record<string, AmbientLayerPresetSettings> {
  const normalized: Record<string, AmbientLayerPresetSettings> = {}
  for (const [layerId, settings] of Object.entries(layers)) {
    normalized[layerId] =
      settings.pitchVariation === undefined
        ? settings
        : { ...settings, pitchVariation: clampPitchVariation(settings.pitchVariation) }
  }
  return normalized
}

function normalizeSoundboardSound(sound: SoundboardSound): SoundboardSound {
  const legacy = sound as SoundboardSound & { duckLevel?: number }
  const next: SoundboardSound = { ...sound }
  if (next.pitchVariation !== undefined) {
    next.pitchVariation = clampPitchVariation(next.pitchVariation)
  }
  if (next.duckMusicLevel !== undefined || legacy.duckLevel !== undefined) {
    next.duckMusicLevel = clampDuckLevel(
      next.duckMusicLevel ?? legacy.duckLevel,
      SOUNDBOARD_DUCKING_DEFAULTS.musicLevel,
    )
  }
  if (next.duckAmbientLevel !== undefined || legacy.duckLevel !== undefined) {
    next.duckAmbientLevel = clampDuckLevel(
      next.duckAmbientLevel ?? legacy.duckLevel,
      SOUNDBOARD_DUCKING_DEFAULTS.ambientLevel,
    )
  }
  if (next.duckFadeSec !== undefined) {
    next.duckFadeSec = clampDuckFadeSec(next.duckFadeSec, SOUNDBOARD_DUCKING_DEFAULTS.fadeSec)
  }
  return next
}

function normalizeCampaign(campaign: Campaign): Campaign {
  return {
    ...campaign,
    ...(campaign.soundboard
      ? {
          soundboard: campaign.soundboard.map(normalizeSoundboardSound),
        }
      : {}),
    climates: campaign.climates.map((climate) => ({
      ...climate,
      ...(climate.musicPlaybackMode !== undefined
        ? {
            musicPlaybackMode:
              climate.musicPlaybackMode === 'once' ? ('once' as const) : ('loop' as const),
          }
        : {}),
      ...(climate.musicTrackOrder !== undefined
        ? {
            musicTrackOrder:
              climate.musicTrackOrder === 'sequential'
                ? ('sequential' as const)
                : ('shuffle' as const),
          }
        : {}),
      ...(climate.ambientLayers
        ? {
            ambientLayers: climate.ambientLayers.map((layer) =>
              layer.pitchVariation === undefined
                ? layer
                : { ...layer, pitchVariation: clampPitchVariation(layer.pitchVariation) },
            ),
          }
        : {}),
      ...(climate.ambientPresets
        ? {
            ambientPresets: climate.ambientPresets.map((preset) => ({
              ...preset,
              layers: normalizePresetLayers(preset.layers),
            })),
          }
        : {}),
    })),
  }
}

function replaceLocalPaths(campaign: Campaign, replacements: Map<string, string>): Campaign {
  return {
    ...campaign,
    climates: campaign.climates.map((climate) => ({
      ...climate,
      tracks: climate.tracks.map((track) => {
        if (track.source !== 'local' || !track.localFilePath) return track
        const replacement = replacements.get(track.localFilePath)
        return replacement
          ? {
              ...track,
              localFilePath: replacement,
            }
          : track
      }),
      ...(climate.ambientLayers
        ? {
            ambientLayers: climate.ambientLayers.map((layer) => ({
              ...layer,
              clips: layer.clips.map((clip) => {
                const replacement = replacements.get(clip.localFilePath)
                return replacement
                  ? {
                      ...clip,
                      localFilePath: replacement,
                    }
                  : clip
              }),
            })),
          }
        : {}),
    })),
    ...(campaign.soundboard
      ? {
          soundboard: campaign.soundboard.map((sound) => {
            const replacement = replacements.get(sound.localFilePath)
            return replacement
              ? {
                  ...sound,
                  localFilePath: replacement,
                }
              : sound
          }),
        }
      : {}),
  }
}

export const useCampaignStore = create<CampaignStore>((set, get) => ({
  campaigns: [],
  activeCampaignId: null,
  isLoaded: false,

  loadCampaigns: async () => {
    const result = await window.api.getCampaigns()
    const campaigns = result.campaigns.map(normalizeCampaign)
    useAmbientPresetStore.getState().resetAll()
    set({ campaigns, isLoaded: true })
    return { ...result, campaigns }
  },

  importCampaign: async (campaign) => {
    const normalized = normalizeCampaign(campaign)
    const nextCampaigns = [...get().campaigns, normalized]
    const validation = validateCampaignsForPersistence(nextCampaigns)
    if (!validation.ok) {
      const error = `Cannot import campaign: ${validation.error}`
      toast.error(error)
      return { ok: false, error }
    }
    set({ campaigns: nextCampaigns })
    try {
      const saveResult = await Promise.resolve(window.api.saveCampaigns(nextCampaigns))
      if (!saveResult || !saveResult.ok) {
        const error = saveResult?.error ?? 'Could not save imported campaign to disk.'
        set((state) => ({
          campaigns: state.campaigns.filter((candidate) => candidate.id !== normalized.id),
          activeCampaignId:
            state.activeCampaignId === normalized.id ? null : state.activeCampaignId,
        }))
        toast.error(error)
        return { ok: false, error }
      }
      return { ok: true }
    } catch (err) {
      const error =
        err instanceof Error && err.message
          ? err.message
          : 'Could not save imported campaign to disk.'
      set((state) => ({
        campaigns: state.campaigns.filter((candidate) => candidate.id !== normalized.id),
        activeCampaignId: state.activeCampaignId === normalized.id ? null : state.activeCampaignId,
      }))
      toast.error(error)
      return { ok: false, error }
    }
  },

  createCampaign: (name, description) => {
    const campaign: Campaign = {
      id: crypto.randomUUID(),
      name,
      description,
      climates: [],
      createdAt: now(),
      updatedAt: now(),
    }
    const campaigns = [...get().campaigns, campaign]
    set({ campaigns })
    persist(campaigns)
    return campaign
  },

  updateCampaign: (id, updates) => {
    const campaigns = get().campaigns.map((c) =>
      c.id === id ? { ...c, ...updates, updatedAt: now() } : c,
    )
    set({ campaigns })
    persist(campaigns)
  },

  deleteCampaign: (id) => {
    const deleted = get().campaigns.find((c) => c.id === id)
    if (deleted) {
      useAmbientPresetStore.getState().clearClimates(deleted.climates.map((cl) => cl.id))
    }
    useDiagnosticsStore.getState().clearProbeProgress(id)
    const campaigns = get().campaigns.filter((c) => c.id !== id)
    const activeCampaignId = get().activeCampaignId === id ? null : get().activeCampaignId
    set({ campaigns, activeCampaignId })
    persist(campaigns)
  },

  collectCampaignMedia: async (id, onProgress, options) => {
    const campaign = get().campaigns.find((candidate) => candidate.id === id)
    if (!campaign) return null

    const result =
      options !== undefined
        ? await window.api.collectCampaignMedia(campaign, onProgress, options)
        : await window.api.collectCampaignMedia(campaign, onProgress)
    if (result.pathUpdates.length === 0) return result

    const replacements = new Map(
      result.pathUpdates.map(({ sourcePath, collectedPath }) => [sourcePath, collectedPath]),
    )
    const currentCampaign = get().campaigns.find((candidate) => candidate.id === id)
    if (currentCampaign) {
      AmbientEngine.getInstance().remapLocalPaths(
        new Set(currentCampaign.climates.map((climate) => climate.id)),
        replacements,
      )
    }
    const campaigns = get().campaigns.map((candidate) =>
      candidate.id === id
        ? { ...replaceLocalPaths(candidate, replacements), updatedAt: now() }
        : candidate,
    )
    set({ campaigns })
    persist(campaigns)
    return result
  },

  relocateCampaignMedia: (id, replacements) => {
    if (replacements.size === 0) return 0
    const currentCampaign = get().campaigns.find((candidate) => candidate.id === id)
    if (!currentCampaign) return 0

    const { campaign: relocated, affectedItemIds } = applyCampaignMediaRelocation(
      currentCampaign,
      replacements,
    )
    if (affectedItemIds.length === 0) return 0

    AmbientEngine.getInstance().remapLocalPaths(
      new Set(currentCampaign.climates.map((climate) => climate.id)),
      new Map(replacements),
    )

    const campaigns = get().campaigns.map((candidate) =>
      candidate.id === id ? { ...relocated, updatedAt: now() } : candidate,
    )
    set({ campaigns })
    // Clear cached diagnostics for relocated tracks/clips/soundboard items so
    // ClimateGrid, ClimateDetail, and Soundboard immediately re-probe them.
    useDiagnosticsStore.getState().forgetTracks(affectedItemIds)
    persist(campaigns)
    return affectedItemIds.length
  },

  setActiveCampaign: (id) => {
    set({ activeCampaignId: id })
  },

  createClimate: (campaignId, name) => {
    const campaign = get().campaigns.find((c) => c.id === campaignId)
    if (!campaign) return null

    const usedColors = new Set(campaign.climates.map((cl) => cl.color))
    const availableColor =
      CLIMATE_COLORS.find((c) => !usedColors.has(c.hex))?.hex ??
      CLIMATE_COLORS[campaign.climates.length % CLIMATE_COLORS.length].hex

    const usedIcons = new Set(campaign.climates.map((cl) => cl.icon))
    const availableIcon =
      CLIMATE_ICONS.find((i) => !usedIcons.has(i)) ??
      CLIMATE_ICONS[campaign.climates.length % CLIMATE_ICONS.length]

    const climate: Climate = {
      id: crypto.randomUUID(),
      name,
      color: availableColor,
      icon: availableIcon,
      tracks: [],
      order: campaign.climates.length,
      crossfadeDuration: DEFAULTS.crossfadeDuration,
    }

    const campaigns = get().campaigns.map((c) =>
      c.id === campaignId ? { ...c, climates: [...c.climates, climate], updatedAt: now() } : c,
    )
    set({ campaigns })
    persist(campaigns)
    return climate
  },

  duplicateClimate: (campaignId, climateId) => {
    const campaign = get().campaigns.find((item) => item.id === campaignId)
    const sourceIndex = campaign?.climates.findIndex((climate) => climate.id === climateId) ?? -1
    const source = sourceIndex >= 0 ? campaign?.climates[sourceIndex] : undefined
    if (!campaign || !source) return null

    const layerIdMap = new Map<string, string>()
    const duplicatedLayers = source.ambientLayers?.map((layer) => {
      const nextId = crypto.randomUUID()
      layerIdMap.set(layer.id, nextId)
      return {
        ...layer,
        id: nextId,
        clips: layer.clips.map((clip) => ({
          ...clip,
          id: crypto.randomUUID(),
        })),
      }
    })

    const duplicatedPresets = source.ambientPresets?.map((preset) => {
      const remappedLayers: Record<string, AmbientLayerPresetSettings> = {}
      for (const [oldLayerId, settings] of Object.entries(preset.layers)) {
        const newLayerId = layerIdMap.get(oldLayerId)
        if (newLayerId) {
          remappedLayers[newLayerId] = { ...settings }
        }
      }
      return {
        ...preset,
        id: crypto.randomUUID(),
        layers: remappedLayers,
      }
    })

    const duplicate: Climate = {
      ...source,
      id: crypto.randomUUID(),
      name: duplicateClimateName(source.name, campaign.climates),
      remoteLabel: undefined,
      tracks: source.tracks.map((track) => ({
        ...track,
        id: crypto.randomUUID(),
      })),
      ambientLayers: duplicatedLayers,
      ...(duplicatedPresets && duplicatedPresets.length > 0
        ? { ambientPresets: duplicatedPresets }
        : { ambientPresets: undefined }),
      order: sourceIndex + 1,
    }

    const campaigns = get().campaigns.map((item) => {
      if (item.id !== campaignId) return item
      const climates = [...item.climates]
      climates.splice(sourceIndex + 1, 0, duplicate)
      const reordered = climates.map((climate, order) => ({ ...climate, order }))
      return { ...item, climates: reordered, updatedAt: now() }
    })

    set({ campaigns })
    persist(campaigns)
    return duplicate
  },

  updateClimate: (campaignId, climateId, updates) => {
    const normalizedUpdates = {
      ...updates,
      ...(updates.musicVolume !== undefined
        ? { musicVolume: Math.max(0, Math.min(100, updates.musicVolume)) }
        : {}),
      ...(updates.musicPlaybackMode !== undefined
        ? {
            musicPlaybackMode:
              updates.musicPlaybackMode === 'once' ? ('once' as const) : ('loop' as const),
          }
        : {}),
      ...(updates.musicTrackOrder !== undefined
        ? {
            musicTrackOrder:
              updates.musicTrackOrder === 'sequential'
                ? ('sequential' as const)
                : ('shuffle' as const),
          }
        : {}),
    }
    const campaigns = get().campaigns.map((c) =>
      c.id === campaignId
        ? {
            ...c,
            climates: c.climates.map((cl) =>
              cl.id === climateId ? { ...cl, ...normalizedUpdates } : cl,
            ),
            updatedAt: now(),
          }
        : c,
    )
    set({ campaigns })
    persist(campaigns)
  },

  deleteClimate: (campaignId, climateId) => {
    useAmbientPresetStore.getState().clearClimates([climateId])
    const campaigns = get().campaigns.map((c) =>
      c.id === campaignId
        ? {
            ...c,
            climates: c.climates
              .filter((cl) => cl.id !== climateId)
              .map((cl, i) => ({ ...cl, order: i })),
            updatedAt: now(),
          }
        : c,
    )
    set({ campaigns })
    persist(campaigns)
  },

  reorderClimates: (campaignId, climateIds) => {
    const campaigns = get().campaigns.map((c) => {
      if (c.id !== campaignId) return c
      const climateMap = new Map(c.climates.map((cl) => [cl.id, cl]))
      const reordered = climateIds
        .map((id, i) => {
          const cl = climateMap.get(id)
          return cl ? { ...cl, order: i } : null
        })
        .filter((cl): cl is Climate => cl !== null)
      return { ...c, climates: reordered, updatedAt: now() }
    })
    set({ campaigns })
    persist(campaigns)
  },

  addTrack: (campaignId, climateId, track) => {
    const newTrack: Track = {
      ...track,
      id: crypto.randomUUID(),
      order: 0, // will be set below
    }

    const campaigns = get().campaigns.map((c) =>
      c.id === campaignId
        ? {
            ...c,
            climates: c.climates.map((cl) => {
              if (cl.id !== climateId) return cl
              const withTrack = { ...newTrack, order: cl.tracks.length }
              return { ...cl, tracks: [...cl.tracks, withTrack] }
            }),
            updatedAt: now(),
          }
        : c,
    )
    set({ campaigns })
    persist(campaigns)
  },

  removeTrack: (campaignId, climateId, trackId) => {
    const campaigns = get().campaigns.map((c) =>
      c.id === campaignId
        ? {
            ...c,
            climates: c.climates.map((cl) =>
              cl.id === climateId
                ? {
                    ...cl,
                    tracks: cl.tracks
                      .filter((t) => t.id !== trackId)
                      .map((t, i) => ({ ...t, order: i })),
                  }
                : cl,
            ),
            updatedAt: now(),
          }
        : c,
    )
    set({ campaigns })
    persist(campaigns)
  },

  reorderTracks: (campaignId, climateId, trackIds) => {
    const campaigns = get().campaigns.map((c) => {
      if (c.id !== campaignId) return c
      return {
        ...c,
        climates: c.climates.map((cl) => {
          if (cl.id !== climateId) return cl
          const trackMap = new Map(cl.tracks.map((t) => [t.id, t]))
          const reordered = trackIds
            .map((id, i) => {
              const t = trackMap.get(id)
              return t ? { ...t, order: i } : null
            })
            .filter((t): t is Track => t !== null)
          return { ...cl, tracks: reordered }
        }),
        updatedAt: now(),
      }
    })
    set({ campaigns })
    persist(campaigns)
  },

  setTrackEnabled: (campaignId, climateId, trackId, enabled) => {
    const campaigns = mapClimate(get().campaigns, campaignId, climateId, (cl) => ({
      ...cl,
      tracks: cl.tracks.map((t) => (t.id === trackId ? { ...t, enabled } : t)),
    }))
    set({ campaigns })
    persist(campaigns)
  },

  updateTrackDuration: (campaignId, climateId, trackId, duration) => {
    const campaigns = get().campaigns.map((c) =>
      c.id === campaignId
        ? {
            ...c,
            climates: c.climates.map((cl) =>
              cl.id === climateId
                ? {
                    ...cl,
                    tracks: cl.tracks.map((t) => (t.id === trackId ? { ...t, duration } : t)),
                  }
                : cl,
            ),
          }
        : c,
    )
    set({ campaigns })
    persist(campaigns)
  },

  createAmbientLayer: (campaignId, climateId, name, clips = []) => {
    const campaign = get().campaigns.find((c) => c.id === campaignId)
    const climate = campaign?.climates.find((cl) => cl.id === climateId)
    if (!climate || layersOf(climate).length >= AMBIENT_DEFAULTS.maxLayers) {
      return null
    }

    const layer: AmbientLayer = {
      id: crypto.randomUUID(),
      name,
      // Loop is the right default: a single dropped file is almost always a bed
      // (wind, rain, tavern murmur) rather than a punctuating event.
      mode: 'loop',
      enabled: true,
      volume: AMBIENT_DEFAULTS.volume,
      pitchVariation: AMBIENT_DEFAULTS.pitchVariation,
      clips: clips.map((clip, i) => ({ ...clip, id: crypto.randomUUID(), order: i })),
      clipOrder: 'shuffle',
      minDelaySec: AMBIENT_DEFAULTS.minDelaySec,
      maxDelaySec: AMBIENT_DEFAULTS.maxDelaySec,
      order: layersOf(climate).length,
    }

    const campaigns = mapClimate(get().campaigns, campaignId, climateId, (cl) => ({
      ...cl,
      ambientLayers: [...layersOf(cl), layer],
    }))
    set({ campaigns })
    persist(campaigns)
    return layer
  },

  updateAmbientLayer: (campaignId, climateId, layerId, updates) => {
    const campaigns = mapClimate(get().campaigns, campaignId, climateId, (cl) =>
      mapLayer(cl, layerId, (layer) => {
        const next = { ...layer, ...updates }
        if (updates.pitchVariation !== undefined) {
          next.pitchVariation = clampPitchVariation(updates.pitchVariation)
        }
        // Keep the window valid however the two fields are edited, so scheduling
        // never sees max < min.
        if (updates.minDelaySec !== undefined && next.maxDelaySec < next.minDelaySec) {
          next.maxDelaySec = next.minDelaySec
        }
        if (updates.maxDelaySec !== undefined && next.minDelaySec > next.maxDelaySec) {
          next.minDelaySec = next.maxDelaySec
        }
        return next
      }),
    )
    set({ campaigns })
    persist(campaigns)
  },

  deleteAmbientLayer: (campaignId, climateId, layerId) => {
    useAmbientPresetStore.getState().pruneDeletedLayer(climateId, layerId)
    const campaigns = mapClimate(get().campaigns, campaignId, climateId, (cl) => ({
      ...cl,
      ambientLayers: layersOf(cl)
        .filter((l) => l.id !== layerId)
        .map((l, i) => ({ ...l, order: i })),
      ...(cl.ambientPresets
        ? {
            ambientPresets: cl.ambientPresets.map((preset) => {
              if (!(layerId in preset.layers)) return preset
              const nextLayers = { ...preset.layers }
              delete nextLayers[layerId]
              return { ...preset, layers: nextLayers }
            }),
          }
        : {}),
    }))
    set({ campaigns })
    persist(campaigns)
  },

  reorderAmbientLayers: (campaignId, climateId, layerIds) => {
    const campaigns = mapClimate(get().campaigns, campaignId, climateId, (cl) => {
      const byId = new Map(layersOf(cl).map((l) => [l.id, l]))
      const reordered = layerIds
        .map((id, i) => {
          const layer = byId.get(id)
          return layer ? { ...layer, order: i } : null
        })
        .filter((l): l is AmbientLayer => l !== null)
      return { ...cl, ambientLayers: reordered }
    })
    set({ campaigns })
    persist(campaigns)
  },

  addAmbientClips: (campaignId, climateId, layerId, clips) => {
    if (clips.length === 0) return
    const campaigns = mapClimate(get().campaigns, campaignId, climateId, (cl) =>
      mapLayer(cl, layerId, (layer) => ({
        ...layer,
        clips: [
          ...layer.clips,
          ...clips.map((clip, i) => ({
            ...clip,
            id: crypto.randomUUID(),
            order: layer.clips.length + i,
          })),
        ],
      })),
    )
    set({ campaigns })
    persist(campaigns)
  },

  removeAmbientClip: (campaignId, climateId, layerId, clipId) => {
    const campaigns = mapClimate(get().campaigns, campaignId, climateId, (cl) =>
      mapLayer(cl, layerId, (layer) => ({
        ...layer,
        clips: layer.clips.filter((c) => c.id !== clipId).map((c, i) => ({ ...c, order: i })),
      })),
    )
    set({ campaigns })
    persist(campaigns)
  },

  reorderAmbientClips: (campaignId, climateId, layerId, clipIds) => {
    const campaigns = mapClimate(get().campaigns, campaignId, climateId, (cl) =>
      mapLayer(cl, layerId, (layer) => {
        const byId = new Map(layer.clips.map((c) => [c.id, c]))
        const reordered = clipIds
          .map((id, i) => {
            const clip = byId.get(id)
            return clip ? { ...clip, order: i } : null
          })
          .filter((c): c is AmbientClip => c !== null)
        if (reordered.length !== layer.clips.length) {
          const seen = new Set(reordered.map((c) => c.id))
          for (const clip of [...layer.clips].sort((a, b) => a.order - b.order)) {
            if (!seen.has(clip.id)) {
              reordered.push({ ...clip, order: reordered.length })
            }
          }
        }
        return { ...layer, clips: reordered }
      }),
    )
    set({ campaigns })
    persist(campaigns)
  },

  copyAmbientLayer: (campaignId, fromClimateId, layerId, toClimateId) => {
    const campaign = get().campaigns.find((c) => c.id === campaignId)
    const source = campaign?.climates.find((cl) => cl.id === fromClimateId)
    const layer = source && layersOf(source).find((l) => l.id === layerId)
    if (!layer) return

    const target = campaign?.climates.find((cl) => cl.id === toClimateId)
    if (!target || layersOf(target).length >= AMBIENT_DEFAULTS.maxLayers) return

    const campaigns = mapClimate(get().campaigns, campaignId, toClimateId, (cl) => ({
      ...cl,
      ambientLayers: [...layersOf(cl), cloneLayer(layer, layersOf(cl).length)],
    }))
    set({ campaigns })
    persist(campaigns)
  },

  fillAmbientClipDurations: (localFilePath, duration) => {
    if (!Number.isFinite(duration) || duration <= 0) return

    let changed = false
    const campaigns = get().campaigns.map((c) => ({
      ...c,
      climates: c.climates.map((cl) => {
        if (!cl.ambientLayers) return cl
        return {
          ...cl,
          ambientLayers: cl.ambientLayers.map((layer) => ({
            ...layer,
            clips: layer.clips.map((clip) => {
              if (clip.localFilePath !== localFilePath || clip.duration !== undefined) return clip
              changed = true
              return { ...clip, duration }
            }),
          })),
        }
      }),
    }))

    // Every decode would otherwise rewrite the whole campaign list and republish
    // it to the phone, even when nothing was missing.
    if (!changed) return
    set({ campaigns })
    persist(campaigns)
  },

  saveAmbientPreset: (campaignId, climateId, name, layers, options) => {
    const campaign = get().campaigns.find((c) => c.id === campaignId)
    const climate = campaign?.climates.find((cl) => cl.id === climateId)
    if (!climate) {
      return { ok: false, error: 'Climate not found' }
    }

    const existingPresets = climate.ambientPresets ?? []
    const validation = validateAmbientPresetName(
      name,
      existingPresets,
      CAMPAIGN_LIMITS.maxNameLength,
    )
    if (
      validation.status === 'empty' ||
      validation.status === 'reserved' ||
      validation.status === 'too-long' ||
      validation.status === 'case-conflict'
    ) {
      return {
        ok: false,
        error: validation.error,
        ...(validation.status === 'case-conflict' ? { existingPreset: validation.existing } : {}),
      }
    }

    if (validation.status === 'existing' && !options?.allowOverwrite) {
      return {
        ok: false,
        error: `Preset "${validation.existing.name}" already exists`,
        existingPreset: validation.existing,
      }
    }

    if (
      validation.status === 'new' &&
      existingPresets.length >= CAMPAIGN_LIMITS.maxAmbientPresetsPerClimate
    ) {
      return {
        ok: false,
        error: `A climate can have at most ${String(CAMPAIGN_LIMITS.maxAmbientPresetsPerClimate)} presets`,
      }
    }

    // Only capture settings for layers that actually exist on this climate, so
    // stale layer ids can never be persisted into a saved preset.
    const sanitizedLayers: Record<string, AmbientLayerPresetSettings> = {}
    for (const layer of layersOf(climate)) {
      const provided = layers[layer.id]
      const base = extractLayerPresetSettings(layer)
      sanitizedLayers[layer.id] = provided ? mergeLayerPresetSettings(base, provided) : base
    }

    let savedPreset: AmbientPreset
    let updated: boolean

    if (validation.status === 'existing') {
      savedPreset = {
        ...validation.existing,
        layers: sanitizedLayers,
      }
      updated = true
    } else {
      savedPreset = {
        id: crypto.randomUUID(),
        name: validation.name,
        layers: sanitizedLayers,
      }
      updated = false
    }

    const campaigns = mapClimate(get().campaigns, campaignId, climateId, (cl) => {
      const currentPresets = cl.ambientPresets ?? []
      return {
        ...cl,
        ambientPresets: updated
          ? currentPresets.map((p) => (p.id === savedPreset.id ? savedPreset : p))
          : [...currentPresets, savedPreset],
      }
    })
    set({ campaigns })
    persist(campaigns)
    return { ok: true, preset: savedPreset, updated }
  },

  deleteAmbientPreset: (campaignId, climateId, presetId) => {
    const campaign = get().campaigns.find((c) => c.id === campaignId)
    const climate = campaign?.climates.find((cl) => cl.id === climateId)
    if (!climate?.ambientPresets?.some((p) => p.id === presetId)) return

    const presetStore = useAmbientPresetStore.getState()
    if (presetStore.sessions[climateId]?.selectedPresetId === presetId) {
      presetStore.selectPreset(climateId, null)
    }

    const campaigns = mapClimate(get().campaigns, campaignId, climateId, (cl) => {
      const remaining = (cl.ambientPresets ?? []).filter((p) => p.id !== presetId)
      return {
        ...cl,
        ambientPresets: remaining.length > 0 ? remaining : undefined,
      }
    })
    set({ campaigns })
    persist(campaigns)
  },

  addSoundboardSound: (campaignId, sound) => {
    const campaign = get().campaigns.find((c) => c.id === campaignId)
    if (!campaign) return null
    const current = campaign.soundboard ?? []
    const created: SoundboardSound = {
      ...sound,
      id: crypto.randomUUID(),
      order: current.length,
    }
    const campaigns = get().campaigns.map((c) =>
      c.id === campaignId ? { ...c, soundboard: [...current, created], updatedAt: now() } : c,
    )
    set({ campaigns })
    persist(campaigns)
    return created
  },

  updateSoundboardSound: (campaignId, soundId, updates) => {
    const safeUpdates = { ...updates }
    if (updates.pitchVariation !== undefined) {
      safeUpdates.pitchVariation = clampPitchVariation(updates.pitchVariation)
    }
    if (updates.duckMusicLevel !== undefined) {
      safeUpdates.duckMusicLevel = clampDuckLevel(
        updates.duckMusicLevel,
        SOUNDBOARD_DUCKING_DEFAULTS.musicLevel,
      )
    }
    if (updates.duckAmbientLevel !== undefined) {
      safeUpdates.duckAmbientLevel = clampDuckLevel(
        updates.duckAmbientLevel,
        SOUNDBOARD_DUCKING_DEFAULTS.ambientLevel,
      )
    }
    if (updates.duckFadeSec !== undefined) {
      safeUpdates.duckFadeSec = clampDuckFadeSec(
        updates.duckFadeSec,
        SOUNDBOARD_DUCKING_DEFAULTS.fadeSec,
      )
    }
    const campaigns = get().campaigns.map((c) =>
      c.id === campaignId
        ? {
            ...c,
            soundboard: (c.soundboard ?? []).map((sound) =>
              sound.id === soundId ? { ...sound, ...safeUpdates } : sound,
            ),
            updatedAt: now(),
          }
        : c,
    )
    set({ campaigns })
    persist(campaigns)
  },

  relinkSoundboardSound: (campaignId, soundId, localFilePath, duration) => {
    const campaigns = get().campaigns.map((campaign) =>
      campaign.id === campaignId
        ? {
            ...campaign,
            soundboard: (campaign.soundboard ?? []).map((sound) =>
              sound.id === soundId
                ? {
                    ...sound,
                    localFilePath,
                    ...(duration === undefined ? {} : { duration }),
                  }
                : sound,
            ),
            updatedAt: now(),
          }
        : campaign,
    )
    set({ campaigns })
    persist(campaigns)
  },

  deleteSoundboardSound: (campaignId, soundId) => {
    const campaigns = get().campaigns.map((c) =>
      c.id === campaignId
        ? {
            ...c,
            soundboard: (c.soundboard ?? [])
              .filter((sound) => sound.id !== soundId)
              .map((sound, order) => ({ ...sound, order })),
            updatedAt: now(),
          }
        : c,
    )
    set({ campaigns })
    persist(campaigns)
  },

  getActiveCampaign: () => {
    const { campaigns, activeCampaignId } = get()
    return campaigns.find((c) => c.id === activeCampaignId)
  },

  getCampaign: (id) => {
    return get().campaigns.find((c) => c.id === id)
  },
}))
