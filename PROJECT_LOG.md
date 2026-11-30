# Ambora Fork — Project Log

## 1. Project Objectives & Baseline

- **Objective**: Maintain a customised fork of Ambora (Electron + React desktop app with Express/WebSocket phone remote for tabletop RPG audio management) while ensuring any existing installed production instance and its user data remain completely unaffected during development.
- **Upstream Baseline**: Ambora `0.10.0`, commit `25ae39d` (`Merge pull request #81 from elettrico/feature/climate-duplication`).

## 2. Development Environment & Branch

- **Active Branch**: `dev/security-maintenance` (branched from Task 001 commit `8dbc926`)
- **Toolchain**:
  - Node.js `22.23.5`
  - npm `10.9.9`
  - Electron `39.7.0`
  - Vitest `4.0.18`
  - electron-vite `5.x` / Vite `7.3.8`
  - OS: Windows (Git `core.autocrlf=true`)

## 3. Development Decisions & Rationale

| Area                                  | Decision                                                                                                                                                                                                                                                                                                                                                    | Rationale                                                                                                                                                                                                                                                                               |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Isolated dev profile**              | Unpackaged runs (`!app.isPackaged`) always configure `userData` to `<appData>/ambora-dev` and `sessionData` to `<appData>/ambora-dev/session-data`. Both directories are created synchronously (`mkdirSync(..., { recursive: true })`) before calling `app.setPath()`. No `AMBORA_DEV_USER_DATA` override env var.                                          | On case-insensitive filesystems (Windows/macOS), unpackaged default `<appData>/ambora` collides with packaged `<appData>/Ambora`. Creating directories upfront avoids Chromium first-launch path issues, and a fixed dev directory keeps isolation simple and deterministic.            |
| **Symlink / junction protection**     | `src/main/profile.ts` checks `lstatSync` and `realpathSync` on `<appData>/ambora-dev` and `<appData>/ambora-dev/session-data` before and after `mkdirSync`, rejecting any symbolic link, Windows directory junction, non-directory file, or canonical overlap with `<appData>/Ambora` / `<appData>/ambora` without probing the production directory itself. | Prevents symlinks or Windows junctions from redirecting dev writes into production storage while preserving zero OS read/stat events against the production directory.                                                                                                                  |
| **Fail-closed early bootstrap**       | Call `configureRuntimeProfile()` synchronously in `src/main/index.ts` before `protocol.registerSchemesAsPrivileged()` and `app.whenReady()`. On any failure, log to `stderr` and call `app.exit(1)` without registering `whenReady` or `before-quit` handlers.                                                                                              | Electron requires `userData`/`sessionData` overrides before `ready`. Exiting immediately without registering `before-quit` prevents `flushSave()` / `flushLufsCache()` from ever writing to a fallback/production path.                                                                 |
| **Lazy persistence paths**            | Replaced top-level `DATA_DIR` and file constants in `src/main/data.ts` with a lazy `getDataPaths()` helper.                                                                                                                                                                                                                                                 | `electron-vite` hoists imported modules into `out/main/index.js` ahead of entry-point statements; lazy resolution makes persistence immune to import/bundle ordering (matching `src/main/collectCampaignMedia.ts`).                                                                     |
| **Restricted dev networking**         | Dev Express/WebSocket server defaults to `127.0.0.1` on the fixed port range `3100–3109` (`AMBORA_DEV_PORT` removed; `AMBORA_DEV_ALLOW_LAN=1` explicit opt-in for LAN testing). Vite renderer dev server explicitly pinned to `host: '127.0.0.1'`. `server:get-info` advertises `127.0.0.1` when bound to loopback.                                         | Eliminates unintended LAN exposure of the unauthenticated dev remote server and guarantees dev ports (`3100–3109`) can never overlap production ports (`3000–3009`), while retaining opt-in phone-remote testing (`remote/remote.js` derives WebSocket host/port from `location.host`). |
| **Loopback QR code behaviour**        | In default development mode, `QRCodePanel` displays `http://127.0.0.1:<port>`.                                                                                                                                                                                                                                                                              | **Intentional limitation**: a loopback URL/QR code is intentionally inaccessible from physical phones on WiFi. It can be opened in a desktop browser on the host machine; physical phone testing requires explicit `AMBORA_DEV_ALLOW_LAN=1` opt-in.                                     |
| **Auto-update dev guard**             | Keep `electron-updater`'s lazy `autoUpdater` getter unaccessed whenever `!isAutoUpdateSupported()` (`!app.isPackaged`), with defense-in-depth guards in `check()` and the `update:install` IPC handler.                                                                                                                                                     | Prevents `NsisUpdater` / `MacUpdater` / `AppImageUpdater` instantiation, network checks, or accidental updates to an installed production app.                                                                                                                                          |
| **Packaged behaviour preservation**   | `app.isPackaged === true` path is a strict no-op for profile isolation and retains upstream `0.0.0.0:3000–3009` networking, branding, and auto-update config.                                                                                                                                                                                               | Avoids unintended changes to production builds until a dedicated packaging-identity task is planned.                                                                                                                                                                                    |
| **Electron upgrade target**           | Approved future target is Electron `45.5.0`, with `44.11.6` as a fallback if a verified compatibility blocker arises during Stage 4.                                                                                                                                                                                                                        | Moves off EOL Electron 39 (`May 5, 2026`), resolves all Electron + `extract-zip` advisories, and maximises active support runway (through `Apr 27, 2027`).                                                                                                                              |
| **Unused dependency removal**         | Remove dependencies confirmed unused across the entire repository rather than retaining them (`uuid` and `@types/uuid` removed in Task 002-B; `@electron-toolkit/preload` removed in Task 002-C1).                                                                                                                                                          | Reduces supply-chain and vulnerability surface without affecting runtime or upstream maintainability.                                                                                                                                                                                   |
| **Preload least-privilege & sandbox** | Removed unused `window.electron` exposure and non-context-isolated fallback; fail closed if `!process.contextIsolated`; replaced `node:crypto` with Web Crypto `randomUUID()` (+ `getRandomValues()` RFC 4122 v4 fallback); explicitly configured `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false` on main `BrowserWindow`.              | Eliminates unrestricted `ipcRenderer`, `process.env`, and `webFrame` exposure to the renderer (which loads external YouTube scripts), restores OS-level Chromium renderer sandboxing, and prepares preload for Electron 45's removal of Node shims.                                     |
| **Future WebSocket origin policy**    | Stage 3 WebSocket hardening will enforce explicit trusted `Origin` and `Host` validation, rejecting missing `Origin` headers by default unless a legitimate client requirement is identified.                                                                                                                                                               | Prevents Cross-Site WebSocket Hijacking (CSWSH) and unauthorised local WebSocket clients without introducing complex authentication.                                                                                                                                                    |
| **LAN auth & audit pragmatism**       | Defer LAN authentication design until remote security hardening and LAN testing are complete. Do not pursue a zero-vulnerability audit score at the expense of stability (no `--force`, `--legacy-peer-deps`, unapproved overrides, or `electron-builder` downgrades).                                                                                      | Keeps Ambora practical as a local tabletop RPG audio manager and prevents risky toolchain churn.                                                                                                                                                                                        |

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
- **Renderer sandbox enabled (`sandbox: true`) and `window.electron` removed (Task 002-C1)** — pending owner runtime verification in the isolated dev profile. **Unvalidated `shell.openExternal(details.url)`**, **WebSocket `Origin` validation**, **IPC validation**, and **permission handlers** remain tracked for Stage 3.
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

