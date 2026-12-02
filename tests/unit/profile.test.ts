import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'

const { mockApp, pathStore, appState } = vi.hoisted(() => {
  const pathStore = new Map<string, string>()
  const appState = { name: 'ambora-personal' }
  const mockApp = {
    isPackaged: false,
    isReady: vi.fn(() => false),
    getName: vi.fn(() => appState.name),
    setName: vi.fn((next: string) => {
      appState.name = next
      // Simulate Electron's real behaviour: calling app.setName() resets default
      // userData to `<appData>/<name>` unless app.setPath() runs afterwards.
      const appData = pathStore.get('appData')
      if (appData) {
        pathStore.set('userData', join(appData, next))
      }
    }),
    getPath: vi.fn((name: string) => pathStore.get(name) ?? ''),
    setPath: vi.fn((name: string, value: string) => {
      pathStore.set(name, value)
    }),
  }
  return { mockApp, pathStore, appState }
})

vi.mock('electron', () => ({
  app: mockApp,
}))

import {
  DEV_PROFILE_DIR_NAME,
  DEV_SESSION_DIR_NAME,
  PROD_PROFILE_DIR_NAME,
  SESSION_DIR_NAME,
  assertPathOutsideProductionProfileInDev,
  assertSafeCustomCollectDestinationPath,
  configureRuntimeProfile,
  resolveDevProfilePaths,
  resolveProdProfilePaths,
  type ProfileFsOps,
} from '../../src/main/profile'

