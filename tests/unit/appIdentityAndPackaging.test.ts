import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { UUID } from 'builder-util-runtime'
import {
  APP_DEV_WINDOW_TITLE,
  APP_ID,
  APP_PACKAGE_NAME,
  APP_PRODUCT_NAME,
  DEV_APP_ID,
  DEV_PROFILE_DIR_NAME,
  PROD_PROFILE_DIR_NAME,
  resolveRuntimeIdentity,
} from '../../src/main/appIdentity'

const REPO_ROOT = resolve(__dirname, '../..')

function readRepoFile(relativePath: string): string {
  return readFileSync(resolve(REPO_ROOT, relativePath), 'utf-8')
}

describe('independent application identity and packaging safeguards', () => {
  it('resolves distinct production and development runtime identities independent of upstream Ambora', () => {
    const prod = resolveRuntimeIdentity({ isPackaged: true, version: '0.10.0-personal.1' })
    const dev = resolveRuntimeIdentity({ isPackaged: false, version: '0.10.0-personal.1' })

    expect(prod).toEqual({
      mode: 'production',
      isDev: false,
      appName: APP_PRODUCT_NAME,
      windowTitle: 'Ambora Personal v0.10.0-personal.1',
      appUserModelId: APP_ID,
      profileDirName: PROD_PROFILE_DIR_NAME,
    })

    expect(dev).toEqual({
      mode: 'development',
      isDev: true,
      appName: APP_DEV_WINDOW_TITLE,
      windowTitle: 'Ambora Personal (DEV)',
      appUserModelId: DEV_APP_ID,
      profileDirName: DEV_PROFILE_DIR_NAME,
    })

    // Production and development identities must never collide with each other or upstream.
    expect(prod.appName).not.toBe(dev.appName)
    expect(prod.windowTitle).not.toBe(dev.windowTitle)
    expect(prod.appUserModelId).not.toBe(dev.appUserModelId)
    expect(prod.profileDirName).not.toBe(dev.profileDirName)

    expect(prod.appUserModelId).not.toBe('com.ambora.app')
    expect(prod.appUserModelId).not.toBe('com.electron')
    expect(dev.appUserModelId).not.toBe('com.ambora.app')
    expect(dev.appUserModelId).not.toBe('com.electron')
    expect(prod.profileDirName.toLowerCase()).not.toBe('ambora')
    expect(dev.profileDirName.toLowerCase()).not.toBe('ambora')
  })

  it('keeps package.json and package-lock.json aligned with fork identity, versioning, attribution, and non-publishing dist scripts', () => {
    const pkg = JSON.parse(readRepoFile('package.json')) as {
      name: string
      version: string
      author: string
      license: string
      homepage?: string
      repository?: { url?: string }
      scripts: Record<string, string>
    }
    const lock = JSON.parse(readRepoFile('package-lock.json')) as {
      name: string
      version: string
      packages: Record<string, { name?: string; version?: string }>
    }

    expect(pkg.name).toBe(APP_PACKAGE_NAME)
    expect(pkg.version).toMatch(/^0\.10\.0-personal\.\d+$/)
    expect(pkg.author).toBe('Jonathan Leibiusky (@xetorthio)')
    expect(pkg.license).toBe('MIT')
    expect(pkg.homepage ?? '').not.toContain('xetorthio/ambora')
    expect(pkg.repository?.url ?? '').not.toContain('xetorthio/ambora')

    // Lockfile root metadata stays strictly synchronized with package.json.
    expect(lock.name).toBe(pkg.name)
    expect(lock.version).toBe(pkg.version)
    expect(lock.packages['']?.name).toBe(pkg.name)
    expect(lock.packages['']?.version).toBe(pkg.version)

    // Local packaging scripts explicitly forbid accidental publishing.
    for (const scriptName of ['dist', 'dist:win', 'dist:mac', 'dist:linux']) {
      expect(pkg.scripts[scriptName]).toContain('--publish never')
    }
  })

  it('configures electron-builder.yml with non-colliding Windows installer identities and publish: null', () => {
    const builderYml = readRepoFile('electron-builder.yml')

    expect(builderYml).toMatch(/^appId:\s*io\.github\.endimion75\.ambora$/m)
    expect(builderYml).toMatch(/^productName:\s*Ambora Personal$/m)
    expect(builderYml).toMatch(/^\s+executableName:\s*ambora-personal$/m)
    expect(builderYml).toMatch(/^\s+artifactName:\s*\$\{name\}-\$\{version\}-setup\.\$\{ext\}$/m)
    expect(builderYml).toMatch(/^\s+shortcutName:\s*\$\{productName\}$/m)
    expect(builderYml).toMatch(/^\s+uninstallDisplayName:\s*\$\{productName\}$/m)
    expect(builderYml).toMatch(/^\s+deleteAppDataOnUninstall:\s*false$/m)
    expect(builderYml).toMatch(/^publish:\s*null$/m)

    // Must never point back at upstream appId or upstream GitHub release target.
    expect(builderYml).not.toContain('com.ambora.app')
    expect(builderYml).not.toMatch(/^\s*owner:\s*xetorthio$/m)
    expect(builderYml).not.toMatch(/^\s*repo:\s*ambora$/m)

    // Verify electron-builder's deterministic NSIS UUIDv5 GUID and updater cache
    // directory name do not collide with upstream Ambora.
    const electronBuilderNs = UUID.parse('50e065bc-3134-11e6-9bab-38c9862bdaf3')
    const upstreamGuid = UUID.v5('com.ambora.app', electronBuilderNs)
    const forkGuid = UUID.v5(APP_ID, electronBuilderNs)
    expect(forkGuid).not.toBe(upstreamGuid)

    const upstreamUpdaterCache = 'ambora-updater'
    const forkUpdaterCache = `${APP_PACKAGE_NAME}-updater`
    expect(forkUpdaterCache).toBe('ambora-personal-updater')
    expect(forkUpdaterCache).not.toBe(upstreamUpdaterCache)
  })

  it('disables automatic GitHub release creation and publishing in .github/workflows/release.yml', () => {
    const workflow = readRepoFile('.github/workflows/release.yml')

    expect(workflow).not.toMatch(/^\s*push:\s*$/m)
    expect(workflow).not.toMatch(/^\s*tags:\s*$/m)
    expect(workflow).not.toMatch(/contents:\s*write/)
    expect(workflow).toMatch(/contents:\s*read/)
    expect(workflow).not.toContain('gh release create')
    expect(workflow).not.toContain('gh release edit')
    expect(workflow).not.toContain('gh release upload')
  })

  it('preserves MIT license and original copyright notice, and updates renderer HTML title', () => {
    const license = readRepoFile('LICENSE')
    const indexHtml = readRepoFile('src/renderer/index.html')

    expect(license).toContain('MIT License')
    expect(license).toContain('Copyright (c) 2026 Jonathan Leibiusky')
    expect(indexHtml).toContain('<title>Ambora Personal</title>')
  })
})