## 8. Task 002-A & 002-B — Security Assessment & Stage 1 Compatible Dependency Updates (2026-11-30)

### Task 002-A — Security & Dependency Assessment (Approved with Amendments)

- Produced prioritised 4-stage security maintenance plan covering dependency advisories, Electron upgrade path (`39.7.0 → 45.5.0`, fallback `44.11.6`), preload/sandbox hardening, main-process/IPC/protocol/remote hardening, and regression testing.
- Approved Stage 1 execution only; Stages 2–4 remain gated on explicit approval.

### Task 002-B — Stage 1 Compatible Non-Major Dependency Updates

- **Direct dependency updates (`package.json`)**:
  - `express`: `^5.2.1` (`5.2.1`) → `^5.3.0` (`5.3.0`)
  - `ws`: `^8.19.0` (`8.19.0`) → `^8.23.1` (`8.23.1`)
  - `electron-updater`: `^6.8.10` (`6.8.10`) → `^6.8.11` (`6.8.11`)
  - `vite`: `^7.2.6` (`7.3.1`) → `^7.3.8` (`7.3.8`)
  - `electron-builder`: `^26.16.1` (`26.16.1`) → `^26.18.0` (`26.18.0`)
  - `eslint`: `^9.39.1` (`9.39.3`) → `^9.39.5` (`9.39.5`)
  - **Removed unused**: `uuid` (`13.0.0`) and `@types/uuid` (`10.0.0`) after repository-wide inspection confirmed zero code, script, remote, build, or test usages.
  - **Kept unchanged**: `electron` locked & installed at exact `39.7.0` (`^39.2.6`); `@electron-toolkit/preload` retained for Stage 2; `vitest` retained at `4.0.18` (see blocker below).
