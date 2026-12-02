import { app } from 'electron'
import { lstatSync, mkdirSync, realpathSync } from 'node:fs'
import { isAbsolute, join, relative, resolve } from 'node:path'
import {
  DEV_PROFILE_DIR_NAME,
  PROD_PROFILE_DIR_NAME,
  PRODUCT_NAME_PROFILE_DIR_NAMES,
  SESSION_DIR_NAME,
  UPSTREAM_PROFILE_DIR_NAMES,
  resolveRuntimeIdentity,
  type RuntimeMode,
} from './appIdentity'

export { DEV_PROFILE_DIR_NAME, PROD_PROFILE_DIR_NAME, SESSION_DIR_NAME }
export const DEV_SESSION_DIR_NAME = SESSION_DIR_NAME

export interface RuntimeProfile {
  mode: RuntimeMode
  isDev: boolean
  appName: string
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

function appDataBaseVariants(
  appDataDir: string,
  fsOps: Pick<ProfileFsOps, 'realpathSync'>,
): string[] {
  const bases = new Set<string>([resolve(appDataDir)])
  try {
    bases.add(fsOps.realpathSync(appDataDir))
  } catch {
    // If appDataDir cannot be realpath-resolved yet, fall back to resolved form.
  }
  return [...bases]
}

function profileRootsForDirNames(
  appDataDir: string,
  dirNames: readonly string[],
  fsOps: Pick<ProfileFsOps, 'realpathSync'>,
): string[] {
  const roots: string[] = []
  for (const base of appDataBaseVariants(appDataDir, fsOps)) {
    for (const dirName of dirNames) {
      roots.push(resolve(join(base, dirName)))
    }
  }
  return roots
}

/**
 * Compute all production Ambora profile directories (both original upstream
 * `Ambora`/`ambora` and Ambora Personal `ambora-personal`/`Ambora Personal`)
 * without probing any of those directories on disk.
 */
function allProductionProfileRoots(
  appDataDir: string,
  fsOps: Pick<ProfileFsOps, 'realpathSync'>,
): string[] {
  return profileRootsForDirNames(
    appDataDir,
    [...UPSTREAM_PROFILE_DIR_NAMES, PROD_PROFILE_DIR_NAME, ...PRODUCT_NAME_PROFILE_DIR_NAMES],
    fsOps,
  )
}

/**
 * Compute foreign/forbidden profile roots that the active runtime mode must
 * never overlap, without probing those directories on disk.
 */
export function getProtectedForeignProfileRoots(
  appDataDir: string,
  mode: RuntimeMode,
  fsOps: Pick<ProfileFsOps, 'realpathSync'> = DEFAULT_FS_OPS,
): string[] {
  if (mode === 'development') {
    return allProductionProfileRoots(appDataDir, fsOps)
  }

  return profileRootsForDirNames(
    appDataDir,
    [...UPSTREAM_PROFILE_DIR_NAMES, DEV_PROFILE_DIR_NAME, ...PRODUCT_NAME_PROFILE_DIR_NAMES],
    fsOps,
  )
}

function assertNotProfileOverlap(
  candidatePath: string,
  forbiddenRoots: string[],
  platform: NodeJS.Platform,
  mode: RuntimeMode,
): void {
  for (const forbiddenRoot of forbiddenRoots) {
    if (
      isSameOrInside(forbiddenRoot, candidatePath, platform) ||
      isSameOrInside(candidatePath, forbiddenRoot, platform)
    ) {
      throw new Error(
        `Resolved ${mode} profile path collides with protected profile directory (${candidatePath})`,
      )
    }
  }
}

/**
 * Inspect an existing directory entry before creating or using it.
 *
 * Rejects symbolic links / Windows junctions (which could redirect writes into
 * another Ambora profile) and non-directory files without probing any protected
 * profile directory itself.
 */
function assertSafeExistingPath(
  targetPath: string,
  forbiddenRoots: string[],
  platform: NodeJS.Platform,
  fsOps: ProfileFsOps,
  mode: RuntimeMode,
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
      assertNotProfileOverlap(realTarget, forbiddenRoots, platform, mode)
    }
    const label = mode === 'development' ? 'Development' : 'Production'
    throw new Error(`${label} profile path must not be a symbolic link or junction (${targetPath})`)
  }

  if (!stats.isDirectory()) {
    const label = mode === 'development' ? 'Development' : 'Production'
    throw new Error(`${label} profile path exists and is not a directory (${targetPath})`)
  }
}

function ensureSafeDirectory(
  targetPath: string,
  forbiddenRoots: string[],
  platform: NodeJS.Platform,
  fsOps: ProfileFsOps,
  mode: RuntimeMode,
): string {
  assertNotProfileOverlap(targetPath, forbiddenRoots, platform, mode)
  assertSafeExistingPath(targetPath, forbiddenRoots, platform, fsOps, mode)

  fsOps.mkdirSync(targetPath, { recursive: true })

  // Re-verify canonical location on disk after creation.
  assertSafeExistingPath(targetPath, forbiddenRoots, platform, fsOps, mode)
  const realTarget = fsOps.realpathSync(targetPath)
  assertNotProfileOverlap(realTarget, forbiddenRoots, platform, mode)
  return realTarget
}

/**
 * Reject custom Collect Media destinations that target any production Ambora
 * profile directory while running in development mode (protecting both original
 * upstream `%APPDATA%/Ambora` and Ambora Personal `%APPDATA%/ambora-personal`).
 */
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

  const prodRoots = allProductionProfileRoots(appDataDir, fsOps)
  for (const prodRoot of prodRoots) {
    if (isSameOrInside(prodRoot, candidatePath, platform)) {
      throw new Error(
        'Cannot write into a production Ambora profile directory while running in development mode',
      )
    }
  }
}

