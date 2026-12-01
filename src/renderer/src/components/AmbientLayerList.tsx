import { useLayoutEffect, useRef, useState } from 'react'
import { Plus, Upload, Waves } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { AmbientLayerRow } from '@/components/AmbientLayerRow'
import { useAmbientPresetStore } from '@/store/ambientPresetStore'
import { useCampaignStore } from '@/store/campaignStore'
import { ACCEPTED_AUDIO_EXTENSIONS, AMBIENT_DEFAULTS } from '@/lib/constants'
import {
  AMBIENT_LAYER_DRAG_TYPE,
  isInternalReorderDrag,
  moveItemId,
  reorderItemIds,
  type DropPosition,
} from '@/lib/reorderItems'
import { validateLocalAudioFile } from '@/lib/validateLocalAudio'
import type { ClimateNavigationRequest } from '@/lib/campaignSearch'
import type { AmbientLayerPresetSettings, Campaign, Climate } from '@/lib/types'
import { resolveAmbientLayersWithPreset } from '../../../shared/ambientPresets'

/** "wind-howling-loop.wav" → "wind-howling-loop" */
function nameFromFile(fileName: string): string {
  const dot = fileName.lastIndexOf('.')
  return dot === -1 ? fileName : fileName.slice(0, dot)
}

interface AmbientLayerListProps {
  campaign: Campaign
  climate: Climate
  navigationRequest?: ClimateNavigationRequest | null
  highlightedLayerId?: string
  highlightedClipId?: string
}

