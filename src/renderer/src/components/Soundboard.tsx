import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ChevronDown,
  FolderOpen,
  FolderPlus,
  Grid3X3,
  Maximize2,
  Play,
  Plus,
  Square,
  Trash2,
  TriangleAlert,
} from 'lucide-react'
import { toast } from 'sonner'
import { SoundboardEngine, type SoundboardActivity } from '@/audio/SoundboardEngine'
import { probeSoundboardTrack } from '@/audio/probeTrack'
import { SoundKey } from '@/components/SoundKey'
import { SoundIconPicker } from '@/components/SoundIconPicker'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { WheelSlider } from '@/components/WheelSlider'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { ACCEPTED_AUDIO_EXTENSIONS, SOUNDBOARD_DEFAULTS } from '@/lib/constants'
import { isInternalReorderDrag } from '@/lib/reorderItems'
import { revealAudioInFolder } from '@/lib/showAudioInFolder'
import { validateLocalAudioFile, validateLocalAudioFilePath } from '@/lib/validateLocalAudio'
import { resolveSoundboardPadVisual, soundboardIconFor } from '@/lib/soundboardPad'
import {
  activeShortcutAssignment,
  shouldSuppressSoundboardShortcut,
} from '@/lib/soundboardShortcuts'
import type { SoundboardNavigationRequest } from '@/lib/campaignSearch'
import { useCampaignStore } from '@/store/campaignStore'
import { useDiagnosticsStore } from '@/store/diagnosticsStore'
import type { Campaign, SoundboardPlaybackMode, SoundboardSound } from '@/lib/types'

interface SoundboardProps {
  campaign: Campaign
  navigationRequest?: SoundboardNavigationRequest | null
}

type PanelMode = 'expanded' | 'compact' | 'hidden'

function fileName(path: string): string {
  return path.split(/[\\/]/).pop() || 'Audio file unavailable'
}

function isLetter(key: string): boolean {
  return /^\p{L}$/u.test(key)
}

function RelinkSoundWarning({
  sound,
  reason,
  onRelink,
}: {
  sound: SoundboardSound
  reason: string
  onRelink: () => void | Promise<void>
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          className="flex size-6 shrink-0 items-center justify-center rounded text-warning hover:bg-warning/10"
          onClick={() => void onRelink()}
          aria-label={`Relocate ${sound.name}: ${reason}`}
        >
          <TriangleAlert className="size-3.5" />
        </button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={8} className="max-w-[280px]">
        <p className="font-medium">This sound can&rsquo;t be played</p>
        <p className="text-text-secondary">{reason}</p>
        <p className="text-accent">Click to locate the file</p>
      </TooltipContent>
    </Tooltip>
  )
}

