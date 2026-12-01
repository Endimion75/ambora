import { app } from 'electron'
import { lstatSync, mkdirSync, realpathSync } from 'node:fs'
import { isAbsolute, join, relative, resolve } from 'node:path'

export const DEV_PROFILE_DIR_NAME = 'ambora-dev'
export const DEV_SESSION_DIR_NAME = 'session-data'

export type RuntimeProfile =
  | { isDev: false }
  | {
      isDev: true
      userDataDir: string
      sessionDataDir: string
    }

function normalizePathForComparison(targetPath: string, platform: NodeJS.Platform): string {
  const resolved = resolve(targetPath)
  return platform === 'win32' || platform === 'darwin' ? resolved.toLowerCase() : resolved
}

function isSameOrInside(parent: string, candidate: string, platform: NodeJS.Platform): boolean {
  const normalizedParent = normalizePathForComparison(parent, platform)
  const normalizedCandidate = normalizePathForComparison(candidate, platform)
  const rel = relative(normalizedParent, normalizedCandidate)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

export interface ProfileFsOps {
  lstatSync: typeof lstatSync
  mkdirSync: typeof mkdirSync
  realpathSync: typeof realpathSync
}

const DEFAULT_FS_OPS: ProfileFsOps = {
  lstatSync,
  mkdirSync,
  realpathSync,
}

function productionProfileRoots(appDataDir: string, fsOps: ProfileFsOps): string[] {
  const bases = new Set<string>([resolve(appDataDir)])
  try {
    bases.add(fsOps.realpathSync(appDataDir))
  } catch {
    // If appDataDir cannot be realpath-resolved yet, fall back to resolved form.
  }

  const roots: string[] = []
  for (const base of bases) {
    roots.push(resolve(join(base, 'Ambora')))
    roots.push(resolve(join(base, 'ambora')))
  }
  return roots
}

function assertNotProductionOverlap(
  candidatePath: string,
  prodRoots: string[],
  platform: NodeJS.Platform,
): void {
  for (const prodRoot of prodRoots) {
    if (
      isSameOrInside(prodRoot, candidatePath, platform) ||
      isSameOrInside(candidatePath, prodRoot, platform)
    ) {
      throw new Error(
        `Resolved development profile path collides with production profile directory (${candidatePath})`,
      )
    }
  }
}

/**
 * Inspect an existing directory entry before creating or using it.
 *
 * Rejects symbolic links / Windows junctions (which could redirect writes into
 * production storage) and non-directory files without probing the production
 * directory itself.
 */
function assertSafeExistingPath(
  targetPath: string,
  prodRoots: string[],
  platform: NodeJS.Platform,
  fsOps: ProfileFsOps,
): void {
  let stats: ReturnType<typeof lstatSync>
  try {
    stats = fsOps.lstatSync(targetPath)
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return
    }
    throw error
  }

  if (stats.isSymbolicLink()) {
    let realTarget = ''
    try {
      realTarget = fsOps.realpathSync(targetPath)
    } catch {
      // Broken link — still reject below.
    }
    if (realTarget) {
      assertNotProductionOverlap(realTarget, prodRoots, platform)
    }
    throw new Error(
      `Development profile path must not be a symbolic link or junction (${targetPath})`,
    )
  }

  if (!stats.isDirectory()) {
    throw new Error(`Development profile path exists and is not a directory (${targetPath})`)
  }
}

function ensureSafeDirectory(
  targetPath: string,
  prodRoots: string[],
  platform: NodeJS.Platform,
  fsOps: ProfileFsOps,
): string {
  assertNotProductionOverlap(targetPath, prodRoots, platform)
  assertSafeExistingPath(targetPath, prodRoots, platform, fsOps)

  fsOps.mkdirSync(targetPath, { recursive: true })

  // Re-verify canonical location on disk after creation.
  assertSafeExistingPath(targetPath, prodRoots, platform, fsOps)
  const realTarget = fsOps.realpathSync(targetPath)
  assertNotProductionOverlap(realTarget, prodRoots, platform)
  return realTarget
}

export function assertPathOutsideProductionProfileInDev(
  candidatePath: string,
  platform: NodeJS.Platform = process.platform,
  fsOps: Pick<ProfileFsOps, 'realpathSync'> = DEFAULT_FS_OPS,
): void {
  if (app.isPackaged) return

  let appDataDir: string
  try {
    appDataDir = app.getPath('appData')
  } catch {
    return
  }
  if (!appDataDir || appDataDir.trim().length === 0) return

  const prodRoots = productionProfileRoots(appDataDir, fsOps as ProfileFsOps)
  for (const prodRoot of prodRoots) {
    if (isSameOrInside(prodRoot, candidatePath, platform)) {
      throw new Error(
        'Cannot write into the production Ambora profile directory while running in development mode',
      )
    }
  }
}

export function resolveDevProfilePaths(appDataDir: string): {
  userDataDir: string
  sessionDataDir: string
} {
  if (!appDataDir || appDataDir.trim().length === 0) {
    throw new Error('Electron appData path is empty; cannot configure isolated dev profile')
  }

  const userDataDir = resolve(join(appDataDir, DEV_PROFILE_DIR_NAME))
  const sessionDataDir = resolve(join(userDataDir, DEV_SESSION_DIR_NAME))
  return { userDataDir, sessionDataDir }
}

/**
 * Isolate unpackaged development runs under `<appData>/ambora-dev` before Electron
 * initializes Chromium storage or any persistence module resolves `userData`.
 *
 * Packaged production builds (`app.isPackaged === true`) are an intentional no-op
 * so installed behaviour remains untouched.
 */
export function configureRuntimeProfile(
  platform: NodeJS.Platform = process.platform,
  fsOps: ProfileFsOps = DEFAULT_FS_OPS,
): RuntimeProfile {
  if (app.isPackaged) {
    return { isDev: false }
  }

  if (app.isReady()) {
    throw new Error('Development profile must be configured before Electron app is ready')
  }

  const appDataDir = app.getPath('appData')
  const { userDataDir, sessionDataDir } = resolveDevProfilePaths(appDataDir)
  const prodRoots = productionProfileRoots(appDataDir, fsOps)

  const realUserData = ensureSafeDirectory(userDataDir, prodRoots, platform, fsOps)
  const realSessionData = ensureSafeDirectory(sessionDataDir, prodRoots, platform, fsOps)

  if (!isSameOrInside(realUserData, realSessionData, platform)) {
    throw new Error(
      `Development sessionData directory escapes userData (${realSessionData} outside ${realUserData})`,
    )
  }

  app.setPath('userData', userDataDir)
  app.setPath('sessionData', sessionDataDir)

  const normalizedUserData = normalizePathForComparison(userDataDir, platform)
  const normalizedSessionData = normalizePathForComparison(sessionDataDir, platform)
  const actualUserData = normalizePathForComparison(app.getPath('userData'), platform)
  const actualSessionData = normalizePathForComparison(app.getPath('sessionData'), platform)

  if (actualUserData !== normalizedUserData || actualSessionData !== normalizedSessionData) {
    throw new Error(
      `Development profile verification failed (userData=${app.getPath('userData')}, sessionData=${app.getPath('sessionData')})`,
    )
  }

  console.info(
    `[profile] Isolated development profile active (userData=${userDataDir}, sessionData=${sessionDataDir})`,
  )

  return {
    isDev: true,
    userDataDir,
    sessionDataDir,
  }
}
