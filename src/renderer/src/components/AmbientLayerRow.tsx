import { useLayoutEffect, useRef, useState } from 'react'
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Copy,
  FolderOpen,
  GripVertical,
  Play,
  Plus,
  Square,
  Trash2,
  Waves,
} from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { WheelSlider } from '@/components/WheelSlider'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { AmbientActivity } from '@/components/AmbientActivity'
import { AmbientEngine } from '@/audio/AmbientEngine'
import { useAudioStore } from '@/store/audioStore'
import { useCampaignStore } from '@/store/campaignStore'
import { useDiagnosticsStore } from '@/store/diagnosticsStore'
import { useInlineEdit } from '@/hooks/useInlineEdit'
import { AMBIENT_DEFAULTS } from '@/lib/constants'
import { parseDelaySec } from '@/lib/parseDelaySec'
import {
  AMBIENT_CLIP_DRAG_TYPE,
  isInternalReorderDrag,
  moveItemId,
  reorderItemIds,
  type DropPosition,
} from '@/lib/reorderItems'
import { revealAudioInFolder } from '@/lib/showAudioInFolder'
import { cn, formatDuration } from '@/lib/utils'
import { validateLocalAudioFile, validateLocalAudioFilePath } from '@/lib/validateLocalAudio'
import type {
  AmbientClip,
  AmbientClipOrder,
  AmbientLayer,
  AmbientLayerPresetSettings,
  AmbientMode,
} from '@/lib/types'

type DelayField = 'minDelaySec' | 'maxDelaySec'

const MODES: { value: AmbientMode; label: string }[] = [
  { value: 'loop', label: 'Loop' },
  { value: 'random', label: 'Random' },
  { value: 'oneshot', label: 'One-shot' },
  { value: 'sequence', label: 'Sequence' },
]

const CLIP_ORDERS: { value: AmbientClipOrder; label: string; hint: string }[] = [
  { value: 'shuffle', label: 'Shuffle', hint: 'Every clip plays once before any repeats' },
  { value: 'random', label: 'Random', hint: 'Independent draw each time — may repeat' },
  { value: 'sequential', label: 'In order', hint: 'Clips play in list order' },
]

function modeSummary(layer: AmbientLayer): string {
  switch (layer.mode) {
    case 'loop':
      return 'Loop'
    case 'random':
      return `Random ${String(layer.minDelaySec)}–${String(layer.maxDelaySec)}s`
    case 'oneshot':
      return 'One-shot'
    case 'sequence':
      return 'Sequence'
  }
}

interface AmbientLayerRowProps {
  layer: AmbientLayer
  campaignId: string
  climateId: string
  climateColor: string
  /** Other climates in this campaign, for the "Copy to…" action. */
  copyTargets: { id: string; name: string }[]
  expandRequestId?: number
  isSearchHighlighted?: boolean
  highlightedClipId?: string
  /**
   * Routes non-structural playback parameter edits either to Default
   * (`campaignStore`) or to the selected named preset's working draft.
   */
  onUpdateLayerSettings: (updates: Partial<AmbientLayerPresetSettings>) => void
  gripRef: React.Ref<HTMLButtonElement>
  isDragging: boolean
  dropPosition: DropPosition | null
  onDragStart: (event: React.DragEvent<HTMLButtonElement>) => void
  onDragEnd: () => void
  onDragOver: (event: React.DragEvent<HTMLDivElement>) => void
  onDrop: (event: React.DragEvent<HTMLDivElement>) => void
  onMoveUp: () => void
  onMoveDown: () => void
}