export function Soundboard({
  campaign,
  navigationRequest = null,
}: SoundboardProps): React.JSX.Element {
  const {
    addSoundboardSound,
    updateSoundboardSound,
    relinkSoundboardSound,
    deleteSoundboardSound,
  } = useCampaignStore()
  const sounds = useMemo(
    () => [...(campaign.soundboard ?? [])].sort((a, b) => a.order - b.order),
    [campaign.soundboard],
  )
  const navRequestId = navigationRequest?.requestId ?? 0
  const [panelModeState, setPanelModeState] = useState<{
    navRequestId: number
    mode: PanelMode
  }>(() => {
    const saved = localStorage.getItem('ambora:soundboard-mode')
    return {
      navRequestId: 0,
      mode: saved === 'compact' || saved === 'hidden' ? saved : 'expanded',
    }
  })
  const panelMode: PanelMode =
    panelModeState.navRequestId === navRequestId
      ? panelModeState.mode
      : panelModeState.mode === 'hidden'
        ? 'expanded'
        : panelModeState.mode
  function setPanelMode(next: PanelMode): void {
    setPanelModeState({ navRequestId, mode: next })
  }

  const [clearedHighlightRequestId, setClearedHighlightRequestId] = useState(0)
  const highlightedSoundId =
    navigationRequest && navigationRequest.requestId !== clearedHighlightRequestId
      ? navigationRequest.soundId
      : undefined
  const sectionRef = useRef<HTMLElement>(null)

  const [assigningId, setAssigningId] = useState<string | null>(null)
  const [activityById, setActivityById] = useState<Record<string, SoundboardActivity>>({})
  const [isDragOver, setIsDragOver] = useState(false)
  const unplayable = useDiagnosticsStore((state) => state.unplayable)
  const activeAssigningId = activeShortcutAssignment(assigningId, sounds)
  const unavailableCount = sounds.reduce(
    (count, sound) => count + (unplayable[sound.id] ? 1 : 0),
    0,
  )

  useEffect(() => {
    localStorage.setItem('ambora:soundboard-mode', panelMode)
  }, [panelMode])

  useEffect(() => {
    if (!navigationRequest) return
    const reqId = navigationRequest.requestId
    const soundId = navigationRequest.soundId
    const frame = requestAnimationFrame(() => {
      sectionRef.current
        ?.querySelector(`[data-soundboard-id="${CSS.escape(soundId)}"]`)
        ?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    })
    const timer = window.setTimeout(() => {
      setClearedHighlightRequestId(reqId)
    }, 1800)
    return () => {
      cancelAnimationFrame(frame)
      window.clearTimeout(timer)
    }
  }, [navigationRequest])

  const play = useCallback(async (sound: SoundboardSound, fullVolume = false): Promise<void> => {
    try {
      const diagnostics = useDiagnosticsStore.getState()
      if (diagnostics.unplayable[sound.id]) {
        const probe = await probeSoundboardTrack(sound.localFilePath)
        if (!probe.ok) {
          const reason = probe.reason ?? 'Audio file could not be read — locate it to play'
          diagnostics.setUnplayable(sound.id, { source: 'probe', reason })
          toast.error(reason)
          return
        }
        diagnostics.clearUnplayable(sound.id)
      }
      await SoundboardEngine.getInstance().trigger(sound, fullVolume)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : `Could not play ${sound.name}`)
    }
  }, [])

  useEffect(
    () =>
      SoundboardEngine.getInstance().subscribe((soundId, activity) => {
        setActivityById((current) => ({ ...current, [soundId]: activity }))
      }),
    [],
  )

  useEffect(() => {
    const engine = SoundboardEngine.getInstance()
    return () => engine.stopAll()
  }, [campaign.id])

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent): void {
      if (event.repeat || event.ctrlKey || event.altKey || event.metaKey) return
      if (shouldSuppressSoundboardShortcut(event.target)) return

      if (activeAssigningId) {
        event.preventDefault()
        if (event.key === 'Escape') {
          setAssigningId(null)
          return
        }
        const key = event.key.toLocaleLowerCase()
        if (!isLetter(key)) {
          toast.error('Use a letter for sound shortcuts')
          return
        }
        const conflict = sounds.find(
          (sound) => sound.id !== activeAssigningId && sound.shortcutKey === key,
        )
        if (conflict) {
          toast.error(`${key.toLocaleUpperCase()} is already assigned to ${conflict.name}`)
          return
        }
        updateSoundboardSound(campaign.id, activeAssigningId, { shortcutKey: key })
        setAssigningId(null)
        return
      }

      const key = event.key.toLocaleLowerCase()
      if (!isLetter(key)) return
      const sound = sounds.find((item) => item.shortcutKey === key)
      if (!sound) return
      event.preventDefault()
      void play(sound, event.shiftKey)
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [activeAssigningId, campaign.id, play, sounds, updateSoundboardSound])

  async function addFilePaths(filePaths: string[]): Promise<number> {
    const createdIds: string[] = []
    for (const filePath of filePaths) {
      const validated = await validateLocalAudioFilePath(filePath)
      if (!validated) continue
      const created = addSoundboardSound(campaign.id, {
        name: validated.title.replace(/\.[^.]+$/, ''),
        localFilePath: validated.localFilePath,
        duration: validated.duration,
        volume: SOUNDBOARD_DEFAULTS.volume,
        playbackMode: 'restart',
        pitchVariation: SOUNDBOARD_DEFAULTS.pitchVariation,
      })
      if (created) createdIds.push(created.id)
    }
    if (createdIds.length === 1) setAssigningId(createdIds[0])
    if (createdIds.length > 0) {
      toast.success(`${String(createdIds.length)} sound${createdIds.length === 1 ? '' : 's'} added`)
    }
    return createdIds.length
  }

  async function handlePickSoundFiles(): Promise<void> {
    try {
      const filePaths = await window.api.pickAudioFiles({ multiple: true })
      if (!filePaths) return
      if (filePaths.length === 0) {
        toast.error('No supported audio files found')
        return
      }
      await addFilePaths(filePaths)
    } catch {
      toast.error('Could not open audio file picker')
    }
  }

  async function handlePickSoundFolder(): Promise<void> {
    try {
      const result = await window.api.pickAudioFolder()
      if (!result) return
      if (result.filePaths.length === 0) {
        toast.error('No supported audio files found')
        return
      }
      await addFilePaths(result.filePaths)
      if (result.truncated) {
        toast.warning('Folder import reached the maximum scan limit; remaining files were skipped')
      }
    } catch {
      toast.error('Could not open folder picker')
    }
  }

  async function addFiles(files: FileList | File[] | null): Promise<void> {
    if (!files) return
    const audioFiles = Array.from(files).filter((file) => {
      const extension = file.name.substring(file.name.lastIndexOf('.')).toLocaleLowerCase()
      return ACCEPTED_AUDIO_EXTENSIONS.includes(extension)
    })
    const createdIds: string[] = []
    for (const file of audioFiles) {
      const validated = await validateLocalAudioFile(file)
      if (!validated) continue
      const created = addSoundboardSound(campaign.id, {
        name: validated.title.replace(/\.[^.]+$/, ''),
        localFilePath: validated.localFilePath,
        duration: validated.duration,
        volume: SOUNDBOARD_DEFAULTS.volume,
        playbackMode: 'restart',
        pitchVariation: SOUNDBOARD_DEFAULTS.pitchVariation,
      })
      if (created) createdIds.push(created.id)
    }
    if (createdIds.length === 1) setAssigningId(createdIds[0])
    if (createdIds.length > 0) {
      toast.success(`${String(createdIds.length)} sound${createdIds.length === 1 ? '' : 's'} added`)
    } else if (audioFiles.length === 0 && files.length > 0) {
      toast.error('No supported audio files found')
    }
  }

  async function relinkSound(soundId: string): Promise<void> {
    try {
      const filePaths = await window.api.pickAudioFiles({ multiple: false })
      if (!filePaths || filePaths.length === 0) return
      const validated = await validateLocalAudioFilePath(filePaths[0])
      if (!validated) return
      SoundboardEngine.getInstance().stop(soundId)
      relinkSoundboardSound(campaign.id, soundId, validated.localFilePath, validated.duration)
      const diagnostics = useDiagnosticsStore.getState()
      diagnostics.forgetTrack(soundId)
      diagnostics.markProbed(soundId)
      toast.success('Sound file relocated')
    } catch {
      toast.error('Could not open audio file picker')
    }
  }

  return (
    <section
      ref={sectionRef}
      className="shrink-0 border-t border-border bg-surface-1"
      onDragEnter={(event) => {
        if (isInternalReorderDrag(event.dataTransfer.types)) return
        event.preventDefault()
        setIsDragOver(true)
      }}
      onDragOver={(event) => {
        if (isInternalReorderDrag(event.dataTransfer.types)) return
        event.preventDefault()
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setIsDragOver(false)
      }}
      onDrop={(event) => {
        if (isInternalReorderDrag(event.dataTransfer.types)) return
        event.preventDefault()
        setIsDragOver(false)
        void addFiles(event.dataTransfer.files)
      }}
    >
      <TooltipProvider delayDuration={500}>
        <div
          className={`overflow-hidden transition-colors ${isDragOver ? 'bg-accent-muted ring-1 ring-inset ring-accent' : ''}`}
        >
          <div className="flex min-h-10 items-center gap-3 px-4">
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-[0.06em]">
                Soundboard ({String(sounds.length)})
              </span>
              {panelMode === 'hidden' && unavailableCount > 0 && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <span
                      className="flex size-5 items-center justify-center text-warning"
                      aria-label={`${String(unavailableCount)} unavailable sound${unavailableCount === 1 ? '' : 's'}`}
                      tabIndex={0}
                    >
                      <TriangleAlert className="size-3.5" />
                    </span>
                  </TooltipTrigger>
                  <TooltipContent side="top">
                    {String(unavailableCount)} sound{unavailableCount === 1 ? '' : 's'} cannot be
                    played
                  </TooltipContent>
                </Tooltip>
              )}
              {panelMode !== 'hidden' && (
                <span className="truncate text-[11px] text-text-tertiary">
                  Letter plays · Shift + letter plays at 100%
                </span>
              )}
            </div>
            {panelMode !== 'hidden' && (
              <>
                <Button variant="ghost" size="sm" onClick={() => void handlePickSoundFolder()}>
                  <FolderPlus className="size-4" /> Add folder
                </Button>
                <Button variant="ghost" size="sm" onClick={() => void handlePickSoundFiles()}>
                  <Plus className="size-4" /> Add sound
                </Button>
              </>
            )}
            {panelMode === 'expanded' && (
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Compact soundboard"
                onClick={() => setPanelMode('compact')}
              >
                <Grid3X3 className="size-4" />
              </Button>
            )}
            {panelMode === 'compact' && (
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Open soundboard"
                onClick={() => setPanelMode('expanded')}
              >
                <Maximize2 className="size-4" />
              </Button>
            )}
            {panelMode === 'hidden' && (
              <>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Open compact soundboard"
                  onClick={() => setPanelMode('compact')}
                >
                  <Grid3X3 className="size-4" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Open full soundboard"
                  onClick={() => setPanelMode('expanded')}
                >
                  <Maximize2 className="size-4" />
                </Button>
              </>
            )}
            {panelMode !== 'hidden' && (
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Hide soundboard"
                onClick={() => setPanelMode('hidden')}
              >
                <ChevronDown className="size-4" />
              </Button>
            )}
          </div>

          {panelMode === 'expanded' && (
            <div className="max-h-[38vh] overflow-y-auto border-t border-border-subtle">
              {sounds.length === 0 ? (
                <button
                  type="button"
                  className="flex w-full items-center justify-center py-8 text-[13px] text-text-tertiary hover:text-text-secondary"
                  onClick={() => void handlePickSoundFiles()}
                >
                  Add local one-shot sounds to this campaign
                </button>
              ) : (
                <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,680px),1fr))] gap-px bg-border-subtle">
                  {sounds.map((sound) => (
                    <div
                      key={sound.id}
                      data-soundboard-id={sound.id}
                      className={`group grid min-h-14 grid-cols-[48px_minmax(80px,1fr)_32px_92px_minmax(80px,140px)_132px_32px_24px_24px] items-center gap-2 px-3 ${unplayable[sound.id] ? 'bg-warning/5' : 'bg-surface-1'} ${highlightedSoundId === sound.id ? 'bg-accent-muted/40 ring-1 ring-inset ring-accent' : ''}`}
                    >
                      <SoundKey
                        letter={
                          activeAssigningId === sound.id
                            ? '…'
                            : (sound.shortcutKey?.toLocaleUpperCase() ?? 'Set')
                        }
                        activity={activityById[sound.id]}
                        icon={soundboardIconFor(sound.icon)}
                        iconColor={sound.iconColor}
                        onClick={() => setAssigningId(sound.id)}
                        aria-label={`Assign letter to ${sound.name}`}
                      />
                      <div className="flex min-w-0 items-center gap-1">
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <Input
                              value={sound.name}
                              className="h-8 min-w-0 border-transparent bg-transparent px-2 text-[13px] hover:border-border focus:border-border"
                              onChange={(event) =>
                                updateSoundboardSound(campaign.id, sound.id, {
                                  name: event.target.value,
                                })
                              }
                            />
                          </TooltipTrigger>
                          <TooltipContent side="top">
                            {fileName(sound.localFilePath)}
                          </TooltipContent>
                        </Tooltip>
                        {unplayable[sound.id] ? (
                          <RelinkSoundWarning
                            sound={sound}
                            reason={unplayable[sound.id].reason}
                            onRelink={() => relinkSound(sound.id)}
                          />
                        ) : null}
                      </div>
                      <SoundIconPicker
                        selectedIcon={sound.icon}
                        selectedColor={sound.iconColor}
                        onSelectIcon={(icon) =>
                          updateSoundboardSound(campaign.id, sound.id, { icon })
                        }
                        onSelectColor={(iconColor) =>
                          updateSoundboardSound(campaign.id, sound.id, { iconColor })
                        }
                      />
                      <select
                        value={sound.playbackMode ?? 'restart'}
                        className="h-8 rounded-sm border border-border bg-surface-2 px-2 text-[11px] text-text-secondary"
                        aria-label={`${sound.name} repeat behavior`}
                        onChange={(event) =>
                          updateSoundboardSound(campaign.id, sound.id, {
                            playbackMode: event.target.value as SoundboardPlaybackMode,
                          })
                        }
                      >
                        <option value="ignore">Ignore</option>
                        <option value="stop">Stop</option>
                        <option value="restart">Restart</option>
                        <option value="multiple">Multiple</option>
                        <option value="loop">Loop</option>
                      </select>
                      <div className="flex items-center gap-2">
                        <WheelSlider
                          value={[sound.volume]}
                          onValueChange={([volume]) =>
                            updateSoundboardSound(campaign.id, sound.id, { volume })
                          }
                          aria-label={`${sound.name} volume`}
                        />
                        <span className="w-8 text-right text-[11px] tabular-nums text-text-tertiary">
                          {sound.volume}%
                        </span>
                      </div>
                      <label className="flex items-center gap-2 text-[10px] text-text-tertiary">
                        <WheelSlider
                          min={0}
                          max={20}
                          step={1}
                          value={[sound.pitchVariation ?? 0]}
                          className="w-14 shrink-0"
                          aria-label={`${sound.name} pitch variation percent`}
                          onValueChange={([pitchVariation]) =>
                            updateSoundboardSound(campaign.id, sound.id, { pitchVariation })
                          }
                        />
                        <span className="w-16 whitespace-nowrap text-right tabular-nums">
                          Pitch ±{sound.pitchVariation ?? 0}%
                        </span>
                      </label>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={
                          sound.playbackMode === 'loop' && activityById[sound.id]?.playing
                            ? `Stop ${sound.name}`
                            : `Play ${sound.name}`
                        }
                        onClick={() => void play(sound)}
                      >
                        {sound.playbackMode === 'loop' && activityById[sound.id]?.playing ? (
                          <Square className="size-3.5 fill-current" />
                        ) : (
                          <Play className="size-4 fill-current" />
                        )}
                      </Button>
                      {sound.localFilePath ? (
                        <Button
                          variant="ghost"
                          size="icon-xs"
                          className="text-text-tertiary opacity-60 transition-opacity hover:text-text-primary group-hover:opacity-100 focus-visible:opacity-100"
                          title="Show in folder"
                          aria-label={`Show ${sound.name} in folder`}
                          onClick={() =>
                            void revealAudioInFolder(sound.localFilePath, { relinkHint: true })
                          }
                        >
                          <FolderOpen className="size-3.5" />
                        </Button>
                      ) : (
                        <span aria-hidden="true" />
                      )}
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        className="text-text-tertiary hover:text-danger"
                        aria-label={`Delete ${sound.name}`}
                        onClick={() => {
                          SoundboardEngine.getInstance().stop(sound.id)
                          if (activeAssigningId === sound.id) setAssigningId(null)
                          deleteSoundboardSound(campaign.id, sound.id)
                          useDiagnosticsStore.getState().forgetTrack(sound.id)
                        }}
                      >
                        <Trash2 className="size-3.5" />
                      </Button>
                      <div className="col-span-full flex flex-wrap items-center gap-x-5 gap-y-2 pb-2 pt-0.5 pl-[56px]">
                        <label className="flex cursor-pointer items-center gap-2 text-[11px] text-text-secondary">
                          <input
                            type="checkbox"
                            checked={sound.duckBackground ?? false}
                            className="size-3.5 accent-accent"
                            aria-label={`${sound.name} duck background audio`}
                            onChange={(event) => {
                              const enabled = event.target.checked
                              updateSoundboardSound(campaign.id, sound.id, {
                                duckBackground: enabled,
                                ...(enabled
                                  ? {
                                      duckMusicLevel:
                                        sound.duckMusicLevel ?? SOUNDBOARD_DEFAULTS.duckMusicLevel,
                                      duckAmbientLevel:
                                        sound.duckAmbientLevel ??
                                        SOUNDBOARD_DEFAULTS.duckAmbientLevel,
                                      duckFadeSec:
                                        sound.duckFadeSec ?? SOUNDBOARD_DEFAULTS.duckFadeSec,
                                    }
                                  : {}),
                              })
                            }}
                          />
                          Duck background audio
                        </label>
                        {sound.duckBackground && (
                          <>
                            <label
                              className="flex min-w-[170px] items-center gap-2 text-[10px] text-text-tertiary"
                              title="Remaining music volume while ducked (100% = no reduction, 0% = silence)"
                            >
                              <span className="shrink-0">Music</span>
                              <WheelSlider
                                min={0}
                                max={100}
                                step={1}
                                value={[sound.duckMusicLevel ?? SOUNDBOARD_DEFAULTS.duckMusicLevel]}
                                className="min-w-20 flex-1"
                                aria-label={`${sound.name} music remaining volume percent`}
                                onValueChange={([duckMusicLevel]) =>
                                  updateSoundboardSound(campaign.id, sound.id, { duckMusicLevel })
                                }
                              />
                              <span className="w-8 text-right tabular-nums">
                                {sound.duckMusicLevel ?? SOUNDBOARD_DEFAULTS.duckMusicLevel}%
                              </span>
                            </label>
                            <label
                              className="flex min-w-[185px] items-center gap-2 text-[10px] text-text-tertiary"
                              title="Remaining ambience volume while ducked (100% = no reduction, 0% = silence)"
                            >
                              <span className="shrink-0">Ambience</span>
                              <WheelSlider
                                min={0}
                                max={100}
                                step={1}
                                value={[
                                  sound.duckAmbientLevel ?? SOUNDBOARD_DEFAULTS.duckAmbientLevel,
                                ]}
                                className="min-w-20 flex-1"
                                aria-label={`${sound.name} ambience remaining volume percent`}
                                onValueChange={([duckAmbientLevel]) =>
                                  updateSoundboardSound(campaign.id, sound.id, {
                                    duckAmbientLevel,
                                  })
                                }
                              />
                              <span className="w-8 text-right tabular-nums">
                                {sound.duckAmbientLevel ?? SOUNDBOARD_DEFAULTS.duckAmbientLevel}%
                              </span>
                            </label>
                            <label
                              className="flex min-w-[150px] items-center gap-2 text-[10px] text-text-tertiary"
                              title="Fade duration when lowering and restoring background audio"
                            >
                              <span className="shrink-0">Fade</span>
                              <WheelSlider
                                min={SOUNDBOARD_DEFAULTS.minDuckFadeSec}
                                max={SOUNDBOARD_DEFAULTS.maxDuckFadeSec}
                                step={0.1}
                                value={[sound.duckFadeSec ?? SOUNDBOARD_DEFAULTS.duckFadeSec]}
                                className="min-w-16 flex-1"
                                aria-label={`${sound.name} ducking fade duration seconds`}
                                onValueChange={([duckFadeSec]) =>
                                  updateSoundboardSound(campaign.id, sound.id, { duckFadeSec })
                                }
                              />
                              <span className="w-9 text-right tabular-nums">
                                {(sound.duckFadeSec ?? SOUNDBOARD_DEFAULTS.duckFadeSec).toFixed(1)}s
                              </span>
                            </label>
                          </>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
          {panelMode === 'compact' && (
            <div className="max-h-[38vh] overflow-y-auto border-t border-border-subtle p-3">
              {sounds.length > 0 ? (
                <div className="grid grid-cols-[repeat(auto-fill,minmax(68px,84px))] gap-3">
                  {sounds.map((sound) => {
                    const visual = resolveSoundboardPadVisual(sound)
                    return (
                      <div
                        key={sound.id}
                        data-soundboard-id={sound.id}
                        className={`flex min-w-0 flex-col items-center gap-1.5 rounded-md p-1 transition-shadow ${highlightedSoundId === sound.id ? 'bg-accent-muted/40 ring-1 ring-accent' : ''}`}
                      >
                        <div className="relative">
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <SoundKey
                                letter={
                                  visual.kind === 'fallback' ? undefined : visual.shortcutLetter
                                }
                                activity={activityById[sound.id]}
                                icon={visual.kind === 'shortcut' ? undefined : visual.icon}
                                iconColor={visual.kind === 'icon' ? sound.iconColor : undefined}
                                className={unplayable[sound.id] ? 'opacity-50' : undefined}
                                size="large"
                                title={
                                  unplayable[sound.id]
                                    ? `${sound.name}: ${unplayable[sound.id].reason}`
                                    : sound.name
                                }
                                onClick={(event) => void play(sound, event.shiftKey)}
                                aria-label={
                                  unplayable[sound.id]
                                    ? `${sound.name}: ${unplayable[sound.id].reason}. Click to retry`
                                    : `Play ${sound.name}`
                                }
                              />
                            </TooltipTrigger>
                            <TooltipContent side="top">
                              {sound.name} ·{' '}
                              {unplayable[sound.id]?.reason ?? fileName(sound.localFilePath)}
                            </TooltipContent>
                          </Tooltip>
                          {unplayable[sound.id] && (
                            <TriangleAlert
                              className="pointer-events-none absolute -top-1 -right-1 z-30 size-4 rounded-full bg-surface-1 text-warning"
                              aria-hidden="true"
                            />
                          )}
                        </div>
                        <span
                          className={`line-clamp-2 w-full break-words text-center text-[11px] leading-tight ${activityById[sound.id]?.playing ? 'text-text-primary' : 'text-text-secondary'} ${unplayable[sound.id] ? 'opacity-60' : ''}`}
                          title={sound.name}
                        >
                          {sound.name}
                        </span>
                      </div>
                    )
                  })}
                </div>
              ) : (
                <span className="text-[12px] text-text-tertiary">No sounds added yet</span>
              )}
            </div>
          )}
        </div>
      </TooltipProvider>
    </section>
  )
}
