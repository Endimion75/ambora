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

const { mockApp, pathStore } = vi.hoisted(() => {
  const pathStore = new Map<string, string>()
  const mockApp = {
    isPackaged: false,
    isReady: vi.fn(() => false),
    getPath: vi.fn((name: string) => pathStore.get(name) ?? ''),
    setPath: vi.fn((name: string, value: string) => {
      pathStore.set(name, value)
    }),
  }
  return { mockApp, pathStore }
})

vi.mock('electron', () => ({
  app: mockApp,
}))

import {
  DEV_PROFILE_DIR_NAME,
  DEV_SESSION_DIR_NAME,
  configureRuntimeProfile,
  resolveDevProfilePaths,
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
    pathStore.set('appData', fakeAppData)
    pathStore.set('userData', join(fakeAppData, 'Ambora'))
    pathStore.set('sessionData', join(fakeAppData, 'Ambora'))
    mockApp.isPackaged = false
    mockApp.isReady.mockReturnValue(false)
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

  it('resolves fixed ambora-dev userData and sessionData paths under appData', () => {
    const resolved = resolveDevProfilePaths(fakeAppData)
    expect(resolved.userDataDir).toBe(resolve(join(fakeAppData, DEV_PROFILE_DIR_NAME)))
    expect(resolved.sessionDataDir).toBe(
      resolve(join(fakeAppData, DEV_PROFILE_DIR_NAME, DEV_SESSION_DIR_NAME)),
    )
  })

  it('throws when appData path is empty', () => {
    expect(() => resolveDevProfilePaths('')).toThrow(/appData/i)
    expect(() => resolveDevProfilePaths('   ')).toThrow(/appData/i)
  })

  it('creates userData and sessionData directories on first launch before calling app.setPath', () => {
    const expectedUserData = resolve(join(fakeAppData, 'ambora-dev'))
    const expectedSessionData = resolve(join(expectedUserData, 'session-data'))
    const existedWhenSetPathCalled: Record<string, boolean> = {}

    expect(existsSync(expectedUserData)).toBe(false)
    expect(existsSync(expectedSessionData)).toBe(false)

    mockApp.setPath.mockImplementation((name: string, value: string) => {
      existedWhenSetPathCalled[name] = existsSync(value) && statSync(value).isDirectory()
      pathStore.set(name, value)
    })

    const profile = configureRuntimeProfile('win32')

    expect(profile).toEqual({
      isDev: true,
      userDataDir: expectedUserData,
      sessionDataDir: expectedSessionData,
    })
    expect(existedWhenSetPathCalled).toEqual({
      userData: true,
      sessionData: true,
    })
    expect(mockApp.setPath).toHaveBeenCalledWith('userData', expectedUserData)
    expect(mockApp.setPath).toHaveBeenCalledWith('sessionData', expectedSessionData)
    expect(pathStore.get('userData')).toBe(expectedUserData)
    expect(pathStore.get('sessionData')).toBe(expectedSessionData)
  })

  it('succeeds when development profile directories already exist and preserves existing files', () => {
    const expectedUserData = resolve(join(fakeAppData, 'ambora-dev'))
    const expectedSessionData = resolve(join(expectedUserData, 'session-data'))
    mkdirSync(expectedSessionData, { recursive: true })
    const markerFile = join(expectedUserData, 'existing-marker.txt')
    writeFileSync(markerFile, 'keep-me', 'utf-8')

    const profile = configureRuntimeProfile('win32')

    expect(profile).toEqual({
      isDev: true,
      userDataDir: expectedUserData,
      sessionDataDir: expectedSessionData,
    })
    expect(readFileSync(markerFile, 'utf-8')).toBe('keep-me')
  })

  it('fails closed when development profile directory creation fails due to a blocking file', () => {
    const blockingFile = join(fakeAppData, 'ambora-dev')
    writeFileSync(blockingFile, 'not-a-directory', 'utf-8')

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

  it('rejects a symlink or Windows junction redirecting ambora-dev into production storage', () => {
    const prodDir = resolve(join(fakeAppData, 'Ambora'))
    const devDir = resolve(join(fakeAppData, 'ambora-dev'))
    mkdirSync(prodDir, { recursive: true })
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
          return prodDir
        }
        return realpathSync(targetPath)
      }) as typeof realpathSync,
    }

    expect(() => configureRuntimeProfile('win32', fsOps)).toThrow(/collides with production/i)
    expect(mkdirSpy).not.toHaveBeenCalled()
    expect(mockApp.setPath).not.toHaveBeenCalled()
    expect(existsSync(join(prodDir, 'session-data'))).toBe(false)
  })

  it('rejects a symlink or Windows junction redirecting session-data into production storage', () => {
    const prodDir = resolve(join(fakeAppData, 'Ambora'))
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

    expect(() => configureRuntimeProfile('win32', fsOps)).toThrow(/collides with production/i)
    expect(mockApp.setPath).not.toHaveBeenCalled()
  })

  it('rejects any symbolic link or junction even when pointing outside production', () => {
    const externalDir = resolve(join(tempRoot, 'elsewhere'))
    const devDir = resolve(join(fakeAppData, 'ambora-dev'))
    mkdirSync(externalDir, { recursive: true })

    const fsOps: ProfileFsOps = {
      lstatSync: ((targetPath: Parameters<typeof lstatSync>[0]) => {
        if (resolve(String(targetPath)) === devDir) {
          return { isSymbolicLink: () => true, isDirectory: () => false } as ReturnType<
            typeof lstatSync
          >
        }
        return lstatSync(targetPath)
      }) as typeof lstatSync,
      mkdirSync,
      realpathSync: ((targetPath: Parameters<typeof realpathSync>[0]) => {
        if (resolve(String(targetPath)) === devDir) {
          return externalDir
        }
        return realpathSync(targetPath)
      }) as typeof realpathSync,
    }

    expect(() => configureRuntimeProfile('win32', fsOps)).toThrow(/symbolic link or junction/i)
    expect(mockApp.setPath).not.toHaveBeenCalled()
  })

  it('is a strict no-op in packaged production builds and creates no dev directories', () => {
    mockApp.isPackaged = true

    const profile = configureRuntimeProfile('win32')

    expect(profile).toEqual({ isDev: false })
    expect(mockApp.isReady).not.toHaveBeenCalled()
    expect(mockApp.getPath).not.toHaveBeenCalled()
    expect(mockApp.setPath).not.toHaveBeenCalled()
    expect(existsSync(join(fakeAppData, 'ambora-dev'))).toBe(false)
    expect(pathStore.get('userData')).toBe(join(fakeAppData, 'Ambora'))
  })

  it('fails closed if Electron is already ready before profile configuration runs', () => {
    mockApp.isReady.mockReturnValue(true)

    expect(() => configureRuntimeProfile('win32')).toThrow(/before Electron app is ready/i)
    expect(mockApp.setPath).not.toHaveBeenCalled()
    expect(existsSync(join(fakeAppData, 'ambora-dev'))).toBe(false)
  })

  it('fails closed if app.setPath does not take effect', () => {
    mockApp.setPath.mockImplementation(() => {
      // Simulate Electron ignoring a late or invalid setPath call.
    })

    expect(() => configureRuntimeProfile('win32')).toThrow(/verification failed/i)
  })
})
