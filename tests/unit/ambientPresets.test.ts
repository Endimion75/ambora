import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { Campaign, Climate } from '../../src/shared/types'
import {
  DEFAULT_AMBIENT_PRESET_NAME,
  capturePresetLayers,
  hasUnsavedPresetChanges,
  resolveAmbientLayersWithPreset,
  validateAmbientPresetName,
} from '../../src/shared/ambientPresets'
import {
  validateCampaignsForPersistence,
  validateSingleCampaign,
} from '../../src/shared/campaignValidation'
import { validateCampaignExportPayload } from '../../src/main/campaignImportExport'
import {
  deserializeCampaignFromImport,
  serializeCampaignForExport,
} from '../../src/renderer/src/lib/campaignExport'

const mockApi = {
  getCampaigns: vi.fn(),
  saveCampaigns: vi.fn(),
}

vi.stubGlobal('window', { api: mockApi })

let useCampaignStore: typeof import('../../src/renderer/src/store/campaignStore').useCampaignStore
let useAmbientPresetStore: typeof import('../../src/renderer/src/store/ambientPresetStore').useAmbientPresetStore
let applyClimatePresetSelection: typeof import('../../src/renderer/src/lib/applyAmbientPreset').applyClimatePresetSelection
let saveCurrentClimatePreset: typeof import('../../src/renderer/src/lib/applyAmbientPreset').saveCurrentClimatePreset
let deleteClimatePresetAndReset: typeof import('../../src/renderer/src/lib/applyAmbientPreset').deleteClimatePresetAndReset

beforeEach(async () => {
  vi.resetModules()
  mockApi.getCampaigns.mockReset()
  mockApi.saveCampaigns.mockReset()
  mockApi.saveCampaigns.mockResolvedValue({ ok: true })

  const campaignMod = await import('../../src/renderer/src/store/campaignStore')
  const presetMod = await import('../../src/renderer/src/store/ambientPresetStore')
  const applyMod = await import('../../src/renderer/src/lib/applyAmbientPreset')

  useCampaignStore = campaignMod.useCampaignStore
  useAmbientPresetStore = presetMod.useAmbientPresetStore
  applyClimatePresetSelection = applyMod.applyClimatePresetSelection
  saveCurrentClimatePreset = applyMod.saveCurrentClimatePreset
  deleteClimatePresetAndReset = applyMod.deleteClimatePresetAndReset
})

function setupClimateWithLayers(): {
  campaignId: string
  climateId: string
  windId: string
  birdsId: string
} {
  const campaign = useCampaignStore.getState().createCampaign('Curse of Strahd')
  const climate = useCampaignStore.getState().createClimate(campaign.id, 'Forest')!
  const wind = useCampaignStore
    .getState()
    .createAmbientLayer(campaign.id, climate.id, 'Wind', [
      { title: 'wind.wav', localFilePath: '/sfx/wind.wav', duration: 12 },
    ])!
  const birds = useCampaignStore.getState().createAmbientLayer(campaign.id, climate.id, 'Birds', [
    { title: 'bird1.wav', localFilePath: '/sfx/bird1.wav', duration: 2 },
    { title: 'bird2.wav', localFilePath: '/sfx/bird2.wav', duration: 3 },
  ])!
  useCampaignStore.getState().updateAmbientLayer(campaign.id, climate.id, birds.id, {
    mode: 'random',
    enabled: true,
    volume: 45,
    minDelaySec: 8,
    maxDelaySec: 20,
    pitchVariation: 5,
    clipOrder: 'shuffle',
  })
  return { campaignId: campaign.id, climateId: climate.id, windId: wind.id, birdsId: birds.id }
}

function getClimate(campaignId: string, climateId: string): Climate {
  const campaign = useCampaignStore
    .getState()
    .campaigns.find((candidate: Campaign) => candidate.id === campaignId)!
  return campaign.climates.find((climate) => climate.id === climateId)!
}

describe('preset name validation and Default protection', () => {
  it('rejects empty names, reserved Default in any case, and case-only duplicates', () => {
    const existing = [
      { id: 'p-1', name: 'Storm', layers: {} },
      { id: 'p-2', name: 'Quiet Night', layers: {} },
    ]

    expect(validateAmbientPresetName('', existing).status).toBe('empty')
    expect(validateAmbientPresetName('   ', existing).status).toBe('empty')
    expect(validateAmbientPresetName(DEFAULT_AMBIENT_PRESET_NAME, existing).status).toBe('reserved')
    expect(validateAmbientPresetName('default', existing).status).toBe('reserved')
    expect(validateAmbientPresetName('  DEFAULT  ', existing).status).toBe('reserved')

    const conflict = validateAmbientPresetName('storm', existing)
    expect(conflict.status).toBe('case-conflict')

    const exact = validateAmbientPresetName(' Storm ', existing)
    expect(exact.status).toBe('existing')
    if (exact.status === 'existing') {
      expect(exact.existing.id).toBe('p-1')
    }

    const fresh = validateAmbientPresetName('Heavy Fog', existing)
    expect(fresh).toEqual({ status: 'new', name: 'Heavy Fog' })
  })
})