- **Key targeted transitive lockfile updates** (no overrides, no `--force`, no `--legacy-peer-deps`):
  - Production/server/updater: `proxy-addr` `2.0.7 → 2.0.8`, `body-parser` `2.2.2 → 2.4.0`, `path-to-regexp` `8.3.0 → 8.4.2`, `qs` `6.15.0 → 6.17.1`, `js-yaml` `4.1.1 → 4.3.2`.
  - Dev/build/lint tooling: `esbuild` `0.27.3 → 0.28.2`, `postcss` `8.5.6 → 8.5.34`, `source-map-js` `1.2.1 → 1.3.0`, `nanoid` `3.3.11 → 3.3.20`, `browserslist` `4.28.1 → 4.29.6`, `baseline-browser-mapping` `2.10.0 → 2.11.41`, `@babel/core` `7.29.0 → 7.29.16`, `flatted` `3.3.3 → 3.5.0`, `brace-expansion` `1.1.12/5.0.4 → 1.1.22/5.1.2`, `picomatch` `2.3.1/4.0.3 → 2.3.2/4.0.7`, `zod` `4.3.6 → 4.6.7`, `@humanfs/node` `0.16.7 → 0.16.8`, `yaml` `2.8.2 → 2.9.1`, `undici` `6.29.0 → 6.29.1`, `fast-uri` `3.1.8 → 3.1.9`, `typescript-eslint` (`@typescript-eslint/*`) `8.56.1 → 8.74.0` (updating root `minimatch` `10.2.4 → 11.0.9`).
- **Unexpected compatibility finding (`vitest@4.1.x` under host `npm@10.9.9`)**:
  - Attempting to install any `vitest@4.1.x` (`4.1.0–4.1.12`) triggers an internal `npm@10.9.9` Arborist `#loadPeerSet` crash (`TypeError: Cannot read properties of null (reading 'edgesOut')`) because `@vitest/mocker@4.1.x` adds `|| ^8.0.0` to `peerDependencies.vite`, causing Arborist's virtual peerSet to traverse `vite@8.4.0 → @vitejs/devtools → @vitejs/devtools-vitest → vitest@* (5.1.2)` and evict `vitest@4.1.12`. Because host npm upgrades, `--legacy-peer-deps`, `--force`, and unapproved overrides are disallowed, `vitest` remains at `4.0.18` in Stage 1.
- **Before-and-after audit results**:
  - `npm audit --omit=dev --json` (prod): **9 total** (1 Crit, 6 High, 2 Mod, 0 Low) → **2 total** (0 Crit, 2 High, 0 Mod, 0 Low) — **zero non-Electron production vulnerabilities remain**.
  - `npm audit --json` (full): **39 total** (2 Crit, 16 High, 19 Mod, 2 Low) → **10 total** (1 Crit, 2 High, 7 Mod, 0 Low).