/**
 * Protect all Ambora application profile directories (upstream `Ambora`,
 * production `ambora-personal`, and development `ambora-dev`) from being used
 * as custom Collect Media destinations, while permitting legitimate external
 * folders and audio libraries.
 *
 * Default managed Collect Media mode (`Ambora managed folder`) writes strictly
 * under `<userData>/ambora-data/campaigns/<id>/media` and does not call this.
 */
export function assertSafeCustomCollectDestinationPath(
  candidatePath: string,
  platform: NodeJS.Platform = process.platform,
  fsOps: Pick<ProfileFsOps, 'realpathSync'> = DEFAULT_FS_OPS,
): void {
  if (!app.isPackaged) {
    assertPathOutsideProductionProfileInDev(candidatePath, platform, fsOps)
  }

  let appDataDir: string
  try {
    appDataDir = app.getPath('appData')
  } catch {
    return
  }
  if (!appDataDir || appDataDir.trim().length === 0) return

  const allProfileRoots = profileRootsForDirNames(
    appDataDir,
    [
      ...UPSTREAM_PROFILE_DIR_NAMES,
      PROD_PROFILE_DIR_NAME,
      ...PRODUCT_NAME_PROFILE_DIR_NAMES,
      DEV_PROFILE_DIR_NAME,
    ],
    fsOps,
  )

  for (const profileRoot of allProfileRoots) {
    if (isSameOrInside(profileRoot, candidatePath, platform)) {
      throw new Error(
        'Cannot write into an Ambora application profile directory as a custom Collect Media destination',
      )
    }
  }
}

export function resolveProfilePaths(
  appDataDir: string,
  mode: RuntimeMode,
): {
  userDataDir: string
  sessionDataDir: string
} {
  if (!appDataDir || appDataDir.trim().length === 0) {
    throw new Error(`Electron appData path is empty; cannot configure isolated ${mode} profile`)
  }

  const profileDirName = mode === 'production' ? PROD_PROFILE_DIR_NAME : DEV_PROFILE_DIR_NAME
  const userDataDir = resolve(join(appDataDir, profileDirName))
  const sessionDataDir = resolve(join(userDataDir, SESSION_DIR_NAME))
  return { userDataDir, sessionDataDir }
}

export function resolveDevProfilePaths(appDataDir: string): {
  userDataDir: string
  sessionDataDir: string
} {
  return resolveProfilePaths(appDataDir, 'development')
}

export function resolveProdProfilePaths(appDataDir: string): {
  userDataDir: string
  sessionDataDir: string
} {
  return resolveProfilePaths(appDataDir, 'production')
}

/**
 * Isolate both packaged production (`<appData>/ambora-personal`) and unpackaged
 * development (`<appData>/ambora-dev`) runs before Electron initializes Chromium
 * storage or any persistence module resolves `userData`.
 *
 * Protects original upstream Ambora (`<appData>/Ambora`), the new Ambora Personal
 * production profile, and the development profile from overlapping paths,
 * symbolic links, and Windows junctions without touching or migrating existing
 * foreign profile directories.
 */
export function configureRuntimeProfile(
  platform: NodeJS.Platform = process.platform,
  fsOps: ProfileFsOps = DEFAULT_FS_OPS,
): RuntimeProfile {
  const identity = resolveRuntimeIdentity({ isPackaged: app.isPackaged })
  const { mode, isDev, appName } = identity

  if (app.isReady()) {
    const label = isDev ? 'Development' : 'Production'
    throw new Error(`${label} profile must be configured before Electron app is ready`)
  }

  const appDataDir = app.getPath('appData')
  const { userDataDir, sessionDataDir } = resolveProfilePaths(appDataDir, mode)
  const forbiddenRoots = getProtectedForeignProfileRoots(appDataDir, mode, fsOps)

  const realUserData = ensureSafeDirectory(userDataDir, forbiddenRoots, platform, fsOps, mode)
  const realSessionData = ensureSafeDirectory(sessionDataDir, forbiddenRoots, platform, fsOps, mode)

  if (!isSameOrInside(realUserData, realSessionData, platform)) {
    const label = isDev ? 'Development' : 'Production'
    throw new Error(
      `${label} sessionData directory escapes userData (${realSessionData} outside ${realUserData})`,
    )
  }

  // Set runtime app name BEFORE setting userData/sessionData so Electron's
  // internal name-based userData derivation can never overwrite our explicit
  // isolated profile directories.
  app.setName(appName)
  app.setPath('userData', userDataDir)
  app.setPath('sessionData', sessionDataDir)

  const normalizedUserData = normalizePathForComparison(userDataDir, platform)
  const normalizedSessionData = normalizePathForComparison(sessionDataDir, platform)
  const actualUserData = normalizePathForComparison(app.getPath('userData'), platform)
  const actualSessionData = normalizePathForComparison(app.getPath('sessionData'), platform)

  if (actualUserData !== normalizedUserData || actualSessionData !== normalizedSessionData) {
    const label = isDev ? 'Development' : 'Production'
    throw new Error(
      `${label} profile verification failed (userData=${app.getPath('userData')}, sessionData=${app.getPath('sessionData')})`,
    )
  }

  console.info(
    `[profile] Isolated ${mode} profile active (appName=${appName}, userData=${userDataDir}, sessionData=${sessionDataDir})`,
  )

  return {
    mode,
    isDev,
    appName,
    userDataDir,
    sessionDataDir,
  }
}
