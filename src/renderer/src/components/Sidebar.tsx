import { useState } from 'react'
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Download,
  Library,
  MoreVertical,
  Plus,
  RotateCcw,
} from 'lucide-react'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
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
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useCampaignStore } from '@/store/campaignStore'
import { useInlineEdit } from '@/hooks/useInlineEdit'
import { cn } from '@/lib/utils'
import { toast } from 'sonner'
import {
  collectCampaignLocalPaths,
  deserializeCampaignFromImport,
  validateCampaignImportAgainstLibrary,
} from '@/lib/campaignExport'
import type {
  ArchiveImportSummary,
  Campaign,
  CampaignArchiveProgress,
  CollectCampaignMediaResult,
  CollectMediaProgress,
} from '@/lib/types'
import { AmboraLogo } from './AmboraLogo'
import { QRCodePanel } from './QRCodePanel'
import { UpdateNotice } from './UpdateNotice'
import { SidebarSection } from './SidebarSection'
import { AudioMixer } from './AudioMixer'
import { ActiveSounds } from './ActiveSounds'
import { ExportCampaignDialog } from './ExportCampaignDialog'
import { RelocateMediaDialog } from './RelocateMediaDialog'
import { useAudioEngine } from '@/hooks/useAudioEngine'

function CampaignItem({
  campaign,
  isActive,
  onSelect,
}: {
  campaign: Campaign
  isActive: boolean
  onSelect: () => void
}): React.JSX.Element {
  const { id, name } = campaign
  const { updateCampaign, deleteCampaign, collectCampaignMedia } = useCampaignStore()
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [exportOpen, setExportOpen] = useState(false)
  const [relocateOpen, setRelocateOpen] = useState(false)
  const [collectOpen, setCollectOpen] = useState(false)
  const [collecting, setCollecting] = useState(false)
  const [collectResult, setCollectResult] = useState<CollectCampaignMediaResult | null>(null)
  const [collectProgress, setCollectProgress] = useState<CollectMediaProgress>({
    completedFiles: 0,
    totalFiles: 0,
    copiedFiles: 0,
    skippedFiles: 0,
    failedFiles: 0,
    completedBytes: 0,
    copiedBytes: 0,
    totalBytes: 0,
    failures: [],
  })

  const {
    isEditing: renameIsEditing,
    editValue: renameEditValue,
    setEditValue: setRenameEditValue,
    startEditing: startRenameEditing,
    handleSave: handleRenameSave,
    handleKeyDown: handleRenameKeyDown,
    inputProps: renameInputProps,
  } = useInlineEdit({
    value: name,
    onSave: (newName) => updateCampaign(id, { name: newName }),
  })

  function handleDelete(): void {
    deleteCampaign(id)
    toast.success('Campaign deleted')
  }

  async function handleCollectMedia(): Promise<void> {
    setCollecting(true)
    setCollectProgress(emptyCollectProgress())
    try {
      const result = await collectCampaignMedia(id, setCollectProgress)
      if (!result) {
        toast.error('Campaign no longer exists')
        setCollectOpen(false)
        return
      }
      setCollectResult(result)
    } catch {
      toast.error('Failed to collect campaign media')
    } finally {
      setCollecting(false)
    }
  }

  function openCollectDialog(): void {
    setCollectResult(null)
    setCollectProgress(emptyCollectProgress())
    setCollectOpen(true)
  }

  return (
    <>
      <div
        className={cn(
          'group flex items-center gap-1 overflow-hidden rounded-md px-3 py-2 text-[14px] transition-colors',
          isActive ? 'bg-accent-muted text-text-primary' : 'text-text-secondary hover:bg-surface-3',
        )}
      >
        {renameIsEditing ? (
          <Input
            {...renameInputProps}
            value={renameEditValue}
            onChange={(e) => setRenameEditValue(e.target.value)}
            onBlur={handleRenameSave}
            onKeyDown={handleRenameKeyDown}
            className="h-6 flex-1 text-[14px]"
          />
        ) : (
          <button type="button" className="min-w-0 flex-1 truncate text-left" onClick={onSelect}>
            {name}
          </button>
        )}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon-xs"
              className="shrink-0 text-text-tertiary hover:text-text-primary"
            >
              <MoreVertical className="size-3.5" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" side="right">
            <DropdownMenuItem onClick={startRenameEditing}>Rename</DropdownMenuItem>
            <DropdownMenuItem onClick={openCollectDialog}>Collect Media</DropdownMenuItem>
            <DropdownMenuItem onClick={() => setRelocateOpen(true)}>
              Relocate media library
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => setExportOpen(true)}>Export</DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onClick={() => setDeleteOpen(true)}>
              Delete
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <ExportCampaignDialog campaign={campaign} open={exportOpen} onOpenChange={setExportOpen} />

      <RelocateMediaDialog campaign={campaign} open={relocateOpen} onOpenChange={setRelocateOpen} />

      <AlertDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete &ldquo;{name}&rdquo;?</AlertDialogTitle>
            <AlertDialogDescription>
              This will permanently delete this campaign and all its data.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={handleDelete}>
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Dialog
        open={collectOpen}
        onOpenChange={(open) => {
          if (!collecting) setCollectOpen(open)
        }}
      >
        <DialogContent className="max-w-[480px]" showCloseButton={false}>
          {collecting || collectResult ? (
            <>
              <DialogHeader>
                <DialogTitle>Collect media for &ldquo;{name}&rdquo;</DialogTitle>
                <DialogDescription>
                  Local media is copied into this campaign&rsquo;s internal managed media folder.
                  Original files are not moved or deleted.
                </DialogDescription>
              </DialogHeader>
              <div className="flex flex-col gap-4">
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
                      <CheckCircle2 className="size-4" />
                      All referenced local files are available in the campaign folder.
                    </div>
                  )
                )}
              </div>
              <DialogFooter>
                <Button disabled={collecting} onClick={() => setCollectOpen(false)}>
                  Close
                </Button>
              </DialogFooter>
            </>
          ) : (
            <>
              <DialogHeader>
                <DialogTitle>Collect media for &ldquo;{name}&rdquo;?</DialogTitle>
                <DialogDescription>
                  Copy all local music, ambient clips, and soundboard sounds into this
                  campaign&rsquo;s internal managed media folder. Original files will not be moved
                  or deleted.
                </DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <Button variant="ghost" onClick={() => setCollectOpen(false)}>
                  Cancel
                </Button>
                <Button onClick={() => void handleCollectMedia()}>Collect Media</Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
    </>
  )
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

