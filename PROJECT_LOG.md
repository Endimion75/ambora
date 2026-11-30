# Ambora Fork — Project Log

## 1. Project Objectives & Baseline

- **Objective**: Maintain a customised fork of Ambora (Electron + React desktop app with Express/WebSocket phone remote for tabletop RPG audio management) while ensuring any existing installed production instance and its user data remain completely unaffected during development.
- **Upstream Baseline**: Ambora `0.10.0`, commit `25ae39d` (`Merge pull request #81 from elettrico/feature/climate-duplication`).

## 2. Development Environment & Branch

- **Active Branch**: `dev/profile-isolation`
- **Toolchain**:
  - Node.js `22.23.5`
  - npm `10.9.9`
  - Electron `39.7.0`
  - Vitest `4.0.18`
  - electron-vite `5.x` / Vite `7.3.1`
  - OS: Windows (Git `core.autocrlf=true`)

## 3. Development Decisions & Rationale

| Area                                | Decision                                                                                                                                                                                                                                                                                                                                                    | Rationale                                                                                                                                                                                                                                                                               |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Isolated dev profile**            | Unpackaged runs (`!app.isPackaged`) always configure `userData` to `<appData>/ambora-dev` and `sessionData` to `<appData>/ambora-dev/session-data`. Both directories are created synchronously (`mkdirSync(..., { recursive: true })`) before calling `app.setPath()`. No `AMBORA_DEV_USER_DATA` override env var.                                          | On case-insensitive filesystems (Windows/macOS), unpackaged default `<appData>/ambora` collides with packaged `<appData>/Ambora`. Creating directories upfront avoids Chromium first-launch path issues, and a fixed dev directory keeps isolation simple and deterministic.            |
| **Symlink / junction protection**   | `src/main/profile.ts` checks `lstatSync` and `realpathSync` on `<appData>/ambora-dev` and `<appData>/ambora-dev/session-data` before and after `mkdirSync`, rejecting any symbolic link, Windows directory junction, non-directory file, or canonical overlap with `<appData>/Ambora` / `<appData>/ambora` without probing the production directory itself. | Prevents symlinks or Windows junctions from redirecting dev writes into production storage while preserving zero OS read/stat events against the production directory.                                                                                                                  |
| **Fail-closed early bootstrap**     | Call `configureRuntimeProfile()` synchronously in `src/main/index.ts` before `protocol.registerSchemesAsPrivileged()` and `app.whenReady()`. On any failure, log to `stderr` and call `app.exit(1)` without registering `whenReady` or `before-quit` handlers.                                                                                              | Electron requires `userData`/`sessionData` overrides before `ready`. Exiting immediately without registering `before-quit` prevents `flushSave()` / `flushLufsCache()` from ever writing to a fallback/production path.                                                                 |
| **Lazy persistence paths**          | Replaced top-level `DATA_DIR` and file constants in `src/main/data.ts` with a lazy `getDataPaths()` helper.                                                                                                                                                                                                                                                 | `electron-vite` hoists imported modules into `out/main/index.js` ahead of entry-point statements; lazy resolution makes persistence immune to import/bundle ordering (matching `src/main/collectCampaignMedia.ts`).                                                                     |
| **Restricted dev networking**       | Dev Express/WebSocket server defaults to `127.0.0.1` on the fixed port range `3100–3109` (`AMBORA_DEV_PORT` removed; `AMBORA_DEV_ALLOW_LAN=1` explicit opt-in for LAN testing). Vite renderer dev server explicitly pinned to `host: '127.0.0.1'`. `server:get-info` advertises `127.0.0.1` when bound to loopback.                                         | Eliminates unintended LAN exposure of the unauthenticated dev remote server and guarantees dev ports (`3100–3109`) can never overlap production ports (`3000–3009`), while retaining opt-in phone-remote testing (`remote/remote.js` derives WebSocket host/port from `location.host`). |
| **Loopback QR code behaviour**      | In default development mode, `QRCodePanel` displays `http://127.0.0.1:<port>`.                                                                                                                                                                                                                                                                              | **Intentional limitation**: a loopback URL/QR code is intentionally inaccessible from physical phones on WiFi. It can be opened in a desktop browser on the host machine; physical phone testing requires explicit `AMBORA_DEV_ALLOW_LAN=1` opt-in.                                     |
| **Auto-update dev guard**           | Keep `electron-updater`'s lazy `autoUpdater` getter unaccessed whenever `!isAutoUpdateSupported()` (`!app.isPackaged`), with defense-in-depth guards in `check()` and the `update:install` IPC handler.                                                                                                                                                     | Prevents `NsisUpdater` / `MacUpdater` / `AppImageUpdater` instantiation, network checks, or accidental updates to an installed production app.                                                                                                                                          |
| **Packaged behaviour preservation** | `app.isPackaged === true` path is a strict no-op for profile isolation and retains upstream `0.0.0.0:3000–3009` networking, branding, and auto-update config.                                                                                                                                                                                               | Avoids unintended changes to production builds until a dedicated packaging-identity task is planned.                                                                                                                                                                                    |

