/**
 * Validate a local audio file for import via main-process FFmpeg allowlist.
 * Returns a duration when FFmpeg reports one; otherwise falls back to the
 * Chromium metadata probe used elsewhere.
 */

import { toast } from 'sonner'
import { getLocalFileDuration } from '@/lib/utils'

export interface ValidatedLocalAudio {
  localFilePath: string
  title: string
  duration: number | undefined
}

function fileNameFromPath(filePath: string): string {
  return filePath.split(/[\\/]/).pop() || filePath
}

/**
 * Probe + duration for a local audio path returned by the native picker.
 * On failure, toasts the reason and returns null so callers can skip that file
 * without aborting a multi-file import.
 */
export async function validateLocalAudioFilePath(
  localFilePath: string,
  displayName?: string,
): Promise<ValidatedLocalAudio | null> {
  const title =
    displayName && displayName.length > 0 ? displayName : fileNameFromPath(localFilePath)
  const probe = await window.api.probeAudioFile(localFilePath)
  if (!probe.ok) {
    toast.error(`Skipping "${title}": ${probe.reason}`)
    return null
  }

  const duration = probe.durationSec ?? (await getLocalFileDuration(localFilePath)) ?? undefined

  return { localFilePath, title, duration }
}

/**
 * Probe + duration for one dragged/dropped File. On failure, toasts the reason
 * and returns null so callers can skip that file without aborting a multi-file
 * drop.
 */
export async function validateLocalAudioFile(file: File): Promise<ValidatedLocalAudio | null> {
  const localFilePath = window.api.getPathForFile(file)
  return validateLocalAudioFilePath(localFilePath, file.name)
}