describe('runtime profile isolation', () => {
  let tempRoot: string
  let fakeAppData: string
  let infoSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    vi.clearAllMocks()
    tempRoot = mkdtempSync(join(tmpdir(), 'ambora-profile-test-'))
    fakeAppData = join(tempRoot, 'AppData')
    mkdirSync(fakeAppData, { recursive: true })

    pathStore.clear()
    appState.name = 'ambora-personal'
    pathStore.set('appData', fakeAppData)
    pathStore.set('userData', join(fakeAppData, 'Ambora'))
    pathStore.set('sessionData', join(fakeAppData, 'Ambora'))
    mockApp.isPackaged = false
    mockApp.isReady.mockReturnValue(false)
    mockApp.getName.mockImplementation(() => appState.name)
    mockApp.setName.mockImplementation((next: string) => {
      appState.name = next
      const appData = pathStore.get('appData')
      if (appData) {
        pathStore.set('userData', join(appData, next))
      }
    })
    mockApp.getPath.mockImplementation((name: string) => pathStore.get(name) ?? '')
    mockApp.setPath.mockImplementation((name: string, value: string) => {
      pathStore.set(name, value)
    })
    infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {})
  })

  afterEach(() => {
    infoSpy.mockRestore()
    rmSync(tempRoot, { recursive: true, force: true })
  })

  it('resolves fixed ambora-dev and ambora-personal userData/sessionData paths under appData', () => {
    const devResolved = resolveDevProfilePaths(fakeAppData)
    expect(devResolved.userDataDir).toBe(resolve(join(fakeAppData, DEV_PROFILE_DIR_NAME)))
    expect(devResolved.sessionDataDir).toBe(
      resolve(join(fakeAppData, DEV_PROFILE_DIR_NAME, DEV_SESSION_DIR_NAME)),
    )

    const prodResolved = resolveProdProfilePaths(fakeAppData)
    expect(prodResolved.userDataDir).toBe(resolve(join(fakeAppData, PROD_PROFILE_DIR_NAME)))
    expect(prodResolved.sessionDataDir).toBe(
      resolve(join(fakeAppData, PROD_PROFILE_DIR_NAME, SESSION_DIR_NAME)),
    )

    expect(prodResolved.userDataDir).not.toBe(devResolved.userDataDir)
    expect(prodResolved.userDataDir).not.toBe(resolve(join(fakeAppData, 'Ambora')))
  })

  it('throws when appData path is empty', () => {
    expect(() => resolveDevProfilePaths('')).toThrow(/appData/i)
    expect(() => resolveDevProfilePaths('   ')).toThrow(/appData/i)
    expect(() => resolveProdProfilePaths('')).toThrow(/appData/i)
    expect(() => resolveProdProfilePaths('   ')).toThrow(/appData/i)
  })

  it('creates dev userData and sessionData directories on first launch before calling app.setPath, with app.setName first', () => {
    const expectedUserData = resolve(join(fakeAppData, 'ambora-dev'))
    const expectedSessionData = resolve(join(expectedUserData, 'session-data'))
    const existedWhenSetPathCalled: Record<string, boolean> = {}
    const callOrder: string[] = []

    expect(existsSync(expectedUserData)).toBe(false)
    expect(existsSync(expectedSessionData)).toBe(false)

    mockApp.setName.mockImplementation((next: string) => {
      callOrder.push(`setName:${next}`)
      appState.name = next
      pathStore.set('userData', join(fakeAppData, next))
    })
    mockApp.setPath.mockImplementation((name: string, value: string) => {
      callOrder.push(`setPath:${name}`)
      existedWhenSetPathCalled[name] = existsSync(value) && statSync(value).isDirectory()
      pathStore.set(name, value)
    })

    const profile = configureRuntimeProfile('win32')

    expect(profile).toEqual({
      mode: 'development',
      isDev: true,
      appName: 'Ambora Personal (DEV)',
      userDataDir: expectedUserData,
      sessionDataDir: expectedSessionData,
    })
    expect(callOrder).toEqual([
      'setName:Ambora Personal (DEV)',
      'setPath:userData',
      'setPath:sessionData',
    ])
    expect(existedWhenSetPathCalled).toEqual({
      userData: true,
      sessionData: true,
    })
    expect(pathStore.get('userData')).toBe(expectedUserData)
    expect(pathStore.get('sessionData')).toBe(expectedSessionData)
  })

  it('isolates packaged production under ambora-personal without touching upstream Ambora or ambora-dev', () => {
    mockApp.isPackaged = true
    const upstreamDir = resolve(join(fakeAppData, 'Ambora'))
    const devDir = resolve(join(fakeAppData, 'ambora-dev'))
    mkdirSync(upstreamDir, { recursive: true })
    mkdirSync(devDir, { recursive: true })
    writeFileSync(join(upstreamDir, 'upstream-campaign.txt'), 'upstream-only', 'utf-8')
    writeFileSync(join(devDir, 'dev-campaign.txt'), 'dev-only', 'utf-8')

    const expectedUserData = resolve(join(fakeAppData, 'ambora-personal'))
    const expectedSessionData = resolve(join(expectedUserData, 'session-data'))
    const statTargets: string[] = []

    const fsOps: ProfileFsOps = {
      lstatSync: ((targetPath: Parameters<typeof lstatSync>[0]) => {
        statTargets.push(resolve(String(targetPath)))
        return lstatSync(targetPath)
      }) as typeof lstatSync,
      mkdirSync,
      realpathSync,
    }

    const profile = configureRuntimeProfile('win32', fsOps)

    expect(profile).toEqual({
      mode: 'production',
      isDev: false,
      appName: 'Ambora Personal',
      userDataDir: expectedUserData,
      sessionDataDir: expectedSessionData,
    })
    expect(appState.name).toBe('Ambora Personal')
    expect(pathStore.get('userData')).toBe(expectedUserData)
    expect(pathStore.get('sessionData')).toBe(expectedSessionData)
    expect(existsSync(expectedUserData)).toBe(true)
    expect(existsSync(expectedSessionData)).toBe(true)

    // Foreign profiles were never probed, modified, or migrated.
    expect(statTargets).not.toContain(upstreamDir)
    expect(statTargets).not.toContain(devDir)
    expect(existsSync(join(expectedUserData, 'upstream-campaign.txt'))).toBe(false)
    expect(existsSync(join(expectedUserData, 'dev-campaign.txt'))).toBe(false)
    expect(readFileSync(join(upstreamDir, 'upstream-campaign.txt'), 'utf-8')).toBe('upstream-only')
    expect(readFileSync(join(devDir, 'dev-campaign.txt'), 'utf-8')).toBe('dev-only')
  })

  it('succeeds when profile directories already exist and preserves existing files', () => {
    const expectedUserData = resolve(join(fakeAppData, 'ambora-dev'))
    const expectedSessionData = resolve(join(expectedUserData, 'session-data'))
    mkdirSync(expectedSessionData, { recursive: true })
    const markerFile = join(expectedUserData, 'existing-marker.txt')
    writeFileSync(markerFile, 'keep-me', 'utf-8')

    const profile = configureRuntimeProfile('win32')

    expect(profile).toEqual({
      mode: 'development',
      isDev: true,
      appName: 'Ambora Personal (DEV)',
      userDataDir: expectedUserData,
      sessionDataDir: expectedSessionData,
    })
    expect(readFileSync(markerFile, 'utf-8')).toBe('keep-me')
  })

  it('fails closed when profile directory creation fails due to a blocking file', () => {
    const blockingFile = join(fakeAppData, 'ambora-dev')
    writeFileSync(blockingFile, 'not-a-directory', 'utf-8')

    expect(() => configureRuntimeProfile('win32')).toThrow(/not a directory/i)
    expect(mockApp.setPath).not.toHaveBeenCalled()
  })

  it('fails closed in packaged production when ambora-personal is blocked by a file', () => {
    mockApp.isPackaged = true
    writeFileSync(join(fakeAppData, 'ambora-personal'), 'not-a-directory', 'utf-8')

    expect(() => configureRuntimeProfile('win32')).toThrow(/not a directory/i)
    expect(mockApp.setPath).not.toHaveBeenCalled()
  })

  it('fails closed when recursive directory creation fails due to an invalid parent file', () => {
    const fileAsAppData = join(tempRoot, 'file-not-dir')
    writeFileSync(fileAsAppData, 'blocked', 'utf-8')
    pathStore.set('appData', fileAsAppData)

    expect(() => configureRuntimeProfile('win32')).toThrow()
    expect(mockApp.setPath).not.toHaveBeenCalled()
  })

  it('fails closed when mkdirSync throws a permission error', () => {
    const mkdirMock = vi.fn(() => {
      const err: NodeJS.ErrnoException = new Error('EACCES: permission denied')
      err.code = 'EACCES'
      throw err
    })
    const fsOps: ProfileFsOps = {
      lstatSync,
      mkdirSync: mkdirMock as unknown as typeof mkdirSync,
      realpathSync,
    }

    expect(() => configureRuntimeProfile('win32', fsOps)).toThrow(/permission denied/i)
    expect(mockApp.setPath).not.toHaveBeenCalled()
  })

  it('rejects a symlink or Windows junction redirecting ambora-dev into upstream Ambora or ambora-personal', () => {
    const devDir = resolve(join(fakeAppData, 'ambora-dev'))

    for (const targetName of ['Ambora', 'ambora-personal']) {
      const targetDir = resolve(join(fakeAppData, targetName))
      mkdirSync(targetDir, { recursive: true })
      const mkdirSpy = vi.fn(mkdirSync)
      const fsOps: ProfileFsOps = {
        lstatSync: ((targetPath: Parameters<typeof lstatSync>[0]) => {
          if (resolve(String(targetPath)) === devDir) {
            return { isSymbolicLink: () => true, isDirectory: () => false } as ReturnType<
              typeof lstatSync
            >
          }
          return lstatSync(targetPath)
        }) as typeof lstatSync,
        mkdirSync: mkdirSpy as unknown as typeof mkdirSync,
        realpathSync: ((targetPath: Parameters<typeof realpathSync>[0]) => {
          if (resolve(String(targetPath)) === devDir) {
            return targetDir
          }
          return realpathSync(targetPath)
        }) as typeof realpathSync,
      }

      expect(() => configureRuntimeProfile('win32', fsOps)).toThrow(/collides with protected/i)
      expect(mkdirSpy).not.toHaveBeenCalled()
      expect(mockApp.setPath).not.toHaveBeenCalled()
      expect(existsSync(join(targetDir, 'session-data'))).toBe(false)
    }
  })

  it('rejects a symlink or Windows junction redirecting ambora-personal into upstream Ambora or ambora-dev', () => {
    mockApp.isPackaged = true
    const prodDir = resolve(join(fakeAppData, 'ambora-personal'))

    for (const targetName of ['Ambora', 'ambora-dev']) {
      const targetDir = resolve(join(fakeAppData, targetName))
      mkdirSync(targetDir, { recursive: true })
      const mkdirSpy = vi.fn(mkdirSync)
      const fsOps: ProfileFsOps = {
        lstatSync: ((targetPath: Parameters<typeof lstatSync>[0]) => {
          if (resolve(String(targetPath)) === prodDir) {
            return { isSymbolicLink: () => true, isDirectory: () => false } as ReturnType<
              typeof lstatSync
            >
          }
          return lstatSync(targetPath)
        }) as typeof lstatSync,
        mkdirSync: mkdirSpy as unknown as typeof mkdirSync,
        realpathSync: ((targetPath: Parameters<typeof realpathSync>[0]) => {
          if (resolve(String(targetPath)) === prodDir) {
            return targetDir
          }
          return realpathSync(targetPath)
        }) as typeof realpathSync,
      }

      expect(() => configureRuntimeProfile('win32', fsOps)).toThrow(/collides with protected/i)
      expect(mkdirSpy).not.toHaveBeenCalled()
      expect(mockApp.setPath).not.toHaveBeenCalled()
      expect(existsSync(join(targetDir, 'session-data'))).toBe(false)
    }
  })

  it('rejects a symlink or Windows junction redirecting session-data into a protected profile', () => {
    const prodDir = resolve(join(fakeAppData, 'ambora-personal'))
    const devDir = resolve(join(fakeAppData, 'ambora-dev'))
    const sessionDir = resolve(join(devDir, 'session-data'))
    mkdirSync(prodDir, { recursive: true })
    mkdirSync(devDir, { recursive: true })

    const fsOps: ProfileFsOps = {
      lstatSync: ((targetPath: Parameters<typeof lstatSync>[0]) => {
        if (resolve(String(targetPath)) === sessionDir) {
          return { isSymbolicLink: () => true, isDirectory: () => false } as ReturnType<
            typeof lstatSync
          >
        }
        return lstatSync(targetPath)
      }) as typeof lstatSync,
      mkdirSync,
      realpathSync: ((targetPath: Parameters<typeof realpathSync>[0]) => {
        if (resolve(String(targetPath)) === sessionDir) {
          return prodDir
        }
        return realpathSync(targetPath)
      }) as typeof realpathSync,
    }

    expect(() => configureRuntimeProfile('win32', fsOps)).toThrow(/collides with protected/i)
    expect(mockApp.setPath).not.toHaveBeenCalled()
  })

  it('rejects any symbolic link or junction even when pointing outside protected profiles', () => {
    const externalDir = resolve(join(tempRoot, 'elsewhere'))
    mkdirSync(externalDir, { recursive: true })

    for (const isPackaged of [false, true]) {
      mockApp.isPackaged = isPackaged
      const targetProfileDir = resolve(
        join(fakeAppData, isPackaged ? 'ambora-personal' : 'ambora-dev'),
      )

      const fsOps: ProfileFsOps = {
        lstatSync: ((targetPath: Parameters<typeof lstatSync>[0]) => {
          if (resolve(String(targetPath)) === targetProfileDir) {
            return { isSymbolicLink: () => true, isDirectory: () => false } as ReturnType<
              typeof lstatSync
            >
          }
          return lstatSync(targetPath)
        }) as typeof lstatSync,
        mkdirSync,
        realpathSync: ((targetPath: Parameters<typeof realpathSync>[0]) => {
          if (resolve(String(targetPath)) === targetProfileDir) {
            return externalDir
          }
          return realpathSync(targetPath)
        }) as typeof realpathSync,
      }

      expect(() => configureRuntimeProfile('win32', fsOps)).toThrow(/symbolic link or junction/i)
      expect(mockApp.setPath).not.toHaveBeenCalled()
    }
  })

  it('fails closed if Electron is already ready before profile configuration runs in dev or prod', () => {
    mockApp.isReady.mockReturnValue(true)

    mockApp.isPackaged = false
    expect(() => configureRuntimeProfile('win32')).toThrow(/before Electron app is ready/i)
    expect(existsSync(join(fakeAppData, 'ambora-dev'))).toBe(false)

    mockApp.isPackaged = true
    expect(() => configureRuntimeProfile('win32')).toThrow(/before Electron app is ready/i)
    expect(existsSync(join(fakeAppData, 'ambora-personal'))).toBe(false)
    expect(mockApp.setPath).not.toHaveBeenCalled()
  })

  it('fails closed if app.setPath does not take effect', () => {
    mockApp.setPath.mockImplementation(() => {
      // Simulate Electron ignoring a late or invalid setPath call.
    })

    mockApp.isPackaged = false
    expect(() => configureRuntimeProfile('win32')).toThrow(/verification failed/i)

    mockApp.isPackaged = true
    expect(() => configureRuntimeProfile('win32')).toThrow(/verification failed/i)
  })

  it('blocks custom Collect Media writes to upstream, production, and dev profiles while permitting external audio libraries', () => {
    const upstreamRoot = join(fakeAppData, 'Ambora')
    const upstreamNested = join(upstreamRoot, 'ambora-data', 'campaigns')
    const personalRoot = join(fakeAppData, 'ambora-personal')
    const personalNested = join(personalRoot, 'ambora-data', 'campaigns', 'camp-1')
    const devRoot = join(fakeAppData, 'ambora-dev')
    const externalLibrary = join(tempRoot, 'RPG-Audio-Library', 'Strahd')

    // Development mode: protects both upstream Ambora and Ambora Personal production profiles.
    mockApp.isPackaged = false
    expect(() => assertPathOutsideProductionProfileInDev(upstreamRoot, 'win32')).toThrow(
      /production Ambora profile/i,
    )
    expect(() => assertPathOutsideProductionProfileInDev(personalRoot, 'win32')).toThrow(
      /production Ambora profile/i,
    )
    expect(() => assertPathOutsideProductionProfileInDev(personalNested, 'win32')).toThrow(
      /production Ambora profile/i,
    )
    expect(() => assertSafeCustomCollectDestinationPath(upstreamNested, 'win32')).toThrow(
      /production Ambora profile/i,
    )
    expect(() => assertSafeCustomCollectDestinationPath(personalNested, 'win32')).toThrow(
      /production Ambora profile/i,
    )
    expect(() => assertSafeCustomCollectDestinationPath(devRoot, 'win32')).toThrow(
      /Ambora application profile directory/i,
    )
    expect(() => assertSafeCustomCollectDestinationPath(externalLibrary, 'win32')).not.toThrow()

    // Packaged production mode: protects upstream Ambora, ambora-dev, and ambora-personal root.
    mockApp.isPackaged = true
    expect(() => assertSafeCustomCollectDestinationPath(upstreamRoot, 'win32')).toThrow(
      /Ambora application profile directory/i,
    )
    expect(() => assertSafeCustomCollectDestinationPath(devRoot, 'win32')).toThrow(
      /Ambora application profile directory/i,
    )
    expect(() => assertSafeCustomCollectDestinationPath(personalRoot, 'win32')).toThrow(
      /Ambora application profile directory/i,
    )
    expect(() => assertSafeCustomCollectDestinationPath(externalLibrary, 'win32')).not.toThrow()
  })
})