export function AmbientLayerList({
  campaign,
  climate,
  navigationRequest = null,
  highlightedLayerId,
  highlightedClipId,
}: AmbientLayerListProps): React.JSX.Element {
  const createAmbientLayer = useCampaignStore((s) => s.createAmbientLayer)
  const updateAmbientLayer = useCampaignStore((s) => s.updateAmbientLayer)
  const reorderAmbientLayers = useCampaignStore((s) => s.reorderAmbientLayers)
  const presetSession = useAmbientPresetStore((s) => s.sessions[climate.id])
  const updateDraftLayer = useAmbientPresetStore((s) => s.updateDraftLayer)
  const [isDragOver, setIsDragOver] = useState(false)
  const [draggedLayerId, setDraggedLayerId] = useState<string | null>(null)
  const [dropTarget, setDropTarget] = useState<{
    layerId: string
    position: DropPosition
  } | null>(null)
  const pendingKeyboardFocusRef = useRef<{
    layerId: string
    orderFingerprint: string
  } | null>(null)
  const gripRefs = useRef(new Map<string, HTMLButtonElement>())

  const selectedPresetId =
    presetSession?.selectedPresetId &&
    climate.ambientPresets?.some((preset) => preset.id === presetSession.selectedPresetId)
      ? presetSession.selectedPresetId
      : null

  const layers = [
    ...resolveAmbientLayersWithPreset(climate, selectedPresetId, presetSession?.draftLayers),
  ].sort((a, b) => a.order - b.order)

  function handleUpdateLayerSettings(
    layerId: string,
    updates: Partial<AmbientLayerPresetSettings>,
  ): void {
    if (selectedPresetId === null) {
      updateAmbientLayer(campaign.id, climate.id, layerId, updates)
    } else {
      updateDraftLayer(climate, layerId, updates)
    }
  }
  const atLimit = layers.length >= AMBIENT_DEFAULTS.maxLayers
  const copyTargets = campaign.climates
    .filter((cl) => cl.id !== climate.id)
    .sort((a, b) => a.order - b.order)
    .map((cl) => ({ id: cl.id, name: cl.name }))

  useLayoutEffect(() => {
    const pendingKeyboardFocus = pendingKeyboardFocusRef.current
    if (!pendingKeyboardFocus) return
    const orderFingerprint = layers.map((layer) => layer.id).join(',')
    if (orderFingerprint !== pendingKeyboardFocus.orderFingerprint) return
    gripRefs.current.get(pendingKeyboardFocus.layerId)?.focus({ preventScroll: true })
    pendingKeyboardFocusRef.current = null
  }, [layers])

  function clearDragState(): void {
    setDraggedLayerId(null)
    setDropTarget(null)
  }

  function handleReorderDrop(layerId: string, position: DropPosition): void {
    if (!draggedLayerId) {
      clearDragState()
      return
    }

    const currentIds = layers.map((layer) => layer.id)
    const reorderedIds = reorderItemIds(currentIds, draggedLayerId, layerId, position)
    clearDragState()
    if (reorderedIds.some((id, index) => id !== currentIds[index])) {
      reorderAmbientLayers(campaign.id, climate.id, reorderedIds)
    }
  }

  function handleKeyboardMove(layerId: string, offset: -1 | 1): void {
    const currentIds = layers.map((layer) => layer.id)
    const reorderedIds = moveItemId(currentIds, layerId, offset)
    if (reorderedIds.some((id, index) => id !== currentIds[index])) {
      pendingKeyboardFocusRef.current = { layerId, orderFingerprint: reorderedIds.join(',') }
      reorderAmbientLayers(campaign.id, climate.id, reorderedIds)
    }
  }

  function handleAddLayer(): void {
    if (!createAmbientLayer(campaign.id, climate.id, 'New Layer')) {
      toast.error(`A climate can have at most ${String(AMBIENT_DEFAULTS.maxLayers)} ambient layers`)
    }
  }

  /**
   * Dropping files here creates one Loop layer per file. A single dropped file is
   * nearly always a bed (wind, rain, murmur); clips that belong together as
   * variations get dropped onto an expanded layer instead.
   */
  async function handleDropFiles(files: File[]): Promise<void> {
    const audioFiles = files.filter((f) => {
      const ext = f.name.substring(f.name.lastIndexOf('.')).toLowerCase()
      return ACCEPTED_AUDIO_EXTENSIONS.includes(ext)
    })

    let created = 0
    let hitLimit = false
    for (const file of audioFiles) {
      const validated = await validateLocalAudioFile(file)
      if (!validated) continue
      const layer = createAmbientLayer(campaign.id, climate.id, nameFromFile(file.name), [
        {
          title: validated.title,
          localFilePath: validated.localFilePath,
          duration: validated.duration,
        },
      ])
      if (!layer) {
        hitLimit = true
        break
      }
      created++
    }

    if (created > 0) {
      toast.success(`${String(created)} ambient layer${created > 1 ? 's' : ''} added`)
    }
    if (hitLimit) {
      toast.error(`A climate can have at most ${String(AMBIENT_DEFAULTS.maxLayers)} ambient layers`)
    }
  }

  function handleDragOver(e: React.DragEvent): void {
    if (isInternalReorderDrag(e.dataTransfer.types)) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'copy'
    setIsDragOver(true)
  }

  function handleDragLeave(e: React.DragEvent): void {
    e.preventDefault()
    if (!e.currentTarget.contains(e.relatedTarget as Node)) {
      setIsDragOver(false)
    }
  }

  function handleDrop(e: React.DragEvent): void {
    if (isInternalReorderDrag(e.dataTransfer.types)) return
    e.preventDefault()
    setIsDragOver(false)
    void handleDropFiles(Array.from(e.dataTransfer.files))
  }

  return (
    <div>
      <div className="mb-2 flex items-center justify-between">
        <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-text-tertiary">
          Ambient Layers ({layers.length})
        </p>
        <Button variant="ghost" size="xs" onClick={handleAddLayer} disabled={atLimit}>
          <Plus className="size-3" />
          Add Layer
        </Button>
      </div>

      <div
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        className="relative"
      >
        {isDragOver && (
          <div className="absolute inset-0 z-10 flex items-center justify-center rounded-md border-2 border-dashed border-accent bg-accent-muted/20">
            <div className="flex flex-col items-center gap-1">
              <Upload className="size-5 text-accent" />
              <span className="text-[12px] font-medium text-accent">
                Drop audio files to add layers
              </span>
            </div>
          </div>
        )}

        {layers.length === 0 ? (
          <div className="flex flex-col items-center gap-2 py-8 text-text-tertiary">
            <Waves className="size-8" />
            <p className="text-[13px]">No ambient layers yet</p>
            <p className="max-w-[380px] text-center text-[12px]">
              Layers play under the music: wind looping, birds every 8&ndash;20 seconds, a raven
              when you tap it. Drop audio files here to start.
            </p>
          </div>
        ) : (
          <div
            className="flex flex-col gap-1.5"
            onDragLeave={(event) => {
              if (!event.dataTransfer.types.includes(AMBIENT_LAYER_DRAG_TYPE)) return
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                setDropTarget(null)
              }
            }}
          >
            {layers.map((layer) => (
              <AmbientLayerRow
                key={layer.id}
                layer={layer}
                campaignId={campaign.id}
                climateId={climate.id}
                climateColor={climate.color}
                copyTargets={copyTargets}
                expandRequestId={
                  navigationRequest?.layerId === layer.id && navigationRequest.clipId
                    ? navigationRequest.requestId
                    : 0
                }
                isSearchHighlighted={highlightedLayerId === layer.id}
                highlightedClipId={
                  navigationRequest?.layerId === layer.id ? highlightedClipId : undefined
                }
                onUpdateLayerSettings={(updates) => handleUpdateLayerSettings(layer.id, updates)}
                gripRef={(element) => {
                  if (element) gripRefs.current.set(layer.id, element)
                  else gripRefs.current.delete(layer.id)
                }}
                isDragging={draggedLayerId === layer.id}
                dropPosition={dropTarget?.layerId === layer.id ? dropTarget.position : null}
                onDragStart={(event) => {
                  event.stopPropagation()
                  event.dataTransfer.effectAllowed = 'move'
                  event.dataTransfer.setData(AMBIENT_LAYER_DRAG_TYPE, layer.id)
                  const row = event.currentTarget.closest('[data-ambient-layer-row]')
                  if (row) {
                    event.dataTransfer.setDragImage(row, 20, 24)
                  }
                  setDraggedLayerId(layer.id)
                }}
                onDragEnd={clearDragState}
                onDragOver={(event) => {
                  if (!event.dataTransfer.types.includes(AMBIENT_LAYER_DRAG_TYPE)) return
                  event.preventDefault()
                  event.stopPropagation()
                  event.dataTransfer.dropEffect = 'move'
                  const bounds = event.currentTarget.getBoundingClientRect()
                  const position =
                    event.clientY < bounds.top + bounds.height / 2 ? 'before' : 'after'
                  setDropTarget({ layerId: layer.id, position })
                }}
                onDrop={(event) => {
                  if (!event.dataTransfer.types.includes(AMBIENT_LAYER_DRAG_TYPE)) return
                  event.preventDefault()
                  event.stopPropagation()
                  const bounds = event.currentTarget.getBoundingClientRect()
                  const position =
                    event.clientY < bounds.top + bounds.height / 2 ? 'before' : 'after'
                  handleReorderDrop(layer.id, position)
                }}
                onMoveUp={() => handleKeyboardMove(layer.id, -1)}
                onMoveDown={() => handleKeyboardMove(layer.id, 1)}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
