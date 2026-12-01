import { toast } from 'sonner'

export interface RevealAudioOptions {
  /** Mention the soundboard relocate affordance when the file is missing on disk. */
  relinkHint?: boolean
}

/**
 * Reveal a local audio file in the OS file manager via the guarded
 * `audio:show-in-folder` IPC handler, reporting missing or inaccessible files
 * cleanly without throwing.
 */
export async function revealAudioInFolder(
  filePath: string | undefined,
  options: RevealAudioOptions = {},
): Promise<boolean> {
  if (!filePath || filePath.trim().length === 0) {
    toast.error(
      options.relinkHint
        ? 'No audio file path saved — use the warning icon to locate the file'
        : 'No local audio file path is saved for this item',
    )
    return false
  }

  try {
    const result = await window.api.showAudioInFolder(filePath)
    if (!result.ok) {
      if (options.relinkHint && result.reason === 'File not found') {
        toast.error('Audio file not found — click the warning icon to locate it')
      } else {
        toast.error(result.reason ?? 'Audio file could not be shown in folder')
      }
      return false
    }
    return true
  } catch (error) {
    toast.error(error instanceof Error ? error.message : 'Could not open containing folder')
    return false
  }
}