describe('preset creation, updating, deletion, selection, and protection', () => {
  it('creates, updates (only with overwrite confirmation), selects, and deletes presets without deleting layers', () => {
    const { campaignId, climateId, windId, birdsId } = setupClimateWithLayers()
    const initialClimate = getClimate(campaignId, climateId)

    // Save a new preset from the current configuration
    const created = saveCurrentClimatePreset(campaignId, initialClimate, 'Storm')
    expect(created.ok).toBe(true)
    if (!created.ok) return
    expect(created.updated).toBe(false)
    expect(created.preset.name).toBe('Storm')
    expect(
      useAmbientPresetStore.getState().getSelectedPresetId(getClimate(campaignId, climateId)),
    ).toBe(created.preset.id)

    // Editing while a named preset is selected modifies only the working draft,
    // leaving both Default and the saved preset untouched.
    useAmbientPresetStore.getState().updateDraftLayer(getClimate(campaignId, climateId), windId, {
      volume: 90,
      pitchVariation: 10,
    })
    useAmbientPresetStore.getState().updateDraftLayer(getClimate(campaignId, climateId), birdsId, {
      enabled: false,
      mode: 'oneshot',
      minDelaySec: 3,
      maxDelaySec: 6,
      clipOrder: 'sequential',
    })

    const climateWhileDirty = getClimate(campaignId, climateId)
    expect(useAmbientPresetStore.getState().hasUnsavedChanges(climateWhileDirty)).toBe(true)

    // Default layer settings are untouched
    expect(climateWhileDirty.ambientLayers?.find((l) => l.id === windId)?.volume).toBe(60)
    expect(climateWhileDirty.ambientLayers?.find((l) => l.id === birdsId)?.enabled).toBe(true)
    expect(climateWhileDirty.ambientLayers?.find((l) => l.id === birdsId)?.mode).toBe('random')

    // Saved preset is untouched until explicit Save
    const savedBeforeCommit = climateWhileDirty.ambientPresets?.find(
      (p) => p.id === created.preset.id,
    )
    expect(savedBeforeCommit?.layers[windId].volume).toBe(60)
    expect(savedBeforeCommit?.layers[birdsId].enabled).toBe(true)

    // Resolved working layers reflect the unsaved edits
    const workingLayers = useAmbientPresetStore.getState().resolveLayers(climateWhileDirty)
    expect(workingLayers.find((l) => l.id === windId)?.volume).toBe(90)
    expect(workingLayers.find((l) => l.id === birdsId)?.mode).toBe('oneshot')

    // Overwriting an existing preset without confirmation fails safely
    const rejectedOverwrite = saveCurrentClimatePreset(campaignId, climateWhileDirty, 'Storm')
    expect(rejectedOverwrite.ok).toBe(false)

    // Case-only duplicate is rejected even with allowOverwrite
    const rejectedCase = saveCurrentClimatePreset(campaignId, climateWhileDirty, 'storm', {
      allowOverwrite: true,
    })
    expect(rejectedCase.ok).toBe(false)

    // Explicit confirmed overwrite commits working edits and clears dirty state
    const updated = saveCurrentClimatePreset(campaignId, climateWhileDirty, 'Storm', {
      allowOverwrite: true,
    })
    expect(updated.ok).toBe(true)
    if (!updated.ok) return
    expect(updated.updated).toBe(true)
    expect(updated.preset.id).toBe(created.preset.id)

    const climateAfterUpdate = getClimate(campaignId, climateId)
    expect(useAmbientPresetStore.getState().hasUnsavedChanges(climateAfterUpdate)).toBe(false)
    expect(climateAfterUpdate.ambientPresets).toHaveLength(1)
    expect(climateAfterUpdate.ambientPresets![0].layers[windId].volume).toBe(90)
    expect(climateAfterUpdate.ambientPresets![0].layers[birdsId].mode).toBe('oneshot')
    // Default is STILL untouched
    expect(climateAfterUpdate.ambientLayers?.find((l) => l.id === windId)?.volume).toBe(60)

    // Deleting the selected preset returns to Default without deleting any layers or clips
    deleteClimatePresetAndReset(campaignId, climateAfterUpdate, created.preset.id)
    const climateAfterDelete = getClimate(campaignId, climateId)
    expect(climateAfterDelete.ambientPresets).toBeUndefined()
    expect(climateAfterDelete.ambientLayers).toHaveLength(2)
    expect(climateAfterDelete.ambientLayers![0].clips).toHaveLength(1)
    expect(climateAfterDelete.ambientLayers![1].clips).toHaveLength(2)
    expect(useAmbientPresetStore.getState().getSelectedPresetId(climateAfterDelete)).toBeNull()
  })

  it('clears the unsaved indicator when draft edits are reverted to saved values', () => {
    const { campaignId, climateId, windId } = setupClimateWithLayers()
    const created = saveCurrentClimatePreset(campaignId, getClimate(campaignId, climateId), 'Calm')
    expect(created.ok).toBe(true)

    const climate = getClimate(campaignId, climateId)
    useAmbientPresetStore.getState().updateDraftLayer(climate, windId, { volume: 25 })
    expect(useAmbientPresetStore.getState().hasUnsavedChanges(climate)).toBe(true)

    useAmbientPresetStore.getState().updateDraftLayer(climate, windId, { volume: 60 })
    expect(useAmbientPresetStore.getState().hasUnsavedChanges(climate)).toBe(false)
  })

  it('keeps selected preset per climate during a session and resets to Default on reload', async () => {
    const { campaignId, climateId } = setupClimateWithLayers()
    const secondClimate = useCampaignStore.getState().createClimate(campaignId, 'Tavern')!
    const created = saveCurrentClimatePreset(campaignId, getClimate(campaignId, climateId), 'Storm')
    expect(created.ok).toBe(true)
    if (!created.ok) return

    // Selecting Default on another climate leaves the first climate's selection intact
    applyClimatePresetSelection(secondClimate, null)
    expect(
      useAmbientPresetStore.getState().getSelectedPresetId(getClimate(campaignId, climateId)),
    ).toBe(created.preset.id)

    // Reloading campaigns (app restart) initializes climates to Default while keeping saved presets
    const persisted = useCampaignStore.getState().campaigns
    mockApi.getCampaigns.mockResolvedValue({ campaigns: persisted })
    await useCampaignStore.getState().loadCampaigns()

    const reloadedClimate = getClimate(campaignId, climateId)
    expect(reloadedClimate.ambientPresets?.map((p) => p.name)).toEqual(['Storm'])
    expect(useAmbientPresetStore.getState().getSelectedPresetId(reloadedClimate)).toBeNull()
  })
})