- **Remaining vulnerabilities & deferral rationale**:
  - `electron@39.7.0` (High, 46 advisories) & `extract-zip@2.0.1` (High, install-time): Deferred to Stage 4 (`Electron 45.5.0`).
  - `vitest@4.0.18` (Critical `GHSA-5xrq-8626-4rwp` + Moderate `GHSA-82fw-gwwq-j7x9`) & `@vitest/mocker@4.0.18` (Moderate `GHSA-qxg6-89mg-rqv8`): Dev test runner only (zero shipped impact); critical advisory applies only when Vitest UI server is listening (`@vitest/ui` is not installed and `npm run test` runs headless `vitest run`). Blocked by host `npm@10.9.9` Arborist bug.
  - `minimatch` `GHSA-g3hv-75wg-m249` (Moderate, propagated across 5 `electron-builder` packages: `@electron/universal`, `app-builder-lib`, `dmg-builder`, `electron-builder`, `electron-builder-squirrel-windows`): Build/packaging-time only on trusted repository globs; no compatible upstream fix in `electron-builder@26.18.0` (do not downgrade to `24.13.3`).
- **Automated verification (Task 002-B)**:
  - `npm ci`: Pass (clean reinstall from `package-lock.json`, `@electron/rebuild` verified `electronVersion=39.7.0`).
  - Installed `node_modules/electron`: Verified exact `39.7.0`.
  - `npm run test`: **32 files, 302 passed** (all Task 001 isolation tests pass).
  - `npm run typecheck`: **Pass (0 errors)** (`tsconfig.node.json` & `tsconfig.web.json`).
  - `npm run lint`: **Exit 0 — 0 errors**, 16,345 pre-existing Windows CRLF `prettier/prettier` warnings (**0 non-CRLF warnings**).
  - `npm run build`: **Pass** (`vite v7.3.8`, `out/main/index.js` `58.03 kB`, `out/preload/index.js` `3.37 kB`, renderer clean; only the pre-existing `youtube-api.ts` chunk warning).
  - Compiled `out/main/index.js` bootstrap order: Verified unchanged (`configureRuntimeProfile()` at line 1729, `app.exit(1)` at 1733, `registerSchemesAsPrivileged` at 1736, `whenReady` at 1751, lazy `getDataPaths()` at 361, guarded `isAutoUpdateSupported` at 1431–1456, zero `AMBORA_DEV_PORT`).
- **Outstanding manual runtime verification (pending owner sign-off)**:
  - Launch `npm run dev` in isolated `ambora-dev` profile; confirm Vite on `127.0.0.1:5173`, Express/WS remote on `127.0.0.1:3100` (with updated `express@5.3.0` and `ws@8.23.1`), desktop browser phone-remote sync/controls, local audio + YouTube playback, and zero writes to production profile.

## 9. AI Development Strategy

- Gemini: primary architecture and implementation model.
- ChatGPT: requirements, coordination and independent code reviews.
- Claude: reserved for particularly complex or sensitive reviews.
- Prefer targeted reviews to conserve Antigravity usage allowances.
- Maintain project documentation and Git checkpoints.
- Require approval before dependency upgrades, merges and releases.

### Task 002-B - Runtime Acceptance (2026-11-30)

- Owner completed all requested runtime smoke tests.
- No functional regressions reported.
- Local audio, ambient layers, soundboard and YouTube playback passed.
- Browser remote connectivity and playback controls passed.
- Task 002-B accepted.
- Vitest upgrade deferred due to npm dependency resolution failure.
- Continue using headless Vitest tests only.
- Electron upgrade remains pending.
- Next task: 002-C1 - Preload least-privilege and renderer sandboxing.

### Task 002-C1 — Stage 2 Preload Least-Privilege & Renderer Sandboxing (2026-11-30)

- **Scope**: Addressed findings `APP-02` (unused `window.electron` / `@electron-toolkit/preload` exposure) and `APP-05` (`sandbox: false` and implicit security defaults on `BrowserWindow`), preparing the preload bundle for Electron 45 without upgrading Electron yet.
- **Preload & security changes**:
  - Removed `window.electron` (`electronAPI`) exposure from `src/preload/index.ts` and removed its `Window.electron` / `@electron-toolkit/preload` declarations from `src/preload/index.d.ts`.
  - Removed the non-context-isolated `window.*` direct-assignment fallback; `src/preload/index.ts` now fails closed (throws) if `!process.contextIsolated`, exposing only `window.api` via `contextBridge.exposeInMainWorld('api', api)`.
  - Replaced `node:crypto` `randomUUID()` with Web Crypto `globalThis.crypto.randomUUID()` plus a cryptographically secure `globalThis.crypto.getRandomValues()` RFC 4122 v4 fallback for `collectCampaignMedia` request IDs.
  - Explicitly configured `sandbox: true`, `contextIsolation: true`, and `nodeIntegration: false` (preserving `backgroundThrottling: false`) in `src/main/index.ts`.
