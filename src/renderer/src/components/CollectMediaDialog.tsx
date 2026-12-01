import { useEffect, useState } from 'react'
import { AlertTriangle, CheckCircle2, FolderCog, FolderOpen } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { cn } from '@/lib/utils'
import { useCampaignStore } from '@/store/campaignStore'
import type {
  Campaign,
  CollectCampaignMediaResult,
  CollectMediaProgress,
  PickedCollectDestination,
} from '@/lib/types'

type DestinationMode = 'managed' | 'custom'

interface CollectMediaDialogProps {
  campaign: Campaign
  open: boolean
  onOpenChange: (open: boolean) => void
}

function emptyCollectProgress(): CollectMediaProgress {
  return {
    completedFiles: 0,
    totalFiles: 0,
    copiedFiles: 0,
    skippedFiles: 0,
    failedFiles: 0,
    completedBytes: 0,
    copiedBytes: 0,
    totalBytes: 0,
    failures: [],
  }
}

function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  const unitIndex = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1)
  const value = bytes / 1024 ** unitIndex
  return `${value >= 10 || unitIndex === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[unitIndex]}`
}

function ResultMetric({ label, value }: { label: string; value: string }): React.JSX.Element {
  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-md bg-surface-2 p-3">
      <span className="text-[11px] text-text-tertiary">{label}</span>
      <span className="truncate text-[14px] font-medium text-text-primary">{value}</span>
    </div>
  )
}

function CollectionMetrics({
  copiedFiles,
  copiedBytes,
  skippedFiles,
}: {
  copiedFiles: number
  copiedBytes: number
  skippedFiles: number
}): React.JSX.Element {
  return (
    <div className="grid grid-cols-3 gap-3">
      <ResultMetric label="Copied" value={String(copiedFiles)} />
      <ResultMetric label="Disk used" value={formatBytes(copiedBytes)} />
      <ResultMetric label="Already there" value={String(skippedFiles)} />
    </div>
  )
}

function CollectionFailures({
  failures,
}: {
  failures: CollectMediaProgress['failures']
}): React.JSX.Element {
  return (
    <div className="flex max-h-48 flex-col gap-2 overflow-y-auto rounded-md border border-warning/30 bg-warning/10 p-3">
      <div className="flex items-center gap-2 text-[13px] font-medium text-warning">
        <AlertTriangle className="size-4 shrink-0" />
        {failures.length} file{failures.length === 1 ? '' : 's'} could not be collected
      </div>
      <ul className="flex flex-col gap-2">
        {failures.map((failure, index) => (
          <li key={index} className="min-w-0 text-[12px] text-warning/80">
            <p className="break-all text-text-secondary">{failure.sourcePath}</p>
            <p>{failure.reason}</p>
          </li>
        ))}
      </ul>
    </div>
  )
}

function CollectProgress({
  progress,
  complete,
}: {
  progress: CollectMediaProgress
  complete: boolean
}): React.JSX.Element {
  const percentage = complete
    ? 100
    : progress.totalBytes > 0
      ? Math.round((progress.completedBytes / progress.totalBytes) * 100)
      : progress.totalFiles > 0 && progress.completedFiles === progress.totalFiles
        ? 100
        : 0

  return (
    <div className="flex flex-col gap-2" aria-live="polite">
      <div className="flex items-center justify-between text-[12px] text-text-secondary">
        <span>
          {complete
            ? 'Collection complete'
            : progress.totalFiles === 0
              ? 'Preparing files...'
              : 'Collecting files...'}
        </span>
        {progress.totalFiles > 0 && (
          <span>
            {progress.completedFiles} of {progress.totalFiles}
          </span>
        )}
      </div>
      <div
        role="progressbar"
        aria-label="Collecting campaign media"
        aria-valuemin={0}
        aria-valuemax={progress.totalBytes || 1}
        aria-valuenow={progress.completedBytes}
        className="h-2 overflow-hidden rounded-full bg-surface-3"
      >
        <div
          className="h-full rounded-full bg-accent transition-[width] duration-200 motion-reduce:transition-none"
          style={{ width: `${percentage}%` }}
        />
      </div>
    </div>
  )
}