describe('preset reference integrity across structural edits and duplication', () => {
  it('newly added layers inherit Default settings in existing presets', () => {
    const { campaignId, climateId, windId } = setupClimateWithLayers()
    const saved = saveCurrentClimatePreset(campaignId, getClimate(campaignId, climateId), 'Quiet')
    expect(saved.ok).toBe(true)
    if (!saved.ok) return

    const rain = useCampaignStore
      .getState()
      .createAmbientLayer(campaignId, climateId, 'Rain', [
        { title: 'rain.wav', localFilePath: '/sfx/rain.wav' },
      ])!
    useCampaignStore.getState().updateAmbientLayer(campaignId, climateId, rain.id, {
      volume: 35,
      enabled: false,
    })

    const climate = getClimate(campaignId, climateId)
    const resolved = resolveAmbientLayersWithPreset(climate, saved.preset.id)
    const resolvedRain = resolved.find((l) => l.id === rain.id)!
    expect(resolvedRain.volume).toBe(35)
    expect(resolvedRain.enabled).toBe(false)
    expect(resolved.find((l) => l.id === windId)?.volume).toBe(60)
    expect(hasUnsavedPresetChanges(climate, saved.preset.id, {})).toBe(false)
  })

  it('prunes deleted layer references from all presets and working drafts', () => {
    const { campaignId, climateId, windId, birdsId } = setupClimateWithLayers()
    const saved = saveCurrentClimatePreset(campaignId, getClimate(campaignId, climateId), 'Storm')
    expect(saved.ok).toBe(true)
    if (!saved.ok) return

    useAmbientPresetStore
      .getState()
      .updateDraftLayer(getClimate(campaignId, climateId), birdsId, { volume: 10 })

    useCampaignStore.getState().deleteAmbientLayer(campaignId, climateId, birdsId)

    const climate = getClimate(campaignId, climateId)
    expect(climate.ambientPresets![0].layers).not.toHaveProperty(birdsId)
    expect(climate.ambientPresets![0].layers).toHaveProperty(windId)
    expect(useAmbientPresetStore.getState().sessions[climateId]?.draftLayers).not.toHaveProperty(
      birdsId,
    )
  })

  it('preserves preset associations after reordering ambient layers', () => {
    const { campaignId, climateId, windId, birdsId } = setupClimateWithLayers()
    const base = getClimate(campaignId, climateId)
    const customSnapshot = capturePresetLayers(base.ambientLayers!)
    customSnapshot[windId] = { ...customSnapshot[windId], volume: 15, enabled: false }
    customSnapshot[birdsId] = { ...customSnapshot[birdsId], volume: 85, mode: 'loop' }

    const saved = useCampaignStore
      .getState()
      .saveAmbientPreset(campaignId, climateId, 'Reversed', customSnapshot)
    expect(saved.ok).toBe(true)
    if (!saved.ok) return

    useCampaignStore.getState().reorderAmbientLayers(campaignId, climateId, [birdsId, windId])

    const climate = getClimate(campaignId, climateId)
    const resolved = resolveAmbientLayersWithPreset(climate, saved.preset.id)
    expect(resolved.map((l) => l.id)).toEqual([birdsId, windId])
    expect(resolved.find((l) => l.id === windId)?.volume).toBe(15)
    expect(resolved.find((l) => l.id === windId)?.enabled).toBe(false)
    expect(resolved.find((l) => l.id === birdsId)?.volume).toBe(85)
    expect(resolved.find((l) => l.id === birdsId)?.mode).toBe('loop')
  })

  it('remaps preset layer references cleanly when duplicating a climate', () => {
    const { campaignId, climateId, windId, birdsId } = setupClimateWithLayers()
    const base = getClimate(campaignId, climateId)
    const snapshot = capturePresetLayers(base.ambientLayers!)
    snapshot[windId] = { ...snapshot[windId], volume: 95, pitchVariation: 12 }
    snapshot[birdsId] = { ...snapshot[birdsId], enabled: false, mode: 'oneshot' }

    const saved = useCampaignStore
      .getState()
      .saveAmbientPreset(campaignId, climateId, 'Tempest', snapshot)
    expect(saved.ok).toBe(true)
    if (!saved.ok) return

    const duplicate = useCampaignStore.getState().duplicateClimate(campaignId, climateId)!
    expect(duplicate.id).not.toBe(climateId)
    expect(duplicate.ambientPresets).toHaveLength(1)

    const dupPreset = duplicate.ambientPresets![0]
    expect(dupPreset.id).not.toBe(saved.preset.id)
    expect(dupPreset.name).toBe('Tempest')

    const dupWind = duplicate.ambientLayers!.find((l) => l.name === 'Wind')!
    const dupBirds = duplicate.ambientLayers!.find((l) => l.name === 'Birds')!
    expect(dupWind.id).not.toBe(windId)
    expect(dupBirds.id).not.toBe(birdsId)
    expect(dupPreset.layers).not.toHaveProperty(windId)
    expect(dupPreset.layers).not.toHaveProperty(birdsId)
    expect(dupPreset.layers[dupWind.id]).toMatchObject({ volume: 95, pitchVariation: 12 })
    expect(dupPreset.layers[dupBirds.id]).toMatchObject({ enabled: false, mode: 'oneshot' })
  })
})

