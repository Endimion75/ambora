import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, Play, Settings, Plus, Square, Upload } from 'lucide-react'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { WheelSlider } from '@/components/WheelSlider'
import { Separator } from '@/components/ui/separator'
import { ColorPicker } from '@/components/ColorPicker'
import { IconPicker } from '@/components/IconPicker'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { TrackList } from '@/components/TrackList'
import { AddTrackDialog } from '@/components/AddTrackDialog'
import { AmbientLayerList } from '@/components/AmbientLayerList'
import { AmbientPresetToolbar } from '@/components/AmbientPresetToolbar'
import { ACCEPTED_AUDIO_EXTENSIONS } from '@/lib/constants'
import { ICON_MAP, type ClimateIconName } from '@/lib/iconMap'
import { DEFAULTS } from '@/lib/constants'
import { useInlineEdit } from '@/hooks/useInlineEdit'
import { useCampaignStore } from '@/store/campaignStore'
import { useAudioStore } from '@/store/audioStore'
import { useDiagnosticsStore } from '@/store/diagnosticsStore'
import { useAudioEngine } from '@/hooks/useAudioEngine'
import type { ClimateNavigationRequest, ClimateSearchTab } from '@/lib/campaignSearch'
import type { Campaign, Climate, Track } from '@/lib/types'
import { toast } from 'sonner'
import { validateLocalAudioFile } from '@/lib/validateLocalAudio'
import { isInternalReorderDrag } from '@/lib/reorderItems'
import { resolveTrackClickAction } from '@/lib/trackPlaybackState'
import { normalizeRemoteLabel, remoteLabelFallback } from '../../../shared/remoteLabel'
import { isTrackEnabled } from '../../../shared/track'

interface ClimateDetailProps {
  climate: Climate
  campaign: Campaign
  onClose: () => void
  navigationRequest?: ClimateNavigationRequest | null
}

