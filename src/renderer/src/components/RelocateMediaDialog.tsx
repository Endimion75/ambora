import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, CheckCircle2, FolderOpen } from 'lucide-react'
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
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useCampaignStore } from '@/store/campaignStore'
import type { AudioPathCheckEntry, Campaign } from '@/lib/types'
import {
  detectCampaignMediaFolders,
  previewCampaignMediaRelocation,
} from '../../../shared/mediaRelocation'

interface RelocateMediaDialogProps {
  campaign: Campaign
  open: boolean
  onOpenChange: (open: boolean) => void
}

export function RelocateMediaDialog({
  campaign,
  open,
  onOpenChange,
}: RelocateMediaDialogProps): React.JSX.Element {
  const relocateCampaignMedia = useCampaignStore((state) => state.relocateCampaignMedia)
  const [originalFolder, setOriginalFolder] = useState('')
  const [replacementFolder, setReplacementFolder] = useState('')
  const [checkedState, setCheckedState] = useState<{
    key: string
    status: Record<string, AudioPathCheckEntry>
  }>({ key: '', status: {} })
  const checkSeqRef = useRef(0)

  const detectedFolders = useMemo(() => detectCampaignMediaFolders(campaign), [campaign])

  const preview = useMemo(() => {
    if (!originalFolder.trim() || !replacementFolder.trim()) return null
    return previewCampaignMediaRelocation(
      campaign,
      originalFolder,
      replacementFolder,
      window.api.platform,
    )
  }, [campaign, originalFolder, replacementFolder])

  const previewPathsKey = useMemo(() => {
    if (!preview || !preview.valid || preview.uniqueReplacementPaths.length === 0) return ''
    return preview.uniqueReplacementPaths.join('\0')
  }, [preview])

  useEffect(() => {
    if (!open || !previewPathsKey || !preview) return

    const seq = ++checkSeqRef.current
    const pathsToCheck = preview.uniqueReplacementPaths
    const timer = setTimeout(() => {
      void window.api
        .checkAudioPaths(pathsToCheck)
        .then((results) => {
          if (checkSeqRef.current !== seq) return
          setCheckedState({ key: previewPathsKey, status: results })
        })
        .catch(() => {
          if (checkSeqRef.current !== seq) return
          setCheckedState({ key: previewPathsKey, status: {} })
        })
    }, 150)

    return () => {
      clearTimeout(timer)
    }
  }, [open, preview, previewPathsKey])

  const checking = Boolean(open && previewPathsKey && checkedState.key !== previewPathsKey)
  const pathStatus = useMemo(
    () => (previewPathsKey && checkedState.key === previewPathsKey ? checkedState.status : {}),
    [checkedState, previewPathsKey],
  )

  function handleOpenChange(nextOpen: boolean): void {
    if (!nextOpen) {
      checkSeqRef.current += 1
      setOriginalFolder('')
      setReplacementFolder('')
      setCheckedState({ key: '', status: {} })
    }
    onOpenChange(nextOpen)
  }

  async function handleBrowse(target: 'original' | 'replacement'): Promise<void> {
    try {
      const current = target === 'original' ? originalFolder : replacementFolder
      const picked = await window.api.pickMediaFolder(current.trim() || undefined)
      if (!picked) return
      if (target === 'original') setOriginalFolder(picked)
      else setReplacementFolder(picked)
    } catch {
      toast.error('Could not open folder picker')
    }
  }

  const foundCount = useMemo(() => {
    if (!preview || !preview.valid) return 0
    return preview.matchedReferences.filter((match) => pathStatus[match.replacementPath]?.exists)
      .length
  }, [preview, pathStatus])

  const missingCount = useMemo(() => {
    if (!preview || !preview.valid) return 0
    return preview.matchedReferences.length - foundCount
  }, [preview, foundCount])

  function handleApply(): void {
    if (!preview || !preview.valid || preview.matchedReferences.length === 0) return
    const updatedCount = relocateCampaignMedia(campaign.id, preview.replacements)
    if (updatedCount > 0) {
      toast.success(
        `Relocated ${String(updatedCount)} audio reference${updatedCount === 1 ? '' : 's'}`,
      )
    }
    handleOpenChange(false)
  }

  const canApply =
    preview !== null && preview.valid && preview.matchedReferences.length > 0 && !checking

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="max-w-[560px]">
        <DialogHeader>
          <DialogTitle>Relocate media library</DialogTitle>
          <DialogDescription>
            Rewrite matching local music, ambient, and soundboard paths for &ldquo;{campaign.name}
            &rdquo; while preserving subfolders. Audio files on disk are never moved, renamed,
            copied, or deleted.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="relocate-original-folder">Original library folder</Label>
            <div className="flex gap-2">
              <Input
                id="relocate-original-folder"
                placeholder="e.g. D:\RPG Audio Library"
                value={originalFolder}
                onChange={(event) => setOriginalFolder(event.target.value)}
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="shrink-0 gap-1.5"
                onClick={() => void handleBrowse('original')}
              >
                <FolderOpen className="size-4" />
                Browse
              </Button>
            </div>
            {detectedFolders.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                <span className="text-[11px] text-text-tertiary">Referenced folders:</span>
                {detectedFolders.map((folder) => (
                  <button
                    key={folder}
                    type="button"
                    className="max-w-full truncate rounded bg-surface-2 px-2 py-0.5 text-[11px] text-text-secondary hover:bg-surface-3 hover:text-text-primary"
                    title={folder}
                    onClick={() => setOriginalFolder(folder)}
                  >
                    {folder}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="relocate-replacement-folder">Replacement library folder</Label>
            <div className="flex gap-2">
              <Input
                id="relocate-replacement-folder"
                placeholder="e.g. E:\RPG Audio Library"
                value={replacementFolder}
                onChange={(event) => setReplacementFolder(event.target.value)}
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="shrink-0 gap-1.5"
                onClick={() => void handleBrowse('replacement')}
              >
                <FolderOpen className="size-4" />
                Browse
              </Button>
            </div>
          </div>

          <div className="flex flex-col gap-2 rounded-md border border-border bg-surface-2/60 p-3">
            <div className="flex items-center justify-between text-[12px] font-medium text-text-primary">
              <span>Preview of affected audio references</span>
              {checking && <span className="text-text-tertiary">Checking files...</span>}
            </div>

            {!preview ? (
              <p className="text-[12px] text-text-tertiary">
                Enter both the original and replacement library folders to preview matching audio
                references.
              </p>
            ) : !preview.valid ? (
              <p className="text-[12px] text-warning">{preview.error}</p>
            ) : preview.matchedReferences.length === 0 ? (
              <p className="text-[12px] text-text-secondary">
                No local audio references in this campaign match &ldquo;{preview.originalFolder}
                &rdquo; ({String(preview.unchangedCount)} unchanged).
              </p>
            ) : (
              <>
                <div className="grid grid-cols-3 gap-2">
                  <div className="rounded bg-surface-1 px-2.5 py-2">
                    <div className="text-[10px] text-text-tertiary">Matched</div>
                    <div className="text-[14px] font-medium tabular-nums text-text-primary">
                      {String(preview.matchedReferences.length)}
                    </div>
                  </div>
                  <div className="rounded bg-surface-1 px-2.5 py-2">
                    <div className="text-[10px] text-text-tertiary">Found at new path</div>
                    <div className="text-[14px] font-medium tabular-nums text-success">
                      {checking ? '…' : String(foundCount)}
                    </div>
                  </div>
                  <div className="rounded bg-surface-1 px-2.5 py-2">
                    <div className="text-[10px] text-text-tertiary">Still missing</div>
                    <div
                      className={`text-[14px] font-medium tabular-nums ${missingCount > 0 && !checking ? 'text-warning' : 'text-text-primary'}`}
                    >
                      {checking ? '…' : String(missingCount)}
                    </div>
                  </div>
                </div>

                {preview.unchangedCount > 0 && (
                  <p className="text-[11px] text-text-tertiary">
                    {String(preview.unchangedCount)} other local reference
                    {preview.unchangedCount === 1 ? '' : 's'} and all YouTube tracks will remain
                    untouched.
                  </p>
                )}

                <ul className="flex max-h-48 flex-col gap-2 overflow-y-auto pr-1">
                  {preview.matchedReferences.map((match) => {
                    const entry = pathStatus[match.replacementPath]
                    const exists = entry?.exists === true
                    return (
                      <li
                        key={`${match.itemType}-${match.itemId}`}
                        className="rounded border border-border-subtle bg-surface-1 p-2 text-[11px]"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate font-medium text-text-primary">
                            {match.itemName}
                            {match.contextName ? (
                              <span className="font-normal text-text-tertiary">
                                {' '}
                                · {match.contextName}
                              </span>
                            ) : null}
                          </span>
                          {!checking && (
                            <span
                              className={`inline-flex shrink-0 items-center gap-1 font-medium ${exists ? 'text-success' : 'text-warning'}`}
                            >
                              {exists ? (
                                <>
                                  <CheckCircle2 className="size-3" /> Found
                                </>
                              ) : (
                                <>
                                  <AlertTriangle className="size-3" /> Missing
                                </>
                              )}
                            </span>
                          )}
                        </div>
                        <p className="mt-1 break-all text-text-tertiary">{match.originalPath}</p>
                        <p className="break-all text-text-secondary">→ {match.replacementPath}</p>
                      </li>
                    )
                  })}
                </ul>
              </>
            )}
          </div>
        </div>

        <DialogFooter>
          <Button variant="ghost" onClick={() => handleOpenChange(false)}>
            Cancel
          </Button>
          <Button disabled={!canApply} onClick={handleApply}>
            Apply
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