export function Sidebar(): React.JSX.Element {
  const { campaigns, activeCampaignId, setActiveCampaign, createCampaign, importCampaign } =
    useCampaignStore()
  const audioEngine = useAudioEngine()
  const [newDialogOpen, setNewDialogOpen] = useState(false)
  const [mode, setMode] = useState<'campaigns' | 'live'>(() =>
    localStorage.getItem('ambora:sidebar-mode') === 'live' ? 'live' : 'campaigns',
  )
  const [liveCount, setLiveCount] = useState(0)
  const [campaignsOpen, setCampaignsOpen] = useState(true)
  const [phoneOpen, setPhoneOpen] = useState(true)
  const [newName, setNewName] = useState('')
  const [newDescription, setNewDescription] = useState('')
  type ImportPreviewState =
    | {
        kind: 'config'
        campaign: Campaign
        warnings: string[]
        preservedFoundCount: number
        missingPreservedPaths: Array<{ path: string; reason: string }>
      }
    | {
        kind: 'archive'
        importToken: string
        campaign: Campaign
        summary: ArchiveImportSummary
        warnings: string[]
      }

  const [importPreview, setImportPreview] = useState<ImportPreviewState | null>(null)
  const [importingArchive, setImportingArchive] = useState(false)
  const [archiveImportProgress, setArchiveImportProgress] = useState<CampaignArchiveProgress>({
    phase: 'extracting',
    completedFiles: 0,
    totalFiles: 0,
    completedBytes: 0,
    totalBytes: 0,
  })

  function selectMode(nextMode: 'campaigns' | 'live'): void {
    setMode(nextMode)
    localStorage.setItem('ambora:sidebar-mode', nextMode)
  }

  function handleResetPositions(): void {
    audioEngine.resetClimatePositions()
    toast.success('Saved climate positions reset')
  }

  function handleCreate(): void {
    const trimmed = newName.trim()
    if (!trimmed) return
    const campaign = createCampaign(trimmed, newDescription.trim() || undefined)
    setActiveCampaign(campaign.id)
    setNewName('')
    setNewDescription('')
    setNewDialogOpen(false)
    toast.success('Campaign created')
  }

  async function handleImportFile(): Promise<void> {
    try {
      const inspected = await window.api.inspectCampaignImport()
      if (!inspected) return

      if (inspected.kind === 'archive') {
        const aggregateCheck = validateCampaignImportAgainstLibrary(
          campaigns,
          inspected.previewCampaign,
        )
        if (!aggregateCheck.ok) {
          toast.error(aggregateCheck.error)
          return
        }
        setImportPreview({
          kind: 'archive',
          importToken: inspected.importToken,
          campaign: inspected.previewCampaign,
          summary: inspected.summary,
          warnings: inspected.warnings,
        })
        return
      }

      const result = deserializeCampaignFromImport(inspected.rawJson, campaigns)
      if (!result.success) {
        toast.error(result.error)
        return
      }

      const localPaths = collectCampaignLocalPaths(result.campaign)
      let preservedFoundCount = 0
      const missingPreservedPaths: Array<{ path: string; reason: string }> = []
      if (localPaths.length > 0) {
        const statuses = await window.api.checkAudioPaths(localPaths)
        for (const filePath of localPaths) {
          const status = statuses[filePath]
          if (status?.exists) {
            preservedFoundCount += 1
          } else {
            missingPreservedPaths.push({
              path: filePath,
              reason: status?.reason ?? 'File not found',
            })
          }
        }
      }

      const warnings = [...result.warnings]
      if (missingPreservedPaths.length > 0) {
        warnings.push(
          `${String(missingPreservedPaths.length)} preserved local audio file${missingPreservedPaths.length === 1 ? '' : 's'} could not be found on this machine. Their saved paths will be kept so you can relocate them later.`,
        )
      }

      setImportPreview({
        kind: 'config',
        campaign: result.campaign,
        warnings,
        preservedFoundCount,
        missingPreservedPaths,
      })
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Failed to read import file')
    }
  }

  async function handleConfirmImport(): Promise<void> {
    if (!importPreview || importingArchive) return

    if (importPreview.kind === 'config') {
      const imported = await importCampaign(importPreview.campaign)
      if (!imported.ok) {
        setImportPreview(null)
        return
      }
      setActiveCampaign(importPreview.campaign.id)
      toast.success(`Imported "${importPreview.campaign.name}"`)
      setImportPreview(null)
      return
    }

    setImportingArchive(true)
    setArchiveImportProgress({
      phase: 'extracting',
      completedFiles: 0,
      totalFiles: importPreview.summary.assetCount,
      completedBytes: 0,
      totalBytes: importPreview.summary.totalAssetBytes,
    })

    try {
      const result = await window.api.importCampaignArchive(
        importPreview.importToken,
        setArchiveImportProgress,
      )
      if (!result.ok || !result.campaign) {
        toast.error(result.error ?? 'Failed to restore campaign backup')
        setImportPreview(null)
        return
      }
      const imported = await importCampaign(result.campaign)
      if (!imported.ok) {
        if (result.restoreToken) {
          await window.api.discardRestoredArchive(result.restoreToken).catch(() => undefined)
        }
        setImportPreview(null)
        return
      }
      setActiveCampaign(result.campaign.id)
      if (result.complete === false) {
        toast.warning(
          `Imported "${result.campaign.name}" from an incomplete backup (${String(result.restoredAssets)} audio asset${result.restoredAssets === 1 ? '' : 's'} restored)`,
        )
      } else {
        toast.success(
          `Imported "${result.campaign.name}" (${String(result.restoredAssets)} audio asset${result.restoredAssets === 1 ? '' : 's'} restored)`,
        )
      }
      setImportPreview(null)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Failed to restore campaign backup')
      setImportPreview(null)
    } finally {
      setImportingArchive(false)
    }
  }

  return (
    <aside className="flex w-[260px] shrink-0 flex-col border-r border-border-subtle bg-surface-1">
      <div className="flex items-center gap-3 px-5 pt-5 pb-4">
        <AmboraLogo size={32} />
        <h1 className="text-[22px] font-light tracking-[0.25em] text-text-primary opacity-95">
          AMBORA
        </h1>
      </div>

      <div className="grid grid-cols-2 gap-1 px-3 pb-3" role="tablist" aria-label="Sidebar mode">
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'campaigns'}
          className={cn(
            'flex min-h-9 items-center justify-center gap-2 rounded text-[12px] transition-colors',
            mode === 'campaigns'
              ? 'bg-surface-3 text-text-primary'
              : 'text-text-tertiary hover:bg-surface-2 hover:text-text-secondary',
          )}
          onClick={() => selectMode('campaigns')}
        >
          <Library className="size-3.5" />
          Campaigns
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'live'}
          className={cn(
            'flex min-h-9 items-center justify-center gap-2 rounded text-[12px] transition-colors',
            mode === 'live'
              ? 'bg-surface-3 text-text-primary'
              : 'text-text-tertiary hover:bg-surface-2 hover:text-text-secondary',
          )}
          onClick={() => selectMode('live')}
        >
          <Activity className="size-3.5" />
          Live
          {liveCount > 0 && (
            <span className="flex min-w-4 items-center justify-center rounded-full bg-accent-muted px-1 text-[10px] tabular-nums text-accent">
              {liveCount}
            </span>
          )}
        </button>
      </div>

      <div
        role="tabpanel"
        className={cn('min-h-0 flex-1 flex-col', mode === 'campaigns' ? 'flex' : 'hidden')}
      >
        <SidebarSection
          title="Campaigns"
          open={campaignsOpen}
          onToggle={() => setCampaignsOpen((open) => !open)}
          trailing={<span className="text-[10px] font-normal">{campaigns.length}</span>}
          fill
        >
          <ScrollArea className="flex-1 px-2 [&_[data-slot=scroll-area-viewport]>div]:!block">
            <div className="flex flex-col gap-0.5">
              {campaigns.map((c) => (
                <CampaignItem
                  key={c.id}
                  campaign={c}
                  isActive={c.id === activeCampaignId}
                  onSelect={() => setActiveCampaign(c.id)}
                />
              ))}
            </div>
          </ScrollArea>

          <div className="flex flex-col gap-0.5 px-3 py-2">
            <Button
              variant="ghost"
              className="w-full justify-start gap-2 text-text-secondary"
              onClick={() => setNewDialogOpen(true)}
            >
              <Plus className="size-4" />
              New Campaign
            </Button>
            <Button
              variant="ghost"
              className="w-full justify-start gap-2 text-text-secondary"
              onClick={handleImportFile}
            >
              <Download className="size-4" />
              Import Campaign
            </Button>
          </div>
        </SidebarSection>

        <UpdateNotice />

        <QRCodePanel open={phoneOpen} onToggle={() => setPhoneOpen((open) => !open)} />
      </div>

      <div
        role="tabpanel"
        className={cn('min-h-0 flex-1 flex-col', mode === 'live' ? 'flex' : 'hidden')}
      >
        <ActiveSounds fill onCountChange={setLiveCount} />
        <div className="mt-auto">
          <div className="border-t border-border-subtle px-3 py-2">
            <Button
              variant="ghost"
              className="w-full justify-start gap-2 text-text-secondary"
              onClick={handleResetPositions}
              title="Start climates from their first track"
            >
              <RotateCcw className="size-4" />
              Reset saved positions
            </Button>
          </div>
          <AudioMixer />
        </div>
      </div>

      <Dialog open={newDialogOpen} onOpenChange={setNewDialogOpen}>
        <DialogContent className="max-w-[400px]">
          <DialogHeader>
            <DialogTitle>New Campaign</DialogTitle>
            <DialogDescription>Create a new campaign to organize your climates.</DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-2">
              <Label htmlFor="campaign-name">Name</Label>
              <Input
                id="campaign-name"
                placeholder="Campaign name"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleCreate()
                }}
              />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="campaign-desc">Description (optional)</Label>
              <Input
                id="campaign-desc"
                placeholder="A brief description..."
                value={newDescription}
                onChange={(e) => setNewDescription(e.target.value)}
              />
            </div>
          </div>
          <DialogFooter>
            <Button onClick={handleCreate} disabled={!newName.trim()}>
              Create
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={importPreview !== null}
        onOpenChange={(open) => {
          if (!open && !importingArchive) setImportPreview(null)
        }}
      >
        <DialogContent className="max-w-[460px]" showCloseButton={!importingArchive}>
          <DialogHeader>
            <DialogTitle>
              {importingArchive
                ? 'Restoring Campaign Backup'
                : importPreview?.kind === 'archive'
                  ? 'Import Complete Campaign'
                  : 'Import Campaign'}
            </DialogTitle>
            <DialogDescription>
              {importingArchive
                ? 'Extracting bundled audio files into Ambora managed storage.'
                : importPreview?.kind === 'archive'
                  ? 'Review this portable backup before restoring it as a new independent campaign.'
                  : 'Review the campaign before importing.'}
            </DialogDescription>
          </DialogHeader>
          {importPreview && importingArchive ? (
            <div className="flex flex-col gap-2" aria-live="polite">
              <div className="flex items-center justify-between text-[12px] text-text-secondary">
                <span>Restoring audio files...</span>
                {archiveImportProgress.totalFiles > 0 && (
                  <span className="tabular-nums">
                    {archiveImportProgress.completedFiles} of {archiveImportProgress.totalFiles} (
                    {formatBytes(archiveImportProgress.completedBytes)} /{' '}
                    {formatBytes(archiveImportProgress.totalBytes)})
                  </span>
                )}
              </div>
              <div
                role="progressbar"
                aria-label="Restoring campaign backup"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={
                  archiveImportProgress.totalBytes > 0
                    ? Math.round(
                        (archiveImportProgress.completedBytes / archiveImportProgress.totalBytes) *
                          100,
                      )
                    : 100
                }
                className="h-2 overflow-hidden rounded-full bg-surface-3"
              >
                <div
                  className="h-full rounded-full bg-accent transition-[width] duration-200 motion-reduce:transition-none"
                  style={{
                    width: `${
                      archiveImportProgress.totalBytes > 0
                        ? Math.round(
                            (archiveImportProgress.completedBytes /
                              archiveImportProgress.totalBytes) *
                              100,
                          )
                        : 100
                    }%`,
                  }}
                />
              </div>
            </div>
          ) : (
            importPreview && (
              <div className="flex flex-col gap-3">
                <div className="flex flex-col gap-1">
                  <p className="text-[14px] font-medium text-text-primary">
                    {importPreview.campaign.name}
                  </p>
                  {importPreview.campaign.description && (
                    <p className="text-[13px] text-text-secondary">
                      {importPreview.campaign.description}
                    </p>
                  )}
                  <p className="text-[13px] text-text-secondary">
                    {importPreview.campaign.climates.length} climate
                    {importPreview.campaign.climates.length !== 1 ? 's' : ''}
                    {' / '}
                    {importPreview.campaign.climates.reduce(
                      (sum, cl) => sum + cl.tracks.length,
                      0,
                    )}{' '}
                    track
                    {importPreview.campaign.climates.reduce(
                      (sum, cl) => sum + cl.tracks.length,
                      0,
                    ) !== 1
                      ? 's'
                      : ''}
                    {importPreview.kind === 'archive' && (
                      <>
                        {' · '}
                        {importPreview.summary.assetCount} bundled audio asset
                        {importPreview.summary.assetCount !== 1 ? 's' : ''} (
                        {formatBytes(importPreview.summary.totalAssetBytes)})
                      </>
                    )}
                  </p>
                </div>

                {importPreview.kind === 'config' &&
                  importPreview.preservedFoundCount > 0 &&
                  importPreview.missingPreservedPaths.length === 0 && (
                    <div className="flex items-center gap-2 text-[12px] text-success">
                      <CheckCircle2 className="size-4 shrink-0" />
                      All {String(importPreview.preservedFoundCount)} preserved local audio file
                      {importPreview.preservedFoundCount === 1 ? '' : 's'} found on disk.
                    </div>
                  )}

                {importPreview.kind === 'archive' && importPreview.summary.complete && (
                  <div className="flex items-center gap-2 text-[12px] text-success">
                    <CheckCircle2 className="size-4 shrink-0" />
                    Complete portable backup — audio will be restored into managed storage without
                    overwriting existing campaigns.
                  </div>
                )}

                {importPreview.warnings.length > 0 && (
                  <div className="flex max-h-48 flex-col gap-2 overflow-y-auto rounded-md border border-warning/30 bg-warning/10 p-3">
                    <div className="flex items-center gap-2 text-[13px] font-medium text-warning">
                      <AlertTriangle className="size-4 shrink-0" />
                      Warnings
                    </div>
                    <ul className="flex flex-col gap-1">
                      {importPreview.warnings.map((w) => (
                        <li key={w} className="text-[12px] text-warning/80">
                          {w}
                        </li>
                      ))}
                    </ul>
                    {importPreview.kind === 'config' &&
                      importPreview.missingPreservedPaths.length > 0 && (
                        <ul className="mt-1 flex flex-col gap-1 border-t border-warning/20 pt-2">
                          {importPreview.missingPreservedPaths.slice(0, 10).map((item) => (
                            <li
                              key={item.path}
                              className="break-all text-[11px] text-text-secondary"
                            >
                              {item.path} <span className="text-warning/80">({item.reason})</span>
                            </li>
                          ))}
                          {importPreview.missingPreservedPaths.length > 10 && (
                            <li className="text-[11px] text-warning/80">
                              …and {String(importPreview.missingPreservedPaths.length - 10)} more
                            </li>
                          )}
                        </ul>
                      )}
                  </div>
                )}
              </div>
            )
          )}
          <DialogFooter>
            <Button
              variant="ghost"
              disabled={importingArchive}
              onClick={() => setImportPreview(null)}
            >
              Cancel
            </Button>
            <Button disabled={importingArchive} onClick={() => void handleConfirmImport()}>
              {importingArchive ? 'Restoring...' : 'Import'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </aside>
  )
}