export function ClimateDetail({
  climate,
  campaign,
  onClose,
  navigationRequest = null,
}: ClimateDetailProps): React.JSX.Element {
  const campaignId = campaign.id
  const { updateClimate, deleteClimate, addTrack, removeTrack, reorderTracks, setTrackEnabled } =
    useCampaignStore()
  const audioEngine = useAudioEngine()
  const activeClimateId = useAudioStore((state) => state.activeClimateId)
  const isPlaying = useAudioStore((state) => state.isPlaying)
  const isFadingToSilence = useAudioStore((state) => state.isFadingToSilence)
  const [addTrackOpen, setAddTrackOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [isDragOver, setIsDragOver] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)

  const activeNavRequest = navigationRequest?.climateId === climate.id ? navigationRequest : null
  const tabKey = `${climate.id}:${String(activeNavRequest?.requestId ?? 0)}`
  const [tabState, setTabState] = useState<{ key: string; tab: ClimateSearchTab }>({
    key: tabKey,
    tab: activeNavRequest?.tab ?? 'music',
  })
  const activeTab: ClimateSearchTab =
    tabState.key === tabKey ? tabState.tab : (activeNavRequest?.tab ?? 'music')

  const [clearedHighlightRequestId, setClearedHighlightRequestId] = useState(0)
  const highlightRequestId =
    activeNavRequest && activeNavRequest.requestId !== clearedHighlightRequestId
      ? activeNavRequest.requestId
      : 0
  const highlightedTrackId = highlightRequestId > 0 ? activeNavRequest?.trackId : undefined
  const highlightedLayerId =
    highlightRequestId > 0 && !activeNavRequest?.clipId ? activeNavRequest?.layerId : undefined
  const highlightedClipId = highlightRequestId > 0 ? activeNavRequest?.clipId : undefined
  const highlightPresetToolbar = highlightRequestId > 0 && Boolean(activeNavRequest?.presetId)

  useEffect(() => {
    if (!activeNavRequest) return
    const reqId = activeNavRequest.requestId
    const frame = requestAnimationFrame(() => {
      const root = containerRef.current
      if (!root) return
      let selector: string | null = null
      if (activeNavRequest.trackId) {
        selector = `[data-track-id="${CSS.escape(activeNavRequest.trackId)}"]`
      } else if (activeNavRequest.clipId) {
        selector = `[data-ambient-clip-id="${CSS.escape(activeNavRequest.clipId)}"]`
      } else if (activeNavRequest.layerId) {
        selector = `[data-ambient-layer-id="${CSS.escape(activeNavRequest.layerId)}"]`
      } else if (activeNavRequest.presetId) {
        selector = '[data-ambient-preset-toolbar]'
      }
      if (!selector) return
      root.querySelector(selector)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    })
    const timer = window.setTimeout(() => {
      setClearedHighlightRequestId(reqId)
    }, 1800)
    return () => {
      cancelAnimationFrame(frame)
      window.clearTimeout(timer)
    }
  }, [activeNavRequest])

  const {
    isEditing: nameIsEditing,
    editValue: nameEditValue,
    setEditValue: setNameEditValue,
    startEditing: startNameEditing,
    handleSave: handleNameSave,
    handleKeyDown: handleNameKeyDown,
    inputProps: nameInputProps,
  } = useInlineEdit({
    value: climate.name,
    onSave: (name) => updateClimate(campaignId, climate.id, { name }),
  })

  const Icon = ICON_MAP[climate.icon as ClimateIconName]
  const enabledTrackCount = climate.tracks.filter(isTrackEnabled).length
  const ambientLayerCount = (climate.ambientLayers ?? []).length
  const isThisClimatePlaying = activeClimateId === climate.id && isPlaying

  function handleClimatePlayback(): void {
    if (isThisClimatePlaying) {
      audioEngine.fadeToSilence()
    } else if (activeClimateId === climate.id) {
      audioEngine.resume()
    } else {
      void audioEngine.activateClimate(climate)
    }
  }

  function handleDeleteClimate(): void {
    if (useAudioStore.getState().activeClimateId === climate.id) {
      audioEngine.stop()
    }
    deleteClimate(campaignId, climate.id)
    onClose()
    toast.success('Climate deleted')
  }

  function handleAddTrack(track: Omit<Track, 'id' | 'order'>): void {
    addTrack(campaignId, climate.id, track)
    toast.success('Track added')
  }

  function handleDeleteTrack(trackId: string): void {
    removeTrack(campaignId, climate.id, trackId)
    useDiagnosticsStore.getState().forgetTrack(trackId)
    toast.success('Track removed')
  }

  async function handlePlayTrack(trackId: string): Promise<void> {
    const track = climate.tracks.find((item) => item.id === trackId)
    if (!track) return

    const { activeClimateId, activeTrackId, isPlaying, isFadingToSilence, isTrackLoading } =
      useAudioStore.getState()
    const action = resolveTrackClickAction({
      climateId: climate.id,
      trackId,
      trackEnabled: isTrackEnabled(track),
      activeClimateId,
      activeTrackId,
      isPlaying,
      isFadingToSilence,
      isTrackLoading,
    })

    switch (action) {
      case 'noop':
        return
      case 'pause':
        audioEngine.fadeToSilence()
        return
      case 'resume':
        audioEngine.resume()
        return
      case 'switch':
        await audioEngine.skipToTrack(trackId)
        return
      case 'activate':
        await audioEngine.activateClimate(climate, trackId)
        return
    }
  }

  async function handleDropFiles(files: File[]): Promise<void> {
    const audioFiles = files.filter((f) => {
      const ext = f.name.substring(f.name.lastIndexOf('.')).toLowerCase()
      return ACCEPTED_AUDIO_EXTENSIONS.includes(ext)
    })
    let added = 0
    for (const file of audioFiles) {
      const validated = await validateLocalAudioFile(file)
      if (!validated) continue
      addTrack(campaignId, climate.id, {
        source: 'local',
        title: validated.title,
        localFilePath: validated.localFilePath,
        duration: validated.duration,
      })
      added++
    }
    if (added > 0) {
      toast.success(`${added} track${added > 1 ? 's' : ''} added`)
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
    handleDropFiles(Array.from(e.dataTransfer.files))
  }

  return (
    <>
      <div ref={containerRef} className="min-w-0 px-8 pb-8">
        {/* Header row */}
        <div className="flex items-center gap-3">
          <Button variant="ghost" size="icon-sm" onClick={onClose}>
            <ArrowLeft className="size-4" />
          </Button>
          {Icon && <Icon className="size-5" style={{ color: climate.color }} />}
          {nameIsEditing ? (
            <Input
              {...nameInputProps}
              value={nameEditValue}
              onChange={(e) => setNameEditValue(e.target.value)}
              onBlur={handleNameSave}
              onKeyDown={handleNameKeyDown}
              className="h-8 max-w-[300px] text-[17px] font-semibold"
            />
          ) : (
            <h2
              className="cursor-pointer text-[17px] font-semibold text-text-primary hover:text-accent"
              onClick={startNameEditing}
            >
              {climate.name}
            </h2>
          )}
          <Button
            variant="ghost"
            size="icon-sm"
            className={settingsOpen ? 'text-accent' : 'text-text-tertiary'}
            onClick={() => setSettingsOpen(!settingsOpen)}
          >
            <Settings className="size-4" />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            className={isThisClimatePlaying ? 'text-accent' : 'text-text-tertiary'}
            disabled={activeClimateId === climate.id && isFadingToSilence}
            aria-label={isThisClimatePlaying ? `Stop ${climate.name}` : `Play ${climate.name}`}
            title={isThisClimatePlaying ? 'Stop scene' : 'Play scene'}
            onClick={handleClimatePlayback}
          >
            {isThisClimatePlaying ? (
              <Square className="size-3.5 fill-current" />
            ) : (
              <Play className="size-4 fill-current" />
            )}
          </Button>
          <div className="flex-1" />
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button variant="ghost" size="sm" className="text-danger hover:text-danger">
                Delete Climate
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Delete &ldquo;{climate.name}&rdquo;?</AlertDialogTitle>
                <AlertDialogDescription>
                  This will permanently delete this climate and all its tracks.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Cancel</AlertDialogCancel>
                <AlertDialogAction variant="destructive" onClick={handleDeleteClimate}>
                  Delete
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </div>

        {/* Collapsible settings */}
        {settingsOpen && (
          <>
            <Separator className="my-4 bg-border-subtle" />
            <div className="flex flex-wrap gap-8">
              <div className="min-w-[200px]">
                <p className="mb-2 text-[11px] font-semibold uppercase tracking-[0.06em] text-text-tertiary">
                  Color
                </p>
                <ColorPicker
                  selectedColor={climate.color}
                  onSelectColor={(color) => updateClimate(campaignId, climate.id, { color })}
                />
              </div>
              <div className="min-w-[200px]">
                <p className="mb-2 text-[11px] font-semibold uppercase tracking-[0.06em] text-text-tertiary">
                  Icon
                </p>
                <IconPicker
                  selectedIcon={climate.icon}
                  onSelectIcon={(icon) => updateClimate(campaignId, climate.id, { icon })}
                />
              </div>
              <div className="min-w-[160px] max-w-[200px]">
                <label
                  htmlFor="remote-label"
                  className="mb-2 block text-[11px] font-semibold uppercase tracking-[0.06em] text-text-tertiary"
                >
                  Remote code
                </label>
                <Input
                  id="remote-label"
                  value={climate.remoteLabel ?? ''}
                  placeholder={remoteLabelFallback(climate.name)}
                  aria-label="Three-character code on the phone remote"
                  className="h-8 font-mono uppercase tracking-[0.12em]"
                  onChange={(event) => {
                    const remoteLabel = normalizeRemoteLabel(event.target.value)
                    updateClimate(campaignId, climate.id, {
                      remoteLabel: remoteLabel || undefined,
                    })
                  }}
                />
                <p className="mt-1 text-[11px] text-text-tertiary">
                  Three characters, no spaces. Leave blank to use the name.
                </p>
              </div>
              <div className="min-w-[200px] max-w-[300px] flex-1">
                <p className="mb-2 text-[11px] font-semibold uppercase tracking-[0.06em] text-text-tertiary">
                  Crossfade Duration
                </p>
                <div className="flex items-center gap-3">
                  <WheelSlider
                    value={[climate.crossfadeDuration]}
                    min={DEFAULTS.minCrossfade}
                    max={DEFAULTS.maxCrossfade}
                    step={1}
                    onValueChange={([val]) =>
                      updateClimate(campaignId, climate.id, { crossfadeDuration: val })
                    }
                    aria-label="Crossfade duration"
                    className="flex-1"
                  />
                  <span className="w-8 text-right text-[13px] text-text-secondary">
                    {climate.crossfadeDuration}s
                  </span>
                </div>
              </div>
            </div>
          </>
        )}

        <Separator className="my-4 bg-border-subtle" />

        {/* Music and ambient are separate tabs so a climate with many tracks and
            many layers stays readable. */}
        <Tabs
          value={activeTab}
          onValueChange={(value) =>
            setTabState({ key: tabKey, tab: value === 'ambient' ? 'ambient' : 'music' })
          }
        >
          <TabsList>
            <TabsTrigger value="music">Music ({climate.tracks.length})</TabsTrigger>
            <TabsTrigger value="ambient">Ambient ({ambientLayerCount})</TabsTrigger>
          </TabsList>

          <TabsContent value="music" className="mt-4">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-3">
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-4">
                <p className="shrink-0 text-[11px] font-semibold uppercase tracking-[0.06em] text-text-tertiary">
                  Tracks (
                  {enabledTrackCount < climate.tracks.length
                    ? `${enabledTrackCount}/${climate.tracks.length}`
                    : climate.tracks.length}
                  )
                </p>
                <div className="flex min-w-[160px] max-w-[260px] flex-1 items-center gap-3">
                  <span className="shrink-0 text-[11px] text-text-secondary">Volume</span>
                  <WheelSlider
                    value={[climate.musicVolume ?? DEFAULTS.musicVolume]}
                    min={0}
                    max={100}
                    step={1}
                    onValueChange={([value]) =>
                      updateClimate(campaignId, climate.id, { musicVolume: value })
                    }
                    aria-label={`${climate.name} music volume`}
                    className="min-w-20 flex-1"
                  />
                  <span className="w-9 shrink-0 text-right text-[12px] tabular-nums text-text-secondary">
                    {climate.musicVolume ?? DEFAULTS.musicVolume}%
                  </span>
                </div>
                <label className="flex shrink-0 items-center gap-2 text-[11px] text-text-secondary">
                  Playback
                  <select
                    value={climate.musicPlaybackMode ?? DEFAULTS.musicPlaybackMode}
                    className="h-8 rounded-sm border border-border bg-surface-2 px-2 text-[11px] text-text-secondary"
                    aria-label={`${climate.name} music playback mode`}
                    onChange={(event) =>
                      updateClimate(campaignId, climate.id, {
                        musicPlaybackMode: event.target.value === 'once' ? 'once' : 'loop',
                      })
                    }
                  >
                    <option value="loop">Loop playlist</option>
                    <option value="once">Play once</option>
                  </select>
                </label>
                <label className="flex shrink-0 items-center gap-2 text-[11px] text-text-secondary">
                  Track order
                  <select
                    value={climate.musicTrackOrder ?? DEFAULTS.musicTrackOrder}
                    className="h-8 rounded-sm border border-border bg-surface-2 px-2 text-[11px] text-text-secondary"
                    aria-label={`${climate.name} music track order`}
                    onChange={(event) =>
                      updateClimate(campaignId, climate.id, {
                        musicTrackOrder:
                          event.target.value === 'sequential' ? 'sequential' : 'shuffle',
                      })
                    }
                  >
                    <option value="sequential">In order</option>
                    <option value="shuffle">Shuffle</option>
                  </select>
                </label>
              </div>
              <Button variant="ghost" size="xs" onClick={() => setAddTrackOpen(true)}>
                <Plus className="size-3" />
                Add Track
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
                      Drop audio files to add tracks
                    </span>
                  </div>
                </div>
              )}
              <TrackList
                climateId={climate.id}
                tracks={climate.tracks}
                highlightedTrackId={highlightedTrackId}
                onDeleteTrack={handleDeleteTrack}
                onToggleTrackEnabled={(trackId, enabled) =>
                  setTrackEnabled(campaignId, climate.id, trackId, enabled)
                }
                climateColor={climate.color}
                onPlayTrack={handlePlayTrack}
                onReorderTracks={(trackIds) => reorderTracks(campaignId, climate.id, trackIds)}
              />
            </div>
          </TabsContent>

          <TabsContent value="ambient" className="mt-4">
            <AmbientPresetToolbar
              campaignId={campaignId}
              climate={climate}
              highlighted={highlightPresetToolbar}
            />
            <AmbientLayerList
              campaign={campaign}
              climate={climate}
              navigationRequest={activeNavRequest}
              highlightedLayerId={highlightedLayerId}
              highlightedClipId={highlightedClipId}
            />
          </TabsContent>
        </Tabs>
      </div>

      <AddTrackDialog
        open={addTrackOpen}
        onOpenChange={setAddTrackOpen}
        onAddTrack={handleAddTrack}
      />
    </>
  )
}