describe('persistence validation and export/import compatibility', () => {
  it('keeps existing campaigns without presets valid and omits ambientPresets on export', () => {
    const legacyCampaign: Campaign = {
      id: 'legacy-1',
      name: 'Legacy Campaign',
      climates: [
        {
          id: 'cl-1',
          name: 'Village',
          color: '#7B93F5',
          icon: 'Castle',
          order: 0,
          crossfadeDuration: 4,
          tracks: [],
          ambientLayers: [
            {
              id: 'layer-1',
              name: 'Wind',
              mode: 'loop',
              enabled: true,
              volume: 60,
              clipOrder: 'shuffle',
              minDelaySec: 10,
              maxDelaySec: 30,
              order: 0,
              clips: [],
            },
          ],
        },
      ],
      createdAt: '2025-01-01T00:00:00.000Z',
      updatedAt: '2025-01-01T00:00:00.000Z',
    }

    expect(validateSingleCampaign(legacyCampaign).ok).toBe(true)
    expect(validateCampaignsForPersistence([legacyCampaign]).ok).toBe(true)

    const json = serializeCampaignForExport(legacyCampaign, '0.10.0')
    expect(validateCampaignExportPayload(json).ok).toBe(true)
    const parsed = JSON.parse(json) as { campaign: { climates: { ambientPresets?: unknown }[] } }
    expect(parsed.campaign.climates[0].ambientPresets).toBeUndefined()

    const imported = deserializeCampaignFromImport(json)
    expect(imported.success).toBe(true)
    if (!imported.success) return
    expect(imported.campaign.climates[0].ambientPresets).toBeUndefined()
  })

  it('round-trips presets through .ambora export and import with regenerated layer IDs, even with duplicate layer names', () => {
    const { campaignId, climateId, windId, birdsId } = setupClimateWithLayers()
    // Give both layers the same name to prove export/import remapping does not rely on layer names
    useCampaignStore.getState().updateAmbientLayer(campaignId, climateId, birdsId, { name: 'Wind' })

    const climate = getClimate(campaignId, climateId)
    const snapshot = capturePresetLayers(climate.ambientLayers!)
    snapshot[windId] = {
      enabled: false,
      volume: 22,
      mode: 'loop',
      minDelaySec: 10,
      maxDelaySec: 30,
      pitchVariation: 7,
      clipOrder: 'random',
    }
    snapshot[birdsId] = {
      enabled: true,
      volume: 88,
      mode: 'random',
      minDelaySec: 4,
      maxDelaySec: 11,
      pitchVariation: 15,
      clipOrder: 'sequential',
    }

    const saved = useCampaignStore
      .getState()
      .saveAmbientPreset(campaignId, climateId, 'Ambush', snapshot)
    expect(saved.ok).toBe(true)

    const campaign = useCampaignStore.getState().campaigns[0]
    expect(validateCampaignsForPersistence([campaign]).ok).toBe(true)

    const json = serializeCampaignForExport(campaign, '0.10.0')
    expect(validateCampaignExportPayload(json).ok).toBe(true)

    const imported = deserializeCampaignFromImport(json)
    expect(imported.success).toBe(true)
    if (!imported.success) return

    const importedClimate = imported.campaign.climates[0]
    expect(importedClimate.ambientPresets).toHaveLength(1)
    const importedPreset = importedClimate.ambientPresets![0]
    expect(importedPreset.name).toBe('Ambush')
    expect(importedPreset.id).not.toBe(saved.ok ? saved.preset.id : '')

    const [impLayer0, impLayer1] = importedClimate.ambientLayers!
    expect(impLayer0.id).not.toBe(windId)
    expect(impLayer1.id).not.toBe(birdsId)
    expect(importedPreset.layers[impLayer0.id]).toEqual({
      enabled: false,
      volume: 22,
      mode: 'loop',
      minDelaySec: 10,
      maxDelaySec: 30,
      pitchVariation: 7,
      clipOrder: 'random',
    })
    expect(importedPreset.layers[impLayer1.id]).toEqual({
      enabled: true,
      volume: 88,
      mode: 'random',
      minDelaySec: 4,
      maxDelaySec: 11,
      pitchVariation: 15,
      clipOrder: 'sequential',
    })
  })

  it('rejects reserved Default and duplicate preset names in persistence and export/import validation', () => {
    const { windId } = setupClimateWithLayers()
    const baseCampaign = useCampaignStore.getState().campaigns[0]
    const validSettings = capturePresetLayers(baseCampaign.climates[0].ambientLayers!)[windId]

    const reservedCampaign: Campaign = {
      ...baseCampaign,
      climates: [
        {
          ...baseCampaign.climates[0],
          ambientPresets: [
            { id: 'p-default', name: 'default', layers: { [windId]: validSettings } },
          ],
        },
      ],
    }
    expect(validateCampaignsForPersistence([reservedCampaign]).ok).toBe(false)

    const duplicateCampaign: Campaign = {
      ...baseCampaign,
      climates: [
        {
          ...baseCampaign.climates[0],
          ambientPresets: [
            { id: 'p-1', name: 'Storm', layers: { [windId]: validSettings } },
            { id: 'p-2', name: 'STORM', layers: { [windId]: validSettings } },
          ],
        },
      ],
    }
    expect(validateCampaignsForPersistence([duplicateCampaign]).ok).toBe(false)

    const malformedExport = serializeCampaignForExport(reservedCampaign, '0.10.0')
    expect(validateCampaignExportPayload(malformedExport).ok).toBe(false)
    expect(deserializeCampaignFromImport(malformedExport).success).toBe(false)
  })
})
