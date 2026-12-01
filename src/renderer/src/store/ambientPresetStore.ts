import { create } from 'zustand'
import type { AmbientLayerPresetSettings, Climate } from '@/lib/types'
import {
  extractLayerPresetSettings,
  hasUnsavedPresetChanges,
  mergeLayerPresetSettings,
  resolveAmbientLayersWithPreset,
  resolveClimateWithPreset,
  sameLayerPresetSettings,
} from '../../../shared/ambientPresets'

export interface ClimatePresetSession {
  /** Selected saved preset id, or `null` when "Default" is active. */
  selectedPresetId: string | null
  /**
   * Unsaved parameter overrides for the currently selected named preset, keyed
   * by `AmbientLayer.id`. Never populated when `selectedPresetId === null`.
   */
  draftLayers: Record<string, AmbientLayerPresetSettings>
}

interface AmbientPresetStore {
  sessions: Record<string, ClimatePresetSession>

  /** Select a saved preset (or `null` for Default) and discard any working draft. */
  selectPreset: (climateId: string, presetId: string | null) => void

  /**
   * Apply a parameter edit to the working configuration of the currently
   * selected named preset without mutating Default or the saved preset.
   * No-op when Default is selected or the layer/preset does not exist.
   */
  updateDraftLayer: (
    climate: Climate,
    layerId: string,
    updates: Partial<AmbientLayerPresetSettings>,
  ) => void

  /** Clear unsaved draft edits for `climateId` while keeping the selected preset. */
  clearDraft: (climateId: string) => void

  /** Remove a deleted layer's draft entry so no stale reference survives. */
  pruneDeletedLayer: (climateId: string, layerId: string) => void

  /** Remove session state for deleted climates (e.g. climate or campaign deletion). */
  clearClimates: (climateIds: readonly string[]) => void

  /** Reset all session selections back to Default (e.g. on full campaign reload). */
  resetAll: () => void

  // Read helpers
  getSelectedPresetId: (climate: Climate) => string | null
  hasUnsavedChanges: (climate: Climate) => boolean
  resolveLayers: (climate: Climate) => ReturnType<typeof resolveAmbientLayersWithPreset>
  resolveClimate: (climate: Climate) => Climate
}

export const useAmbientPresetStore = create<AmbientPresetStore>((set, get) => ({
  sessions: {},

  selectPreset: (climateId, presetId) =>
    set((state) => {
      if (presetId === null) {
        if (!(climateId in state.sessions)) return state
        const next = { ...state.sessions }
        delete next[climateId]
        return { sessions: next }
      }
      return {
        sessions: {
          ...state.sessions,
          [climateId]: {
            selectedPresetId: presetId,
            draftLayers: {},
          },
        },
      }
    }),

  updateDraftLayer: (climate, layerId, updates) =>
    set((state) => {
      const session = state.sessions[climate.id]
      if (!session || !session.selectedPresetId) return state
      const preset = climate.ambientPresets?.find((p) => p.id === session.selectedPresetId)
      if (!preset) return state
      const baseLayer = (climate.ambientLayers ?? []).find((l) => l.id === layerId)
      if (!baseLayer) return state

      const savedSettings = preset.layers[layerId] ?? extractLayerPresetSettings(baseLayer)
      const currentWorking = session.draftLayers[layerId] ?? savedSettings
      const nextWorking = mergeLayerPresetSettings(currentWorking, updates)

      const nextDrafts = { ...session.draftLayers }
      if (sameLayerPresetSettings(nextWorking, savedSettings)) {
        delete nextDrafts[layerId]
      } else {
        nextDrafts[layerId] = nextWorking
      }

      return {
        sessions: {
          ...state.sessions,
          [climate.id]: {
            ...session,
            draftLayers: nextDrafts,
          },
        },
      }
    }),

  clearDraft: (climateId) =>
    set((state) => {
      const session = state.sessions[climateId]
      if (!session || Object.keys(session.draftLayers).length === 0) return state
      return {
        sessions: {
          ...state.sessions,
          [climateId]: { ...session, draftLayers: {} },
        },
      }
    }),

  pruneDeletedLayer: (climateId, layerId) =>
    set((state) => {
      const session = state.sessions[climateId]
      if (!session || !(layerId in session.draftLayers)) return state
      const nextDrafts = { ...session.draftLayers }
      delete nextDrafts[layerId]
      return {
        sessions: {
          ...state.sessions,
          [climateId]: { ...session, draftLayers: nextDrafts },
        },
      }
    }),

  clearClimates: (climateIds) =>
    set((state) => {
      if (climateIds.length === 0) return state
      let changed = false
      const next = { ...state.sessions }
      for (const id of climateIds) {
        if (id in next) {
          delete next[id]
          changed = true
        }
      }
      return changed ? { sessions: next } : state
    }),

  resetAll: () => set({ sessions: {} }),

  getSelectedPresetId: (climate) => {
    const session = get().sessions[climate.id]
    if (!session?.selectedPresetId) return null
    const exists = climate.ambientPresets?.some((p) => p.id === session.selectedPresetId) ?? false
    return exists ? session.selectedPresetId : null
  },

  hasUnsavedChanges: (climate) => {
    const session = get().sessions[climate.id]
    if (!session?.selectedPresetId) return false
    return hasUnsavedPresetChanges(climate, session.selectedPresetId, session.draftLayers)
  },

  resolveLayers: (climate) => {
    const session = get().sessions[climate.id]
    if (!session?.selectedPresetId) return climate.ambientLayers ?? []
    return resolveAmbientLayersWithPreset(climate, session.selectedPresetId, session.draftLayers)
  },

  resolveClimate: (climate) => {
    const session = get().sessions[climate.id]
    if (!session?.selectedPresetId) return climate
    return resolveClimateWithPreset(climate, session.selectedPresetId, session.draftLayers)
  },
}))