function DestinationPathBox({
  label,
  path,
  placeholder,
}: {
  label: string
  path: string | null
  placeholder?: string
}): React.JSX.Element {
  return (
    <div className="flex flex-col gap-1 rounded-md border border-border-subtle bg-surface-2 px-3 py-2">
      <span className="text-[11px] text-text-tertiary">{label}</span>
      <p className="select-all break-all font-mono text-[11px] text-text-secondary">
        {path ?? placeholder ?? 'Resolving destination...'}
      </p>
    </div>
  )
}

export function CollectMediaDialog({
  campaign,
  open,
  onOpenChange,
}: CollectMediaDialogProps): React.JSX.Element {
  const collectCampaignMedia = useCampaignStore((state) => state.collectCampaignMedia)
  const [destinationMode, setDestinationMode] = useState<DestinationMode>('managed')
  const [managedDestination, setManagedDestination] = useState<string | null>(null)
  const [customDestination, setCustomDestination] = useState<PickedCollectDestination | null>(null)
  const [pickingFolder, setPickingFolder] = useState(false)
  const [collecting, setCollecting] = useState(false)
  const [collectResult, setCollectResult] = useState<CollectCampaignMediaResult | null>(null)
  const [collectProgress, setCollectProgress] = useState<CollectMediaProgress>(emptyCollectProgress)

  useEffect(() => {
    if (!open) return
    let cancelled = false
    void window.api
      .getCollectMediaDestination(campaign.id)
      .then((resolvedPath) => {
        if (!cancelled) setManagedDestination(resolvedPath)
      })
      .catch(() => {
        if (!cancelled) setManagedDestination(null)
      })
    return () => {
      cancelled = true
    }
  }, [campaign.id, open])

  function resetState(): void {
    setDestinationMode('managed')
    setCustomDestination(null)
    setPickingFolder(false)
    setCollecting(false)
    setCollectResult(null)
    setCollectProgress(emptyCollectProgress())
  }

  function handleOpenChange(nextOpen: boolean): void {
    if (collecting) return
    if (!nextOpen) {
      resetState()
    }
    onOpenChange(nextOpen)
  }

  async function handlePickCustomDestination(): Promise<void> {
    if (collecting || pickingFolder) return
    setPickingFolder(true)
    try {
      const picked = await window.api.pickCollectMediaDestination(campaign.id, campaign.name)
      if (!picked) return
      setCustomDestination(picked)
      setDestinationMode('custom')
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : 'Could not select collection destination folder',
      )
    } finally {
      setPickingFolder(false)
    }
  }

  async function handleCollectMedia(): Promise<void> {
    if (collecting) return
    if (destinationMode === 'custom' && !customDestination) return

    setCollecting(true)
    setCollectProgress(emptyCollectProgress())
    try {
      const options =
        destinationMode === 'custom' && customDestination
          ? { destinationToken: customDestination.destinationToken }
          : undefined
      const result = await collectCampaignMedia(campaign.id, setCollectProgress, options)
      if (!result) {
        toast.error('Campaign no longer exists')
        resetState()
        onOpenChange(false)
        return
      }
      setCollectResult(result)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Failed to collect campaign media')
    } finally {
      setCollecting(false)
    }
  }

  const plannedDestinationPath =
    destinationMode === 'custom' ? (customDestination?.destinationPath ?? null) : managedDestination

  const displayedActiveDestination = collectResult?.destinationPath ?? plannedDestinationPath

  const canStartCollect =
    !collecting && !pickingFolder && (destinationMode === 'managed' || customDestination !== null)

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="max-w-[520px]" showCloseButton={false}>
        {collecting || collectResult ? (
          <>
            <DialogHeader>
              <DialogTitle>Collect media for &ldquo;{campaign.name}&rdquo;</DialogTitle>
              <DialogDescription>
                {destinationMode === 'custom'
                  ? 'Local media is copied into your chosen campaign media folder. Original files are not moved or deleted.'
                  : "Local media is copied into this campaign's internal managed media folder. Original files are not moved or deleted."}
              </DialogDescription>
            </DialogHeader>
            <div className="flex flex-col gap-4">
              {displayedActiveDestination && (
                <DestinationPathBox label="Destination" path={displayedActiveDestination} />
              )}
              <CollectionMetrics
                copiedFiles={collectProgress.copiedFiles}
                copiedBytes={collectProgress.copiedBytes}
                skippedFiles={collectProgress.skippedFiles}
              />
              <CollectProgress progress={collectProgress} complete={!collecting} />
              {collectProgress.failures.length > 0 ? (
                <CollectionFailures failures={collectProgress.failures} />
              ) : (
                !collecting && (
                  <div className="flex items-center gap-2 text-[13px] text-success">
                    <CheckCircle2 className="size-4 shrink-0" />
                    All referenced local files are available in the destination folder.
                  </div>
                )
              )}
            </div>
            <DialogFooter>
              <Button disabled={collecting} onClick={() => handleOpenChange(false)}>
                Close
              </Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>Collect media for &ldquo;{campaign.name}&rdquo;</DialogTitle>
              <DialogDescription>
                Copy all local music, ambient clips, and soundboard sounds into one campaign folder.
                Original files will not be moved or deleted.
              </DialogDescription>
            </DialogHeader>

            <div
              className="flex flex-col gap-3"
              role="radiogroup"
              aria-label="Collect media destination"
            >
              <label
                className={cn(
                  'flex cursor-pointer items-start gap-3 rounded-md border p-3 transition-colors',
                  destinationMode === 'managed'
                    ? 'border-accent bg-accent-muted/40'
                    : 'border-border hover:border-text-tertiary',
                )}
              >
                <input
                  type="radio"
                  name="collect-media-destination"
                  value="managed"
                  checked={destinationMode === 'managed'}
                  onChange={() => setDestinationMode('managed')}
                  className="mt-1 accent-accent"
                />
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <div className="flex items-center gap-2 text-[14px] font-medium text-text-primary">
                    <FolderCog className="size-4 text-text-secondary" />
                    Ambora managed folder
                  </div>
                  <p className="text-[12px] text-text-secondary">
                    Store copies inside Ambora&rsquo;s internal managed media folder for this
                    campaign.
                  </p>
                </div>
              </label>

              <label
                className={cn(
                  'flex cursor-pointer items-start gap-3 rounded-md border p-3 transition-colors',
                  destinationMode === 'custom'
                    ? 'border-accent bg-accent-muted/40'
                    : 'border-border hover:border-text-tertiary',
                )}
              >
                <input
                  type="radio"
                  name="collect-media-destination"
                  value="custom"
                  checked={destinationMode === 'custom'}
                  onChange={() => setDestinationMode('custom')}
                  className="mt-1 accent-accent"
                />
                <div className="flex min-w-0 flex-1 flex-col gap-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-[14px] font-medium text-text-primary">
                      <FolderOpen className="size-4 text-text-secondary" />
                      Choose destination folder
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      disabled={pickingFolder}
                      onClick={(event) => {
                        event.preventDefault()
                        void handlePickCustomDestination()
                      }}
                    >
                      {customDestination ? 'Change folder' : 'Choose folder'}
                    </Button>
                  </div>
                  <p className="text-[12px] text-text-secondary">
                    Create a dedicated campaign media folder with music, ambient, and soundboard
                    subdirectories inside a folder you select.
                  </p>
                </div>
              </label>

              <DestinationPathBox
                label="Media will be collected to"
                path={plannedDestinationPath}
                placeholder={
                  destinationMode === 'custom'
                    ? 'Choose a destination folder to preview the campaign media path.'
                    : 'Resolving managed destination...'
                }
              />
            </div>

            <DialogFooter>
              <Button variant="ghost" onClick={() => handleOpenChange(false)}>
                Cancel
              </Button>
              <Button disabled={!canStartCollect} onClick={() => void handleCollectMedia()}>
                Collect Media
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
