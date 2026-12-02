/**
 * Single source of truth for Ambora Personal runtime and packaging identity.
 *
 * Keeps the personal fork strictly independent from both the original upstream
 * Ambora installation (`com.ambora.app` / `%APPDATA%/Ambora`) and between its
 * own production (`%APPDATA%/ambora-personal`) and development
 * (`%APPDATA%/ambora-dev`) runtime profiles.
 */

export const APP_PRODUCT_NAME = 'Ambora Personal'
export const APP_DEV_WINDOW_TITLE = 'Ambora Personal (DEV)'
export const APP_PACKAGE_NAME = 'ambora-personal'
export const APP_ID = 'io.github.endimion75.ambora'
export const DEV_APP_ID = 'io.github.endimion75.ambora.dev'

export const PROD_PROFILE_DIR_NAME = 'ambora-personal'
export const DEV_PROFILE_DIR_NAME = 'ambora-dev'
export const SESSION_DIR_NAME = 'session-data'

/** Original upstream Ambora profile directory names under `<appData>`. */
export const UPSTREAM_PROFILE_DIR_NAMES = ['Ambora', 'ambora'] as const

/**
 * Electron's default product-name-derived directory if `productName` were ever
 * allowed to control `userData` directly instead of `PROD_PROFILE_DIR_NAME`.
 */
export const PRODUCT_NAME_PROFILE_DIR_NAMES = ['Ambora Personal', 'ambora personal'] as const

export type RuntimeMode = 'development' | 'production'

export interface RuntimeIdentity {
  mode: RuntimeMode
  isDev: boolean
  appName: string
  windowTitle: string
  appUserModelId: string
  profileDirName: string
}

export function resolveRuntimeIdentity(options: {
  isPackaged: boolean
  version?: string
}): RuntimeIdentity {
  if (options.isPackaged) {
    const cleanVersion = typeof options.version === 'string' ? options.version.trim() : ''
    return {
      mode: 'production',
      isDev: false,
      appName: APP_PRODUCT_NAME,
      windowTitle: cleanVersion ? `${APP_PRODUCT_NAME} v${cleanVersion}` : APP_PRODUCT_NAME,
      appUserModelId: APP_ID,
      profileDirName: PROD_PROFILE_DIR_NAME,
    }
  }

  return {
    mode: 'development',
    isDev: true,
    appName: APP_DEV_WINDOW_TITLE,
    windowTitle: APP_DEV_WINDOW_TITLE,
    appUserModelId: DEV_APP_ID,
    profileDirName: DEV_PROFILE_DIR_NAME,
  }
}