- **Dependency cleanup**:
  - Removed unused `@electron-toolkit/preload` (`^3.0.2` / `3.0.2`) from `package.json` and `package-lock.json` (`@electron-toolkit/utils` retained for main-process utilities; zero other dependency changes; Electron locked & installed at exact `39.7.0`).
  - Confirmed clean reproducibility with `npm ci` (`electronVersion=39.7.0`, 850 packages).
- **Automated verification (Task 002-C1)**:
  - Added `tests/unit/preloadBridge.test.ts` (6 tests: least-privilege exposure, no `window.electron`/raw IPC/`process.env`, fail-closed `!process.contextIsolated`, all scoped API forwards, event-object stripping & listener unsubscribe cleanup, `collectCampaignMedia` UUID generation, `getRandomValues` fallback, and error cleanup) and expanded `tests/unit/startupBootstrap.test.ts` (+1 test verifying `BrowserWindow` `webPreferences`).
  - `npm run test`: **33 files, 309 passed** (+7 new tests; all 302 previous tests and all Task 001 isolation tests pass).
  - `npm run typecheck`: **Pass (0 errors)** (`tsconfig.node.json` & `tsconfig.web.json`).
  - `npm run lint`: **Exit 0 — 0 errors**, 0 non-CRLF warnings across the repository, 0 total warnings on `preloadBridge.test.ts` and `startupBootstrap.test.ts`.
  - `npm run build`: **Pass** (`out/main/index.js` `58.08 kB`, `out/preload/index.js` `3.62 kB`, renderer clean; only pre-existing `youtube-api.ts` chunk warning).
  - Compiled bundle inspection:
    - `out/preload/index.js` (91 lines): single `require("electron")` only; zero Node.js built-ins or shims (`node:crypto`, `Buffer`, `events`, `timers`, `url`, `setImmediate`); fails closed on `!process.contextIsolated`; exposes only `"api"`.
    - `out/main/index.js`: verified `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, `backgroundThrottling: false` (lines 1510–1513) and intact Task 001 bootstrap order (`configureRuntimeProfile()` at 1731 → `app.exit(1)` at 1735 → `registerSchemesAsPrivileged` at 1738 → `whenReady` at 1753; lazy `getDataPaths()` at 361; guarded `isAutoUpdateSupported` at 1431–1456).
  - Audits unchanged as expected: `npm audit --omit=dev` **2 high** (`electron@39.7.0`, `extract-zip@2.0.1`; prod deps `270 → 269`); `npm audit` **10 total** (1 Crit, 2 High, 7 Mod, 0 Low).
- **Remaining runtime verification (pending owner sign-off — Electron not launched during task)**:
  - Verify `npm run dev` launches cleanly with `sandbox: true`, `typeof window.electron === 'undefined'`, `typeof window.api === 'object'`, drag-and-drop & file-picker local audio import (`webUtils.getPathForFile`), `Collect Media` (Web Crypto UUID + progress callback in isolated preload), playback/ambient/soundboard/YouTube/Windows loopback AGC, and desktop browser remote control under the isolated `ambora-dev` profile.

### Task 002-C1 - Runtime Acceptance (2026-11-30)

- Independent ChatGPT source review: PASS.
- All 309 automated tests passed.
- All five DevTools security checks passed.
- Scoped Ambora API exposes 21 keys (20 methods and one property).
- Owner reported successful application functionality tests.
- Desktop browser remote control works.
- Physical iPhone remote testing deferred due to loopback
  isolation and browser HTTPS-only protection.
- OS-level sandbox enforcement not independently measured.
- Task 002-C1 accepted.
- Next task: 002-C2 - Electron runtime upgrade.