export function AmbientLayerRow({
  layer,
  campaignId,
  climateId,
  climateColor,
  copyTargets,
  expandRequestId = 0,
  isSearchHighlighted = false,
  highlightedClipId,
  onUpdateLayerSettings,
  gripRef,
  isDragging,
  dropPosition,
  onDragStart,
  onDragEnd,
  onDragOver,
  onDrop,
  onMoveUp,
  onMoveDown,
}: AmbientLayerRowProps): React.JSX.Element {
  const {
    updateAmbientLayer,
    deleteAmbientLayer,
    addAmbientClips,
    removeAmbientClip,
    reorderAmbientClips,
  } = useCampaignStore()
  const copyAmbientLayer = useCampaignStore((s) => s.copyAmbientLayer)
  const auditioningLayerId = useAudioStore((s) => s.auditioningLayerId)
  const activeClimateId = useAudioStore((s) => s.activeClimateId)
  const isPlaying = useAudioStore((s) => s.isPlaying)
  const runtime = useAudioStore((s) => s.ambientRuntime[layer.id])
  const unplayable = useDiagnosticsStore((s) => s.unplayable)

  const [expandedState, setExpandedState] = useState<{
    requestId: number
    expanded: boolean
  }>({
    requestId: expandRequestId,
    expanded: expandRequestId > 0,
  })
  const expanded =
    expandedState.requestId === expandRequestId ? expandedState.expanded : expandRequestId > 0
  function setExpanded(next: boolean): void {
    setExpandedState({ requestId: expandRequestId, expanded: next })
  }
  const [isDragOver, setIsDragOver] = useState(false)
  const [draggedClipId, setDraggedClipId] = useState<string | null>(null)
  const [clipDropTarget, setClipDropTarget] = useState<{
    clipId: string
    position: DropPosition
  } | null>(null)
  const [delayDrafts, setDelayDrafts] = useState<Partial<Record<DelayField, string>>>({})
  const [focusedDelay, setFocusedDelay] = useState<DelayField | null>(null)
  const pendingClipFocusRef = useRef<{
    clipId: string
    orderFingerprint: string
  } | null>(null)
  const clipGripRefs = useRef(new Map<string, HTMLButtonElement>())

  const isAuditioning = auditioningLayerId === layer.id
  // The editor authors defaults; when this climate happens to be the live one,
  // edits are also pushed to the running stack so the GM hears them immediately.
  const isLive = activeClimateId === climateId
  // Runtime state wins for the meter: the phone may have toggled this layer off
  // for the session without touching the stored default shown by the row.
  const isScenePlaying = isLive && isPlaying
  // The editor displays the configured layer values (Default or the selected
  // preset's working configuration). Temporary Live adjustments in ActiveSounds
  // or on the phone remote live in `ambientRuntime` and never overwrite presets
  // or authored defaults.
  const configuredEnabled = layer.enabled
  const configuredVolume = layer.volume
  const liveEnabled = runtime?.enabled ?? layer.enabled
  const clips = [...layer.clips].sort((a, b) => a.order - b.order)
  const clipOrderFingerprint = clips.map((clip) => clip.id).join(',')
  const brokenClips = clips.filter((c) => unplayable[c.id])

  useLayoutEffect(() => {
    const pendingClipFocus = pendingClipFocusRef.current
    if (!pendingClipFocus) return
    if (clipOrderFingerprint !== pendingClipFocus.orderFingerprint) return
    clipGripRefs.current.get(pendingClipFocus.clipId)?.focus({ preventScroll: true })
    pendingClipFocusRef.current = null
  }, [clipOrderFingerprint])

  function clearClipDragState(): void {
    setDraggedClipId(null)
    setClipDropTarget(null)
  }

  function handleClipReorderDrop(targetClipId: string, position: DropPosition): void {
    if (!draggedClipId) {
      clearClipDragState()
      return
    }
    const currentIds = clips.map((clip) => clip.id)
    const reorderedIds = reorderItemIds(currentIds, draggedClipId, targetClipId, position)
    clearClipDragState()
    if (reorderedIds.some((id, index) => id !== currentIds[index])) {
      reorderAmbientClips(campaignId, climateId, layer.id, reorderedIds)
    }
  }

  function handleClipKeyboardMove(clipId: string, offset: -1 | 1): void {
    const currentIds = clips.map((clip) => clip.id)
    const reorderedIds = moveItemId(currentIds, clipId, offset)
    if (reorderedIds.some((id, index) => id !== currentIds[index])) {
      pendingClipFocusRef.current = { clipId, orderFingerprint: reorderedIds.join(',') }
      reorderAmbientClips(campaignId, climateId, layer.id, reorderedIds)
    }
  }

  const {
    isEditing: nameIsEditing,
    editValue: nameEditValue,
    setEditValue: setNameEditValue,
    startEditing: startNameEditing,
    handleSave: handleNameSave,
    handleKeyDown: handleNameKeyDown,
    inputProps: nameInputProps,
  } = useInlineEdit({
    value: layer.name,
    onSave: (name) => updateAmbientLayer(campaignId, climateId, layer.id, { name }),
  })

  function handleToggleEnabled(): void {
    const enabled = !configuredEnabled
    onUpdateLayerSettings({ enabled })
    if (isLive) AmbientEngine.getInstance().setLayerEnabled(layer.id, enabled)
  }

  function handleVolumeChange(volume: number): void {
    onUpdateLayerSettings({ volume })
    if (isLive) AmbientEngine.getInstance().setLayerVolume(layer.id, volume)
  }

  function handleAudition(): void {
    const engine = AmbientEngine.getInstance()
    if (isAuditioning) {
      engine.stopAudition()
    } else {
      void engine.auditionLayer(layer)
    }
  }

  function handleDelete(): void {
    if (isAuditioning) AmbientEngine.getInstance().stopAudition()
    deleteAmbientLayer(campaignId, climateId, layer.id)
  }

  async function handlePickClips(): Promise<void> {
    try {
      const filePaths = await window.api.pickAudioFiles({ multiple: true })
      if (!filePaths) return
      if (filePaths.length === 0) {
        toast.error('No supported audio files found')
        return
      }
      const added: Omit<AmbientClip, 'id' | 'order'>[] = []
      for (const filePath of filePaths) {
        const validated = await validateLocalAudioFilePath(filePath)
        if (!validated) continue
        added.push({
          title: validated.title,
          localFilePath: validated.localFilePath,
          duration: validated.duration,
        })
      }
      if (added.length > 0) {
        addAmbientClips(campaignId, climateId, layer.id, added)
      }
    } catch {
      toast.error('Could not open audio file picker')
    }
  }

  async function handleFiles(files: FileList | File[] | null): Promise<void> {
    if (!files) return
    const added: Omit<AmbientClip, 'id' | 'order'>[] = []
    for (const file of Array.from(files)) {
      const validated = await validateLocalAudioFile(file)
      if (!validated) continue
      added.push({
        title: validated.title,
        localFilePath: validated.localFilePath,
        duration: validated.duration,
      })
    }
    if (added.length > 0) {
      addAmbientClips(campaignId, climateId, layer.id, added)
    }
  }

  function handleDrop(e: React.DragEvent): void {
    if (isInternalReorderDrag(e.dataTransfer.types)) return
    e.preventDefault()
    e.stopPropagation()
    setIsDragOver(false)
    void handleFiles(e.dataTransfer.files)
  }

  function clearDelayDraft(field: DelayField): void {
    setDelayDrafts((prev) => {
      if (prev[field] === undefined) return prev
      const next = { ...prev }
      delete next[field]
      return next
    })
  }

  function commitDelay(field: DelayField, raw: string): void {
    const parsed = parseDelaySec(raw, {
      min: AMBIENT_DEFAULTS.minDelayBound,
      max: AMBIENT_DEFAULTS.maxDelayBound,
    })
    if (parsed === null) {
      clearDelayDraft(field)
      return
    }
    onUpdateLayerSettings({ [field]: parsed })
    clearDelayDraft(field)
  }

  const delayInput = (field: DelayField, label: string): React.JSX.Element => (
    <label className="flex items-center gap-2">
      <span className="text-[11px] text-text-tertiary">{label}</span>
      <Input
        type="number"
        min={AMBIENT_DEFAULTS.minDelayBound}
        max={AMBIENT_DEFAULTS.maxDelayBound}
        value={
          focusedDelay === field && delayDrafts[field] !== undefined
            ? delayDrafts[field]
            : String(layer[field])
        }
        onFocus={() => {
          setFocusedDelay(field)
          setDelayDrafts((prev) => ({ ...prev, [field]: String(layer[field]) }))
        }}
        onChange={(e) => {
          setDelayDrafts((prev) => ({ ...prev, [field]: e.target.value }))
        }}
        onBlur={() => {
          const raw = delayDrafts[field] ?? String(layer[field])
          commitDelay(field, raw)
          setFocusedDelay(null)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.currentTarget.blur()
          }
        }}
        className="h-7 w-[72px] text-[13px]"
      />
    </label>
  )

  return (
    <div
      data-ambient-layer-row
      data-ambient-layer-id={layer.id}
      onDragOver={onDragOver}
      onDrop={onDrop}
      className={cn(
        'rounded-md border border-border-subtle bg-surface-1',
        isDragging && 'opacity-40',
        isSearchHighlighted && 'ring-1 ring-accent',
      )}
      style={{
        boxShadow:
          dropPosition === 'before'
            ? 'inset 0 2px 0 var(--color-accent)'
            : dropPosition === 'after'
              ? 'inset 0 -2px 0 var(--color-accent)'
              : undefined,
      }}
    >
      {/* Collapsed row — everything needed to judge a layer at a glance */}
      <div className="flex h-12 min-w-0 items-center gap-2 px-2">
        <button
          ref={gripRef}
          type="button"
          draggable
          onDragStart={onDragStart}
          onDragEnd={onDragEnd}
          className="flex size-5 shrink-0 cursor-grab items-center justify-center rounded text-text-tertiary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent active:cursor-grabbing"
          aria-label={`Reorder ${layer.name}. Use up and down arrow keys to move it.`}
          onKeyDown={(event) => {
            if (event.key === 'ArrowUp') {
              event.preventDefault()
              onMoveUp()
            } else if (event.key === 'ArrowDown') {
              event.preventDefault()
              onMoveDown()
            }
          }}
        >
          <GripVertical className="size-3.5" />
        </button>

        <TooltipProvider>
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                role="switch"
                aria-checked={configuredEnabled}
                aria-label={`${configuredEnabled ? 'Disable' : 'Enable'} ${layer.name}`}
                onClick={handleToggleEnabled}
                className="flex size-6 shrink-0 items-center justify-center rounded-full transition-colors hover:bg-surface-3"
              >
                <span
                  className={cn(
                    'size-3 rounded-full border-2 transition-all',
                    configuredEnabled ? 'border-transparent' : 'border-text-tertiary',
                  )}
                  style={configuredEnabled ? { backgroundColor: climateColor } : undefined}
                />
              </button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={8}>
              <p>{configuredEnabled ? 'Included in this scene' : 'Not part of this scene'}</p>
            </TooltipContent>
          </Tooltip>
        </TooltipProvider>

        {nameIsEditing ? (
          <Input
            {...nameInputProps}
            value={nameEditValue}
            onChange={(e) => setNameEditValue(e.target.value)}
            onBlur={handleNameSave}
            onKeyDown={handleNameKeyDown}
            className="h-7 max-w-[200px] text-[13px]"
          />
        ) : (
          <button
            type="button"
            onClick={startNameEditing}
            className={cn(
              'min-w-0 flex-1 truncate text-left text-[13px] hover:text-accent',
              configuredEnabled ? 'text-text-primary' : 'text-text-tertiary',
            )}
          >
            {layer.name}
          </button>
        )}

        <AmbientActivity
          isLive={isScenePlaying}
          enabled={liveEnabled}
          sounding={runtime?.sounding ?? false}
          color={climateColor}
        />

        <span className="shrink-0 text-[11px] text-text-tertiary">{modeSummary(layer)}</span>

        {(layer.pitchVariation ?? 0) > 0 && (
          <span className="shrink-0 text-[11px] text-text-tertiary">
            Pitch ±{layer.pitchVariation}%
          </span>
        )}

        {clips.length === 0 ? (
          <TooltipProvider>
            <Tooltip>
              <TooltipTrigger asChild>
                <AlertTriangle className="size-3.5 shrink-0 text-warning" />
              </TooltipTrigger>
              <TooltipContent side="top" sideOffset={8}>
                <p>This layer has no clips and won&rsquo;t play</p>
              </TooltipContent>
            </Tooltip>
          </TooltipProvider>
        ) : brokenClips.length > 0 ? (
          <TooltipProvider>
            <Tooltip>
              <TooltipTrigger asChild>
                <AlertTriangle className="size-3.5 shrink-0 text-warning" />
              </TooltipTrigger>
              <TooltipContent side="top" sideOffset={8} className="max-w-[280px]">
                <p className="font-medium">
                  {brokenClips.length} of {clips.length} clips can&rsquo;t be played
                </p>
                <p className="text-text-secondary">{unplayable[brokenClips[0].id]?.reason}</p>
              </TooltipContent>
            </Tooltip>
          </TooltipProvider>
        ) : null}

        <WheelSlider
          value={[configuredVolume]}
          min={0}
          max={100}
          step={1}
          onValueChange={([val]) => handleVolumeChange(val)}
          aria-label={`${layer.name} volume`}
          className="w-[90px] shrink-0"
        />
        <span className="w-9 shrink-0 text-right text-[11px] text-text-tertiary">
          {configuredVolume}%
        </span>

        {/* Preview only — it auditions the layer whatever is playing, and says
            nothing about scene state. That's the meter's job, so it stays
            neutral until it's actually previewing. */}
        <TooltipProvider>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-xs"
                className={cn(
                  'shrink-0',
                  isAuditioning ? 'text-accent' : 'text-text-tertiary hover:text-text-primary',
                )}
                disabled={clips.length === 0}
                onClick={handleAudition}
                aria-label={
                  isAuditioning ? `Stop previewing ${layer.name}` : `Preview ${layer.name}`
                }
              >
                {isAuditioning ? <Square className="size-3.5" /> : <Play className="size-3.5" />}
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={8}>
              <p>{isAuditioning ? 'Stop preview' : 'Preview this layer'}</p>
            </TooltipContent>
          </Tooltip>
        </TooltipProvider>

        <Button
          variant="ghost"
          size="icon-xs"
          className="shrink-0 text-text-tertiary"
          onClick={() => setExpanded(!expanded)}
          aria-label={expanded ? 'Collapse layer settings' : 'Expand layer settings'}
          aria-expanded={expanded}
        >
          {expanded ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
        </Button>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon-xs"
              className="shrink-0 text-text-tertiary"
              aria-label={`More actions for ${layer.name}`}
            >
              <Copy className="size-3.5" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {copyTargets.length === 0 ? (
              <DropdownMenuItem disabled>No other climates</DropdownMenuItem>
            ) : (
              copyTargets.map((target) => (
                <DropdownMenuItem
                  key={target.id}
                  onClick={() => copyAmbientLayer(campaignId, climateId, layer.id, target.id)}
                >
                  Copy to &ldquo;{target.name}&rdquo;
                </DropdownMenuItem>
              ))
            )}
          </DropdownMenuContent>
        </DropdownMenu>

        <Button
          variant="ghost"
          size="icon-xs"
          className="shrink-0 text-text-tertiary hover:text-danger"
          onClick={handleDelete}
          aria-label={`Delete ${layer.name}`}
        >
          <Trash2 className="size-3.5" />
        </Button>
      </div>

      {/* Expanded settings */}
      {expanded && (
        <div className="flex flex-col gap-4 border-t border-border-subtle px-4 py-4">
          <div className="flex flex-wrap items-center gap-6">
            <div className="flex items-center gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-[0.06em] text-text-tertiary">
                Mode
              </span>
              <div className="flex gap-1 rounded-md bg-surface-2 p-0.5">
                {MODES.map((mode) => (
                  <button
                    key={mode.value}
                    type="button"
                    onClick={() =>
                      onUpdateLayerSettings(
                        mode.value === 'sequence' && layer.mode !== 'sequence'
                          ? { mode: 'sequence', clipOrder: 'sequential' }
                          : { mode: mode.value },
                      )
                    }
                    className={cn(
                      'rounded px-2 py-1 text-[12px] transition-colors',
                      layer.mode === mode.value
                        ? 'bg-surface-3 text-text-primary'
                        : 'text-text-secondary hover:text-text-primary',
                    )}
                  >
                    {mode.label}
                  </button>
                ))}
              </div>
            </div>

            {layer.mode === 'random' && (
              <div className="flex items-center gap-3">
                {delayInput('minDelaySec', 'Every')}
                {delayInput('maxDelaySec', 'to')}
                <span className="text-[11px] text-text-tertiary">
                  seconds, measured after the clip ends
                </span>
              </div>
            )}
            {layer.mode === 'sequence' && (
              <span className="text-[11px] text-text-tertiary">
                {layer.clipOrder === 'sequential'
                  ? 'Plays each clip once in order when triggered'
                  : 'Plays each clip once when triggered'}
              </span>
            )}
            <label className="flex min-w-[220px] items-center gap-3">
              <span className="shrink-0 text-[11px] font-semibold uppercase tracking-[0.06em] text-text-tertiary">
                Pitch ±{layer.pitchVariation ?? 0}%
              </span>
              <WheelSlider
                min={0}
                max={20}
                step={1}
                value={[layer.pitchVariation ?? 0]}
                aria-label={`${layer.name} pitch variation percent`}
                onValueChange={([pitchVariation]) => onUpdateLayerSettings({ pitchVariation })}
              />
            </label>
          </div>

          {clips.length > 1 && (
            <div className="flex items-center gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-[0.06em] text-text-tertiary">
                Pick
              </span>
              <div className="flex gap-1 rounded-md bg-surface-2 p-0.5">
                {CLIP_ORDERS.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    title={option.hint}
                    onClick={() =>
                      onUpdateLayerSettings({
                        clipOrder: option.value,
                      })
                    }
                    className={cn(
                      'rounded px-2 py-1 text-[12px] transition-colors',
                      layer.clipOrder === option.value
                        ? 'bg-surface-3 text-text-primary'
                        : 'text-text-secondary hover:text-text-primary',
                    )}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div>
            <div className="mb-2 flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase tracking-[0.06em] text-text-tertiary">
                Clips ({clips.length})
              </span>
              <Button variant="ghost" size="xs" onClick={() => void handlePickClips()}>
                <Plus className="size-3" />
                Add Clips
              </Button>
            </div>

            <div
              onDragOver={(e) => {
                if (isInternalReorderDrag(e.dataTransfer.types)) return
                e.preventDefault()
                e.stopPropagation()
                e.dataTransfer.dropEffect = 'copy'
                setIsDragOver(true)
              }}
              onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node)) setIsDragOver(false)
              }}
              onDrop={handleDrop}
              className={cn(
                'rounded-md border-2 border-dashed transition-colors',
                isDragOver ? 'border-accent bg-accent-muted' : 'border-transparent',
              )}
            >
              {clips.length === 0 ? (
                <p className="py-4 text-center text-[12px] text-text-tertiary">
                  Drop audio files here to add clips
                </p>
              ) : (
                <div
                  className="flex flex-col gap-0.5"
                  onDragLeave={(event) => {
                    if (!event.dataTransfer.types.includes(AMBIENT_CLIP_DRAG_TYPE)) return
                    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                      setClipDropTarget(null)
                    }
                  }}
                >
                  {clips.map((clip) => {
                    const diagnostic = unplayable[clip.id]
                    const isClipDragging = draggedClipId === clip.id
                    const clipDropPosition =
                      clipDropTarget?.clipId === clip.id ? clipDropTarget.position : null
                    return (
                      <div
                        key={clip.id}
                        data-ambient-clip-row
                        data-ambient-clip-id={clip.id}
                        onDragOver={(event) => {
                          if (
                            !draggedClipId ||
                            !event.dataTransfer.types.includes(AMBIENT_CLIP_DRAG_TYPE)
                          ) {
                            return
                          }
                          event.preventDefault()
                          event.stopPropagation()
                          event.dataTransfer.dropEffect = 'move'
                          const bounds = event.currentTarget.getBoundingClientRect()
                          const position: DropPosition =
                            event.clientY < bounds.top + bounds.height / 2 ? 'before' : 'after'
                          setClipDropTarget({ clipId: clip.id, position })
                        }}
                        onDrop={(event) => {
                          if (
                            !draggedClipId ||
                            !event.dataTransfer.types.includes(AMBIENT_CLIP_DRAG_TYPE)
                          ) {
                            return
                          }
                          event.preventDefault()
                          event.stopPropagation()
                          const bounds = event.currentTarget.getBoundingClientRect()
                          const position: DropPosition =
                            event.clientY < bounds.top + bounds.height / 2 ? 'before' : 'after'
                          handleClipReorderDrop(clip.id, position)
                        }}
                        className={cn(
                          'group flex h-8 min-w-0 items-center gap-2 rounded px-2 hover:bg-surface-2',
                          isClipDragging && 'opacity-40',
                          highlightedClipId === clip.id && 'bg-accent-muted/40 ring-1 ring-accent',
                        )}
                        style={{
                          boxShadow:
                            clipDropPosition === 'before'
                              ? 'inset 0 2px 0 var(--color-accent)'
                              : clipDropPosition === 'after'
                                ? 'inset 0 -2px 0 var(--color-accent)'
                                : undefined,
                        }}
                      >
                        <button
                          ref={(element) => {
                            if (element) clipGripRefs.current.set(clip.id, element)
                            else clipGripRefs.current.delete(clip.id)
                          }}
                          type="button"
                          draggable
                          onDragStart={(event) => {
                            event.stopPropagation()
                            event.dataTransfer.effectAllowed = 'move'
                            event.dataTransfer.setData(AMBIENT_CLIP_DRAG_TYPE, clip.id)
                            const row = event.currentTarget.closest('[data-ambient-clip-row]')
                            if (row) {
                              event.dataTransfer.setDragImage(
                                row,
                                20,
                                row.getBoundingClientRect().height / 2,
                              )
                            }
                            setDraggedClipId(clip.id)
                          }}
                          onDragEnd={clearClipDragState}
                          onKeyDown={(event) => {
                            if (event.key === 'ArrowUp') {
                              event.preventDefault()
                              handleClipKeyboardMove(clip.id, -1)
                            } else if (event.key === 'ArrowDown') {
                              event.preventDefault()
                              handleClipKeyboardMove(clip.id, 1)
                            }
                          }}
                          className="flex size-5 shrink-0 cursor-grab items-center justify-center rounded text-text-tertiary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent active:cursor-grabbing"
                          aria-label={`Reorder ${clip.title}. Use up and down arrow keys to move it.`}
                        >
                          <GripVertical className="size-3.5" />
                        </button>
                        <Waves className="size-3.5 shrink-0 text-text-tertiary" />
                        <span className="min-w-0 flex-1 truncate text-[12px] text-text-secondary">
                          {clip.title}
                        </span>
                        {diagnostic && (
                          <TooltipProvider>
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <AlertTriangle className="size-3 shrink-0 text-warning" />
                              </TooltipTrigger>
                              <TooltipContent side="top" sideOffset={8} className="max-w-[280px]">
                                <p className="font-medium">This clip can&rsquo;t be played</p>
                                <p className="text-text-secondary">{diagnostic.reason}</p>
                              </TooltipContent>
                            </Tooltip>
                          </TooltipProvider>
                        )}
                        <span className="shrink-0 text-[11px] text-text-tertiary">
                          {formatDuration(clip.duration)}
                        </span>
                        {clip.localFilePath && (
                          <Button
                            variant="ghost"
                            size="icon-xs"
                            className="shrink-0 text-text-tertiary opacity-60 transition-opacity hover:text-text-primary group-hover:opacity-100 focus-visible:opacity-100"
                            onClick={() => void revealAudioInFolder(clip.localFilePath)}
                            title="Show in folder"
                            aria-label={`Show ${clip.title} in folder`}
                          >
                            <FolderOpen className="size-3" />
                          </Button>
                        )}
                        <Button
                          variant="ghost"
                          size="icon-xs"
                          className="shrink-0 text-text-tertiary hover:text-danger"
                          onClick={() =>
                            removeAmbientClip(campaignId, climateId, layer.id, clip.id)
                          }
                          aria-label={`Remove ${clip.title}`}
                        >
                          <Trash2 className="size-3" />
                        </Button>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
