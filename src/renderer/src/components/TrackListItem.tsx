import { useState } from 'react'
import {
  GripVertical,
  Youtube,
  Music,
  Trash2,
  Play,
  Pause,
  AlertTriangle,
  FolderOpen,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { revealAudioInFolder } from '@/lib/showAudioInFolder'
import { cn, formatDuration } from '@/lib/utils'
import { useDiagnosticsStore } from '@/store/diagnosticsStore'
import type { DropPosition } from '@/lib/reorderItems'
import type { TrackPlaybackState } from '@/lib/trackPlaybackState'
import type { Track } from '@/lib/types'
import { isTrackEnabled } from '../../../shared/track'

const EQUALIZER_BAR_DELAYS = ['0ms', '160ms', '320ms']

interface TrackListItemProps {
  track: Track
  isSearchHighlighted?: boolean
  gripRef: React.Ref<HTMLButtonElement>
  onDelete: (trackId: string) => void
  onToggleEnabled: (trackId: string, enabled: boolean) => void
  climateColor?: string
  playbackState?: TrackPlaybackState
  disablePlaybackAction?: boolean
  onPlay?: (trackId: string) => void
  isDragging: boolean
  dropPosition: DropPosition | null
  onDragStart: (event: React.DragEvent<HTMLButtonElement>) => void
  onDragEnd: () => void
  onDragOver: (event: React.DragEvent<HTMLDivElement>) => void
  onDrop: (event: React.DragEvent<HTMLDivElement>) => void
  onMoveUp: () => void
  onMoveDown: () => void
}

export function TrackListItem({
  track,
  isSearchHighlighted = false,
  gripRef,
  onDelete,
  onToggleEnabled,
  climateColor,
  playbackState = 'idle',
  disablePlaybackAction = false,
  onPlay,
  isDragging,
  dropPosition,
  onDragStart,
  onDragEnd,
  onDragOver,
  onDrop,
  onMoveUp,
  onMoveDown,
}: TrackListItemProps): React.JSX.Element {
  const [isRemoving, setIsRemoving] = useState(false)
  const diagnostic = useDiagnosticsStore((s) => s.unplayable[track.id])
  const enabled = isTrackEnabled(track)
  const effectivePlaybackState: TrackPlaybackState = enabled ? playbackState : 'idle'
  const isActive = effectivePlaybackState !== 'idle'
  const accentColor = climateColor ?? 'var(--color-accent)'

  function handleDelete(): void {
    setIsRemoving(true)
    setTimeout(() => onDelete(track.id), 200)
  }

  const activeRowShadow = isActive
    ? climateColor
      ? `inset 2px 0 0 ${climateColor}, inset 0 0 0 1px ${climateColor}33`
      : 'inset 2px 0 0 var(--color-accent)'
    : undefined

  const activeRowBackground = isActive
    ? climateColor
      ? `${climateColor}${effectivePlaybackState === 'playing' ? '1A' : '12'}`
      : 'var(--color-accent-muted)'
    : undefined

  const playButtonLabel = !enabled
    ? `${track.title} is disabled`
    : effectivePlaybackState === 'playing'
      ? `Pause ${track.title}`
      : effectivePlaybackState === 'paused'
        ? `Resume ${track.title}`
        : `Play ${track.title}`

  const playButtonTitle = !enabled
    ? 'Enable track to play'
    : effectivePlaybackState === 'playing'
      ? 'Pause'
      : effectivePlaybackState === 'paused'
        ? 'Resume'
        : 'Play'

  return (
    <div
      data-track-row
      data-track-id={track.id}
      data-track-enabled={enabled ? 'true' : 'false'}
      data-track-playback={effectivePlaybackState}
      onDragOver={onDragOver}
      onDrop={onDrop}
      className={cn(
        'group flex h-12 min-w-0 items-center gap-2 rounded-md px-2 transition-colors hover:bg-surface-2',
        isDragging && 'opacity-40',
        isSearchHighlighted && 'bg-accent-muted/40 ring-1 ring-accent',
      )}
      style={{
        animation: isRemoving
          ? 'track-fade-out 200ms ease-out forwards'
          : 'track-fade-in 200ms ease-out',
        backgroundColor: activeRowBackground,
        boxShadow:
          dropPosition === 'before'
            ? 'inset 0 2px 0 var(--color-accent)'
            : dropPosition === 'after'
              ? 'inset 0 -2px 0 var(--color-accent)'
              : activeRowShadow,
      }}
    >
      <button
        ref={gripRef}
        type="button"
        draggable
        onDragStart={onDragStart}
        onDragEnd={onDragEnd}
        className="flex size-5 shrink-0 cursor-grab items-center justify-center rounded text-text-tertiary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent active:cursor-grabbing"
        aria-label={`Reorder ${track.title}. Use up and down arrow keys to move it.`}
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
              aria-checked={enabled}
              aria-label={`${enabled ? 'Disable' : 'Enable'} ${track.title}`}
              onClick={() => onToggleEnabled(track.id, !enabled)}
              className="flex size-6 shrink-0 items-center justify-center rounded-full transition-colors hover:bg-surface-3"
            >
              <span
                className={cn(
                  'size-3 rounded-full border-2 transition-all',
                  enabled ? 'border-transparent' : 'border-text-tertiary',
                )}
                style={enabled ? { backgroundColor: accentColor } : undefined}
              />
            </button>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={8}>
            <p>{enabled ? 'Included in this scene' : 'Disabled — excluded from playback'}</p>
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
      {onPlay && (
        <Button
          variant="ghost"
          size="icon-xs"
          disabled={!enabled || disablePlaybackAction}
          className={cn(
            'shrink-0',
            (!enabled || disablePlaybackAction) &&
              'cursor-not-allowed text-text-tertiary opacity-35',
          )}
          style={enabled && !disablePlaybackAction ? { color: accentColor } : undefined}
          onClick={() => {
            if (enabled && !disablePlaybackAction) onPlay(track.id)
          }}
          aria-label={playButtonLabel}
          title={playButtonTitle}
        >
          {effectivePlaybackState === 'playing' ? (
            <Pause className="size-3.5" />
          ) : (
            <Play className="size-3.5" />
          )}
        </Button>
      )}
      {track.source === 'youtube' ? (
        <Youtube
          className={cn(
            'size-4 shrink-0',
            enabled ? 'text-text-secondary' : 'text-text-tertiary opacity-50',
          )}
        />
      ) : (
        <Music
          className={cn(
            'size-4 shrink-0',
            enabled ? 'text-text-secondary' : 'text-text-tertiary opacity-50',
          )}
        />
      )}
      <span
        className={cn(
          'min-w-0 flex-1 truncate text-[13px]',
          enabled ? 'text-text-primary' : 'text-text-tertiary opacity-70',
          isActive && 'font-medium',
        )}
      >
        {track.title}
      </span>
      {effectivePlaybackState === 'playing' && (
        <span
          className="flex h-3.5 w-3.5 shrink-0 items-end justify-center gap-[2px]"
          aria-hidden="true"
        >
          {EQUALIZER_BAR_DELAYS.map((delay, index) => (
            <span
              key={delay}
              className="h-3.5 w-[2px] rounded-full"
              style={{
                backgroundColor: accentColor,
                transformOrigin: 'bottom',
                animation: `ambient-pulse 1.1s ease-in-out ${delay} infinite`,
                maxHeight: index === 1 ? '14px' : '11px',
              }}
            />
          ))}
        </span>
      )}
      {diagnostic && (
        <TooltipProvider>
          <Tooltip>
            <TooltipTrigger asChild>
              <AlertTriangle
                className="size-3.5 shrink-0 text-warning"
                aria-label={`Unplayable: ${diagnostic.reason}`}
              />
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={8} className="max-w-[280px]">
              <p className="font-medium">This track can&rsquo;t be played</p>
              <p className="text-text-secondary">{diagnostic.reason}</p>
            </TooltipContent>
          </Tooltip>
        </TooltipProvider>
      )}
      <span className={cn('shrink-0 text-[13px] text-text-tertiary', !enabled && 'opacity-50')}>
        {formatDuration(track.duration)}
      </span>
      {track.source === 'local' && track.localFilePath && (
        <Button
          variant="ghost"
          size="icon-xs"
          className="shrink-0 text-text-tertiary opacity-60 transition-opacity hover:text-text-primary group-hover:opacity-100 focus-visible:opacity-100"
          onClick={() => void revealAudioInFolder(track.localFilePath)}
          title="Show in folder"
          aria-label={`Show ${track.title} in folder`}
        >
          <FolderOpen className="size-3.5" />
        </Button>
      )}
      <Button
        variant="ghost"
        size="icon-xs"
        className="shrink-0 text-text-tertiary hover:text-danger"
        onClick={handleDelete}
      >
        <Trash2 className="size-3.5" />
      </Button>
    </div>
  )
}