## 4. Independent Review & Task History

### Task 001 — Development Profile Isolation

- Implemented initial `src/main/profile.ts`, lazy `src/main/data.ts`, fail-closed startup in `src/main/index.ts`, restricted dev networking in `src/main/server.ts` + `electron.vite.config.ts`, auto-update guards in `src/main/autoUpdate.ts`, and initial unit test suite (289 passing tests).

### Independent Code Review (Claude Opus 5.5)

- **Verdict**: `PASS WITH CONDITIONS` (all 289 unit tests independently passed; architecture approved).
- **Findings**:
  1. _(High)_ `src/main/profile.ts` did not create `userData`/`sessionData` directories before `app.setPath()`, and the string-only production collision check would not catch symbolic links or Windows junctions redirecting into production storage.
  2. _(Medium)_ `AMBORA_DEV_PORT` introduced unnecessary complexity and allowed overlapping the production port range (`3000–3009`).
  3. _(Coverage)_ Unit tests did not yet exercise real temporary directory creation/failures, `src/main/index.ts` bootstrap order / fail-closed exit, port-range boundary exhaustion, or live loopback server binding.
  4. _(Docs)_ Document loopback QR non-reachability from physical phones and defer startup error dialog improvement.

### Task 001-B — Review Findings Resolution _(completed; pending owner runtime sign-off)_

- Updated `src/main/profile.ts` to synchronously create both `userData` and `sessionData` directories (`mkdirSync(..., { recursive: true })`) prior to `app.setPath()`, and added pre/post `lstatSync` + `realpathSync` checks that reject symlinks, Windows junctions, non-directory files, and canonical production-path overlap without touching the production directory.
- Removed `AMBORA_DEV_PORT` completely from `src/main/server.ts` and added `getPortRange()`, locking development to `3100–3109` and production to `3000–3009`.
- Expanded `tests/unit/profile.test.ts` (real temporary directories for first-launch creation, existing-directory preservation, blocking-file/parent-file creation failure, `EACCES` failure, symlink/junction redirection checks, packaged no-op).
- Expanded `tests/unit/serverPortFallback.test.ts` (disjoint port ranges, `AMBORA_DEV_PORT` ignored, upper-boundary `EADDRINUSE` enforcement, live loopback `startServer()`/`stopServer()` OS socket bind/release test).
- Added `tests/unit/startupBootstrap.test.ts` (verifies `src/main/index.ts` exact bootstrap order, lazy `data.ts` import safety, fail-closed `app.exit(1)` without lifecycle handler registration, and packaged production startup preservation).

### Outstanding Tasks

1. **Owner Review & Runtime Verification (Task 001 / 001-B sign-off)**:
   - Separately verify **write isolation** (pre/post SHA-256 hashes and timestamps on the production profile) and **read isolation** (OS-level file access monitoring such as Sysinternals Process Monitor confirming zero open/read events against the production profile directory during dev execution).
2. **Mandatory Before Fork Packaging/Release — Fork Packaging Identity**:
   - Assign distinct `appId`, `productName`, executable/installer names, updater cache namespace, and `publish` target in `electron-builder.yml` (and review `package.json` `name`) before running `npm run dist` or installing any custom build alongside production Ambora.
3. **Deferred Improvement — Startup Error Dialog**:
   - Currently, if dev profile isolation fails before `ready`, the process logs to `stderr` and exits fail-closed via `app.exit(1)` with no GUI dialog. Adding a safe user-visible startup error dialog is deferred as a follow-up improvement.
4. **Maintenance Backlog (Separate from Task 001 / 001-B)**:
   - **`npm run start` (`electron-vite preview`) mismatch**: `src/main/server.ts` only mounts `/desktop` when `!is.dev` (`app.isPackaged`), whereas `src/main/index.ts` loads `http://localhost:<port>/desktop/` whenever `ELECTRON_RENDERER_URL` is unset.
   - **Dependency vulnerabilities**: Audit and remediate npm/Electron dependency advisories in a dedicated dependency maintenance task.
   - **Disabled renderer sandbox**: `BrowserWindow` currently sets `webPreferences.sandbox: false` in `src/main/index.ts`.
   - **External URL handling**: `win.webContents.setWindowOpenHandler` forwards `details.url` directly to `shell.openExternal()` without validating an `http:`/`https:` allowlist.
   - **Windows line-ending lint noise**: Git `core.autocrlf=true` produces CRLF checkouts that trigger Prettier LF warnings (`prettier/prettier` `Delete ␍`) across existing repository files on Windows.
   - **Pre-existing Vite chunk warning**: `src/renderer/src/audio/youtube-api.ts` is both dynamically imported (`App.tsx`) and statically imported (`YouTubePlayer.ts`).

## 5. Known Security & Technical Issues / Remaining Limitations

