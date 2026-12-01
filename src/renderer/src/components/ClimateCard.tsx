import { useState } from 'react'
import { Play, Square, AlertTriangle, Copy, Plus, Check, ChevronDown } from 'lucide-react'
import { Popover as PopoverPrimitive } from 'radix-ui'
import { toast } from 'sonner'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { ICON_MAP, type ClimateIconName } from '@/lib/iconMap'
import { ACCEPTED_AUDIO_EXTENSIONS } from '@/lib/constants'
import { useDiagnosticsStore } from '@/store/diagnosticsStore'
import { useAmbientPresetStore } from '@/store/ambientPresetStore'
import { useAudioStore } from '@/store/audioStore'
import { useCampaignStore } from '@/store/campaignStore'
import { AmbientEngine } from '@/audio/AmbientEngine'
import { applyClimatePresetSelection, saveCurrentClimatePreset } from '@/lib/applyAmbientPreset'
import { climateAudioIssues } from '@/lib/climateAudioIssues'
import type { Climate } from '@/lib/types'
import type { FadeAnimation } from '@/store/audioStore'
import {
  DEFAULT_AMBIENT_PRESET_NAME,
  hasUnsavedPresetChanges,
  resolveAmbientLayersWithPreset,
} from '../../../shared/ambientPresets'
import { isTrackEnabled } from '../../../shared/track'

interface ClimateCardProps {
  campaignId: string
  climate: Climate
  isActive: boolean
  isLive: boolean
  isFadingToSilence: boolean
  isSelected: boolean
  fadeAnimation?: FadeAnimation
  onClick: () => void
  onPlay: () => void
  onDuplicate: () => void
  onDropFiles: (climateId: string, files: File[]) => void | Promise<void>
  isReordering: boolean
  isReorderTarget: boolean
  onReorderDragStart: (climateId: string) => void
  onReorderDragEnter: (climateId: string) => void
  onReorderDrop: (climateId: string) => void
  onReorderDragEnd: () => void
}

function hasAudioFiles(dt: DataTransfer): boolean {
  for (const item of Array.from(dt.items)) {
    if (item.kind === 'file') {
      const ext = '.' + (item.type.split('/')[1] || '').toLowerCase()
      // Also check by common mime subtypes
      if (
        ACCEPTED_AUDIO_EXTENSIONS.some((ae) => ext === ae || item.type === `audio/${ae.slice(1)}`)
      ) {
        return true
      }
      // Fallback: allow any file during dragover, filter on drop
      return true
    }
  }
  return false
}

