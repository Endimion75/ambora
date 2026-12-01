import { AmbientEngine } from '@/audio/AmbientEngine'
import { useAmbientPresetStore } from '@/store/ambientPresetStore'
import { useCampaignStore, type SaveAmbientPresetResult } from '@/store/campaignStore'
import type { Climate } from '@/lib/types'
import { capturePresetLayers, resolveAmbientLayersWithPreset } from '../../../shared/ambientPresets'

/**
 * Select `presetId` (`null` for Default) for `climate` in the current session
 * and immediately apply its settings to `AmbientEngine` if `climate` is active.
 * Never starts playback on an inactive climate.
 */
export function applyClimatePresetSelection(climate: Climate, presetId: string | null): void {
  useAmbientPresetStore.getState().selectPreset(climate.id, presetId)
  const resolvedLayers = resolveAmbientLayersWithPreset(climate, presetId)
  AmbientEngine.getInstance().applyPresetLayers(climate.id, resolvedLayers)
}

/**
 * Save the current working ambient configuration of `climate` under `name`,
 * select the saved preset cleanly, and return the persistence result.
 */
export function saveCurrentClimatePreset(
  campaignId: string,
  climate: Climate,
  name: string,
  options?: { allowOverwrite?: boolean },
): SaveAmbientPresetResult {
  const effectiveLayers = useAmbientPresetStore.getState().resolveLayers(climate)
  const snapshot = capturePresetLayers(effectiveLayers)
  const result = useCampaignStore
    .getState()
    .saveAmbientPreset(campaignId, climate.id, name, snapshot, options)
  if (result.ok) {
    useAmbientPresetStore.getState().selectPreset(climate.id, result.preset.id)
  }
  return result
}

/**
 * Delete a saved preset without deleting any layers or audio files, return the
 * climate to Default, and apply Default settings if `climate` is active.
 */
export function deleteClimatePresetAndReset(
  campaignId: string,
  climate: Climate,
  presetId: string,
): void {
  const wasSelected = useAmbientPresetStore.getState().getSelectedPresetId(climate) === presetId
  useCampaignStore.getState().deleteAmbientPreset(campaignId, climate.id, presetId)
  if (wasSelected) {
    const defaultLayers = climate.ambientLayers ?? []
    AmbientEngine.getInstance().applyPresetLayers(climate.id, defaultLayers)
  }
}