- **Unauthenticated remote server**: The Express + WebSocket phone remote relies on local network trust (documented in `SECURITY.md`). Development mode restricts binding to `127.0.0.1` by default unless explicitly opted in via `AMBORA_DEV_ALLOW_LAN=1`.
- **Loopback QR code in dev mode**: `QRCodePanel` displays `http://127.0.0.1:<port>` in default dev mode; physical phones cannot reach `127.0.0.1` on the developer host by design.
- **Renderer sandbox disabled (`sandbox: false`)** and **unvalidated `shell.openExternal(details.url)`**: Tracked in the maintenance backlog.
- **Shared upstream packaging identity**: `electron-builder.yml` still points to `com.ambora.app` / `Ambora` / `xetorthio/ambora`. Do not install locally packaged builds on a machine with a production installation until packaging identity is separated.
- **Tests requiring actual Electron runtime verification** (cannot be fully covered in Node/Vitest unit tests):
  - Chromium's actual disk layout inside `<appData>/ambora-dev/session-data` (`Local Storage`, `IndexedDB`, cookies, caches) and `userData` (`Preferences`, `Local State`).
  - `BrowserWindow` loading from Vite's `http://127.0.0.1:5173`, HMR WebSocket connectivity, and YouTube IFrame embedding from `127.0.0.1`.
  - End-to-end HTTP + WebSocket remote control interaction against `http://127.0.0.1:3100` in a real browser.
  - Real Windows NTFS junction creation against `ambora-dev` on an unsandboxed host filesystem (unit tests validate the exact `lstatSync`/`realpathSync` detection logic via injected `fsOps` because restricted sandbox environments return `EPERM` on `symlinkSync`).
  - OS-level read-isolation proof (Sysinternals Process Monitor confirming zero open/query/read/write events against the production profile) alongside pre/post hash/timestamp write-isolation verification.
  - Packaged production smoke test confirming untouched paths, `0.0.0.0:3000`, and auto-update behaviour.

## 6. Testing & Verification Results

| Check                                       | Baseline (`25ae39d`)                                             | After Task 001                                 | After Task 001-B                                                                                                                                                                                                                                                                                     | Notes                                                                                          |
| ------------------------------------------- | ---------------------------------------------------------------- | ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `npm run test` (Vitest)                     | 30 files, 276 passed                                             | 31 files, 289 passed                           | **32 files, 302 passed**                                                                                                                                                                                                                                                                             | +26 total new unit tests over baseline; all existing tests pass                                |
| `npm run typecheck`                         | Pass (0 errors)                                                  | Pass (0 errors)                                | **Pass (0 errors)**                                                                                                                                                                                                                                                                                  | Both `tsconfig.node.json` and `tsconfig.web.json`                                              |
| `npm run lint` (ESLint)                     | Exit 0: 0 errors, 18,210 pre-existing CRLF warnings (0 non-CRLF) | Exit 0: 0 errors, 0 non-CRLF on touched files  | **Exit 0: 0 errors, 0 non-CRLF on touched files; 0 total warnings on new LF files**                                                                                                                                                                                                                  | Remaining repo warnings are exclusively pre-existing Windows CRLF `prettier/prettier` warnings |
| `npm run build`                             | Pass (1 known `youtube-api.ts` Vite warning)                     | Pass (same warning)                            | **Pass (same 1 known warning)**                                                                                                                                                                                                                                                                      | Main (`58.03 kB`), preload (`3.37 kB`), renderer built cleanly                                 |
| Compiled bundle order (`out/main/index.js`) | `DATA_DIR` resolved eagerly at line 238                          | `configureRuntimeProfile()` first at line 1668 | **`configureRuntimeProfile()` first at line 1729** (`mkdirSync` + `lstatSync`/`realpathSync` before `setPath` at lines 91–125; `app.exit(1)` at 1733; `registerSchemesAsPrivileged` at 1736; `whenReady` at 1751; zero `AMBORA_DEV_PORT`; lazy `data.ts` at 362; `autoUpdater` guarded at 1444–1465) | Verified directly in compiled CJS bundle                                                       |

## 7. Task 001 - Runtime Acceptance (2026-11-30)

- Independent Claude review: PASS WITH CONDITIONS.
- Review findings addressed in Task 001-B.
- Independent ChatGPT source review: PASS for controlled launch.
- First development launch successful.
- Development profile and session directories created.
- Vite confirmed listening on 127.0.0.1:5173.
- Remote server confirmed listening on 127.0.0.1:3100.
- Production file integrity comparison passed.
- Owner performed functional smoke testing and reported no issues.
- Automated tests: 302 passed across 32 test files.
- Task 001 accepted for continued development.

Remaining limitations:

- Production read isolation not independently monitored.
- Physical phone LAN testing deferred.
- Actual NTFS junction testing deferred.
- Fork packaging identity must be separated before installation.
- Window title should distinguish development from production.

## 8. AI Development Strategy

- Gemini: primary architecture and implementation model.
- ChatGPT: requirements, coordination and independent code reviews.
- Claude: reserved for particularly complex or sensitive reviews.
- Prefer targeted reviews to conserve Antigravity usage allowances.
- Maintain project documentation and Git checkpoints.
- Require approval before dependency upgrades, merges and releases.