export function ClimateCard({
  campaignId,
  climate,
  isActive,
  isLive,
  isFadingToSilence,
  isSelected,
  fadeAnimation,
  onClick,
  onPlay,
  onDuplicate,
  onDropFiles,
  isReordering,
  isReorderTarget,
  onReorderDragStart,
  onReorderDragEnter,
  onReorderDrop,
  onReorderDragEnd,
}: ClimateCardProps): React.JSX.Element {
  const Icon = ICON_MAP[climate.icon as ClimateIconName]
  const showGlow = isActive || fadeAnimation?.direction === 'out'
  const unplayable = useDiagnosticsStore((s) => s.unplayable)
  const [isDragOver, setIsDragOver] = useState(false)
  const [ambientExpanded, setAmbientExpanded] = useState(false)
  const [pendingPresetSwitch, setPendingPresetSwitch] = useState<{
    presetId: string | null
    label: string
  } | null>(null)
  const updateAmbientLayer = useCampaignStore((s) => s.updateAmbientLayer)
  const ambientRuntime = useAudioStore((s) => s.ambientRuntime)
  const presetSession = useAmbientPresetStore((s) => s.sessions[climate.id])
  const presets = climate.ambientPresets ?? []
  const selectedPreset = presetSession?.selectedPresetId
    ? (presets.find((preset) => preset.id === presetSession.selectedPresetId) ?? null)
    : null
  const selectedPresetId = selectedPreset?.id ?? null
  const selectedPresetName = selectedPreset?.name ?? DEFAULT_AMBIENT_PRESET_NAME
  const hasUnsavedPreset = hasUnsavedPresetChanges(
    climate,
    selectedPresetId,
    presetSession?.draftLayers,
  )
  const ambientLayerCount = (climate.ambientLayers ?? []).length
  const ambientLayers = [
    ...resolveAmbientLayersWithPreset(climate, selectedPresetId, presetSession?.draftLayers),
  ].sort((a, b) => a.order - b.order)
  const issues = climateAudioIssues(climate, unplayable)
  const enabledTrackCount = climate.tracks.filter(isTrackEnabled).length
  // A climate can be ambience only — wind and birds with no score (or all music disabled).
  const canPlay = isActive || enabledTrackCount > 0 || ambientLayerCount > 0

  function handleAmbientToggle(layerId: string, enabled: boolean): void {
    if (isLive) {
      // Live toggles on an active card are temporary runtime adjustments and
      // must not silently overwrite Default or saved presets.
      AmbientEngine.getInstance().setLayerEnabled(layerId, enabled)
      return
    }
    if (selectedPresetId !== null) {
      useAmbientPresetStore.getState().updateDraftLayer(climate, layerId, { enabled })
    } else {
      updateAmbientLayer(campaignId, climate.id, layerId, { enabled })
    }
  }

  function requestPresetSwitch(presetId: string | null, label: string): void {
    if (presetId === selectedPresetId) return
    if (hasUnsavedPreset && selectedPreset) {
      setPendingPresetSwitch({ presetId, label })
      return
    }
    applyClimatePresetSelection(climate, presetId)
  }

  function handleDiscardAndSwitchPreset(): void {
    if (!pendingPresetSwitch) return
    const target = pendingPresetSwitch
    setPendingPresetSwitch(null)
    applyClimatePresetSelection(climate, target.presetId)
  }

  function handleSaveAndSwitchPreset(): void {
    if (!pendingPresetSwitch || !selectedPreset) return
    const target = pendingPresetSwitch
    setPendingPresetSwitch(null)
    const saved = saveCurrentClimatePreset(campaignId, climate, selectedPreset.name, {
      allowOverwrite: true,
    })
    if (!saved.ok) {
      toast.error(saved.error)
      return
    }
    applyClimatePresetSelection(climate, target.presetId)
    toast.success(`Preset "${saved.preset.name}" updated`)
  }

  function handleDragOver(e: React.DragEvent): void {
    e.preventDefault()
    e.stopPropagation()
    if (isReordering) {
      e.dataTransfer.dropEffect = 'move'
      return
    }
    if (hasAudioFiles(e.dataTransfer)) {
      e.dataTransfer.dropEffect = 'copy'
      setIsDragOver(true)
    }
  }

  function handleDragEnter(e: React.DragEvent): void {
    e.preventDefault()
    e.stopPropagation()
    if (isReordering) {
      onReorderDragEnter(climate.id)
      return
    }
    if (!hasAudioFiles(e.dataTransfer)) return
    setIsDragOver(true)
  }

  function handleDragLeave(e: React.DragEvent): void {
    e.preventDefault()
    e.stopPropagation()
    // Only leave if we're leaving the card entirely
    if (!e.currentTarget.contains(e.relatedTarget as Node)) {
      setIsDragOver(false)
    }
  }

  function handleDrop(e: React.DragEvent): void {
    e.preventDefault()
    e.stopPropagation()
    setIsDragOver(false)

    if (isReordering) {
      onReorderDrop(climate.id)
      return
    }

    const files = Array.from(e.dataTransfer.files).filter((f) => {
      const ext = f.name.substring(f.name.lastIndexOf('.')).toLowerCase()
      return ACCEPTED_AUDIO_EXTENSIONS.includes(ext)
    })

    if (files.length > 0) {
      onDropFiles(climate.id, files)
    }
  }

  return (
    <article
      draggable
      className={`group relative flex min-h-[120px] min-w-[200px] flex-col justify-between overflow-hidden rounded-md bg-surface-2 p-4 text-left transition-colors duration-150 hover:bg-surface-3 ${isReordering ? 'cursor-grabbing' : 'cursor-grab'}`}
      style={{
        borderLeft: `3px solid ${climate.color}B3`,
        outline: isReorderTarget
          ? `2px dashed ${climate.color}`
          : isSelected
            ? `2px solid ${climate.color}`
            : undefined,
        outlineOffset: isReorderTarget || isSelected ? '-2px' : undefined,
      }}
      onDragStart={(event) => {
        if ((event.target as HTMLElement).closest('[data-no-climate-drag]')) {
          event.preventDefault()
          return
        }
        event.dataTransfer.effectAllowed = 'move'
        event.dataTransfer.setData('application/x-ambora-climate', climate.id)
        onReorderDragStart(climate.id)
      }}
      onDragEnd={() => {
        setIsDragOver(false)
        onReorderDragEnd()
      }}
      onDragOver={handleDragOver}
      onDragEnter={handleDragEnter}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <button
        type="button"
        data-no-climate-drag
        className="absolute inset-0 z-0 rounded-md"
        aria-label={`${climate.name}, ${climate.tracks.length} ${climate.tracks.length === 1 ? 'track' : 'tracks'}${isActive ? ', playing' : ''}`}
        onClick={onClick}
      />
      <button
        type="button"
        data-no-climate-drag
        className="absolute top-2 right-2 z-20 flex size-7 items-center justify-center rounded text-text-tertiary opacity-0 transition-opacity hover:bg-surface-1 hover:text-text-primary group-hover:opacity-100 focus-visible:opacity-100"
        aria-label={`Duplicate ${climate.name}`}
        title="Duplicate climate"
        onClick={(event) => {
          event.stopPropagation()
          onDuplicate()
        }}
      >
        <Copy className="size-3.5" />
      </button>
      {/* Glow overlay — always rendered, opacity transitions via CSS */}
      <span
        className="pointer-events-none absolute inset-0 rounded-md"
        style={{
          boxShadow: `inset 0 0 0 1px ${climate.color}80`,
          opacity: showGlow ? 1 : 0,
          transition: 'opacity 400ms ease-out',
        }}
      />

      {/* Drag-over overlay */}
      {isDragOver && (
        <span className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-md border-2 border-dashed border-accent bg-accent-muted/30">
          <span className="text-[12px] font-medium text-accent">Drop to add tracks</span>
        </span>
      )}

      <div className="pointer-events-none relative z-10 flex flex-col gap-1.5">
        <div className="flex items-center gap-2">
          {Icon && <Icon className="size-6" style={{ color: climate.color }} />}
          <span className="text-[14px] font-semibold text-text-primary">{climate.name}</span>
          {/* Pulse dot — always rendered, opacity transitions */}
          <span
            className={`size-2 shrink-0 rounded-full ${isActive ? 'animate-pulse' : ''}`}
            style={{
              backgroundColor: climate.color,
              opacity: isActive ? 1 : 0,
              transition: 'opacity 400ms ease-out',
            }}
          />
        </div>
        <div className={`flex items-center gap-2 ${issues.total > 0 ? '' : 'pl-8'}`}>
          {issues.total > 0 && (
            <span
              className="pointer-events-auto shrink-0 rounded-full bg-warning/10 px-1.5 py-0.5 text-[10px] font-medium text-warning"
              title={issues.summary}
            >
              <span className="flex items-center gap-1">
                <AlertTriangle className="size-3" />
                {issues.total}
              </span>
            </span>
          )}
          <span className="text-[11px] text-text-tertiary">
            {climate.tracks.length} {climate.tracks.length === 1 ? 'track' : 'tracks'}
            {ambientLayerCount > 0 && ` · ${ambientLayerCount} ambient`}
          </span>
        </div>
      </div>
      <div className="relative z-10 flex items-center justify-between gap-1.5">
        <div className="flex min-w-0 items-center gap-1.5">
          {ambientLayerCount > 0 || presets.length > 0 ? (
            <PopoverPrimitive.Root open={ambientExpanded} onOpenChange={setAmbientExpanded}>
              <PopoverPrimitive.Trigger asChild>
                <button
                  type="button"
                  data-no-climate-drag
                  className="flex size-8 shrink-0 items-center justify-center rounded-full transition-colors hover:bg-surface-1"
                  style={{ backgroundColor: ambientExpanded ? `${climate.color}33` : undefined }}
                  aria-label={`${ambientExpanded ? 'Hide' : 'Show'} ambient controls for ${climate.name}`}
                  title="Ambient controls"
                  onClick={(event) => event.stopPropagation()}
                >
                  <Plus
                    className={`size-4 transition-transform ${ambientExpanded ? 'rotate-45' : ''}`}
                    style={{ color: climate.color }}
                  />
                </button>
              </PopoverPrimitive.Trigger>
              <PopoverPrimitive.Portal>
                <PopoverPrimitive.Content
                  side="top"
                  align="start"
                  sideOffset={8}
                  collisionPadding={12}
                  data-no-climate-drag
                  className="z-50 flex w-56 flex-col gap-1 rounded-md border bg-surface-2 p-2 shadow-lg outline-none"
                  style={{ borderColor: climate.color }}
                  onClick={(event) => event.stopPropagation()}
                >
                  {presets.length > 0 && (
                    <div className="mb-1 flex flex-col gap-1 border-b border-border-subtle pb-2">
                      <div className="flex items-center justify-between px-1.5">
                        <span className="text-[10px] font-semibold uppercase tracking-[0.06em] text-text-tertiary">
                          Preset
                        </span>
                        {hasUnsavedPreset && (
                          <span className="text-[10px] font-medium text-warning">Modified</span>
                        )}
                      </div>
                      <div className="flex max-h-32 flex-col gap-0.5 overflow-y-auto">
                        {[
                          { id: null as string | null, name: DEFAULT_AMBIENT_PRESET_NAME },
                          ...presets.map((preset) => ({ id: preset.id, name: preset.name })),
                        ].map((option) => {
                          const isSelected = option.id === selectedPresetId
                          return (
                            <button
                              key={option.id ?? 'default'}
                              type="button"
                              data-no-climate-drag
                              aria-pressed={isSelected}
                              className={`flex min-h-7 items-center gap-1.5 rounded px-1.5 text-left text-[12px] transition-colors ${
                                isSelected
                                  ? 'bg-surface-3 font-medium text-text-primary'
                                  : 'text-text-secondary hover:bg-surface-3 hover:text-text-primary'
                              }`}
                              onClick={(event) => {
                                event.stopPropagation()
                                requestPresetSwitch(option.id, option.name)
                              }}
                            >
                              <Check
                                className={`size-3 shrink-0 ${isSelected ? 'opacity-100' : 'opacity-0'}`}
                                style={isSelected ? { color: climate.color } : undefined}
                              />
                              <span className="min-w-0 flex-1 truncate">{option.name}</span>
                            </button>
                          )
                        })}
                      </div>
                    </div>
                  )}
                  {ambientLayers.map((layer) => {
                    const isTriggered = layer.mode === 'oneshot' || layer.mode === 'sequence'
                    const enabled = isLive
                      ? (ambientRuntime[layer.id]?.enabled ?? layer.enabled)
                      : layer.enabled
                    const sounding = ambientRuntime[layer.id]?.sounding ?? false
                    return (
                      <div
                        key={layer.id}
                        className="flex min-h-8 items-center gap-2 rounded px-1.5 text-[12px] text-text-secondary hover:bg-surface-3"
                      >
                        {isTriggered ? (
                          <button
                            type="button"
                            data-no-climate-drag
                            disabled={
                              !isActive || layer.clips.length === 0 || (!enabled && !sounding)
                            }
                            className="flex size-6 shrink-0 items-center justify-center rounded-full text-text-secondary transition-colors hover:bg-surface-3 hover:text-text-primary focus-visible:bg-surface-3 focus-visible:text-text-primary disabled:cursor-not-allowed disabled:opacity-40"
                            aria-label={`${sounding ? 'Stop' : 'Play'} ${layer.name}`}
                            title={`${sounding ? 'Stop' : 'Play'} ${layer.name}`}
                            onClick={(event) => {
                              event.stopPropagation()
                              if (sounding) AmbientEngine.getInstance().stopTriggeredLayer(layer.id)
                              else AmbientEngine.getInstance().triggerLayer(layer.id)
                            }}
                          >
                            {sounding ? (
                              <Square
                                className="size-3 fill-current"
                                style={{ color: climate.color }}
                              />
                            ) : (
                              <Play className="size-3.5" />
                            )}
                          </button>
                        ) : (
                          <button
                            type="button"
                            role="switch"
                            data-no-climate-drag
                            aria-checked={enabled}
                            aria-label={`${enabled ? 'Disable' : 'Enable'} ${layer.name}`}
                            className="flex size-6 shrink-0 items-center justify-center rounded-full hover:bg-surface-1"
                            onClick={(event) => {
                              event.stopPropagation()
                              handleAmbientToggle(layer.id, !enabled)
                            }}
                          >
                            <span
                              className={`size-3 rounded-full border-2 ${enabled ? 'border-transparent' : 'border-text-tertiary'}`}
                              style={enabled ? { backgroundColor: climate.color } : undefined}
                            />
                          </button>
                        )}
                        <span className="min-w-0 flex-1 truncate">{layer.name}</span>
                      </div>
                    )
                  })}
                </PopoverPrimitive.Content>
              </PopoverPrimitive.Portal>
            </PopoverPrimitive.Root>
          ) : (
            <span />
          )}

          {presets.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  data-no-climate-drag
                  aria-label={`Select ambience preset for ${climate.name}: ${selectedPresetName}`}
                  title={`Ambience preset: ${selectedPresetName}${hasUnsavedPreset ? ' (modified)' : ''}`}
                  onClick={(event) => event.stopPropagation()}
                  className="inline-flex h-7 max-w-[120px] items-center gap-1 rounded-full border border-border-subtle bg-surface-1/80 px-2 text-[11px] text-text-secondary transition-colors hover:bg-surface-1 hover:text-text-primary"
                >
                  {hasUnsavedPreset && (
                    <span className="size-1.5 shrink-0 rounded-full bg-warning" />
                  )}
                  <span className="min-w-0 truncate">{selectedPresetName}</span>
                  <ChevronDown className="size-3 shrink-0 text-text-tertiary" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="start"
                data-no-climate-drag
                onClick={(event) => event.stopPropagation()}
              >
                <DropdownMenuItem
                  onClick={() => requestPresetSwitch(null, DEFAULT_AMBIENT_PRESET_NAME)}
                >
                  <Check
                    className={`size-3.5 ${selectedPresetId === null ? 'opacity-100' : 'opacity-0'}`}
                  />
                  <span>{DEFAULT_AMBIENT_PRESET_NAME}</span>
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                {presets.map((preset) => (
                  <DropdownMenuItem
                    key={preset.id}
                    onClick={() => requestPresetSwitch(preset.id, preset.name)}
                  >
                    <Check
                      className={`size-3.5 ${selectedPresetId === preset.id ? 'opacity-100' : 'opacity-0'}`}
                    />
                    <span className="truncate">{preset.name}</span>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
        {canPlay && (
          <button
            type="button"
            data-no-climate-drag
            disabled={isLive && isFadingToSilence}
            className="flex size-9 items-center justify-center rounded-full opacity-70 transition-opacity hover:opacity-100 focus-visible:opacity-100 disabled:cursor-not-allowed disabled:opacity-40"
            aria-label={`${isActive ? 'Stop' : 'Play'} ${climate.name}`}
            title={`${isActive ? 'Stop' : 'Play'} climate`}
            style={{ backgroundColor: `${climate.color}33` }}
            onClick={(event) => {
              event.stopPropagation()
              onPlay()
            }}
          >
            {isActive ? (
              <Square className="size-3.5 fill-current" style={{ color: climate.color }} />
            ) : (
              <Play className="size-4" style={{ color: climate.color }} />
            )}
          </button>
        )}
      </div>

      {/* Crossfade progress bar */}
      {fadeAnimation && (
        <span
          key={fadeAnimation.startedAt}
          className="pointer-events-none absolute bottom-0 left-0 h-[3px]"
          style={{
            backgroundColor: `${climate.color}CC`,
            boxShadow: `0 0 6px ${climate.color}80`,
            animation: `${fadeAnimation.direction === 'in' ? 'bar-fill' : 'bar-drain'} ${fadeAnimation.durationMs}ms linear forwards`,
          }}
        />
      )}

      {/* Protect unsaved preset edits when switching from the card or popover */}
      <AlertDialog
        open={pendingPresetSwitch !== null}
        onOpenChange={(open) => {
          if (!open) setPendingPresetSwitch(null)
        }}
      >
        <AlertDialogContent onClick={(event) => event.stopPropagation()}>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Unsaved changes in &ldquo;{selectedPreset?.name}&rdquo;
            </AlertDialogTitle>
            <AlertDialogDescription>
              Switching to &ldquo;{pendingPresetSwitch?.label}&rdquo; will discard your unsaved
              edits to &ldquo;{selectedPreset?.name}&rdquo;.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={handleDiscardAndSwitchPreset}>
              Discard Changes
            </AlertDialogAction>
            <AlertDialogAction onClick={handleSaveAndSwitchPreset}>
              Save &amp; Switch
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </article>
  )
}
