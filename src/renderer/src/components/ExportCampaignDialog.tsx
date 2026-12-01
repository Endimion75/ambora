import { useState } from 'react'
import { AlertTriangle, Archive, CheckCircle2, FileJson } from 'lucide-react'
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
import { serializeCampaignForExport } from '@/lib/campaignExport'
import { cn } from '@/lib/utils'
import type {
  ArchiveMissingFile,
  Campaign,
  CampaignArchiveProgress,
  ExportCampaignArchiveResult,
} from '@/lib/types'

type ExportMode = 'config' | 'complete'

interface ExportCampaignDialogProps {
  campaign: Campaign
  open: boolean
  onOpenChange: (open: boolean) => void
}

function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  const unitIndex = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1)
  const value = bytes / 1024 ** unitIndex
  return `${value >= 10 || unitIndex === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[unitIndex]}`
}

function emptyArchiveProgress(): CampaignArchiveProgress {
  return {
    phase: 'verifying',
    completedFiles: 0,
    totalFiles: 0,
    completedBytes: 0,
    totalBytes: 0,
  }
}

export function ExportCampaignDialog({
  campaign,
  open,
  onOpenChange,
}: ExportCampaignDialogProps): React.JSX.Element {
  const [mode, setMode] = useState<ExportMode>('config')
  const [preserveLocalPaths, setPreserveLocalPaths] = useState(true)
  const [exporting, setExporting] = useState(false)
  const [progress, setProgress] = useState<CampaignArchiveProgress>(emptyArchiveProgress)
  const [missingFiles, setMissingFiles] = useState<ArchiveMissingFile[]>([])
  const [archiveResult, setArchiveResult] = useState<ExportCampaignArchiveResult | null>(null)

  function resetState(): void {
    setMode('config')
    setPreserveLocalPaths(true)
    setExporting(false)
    setProgress(emptyArchiveProgress())
    setMissingFiles([])
    setArchiveResult(null)
  }

  function handleOpenChange(nextOpen: boolean): void {
    if (exporting) return
    if (!nextOpen) {
      resetState()
    }
    onOpenChange(nextOpen)
  }

  async function handleExportConfig(): Promise<void> {
    setExporting(true)
    try {
      const appVersion = await window.api.getAppVersion()
      const json = serializeCampaignForExport(campaign, appVersion, { preserveLocalPaths })
      const suggestedName = `${campaign.name.replace(/[^a-zA-Z0-9 _-]/g, '')}.ambora`
      const saved = await window.api.exportCampaign(json, suggestedName)
      if (saved) {
        toast.success(
          preserveLocalPaths
            ? 'Campaign configuration exported with local file paths'
            : 'Campaign configuration exported',
        )
        resetState()
        onOpenChange(false)
      }
    } catch {
      toast.error('Failed to export campaign')
    } finally {
      setExporting(false)
    }
  }

  async function handleExportComplete(allowIncomplete: boolean): Promise<void> {
    setExporting(true)
    setArchiveResult(null)
    if (!allowIncomplete) setMissingFiles([])
    setProgress(emptyArchiveProgress())

    try {
      const result = await window.api.exportCampaignArchive(
        campaign,
        { allowIncomplete },
        setProgress,
      )
      if (result.canceled) {
        setExporting(false)
        return
      }
      if (!result.ok) {
        if (result.missingFiles.length > 0 && !allowIncomplete) {
          setMissingFiles(result.missingFiles)
        } else {
          toast.error(result.error ?? 'Failed to create campaign backup')
        }
        return
      }
      setMissingFiles(result.missingFiles)
      setArchiveResult(result)
      if (result.complete) {
        toast.success('Complete campaign backup exported')
      } else {
        toast.warning(
          `Partial campaign backup exported (${String(result.missingFiles.length)} missing file${result.missingFiles.length === 1 ? '' : 's'} excluded)`,
        )
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Failed to create campaign backup')
    } finally {
      setExporting(false)
    }
  }

  const percentage =
    progress.phase === 'complete'
      ? 100
      : progress.totalBytes > 0
        ? Math.round((progress.completedBytes / progress.totalBytes) * 100)
        : progress.totalFiles > 0
          ? Math.round((progress.completedFiles / progress.totalFiles) * 100)
          : 0

  const phaseLabel =
    progress.phase === 'verifying'
      ? 'Verifying audio files...'
      : progress.phase === 'writing'
        ? 'Writing backup archive...'
        : 'Backup finished'

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="max-w-[500px]" showCloseButton={!exporting}>
        {archiveResult ? (
          <>
            <DialogHeader>
              <DialogTitle>
                {archiveResult.complete ? 'Complete backup created' : 'Partial backup created'}
              </DialogTitle>
              <DialogDescription>
                {archiveResult.complete
                  ? `Exported "${campaign.name}" with all referenced local audio assets. The original campaign and files were not modified.`
                  : `Exported "${campaign.name}" as an incomplete backup because some source audio files were unavailable.`}
              </DialogDescription>
            </DialogHeader>

            <div className="flex flex-col gap-3">
              <div className="grid grid-cols-3 gap-3">
                <div className="flex min-w-0 flex-col gap-1 rounded-md bg-surface-2 p-3">
                  <span className="text-[11px] text-text-tertiary">Audio assets</span>
                  <span className="truncate text-[14px] font-medium text-text-primary">
                    {String(archiveResult.exportedAssets)}
                  </span>
                </div>
                <div className="flex min-w-0 flex-col gap-1 rounded-md bg-surface-2 p-3">
                  <span className="text-[11px] text-text-tertiary">Audio size</span>
                  <span className="truncate text-[14px] font-medium text-text-primary">
                    {formatBytes(archiveResult.totalAssetBytes)}
                  </span>
                </div>
                <div className="flex min-w-0 flex-col gap-1 rounded-md bg-surface-2 p-3">
                  <span className="text-[11px] text-text-tertiary">Deduplicated</span>
                  <span className="truncate text-[14px] font-medium text-text-primary">
                    {String(archiveResult.deduplicatedReferences)}
                  </span>
                </div>
              </div>

              {archiveResult.complete ? (
                <div className="flex items-center gap-2 text-[13px] text-success">
                  <CheckCircle2 className="size-4 shrink-0" />
                  All local audio files were verified and bundled into the archive.
                </div>
              ) : (
                <div className="flex items-start gap-2 rounded-md border border-warning/30 bg-warning/10 p-3 text-[12px] text-warning">
                  <AlertTriangle className="mt-0.5 size-4 shrink-0" />
                  <span>
                    This archive is marked incomplete ({String(archiveResult.missingFiles.length)}{' '}
                    missing or unreadable audio file
                    {archiveResult.missingFiles.length === 1 ? '' : 's'} excluded).
                  </span>
                </div>
              )}
            </div>

            <DialogFooter>
              <Button onClick={() => handleOpenChange(false)}>Close</Button>
            </DialogFooter>
          </>
        ) : exporting && mode === 'complete' ? (
          <>
            <DialogHeader>
              <DialogTitle>Exporting &ldquo;{campaign.name}&rdquo;</DialogTitle>
              <DialogDescription>
                Bundling campaign settings and local audio assets into a portable ZIP archive.
                Original files are not modified.
              </DialogDescription>
            </DialogHeader>

            <div className="flex flex-col gap-2" aria-live="polite">
              <div className="flex items-center justify-between text-[12px] text-text-secondary">
                <span>{phaseLabel}</span>
                {progress.totalFiles > 0 && (
                  <span className="tabular-nums">
                    {progress.completedFiles} of {progress.totalFiles} (
                    {formatBytes(progress.completedBytes)} / {formatBytes(progress.totalBytes)})
                  </span>
                )}
              </div>
              <div
                role="progressbar"
                aria-label="Exporting complete campaign archive"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={percentage}
                className="h-2 overflow-hidden rounded-full bg-surface-3"
              >
                <div
                  className="h-full rounded-full bg-accent transition-[width] duration-200 motion-reduce:transition-none"
                  style={{ width: `${percentage}%` }}
                />
              </div>
            </div>

            <DialogFooter>
              <Button disabled>Exporting...</Button>
            </DialogFooter>
          </>
        ) : missingFiles.length > 0 ? (
          <>
            <DialogHeader>
              <DialogTitle>Missing or unreadable audio files</DialogTitle>
              <DialogDescription>
                A complete backup cannot be created because {String(missingFiles.length)} audio
                reference{missingFiles.length === 1 ? '' : 's'} could not be read. Relocate missing
                files first using &ldquo;Relocate media library&rdquo;, or export a partial backup
                explicitly marked incomplete.
              </DialogDescription>
            </DialogHeader>

            <div className="flex max-h-60 flex-col gap-2 overflow-y-auto rounded-md border border-warning/30 bg-warning/10 p-3">
              <div className="flex items-center gap-2 text-[13px] font-medium text-warning">
                <AlertTriangle className="size-4 shrink-0" />
                {String(missingFiles.length)} unavailable source file
                {missingFiles.length === 1 ? '' : 's'}
              </div>
              <ul className="flex flex-col gap-2">
                {missingFiles.map((item, idx) => (
                  <li key={`${item.sourcePath}-${idx}`} className="min-w-0 text-[12px]">
                    <p className="font-medium text-text-primary">
                      {item.itemName}
                      {item.contextName ? (
                        <span className="font-normal text-text-tertiary">
                          {' '}
                          · {item.contextName}
                        </span>
                      ) : null}
                    </p>
                    {item.sourcePath && (
                      <p className="break-all text-text-secondary">{item.sourcePath}</p>
                    )}
                    <p className="text-warning/90">{item.reason}</p>
                  </li>
                ))}
              </ul>
            </div>

            <DialogFooter className="gap-2 sm:justify-between">
              <Button variant="ghost" onClick={() => setMissingFiles([])}>
                Back
              </Button>
              <div className="flex items-center gap-2">
                <Button variant="outline" onClick={() => void handleExportComplete(true)}>
                  Export partial backup anyway
                </Button>
                <Button onClick={() => handleOpenChange(false)}>Cancel</Button>
              </div>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>Export &ldquo;{campaign.name}&rdquo;</DialogTitle>
              <DialogDescription>Choose what to include in the exported file.</DialogDescription>
            </DialogHeader>

            <div className="flex flex-col gap-3" role="radiogroup" aria-label="Export type">
              <label
                className={cn(
                  'flex cursor-pointer items-start gap-3 rounded-md border p-3 transition-colors',
                  mode === 'config'
                    ? 'border-accent bg-accent-muted/40'
                    : 'border-border hover:border-text-tertiary',
                )}
              >
                <input
                  type="radio"
                  name="campaign-export-mode"
                  value="config"
                  checked={mode === 'config'}
                  onChange={() => setMode('config')}
                  className="mt-1 accent-accent"
                />
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <div className="flex items-center gap-2 text-[14px] font-medium text-text-primary">
                    <FileJson className="size-4 text-text-secondary" />
                    Configuration only (.ambora)
                  </div>
                  <p className="text-[12px] text-text-secondary">
                    Exports climates, presets, track toggles, soundboard settings, and YouTube
                    references without bundling audio files.
                  </p>
                </div>
              </label>

              {mode === 'config' && (
                <label className="ml-7 flex cursor-pointer items-start gap-2.5 rounded-md bg-surface-2 px-3 py-2.5 text-[13px] text-text-primary">
                  <input
                    type="checkbox"
                    checked={preserveLocalPaths}
                    onChange={(event) => setPreserveLocalPaths(event.target.checked)}
                    className="mt-0.5 size-4 accent-accent"
                  />
                  <span className="flex flex-col gap-0.5">
                    <span className="font-medium">Preserve local audio file paths</span>
                    <span className="text-[11px] text-text-secondary">
                      Keep local music, ambient, and soundboard paths for backup or relocation.
                      Uncheck to strip paths before sharing.
                    </span>
                  </span>
                </label>
              )}

              <label
                className={cn(
                  'flex cursor-pointer items-start gap-3 rounded-md border p-3 transition-colors',
                  mode === 'complete'
                    ? 'border-accent bg-accent-muted/40'
                    : 'border-border hover:border-text-tertiary',
                )}
              >
                <input
                  type="radio"
                  name="campaign-export-mode"
                  value="complete"
                  checked={mode === 'complete'}
                  onChange={() => setMode('complete')}
                  className="mt-1 accent-accent"
                />
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <div className="flex items-center gap-2 text-[14px] font-medium text-text-primary">
                    <Archive className="size-4 text-text-secondary" />
                    Complete campaign (.ambora.zip)
                  </div>
                  <p className="text-[12px] text-text-secondary">
                    Self-contained portable ZIP backup with campaign configuration and all
                    referenced local audio files (deduplicated). YouTube tracks are preserved
                    without downloading. Original campaign and files remain untouched.
                  </p>
                </div>
              </label>
            </div>

            <DialogFooter>
              <Button variant="ghost" onClick={() => handleOpenChange(false)} disabled={exporting}>
                Cancel
              </Button>
              <Button
                disabled={exporting}
                onClick={() => {
                  if (mode === 'config') {
                    void handleExportConfig()
                  } else {
                    void handleExportComplete(false)
                  }
                }}
              >
                {mode === 'config' ? 'Export Configuration' : 'Export Complete Campaign'}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
