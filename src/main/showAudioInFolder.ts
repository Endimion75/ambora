import { shell } from 'electron'
import { lstat, realpath, stat } from 'node:fs/promises'
import type { ShowAudioInFolderResult } from '../shared/types'
import { validateLocalAudioPath } from './localAudioPath'

export interface ShowAudioInFolderDeps {
  platform?: NodeJS.Platform
  lstatFn?: typeof lstat
  statFn?: typeof stat
  realpathFn?: typeof realpath
  showItemInFolderFn?: (fullPath: string) => void
}

/**
 * Reveal a validated local audio file in the operating system's file manager
 * using `shell.showItemInFolder()`.
 *
 * Security:
 * - Rejects non-strings, relative paths, control chars, URI schemes, UNC
 *   shares, Windows device paths, ADS syntax, and non-audio extensions before
 *   touching the filesystem.
 * - Verifies the target exists on disk and is a regular file before invoking
 *   the OS file manager.
 * - If the path is a symbolic link, resolves its real target and requires that
 *   the resolved target is also a regular file with a valid local audio path.
 * - Adapted from Elettrico's `feature/climate-card-controls` (`audio:show-in-folder`).
 */
export async function showAudioInFolder(
  filePath: unknown,
  deps: ShowAudioInFolderDeps = {},
): Promise<ShowAudioInFolderResult> {
  const platform = deps.platform ?? process.platform
  const lstatFn = deps.lstatFn ?? lstat
  const statFn = deps.statFn ?? stat
  const realpathFn = deps.realpathFn ?? realpath
  const showItemInFolderFn = deps.showItemInFolderFn ?? ((p: string) => shell.showItemInFolder(p))

  const validated = validateLocalAudioPath(filePath, platform)
  if (!validated.ok) {
    return { ok: false, reason: validated.reason }
  }

  try {
    const entryStats = await lstatFn(validated.filePath)
    if (entryStats.isSymbolicLink()) {
      const resolvedTarget = await realpathFn(validated.filePath)
      const resolvedCheck = validateLocalAudioPath(resolvedTarget, platform)
      if (!resolvedCheck.ok) {
        return { ok: false, reason: 'Linked target is not a permitted local audio file' }
      }
      const targetStats = await statFn(resolvedTarget)
      if (!targetStats.isFile()) {
        return { ok: false, reason: 'Target path is not a file' }
      }
    } else if (!entryStats.isFile()) {
      return { ok: false, reason: 'Target path is not a file' }
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code
    if (code === 'ENOENT') {
      return { ok: false, reason: 'File not found' }
    }
    if (code === 'EACCES' || code === 'EPERM') {
      return { ok: false, reason: 'Permission denied' }
    }
    return { ok: false, reason: 'Audio file could not be accessed' }
  }

  showItemInFolderFn(validated.filePath)
  return { ok: true }
}
