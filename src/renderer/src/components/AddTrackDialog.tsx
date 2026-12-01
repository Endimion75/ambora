import { useState, useEffect } from 'react'
import { Upload } from 'lucide-react'
import { toast } from 'sonner'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import type { Track } from '@/lib/types'
import { cn } from '@/lib/utils'
import { validateLocalAudioFile, validateLocalAudioFilePath } from '@/lib/validateLocalAudio'
import { parseYouTubeVideoId } from '../../../shared/youtubeUrl'

interface AddTrackDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onAddTrack: (track: Omit<Track, 'id' | 'order'>) => void
}

function extractVideoId(url: string): string | null {
  return parseYouTubeVideoId(url)
}

export function AddTrackDialog({
  open,
  onOpenChange,
  onAddTrack,
}: AddTrackDialogProps): React.JSX.Element {
  const [youtubeUrl, setYoutubeUrl] = useState('')
  const [isDragOver, setIsDragOver] = useState(false)
  const [fetchedTitle, setFetchedTitle] = useState<string | null>(null)
  const [isFetchingTitle, setIsFetchingTitle] = useState(false)

  const videoId = extractVideoId(youtubeUrl)
  const isValidYoutube = videoId !== null

  useEffect(() => {
    if (!isValidYoutube || !youtubeUrl) return

    let cancelled = false
    const timer = setTimeout(() => {
      window.api
        .getYouTubeTitle(youtubeUrl)
        .then((title) => {
          if (!cancelled) setFetchedTitle(title)
        })
        .catch(() => {
          if (!cancelled) setFetchedTitle(null)
        })
        .finally(() => {
          if (!cancelled) setIsFetchingTitle(false)
        })
    }, 300)

    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [youtubeUrl, isValidYoutube])

  function handleUrlChange(url: string): void {
    setYoutubeUrl(url)
    setFetchedTitle(null)
    setIsFetchingTitle(extractVideoId(url) !== null && url.length > 0)
  }

  function handleAddYoutube(): void {
    if (!videoId) return
    onAddTrack({
      source: 'youtube',
      title: fetchedTitle ?? `YouTube - ${videoId}`,
      youtubeUrl,
      youtubeVideoId: videoId,
    })
    setYoutubeUrl('')
    setFetchedTitle(null)
    onOpenChange(false)
  }

  async function handlePickedPaths(filePaths: string[] | null): Promise<void> {
    if (!filePaths) return
    if (filePaths.length === 0) {
      toast.error('No supported audio files found')
      return
    }
    let added = 0
    for (const filePath of filePaths) {
      const validated = await validateLocalAudioFilePath(filePath)
      if (!validated) continue
      onAddTrack({
        source: 'local',
        title: validated.title,
        localFilePath: validated.localFilePath,
        duration: validated.duration,
      })
      added++
    }
    if (added > 0) {
      onOpenChange(false)
    }
  }

  async function handleBrowseLocalFiles(): Promise<void> {
    try {
      const filePaths = await window.api.pickAudioFiles({ multiple: true })
      await handlePickedPaths(filePaths)
    } catch {
      toast.error('Could not open audio file picker')
    }
  }

  async function handleFiles(files: FileList | null): Promise<void> {
    if (!files) return
    let added = 0
    for (const file of Array.from(files)) {
      const validated = await validateLocalAudioFile(file)
      if (!validated) continue
      onAddTrack({
        source: 'local',
        title: validated.title,
        localFilePath: validated.localFilePath,
        duration: validated.duration,
      })
      added++
    }
    if (added > 0) {
      onOpenChange(false)
    }
  }

  function handleDrop(e: React.DragEvent): void {
    e.preventDefault()
    setIsDragOver(false)
    void handleFiles(e.dataTransfer.files)
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-[480px]">
        <DialogHeader>
          <DialogTitle>Add Track</DialogTitle>
          <DialogDescription>Add a YouTube video or local audio file.</DialogDescription>
        </DialogHeader>
        <Tabs defaultValue="youtube">
          <TabsList className="w-full">
            <TabsTrigger value="youtube" className="flex-1">
              YouTube
            </TabsTrigger>
            <TabsTrigger value="local" className="flex-1">
              Local File
            </TabsTrigger>
          </TabsList>
          <TabsContent value="youtube" className="mt-4">
            <div className="flex gap-2">
              <Input
                placeholder="https://youtube.com/watch?v=..."
                value={youtubeUrl}
                onChange={(e) => handleUrlChange(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && isValidYoutube) handleAddYoutube()
                }}
              />
              <Button onClick={handleAddYoutube} disabled={!isValidYoutube}>
                Add
              </Button>
            </div>
            {youtubeUrl && !isValidYoutube && (
              <p className="mt-2 text-[13px] text-danger">Invalid YouTube URL</p>
            )}
            {isValidYoutube && isFetchingTitle && (
              <p className="mt-2 text-[13px] text-text-secondary">Fetching title...</p>
            )}
            {isValidYoutube && !isFetchingTitle && fetchedTitle && (
              <p className="mt-2 truncate text-[13px] text-text-secondary">{fetchedTitle}</p>
            )}
          </TabsContent>
          <TabsContent value="local" className="mt-4">
            <button
              type="button"
              className={cn(
                'flex h-[120px] w-full flex-col items-center justify-center gap-2 rounded-md border-2 border-dashed transition-colors',
                isDragOver
                  ? 'border-accent bg-accent-muted'
                  : 'border-border hover:border-text-tertiary',
              )}
              onClick={() => void handleBrowseLocalFiles()}
              onDragOver={(e) => {
                e.preventDefault()
                setIsDragOver(true)
              }}
              onDragLeave={() => setIsDragOver(false)}
              onDrop={handleDrop}
            >
              <Upload className="size-6 text-text-tertiary" />
              <span className="text-[13px] text-text-secondary">
                Drop audio files here or click to browse
              </span>
              <span className="text-[11px] text-text-tertiary">MP3, WAV, OGG, FLAC, M4A, OPUS</span>
            </button>
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  )
}
