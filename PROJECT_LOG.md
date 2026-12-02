# Ambora Fork — Project Log

## 1. Project Objectives & Baseline

- **Objective**: Maintain a customised fork of Ambora (Electron + React desktop app with Express/WebSocket phone remote for tabletop RPG audio management) while ensuring any existing installed production instance and its user data remain completely unaffected during development.
- **Upstream Baseline**: Ambora `0.10.0`, commit `25ae39d` (`Merge pull request #81 from elettrico/feature/climate-duplication`).

## 2. Development Environment & Branch

- **Active Branch**: `dev/release-preparation` (branched from `50960cb` after Task 008-D runtime acceptance at `2b77f5e` and community review documentation at `50960cb`)
- **Toolchain**:
  - Node.js `22.23.5`
  - npm `10.9.9`
  - Electron `45.5.0` (exact pin; Chromium M156, embedded Node.js 24.x)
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
| **Packaged behaviour preservation**   | Superseded in Task 009-A: packaged builds now establish an independent `Ambora Personal` identity (`io.github.endimion75.ambora`, `0.10.0-personal.1`), isolate storage under `<appData>/ambora-personal` (`session-data` subfolder), disable automatic updates and publishing, and default to loopback-only networking (`127.0.0.1:3000–3009`).            | Eliminates every Windows installation, registry, shortcut, profile, cache, and upstream-updater collision with original Ambora while keeping the unauthenticated remote off the LAN until Task 009-B.                                                                                   |
| **Electron upgrade target**           | Upgraded to exact Electron `45.5.0` in Task 002-C2 (`44.11.6` remains the approved fallback only if a verified runtime compatibility blocker arises).                                                                                                                                                                                                       | Moves off EOL Electron 39 (`May 5, 2026`), resolves all 46 Electron + 2 `extract-zip` advisories (bringing `npm audit --omit=dev` to 0), and maximises active support runway (through `Apr 27, 2027`).                                                                                  |
| **Unused dependency removal**         | Remove dependencies confirmed unused across the entire repository rather than retaining them (`uuid` and `@types/uuid` removed in Task 002-B; `@electron-toolkit/preload` removed in Task 002-C1).                                                                                                                                                          | Reduces supply-chain and vulnerability surface without affecting runtime or upstream maintainability.                                                                                                                                                                                   |
| **Preload least-privilege & sandbox** | Removed unused `window.electron` exposure and non-context-isolated fallback; fail closed if `!process.contextIsolated`; replaced `node:crypto` with Web Crypto `randomUUID()` (+ `getRandomValues()` RFC 4122 v4 fallback); explicitly configured `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false` on main `BrowserWindow`.              | Eliminates unrestricted `ipcRenderer`, `process.env`, and `webFrame` exposure to the renderer (which loads external YouTube scripts), restores OS-level Chromium renderer sandboxing, and prepares preload for Electron 45's removal of Node shims.                                     |
| **Future WebSocket origin policy**    | Stage 3 WebSocket hardening will enforce explicit trusted `Origin` and `Host` validation, rejecting missing `Origin` headers by default unless a legitimate client requirement is identified.                                                                                                                                                               | Mitigates browser-based Cross-Site WebSocket Hijacking (CSWSH) without introducing complex authentication; `Origin` validation does not authenticate arbitrary (non-browser) clients.                                                                                                   |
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
4. **High-Priority Functionality Backlog — Portable Campaign Backup & Restoration (Including Local Audio Assets)**:
   - Confirmed against baseline `src/renderer/src/lib/campaignExport.ts` and `tests/unit/campaignExport.test.ts` that existing `.ambora` campaign export/import preserves campaign configuration (titles, playlists, settings) while intentionally excluding local audio files and machine-specific file paths.
   - Add a future portable campaign backup and restoration workflow capable of bundling and restoring local audio assets alongside campaign configuration (deferred from security maintenance; out of scope for Task 002-D2-B-R1).
5. **Maintenance Backlog (Separate from Task 001 / 001-B)**:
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

### Task 002-C2 — Electron Runtime Upgrade (`39.7.0 → 45.5.0`) (2026-11-30)

- **Scope**: Upgraded Electron from `39.7.0` to exact `45.5.0` (Chromium M156, embedded Node.js 24.x, supported through Apr 27, 2027) with zero application source-code changes; preserved all Task 001, 002-B, and 002-C1 safeguards (`sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, `backgroundThrottling: false`, and the 21-key scoped `window.api` bridge comprising 20 methods and 1 property `platform`).
- **Exact dependency changes (`package.json` & `package-lock.json`)**:
  - Direct: `electron` `"^39.2.6"` (`39.7.0`) → exact `"45.5.0"` (`45.5.0`). All other direct dependencies unchanged.
  - Changed transitive: `@electron/get` `2.0.3 → 5.1.0`.
  - Added transitives (6): `@electron-internal/extract-zip@1.0.10`, `@electron/get/node_modules/env-paths@3.0.0`, `@electron/get/node_modules/semver@7.8.6`, `@electron/get/node_modules/undici@7.30.2`, `electron/node_modules/@types/node@24.19.4`, `electron/node_modules/undici-types@7.24.6`.
  - Removed transitives (7): vulnerable `extract-zip@2.0.1` and its subtree (`yauzl@2.10.0`, `@types/yauzl@2.10.3`, `fd-slicer@1.1.0`, `pend@1.2.0`, `buffer-crc32@0.2.13`, `fs-extra@8.1.0`).
- **Compatibility assessment**:
  - Verified statically/via build: `electron@45.5.0` supports host Node `>=22.12.0` (`22.23.5` installed) and Windows 10 x64; nested `@types/node@24.19.4` inside `electron` caused zero conflicts with root `@types/node@22.19.13` (`npm run typecheck` passed cleanly); `electron-vite@5.0.0`, `vite@7.3.8`, `electron-builder@26.18.0` (`@electron/rebuild` verified `electronVersion=45.5.0`), and `electron-updater@6.8.11` are compatible; `out/preload/index.js` uses only `require("electron")` (compatible with Electron 45's native `EventEmitter` on `ipcRenderer` and removal of `events`/`timers`/`url`/`Buffer`/`setImmediate` shims).
  - Note on lazy binary download: Electron 42+ removed the npm `postinstall` binary download; `node_modules/electron/dist/electron.exe` is fetched lazily on first `npm run dev` launch (or via `npx install-electron`), requiring internet access on first run.
  - Note for Task 002-D: Electron 45 reports screen/window/tab capture to `session.setPermissionRequestHandler()` as `'display-capture'` instead of `'media'`; currently no permission handler is registered, so Windows `YouTubeAGC` is unaffected in 002-C2, but Task 002-D's permission handler must explicitly allow `'display-capture'` for Ambora's desktop origin on Windows.
- **Before-and-after audit results**:
  - `npm audit --omit=dev --json` (prod): **2 total** (0 Crit, 2 High, 0 Mod, 0 Low) → **0 total (0 Crit, 0 High, 0 Mod, 0 Low)** — all 46 Electron advisories and both `extract-zip` advisories resolved.
  - `npm audit --json` (full): **10 total** (1 Crit, 2 High, 7 Mod, 0 Low) → **8 total** (1 Crit, 0 High, 7 Mod, 0 Low).
- **Remaining vulnerabilities (dev/build only; zero shipped runtime impact)**:
  - `vitest@4.0.18` (1 Crit, 1 Mod via `@vitest/mocker`): dev-only headless test runner; deferred due to host `npm@10.9.9` Arborist `#loadPeerSet` bug.
  - `minimatch` `GHSA-g3hv-75wg-m249` + 5 propagated `electron-builder` packages (6 Mod): build/packaging-time only; no compatible upstream fix in `electron-builder@26.18.0`.
- **Automated verification (Task 002-C2)**:
  - `npm ci`: Pass (clean reinstall, 849 packages, `@electron/rebuild` verified `electronVersion=45.5.0 arch=x64`).
  - Installed `node_modules/electron`: Verified exact `45.5.0`.
  - `npm run test`: **33 files, 309 passed** (all Task 001 & 002-C1 tests pass).
  - `npm run typecheck`: **Pass (0 errors)** (`tsconfig.node.json` & `tsconfig.web.json`).
  - `npm run lint`: **Exit 0 — 0 errors**, 16,168 pre-existing Windows CRLF `prettier/prettier` warnings (**0 non-CRLF warnings**).
  - `npm run build`: **Pass** (`out/main/index.js` `58.08 kB`, `out/preload/index.js` `3.62 kB`, renderer clean; only pre-existing `youtube-api.ts` chunk warning).
  - Compiled bundles verified: `out/preload/index.js` (91 lines, `require("electron")` only, zero Node built-ins/shims, fail-closed `!process.contextIsolated`); `out/main/index.js` (`sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, `backgroundThrottling: false` at lines 1510–1513; Task 001 bootstrap order intact: `configureRuntimeProfile()` at 1731 → `app.exit(1)` at 1735 → `registerSchemesAsPrivileged` at 1738 → `whenReady` at 1753; lazy `getDataPaths()` at 361; guarded `isAutoUpdateSupported` at 1431–1456).
- **Known limitations & required manual runtime verification (Electron not launched during task)**:
  - Mocked unit tests do not establish live Electron 45 / Chromium M156 / embedded Node 24 runtime behaviour. Owner must verify first-launch lazy Electron binary download, isolated `ambora-dev` startup, DevTools security checks (21-key `window.api`, no `window.electron`), `local-audio://` Range streaming/seeking, drag-drop & file-picker (`webUtils.getPathForFile`), `Collect Media` (Web Crypto UUID + native `EventEmitter` progress/cleanup), YouTube IFrame playback/autoplay, Windows WASAPI loopback `YouTubeAGC`, desktop browser remote control, and zero writes to production profile.

### Task 002-C2-R2 — Secure Local Music CORS Compatibility Fix (2026-11-30)

- **Runtime symptoms (confirmed during Task 002-C2 manual testing)**:
  - Following the Electron `39.7.0 → 45.5.0` upgrade, local MP3 and WAV music tracks played silently while Chromium DevTools repeatedly logged `"MediaElementAudioSource outputs zeroes due to CORS access restrictions for <URL>"`.
  - Ambient layers, the soundboard, music playback timers, LUFS gain display, and YouTube playback + Windows loopback AGC all continued working; changing crossfade duration did not resolve the silence.
- **Root-cause analysis**:
  - **Confirmed cause**: `LocalPlayer` (`src/renderer/src/audio/LocalPlayer.ts`) created `new Audio()` without setting `crossOrigin = 'anonymous'` prior to assigning `local-audio://media/<token>` and routing the element through `AudioContext.createMediaElementSource()`. Because the desktop renderer origin (`http://127.0.0.1:5173` in dev or `http://localhost:<port>` in packaged mode) differs from `local-audio://media`, Chromium fetched the media in `no-cors` mode, tainted the media element, and zeroed `MediaElementAudioSourceNode` output. `AmbientEngine` and `SoundboardEngine` were unaffected because they load audio via `fetch()` (CORS mode by default) + `decodeAudioData()` + `AudioBufferSourceNode`.
  - **Unverified attribution**: While Electron 45 / Chromium M156 tightened or changed cross-origin custom-scheme media tainting behaviour relative to Electron 39.7.0, we did **not** bisect Electron/Chromium commits and therefore do not attribute this regression to a specific Electron security advisory (such as `GHSA-v3j7-r9gq-3gjw`).
- **Implementation changes** (Electron `45.5.0` preserved; zero dependency changes):
  - `src/renderer/src/audio/LocalPlayer.ts`: Set `this.audio.crossOrigin = 'anonymous'` in the constructor immediately after `new Audio()`, before any `src` assignment or `load()`.
  - `src/renderer/src/lib/utils.ts`: Set `audio.crossOrigin = 'anonymous'` in `getLocalFileDuration()` before assigning `audio.src = localAudioUrl(token)`.
  - `src/main/localAudioProtocol.ts` (new):
    - Added `resolveDesktopRendererTarget()` to derive the desktop renderer URL and exact trusted origin from the actual application-controlled configuration, validating that `ELECTRON_RENDERER_URL` in dev uses `http:` on a loopback host (`127.0.0.1`, `localhost`, `[::1]`) with no embedded credentials, or falling back to `http://localhost:<serverPort>/desktop/`.
    - Extracted `audioMimeForPath()` and implemented `createLocalAudioProtocolHandler()` with exact trusted-origin CORS validation, strict HTTP method restriction, and zero-read preflight/rejection guards.
  - `src/main/index.ts`:
    - Removed wildcard `'Access-Control-Allow-Origin': '*'` handler and inline `audioMimeForPath()`.
    - Derived `rendererTarget = resolveDesktopRendererTarget(...)` after `await startServer()`, registered `protocol.handle('local-audio', createLocalAudioProtocolHandler(...))` **before** `createWindow(rendererTarget.url)`, and passed `rendererTarget.url` directly to `win.loadURL()` so protocol trust and window loading share a single source of truth.
    - Updated the stale comment above `protocol.registerSchemesAsPrivileged` to reflect CORS-enabled media loading.
  - Tests:
    - Added `tests/unit/localAudioProtocol.test.ts` (13 tests covering loopback URL/origin validation, wildcard rejection, `403` before token/FS access on missing or untrusted `Origin`, `204` `OPTIONS` preflight without FS access, `405` disallowed methods without FS access, `200` MP3/WAV exact-origin headers, `206`/`416` Range streaming, `HEAD` without opening streams, `404` on unknown/missing/directory targets, zero-byte files, and MIME mapping).
    - Added `tests/unit/localAudioCors.test.ts` (2 tests verifying `crossOrigin = 'anonymous'` is set before `src` and `load()` in both `LocalPlayer` and `getLocalFileDuration()`).
    - Updated `tests/unit/startupBootstrap.test.ts` to verify `startServer` → `protocol.handle:local-audio` → `BrowserWindow:new` → `BrowserWindow:loadURL` ordering.
- **Security considerations**:
  - Preserves Electron `45.5.0`, `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, default `webSecurity: true`, and Task 001 fail-closed development profile isolation (`configureRuntimeProfile()` → `app.exit(1)`).
  - Never uses wildcard `Access-Control-Allow-Origin: *` and never reflects arbitrary incoming `Origin` headers; validates `request.headers.get('origin') === trustedOrigin` before token lookup or filesystem access, rejecting untrusted or missing origins with `403` (`Vary: Origin`, `Cache-Control: no-store`, no `Access-Control-Allow-Origin`).
  - Explicitly allows only `GET`, `HEAD`, and `OPTIONS`: `OPTIONS` preflight returns `204` without reading files, unsupported methods return `405` (`Allow: GET, HEAD, OPTIONS`) without reading files, and `HEAD` returns metadata headers without opening a read stream.
  - Preserves streaming, MIME types, Range `206`/`416` responses, seeking, error responses, and `Cache-Control: no-store`.
  - CORS origin validation is a browser-enforced origin boundary and does **not** serve as authentication or replace Ambora's opaque-token `audioPathRegistry` resource-access control.
- **Automated verification (Task 002-C2-R2)**:
  - `npm run test`: **35 files, 324 passed** (all 309 existing tests + 15 new regression/security tests).
  - `npm run typecheck`: **Pass (0 errors)** (`tsconfig.node.json` & `tsconfig.web.json`).
  - `npm run lint`: **Exit 0 — 0 errors**, **0 non-CRLF warnings** across the repository, and **0 total warnings** on `src/main/index.ts`, `src/main/localAudioProtocol.ts`, `tests/unit/localAudioProtocol.test.ts`, `tests/unit/localAudioCors.test.ts`, and `tests/unit/startupBootstrap.test.ts`.
  - `npm run build`: **Pass** (`out/main/index.js` `61.55 kB`, `out/preload/index.js` `3.62 kB`, renderer clean; only pre-existing `youtube-api.ts` chunk warning).
  - Compiled bundle & environment checks:
    - `node_modules/electron/package.json`: verified `45.5.0`; `package.json` and `package-lock.json` unchanged from Task 002-C2.
    - `out/main/index.js`: single `Access-Control-Allow-Origin: trustedOrigin` (line 1301, zero `*` wildcards), zero `AMBORA_DEV_PORT`, `sandbox: true` / `contextIsolation: true` / `nodeIntegration: false` / `backgroundThrottling: false` (lines 1661–1664), `startServer()` (1805) → `resolveDesktopRendererTarget()` (1806) → `protocol.handle("local-audio", ...)` (1811) → `createWindow(rendererTarget.url)` (1819), and Task 001 bootstrap intact (`configureRuntimeProfile()` at 1831 → `app.exit(1)` at 1835 → `registerSchemesAsPrivileged` at 1838 → `whenReady` at 1853).
    - `out/preload/index.js` (91 lines): unchanged (`require("electron")` only, zero Node built-ins/shims, 21-key `window.api`, fail-closed `!process.contextIsolated`).
- **Remaining runtime verification (pending owner acceptance — Electron not launched during task)**:
  - Verify audible local MP3 and WAV music playback, seeking (`206` Range), crossfading, LUFS normalisation, duration probing (`getLocalFileDuration`), ambient layers, soundboard, YouTube playback + Windows loopback AGC, DevTools console clean of CORS/zeroing warnings, and DevTools security checks under Electron `45.5.0` in the isolated `ambora-dev` profile.
  - Because missing `Origin` headers are strictly rejected (`403`) with no permissive fallback, if Chromium M156 ever omits `Origin` on any legitimate media or Range seek request, report that runtime observation rather than relaxing the origin check.

### Task 002-C2-R3 & R4 — Runtime Diagnostics and Trusted `request.initiatorOrigin` Validation (2026-11-30)

- **Confirmed runtime findings (Task 002-C2-R3 diagnostics)**:
  - Temporary redacted diagnostics (`[local-audio:diag]`, emitting no audio tokens, full URLs, or file paths) confirmed that all four legitimate local-audio requests under Electron `45.5.0` arrived with: `trustedOrigin: "http://127.0.0.1:5173"`, `receivedOrigin: null`, `referrerOrigin: "http://127.0.0.1:5173"`, `mode: "cors"`, `method: "GET"`, `hasRange: true`, `status: 403`, `rejectionReason: "missing-origin"`.
  - Requiring an HTTP `Origin` header on every `local-audio://` request is therefore incompatible with legitimate media requests in this runtime.
- **Verified Electron 45.5.0 API**:
  - Inspected installed `node_modules/electron/electron.d.ts` (lines 12287–12299, `electron@45.5.0`): `protocol.handle()` attaches browser-provided `request.initiatorOrigin` (`<origin>`, `'null'` for an opaque origin, or absent for browser-initiated requests), which unlike `request.referrer` is not controlled by the requesting page. Because Electron's `GlobalRequest` typedef aliases standard `Request` without declaring `initiatorOrigin`, `src/main/localAudioProtocol.ts` defines `LocalAudioProtocolRequest = Request & { initiatorOrigin?: string | null }`.
- **Revised validation design (Task 002-C2-R4)**:
  - `src/main/localAudioProtocol.ts`:
    - Uses `request.initiatorOrigin` as the primary, authoritative origin validation check against exact `trustedOrigin`, before any token lookup or filesystem access.
    - Rejects missing/empty/null initiators (`missing-initiator-origin`), opaque `'null'` initiators (`opaque-initiator-origin`), and untrusted initiators (`untrusted-initiator-origin`) with `403 Forbidden` (`Cache-Control: no-store`, `Vary: Origin`, no `Access-Control-Allow-Origin`).
    - When `request.initiatorOrigin === trustedOrigin`, allows an absent HTTP `Origin` header (as sent by Chromium's media pipeline) and allows a matching HTTP `Origin` header, while still rejecting any conflicting HTTP `Origin` header (`conflicting-origin-header`, including `'null'` or `''`) with `403` before token lookup or filesystem access.
    - Never reconstructs or derives trust from `Referer`, HTTP `Origin`, or renderer-supplied values.
    - Preserves `crossOrigin = 'anonymous'`, exact `Access-Control-Allow-Origin: <trustedOrigin>`, opaque-token `audioPathRegistry` validation, `GET`/`HEAD`/`OPTIONS` restrictions, Range `206`/`416` streaming, Electron `45.5.0`, sandboxing/context isolation/`webSecurity`, and Task 001 profile/loopback isolation.
    - Extended temporary `[local-audio:diag]` logging to include `initiatorOrigin` (kept until runtime acceptance succeeds).
  - `tests/unit/localAudioProtocol.test.ts`: Updated and expanded to 15 tests covering trusted initiator with no `Origin` header, trusted initiator with matching `Origin` header, trusted initiator with conflicting `Origin` header, untrusted initiator with trusted `Origin` header, missing/null/empty/opaque initiators, forged trusted `Referer`, pre-FS rejection (`resolveFilePath`/`statSync`/`createReadStream` uncalled), diagnostic `initiatorOrigin` + redaction checks, and existing Range/`HEAD`/`OPTIONS`/`405`/`404`/zero-byte/MIME behaviour.
- **Automated verification (Task 002-C2-R4)**:
  - `npm run test`: **35 files, 326 passed**.
  - `npm run typecheck`: **Pass (0 errors)** (`tsconfig.node.json` & `tsconfig.web.json`).
  - `npm run lint`: **Exit 0 — 0 errors**, **0 non-CRLF warnings** across the repository, and **0 total warnings** on `src/main/localAudioProtocol.ts` and `tests/unit/localAudioProtocol.test.ts`.
  - `npm run build`: **Pass** (`out/main/index.js` `64.01 kB`, `out/preload/index.js` `3.62 kB`, renderer clean).
- **Next step (owner runtime verification)**:
  - Restart Ambora (`npm run dev`), test music (MP3/WAV + crossfade + LUFS), ambient, and soundboard playback separately, confirm `[local-audio:diag]` reports `initiatorOrigin: "http://127.0.0.1:5173"` with `200`/`206` responses and clean DevTools console, then remove the temporary `[local-audio:diag]` logging once runtime acceptance passes.

### Task 002-C2-R5 — Final Diagnostic Cleanup & Runtime Acceptance (2026-11-30)

- **Review & runtime acceptance**:
  - Independent ChatGPT source-code review: **PASS**.
  - Owner successfully completed all focused runtime compatibility tests under Electron `45.5.0` (isolated `ambora-dev` profile), covering local MP3 and WAV music playback, ambient layers, soundboard, crossfading, LUFS normalisation, and local file import.
  - Manual seeking test is not required because no user-facing seeking control has been identified in Ambora; HTTP Range `206`/`416` streaming support remains preserved and covered by unit tests for Chromium's media demuxer.
- **Cleanup changes** (zero changes to origin validation, CORS responses, opaque-token access controls, streaming, playback, or dependencies):
  - `src/main/localAudioProtocol.ts`: Removed temporary `[local-audio:diag]` logging and diagnostic-only helpers (`extractOriginOnly()`, `logLocalAudioDiagnostic()`) while keeping identical `request.initiatorOrigin` + conflicting-`Origin`-header validation.
  - `tests/unit/localAudioProtocol.test.ts`: Removed the single diagnostic-only unit test while preserving all 14 functional and security tests.
  - `PROJECT_LOG.md`: Recorded runtime acceptance, updated Development Lesson 001 to reflect verified runtime `initiatorOrigin` support, corrected the future WebSocket origin policy wording (origin validation mitigates browser-based cross-site attacks and does not authenticate arbitrary clients), and clarified the absence of a user-facing seeking control.
- **Automated verification (Task 002-C2-R5)**:
  - `npm run test`: **35 files, 325 passed** (exact expected reduction of 1 diagnostic-only test from 326).
  - `npm run typecheck`: **Pass (0 errors)** (`tsconfig.node.json` & `tsconfig.web.json`).
  - `npm run lint`: **Exit 0 — 0 errors**, **0 non-CRLF warnings** repository-wide, and **0 total warnings** on `src/main/localAudioProtocol.ts` and `tests/unit/localAudioProtocol.test.ts`.
  - `npm run build`: **Pass** (`out/main/index.js` `61.79 kB`, `out/preload/index.js` `3.62 kB`, renderer clean; only the pre-existing `youtube-api.ts` chunk warning).
  - Compiled bundle verified: zero `[local-audio:diag]`, `logLocalAudioDiagnostic`, or `extractOriginOnly` references in `out/main/index.js`; single exact `Access-Control-Allow-Origin: trustedOrigin` header retained.
- **Remaining limitations**:
  - Packaged production build (`http://localhost:<port>/desktop/` origin) has not yet been smoke-tested on Electron `45.5.0`.
  - Physical iPhone remote testing remains deferred (loopback dev isolation and browser HTTPS-only protection).
  - OS-level Chromium sandbox enforcement and production read isolation have not been independently measured with external OS tooling.
  - Stage 3 hardening (WebSocket `Origin`/`Host` validation, `shell.openExternal` URL allowlist, IPC validation, and `'display-capture'`-aware permission handlers) remains pending.

### Task 002-D1-A & 002-D1-B — Navigation, Popup, Permission & Display-Media Hardening (2026-11-30)

- **Scope & decisions (following Task 002-D1-A investigation and Development Lesson 001)**:
  - **External URLs & popups (Option A)**: Confirmed zero external links (`<a href>`, `window.open`, `target="_blank"`) exist in Ambora's desktop renderer UI. Removed automatic `shell.openExternal(details.url)` invocation and the unused `shell` import from `src/main/index.ts`; `setWindowOpenHandler` now unconditionally returns `{ action: 'deny' }`.
  - **Navigation, redirects & webviews (`src/main/windowSecurity.ts` + `src/main/index.ts`)**:
    - Explicitly set `webviewTag: false` in `BrowserWindow` `webPreferences` and unconditionally block `will-attach-webview` (`event.preventDefault()`).
    - Restricted `will-navigate` and main-frame `will-redirect` (`details.isMainFrame === true`) to HTTP, exact authoritative `rendererTarget.origin`, and no embedded credentials, while preserving YouTube subframe redirects (`!details.isMainFrame`).
    - In packaged mode (`!is.dev`), restricted desktop document navigation strictly to `/desktop` and `/desktop/...` so the desktop window (carrying `window.api`) cannot navigate onto the phone remote served at `/` on the same origin.
    - Independently validated programmatic `win.loadURL()` targets via `assertAllowedProgrammaticLoadUrl()` because `will-navigate` does not fire for programmatic loads.
    - Established trusted desktop window identity (`mainWindow = win` and `setMainWindow(win)`) and attached all window guards **before** calling `win.loadURL(...)`, and cleared `mainWindow` on `closed`.
  - **Session permissions (`setPermissionCheckHandler` & `setPermissionRequestHandler`)**:
    - Registered both handlers on `session.defaultSession` before creating any `BrowserWindow`, defaulting to deny for all permissions and all origins.
    - Added a single scoped exception: Windows-only (`win32`) `'display-capture'` restricted to the current trusted desktop `WebContents`, `details.isMainFrame === true`, and exact `rendererTarget.origin` validated from each handler's documented fields (`requestingOrigin` / `securityOrigin` / `requestingUrl` / `embeddingOrigin`), rejecting missing, malformed, or conflicting fields without inferring frame trust from `webContents.getURL()`.
  - **Windows YouTube AGC (`setDisplayMediaRequestHandler`)**:
    - Hardened `setDisplayMediaRequestHandler` (registered on `win32` only) to require a live, non-detached requesting frame identical to `mainWindow.webContents.mainFrame`, exact `rendererTarget.origin` on both `request.securityOrigin` and live frame `origin`/`url`, and both `videoRequested === true` and `audioRequested === true` (matching `YouTubeAGC.ts`).
    - Preserved existing `{ video: sources[0], audio: 'loopback' }` capture configuration and intentionally did not add a `userGesture` requirement (`AudioEngine.ts` starts `YouTubeAGC` asynchronously after crossfade, auto-advance, and remote triggers).
    - Uses `callback(null)` for rejection, revalidates window/frame/origin after asynchronous `desktopCapturer.getSources()`, handles destroyed/navigated frames, empty sources, enumeration errors, and callback exceptions safely, and guarantees single callback invocation.
  - **Temporary runtime diagnostics (`[window-security:diag]`)**:
    - Added redacted diagnostic logging for `permission-check`, `permission-request`, and `display-media` decisions (handler type, permission, normalized origin-only fields, main-frame & trusted-window flags, media flags, `userGesture`, decision, and reason; never logging complete URLs, paths, tokens, media content, or campaign data). Kept strictly until owner runtime testing succeeds.
- **Verified facts vs. residual limitations & runtime assumptions**:
  - **Verified in `electron@45.5.0` typedefs**: `setPermissionRequestHandler` splits `'display-capture'` from `'media'` for both `getDisplayMedia()` and legacy `getUserMedia()` with `chromeMediaSource` constraints. Legacy `getUserMedia` with `chromeMediaSource` bypasses `setDisplayMediaRequestHandler` and relies on `setPermissionRequestHandler('display-capture')` — blocked for all subframes, foreign origins, and non-Windows platforms, with a residual limitation only for compromised JavaScript already executing inside the trusted Windows main frame.
  - **Explicit security boundary**: Main-frame origin validation protects against navigation/redirect escape and cross-origin iframes (e.g. YouTube embeds), but does **not** protect against compromised JavaScript executing within the trusted desktop origin itself (including third-party scripts loaded directly into the main document such as `https://www.youtube.com/iframe_api`).
  - **Runtime assumptions requiring targeted owner verification (Electron not launched during task)**:
    - Confirm via `[window-security:diag]` under live Electron `45.5.0` how `getDisplayMedia()` interacts with `setPermissionCheckHandler` / `setPermissionRequestHandler` (`'display-capture'`), exact origin serialization (`securityOrigin` / `requestingOrigin` / `requestingUrl`), and whether YouTube playback, YouTube AGC (including crossfade/auto-advance/remote triggers), or Vite HMR/DevTools triggers any additional permission checks (such as `mediaKeySystem`, `fullscreen`, `storage-access`, `loopback-network`, or `local-network-access`).
    - Confirm DevTools probes (`window.open('file:///C:/Windows/win.ini')`, `window.open('https://example.com')`, `window.location = 'https://example.com'`, file drop outside drop zones, `getUserMedia({ audio: true })`, `Notification.requestPermission()`) are cleanly denied with zero OS launches or window navigations.
    - Remove temporary `[window-security:diag]` logging after runtime acceptance passes.
  - IPC validation and WebSocket hardening remain deferred to their respective Stage 3 tasks.
- **Automated verification (Task 002-D1-B)**:
  - Added `tests/unit/windowSecurity.test.ts` (16 tests covering popup denial, navigation/programmatic load URL validation, packaged `/desktop` route enforcement, `will-attach-webview`, main-frame vs subframe `will-redirect`, default-deny permissions, trusted Windows `display-capture` exception, missing/foreign/subframe/conflicting origin rejection, pre/post-async display-media revalidation, failure/destroyed-frame/single-callback safety, and diagnostic redaction) and expanded `tests/unit/startupBootstrap.test.ts` (`webviewTag: false`, zero `shell.openExternal`, handler & trusted-window registration order before `loadURL`).
  - `npm run test`: **36 files, 341 passed** (+16 new tests).
  - `npm run typecheck`: **Pass (0 errors)** (`tsconfig.node.json` & `tsconfig.web.json`).
  - `npm run lint`: **Exit 0 — 0 errors**, **0 non-CRLF warnings** repository-wide, and **0 total warnings** on `src/main/index.ts`, `src/main/windowSecurity.ts`, `tests/unit/windowSecurity.test.ts`, and `tests/unit/startupBootstrap.test.ts`.
  - `npm run build`: **Pass** (`out/main/index.js` `75.25 kB`, `out/preload/index.js` `3.62 kB`, renderer clean; only the pre-existing `youtube-api.ts` chunk warning).
  - Compiled `out/main/index.js` verified: zero `openExternal` calls; `sandbox: true` & `webviewTag: false`; `assertAllowedProgrammaticLoadUrl`, `will-attach-webview`, `will-navigate`, `will-redirect`, `setPermissionCheckHandler`, `setPermissionRequestHandler`, `setDisplayMediaRequestHandler` wired; Task 001 fail-closed bootstrap (`configureRuntimeProfile()` → `registerSchemesAsPrivileged` → `whenReady`) intact.

### Task 002-D1-C — Final Cleanup & Runtime Acceptance (2026-11-30)

- **Independent review & owner runtime acceptance**:
  - Independent ChatGPT source-code review: **PASS WITH MINOR CORRECTIONS** (all resolved below).
  - Owner runtime compatibility and security testing on Electron `45.5.0` (isolated `ambora-dev` profile): **PASS**:
    - Local music (MP3/WAV), ambient layers, and soundboard playback succeeded.
    - YouTube playback, crossfading, auto-advance, and desktop browser remote operation succeeded.
    - Windows YouTube AGC succeeded, including an observed live display-media request with `userGesture: false`.
    - Diagnostics observed **five allowed `display-capture` permission requests** and **five allowed `display-media` requests** from the trusted desktop main frame.
    - Diagnostics observed denied `media`, `background-sync`, and `speaker-selection` permission checks with zero observed functional disruption.
    - DevTools operation, popup denial (`window.open` without OS launches), microphone denial (`getUserMedia`), notification denial (`Notification.requestPermission`), and external main-frame navigation restriction tests all passed.
- **Minor review corrections & diagnostic cleanup**:
  - `src/main/windowSecurity.ts`:
    - Guarded `createPermissionCheckHandler()` and `createPermissionRequestHandler()` defensively against absent (`undefined`/`null`) `details`, returning denial rather than throwing, while preserving optional Electron metadata handling.
    - Required valid live `mainFrame.origin` and `mainFrame.url` during `createDisplayMediaRequestHandler()` validation both before and after asynchronous `desktopCapturer.getSources()`.
    - Wrapped `getTrustedDesktopWebContents()` and display-media validation in `try/catch` so unexpected Electron destroyed-object/frame-validation exceptions fail closed via `respondOnce(null)` without unhandled promise rejections or duplicate callback invocations.
    - Removed temporary `[window-security:diag]` logging and diagnostic-only helpers/types (`DiagnosticHandlerType`, `SecurityDiagnosticRecord`, `normalizeOriginForDiagnostic`, `logSecurityDiagnostic`) while retaining operational error/warning logging.
  - `tests/unit/windowSecurity.test.ts` (18 tests): Removed the diagnostic-redaction-only test and unused diagnostic spies; added focused regression tests for absent permission `details`, missing live frame `origin`/`url` before and after async `getSources()`, and unexpected frame-validation exceptions without unhandled rejections or duplicate callbacks.
  - `tests/unit/startupBootstrap.test.ts`: Added Windows `session.setDisplayMediaRequestHandler` registration ordering assertion (after `startServer` and before `BrowserWindow:new`).
- **Automated verification (Task 002-D1-C)**:
  - `npm run test`: **36 files, 343 passed** (18 in `windowSecurity.test.ts`, 4 in `startupBootstrap.test.ts`).
  - `npm run typecheck`: **Pass (0 errors)** (`tsconfig.node.json` & `tsconfig.web.json`).
  - `npm run lint`: **Exit 0 — 0 errors**, **0 non-CRLF warnings** repository-wide, and **0 total warnings** on `src/main/index.ts`, `src/main/windowSecurity.ts`, `tests/unit/windowSecurity.test.ts`, and `tests/unit/startupBootstrap.test.ts`.
  - `npm run build`: **Pass** (`out/main/index.js` `70.53 kB`, `out/preload/index.js` `3.62 kB`, renderer clean; only the pre-existing `youtube-api.ts` chunk warning).
  - Compiled bundle verification: Confirmed zero occurrences of `window-security:diag`, `local-audio:diag`, `logSecurityDiagnostic`, `normalizeOriginForDiagnostic`, or `openExternal` across `out/main/index.js` and `out/preload/index.js`.
- **Remaining limitations**:
  - **Trusted-renderer compromise**: Main-frame origin validation does not protect against compromised JavaScript executing within the trusted desktop origin (including third-party scripts loaded directly into the main document such as `https://www.youtube.com/iframe_api`).
  - **Legacy capture APIs**: Legacy `getUserMedia` with `chromeMediaSource` constraints bypasses `setDisplayMediaRequestHandler` and is governed by `setPermissionRequestHandler('display-capture')` — blocked for subframes, foreign origins, and non-Windows platforms, with residual exposure only if JavaScript inside the trusted Windows main frame is compromised.
  - **Packaged runtime testing**: Packaged production builds (`http://localhost:<port>/desktop/` origin and `/desktop` route restriction) have not yet been smoke-tested on Electron `45.5.0`.
  - **Untested live negative capture scenarios**: Negative display-media scenarios (such as a live cross-origin iframe `getDisplayMedia()` attempt, mid-enumeration frame destruction/navigation, or empty/failing `desktopCapturer.getSources()`) are verified via unit tests but have not been exercised in the live Electron runtime.
  - **Pending Stage 3 tasks**: IPC validation and WebSocket hardening remain deferred to their respective tasks.

### Task 002-D2-A & 002-D2-B — IPC Sender Validation & Local Audio / FFmpeg Hardening (2026-11-30)

- **Scope & decisions (following Task 002-D2-A investigation and Development Lesson 001)**:
  - **IPC sender validation (`src/main/windowSecurity.ts`, `src/main/index.ts`, `src/main/autoUpdate.ts`)**:
    - Protected all **16** `ipcMain` channels (11 `handle`, 5 `on`, including `update:get-status` and `update:install` in `autoUpdate.ts`) using `createTrustedIpcEventGuard()`, `registerGuardedIpcHandle()`, and `registerGuardedIpcOn()`, reusing `windowSecurity.ts`'s `getTrustedDesktopWebContents()`, `getValidatedTrustedMainFrame()`, `parseStrictHttpOrigin()`, and `isAllowedDesktopNavigationUrl()` with zero duplicated origin/route logic.
    - Requires the current trusted desktop `WebContents`, a live non-detached `event.senderFrame` identical to the desktop main frame, exact trusted origin, and packaged `/desktop` route compliance; fails closed on any Electron object-access exception. Unauthorized `invoke` calls reject safely; unauthorized `send` events are ignored without side effects; `initAutoUpdate()` defaults its IPC guard to fail-closed (`() => false`).
  - **Shared local audio path & MIME source of truth (`src/main/localAudioPath.ts`, `src/main/localAudioProtocol.ts`)**:
    - Consolidated supported audio extensions (`.mp3`, `.wav`, `.ogg`, `.oga`, `.opus`, `.flac`, `.m4a`, `.aac`, `.mp4`, `.webm`) and MIME mappings into `SUPPORTED_AUDIO_MIME_BY_EXTENSION` / `SUPPORTED_AUDIO_EXTENSIONS` / `audioMimeForPath()` (re-exported by `localAudioProtocol.ts`).
    - Added platform-aware `validateLocalAudioPath()` applied to `audio:register-path`, `audio:probe-file`, and `audio:get-lufs` before any filesystem access or FFmpeg spawn: preserves ordinary internal/external/mapped drive paths, spaces, Unicode filenames, case-insensitive extensions, user-managed links, and graceful missing-file handling for disconnected drives; rejects non-strings, empty/relative paths, NUL/control chars, FFmpeg protocol URIs, direct UNC network paths (`\\host\share`, `//host/share`), Windows device namespaces (`\\.\`, `\\?\`), Windows reserved device names (`CON`, `PRN`, `AUX`, `NUL`, `COM1–9`, `LPT1–9`), NTFS Alternate Data Stream (`:`) syntax, trailing dots/spaces on Windows, and unsupported extensions.
    - `audio:register-path` validates without requiring file existence at registration time and stores normalized canonical paths; `localAudioProtocol.ts`, `audioProbe.ts`, and `lufsCache.ts` all enforce regular-file (`isFile()`) checks before serving, fingerprinting, or analysing.
  - **FFmpeg security & resource bounds (`src/main/ffmpegPaths.ts`, `src/main/audioProbe.ts`, `src/main/lufsAnalyze.ts`, `src/main/lufsCache.ts`)**:
    - **Verified FFmpeg binary**: Inspected installed `node_modules/ffmpeg-static/ffmpeg.exe` (`6.1.1-essentials_build-www.gyan.dev`), confirmed default support for network/indirect input protocols (`http`, `https`, `ftp`, `hls`, `concat`, `crypto`, `pipe`, `subfile`, etc.) and verified empirically against temporary synthetic fixtures across all 10 supported audio extensions (plus MP3 with attached JPEG cover art) that `-protocol_whitelist file` and `-format_whitelist mp3,wav,ogg,flac,mov,aac,matroska` pass both probe and `ebur128` LUFS analysis while blocking disguised HLS `.m3u8` playlists, disguised `ffconcat` scripts, and direct `http://` URLs.
    - Enforced fixed subprocess args with no shell execution (`stdio: ['ignore', 'ignore', 'pipe']`), regular-file `stat().isFile()` checks before spawning, reliable `SIGTERM` → `SIGKILL` (2s escalation) cleanup, and justified RPG-workload limits:
      - `audioProbe.ts`: 15s header-probe timeout, max 4 concurrent probes, max 256 pending queue items (accommodating bulk RPG folder imports), 256 KiB head stderr cap.
      - `lufsAnalyze.ts`: single-worker concurrency preserved, 90s timeout (generous for 180s high-bitrate FLAC/WAV on slow external drives), max 16 pending items, 1 MiB **rolling-tail** stderr cap (bounds memory while preserving the trailing `ebur128` `Summary:` block).
    - `lufsCache.ts` validates paths and `isFile()` before fingerprinting/analysis and only caches finite `ok: true` results (never caching timeouts, rejected jobs, cancelled work, or malformed output).
    - Fixed `ffmpegPaths.ts` to guard `process.resourcesPath` when absent in non-Electron Node/Vitest environments.
  - **Renderer caller resilience**: Guarded `getLocalFileDuration()` (`src/renderer/src/lib/utils.ts`) and `probeLocalTrack()` (`src/renderer/src/audio/probeTrack.ts`) against rejected IPC promises so one rejected path never aborts multi-file imports or produces unhandled exceptions.
- **Automated verification (Task 002-D2-B)**:
  - Added `tests/unit/ipcSecurity.test.ts` (11 tests covering IPC sender/frame guards, Windows & POSIX path validation, FFmpeg args/bounds/timeouts/queue/cancellation, real installed `ffmpeg-static` binary tests on temporary synthetic fixtures + disguised playlists, and renderer caller resilience), expanded `tests/unit/autoUpdate.test.ts` (+1 unauthorized-sender test), `tests/unit/lufsCacheService.test.ts` (+2 unsafe-path/non-file/non-cached-failure tests), and `tests/unit/startupBootstrap.test.ts` (all 14 main IPC channels guarded + `initAutoUpdate` guard injection).
  - `npm run test`: **37 files, 357 passed** (including real `ffmpeg-static` fixture verification).
  - `npm run typecheck`: **Pass (0 errors)** (`tsconfig.node.json` & `tsconfig.web.json`).
  - `npm run lint`: **Exit 0 — 0 errors**, **0 non-CRLF warnings** repository-wide, and **0 total warnings** on all 13 touched main and test files.
  - `npm run build`: **Pass** (`out/main/index.js` `83.28 kB`, `out/preload/index.js` `3.62 kB`, renderer clean; only the pre-existing `youtube-api.ts` chunk warning).
  - Compiled `out/main/index.js` verified: contains `createTrustedIpcEventGuard`, `validateLocalAudioPath`, `-protocol_whitelist`, `-format_whitelist`; zero `openExternal` or temporary diagnostic strings.
- **Residual limitations & deferred scope**:
  - **Extension validation boundary**: Extension checks prevent accidental/abusive exposure of non-audio files but do **not** establish file-content authenticity or user authorisation.
  - **Mapped drives & filesystem links**: Mapped drive letters (e.g. `Z:\`) and user-created symlinks/junctions may still resolve to network-backed storage at the OS layer; direct UNC shares (`\\server\share`) are rejected by default (users on NAS storage can map a drive letter).
  - **Trusted-renderer compromise**: IPC sender validation stops untrusted frames/secondary windows, not compromised JavaScript executing inside the trusted desktop main frame.
  - **Deferred to Task 002-D2-C**: Argument/resource validation for campaign persistence (`data:save-campaigns`), campaign import/export, `Collect Media` source/destination checks, YouTube oEmbed metadata (`youtube:get-title`), and remote state IPC (`remote:state-update`, `remote:full-state`).
  - **Owner runtime verification needed**: Test local MP3/WAV/OGG/FLAC import (drag-drop & picker), playback, ambient, soundboard, LUFS analysis + rapid track-switch cancellation, `Collect Media`, campaign export/import, YouTube playback + AGC, desktop browser remote sync, and DevTools negative probes (`registerAudioPath('C:\\Windows\\win.ini')`, `probeAudioFile('https://example.com/a.mp3')`, `probeAudioFile('\\\\evil\\share\\a.mp3')`).

### Task 002-D2-B-R1 — Independent Review Corrections & Runtime Acceptance (2026-11-30)

- **Owner runtime acceptance (PASSED)**:
  - All **10 functional runtime checks** passed in the isolated development profile, including local audio import, playback, ambient, soundboard, LUFS analysis and cancellation, YouTube playback and AGC, desktop browser remote sync, campaign export/import, and **`Collect Media`** (successfully copied **32 files / ~55 MB**).
  - All **3 negative security probes** were rejected as expected: unsupported file extension, remote URL, and relative path.
  - **Campaign export/import baseline verification**: Verified against baseline `src/renderer/src/lib/campaignExport.ts` and `tests/unit/campaignExport.test.ts` that `.ambora` export/import intentionally preserves campaign configuration while excluding local audio files and machine-specific paths; recorded a **high-priority functionality backlog item** (Outstanding Tasks item 4) for portable campaign backup and restoration including local audio assets.
- **Independent ChatGPT source-code review corrections implemented**:
  1. **Subprocess lifecycle robustness (`src/main/audioProbe.ts`, `src/main/lufsAnalyze.ts`)**:
     - Distinguished confirmed spawn failures (`!spawned` before `'spawn'` / numeric `child.pid`) from post-spawn `'error'` events and kill failures; stopped treating arbitrary child-process `'error'` events as proof of process termination.
     - Preserved `SIGTERM` → 2s `SIGKILL` termination escalation and added a bounded termination confirmation deadline (`2s` after `SIGKILL`) so callers never wait indefinitely and never experience duplicate settlement.
     - Kept occupied subprocess capacity (`activeProbes` in `audioProbe.ts`, single worker `active` in `lufsAnalyze.ts`) held until `'close'` confirms process termination (or confirmed spawn failure), preventing unbounded replacement subprocesses when termination cannot be confirmed.
     - Guarded signal delivery (`safeSignalChild` / `safeSignalJobChild`) so already-exited/closed children are never signalled.
  2. **Complete LUFS resource bounds (`src/main/lufsCache.ts`)**:
     - Applied bounded admission (`MAX_INFLIGHT_LUFS_REQUESTS = 17`: 1 active + 16 pending) across the **entire** `getLufs()` request lifecycle, including pre-FFmpeg `stat()` and fingerprinting.
     - Added strict `requestId` validation (`validateLufsRequestId`: non-empty string, max 128 chars, no ASCII control characters `\x00–\x1f`) and rejected duplicate active `requestId`s safely without disturbing the existing in-flight request.
     - Ensured admission slots and request tracking are released cleanly on completion, rejection, and cancellation; documented that JavaScript timeouts/cancellations cannot forcibly cancel an in-flight OS/libuv filesystem syscall on disconnected or unresponsive mapped drives (holding the admission slot until I/O settles bounds threadpool exposure without claiming OS-level cancellation).
  3. **Complete Windows filename validation (`src/main/localAudioPath.ts`)**:
     - Extended `WINDOWS_RESERVED_DEVICE_RE` to include `COM0`/`LPT0` and superscript digits (`COM¹`/`COM²`/`COM³`, `LPT¹`/`LPT²`/`LPT³`) per Microsoft's documented Windows file-naming rules.
     - Rejected prohibited Windows filename characters (`< > : " | ? *`) and trailing dots or spaces across **all** path components (both directory segments and the final filename), while preserving Unicode names, internal spaces, ordinary absolute paths, and all 10 supported audio extensions.
  4. **Test fixture subprocess timeout (`tests/unit/ipcSecurity.test.ts`)**:
     - Added an explicit `15_000 ms` subprocess timeout to synchronous FFmpeg fixture generation (`execFileSync`) while retaining FFmpeg protocol (`file`) and format (`mp3,wav,ogg,flac,mov,aac,matroska`) whitelists and justified RPG-workload limits.
- **Automated verification (Task 002-D2-B-R1)**:
  - Expanded `tests/unit/ipcSecurity.test.ts` (12 tests: Windows reserved superscripts/zero-indexed COM/LPT, prohibited chars, trailing dots/spaces in directory components, spawn failure vs post-spawn kill/error, unconfirmed termination holding capacity until delayed `'close'`, never signalling exited children, `15s` fixture timeout) and `tests/unit/lufsCacheService.test.ts` (11 tests: malformed/overlong/control-char/duplicate active `requestId` rejection, full-lifecycle pre-FFmpeg admission bounds and slot recovery).
  - `npm run test`: **37 files, 360 passed** (including real `ffmpeg-static` `6.1.1` synthetic fixture tests).
  - `npm run typecheck`: **Pass (0 errors)** (`tsconfig.node.json` & `tsconfig.web.json`).
  - `npm run lint`: **Exit 0 — 0 errors**, **0 non-CRLF warnings** repository-wide, and **0 total warnings** on all 6 R1-modified files.
  - `npm run build`: **Pass** (`out/main/index.js` `89.76 kB`, `out/preload/index.js` `3.62 kB`, renderer clean; only the pre-existing `youtube-api.ts` chunk warning).
- **Remaining limitations**:
  - **OS-level filesystem I/O cancellation**: Neither Node.js/libuv nor JavaScript timeouts can forcibly interrupt a blocked `stat()` or file read on a disconnected or unresponsive mapped network drive; bounded admission caps concurrent exposure until the OS syscall eventually settles.
  - **Unconfirmed subprocess termination**: If an OS refuses or delays child-process termination after `SIGKILL`, the caller fails safely at the confirmation deadline while the subprocess slot remains occupied until `'close'` arrives (preventing zombie accumulation at the cost of reduced capacity until OS cleanup).
  - **Extension validation & mapped drives**: Extension validation does not verify file-content authenticity or user authorisation, and mapped drive letters or symlinks may still resolve to network-backed storage at the OS layer.
  - **Trusted-renderer compromise & deferred items**: IPC sender validation does not defend against compromised code inside the trusted desktop main frame; campaign persistence/import-export/`Collect Media`/YouTube oEmbed/remote IPC argument validation remains deferred to Task 002-D2-C, and WebSocket `Origin` validation remains tracked separately.

### Task 002-D2-C — Campaign Integrity & Remaining IPC Argument Validation (2026-11-30)

- **Scope & implementation decisions (following Development Lesson 001)**:
  1. **Campaign persistence (`src/main/campaignValidation.ts`, `src/main/data.ts`, `src/preload/index.ts`, `src/preload/index.d.ts`, `src/renderer/src/store/campaignStore.ts`, `src/shared/types.ts`)**:
     - Added strict main-process persistence validation (`validateCampaignsForPersistence()`) checking array root, plain JSON-serializable structures (rejecting circular references, `BigInt`, functions, symbols, sparse arrays, non-finite numbers, and excessive nesting depth), required fields, and bounded payload size before modifying `campaigns.json`, `campaigns.json.tmp`, or `campaigns.json.bak`.
     - **Justified limits** (validated against synthetic RPG libraries): `16 MiB` UTF-8 serialized JSON, max `200` campaigns, `200` climates/campaign, `2,000` tracks/climate, `64` ambient layers/climate, `1,000` clips/layer, `500` soundboard items/campaign, and `50,000` total media entries (a representative 10-campaign × 20-climate × 50-track + 12,000-clip + 1,000-soundboard library is ~5.6 MiB, giving ~3× headroom).
     - Preserved backwards compatibility with empty `[]` lists, older campaigns omitting optional fields (`description`, `soundboard`, `ambientLayers`, `remoteLabel`, `pitchVariation`, `createdAt`/`updatedAt`), and imported missing-media placeholders (`localFilePath: ''` or omitted), without silently discarding or rewriting valid campaign data.
     - Snapshotted validated serialized JSON prior to debouncing; rejected saves return `{ ok: false, error }` immediately without touching `campaigns.json`, `.bak`, or an existing valid pending save.
     - Switched `data:save-campaigns` from fire-and-forget `ipcMain.on` to guarded `ipcMain.handle` returning `Promise<SaveCampaignsResult>` (preserving the exact 21-key `window.api` preload surface) and surfaced persistence errors via `toast.error` in `campaignStore.ts` so validation or disk write failures (`ENOSPC`, `EACCES`, etc.) are never silently presented as successful persistence.
  2. **Campaign import & export (`src/main/campaignImportExport.ts`, `src/main/index.ts`, `src/renderer/src/lib/campaignExport.ts`)**:
     - Export (`campaign:export`): validates JSON structure, Ambora envelope version (`1..AMBORA_FILE_VERSION`), campaign name, and `8 MiB` UTF-8 size limit; sanitizes `suggestedName` via `sanitizeExportFilename()` into a safe `.ambora` basename (stripping path separators, traversal dots, control/prohibited Windows characters, and reserved Windows device names including `COM0`/`LPT0` and superscript `COM¹²³`/`LPT¹²³`) while preserving the user's ability to choose any destination in the OS save dialog.
     - Import (`campaign:import`): reads user-selected files via `readBoundedImportFile()` using `openSync` + `fstatSync` + chunked bounded `readSync`, rejecting non-regular files and files exceeding `8 MiB` before loading into memory.
     - Hardened `deserializeCampaignFromImport()` against `null`/primitive/non-object nested entries in `climates`, `tracks`, `ambientLayers`, `clips`, and `soundboard`, non-array list properties, invalid/zero/negative/non-integer/future versions, non-finite numeric fields, and oversized counts — failing gracefully without throwing or corrupting existing campaigns while preserving historical v1–v5 compatibility, intentional local-path exclusion, and exact warning text.
  3. **Collect Media filesystem safety (`src/main/collectCampaignMedia.ts`, `src/main/index.ts`)**:
     - Validated `requestId` (`validateCollectRequestId`), full campaign structure (`validateSingleCampaign`), and `campaign.id` (`validateManagedCampaignId`: rejects traversal, separators, prohibited Windows chars, NTFS ADS `:`, trailing dots/spaces, and reserved Windows device names including superscript forms).
     - Reused `validateLocalAudioPath()` for all non-empty source paths (reporting rejected or missing sources individually via `result.failures` without aborting valid files), while keeping `stat()` on external sources so legitimate external libraries and user-managed source links continue working.
     - Hardened managed destination directories (`<userData>/ambora-data/campaigns/<id>/media/<type>`) via `verifyManagedDirectoryChain()` walking one segment at a time with both lexical containment and `lstat()` + `realpath()` verification (rejecting symlinks, Windows directory junctions, non-directories, and resolved escapes).
     - Hardened already-managed file reuse (`verifyAlreadyManagedFile`) to walk intermediate segments and files with `lstat()` + `realpath()`, rejecting planted symlinks/junctions inside `media/` rather than trusting/skipping them.
     - Switched `availableDestination()` from `stat()` to `lstat()` (preventing broken-symlink collisions), switched exclusive writes to `open(O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW)` with `realpath()` confirmation and `EEXIST`/`ELOOP` retry (fixing a pre-existing bug where an `EEXIST` failure could delete a pre-existing destination file), and added per-campaign overlap locking + `MAX_CONCURRENT_COLLECTS = 4`. Original source files are never moved or deleted.
  4. **YouTube metadata retrieval (`src/shared/youtubeUrl.ts`, `src/main/youtubeMetadata.ts`, `src/renderer/src/components/AddTrackDialog.tsx`, `src/main/index.ts`)**:
     - Created shared strict `parseYouTubeVideoId()` reused by both `AddTrackDialog.tsx` and main process: validates string type, length (`<= 2048`), HTTP/HTTPS scheme, exact host allowlist (`youtube.com`, `www.youtube.com`, `m.youtube.com`, `music.youtube.com`, `youtu.be`), rejects embedded credentials, custom ports, spoofed domains, and conflicting `v` query params, and extracts an exact 11-character video ID.
     - `fetchYouTubeTitle()` returns `null` immediately for invalid inputs without issuing any network call; for valid IDs, constructs canonical `https://www.youtube.com/oembed?url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3D<id>&format=json`, enforces `5s` timeout via `AbortController`, sets `redirect: 'error'` and `bypassCustomProtocolHandlers: true`, enforces a `64 KiB` streaming response cap, validates returned JSON and title (`<= 500` chars, no control chars), and preserves the `string | null` contract.
  5. **Remote state IPC (`src/shared/remoteStateValidation.ts`, `src/main/server.ts`, `src/main/index.ts`)**:
     - Validated `remote:state-update` and `remote:full-state` (including strict boolean validation of `broadcast`) against their shared DTO contracts (`RemoteStateMessage`, `RemoteFullState`, `PlaybackState`, `RemoteCampaign`, `RemoteSoundboardActivity`), projecting clean DTOs (stripping any unexpected fields such as `localFilePath`), rejecting non-serializable/malformed/prototype-key/oversized (`> 4 MiB`) payloads, and guarding serialization + `ws.send()` in `try/catch` so failures cannot crash the main process or corrupt previously cached `RemoteFullState`.
- **Automated verification (Task 002-D2-C)**:
  - Added `tests/unit/campaignAndIpcIntegrity.test.ts` (17 tests covering all 5 areas, including real temporary-filesystem primary/backup preservation, bounded import reads, deterministic `CollectMediaFsOps` symlink/junction/realpath-escape/`EEXIST`-race tests plus host-conditional real OS junction tests, YouTube URL/timeout/redirect/oversize checks, and remote state validation/cache integrity), and updated `tests/unit/preloadBridge.test.ts` and `tests/unit/startupBootstrap.test.ts` for `data:save-campaigns` moving to `ipcMain.handle`.
  - `npm run test`: **38 files, 377 passed** (including real `ffmpeg-static` `6.1.1` synthetic fixture tests).
  - `npm run typecheck`: **Pass (0 errors)** (`tsconfig.node.json` & `tsconfig.web.json`).
  - `npm run lint`: **Exit 0 — 0 errors**, **0 non-CRLF warnings** repository-wide, and **0 total warnings** on all new/LF touched files.
  - `npm run build`: **Pass** (`out/main/index.js` `140.13 kB`, `out/preload/index.js` `3.61 kB`, renderer clean; only the pre-existing `youtube-api.ts` chunk warning).
- **Remaining limitations & deferred work**:
  - **Collect Media filesystem race (TOCTOU)**: Per-segment `lstat()` + `realpath()` verification and `O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW` greatly reduce symlink/junction attacks, but Node.js userland on Windows cannot perform kernel-atomic directory-handle resolution (`openat2`/`RESOLVE_NO_SYMLINKS`); a local attacker with write access to `<userData>` who races between directory verification and file creation remains an OS-level residual limitation.
  - **Windows junction test execution in sandbox**: The automated sandbox environment denies `FSCTL_SET_REPARSE_POINT` (`EPERM`), so the deterministic `CollectMediaFsOps` junction/symlink/escape tests always verify those branches, while the live OS junction sub-check runs automatically when `npm test` is executed outside the sandbox on Windows (or on POSIX).
  - **Deferred to Task 002-D3**: WebSocket authentication, `Origin`/`Host` validation, and HTTP server hardening remain deferred to Task 002-D3.
  - **Deferred high-priority functionality backlog**: Portable campaign backup/restoration including local audio assets remains separate; `.ambora` export/import intentionally preserves its config-only behaviour.
  - **Owner runtime verification required**: Test normal campaign create/edit/delete + restart persistence, `.ambora` export/import (including a malformed `.ambora` file), `Collect Media` with valid + missing/unsupported sources (and real Windows junction verification via local `npm test`), YouTube track title lookup with valid and invalid/spoofed URLs, and desktop browser remote state sync.

### Task 002-D2-C-R1 — Independent Review Corrections & Runtime Acceptance (2026-11-30)

- **Owner runtime acceptance (PASSED)**:
  - All **8 owner functional checks** passed in the isolated development profile, covering campaign create/edit/delete and restart persistence, `.ambora` campaign export and import, `Collect Media`, YouTube track title lookup, and desktop browser remote sync.
  - All negative runtime security checks passed: invalid campaign saves, invalid/spoofed YouTube URLs, and malformed `.ambora` imports were cleanly rejected without corrupting existing campaign data.
  - **`Collect Media` runtime observation**: Reported **3 copied files totalling approximately 6 MB** (owner runtime summary; copied file byte contents were not independently verified here).
- **Independent ChatGPT source-code review corrections implemented**:
  1. **Consistent campaign validation across import, export & persistence (`src/shared/campaignValidation.ts`, `src/main/campaignValidation.ts`, `src/main/campaignImportExport.ts`, `src/renderer/src/lib/campaignExport.ts`, `src/renderer/src/store/campaignStore.ts`, `src/renderer/src/components/Sidebar.tsx`)**:
     - Promoted campaign validation rules and `CAMPAIGN_LIMITS` into shared `src/shared/campaignValidation.ts` (using `TextEncoder` so main and renderer enforce identical UTF-8 byte and structural limits; `src/main/campaignValidation.ts` re-exports it).
     - Enforced persistence string-length limits (`name <= 512`, `description <= 10,000`, `color`/`icon`/`youtubeVideoId` `<= 128`, `youtubeUrl` `<= 4096`) and a final `validateSingleCampaign()` check inside `deserializeCampaignFromImport()` without silently truncating or discarding user data, while preserving historical v1–v5 formats, migration defaults, and missing-media placeholders.
     - Enforced aggregate library persistence limits (`validateCampaignImportAgainstLibrary()` / `validateCampaignsForPersistence([...existingCampaigns, imported])`) in both `Sidebar.tsx` (at import file load and confirm) and `campaignStore.importCampaign()` before inserting into store state, so accepted imports cannot fail persistence validation.
     - Hardened `validateCampaignExportPayload()` in `src/main/campaignImportExport.ts` to validate nested `climates`, `tracks`, `ambientLayers`, `clips`, and `soundboard` structures (rejecting `null`/non-object entries, invalid lists, invalid enums/types, overlong fields, and excessive counts) before displaying the OS save dialog.
  2. **Incremental validation budgets & persistence reliability (`src/shared/campaignValidation.ts`, `src/main/data.ts`, `src/main/index.ts`)**:
     - Added incremental `ValidationBudget` tracking (`maxKeysPerObject = 64`, `maxVisitedNodes = 600,000`, running `estimatedBytes <= maxBytes`) inside `assertJsonSerializable()` for `validateCampaignsForPersistence()`, `validateSingleCampaign()`, and `validateCampaignExportPayload()`, failing fast on key floods or giant unknown fields before full traversal or `JSON.stringify()` while preserving benign optional/historical fields.
     - Added `SAVE_MAX_WAIT_MS = 2_000` (preventing continuous editing from starving the `500 ms` trailing debounce indefinitely while preserving normal debounce for ordinary edits) and `MAX_PENDING_SAVE_WAITERS = 64` (flushing the latest valid snapshot immediately when reached so pending save acknowledgements stay bounded).
     - **Coalesced save acknowledgement semantics**: Multiple valid `saveCampaigns()` calls within a debounce batch coalesce into one atomic write of the **latest** valid snapshot, and all coalesced callers' promises settle together with that write's true disk outcome (`{ ok: true }` only after atomic rename onto `campaigns.json`, or `{ ok: false, error }` on disk failure). Invalid calls reject immediately with `{ ok: false, error }` without joining the batch or disturbing pending valid data.
     - Updated `app.on('before-quit')` in `src/main/index.ts` to check `flushSave()`'s `SaveCampaignsResult`, logging `[shutdown] Final campaign save failed during quit:` and surfacing `dialog.showErrorBox(...)` if the shutdown save fails.
  3. **Collect Media error cleanup safety (`src/main/collectCampaignMedia.ts`)**:
     - Hardened `copyExclusiveWithProgress()` so `fsOps.rm(destination)` is **never** invoked when containment or file ownership/identity (`handle.stat()` matching `lstat()` `dev`/`ino` plus `realpath()` inside `verifiedTypeDir.realPath`) has not been established.
     - Added `safeRemoveOwnedPartialFile()` to re-verify the managed directory chain, lexical containment, non-symlink regular-file type, `dev`/`ino` identity, and `realpath()` containment before unlinking a partially written file on mid-copy stream failure; if revalidation fails, cleanup is skipped safely and reported in the error rather than risking deletion of an unrelated file.
- **Automated verification (Task 002-D2-C-R1)**:
  - Expanded `tests/unit/campaignAndIpcIntegrity.test.ts` (21 tests: round-trip import → persistence guarantee, overlong imported field rejection, aggregate 200-campaign library overflow rejection, nested malformed export rejection, incremental unknown-field/key-flood budgets on `validateSingleCampaign` & `validateCampaignsForPersistence`, `SAVE_MAX_WAIT_MS` continuous-edit flush & `MAX_PENDING_SAVE_WAITERS` burst flush, deterministic post-open containment failure proving zero `rm()` calls, and mid-copy identity-swap proving cleanup refusal with zero `rm()` calls) and `tests/unit/startupBootstrap.test.ts` (shutdown `before-quit` `flushSave()` failure triggers `dialog.showErrorBox`).
  - `npm run test`: **38 files, 381 passed** (including real `ffmpeg-static` `6.1.1` synthetic fixture tests).
  - `npm run typecheck`: **Pass (0 errors)** (`tsconfig.node.json` & `tsconfig.web.json`).
  - `npm run lint`: **Exit 0 — 0 errors**, **0 non-CRLF warnings** repository-wide, and **0 total warnings** on all 9 R1 LF/new files.
  - `npm run build`: **Pass** (`out/main/index.js` `156.51 kB`, `out/preload/index.js` `3.61 kB`, renderer clean; only the pre-existing `youtube-api.ts` chunk warning).
  - **Real Windows junction test status**: In the automated sandboxed test run, `fs.promises.symlink(..., 'junction')` failed with `EPERM` (`FSCTL_SET_REPARSE_POINT` blocked by sandbox policy), so the live OS Windows junction sub-check was **conditionally bypassed** in this environment; all deterministic `CollectMediaFsOps` symlink/junction/realpath-escape/post-open-containment/identity-swap tests executed unconditionally.
- **Remaining limitations**:
  - **Collect Media filesystem races (TOCTOU)**: Per-segment `lstat()` + `realpath()` verification, `O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW`, and `dev`/`ino` + containment revalidation before cleanup narrow symlink/junction and deletion races substantially, but Node.js userland on Windows/POSIX cannot atomically combine directory/identity validation with `open` or `unlink` into a single kernel operation (`openat2`/`RESOLVE_NO_SYMLINKS` or `unlinkat` on a held dir fd); a local attacker with write access to `<userData>` racing in the narrow syscall window remains an OS-level residual limitation.
  - **Real Windows junction live execution**: Running `npm test` in a standard local Windows terminal (outside the sandbox) is still required to execute the live NTFS directory junction sub-check directly against the host filesystem.
  - **Deferred items**: WebSocket authentication, `Origin`/`Host` validation, and HTTP server hardening remain deferred to Task 002-D3; portable campaign backup/restoration including local audio assets remains in the high-priority functionality backlog.

### Task 003 — Integrate Climate Card Controls (2026-11-30)

- **Source & attribution**: Adapted from community contribution `elettrico/feature/climate-card-controls` by **Elettrico** (`elettrico@gmail.com`; common ancestor `25ae39d`, commits `fbeb263` & `ebfd314`) onto branch `dev/climate-controls` (baseline `6df307c`).
- **Integrated features** (renderer-only; zero changes to `src/main/`, `src/preload/`, `src/shared/`, or `package.json`):
  - **Play & stop controls on climate cards (`ClimateCard.tsx`, `ClimateGrid.tsx`)**: Persistent play/stop button (`<Play>`/`<Square>`) using `isActive = activeClimateId === climate.id && isPlaying`, stopping via `fadeToSilence()`, resuming paused active climates via `resume()`, and disabling the button while `isFadingToSilence` (matching `ClimateDetail.tsx`).
  - **Direct ambient layer controls (`ClimateCard.tsx`)**: Radix `Popover` (`radix-ui` `1.4.3`, already installed) opened via the card's `+` button for climates with ambient layers, allowing direct loop/random layer toggling (`updateAmbientLayer` + `AmbientEngine.setLayerEnabled` whenever `isLive`, preserving paused-scene parity with `AmbientLayerRow.tsx`).
  - **One-shot layer triggering & stopping (`AmbientEngine.ts`, `ClimateCard.tsx`)**: Added `AmbientEngine.stopTriggeredLayer(layerId)` (via `stopLayerSources`) and wired one-shot controls in the card popover to trigger (`triggerLayer`) or stop (`stopTriggeredLayer`) when active and enabled.
  - **Drag-and-drop climate ordering (`ClimateCard.tsx`, `ClimateGrid.tsx`)**: Reuses `campaignStore.reorderClimates()` with `application/x-ambora-climate` drag state, dashed drop-target outline, `data-no-climate-drag` guards, and clean separation from external audio file drop-to-add.
  - **Missing audio indicators (`climateAudioIssues.ts`, `ClimateCard.tsx`, `ClimateGrid.tsx`)**: Added `climateAudioIssues()` summarizing missing/unplayable local music tracks and ambient clips, surfaced as a warning badge on each card, backed by sequential, deduplicated, StrictMode-safe proactive probing in `ClimateGrid.tsx` via existing hardened `probeLocalTrack()`.
- **Deferred from contributor branch**:
  - Dev latency tracing (`debugLog.ts`, `debug:log` IPC, `ambora-debug.log` file writes, React `<Profiler>`): unrelated diagnostic tooling that would expand the audited 21-key `window.api` preload bridge.
  - Campaign-switching loading overlay, `flushSync`/two-rAF grid deferral, and sidebar probe progress bar (`App.tsx`, `CampaignView.tsx`, `Sidebar.tsx`, `diagnosticsStore.ts`): unrelated UI latency optimization.
  - Remote sync debouncing/coalescing (`useRemoteSync.ts`): out-of-scope remote synchronization redesign; existing immediate sync remains compatible with reordered climates and ambient state.
  - `showItemInFolder` (`audio:show-in-folder` IPC + `FolderOpen` buttons in `AmbientLayerRow.tsx`, `Soundboard.tsx`, `TrackListItem.tsx`): outside climate-card scope and would introduce an unhardened OS shell IPC surface.
- **Security & compatibility**: Preserved all Task 001 & Task 002 safeguards (`out/main/index.js` `156.51 kB` and `out/preload/index.js` `3.61 kB` unchanged), existing campaign schema/persistence validation, and remote DTO contracts.
- **Automated verification (Task 003)**:
  - Added `tests/unit/climateAudioIssues.test.ts` (3 tests) and expanded `tests/unit/ambientOverlap.test.ts` (+2 tests for `stopTriggeredLayer` sounding stop & in-flight decode cancellation).
  - `npm run test`: **39 files, 386 passed**.
  - `npm run typecheck`: **Pass (0 errors)**.
  - `npm run lint`: **0 errors**, **0 non-CRLF warnings** on all touched files (**0 total warnings** on new LF files).
  - `npm run build`: **Pass** (main/preload unchanged; renderer clean; only pre-existing `youtube-api.ts` chunk warning).
- **Manual acceptance & follow-up fix (ambient layer drag-and-drop reordering)**:
  - Owner confirmed all five Task 003 features passed manual acceptance in the isolated `ambora-dev` profile.
  - **Root cause (pre-existing upstream bug, not a Task 003 regression)**: In `AmbientLayerRow.tsx`, `<GripVertical>` was rendered as a static non-draggable icon and `AmbientLayerList.tsx` never wired drag-and-drop or called `campaignStore.reorderAmbientLayers()`. Music tracks already used `TrackList.tsx` / `TrackListItem.tsx` (`TRACK_DRAG_TYPE`), and ambient clips have neither a grip handle nor a clip-reorder store action.
  - **Fix (`reorderItems.ts`, `AmbientLayerList.tsx`, `AmbientLayerRow.tsx`, `Soundboard.tsx`)**: Added `AMBIENT_LAYER_DRAG_TYPE` and wired the six-dot grip handle as a draggable/keyboard-accessible button (`ArrowUp`/`ArrowDown` with focus preservation) calling existing `reorderItemIds()`, `moveItemId()`, and `campaignStore.reorderAmbientLayers()` (which persists via `saveCampaigns()` and updates `order` without interrupting live `AmbientEngine` playback). Isolated `AMBIENT_LAYER_DRAG_TYPE` from file-drop overlays in `AmbientLayerList.tsx`, expanded clip drop zones in `AmbientLayerRow.tsx`, and `Soundboard.tsx`.
  - **Verification**: Expanded `tests/unit/ambientLayerStore.test.ts` (asserting `reorderAmbientLayers` persists updated orders) and `tests/unit/ambientOverlap.test.ts` (asserting `syncClimate` preserves live playback across layer reorders); `npm run test` **39 files, 387 passed**, `npm run typecheck` **Pass (0 errors)**, ESLint **0 errors / 0 non-CRLF warnings** on touched files. Manual restart persistence check in `ambora-dev` pending owner runtime confirmation.

### Task 004 — General Controls and Mixer (2026-12-01)

- **Source & attribution**: Adapted from community contribution `elettrico/feature/general-controls-and-mixer` by **Elettrico** (`elettrico@gmail.com`; common ancestor `5f88d98`, commits `f8cb1a1`–`a95054d`, branched prior to upstream `0.8.1–0.10.0` while `elettrico/feature/climate-card-controls` branched later from `25ae39d` after several PRs were already merged upstream) onto `dev/general-controls-mixer` (baseline `cdbf1c8`).
- **Integrated features** (preserving all Task 001/002 security safeguards, exact 21-key `window.api` preload bridge, and Task 003 climate card / ambient / one-shot / missing-audio / drag-and-drop features):
  - **Global 4-channel audio mixer & stereo/bus level meters (`audioContext.ts`, `audioStore.ts`, `AudioEngine.ts`, `AmbientEngine.ts`, `SoundboardEngine.ts`, `AudioMixer.tsx`, `AudioLevelMeter.tsx`)**: Master volume + mute and independent Music, Ambient, and SFX bus multipliers (`0–100%`) plus one-click `"Reset bus levels"`. Music output scales by `master × musicBus × climate.musicVolume` (local Web Audio and YouTube/AGC), Ambient scales by `master × ambientBus`, and SFX scales by `master × sfxBus`. Shared Web Audio output bus provides stereo L/R and per-bus post-mixer peak metering.
  - **Live sidebar workspace & Active Sounds monitor (`Sidebar.tsx`, `SidebarSection.tsx`, `ActiveSounds.tsx`, `QRCodePanel.tsx`, `App.tsx`, `NowPlayingBar.tsx`)**: Added persistent `Campaigns` / `Live` sidebar mode tabs with live active sound counter, collapsible `Campaigns` and `Connect Phone` sections (preserving multi-client info), and full-height sidebar layout. `ActiveSounds` monitors active/crossfading climates, music track progress, ambient layers (with live runtime toggle switches, one-shot Play/Stop via Task 003's `stopTriggeredLayer`, active clip titles, and progress bars), and active SFX voices. `NowPlayingBar` retains Master mute + volume synchronized with `AudioMixer` and the phone remote.
  - **General live playback controls & fixes (`AudioEngine.ts`, `ClimateDetail.tsx`, `WheelSlider.tsx`, `AmbientLayerRow.tsx`, `Soundboard.tsx`, `soundboardShortcuts.ts`)**: Added `Reset saved positions` (`AudioEngine.resetClimatePositions()`), `AudioEngine.stop()` on active climate deletion, ambience-only track-click activation fix, persistent per-climate music volume slider (`Climate.musicVolume`, optional, default `100%`, validated and preserved in `.ambora` export/import), mouse-wheel fine adjustment (`WheelSlider`) across audio sliders, and soundboard deleted-sound shortcut assignment cleanup (`7c5ed3f`).
  - **Phone remote mixer synchronization (`useRemoteSync.ts`, `remoteCommand.ts`, `remoteStateValidation.ts`, `remote/index.html`, `remote/remote.css`, `remote/remote.js`)**: Added `MIXER` panel to the compact remote toolbar with Music/Ambient/SFX faders synchronized bidirectionally via validated `PlaybackState` and `set-mixer-volume` commands.
- **Persistent vs. runtime settings**:
  - **Campaign defaults (`campaigns.json` & `.ambora`)**: `Climate.musicVolume`, `crossfadeDuration`, `AmbientLayer` defaults, and `SoundboardSound` settings are authored in the editor and never modified by live mixer, `ActiveSounds`, or phone remote adjustments.
  - **Device-local preferences (`localStorage` in isolated dev session-data)**: Global mixer bus levels (`ambora:mixer-music`/`ambient`/`sfx`) and UI collapse/tab preferences stay completely separate from `campaigns.json`.
  - **Temporary session state (in-memory only)**: Master `volume` (defaults to `80%`), `ambientRuntime` live toggles/volumes, and climate resume snapshots (`climateSnapshots`, clearable via `Reset saved positions`).
- **Deferred from contributor branch**: Sequential ambient layer scheduling (`mode: 'sequence'`), light theme & contrast palette changes, active campaign search (`/`), soundboard background ducking (`duckMusicLevel`/`duckAmbientLevel`/`duckFadeSec`), climate `musicPlaybackMode: 'once'`, custom-folder `Collect Media` picker, `showItemInFolder` / picker last-directory IPCs, and `EXPERIMENTAL` branding.
- **Automated verification (Task 004)**:
  - Added `tests/unit/audioMixerRouting.test.ts` (5 tests), `tests/unit/audioEnginePositionReset.test.ts` (2 tests), `tests/unit/soundboardShortcutAssignment.test.ts` (2 tests), and expanded `tests/unit/remoteCommand.test.ts` (+1) and `tests/unit/campaignAndIpcIntegrity.test.ts` (mixer volume validation).
  - `npm run test`: **42 files, 397 passed** (+10 tests over baseline 387).
  - `npm run typecheck`: **Pass (0 errors)**.
  - ESLint on all modified/new files: **0 errors**, **0 non-CRLF warnings** (**0 total warnings** on all new LF files).
  - `npm run build`: **Pass** (`out/main/index.js` `157.38 kB`, `out/preload/index.js` `3.61 kB` unchanged, renderer clean; only pre-existing `youtube-api.ts` chunk warning).
  - **Runtime acceptance (PASSED)**: Owner confirmed Task 004 passed manual acceptance in the isolated `ambora-dev` profile.

### Task 005 — Ambience Presets (2026-12-01)

- **Scope & priority shift (`dev/ambience-presets`, branched from `62d2821`)**:
  - Moved `F03` (named climate ambience presets) into Task 005, deferred `F01` and `F02` (additional manual live sliders), and scheduled `F06`/`F07` (sequential ambient playback & clip reordering) as Task 006 while preserving all other deferred backlog items.
  - Preserved all Task 001/002 security safeguards, the exact 21-key `window.api` preload bridge (`out/preload/index.js` unchanged at `3.61 kB`), existing `.ambora` config-only export semantics, and Task 003/004 mixer, one-shot, crossfade, and remote features.
- **Data model & compatibility decisions**:
  - Added optional `Climate.ambientPresets?: AmbientPreset[]` (`src/shared/types.ts`) storing `{ id, name, layers: Record<string, AmbientLayerPresetSettings> }` keyed by stable `AmbientLayer.id`. Each entry captures all non-structural playback parameters (`enabled`, `volume`, `mode`, `minDelaySec`, `maxDelaySec`, `pitchVariation`, `clipOrder`) in a flat, extensible shape so future modes/parameters can be added without redesigning presets. Audio clips, files, layer names, structure, and ordering remain shared on `climate.ambientLayers`.
  - Kept `AMBORA_FILE_VERSION = 5` with optional `ExportedClimate.ambientPresets?: ExportedAmbientPreset[]` (omitted when empty), preserving backward compatibility with v1–v5 imports and existing campaigns without presets. Export maps layer references via 0-based `layerIndex` (preserving ID-free `.ambora` exports) and import regenerates fresh preset/layer UUIDs and rebinds references accurately even with duplicate layer names.
  - Extended `src/shared/campaignValidation.ts` (`maxAmbientPresetsPerClimate: 64`, reserved `"Default"` and case-insensitive duplicate checks) and `src/main/campaignImportExport.ts` validation only as needed for preset payloads.
  - Maintained reference integrity on layer addition (new layers inherit Default settings in existing presets), layer deletion (pruned from all saved presets and drafts), layer reordering (stable ID associations unaffected), and climate duplication (fresh preset IDs with remapped layer IDs).
- **4-state separation & UI/audio behaviour**:
  - **Authored Default (`campaignStore`)**: Editing when `Default` is selected retains normal persistent editing behaviour.
  - **Saved named presets (`campaignStore`)**: Explicitly created or updated (overwrite requires confirmation); deletion requires confirmation, never deletes layers/audio files, and returns the climate to `Default`.
  - **Session selection & unsaved edits (`ambientPresetStore`)**: In-memory per-climate session state preserves preset selection across views and climate switches, initializes climates to `Default` on app reload/restart, routes named-preset edits to working drafts without modifying Default or saved presets, displays a compact `Modified` badge, and guards preset switching with `Cancel` / `Discard Changes` / `Save & Switch`.
  - **Temporary Live controls (`audioStore` / `AmbientEngine`)**: `ActiveSounds`, phone remote, and live `ClimateCard` toggles adjust runtime state only and never overwrite Default, saved presets, or drafts; climate reactivation resolves from the selected preset rather than stale temporary overrides.
  - **UI surfaces**: Added compact `AmbientPresetToolbar` (editable combobox with protected `Default`, `Save`, `Delete`, validation against empty/reserved/case-conflict names, and confirmation dialogs) above `AmbientLayerList` in `ClimateDetail.tsx`, plus a compact rapid preset selector pill and popover preset list in `ClimateCard.tsx`.
  - **Audio engine (`AmbientEngine.applyPresetLayers`)**: Reuses the existing `AmbientEngine` graph and `toggleFadeSec` linear gain ramps; keeps unchanged layers uninterrupted, smoothly ramps volume/enable changes, restarts only mode-changed layers, applies interval changes on subsequent schedules, and never auto-starts playback on inactive climates.
- **Automated verification (Task 005)**:
  - Added `tests/unit/ambientPresets.test.ts` (11 tests) and `tests/unit/ambientPresetAudio.test.ts` (5 tests).
  - `npm run test`: **44 files, 413 passed** (+16 new tests over Task 004's 397).
  - `npm run typecheck`: **Pass (0 errors)** (`tsconfig.node.json` & `tsconfig.web.json`).
  - ESLint on all 22 touched/new files: **0 errors**, **0 non-CRLF warnings** (**0 total warnings** on 21 files; 40 pre-existing Windows CRLF warnings in `useAmbientSync.ts`).
  - `npm run build`: **Pass** (`out/main/index.js` `163.73 kB`, `out/preload/index.js` `3.61 kB` unchanged, renderer clean; only pre-existing `youtube-api.ts` chunk warning).
  - Pending owner manual runtime acceptance in isolated `ambora-dev` profile (Electron not launched during task).

### Task 005-B — Music Track Toggles (2026-12-01)

- **Scope (`dev/music-track-toggles`)**:
  - Added persistent per-track enable/disable toggles for music tracks within a climate, reusing the existing ambient-layer circular switch pattern, Zustand store persistence, and `AudioEngine` playback/crossfade mechanisms.
  - Kept strictly scoped: did **not** extend ambience presets to include music settings (recorded as deferred backlog item `F19`), introduced no new playback modes, remote interfaces, or dependencies, and preserved all Task 001–005 safeguards (`out/preload/index.js` unchanged at `3.61 kB`).
- **Data model, persistence, validation & compatibility**:
  - Added optional `Track.enabled?: boolean` (`src/shared/types.ts`) and shared `isTrackEnabled()` helper (`src/shared/track.ts`) treating omitted/`undefined` as enabled (`true`) for backward compatibility with existing campaigns and exports.
  - Added `campaignStore.setTrackEnabled()` (`src/renderer/src/store/campaignStore.ts`) persisting enabled state with the climate via `saveCampaigns()`. Preserved `enabled` states in `duplicateClimate()`.
  - Added optional `ExportedTrack.enabled?: boolean` (`src/shared/exportTypes.ts`), preserved `enabled` in `.ambora` export/import (`src/renderer/src/lib/campaignExport.ts`) while treating legacy tracks without `enabled` as enabled, and validated optional boolean `enabled` in `src/shared/campaignValidation.ts` and `src/main/campaignImportExport.ts`.
- **Playback engine & remote alignment**:
  - Extended `src/renderer/src/audio/trackSelection.ts` (`eligibleIndices`, `nextSequentialIndex`, `previousSequentialIndex`, `ShuffleBag`) to strictly exclude disabled tracks even when all enabled tracks fail, returning `[]`/`-1` when no tracks are enabled.
  - Updated `src/renderer/src/audio/AudioEngine.ts` to exclude disabled tracks from climate activation, snapshots, position-reset restarts, sequential/shuffle selection, `nextTrack()`, manual `skipToTrack()`/`activateClimate(..., trackId)`, and `resume()`, and guarded superseded async loads inside `loadAndPlayOnChannel()`.
  - When disabling the currently playing track (local or YouTube) via `syncClimate()`, transitions to the next eligible track using existing `advanceToTrack()` / crossfade / `YouTubeAGC` mechanisms without restarting ambient layers.
  - When all music tracks are disabled, stops only music (`stopMusicOnly()`), leaving ambient layers and soundboard completely unaffected; when tracks are re-enabled while the climate remains active and playing, resumes music cleanly (`startMusicOnActiveClimate()`) without restarting the climate or ambient stack.
  - Filtered `RemoteClimate.tracks` in `src/shared/remoteDto.ts` through `isTrackEnabled()` so existing remote playback commands (`activate-climate`, `play-pause`, `skip-track`) and remote UI state (`Skip` disabled / `"Ambience only"`) automatically respect disabled tracks without adding new remote interfaces.
- **UI**:
  - Added the ambient-layer-style circular `role="switch"` toggle button to each row in `TrackListItem.tsx` (wired via `TrackList.tsx` and `ClimateDetail.tsx`), visually muted disabled rows, disabled the per-track manual Play button on disabled tracks, showed enabled/total track counts when tracks are disabled in `ClimateDetail.tsx`, and updated `NowPlayingBar.tsx` and `ClimateCard.tsx` to derive music availability from enabled tracks.
- **Automated verification (Task 005-B)**:
  - Added `tests/unit/musicTrackToggles.test.ts` (14 tests covering eligibility, sequential/previous/shuffle selection, manual playback blocking, local & YouTube active-track disabling, all-tracks-disabled music-only stop, re-enabling without climate restart, paused re-enable + resume, snapshots & position reset, store persistence, climate duplication, `.ambora` export/import, validation, backward compatibility, and remote DTO projection).
  - `npm run test`: **45 files, 427 passed** (+14 new tests over Task 005's 413).
  - `npm run typecheck`: **Pass (0 errors)** (`tsconfig.node.json` & `tsconfig.web.json`).
  - ESLint on all 16 touched/new files: **0 errors**, **0 non-CRLF warnings** (**0 total warnings** on 14 files; pre-existing Windows CRLF warnings only on `TrackList.tsx` and `remoteDto.ts`).
  - `npm run build`: **Pass** (`out/main/index.js` `164.02 kB`, `out/preload/index.js` `3.61 kB` unchanged, renderer clean; only pre-existing `youtube-api.ts` chunk warning).
  - **Manual acceptance & UI polish (2026-12-01)**:
    - Owner confirmed all **8 Task 005-B manual acceptance checks** passed in the isolated `ambora-dev` profile.
    - Follow-up UI enhancement: added a compact active music track indicator in the climate Music tab (`trackPlaybackState.ts`, `TrackList.tsx`, `TrackListItem.tsx`, `ClimateDetail.tsx`) derived directly from existing `useAudioStore` playback state (`activeClimateId`, `activeTrackId`, `isPlaying`). Subtly highlights the active row with the climate accent colour, replaces the Play icon with a 3-bar `ambient-pulse` equalizer while playing and a distinguishable Pause icon while paused, preserves disabled-track appearance, never highlights inactive climates, and clears when no track is active. Verified with Vitest (**45 files, 429 passed**) and `npm run typecheck` (0 errors).

### Task 006 — Sequential Ambient Playback and Clip Reordering (2026-12-01)

- **Scope & attribution (`dev/ambient-sequences`, branched from `c738662`)**:
  - Addressed backlog items `F06` (sequential ambient playback mode) and `F07` (ambient clip reordering) while preserving all Task 001–005-B security safeguards, the exact 21-key `window.api` preload bridge (`out/preload/index.js` unchanged at `3.61 kB`), existing campaign/preset compatibility, and all deferred backlog items.
  - Note: Task 005 (Ambience Presets) passed all manual acceptance checks prior to starting Task 006.
  - Adapted sequential playback from community contribution `elettrico/feature/general-controls-and-mixer` by **Elettrico** (`elettrico@gmail.com`, commit `f8cb1a1`).
- **Mode comparison & sequence semantics (`ambientScheduling.ts`, `AmbientEngine.ts`, `types.ts`)**:
  - Compared against existing modes: `loop` repeats one chosen clip continuously; `random` auto-schedules single clips separated by `[minDelaySec, maxDelaySec]` forever (already covering delayed repeating ordered playback when combined with `clipOrder: 'sequential'`); `oneshot` plays one clip per manual trigger. None provides a single-trigger ordered multi-clip pass, so `mode: 'sequence'` is non-redundant.
  - **Trigger & ordering**: Fires only on explicit trigger (ClimateCard popover, `ActiveSounds`, phone remote trigger pad, or editor Preview/Audition), never auto-starting on climate activation. Respects existing disabled-layer guard (`!live.enabled` remains a no-op, preserving one-shot and preset-disabled semantics). `sequenceClips()` includes every playable clip once per pass according to `clipOrder` (`sequential` = exact list order, `shuffle` = `ShuffleBag` cycle, `random` = Fisher-Yates permutation); selecting `Sequence` in `AmbientLayerRow` defaults `clipOrder` to `'sequential'` (`In order`) while keeping `Pick` configurable when multiple clips exist.
  - **Delay, repetition & completion**: **0 s inter-clip delay** (next clip starts immediately when the previous clip's `ended` event fires, guaranteeing zero overlap); **single pass per trigger** (no automatic repetition; unplayable/missing clips are skipped so one bad file does not halt the run); **clean completion** (stops after the final clip, clearing `sounding`, `activeClipId`, and sequence progress; while playing, `sounding` and total sequence progress remain continuous across clip boundaries). Retriggering, `stopTriggeredLayer()`, disabling, pausing (`fadeOut`), switching climates, or changing mode/clip set increments `live.run` _before_ stopping sources so synchronous `ended` callbacks and in-flight decodes are immediately invalidated. Editor audition plays the full sequence through `auditionVoice` and honours smooth `stopAudition(fadeSec)` fade-out.
- **Ambient clip reordering (`reorderItems.ts`, `campaignStore.ts`, `AmbientLayerRow.tsx`, `AmbientLayerList.tsx`, `Soundboard.tsx`, `ClimateDetail.tsx`, `AmbientEngine.ts`)**:
  - Added `AMBIENT_CLIP_DRAG_TYPE` and shared `isInternalReorderDrag()` covering track, ambient layer, and ambient clip drags so internal drags never trigger external audio file drop zones (`AmbientLayerRow`, `AmbientLayerList`, `Soundboard`, `ClimateDetail`) or parent layer reordering.
  - Added `<GripVertical>` drag handles to each ambient clip row supporting drag-and-drop and `ArrowUp`/`ArrowDown` keyboard reordering with focus preservation, reusing `reorderItemIds()` and `moveItemId()`.
  - Added `campaignStore.reorderAmbientClips()` persisting contiguous `0..n-1` clip orders via `saveCampaigns()`, and ensured `cloneLayer()` sorts clips by `order` before re-indexing.
  - Updated `AmbientEngine`'s `structuralKeyOf()` to key on the order-independent clip set (`id:localFilePath` sorted by `id`) so reordering clips never interrupts currently playing audio; subsequent triggers/schedules pick up the new order automatically.
- **Ambience presets, remote & export/import compatibility (`exportTypes.ts`, `campaignExport.ts`, `campaignValidation.ts`, `campaignImportExport.ts`, `remoteStateValidation.ts`, `remote/remote.js`, `ActiveSounds.tsx`, `ClimateCard.tsx`)**:
  - `AmbientLayerPresetSettings` already captures `mode` and `clipOrder`, so presets natively save/load/draft/switch `mode: 'sequence'` alongside `loop`, `random`, and `oneshot` while preserving Default / saved preset / unsaved draft / temporary Live separation.
  - Clip order remains shared on `climate.ambientLayers` across all presets and reordering clips does not mark a named preset as `Modified`.
  - Updated persistence validation, `.ambora` export/import (keeping `AMBORA_FILE_VERSION = 5`), main-process export validation, remote state validation, and `remote/remote.js` trigger pads to support `'sequence'` while keeping existing campaigns and presets fully compatible.
- **Automated verification (Task 006)**:
  - Added `tests/unit/ambientSequenceAndClipReorder.test.ts` (16 tests covering `sequenceClips`, `isInternalReorderDrag` / reorder helpers, `AmbientEngine` sequence playback/progress/completion/skipping/retrigger/cancellation/pause-resume/disabled guard/audition, non-interrupting clip reordering on live `loop` and `sequence` layers, `applyPresetLayers` mode switching, `reorderAmbientClips` persistence, preset sharing without dirtying drafts, climate duplication, persistence & remote validation, and `.ambora` export/import round-trip).
  - `npm run test`: **46 files, 445 passed** (+16 new tests over Task 005-B's 429).
  - `npm run typecheck`: **Pass (0 errors)** (`tsconfig.node.json` & `tsconfig.web.json`).
  - ESLint on all 18 touched/new files: **0 errors**, **0 non-CRLF warnings** (**0 total warnings** on 16 files; pre-existing Windows CRLF warnings only on `ambientScheduling.ts`, and `remote/remote.js` ignored by ESLint config).
  - `npm run build`: **Pass** (`out/main/index.js` `164.04 kB`, `out/preload/index.js` `3.61 kB` unchanged, renderer clean; only pre-existing `youtube-api.ts` chunk warning).
  - **Runtime acceptance (PASSED)**: Owner confirmed Task 006 passed manual acceptance in the isolated `ambora-dev` profile.

### Task 007 — Campaign Backup, Portability and Media Relocation (2026-12-01)

- **Scope (`dev/campaign-backup`)**:
  - Addressed backlog item `F04` via three related features: `F04-A` (configuration-only backup with optional preserved local file paths), `F04-B` (self-contained portable complete campaign ZIP archive export/import), and `F04-C` (campaign-level media library path relocation), reusing shared campaign serialization/validation and `Collect Media` managed-directory security primitives.
  - Zero new npm dependencies added (inspected existing dependencies first: no direct production ZIP writer/reader existed; built a focused streaming ZIP/ZIP64 module on Node.js built-in `node:zlib` including native `zlib.crc32()`, `node:fs`, `node:crypto`, and `node:stream`, keeping `npm audit --omit=dev` at 0 vulnerabilities and preserving offline reproducibility).
- **F04-A — Configuration-only export & import (`src/shared/exportTypes.ts`, `src/shared/campaignSerialization.ts`, `src/main/campaignImportExport.ts`, `src/renderer/src/components/ExportCampaignDialog.tsx`, `src/renderer/src/components/Sidebar.tsx`)**:
  - Extended Export into a modal offering **Configuration only** (`.ambora`) and **Complete campaign** (`.ambora.zip`).
  - Added `"Preserve local audio file paths"` checkbox (enabled by default in the UI; API default remains `preserveLocalPaths: false` for backwards compatibility with existing callers/tests).
  - Preserves original `localFilePath` on music tracks, ambient clips, and soundboard sounds alongside climates & ordering, track `enabled` states, ambience presets, ambient playback modes (including `sequence`) and clip ordering, soundboard settings/shortcuts, and YouTube references; unchecking reproduces legacy path-stripped `.ambora` v5 sharing exports.
  - Kept `AMBORA_FILE_VERSION = 5` with optional `ambora.preserveLocalPaths` and optional item `localFilePath` fields so existing v1–v5 `.ambora` exports remain fully compatible.
  - On import, validates and retains all preserved paths (never discarding missing paths so they can be relocated later) and checks disk existence via `checkLocalAudioPaths()` to report missing files in the Import Preview dialog.
- **F04-B — Complete portable campaign archive (`src/main/zipArchive.ts`, `src/main/campaignArchive.ts`, `src/main/collectCampaignMedia.ts`, `src/renderer/src/components/ExportCampaignDialog.tsx`, `src/renderer/src/components/Sidebar.tsx`)**:
  - **Archive format**: Standard PKWARE ZIP / ZIP64 archive (`.ambora.zip`) containing `manifest.json` (`DEFLATE`, `ambora.format: "ambora-campaign-archive"`, `ambora.archiveVersion: 1`, `ambora.version: 5`, `ambora.complete`, `assets[]`, `campaign`) and `media/{music,ambient,sfx}/<safeFileName>` (`STORE`, streaming 64 KiB chunks with live size and CRC-32 checks).
  - **Deduplication & portability**: Preflight verifies every referenced local audio file via `validateLocalAudioPath()` + streaming SHA-256 & CRC-32; deduplicates both repeated references to the same path and byte-identical copies at different paths, allocates collision-safe filenames for distinct assets sharing a basename, emits portable `mediaAssetId` references with zero absolute paths, preserves YouTube tracks without downloading audio, and never modifies the source campaign or source audio files.
  - **Missing source handling**: Default export (`allowIncomplete: false`) aborts before writing any archive file and lists all missing/unreadable sources; an explicit opt-in `"Export partial backup anyway"` marks `ambora.complete: false` and `missingFilesCount` in the manifest and surfaces explicit incomplete-backup warnings on both export and import.
  - **Restoration & cleanup**: `campaign:inspect-import` opens `.ambora` or `.zip` files, detects ZIP magic bytes, validates the archive without writing to disk, and issues a single-use opaque `importToken` bound to the user-selected file. `campaign:import-archive` creates a brand-new `newCampaignId` directory under `<userData>/ambora-data/campaigns/<newCampaignId>/media/<type>/`, extracts deduplicated assets once (preserving shared references across tracks/clips/soundboard), validates CRC-32, SHA-256, `verifyManagedDirectoryChain` containment, exclusive `O_CREAT | O_EXCL | O_NOFOLLOW` writes, and `validateSingleCampaign()`. On any failure, safely removes only the newly created `<newCampaignId>` directory after containment verification without disturbing existing campaigns.
  - **Archive security bounds**: Rejects Zip Slip traversal (`..`), absolute paths, drive letters, backslashes, control chars, Windows reserved device names (including superscript `COM¹²³`/`LPT¹²³`), duplicate case-colliding names, Unix symlink/special file modes, encrypted entries, unsupported compression methods, unexpected/unreferenced extra entries, overlapping data extents, and declared or live-streaming decompressed size/entry-count bombs.
- **F04-C — Relocate media library (`src/shared/mediaRelocation.ts`, `src/renderer/src/components/RelocateMediaDialog.tsx`, `src/renderer/src/store/campaignStore.ts`, `src/renderer/src/store/diagnosticsStore.ts`, `src/renderer/src/components/Sidebar.tsx`)**:
  - Added campaign-level `"Relocate media library"` menu action beside `"Collect Media"` and `"Export"`.
  - Dialog provides Original library folder (type/paste, Browse, or quick-pick detected folders), Replacement library folder (type/paste or Browse), live dry-run preview with matched / found / still-missing / unchanged counts and per-item before → after list, and Apply / Cancel buttons.
  - Enforces strict directory-boundary matching (preventing false prefix matches like `D:\RPG Audio` matching `D:\RPG Audio 2`), Windows slash/case normalization while preserving relative subfolder casing, drive-root and cross-OS POSIX→Windows relocation, repeated relocations across multiple libraries, non-destructive metadata-only updates (never moving/renaming/copying/deleting files), and automatic missing-audio diagnostics refresh via `diagnosticsStore.forgetTracks()` + `AmbientEngine.remapLocalPaths()`.
- **Guarded IPC & preload (`src/main/index.ts`, `src/preload/index.ts`, `src/preload/index.d.ts`)**:
  - Added 5 narrowly scoped guarded `ipcMain.handle` channels (`campaign:inspect-import`, `campaign:export-archive`, `campaign:import-archive`, `campaign:pick-folder`, `campaign:check-audio-paths`) protected by `isTrustedIpc`, plus `campaign:archive-progress` filtered by Web Crypto UUID `requestId`. Preload exposes 26 scoped keys (25 methods + `platform`) with zero Node.js built-ins or shims in `out/preload/index.js`.
- **Automated verification (Task 007)**:
  - Added `tests/unit/campaignBackupAndArchive.test.ts` (8 tests, including live Windows `.NET System.IO.Compression.ZipFile` extraction interoperability verification) and `tests/unit/mediaRelocation.test.ts` (3 tests); expanded `tests/unit/preloadBridge.test.ts` (+1 test) and `tests/unit/startupBootstrap.test.ts` (all 16 main IPC handles guarded).
  - `npm run test`: **48 files, 457 passed** (+12 new tests over Task 006's 445).
  - `npm run typecheck`: **Pass (0 errors)** (`tsconfig.node.json` & `tsconfig.web.json`).
  - ESLint on all 22 touched/new files: **0 errors**, **0 non-CRLF warnings** (**0 total warnings** on 21 files; pre-existing Windows CRLF warnings only on `diagnosticsStore.ts`).
  - `npm run build`: **Pass** (`out/main/index.js` `261.75 kB`, `out/preload/index.js` `5.19 kB`, renderer clean; only pre-existing `youtube-api.ts` chunk warning).
  - **Runtime acceptance (PASSED — commit `3a8768a`)**: Owner confirmed all **10 Task 007 manual acceptance checks** passed in the isolated `ambora-dev` profile.

### Task 007-R1 — Independent Review Backup Reliability Corrections (2026-12-01)

- **Scope (`dev/campaign-backup`, following commit `3a8768a`)**:
  - Addressed three focused backup reliability findings from independent source review while preserving the `.ambora.zip` archive format, existing UI, zero new dependencies, and Task 001–007 security boundaries.
- **1. Export/import consistency (`src/main/campaignArchive.ts`, `src/main/zipArchive.ts`, `src/main/index.ts`)**:
  - Added shared `validatePreparedExportArchive()` enforcing the importer's exact limits (`DEFAULT_ZIP_READ_LIMITS`: `maxEntries`, `maxSingleEntryBytes`, `maxTotalUncompressedBytes`, `maxCentralDirectoryBytes`; `MAX_CAMPAIGN_TRANSFER_BYTES`; `CAMPAIGN_LIMITS.maxTotalMediaEntries`; JSON-serializable budget; `validateExportedCampaignStructure()`; and reference integrity) before opening the OS Save Dialog in `campaign:export-archive` and before writing/publishing in `exportCompleteCampaignArchive()`.
  - Extended `StreamingZipWriter.addStoredFileEntry()` to verify **SHA-256** alongside **CRC-32** and **byte length** on every chunk during the actual archive-writing pass so written bytes are guaranteed to match `manifest.json`, and verified exact `getCentralDirectoryByteSize()` before `finalize()` and atomic `rename()`.
  - Preserved any existing file at the destination path whenever export fails (oversized limits, manifest errors, mid-write source file mutations, or I/O errors remove only the sibling temp file).
- **2. Archive completeness (`src/main/campaignArchive.ts`)**:
  - Added independent `verifyManifestMediaReferences()` inside `validateManifestObject()` (governing both `inspectCampaignArchive()` and `importCompleteCampaignArchive()`).
  - Rejects archives marked `ambora.complete: true` if any required local music track, ambient clip, or soundboard sound lacks a resolved `mediaAssetId` or if `missingFilesCount > 0`.
  - Rejects any dangling/unknown `mediaAssetId` regardless of `complete`, rejects YouTube tracks carrying a stray `mediaAssetId`, and rejects unused declared assets in `manifest.assets` not referenced by any campaign item.
  - Preserves explicitly incomplete archive (`complete: false`) support and existing missing-file warnings.
- **3. Restoration completion (`src/main/campaignArchive.ts`, `src/main/index.ts`, `src/preload/index.ts`, `src/preload/index.d.ts`, `src/renderer/src/store/campaignStore.ts`, `src/renderer/src/components/Sidebar.tsx`)**:
  - Captured directory ownership (`OwnedRestoreDirectory` with `campaignId`, `userDataDir`, and creation-time `dev`/`ino` identity) on exclusively created restore folders in `importCompleteCampaignArchive()` and tracked pending restores in main process via bounded opaque single-use `restoreToken`s.
  - Updated `campaignStore.importCampaign()` to await `window.api.saveCampaigns()` and roll back store state cleanly on validation or disk-persistence failure, so `Sidebar.tsx` only activates the imported campaign and displays restoration success feedback after persistence succeeds.
  - Added guarded `campaign:discard-restored-archive` IPC (`discardRestoredArchive(restoreToken)`) invoked when final campaign registration or persistence is rejected, preventing unregistered media directories from being left behind.
  - Hardened `discardUnregisteredRestoreDir()` + `acknowledgePersistedCampaigns()` to evict pending tokens on successful `data:save-campaigns`, fail closed if `loadCampaigns()` reports an error, refuse deletion whenever ANY existing or newly registered campaign matches `campaignId` or references any path inside the restore folder, and re-verify `verifyManagedDirectoryChain()`, non-symlink directory type, `dev`/`ino` identity, and `realpath()` containment before unlinking.
- **Automated verification (Task 007-R1)**:
  - Expanded `tests/unit/campaignBackupAndArchive.test.ts` (+5 regression tests covering all export/import limits with small configurable fixtures, destination preservation on failure, write-pass SHA-256 verification, completeness & unused-asset rejection, awaited persistence, rollback + cleanup on persistence failure, and refusal to delete registered/referenced/corrupt/identity-changed restore directories), `tests/unit/preloadBridge.test.ts` (`discardRestoredArchive`, 27 scoped preload keys), and `tests/unit/startupBootstrap.test.ts` (all 17 guarded main IPC handles).
  - `npm run test`: **48 files, 462 passed** (+5 new regression tests over `3a8768a`'s 457).
  - `npm run typecheck`: **Pass (0 errors)** (`tsconfig.node.json` & `tsconfig.web.json`).
  - ESLint on all 11 touched files: **0 errors, 0 warnings**.
  - `npm run build`: **Pass** (`out/main/index.js` `275.87 kB`, `out/preload/index.js` `5.31 kB`, renderer clean; only pre-existing `youtube-api.ts` chunk warning).

### Task 008-A — Soundboard Background Ducking (2026-12-01)

- **Scope & attribution (`dev/soundboard-ducking`)**:
  - Implemented backlog item `F05` (Soundboard background ducking), selectively adapted from community contribution `elettrico/feature/general-controls-and-mixer` by **Elettrico** (`elettrico@gmail.com`, commit `a95054d`) onto the current architecture without merging the contributor branch.
  - Preserved all Task 001–007 safeguards, zero new npm dependencies, zero IPC/preload expansion (`out/preload/index.js` unchanged at `5.31 kB`), and existing remote DTO contracts.
- **Key architectural adaptations from `a95054d`**:
  - **Shared ducking model & backward compatibility (`src/shared/soundboardDucking.ts`, `src/shared/types.ts`, `src/shared/exportTypes.ts`, `src/shared/campaignValidation.ts`, `src/shared/campaignSerialization.ts`, `src/main/campaignImportExport.ts`, `src/renderer/src/store/campaignStore.ts`)**:
    - Added optional `SoundboardSound` fields (`duckBackground`, `duckMusicLevel`, `duckAmbientLevel`, `duckFadeSec`; defaults `20%`, `20%`, `1.0s`, clamped to `0–100%` and `0–5s`), disabled by default for existing sounds.
    - Kept `AMBORA_FILE_VERSION = 5` (omitting ducking fields on export when disabled) so legacy campaigns, v1–v5 `.ambora` exports (with or without preserved local paths), and portable `.ambora.zip` archives remain fully compatible; also accepts legacy experimental `duckLevel` on load/import.
  - **Unified multiplicative bus ducking for Local Music, Ambient & YouTube (`src/renderer/src/audio/audioContext.ts`, `src/renderer/src/audio/AudioEngine.ts`, `src/renderer/src/audio/YouTubeAGC.ts`, `src/renderer/src/store/audioStore.ts`)**:
    - Drives Web Audio `musicOutput` and `ambientOutput` `GainNode`s with independent per-bus linear ramps (avoiding interrupting an unrelated bus's ongoing ramp when only the other bus changes, and initializing lazily created buses to any active duck state).
    - Added `YouTubeVolumeStage` in `AudioEngine` subscribed to the same smooth music ducking multiplier ramp so YouTube tracks duck and restore smoothly without restarting or reloading the iframe player, even across track changes/crossfades and live mixer/climate adjustments.
    - Extended `YouTubeAGC` with a `shouldHoldGain` callback (`isMusicDuckingActive()`) so Windows loopback AGC holds its current loudness estimate steady while music is ducked instead of reacting to loud soundboard SFX or attenuated music, resuming seamlessly once music finishes restoring.
    - Because ducking is strictly multiplicative and orthogonal to Master, Music, Ambient, SFX, per-climate `musicVolume`, ambient presets, and Live adjustments, manual mixer changes during ducking take effect immediately, persist normally, and restoration always returns to the latest configured levels rather than stale captured values.
  - **Soundboard lifecycle & overlap semantics (`src/renderer/src/audio/SoundboardEngine.ts`)**:
    - Uses strongest-reduction-wins independently per bus across overlapping voices (e.g., 30% + 60% music retains 30% until the 30% voice finishes, then transitions to 60%, then restores to 100%).
    - Restores smoothly on natural voice completion (`ended`), manual `stop()` (including looping sounds), `stopAll()`, or retrigger edits; guarantees zero stale ducking on decode failure, `source.start()` failure, `dispose()`, or `AudioContext` swap (`resetBackgroundDuck()`).
    - Keeps Soundboard SFX routed directly to `getAudioOutputNode()`, leaving SFX unaffected by background ducking.
    - All existing trigger paths (expanded Play, compact pads, keyboard shortcuts, phone remote `trigger-soundboard`) flow through `SoundboardEngine.trigger()` consistently.
  - **Progressive-disclosure UI & Live indicators (`src/renderer/src/components/Soundboard.tsx`, `src/renderer/src/components/AudioMixer.tsx`, `src/renderer/src/components/ActiveSounds.tsx`)**:
    - Added a compact `Duck background audio` toggle to each soundboard editor row, revealing `Music`, `Ambience`, and `Fade` `WheelSlider` controls only when enabled; updated `isEditableTarget()` so checkboxes/sliders do not block letter shortcuts.
    - Added unobtrusive per-bus `D` indicators in the Live `AudioMixer` and `ActiveSounds` Music/Ambient headers while each respective bus is actively ducked (ephemeral `audioStore` state, never persisted).
- **Automated verification (Task 008-A)**:
  - Added `tests/unit/soundboardDucking.test.ts` (10 tests covering default non-ducking behaviour, independent music/ambient ducking & SFX isolation, looping sounds, overlapping strengths per bus, retriggering & decode/`start()` failures, local music/ambient mixer adjustments during ducking, smooth YouTube ducking + mixer adjustments + `YouTubeAGC` gain-hold, `stopAll`/`dispose`/`AudioContext` swap cleanup, and persistence/validation/config-export/portable-ZIP round trips + legacy compatibility).
  - `npm run test`: **49 files, 472 passed** (+10 new tests over Task 007-R1's 462).
  - `npm run typecheck`: **Pass (0 errors)** (`tsconfig.node.json` & `tsconfig.web.json`).
  - ESLint on all 17 touched/new files: **0 errors**, **0 warnings** on all 16 LF files, **0 non-CRLF warnings** on `YouTubeAGC.ts`.
  - `npm run build`: **Pass** (`out/main/index.js` `279.03 kB`, `out/preload/index.js` `5.31 kB` unchanged, renderer clean; only pre-existing `youtube-api.ts` chunk warning).
- **Remaining runtime verification (pending owner acceptance — Electron not launched during task, per Development Lesson 001)**:
  - Verify audible local music, ambient layers, YouTube playback (including Windows loopback `YouTubeAGC`), overlapping SFX ducking, live mixer adjustments during ducking, keyboard/remote triggers, restart persistence, and `.ambora` / `.ambora.zip` export/import in the isolated `ambora-dev` profile.

### Task 008-A-R1 — Remote & Compact Soundboard Usability Fix (2026-12-01)

- **Context**: Task 008-A manual testing passed except that soundboard sounds without an assigned icon or keyboard shortcut did not appear in the phone remote (a pre-existing filter in `remote/remote.js` `getSoundboardSounds()`, mirrored by an equivalent shortcut-only filter in the desktop compact soundboard pad view).
- **Changes** (zero remote DTO, IPC, preload, or dependency changes; local paths remain stripped):
  - **Remote soundboard (`remote/remote.js`, `remote/remote.css`)**:
    - Removed the icon/shortcut visibility filter in `getSoundboardSounds()` so all active-campaign soundboard sounds render in ascending `order`.
    - Applied the 3-tier pad visual priority in `soundboardPadVisual()` (`hasOwnProperty`-guarded valid icon → uppercase keyboard shortcut → generic `Volume2` audio icon fallback).
    - Displayed the escaped sound name beneath every pad (`.soundboard__name`, 2-line clamp with `overflow-wrap: anywhere`) inside a compact, responsive multi-row scrollable grid (`repeat(auto-fill, minmax(68px, 1fr))`) while preserving full-name `title` / `aria-label` access, playback progress/loop rings inside `.soundboard__key`, unavailable retry state, and `trigger-soundboard` commands.
  - **Desktop soundboard (`src/renderer/src/lib/soundboardPad.ts`, `src/renderer/src/components/SoundKey.tsx`, `src/renderer/src/components/Soundboard.tsx`)**:
    - Removed the obsolete `"hidden from the phone remote"` / `"Assign an icon or letter to show this sound on the phone"` desktop warning icon and tooltip (preserving `<RelinkSoundWarning>` for unavailable audio files).
    - Removed the shortcut-only filter (`assignedSounds`) from the desktop compact soundboard pad view so all campaign sounds render in order with the same icon → shortcut → generic `Volume2` fallback priority (suppressing empty corner shortcut badges in `SoundKey`), labelled beneath each pad in a responsive multi-row grid with full-name tooltips and preserved retry/Shift-100%/progress behaviour.
- **Automated verification (Task 008-A-R1)**:
  - Added `tests/unit/remoteSoundboardVisibility.test.ts` (4 tests executing `remote/sound-icons.js` + `remote/remote.js` end-to-end in a simulated DOM/WebSocket harness plus desktop `resolveSoundboardPadVisual` and `toRemoteCampaigns` checks: all-sound visibility & ordering, 3-tier visual priority & prototype-key rejection, sound names & XSS-safe escaping, unavailable retry state, activity rings, trigger command dispatch, empty-campaign hiding, and zero path leakage).
  - `node --check remote/remote.js`: **Pass** (0 syntax errors).
  - `npm run test`: **50 files, 476 passed** (+4 new tests over Task 008-A's 472).
  - `npm run typecheck`: **Pass (0 errors)**.
  - ESLint on touched TS files: **0 errors**, **0 warnings** on `soundboardPad.ts`, `Soundboard.tsx`, and `remoteSoundboardVisibility.test.ts`; **0 non-CRLF warnings** on `SoundKey.tsx`.
  - `npm run build`: **Pass** (`out/main/index.js` `279.03 kB`, `out/preload/index.js` `5.31 kB` unchanged, renderer clean; only pre-existing `youtube-api.ts` chunk warning).

### Task 008-A & 008-A-R1 — Runtime Acceptance (2026-12-01)

- Manual acceptance passed at checkpoint `b34ec94` (476 automated tests across 50 files, typecheck, and remote JavaScript syntax verification passed).

### Task 008-B — Music Play-Once Mode (F08) (2026-12-01)

- **Scope & attribution (`dev/music-play-once`, from `b34ec94`)**:
  - Implemented backlog item `F08` (per-climate Music Play-once mode), selectively adapted from community contribution `elettrico/feature/general-controls-and-mixer` by **Elettrico** (`elettrico@gmail.com`, commit `a95054d`) onto the current architecture without merging the contributor branch.
  - Preserved all Task 001–008-A safeguards, zero new npm dependencies, zero IPC/preload expansion (`out/preload/index.js` unchanged at `5.31 kB`), and v5 `.ambora` backward compatibility.
- **Key architectural adaptations from `a95054d`**:
  - **Shared data model, validation, and v5 serialization (`src/shared/types.ts`, `src/shared/exportTypes.ts`, `src/shared/campaignValidation.ts`, `src/shared/campaignSerialization.ts`, `src/main/campaignImportExport.ts`, `src/renderer/src/lib/types.ts`, `src/renderer/src/lib/constants.ts`, `src/renderer/src/store/campaignStore.ts`)**:
    - Added optional `musicPlaybackMode?: 'loop' | 'once'` (`MusicPlaybackMode`) to `Climate` and `ExportedClimate`, defaulting to `'loop'`.
    - Retained `AMBORA_FILE_VERSION = 5` (omitting `musicPlaybackMode` on export when `'loop'`, emitting `'once'` when selected), preserving the setting across restarts, climate duplication, configuration-only `.ambora` export/import (with or without preserved local paths), and portable `.ambora.zip` backup/restoration while keeping played-track history strictly ephemeral runtime state.
    - Updated persistence (`validateCampaignsForPersistence`) and export/archive (`validateExportedCampaignStructure`) validators to reject invalid `musicPlaybackMode` values.
  - **No-fallback Play-once selection & full playback lifecycle (`src/renderer/src/audio/trackSelection.ts`, `src/renderer/src/audio/AudioEngine.ts`, `src/renderer/src/store/audioStore.ts`)**:
    - Extended `eligibleIndices()`, `nextSequentialIndex()`, and `ShuffleBag.next()` with `allowFailedFallback = true` (false in Play-once mode) and mid-cycle queue filtering so Play-once mode never falls back to already-played, disabled, or failed tracks while preserving existing Loop-mode fallback behaviour.
    - Tracked Play-once history by stable `Track.id` (`playedOnceTrackIds`) and extended unfinished `ClimatePlaybackSnapshot` entries with optional `playedOnceTrackIds` (preserving runs across pause/resume, track reorders, and unfinished climate switches; clearing snapshots on completion and resetting history on `resetClimatePositions()`).
    - Preserved overlapping crossfades between non-final tracks while guarding `checkNearEnd()` so the final track finishes naturally without early cut-off or wrapping.
    - Added `finishOncePlayback()` to stop music channels cleanly (local + YouTube, stopping `YouTubeAGC` and clearing progress/`activeTrackId` while setting ephemeral `isMusicCompleted: true`) without disturbing running ambient layers or soundboard playback; music-only climates transition cleanly to idle with `isPlaying: false` while retaining `activeClimateId` so completion and replay stay visible.
    - Added `replayMusic()` to start a fresh Play-once run on the active climate without restarting running ambient layers (and restarting music-only climates cleanly), updated `nextTrack()` to skip to the next eligible unplayed track or finish if none remain, updated `skipToTrack()` / explicit `activateClimate(climate, startTrackId)` to start a fresh run from the chosen track, and guarded `syncClimate()` so track/mode edits during playback behave predictably and editing a completed climate never unexpectedly restarts music.
  - **Desktop UI & phone remote status/controls (`src/renderer/src/components/ClimateDetail.tsx`, `src/renderer/src/components/NowPlayingBar.tsx`, `src/renderer/src/components/ActiveSounds.tsx`, `src/renderer/src/hooks/useRemoteSync.ts`, `src/shared/remoteStateValidation.ts`, `remote/remote.js`)**:
    - Added a compact `Playback` selector (`Loop playlist` / `Play once`) beside the music `Volume` slider in `ClimateDetail`.
    - Surfaced a compact `"Music finished"` indicator and one-click `Replay` action (preserving ambience) in `NowPlayingBar` and `ActiveSounds`, and disabled `NowPlayingBar` Skip when no music track is active.
    - Added optional `isMusicCompleted?: boolean` to `PlaybackState` (validated in `remoteStateValidation.ts`), updated `remote/remote.js` to display `"Music finished"`, disable Skip when paused or no track is active, and allow tapping the active climate pad after completion to replay music without restarting ambient layers.
- **Automated verification (Task 008-B)**:
  - Added `tests/unit/musicPlayOnce.test.ts` (15 tests covering no-fallback track selection, sequential & shuffled once-mode completion across local and YouTube tracks, single-track ambient+music and music-only climates, disabled & failed tracks, natural final-track completion, pause/resume, unfinished climate switching, `replayMusic()` with uninterrupted ambience, manual Next, explicit track selection, live track reorders/adds/removals/toggles without auto-restarting completed climates, `resetClimatePositions()`, loop-mode compatibility & live mode switching, persistence/duplication/validation/`.ambora`/`.ambora.zip` round trips, and remote status/controls).
  - `npm run test`: **51 files, 491 passed** (+15 new tests over `b34ec94`'s 476).
  - `npm run typecheck`: **Pass (0 errors)** (`tsconfig.node.json` & `tsconfig.web.json`).
  - `node --check remote/remote.js`: **Pass (0 syntax errors)**.
  - ESLint on all 17 touched/new TS/TSX files: **0 errors, 0 warnings**.
  - `npm run build`: **Pass** (`out/main/index.js` `279.99 kB`, `out/preload/index.js` `5.31 kB` unchanged, renderer clean; only pre-existing `youtube-api.ts` chunk warning).
- **Remaining runtime verification (pending owner manual acceptance — Electron not launched during task, per Development Lesson 001)**:
  - Verify audible local + YouTube Play-once progression, crossfades between tracks, natural final-track ending, uninterrupted ambient layers/presets/sequences & soundboard ducking, `"Music finished"` + `Replay` without restarting ambience, music-only climate completion & replay, live track edits, Reset saved positions, restart persistence, `.ambora`/`.ambora.zip` round trips, and desktop browser remote status/controls in the isolated `ambora-dev` profile.

### Task 008-B — Runtime Acceptance (2026-12-01)

- Owner completed all eight manual acceptance checks on `dev/music-play-once` with no functional regressions.
- Identified two usability improvements to apply before committing (addressed in Task 008-B-R1): per-climate music track order (replacing global Shuffle) and active-track Play/Pause/Resume toggling in `TrackListItem`.

### Task 008-B-R1 — Music Playback Usability (2026-12-01)

- **1. Per-climate music track order (`musicTrackOrder?: 'sequential' | 'shuffle'`, default `'shuffle'`)**:
  - Added optional `musicTrackOrder?: MusicTrackOrder` to `Climate` and `ExportedClimate` (`src/shared/types.ts`, `src/shared/exportTypes.ts`, `src/renderer/src/lib/types.ts`, `src/renderer/src/lib/constants.ts`), validated in `src/shared/campaignValidation.ts` and `src/main/campaignImportExport.ts`, serialized in v5 `.ambora` exports (omitting default `'shuffle'`, emitting `'sequential'`) and `.ambora.zip` archives (`src/shared/campaignSerialization.ts`), and normalized/preserved across restarts and climate duplication in `src/renderer/src/store/campaignStore.ts`.
  - Replaced global `isShuffled` / `toggleShuffle` in `src/renderer/src/store/audioStore.ts` and `src/renderer/src/audio/AudioEngine.ts` with per-climate `isShuffleOrder()` so each climate authoritatively applies its own track order across all four combinations of `Loop playlist` / `Play once` × `In order` / `Shuffle`. Changing track order mid-playback resets only `shuffleBag` without interrupting the active track, ambient layers, or unfinished `playedOnceTrackIds` history.
  - Added a compact `Track order` selector (`In order` / `Shuffle`) beside `Playback` in `src/renderer/src/components/ClimateDetail.tsx` and removed the global Shuffle button from `src/renderer/src/components/NowPlayingBar.tsx` and the browser remote (`remote/index.html`, `remote/remote.css`, `remote/remote.js`).
  - Removed obsolete `isShuffled` from `PlaybackState` (`src/shared/types.ts`, `src/shared/remoteStateValidation.ts`, `src/renderer/src/hooks/useRemoteSync.ts`) and removed obsolete `'toggle-shuffle'` from `RemoteCommand` (`src/shared/remoteCommand.ts`).
- **2. Music track row Play/Pause/Resume toggle**:
  - Added `resolveTrackClickAction()` in `src/renderer/src/lib/trackPlaybackState.ts` and wired `ClimateDetail.tsx` (`handlePlayTrack`) so clicking an inactive enabled track starts it, clicking the actively playing track pauses via `audioEngine.fadeToSilence()` (also completing any in-flight crossfade cleanly in `AudioEngine.fadeToSilence()`), clicking a paused active track resumes from its current position via `audioEngine.resume()` without restarting or resetting `Play once` history, selecting a different enabled track switches tracks, and disabled/transitioning clicks are guarded no-ops.
  - Updated `src/renderer/src/components/TrackList.tsx` and `src/renderer/src/components/TrackListItem.tsx` to use conventional Play/Pause action icons (`Play` for idle/paused, `Pause` for playing), action-oriented accessibility labels and tooltips (`Play`, `Pause`, `Resume`), disabled button state during active transitions, and retained active-row highlighting plus a separate animated equalizer indicator beside the playing track title.
- **Automated verification (Task 008-B-R1)**:
  - Expanded `tests/unit/musicPlayOnce.test.ts` (+4 tests: independent per-climate track orders + omitted shuffle default, live track-order changes preserving active playback and Play-once history, active-track pause/resume without restarting or resetting Play-once history, and `resolveTrackClickAction()` state matrix) and updated remote/store fixtures (`tests/unit/remoteCommand.test.ts` explicitly rejects obsolete `'toggle-shuffle'`).
  - `npm run test`: **51 files, 495 passed** (+4 new tests over Task 008-B's 491; +19 over `b34ec94`'s 476).
  - `npm run typecheck`: **Pass (0 errors)**.
  - `node --check remote/remote.js`: **Pass (0 syntax errors)**.
  - ESLint on all 28 touched/new TS/TSX files: **0 errors, 0 warnings**.
  - `npm run build`: **Pass** (`out/main/index.js` `280.63 kB`, `out/preload/index.js` `5.31 kB` unchanged, renderer clean; only pre-existing `youtube-api.ts` chunk warning).
- **Remaining runtime verification (pending owner manual acceptance — Electron not launched during task, per Development Lesson 001)**:
  - Verify per-climate `Track order` (`In order` / `Shuffle`) across climate switches, live order changes during Play once, active-track row Play/Pause/Resume toggling + separate animated equalizer indicator, absence of global Shuffle on desktop and remote, and persistence/export/import round trips in `ambora-dev`.

### Task 008-B & 008-B-R1 — Runtime Acceptance (2026-12-01)

- All fourteen manual acceptance checks and 495 automated tests passed at checkpoint `3190218`.

### Task 008-C — Media Management Improvements (F09, F11, F12) (2026-12-01)

- **Scope & attribution (`dev/media-management`, from `3190218`)**:
  - Implemented backlog items `F09` (Custom Collect Media destination), `F11` (Show audio file in Explorer), and `F12` (Remember last audio picker directory), selectively adapted from community contributions by **Elettrico** (`elettrico/feature/general-controls-and-mixer`, including commit `a95054d`, and `elettrico/feature/climate-card-controls`) without merging contributor branches or adopting unguarded IPC handlers.
  - Preserved all Task 001–008-B safeguards, zero new npm dependencies, development profile isolation, portable backup/restore semantics, and `sandbox: true` / `contextIsolation: true` / `nodeIntegration: false` preload discipline.
- **Key changes**:
  - **F09 — Custom Collect Media destination (`src/main/collectCampaignMedia.ts`, `src/main/profile.ts`, `src/main/index.ts`, `src/preload/index.ts`, `src/preload/index.d.ts`, `src/shared/types.ts`, `src/renderer/src/store/campaignStore.ts`, `src/renderer/src/components/CollectMediaDialog.tsx`, `src/renderer/src/components/Sidebar.tsx`)**:
    - Extended the Collect Media dialog (extracted into `CollectMediaDialog.tsx`) with two destination options: **Ambora managed folder** (existing default) and **Choose destination folder**.
    - Added guarded `campaign:get-collect-destination` (previews default managed path) and `campaign:pick-collect-destination` (opens native main-process directory picker, validates the parent directory via `lstat`/`realpath` and dev/prod profile isolation via `assertPathOutsideProductionProfileInDev()`, computes a collision-safe dedicated campaign folder name `<Sanitized Campaign> - Media`, and mints an opaque single-use `destinationToken` bound to the campaign ID and verified parent `realpath`).
    - Extended `campaign:collect-media` to accept only an optional `{ destinationToken }` (rejecting unrestricted renderer-supplied destination paths, forged/expired/replayed tokens, and cross-campaign tokens), creating the dedicated folder atomically (`mkdir` without `recursive`, retrying `-2`, `-3`, … on `EEXIST`), organizing copies under `music`, `ambient`, and `soundboard` subdirectories (retaining `music`/`ambient`/`sfx` in default managed mode), and reusing exclusive file creation (`O_EXCL | O_NOFOLLOW`), containment verification, `dev`/`ino` ownership verification, safe partial-file cleanup, duplicate-source deduplication, partial-failure reporting, playback continuity (`AmbientEngine.remapLocalPaths`), and actual `destinationPath` display before collection and in the completion summary.
    - Cancellation leaves campaign references untouched and creates no files or directories (nor are empty directories created when zero copyable local files exist).
  - **F11 — Show audio file in Explorer (`src/main/showAudioInFolder.ts`, `src/main/index.ts`, `src/renderer/src/lib/showAudioInFolder.ts`, `src/renderer/src/components/TrackListItem.tsx`, `src/renderer/src/components/AmbientLayerRow.tsx`, `src/renderer/src/components/Soundboard.tsx`)**:
    - Added narrowly scoped, guarded `audio:show-in-folder` IPC handler invoking Electron's `shell.showItemInFolder()` only after `validateLocalAudioPath()` passes and filesystem verification confirms an existing regular file (and, if symlinked, confirms the resolved target is also a regular file matching `validateLocalAudioPath()`). Introduced no generic shell execution or external URL opening capability.
    - Added unobtrusive `Show in folder` (`FolderOpen`) actions on local music tracks (omitted for YouTube tracks), ambient clips, and soundboard sounds (preserving `<RelinkSoundWarning>` and relink functionality), reporting missing/inaccessible files cleanly via toast notifications.
  - **F12 — Remember last audio picker directory (`src/main/audioPicker.ts`, `src/main/index.ts`, `src/renderer/src/lib/validateLocalAudio.ts`, `src/renderer/src/components/AddTrackDialog.tsx`, `src/renderer/src/components/AmbientLayerRow.tsx`, `src/renderer/src/components/Soundboard.tsx`)**:
    - Implemented guarded native audio pickers (`audio:pick-files`, `audio:pick-folder`) backed by lazily resolved `<userData>/ambora-data/last-audio-directory.txt` inside the isolated application profile (excluded from `.ambora` exports and `.ambora.zip` backups, and never overwritten by campaign import/export, media relocation, custom Collect Media destination selection, or dialog cancellation).
    - Applied consistently across music (`AddTrackDialog`), ambient clips (`AmbientLayerRow`), soundboard file selection, soundboard single-file relinking (`RelinkSoundWarning`), and soundboard recursive folder import (`Add folder`), using the existing `SUPPORTED_AUDIO_EXTENSIONS` policy, preserving multiple-file selection and drag-and-drop, falling back cleanly to existing OS `music` → `home` directories when the remembered folder is unavailable, and enforcing bounded recursive folder enumeration (`maxDepth: 16`, `maxEntriesVisited: 10_000`, `maxFiles: 500`), local-path validation, and symlink/junction skipping + realpath containment.
- **Automated verification (Task 008-C)**:
  - Added `tests/unit/mediaManagement.test.ts` (13 tests) and expanded `tests/unit/preloadBridge.test.ts` (+5 API key assertions & custom destination token forwarding) and `tests/unit/startupBootstrap.test.ts` (+5 guarded IPC channels & 1 end-to-end token-binding/rejection test).
  - `npm run test`: **52 files, 509 passed** (+14 new tests over `3190218`'s 495).
  - `npm run typecheck`: **Pass (0 errors)** (`tsconfig.node.json` & `tsconfig.web.json`).
  - ESLint on all 21 touched/new TS/TSX files: **0 errors, 0 warnings**.
  - `npm run build`: **Pass** (`out/main/index.js` `304.07 kB`, `out/preload/index.js` `5.94 kB` — `require("electron")` only with 32 scoped `window.api` keys, renderer clean; only pre-existing `youtube-api.ts` chunk warning).
- **Remaining runtime verification (pending owner manual acceptance — Electron not launched during task, per Development Lesson 001)**:
  - Verify live native Electron 45 directory/file dialogs, Windows Explorer `shell.showItemInFolder()` reveal & file selection, custom Collect Media end-to-end collection & playback continuity, cancellation without side effects, remembered audio picker persistence across app restarts, missing-directory fallback, drag-and-drop & recursive Add folder import, and zero writes to the production profile in `ambora-dev`.

### Task 008-C — Runtime Acceptance & Follow-Up Identification (2026-12-01)

- All nine Task 008-C manual acceptance categories passed on `dev/media-management`, including remembered audio picker fallback when its directory is renamed.
- Owner identified one pre-existing session-diagnostics limitation: renaming a folder containing referenced campaign audio correctly flags missing files, but restoring the original folder name leaves missing-audio indicators stuck until application restart, even when switching campaigns (addressed in Task 008-C-R1).

### Task 008-C-R1 — Media Availability Recovery (2026-12-01)

- **Root causes confirmed**:
  1. `diagnosticsStore.ts` keeps a session-scoped `probed: Set<string>` checked by `ClimateGrid.tsx`, `ClimateDetail.tsx`, and `Soundboard.tsx`, preventing previously probed assets from being rechecked during the same session even after switching campaigns.
  2. Probe-success paths in `ClimateGrid.tsx`, `ClimateDetail.tsx`, and `Soundboard.tsx` only cleared `source: 'probe'` diagnostics, leaving missing-file `source: 'playback'` diagnostics (e.g., `Audio error (code 4)` / `Audio file is missing`) stuck even after a file became readable again.
  3. `AudioEngine.ts` did not clear `unplayable` on successful local track load and retained `failedTrackIds` for the active climate until reactivation/idle.
- **Changes** (zero new dependencies, zero new IPC channels, zero filesystem watchers, remembered audio picker untouched):
  - Added `src/renderer/src/lib/mediaAvailability.ts` providing `revalidateUnavailableCampaignMedia()` (rechecks only previously unavailable local music, ambient clips, and soundboard sounds on campaign switch), `refreshCampaignMediaAvailability()` (explicitly rechecks all local assets for a campaign), and `shouldClearDiagnosticOnProbeSuccess()` (clears `probe` diagnostics and missing/access/load `playback` diagnostics while preserving genuine Chromium decode-only failures such as `MEDIA_ERR_DECODE` / `(code 3)` / `EncodingError`). Deduplicates identical paths per pass via existing bounded `probeLocalTrack()`, prevents overlapping manual refreshes, supersedes stale async runs, discards results for assets removed or relinked mid-refresh, and never modifies campaign paths or interrupts live playback.
  - Updated `src/renderer/src/audio/AudioEngine.ts` to add non-disruptive `clearFailedTrackIds()` and clear `unplayable` / `failedTrackIds` when a track loads successfully.
  - Wired automatic campaign-switch revalidation of previously unavailable local assets in `src/renderer/src/App.tsx`, added a **Refresh media availability** action with concise toast summary to the campaign menu in `src/renderer/src/components/Sidebar.tsx`, and unified probe-success diagnostic clearing in `ClimateGrid.tsx`, `ClimateDetail.tsx`, and `Soundboard.tsx`. Existing `useRemoteSync.ts` `useDiagnosticsStore` subscriptions automatically synchronize soundboard availability recovery to connected phone remotes.
- **Automated verification (Task 008-C-R1)**:
  - Added `tests/unit/mediaAvailability.test.ts` (5 tests covering campaign-switch recovery of missing music/ambient/soundboard assets without re-probing healthy files or mutating paths, explicit full refresh with path deduplication & newly missing detection, desktop `climateAudioIssues` & remote `toRemoteCampaigns` updates, clearing probe/missing-file playback diagnostics while preserving Chromium decode-only failures, overlapping/superseded/relinked async guards, and non-disruptive `AudioEngine.clearFailedTrackIds`).
  - `npm run test`: **53 files, 514 passed** (+5 new tests over Task 008-C's 509).
  - `npm run typecheck`: **Pass (0 errors)**.
  - ESLint on all 8 R1-touched/new TS/TSX files: **0 errors, 0 warnings**.
  - `npm run build`: **Pass** (`out/main/index.js` `304.07 kB` unchanged, `out/preload/index.js` `5.94 kB` unchanged, renderer clean; only pre-existing `youtube-api.ts` chunk warning).
- **Remaining runtime verification (pending owner manual acceptance — Electron not launched during task, per Development Lesson 001)**:
  - Verify renaming and restoring a campaign audio folder within one session clears missing-audio indicators on both campaign switch and manual **Refresh media availability** across desktop cards/lists and connected browser remote without interrupting live playback.

### Task 008-C & 008-C-R1 — Runtime Acceptance (2026-12-01)

- All twelve manual acceptance categories and 514 automated tests passed at checkpoint `5eb3e92`.

### Task 008-D — Final Usability Improvements (F10, F14, F15) (2026-12-01)

- **Scope & attribution (`dev/usability-polish`, from `5eb3e92`)**:
  - Implemented backlog items `F10` (Search active campaign), `F14` (Confirm reset saved positions), and `F15` (Audio checking progress), selectively adapted from community contributions by **Elettrico** (`elettrico/feature/general-controls-and-mixer`, commit `d957bda`, and `elettrico/feature/climate-card-controls`).
  - Zero new npm dependencies, zero main-process or preload IPC expansion, zero filesystem indexing, zero remote search, no blocking campaign loading overlays, and development profile isolation preserved.
- **Key changes**:
  - **F10 — Search active campaign (`src/renderer/src/lib/campaignSearch.ts`, `src/renderer/src/lib/soundboardShortcuts.ts`, `src/renderer/src/components/CampaignSearch.tsx`, `src/renderer/src/App.tsx`, `src/renderer/src/components/Sidebar.tsx`, `src/renderer/src/components/CampaignView.tsx`, `src/renderer/src/components/ClimateGrid.tsx`, `src/renderer/src/components/ClimateDetail.tsx`, `src/renderer/src/components/TrackList.tsx`, `src/renderer/src/components/TrackListItem.tsx`, `src/renderer/src/components/AmbientLayerList.tsx`, `src/renderer/src/components/AmbientLayerRow.tsx`, `src/renderer/src/components/AmbientPresetToolbar.tsx`, `src/renderer/src/components/Soundboard.tsx`)**:
    - Added a compact collapsible `Search campaign` section in the sidebar (accessible across both `Campaigns` and `Live` sidebar modes) scoped strictly to the active campaign.
    - Indexes climate names, music track titles, ambient layer names, ambient clip titles, named ambience presets, soundboard sound names, and local filenames/paths (plus YouTube track URLs/IDs) with case-insensitive multi-term AND matching, minimum 3-character query threshold, category grouping, bounded scrollable results (`MAX_SEARCH_RESULTS = 40` with truncation notice), and disambiguating context (`climate · layer · parent/file`, full path tooltip) for identically named assets.
    - Wired global `Ctrl+F` (`Cmd+F` on macOS) to open and focus search, keyboard navigation (`ArrowUp`/`ArrowDown`/`Enter`), two-step `Escape` (clear query first, then close/blur), ARIA combobox/listbox semantics, and `shouldSuppressSoundboardShortcut()` protection preventing accidental soundboard hotkeys while typing, navigating search results, or interacting with modal dialogs.
    - Selecting a result navigates cleanly to the corresponding climate and `Music` or `Ambient` tab (scrolling/highlighting target tracks, layers, expanded clips, or the preset toolbar) or reveals/scrolls to the matching soundboard item without starting audio, changing the active playback climate, modifying configuration, or applying presets automatically.
  - **F14 — Confirm reset saved positions (`src/renderer/src/lib/resetPositionsDialog.ts`, `src/renderer/src/components/ResetPositionsDialog.tsx`, `src/renderer/src/components/Sidebar.tsx`)**:
    - Added an `AlertDialog` confirmation step to the existing **Reset saved positions** button explaining that saved playback positions and play-once history will be reset without interrupting currently playing audio.
    - Canceling has zero effect; confirming invokes the existing `audioEngine.resetClimatePositions()` unchanged.
  - **F15 — Audio checking progress (`src/renderer/src/store/diagnosticsStore.ts`, `src/renderer/src/lib/mediaAvailability.ts`, `src/renderer/src/store/campaignStore.ts`, `src/renderer/src/App.tsx`, `src/renderer/src/components/Sidebar.tsx`, `src/renderer/src/components/ClimateGrid.tsx`, `src/renderer/src/components/ClimateDetail.tsx`, `src/renderer/src/components/Soundboard.tsx`)**:
    - Consolidated campaign availability probing into `mediaAvailability.ts` (`checkCampaignMediaOnActivate`, `probeUnprobedCampaignMedia`, `revalidateUnavailableCampaignMedia`, `refreshCampaignMediaAvailability`) and removed the three competing mount probe loops from `ClimateGrid`, `ClimateDetail`, and `Soundboard`, eliminating redundant probes and competing scans while preserving all Task 008-C-R1 recovery behaviour and on-demand soundboard retry probes.
    - Added per-campaign `probeProgressByCampaign` state in `diagnosticsStore.ts` tracking actual deduplicated `completed` / `total` file counts across initial probing, automatic unavailable revalidation, and manual **Refresh media availability** without fabricating progress or triggering unnecessary remote synchronization messages (`useRemoteSync` subscribes only to `unplayable` changes).
    - Added an unobtrusive bottom progress bar (`role="progressbar"`, accessible labels and counts) inside each sidebar campaign row without introducing any blocking campaign loading overlay, clearing reliably on completion, failure, `AbortSignal` cancellation, campaign deletion, or supersession without clobbering newer or other-campaign checks.
- **Automated verification (Task 008-D)**:
  - Added `tests/unit/campaignSearch.test.ts` (6 tests), `tests/unit/resetPositionsConfirmation.test.ts` (2 tests), and expanded `tests/unit/diagnosticsStore.test.ts` (+1 test) and `tests/unit/mediaAvailability.test.ts` (+2 tests).
  - `npm run test`: **55 files, 525 passed** (+11 new tests over `5eb3e92`'s 514).
  - `npm run typecheck`: **Pass (0 errors)** (`tsconfig.node.json` & `tsconfig.web.json`).
  - ESLint on all 23 touched/new TS/TSX files: **0 errors, 0 warnings**.
  - `npm run build`: **Pass** (`out/main/index.js` `304.07 kB` unchanged, `out/preload/index.js` `5.94 kB` unchanged, renderer clean; only pre-existing `youtube-api.ts` chunk warning).
- **Remaining runtime verification (pending owner manual acceptance — Electron not launched during task, per Development Lesson 001)**:
  - Verify `Ctrl+F` search opening/focus/Escape, soundboard shortcut protection while typing/navigating search, multi-term matching across all categories including named ambience presets and paths, non-disruptive navigation to Music/Ambient tabs and hidden/compact/expanded Soundboard without altering playback or presets, Reset saved positions confirmation Cancel vs Confirm during active playback, and live campaign-row audio checking progress across initial probing, restored-folder revalidation on campaign switch, and manual Refresh media availability in `ambora-dev`.

### Task 008-D — Runtime Acceptance (2026-12-01)

- All six Task 008-D manual acceptance categories passed with **525 automated tests** across 55 test files at committed checkpoint `2b77f5e` (`Add campaign search, reset confirmation and audio checking progress`), followed by community review & backlog documentation checkpoint `50960cb`.

### Feature Freeze & Release Preparation Direction (2026-12-02)

- Following successful completion and acceptance of Task 008-D, the project owner declared a **feature freeze**.
- Development focus shifted to deploying a stable personal Windows production application (`Ambora Personal`) for actual campaign preparation and tabletop RPG sessions (`dev/release-preparation`, branched from `50960cb`).
- All deferred (`F01`, `F02`, `F13`, `F16–F19`) and proposed (`F21–F36`) gameplay features remain unapproved; unresolved technical investigations (`T01`, `T02`, `T05–T09`) remain open for their dedicated release-preparation tasks.

### Task 009-A — Independent Application Identity and Production Isolation (2026-12-02)

- **Scope (`dev/release-preparation`, from `50960cb`)**:
  - Addressed `T03` (application identity, profile isolation, update/publishing isolation — excluding Windows installer generation/installation) and `T04` (visible development application identity), together with safe packaged loopback network defaults ahead of Task 009-B remote protocol hardening.
  - Zero new gameplay features, zero dependency upgrades, zero speculative memory or crossfade changes, and zero automatic migration/modification of existing upstream or development user data.
- **Pre-modification collision investigation (`electron@45.5.0`, `electron-builder@26.18.0`, `app-builder-lib@26.18.0`, `electron-updater@6.8.11`, `@electron-toolkit/utils@4.0.0`)**:
  - Confirmed in `app-builder-lib/out/targets/nsis/NsisTarget.js` & `targetUtil.js` that default per-user `oneClick` NSIS installs into `%LOCALAPPDATA%\Programs\<package.json name>` (`APP_FILENAME`), derives `updaterCacheDirName` as `<name>-updater`, derives NSIS `APP_GUID` / Uninstall registry key / single-installer mutex as UUIDv5(`appId`), and uses `win.executableName` for both `<exe>.exe` and `Uninstall <exe>.exe`. Retaining `package.json` `name: "ambora"` or `com.ambora.app` would overwrite an installed upstream Ambora.
  - Confirmed in `app-builder-lib/out/publish/PublishManager.js` that merely omitting `publish:` in `electron-builder.yml` falls back to `package.json` `repository` and still emits `resources/app-update.yml`, whereas explicit `publish: null` suppresses `app-update.yml`, `latest.yml`, and all publishing.
  - Confirmed in `src/main/index.ts` and `src/renderer/index.html` that runtime Windows AUMID was still boilerplate `'com.electron'`, and `<title>Ambora</title>` overwrote `BrowserWindow`'s `title` option because no `page-title-updated` handler prevented it.
- **Key changes**:
  - **Independent identity (`src/main/appIdentity.ts`, `src/main/index.ts`, `src/renderer/index.html`, `package.json`, `package-lock.json`, `electron-builder.yml`)**:
    - Package & fork version: `name: "ambora-personal"`, `version: "0.10.0-personal.1"` (SemVer 2.0.0 traceable to upstream `0.10.0`; verified compatible with `app-builder-lib` Windows `VIProductVersion` `0.10.0.0` and `resedit` `FileVersion` `"0.10.0-personal.1"`), synchronized in `package-lock.json`; preserved `author: "Jonathan Leibiusky (@xetorthio)"`, `license: "MIT"`, `LICENSE`, and `THIRD_PARTY_NOTICES.md`; pointed `homepage`/`repository` to `https://github.com/Endimion75/ambora`.
    - Packaging (`electron-builder.yml`): `appId: io.github.endimion75.ambora` (NSIS UUIDv5 `d01df766-f426-52f9-a721-ac9904a45b91` vs upstream `4006573e-9072-5af6-8465-69d24432b71b`), `productName: Ambora Personal`, `win.executableName: ambora-personal`, `nsis.artifactName: ${name}-${version}-setup.${ext}`, `nsis.shortcutName: ${productName}`, `nsis.uninstallDisplayName: ${productName}`, `nsis.deleteAppDataOnUninstall: false`, `publish: null`.
    - Runtime identity (`src/main/appIdentity.ts`, `src/main/index.ts`): production `appName: "Ambora Personal"`, window title `"Ambora Personal v0.10.0-personal.1"`, Windows AUMID `"io.github.endimion75.ambora"`; development `appName: "Ambora Personal (DEV)"`, window title `"Ambora Personal (DEV)"`, Windows AUMID `"io.github.endimion75.ambora.dev"`. Added `win.on('page-title-updated', (e) => e.preventDefault())` and updated `src/renderer/index.html` `<title>` to `Ambora Personal` so HTML title updates cannot clobber the authoritative window title.
  - **Extended profile isolation (`src/main/profile.ts`, `src/main/collectCampaignMedia.ts`)**:
    - Extended `configureRuntimeProfile()` to isolate **both** packaged production (`%APPDATA%/ambora-personal` + `session-data`) and unpackaged development (`%APPDATA%/ambora-dev` + `session-data`) synchronously before `protocol.registerSchemesAsPrivileged()` and `app.whenReady()`, calling `app.setName()` before `app.setPath('userData' | 'sessionData')` and failing closed via `app.exit(1)` on any failure.
    - Protects all three profiles (original upstream `Ambora`/`ambora`, new `ambora-personal`, and `ambora-dev`) against lexical overlap, symbolic links, Windows directory junctions, non-directory blockers, and canonical `realpath` escapes without probing, migrating, or modifying foreign profiles.
    - Extended custom Collect Media destination validation (`assertSafeCustomCollectDestinationPath()` in `profile.ts` / `collectCampaignMedia.ts`) to block dev writes into both upstream `Ambora` and new `ambora-personal` profiles, and to block custom Collect Media destinations inside any Ambora application profile directory while continuing to permit all legitimate user-selected external folders and audio libraries.
  - **Disabled upstream updates and publishing (`src/main/autoUpdate.ts`, `electron-builder.yml`, `package.json`, `.github/workflows/release.yml`)**:
    - Added `AUTO_UPDATE_ENABLED = false` gate in `src/main/autoUpdate.ts` so `isAutoUpdateSupported()` returns `false` across all packaged and development platforms; `electron-updater`'s lazy `autoUpdater` getter is never accessed at runtime, no timers or network requests are scheduled, `update:get-status` returns `{ state: 'idle' }`, and `update:install` is a no-op (preserving clean structure for an optional future fork-specific updater).
    - Set `publish: null` in `electron-builder.yml`, added `--publish never` to all `dist*` npm scripts, and disabled automatic tag-triggered GitHub release creation/publishing in `.github/workflows/release.yml` (removed `push: tags`, restricted `permissions` to `contents: read`, fail-fast guard job).
  - **Safe packaged network defaults (`src/main/server.ts`)**:
    - Locked packaged production (`app.isPackaged === true`) in `resolveServerConfig()` to `127.0.0.1` (`allowLan: false`) on ports `3000–3009`, ignoring `AMBORA_DEV_*` environment variables, while retaining disjoint development loopback ports `3100–3109`, host browser remote access (`http://127.0.0.1:<port>`), and packaged desktop renderer compatibility (`http://localhost:<port>/desktop/`, `local-audio://` exact-origin CORS, YouTube embedding, trusted navigation, and IPC sender validation).
- **Automated verification (Task 009-A — no Windows installer generated or installed)**:
  - Added `tests/unit/appIdentityAndPackaging.test.ts` (5 tests) and updated/expanded `tests/unit/profile.test.ts`, `tests/unit/autoUpdate.test.ts`, `tests/unit/startupBootstrap.test.ts`, `tests/unit/serverPortFallback.test.ts`, and `tests/unit/mediaManagement.test.ts`.
  - `npm run test`: **56 files, 530 passed** (+5 net tests over `2b77f5e`'s 525; auto-update suite reshaped around disabled-by-default invariants while adding identity, production-isolation, custom-Collect-Media, and packaged-loopback live-bind tests).
  - `npm run typecheck`: **Pass (0 errors)** (`tsconfig.node.json` & `tsconfig.web.json`).
  - ESLint on all 12 touched/new TS files: **0 errors, 0 warnings**.
  - `npm run build`: **Pass** (`out/main/index.js` `307.56 kB`, `out/preload/index.js` `5.94 kB` unchanged, renderer clean; only pre-existing `youtube-api.ts` chunk warning).
  - Compiled `out/main/index.js` & `app-builder-lib` dry verification: verified `configureRuntimeProfile()` at line 7985 → `app.exit(1)` at 7989 → `registerSchemesAsPrivileged` at 7992 → `whenReady` at 8007; `setAppUserModelId` at 7943; `page-title-updated` at 7457; zero `com.electron` or `xetorthio` strings; `AppInfo` resolves `id: io.github.endimion75.ambora`, `productName: Ambora Personal`, `productFilename: ambora-personal`, `oneClickInstallDirName: ambora-personal`, `updaterCacheDirName: ambora-personal-updater`, `windowsWeirdVersion: 0.10.0.0`, `publish: null`.
- **Remaining verification (pending owner runtime acceptance — Electron not launched and installer not generated during task, per Development Lesson 001)**:
  - Verify live `npm run dev` displays `"Ambora Personal (DEV)"` window title (unoverwritten by HTML `<title>`), isolates `%APPDATA%/ambora-dev`, blocks custom Collect Media to both `%APPDATA%/Ambora` and `%APPDATA%/ambora-personal`, keeps loopback `127.0.0.1:3100`, and makes zero update network calls. Packaged NSIS installer generation, installation coexistence with upstream Ambora, and live packaged runtime verification remain gated on owner approval after Task 009-A/009-B review.

### Task 009-A — Runtime Acceptance (2026-12-02)

- All five Task 009-A manual acceptance categories and **530 automated tests** across 56 test files passed at committed checkpoint `08cda36`.

### Task 009-B — Targeted Security and Stability Acceptance (2026-12-02)

- **Scope (`dev/release-preparation`, from `08cda36`)**:
  - Feature freeze remained active; zero new gameplay features, zero dependency upgrades, zero speculative caching or audio-engine redesigns, and no Windows installer generated or installed.
  - Addressed `T01` (local loopback remote hardening), `T07` (ambient-to-music crossfade discrepancy, upstream Issue #84), `T08` (memory stability investigation & narrowly justified leak fixes, upstream Issue #85), `T05` (dependency exposure assessment), `T09` (community audit classification, upstream Issue #26), and `T02` (consolidated pre-installer security & stability acceptance).
- **1. T01 — Local remote security (`src/main/remoteSecurity.ts`, `src/main/server.ts`, `remote/remote.js`, `SECURITY.md`)**:
  - **Loopback-only binding**: Disabled the remaining development LAN opt-in (`AMBORA_DEV_ALLOW_LAN`) in `resolveServerConfig()` so both packaged production (`127.0.0.1:3000–3009`) and development (`127.0.0.1:3100–3109`) bind strictly to `127.0.0.1` (`allowLan: false`). Phone/tablet LAN access, pairing, authentication, and HTTPS/TLS remain intentionally deferred.
  - **HTTP `Host` validation & Express hardening**: Disabled `x-powered-by`, kept `trust proxy: false` (never trusting `X-Forwarded-Host` / `X-Forwarded-Proto` / `Forwarded`), and added `validateLoopbackHostHeader()` rejecting missing, malformed, foreign, IPv6, or wrong-port `Host` headers (`403 Forbidden`, `Cache-Control: no-store`) to prevent DNS rebinding and cross-port confusion.
  - **WebSocket upgrade hardening**: Switched `WebSocketServer` to `{ noServer: true, maxPayload: 16384 }` with explicit `server.on('upgrade')` validation via `validateWebSocketUpgradeRequest()` requiring approved loopback `Host` (`403`), exact `'/'` endpoint (`404`), exact same-origin canonical `http://<host>` `Origin` header (`403`, rejecting missing, `'null'`, malformed, `https:`, path-bearing, foreign, and host/port-mismatched origins), and connection cap (`MAX_WS_CLIENTS = 8`, `503`). Rejected upgrades destroy the socket before `handleUpgrade()` runs and never receive cached state or execute commands.
  - **Proportionate runtime bounds**: Added per-connection `SlidingWindowRateLimiter` (`40` messages / `1000 ms`, closing with code `1008` on abuse — well above slider throttling bursts), `30 s` ping/pong heartbeat (`unref()`'d, cleared in `stopServer()`), and `1 MiB` `bufferedAmount` backpressure guard terminating stalled readers. Existing `validateRemoteCommand()` and `validateRemoteFullState()` invariants were preserved unchanged.
  - **Distinct remote vs desktop CSP**: Mounted packaged `/desktop` static files before remote security headers so the packaged desktop renderer retains its own YouTube/`local-audio://` `<meta>` CSP, while all browser remote routes receive `buildRemoteCspHeader(normalizedHost)` (`default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' ws://<host>; font-src 'none'; media-src 'none'; object-src 'none'; frame-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`), `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`, and `Cache-Control: no-store`.
  - **Remote DOM / attribute / CSS hygiene (`remote/remote.js`)**: Fixed both ambient-control `aria-label` attributes from `escapeHtml(layer.name)` to `escapeAttr(layer.name)`, added `escapeCssValue()` (`CSS.escape` with fallback) for all dynamic `data-layer-id` attribute selectors, sanitized `activeClimate.color` / `--card-color` via `safeColor()`, replaced raw `cssText` fade-bar styling with validated numeric `style.*` properties, added finite-number guards in `soundboardProgress()`, and guarded `icon()` with `hasOwnProperty` + numeric size coercion. Updated `SECURITY.md` to document the hardened local-only posture.
- **2. T07 — Ambient-to-music crossfade (`src/renderer/src/audio/AudioEngine.ts`)**:
  - Reproduced upstream [Issue #84](https://github.com/xetorthio/ambora/issues/84) in unit tests before modifying production code: switching from an actively playing ambient-only climate to a music climate passed `climate.crossfadeDuration` (`6 s`) to `ambient.startClimate(...)`, while passing fixed `FADE_IN_DURATION` (`1 s`) to `crossfadeManager.fadeChannel('A', ...)` and fade animations, and starting `YouTubeAGC` immediately.
  - Implemented the minimal correction in `AudioEngine.activateClimate()`: when transitioning from an actively playing, non-fading ambient-only climate (`previousState === 'ambient' && storeState.isPlaying && !storeState.isFadingToSilence`), use `climate.crossfadeDuration` consistently for ambient, incoming music, and outgoing/incoming fade animations, and defer `startYouTubeAGC()` / animation clearing into the fade completion callback. Preserved `1 s` `FADE_IN_DURATION` on cold-start from `idle` and from a paused ambient-only climate, plus pause/resume, music-to-music crossfades, Play-once, YouTube AGC, and soundboard ducking.
- **3. T08 — Memory stability investigation (`src/renderer/src/audio/AudioEngine.ts`, `src/renderer/src/audio/YouTubeAGC.ts`, `src/renderer/src/audio/CrossfadeManager.ts`)**:
  - Audited decoded audio caches (`AmbientEngine.bufferCache`, `SoundboardEngine.buffers`), pending `decoding` maps, timers/intervals, Zustand/IPC subscriptions (`useRemoteSync.ts` verified to invoke all 7 unsubscribe functions including `unsubSoundboard()`), Web Audio node lifecycles, and YouTube player/AGC lifecycles.
  - Distinguished intentional deduplicated session caches (`O(distinct local ambient/soundboard assets)`) and the intentional `YouTubePlayer` `orphanedContainers` cleanup boundary (retained until `goIdle()` / `stopMusicOnly()` / `activateAmbientOnly()` to work around YouTube IFrame API quirks) from three confirmed narrow resource leaks fixed in this task:
    1. `AudioEngine.loadAndPlayOnChannel()`: previously left the previous `NormalizationChain` (`GainNode` + `DynamicsCompressorNode` + `AnalyserNode`) connected to `channel.gainNode` when replacing an existing player on the same channel; now disposes and deletes any existing chain first.
    2. `YouTubeAGC.start()` / `stop()`: previously lacked a cancellation guard across `await navigator.mediaDevices.getDisplayMedia(...)`, allowing `stop()` during pending acquisition to leave an orphaned WASAPI loopback `MediaStream` and RAF loop active; added monotonic `startSeq` cancellation that stops all acquired tracks immediately if superseded or stopped.
    3. `CrossfadeManager.fadeChannel()`: previously did not delete finished channel entries from `activeFades` on completion timeout, retaining stale `VolumeController` references until the next fade on that channel; now deletes `channelId` inside the completion callback.
  - Controlled automated checks confirmed bounded cache size across repeated playback/activations and clean teardown of the three fixed lifecycles. Noted pre-existing `AudioLevelMeter.tsx` 60fps `requestAnimationFrame` loop while the Live mixer is visible (left unrefactored per scope constraints). Explicitly documented that **no 24-hour soak test has been performed**; provided a short Windows Task Manager / DevTools runtime measurement procedure for owner verification.
- **4. T05 — Dependency exposure assessment (live `npm audit` on `2026-12-02`)**:
  - `npm audit --omit=dev --json`: **0 vulnerabilities** across 230 production dependencies.
  - Shipped runtime binaries outside `npm audit --omit=dev`: `electron@45.5.0` (**0 known advisories**, Chromium M156, Node 24.x, supported through 2027-04-27); `ffmpeg-static@5.3.0` (FFmpeg `6.1.1-essentials_build-www.gyan.dev`, unpacked outside `app.asar`, strictly invoked via `execFile` with `shell: false`, validated local audio extensions only, no network URLs/protocols, bounded concurrency/timeouts, container/playlist guards from Task 002-D2). Packaged binary verification remains under Task 009-C (`T06`).
  - `npm audit --json` (full): **10 advisories total (2 Critical, 1 High, 7 Moderate)** — **all 10 are `dev: true` build/test/lint dependencies never bundled into the packaged app**: `vitest@4.0.18` + `@vitest/mocker@4.0.18` (1 Critical `GHSA-5xrq-8626-4rwp` requiring `@vitest/ui` which is not installed, 2 Moderate — headless `vitest run` only; upgrade to `4.1.x` blocked by host `npm@10.9.9` Arborist bug), `cross-spawn@7.0.6` (1 Critical `GHSA-ghv9-86vm-4v8m`, dev-only under `eslint` / `electron-builder`), `tar@7.5.24` (1 High, dev-only under `app-builder-lib` / `node-gyp`; Ambora's `.ambora.zip` uses `node:zlib` + `zipArchive.ts`), and `minimatch` + 5 propagated `electron-builder` packages (6 Moderate, build-time globs only; `npm audit fix --force` would downgrade `electron-builder` to `24.13.3` and was not run). No dependency changes required for personal local-only release.
- **5. T09 — Community audit classification ([Issue #26](https://github.com/xetorthio/ambora/issues/26))**:
  - **Already addressed**: Renderer sandboxing & preload least privilege (`002-C1`), Electron `45.5.0` upgrade (`002-C2`), `local-audio://` exact `initiatorOrigin` CORS (`002-C2-R2`), navigation/popup/permission/display-media guards (`002-D1`), IPC sender/frame validation & FFmpeg bounds (`002-D2`), campaign/archive integrity & atomic persistence (`002-D2-B`, `007`), independent fork identity & disabled upstream auto-updater (`009-A`), loopback-only remote hardening + Host/Origin/CSP/rate/heartbeat/buffer limits + `remote.js` escaping (`009-B`), ambient-to-music crossfade (`009-B`), and proven `NormalizationChain` / `YouTubeAGC` / `CrossfadeManager` leak fixes (`009-B`).
  - **Material release blockers**: None remaining for personal local-only Windows installer testing.
  - **Acceptable documented limitations**: LAN remote intentionally disabled/deferred; unsigned personal Windows installer (SmartScreen prompt expected); no 24-hour soak test yet; `YouTubePlayer` `orphanedContainers` retained until playback mode exit; `AudioLevelMeter` 60fps RAF while Live mixer is open; `ffmpeg-static` FFmpeg 6.1.1 on user's local audio files; dev-only `npm audit` advisories.
  - **Deferred improvements**: LAN remote pairing/auth (`T01` LAN phase), decoded `AudioBuffer` cache memory budgets (`T08`/`T09`), user-facing diagnostic export (`T09`), remote synchronization coalescing (`F16`), cold-start performance measurement (`T09`), incremental `AudioEngine` refactoring (`T09`), and packaged FFmpeg/OS-level verification (`T06` / Task 009-C).
- **6. T02 — Automated verification (Task 009-B — no Windows installer generated)**:
  - Added `tests/unit/remoteSecurity.test.ts` (7 tests), `tests/unit/ambientToMusicCrossfade.test.ts` (3 tests), `tests/unit/memoryStability.test.ts` (3 tests), and updated `tests/unit/serverPortFallback.test.ts` (dev `AMBORA_DEV_ALLOW_LAN` now asserts loopback-only).
  - `npm run test`: **59 files, 543 passed** (+13 tests over `08cda36`'s 530).
  - `npm run typecheck`: **Pass (0 errors)** (`tsconfig.node.json` & `tsconfig.web.json`).
  - `node --check remote/remote.js`: **Pass (0 syntax errors)**.
  - ESLint on all 9 touched/new TS files: **0 errors, 0 warnings**.
  - `npm run build`: **Pass** (`out/main/index.js` `315.89 kB`, `out/preload/index.js` `5.94 kB` unchanged, renderer clean; only pre-existing `youtube-api.ts` chunk warning). Verified `dist/` was not generated.
- **Remaining verification (pending owner runtime acceptance — Electron not launched and installer not generated during task, per Development Lesson 001)**:
  - Task 009-B live `ambora-dev` checks: host browser remote on `http://127.0.0.1:3100` (controls, CSP with zero console errors, no LAN binding even with `AMBORA_DEV_ALLOW_LAN=1`), audible ambient-to-music crossfade using destination `crossfadeDuration` vs `1 s` cold-start, YouTube AGC and soundboard ducking intact, and short Windows Task Manager / DevTools memory check across idle + repeated climate activations.
  - Packaged Windows NSIS installer generation, installation coexistence with upstream Ambora, packaged `/desktop/` + YouTube + `local-audio://` + bundled FFmpeg verification (`T03`, `T06`, `T02`) remain scheduled for **Task 009-C**.

### Task 009-B — Runtime Acceptance (2026-12-02)

- All five Task 009-B manual acceptance categories and **543 automated tests** across 59 test files passed at committed checkpoint `8e2cd42`.
- **Owner Windows runtime memory measurements (`T08` short test)**:
  - Initial idle: **300 MB**
  - After 5 minutes idle: **250 MB**
  - After repeated playback: **500 MB**
  - After 2 minutes idle: **327 MB**
  - No release-blocking memory behaviour was observed during this short test. **Long-duration stability (e.g., 24-hour soak) remains unverified.**

### Task 009-C — Windows Release Candidate (2026-12-02)

- **Scope & pre-build verification (`dev/release-preparation`, clean `HEAD` `8e2cd4293fe1ad1ff4034c6b5ccf77b5abf99b0e`, release `0.10.0-personal.1`)**:
  - Feature freeze remained active; zero source edits, zero dependency upgrades, no installer executed or launched, and no commit/tag/publish performed.
  - Confirmed `package.json` and `package-lock.json` match (`ambora-personal@0.10.0-personal.1`), all `849` installed non-optional packages match `package-lock.json` (`102` optional platform-specific packages skipped, `0` mismatches), independent identity/profile settings remain intact (`io.github.endimion75.ambora`, `Ambora Personal`, `%APPDATA%/ambora-personal`, `%APPDATA%/ambora-dev`), publishing and automatic updates remain disabled (`publish: null`, `--publish never`, `AUTO_UPDATE_ENABLED = false`, `.github/workflows/release.yml` disabled), and dev/prod servers remain loopback-only (`127.0.0.1`).
- **Installer build**:
  - Executed `npm.cmd run dist:win -- --x64` (`electron-builder@26.18.0`, `electron@45.5.0`, `win32`/`x64`, NSIS `3.0.4.1`, `oneClick=true`, `perMachine=false`, `--publish never`). Succeeded with exit code `0` and zero source changes.
- **Artifact verification (completed — static/CLI inspection only; app NOT installed or launched)**:
  - **Installer artifact**: `dist/ambora-personal-0.10.0-personal.1-setup.exe`
    - Size: `149,631,425` bytes (`142.70 MiB`)
    - SHA-256: `0D651D4DE9EDC1C979F6EF039B566A443099FAE336EEC7900B49ECE4ADF168AA`
    - Architecture: `x86 (i386)` NSIS 3.0.4.1 one-click per-user wrapper installing the **`x64 (AMD64)`** application payload (`archs=x64`).
    - PE VersionInfo: `ProductName: Ambora Personal`, `FileVersion: 0.10.0-personal.1`, `ProductVersion: 0.10.0-personal.1`, `CompanyName: Jonathan Leibiusky`, `LegalCopyright: Copyright © 2026 Jonathan Leibiusky`.
  - **Unpacked application executable**: `dist/win-unpacked/ambora-personal.exe`
    - Size: `250,665,984` bytes (`239.05 MiB`)
    - SHA-256: `134663452C6DF0907F1148352ACAD8E8F98E4FB9C3A5DA04ED6BD72E6D813D26`
    - Architecture: `x64 (AMD64)`, PE VersionInfo `ProductName: Ambora Personal`, `InternalName: ambora-personal`, `FileVersion: 0.10.0-personal.1`, `ProductVersion: 0.10.0.0`, ASAR integrity resource embedded.
  - **Windows signing status**: `NotSigned` (unsigned local personal build) on installer, `ambora-personal.exe`, and unpacked `ffmpeg.exe`; Windows SmartScreen warning is expected on first run.
  - **Packaged `app.asar` (`44,081,946` bytes) & `resources/remote/`**:
    - Verified `out/main/index.js` (`315,891` B) and `out/preload/index.js` (`5,942` B) are byte-identical to build outputs; `out/renderer/index.html` (`2,233` B) and hashed JS/CSS/font assets present; `package.json` carries `ambora-personal@0.10.0-personal.1` and fork repository URL.
    - Verified compiled `out/main/index.js` contains `io.github.endimion75.ambora` and `ambora-personal`, has `isAutoUpdateSupported() { return false; }`, and contains zero `com.electron` or `xetorthio` strings.
    - Verified `resources/remote/` contains all 5 browser remote files (`index.html`, `logomark.svg`, `remote.css`, `remote.js`, `sound-icons.js`) byte-identical to repository `remote/`.
    - Verified **zero** update manifests (`app-update.yml`, `dev-app-update.yml`, `latest.yml`) anywhere in `dist/` or `app.asar`, and **zero** `.env` files, credentials, certificates, private campaign files (`campaigns.json`, `ambora-data`, `lufs-cache`, `.ambora`, `.ambora.zip`), `src/` sources, or user audio files. _(Minor non-blocking observation: inherited upstream `electron-builder.yml` `files:` exclusions omit `src/` but still pack benign repository files such as `docs/`, `tests/`, `website/`, and markdown docs inside `app.asar`; tracked as a low-priority future bundle-hygiene cleanup, not a release blocker.)_
  - **Unpacked FFmpeg (`dist/win-unpacked/resources/app.asar.unpacked/node_modules/ffmpeg-static/ffmpeg.exe`)**:
    - Architecture: `x64 (AMD64)`, unpacked outside `app.asar` matching `getFfmpegPath()`'s `app.asar` → `app.asar.unpacked` resolution.
    - Executed `-version`: confirmed `ffmpeg version 6.1.1-essentials_build-www.gyan.dev`.
    - Executed against a disposable 2-second 440 Hz PCM WAV fixture using Ambora's exact `-protocol_whitelist file -format_whitelist mp3,wav,ogg,flac,mov,aac,matroska` flags: probe exited `0` (`Stream #0:0: Audio: pcm_s16le, 44100 Hz, 1 channels`) and `ebur128=framelog=verbose` LUFS analysis exited `0` (`Integrated loudness: -14.0 LUFS`); disposable fixture removed immediately afterward.
  - **Expected install & production profile paths**:
    - Install directory (per-user one-click NSIS): `%LOCALAPPDATA%\Programs\ambora-personal\` (`ambora-personal.exe`, `Uninstall ambora-personal.exe`, NSIS UUIDv5 `d01df766-f426-52f9-a721-ac9904a45b91`, `deleteAppDataOnUninstall: false`).
    - Production profile: `%APPDATA%\ambora-personal` (`session-data`, `ambora-data`) — strictly separate from upstream `%APPDATA%\Ambora` and dev `%APPDATA%\ambora-dev`.
- **Remaining verification (installed runtime acceptance — NOT yet performed; production deployment NOT complete)**:
  - Owner must back up `%APPDATA%\Ambora` and `%APPDATA%\ambora-dev`, install `dist\ambora-personal-0.10.0-personal.1-setup.exe` alongside original Ambora, and complete live packaged runtime acceptance (identity, profile/Chromium isolation, packaged `http://localhost:3000/desktop/` & `http://127.0.0.1:3000` browser remote, local audio + YouTube + Windows AGC, packaged FFmpeg probing & LUFS normalization, persistence/restart, `.ambora` & `.ambora.zip` round trips with disposable test campaigns, and before/after integrity checks on upstream & dev profiles).
  - `T03`, `T06`, and final `T02` runtime acceptance remain **open** until owner packaged runtime verification completes.

### Task 009-D — Production Release Acceptance (2026-12-02)

- **Outcome**: **Tasks 009-C and 009-D completed.** **Ambora Personal `0.10.0-personal.1`** is **accepted for personal Windows production use**.
- **Accepted release provenance (source vs. documentation-only commits)**:
  - Built directly from accepted source checkpoint **`8e2cd42`** (`8e2cd4293fe1ad1ff4034c6b5ccf77b5abf99b0e`, 543 automated tests across 59 files).
  - Installer: `ambora-personal-0.10.0-personal.1-setup.exe`
  - SHA-256: `0D651D4DE9EDC1C979F6EF039B566A443099FAE336EEC7900B49ECE4ADF168AA`
  - Subsequent Task 009-C and Task 009-D updates are **documentation-only** (`PROJECT_LOG.md`, `BACKLOG.md`) with zero modifications to application code, dependencies, or packaging configuration.
- **Installed Windows runtime acceptance results (9 / 9 PASS)**:
  - **PASS** — Installation coexistence (installed alongside original Ambora without overwriting installation, shortcuts, or app entries).
  - **PASS** — Production identity (`Ambora Personal v0.10.0-personal.1`, `ambora-personal.exe`, independent identity).
  - **PASS** — Profile isolation (`%APPDATA%\ambora-personal` and `session-data` isolated from upstream and dev profiles).
  - **PASS** — Packaged remote (loopback-only packaged renderer and host browser remote on `127.0.0.1:3000`).
  - **PASS** — Audio engine (local music, ambience, crossfade, soundboard ducking, and YouTube playback with Windows AGC).
  - **PASS** — FFmpeg integration (packaged unpacked FFmpeg probing and LUFS normalization).
  - **PASS** — Persistence (campaign edits persisted across application restart).
  - **PASS** — Backup and restore (configuration-only `.ambora` export/import and portable `.ambora.zip` backup/restoration).
  - **PASS** — Final isolation verification (original Ambora and `ambora-dev` profiles verified unchanged before and after testing).
- **Backlog closures**:
  - **`T03`** completed (independent fork identity and verified Windows x64 installer).
  - **`T02`** and **`T06`** Windows-specific production acceptance completed (packaged loopback remote also verified under **`T01`**).
- **Remaining documented limitations**:
  - **Unsigned binaries**: Installer, `ambora-personal.exe`, and `ffmpeg.exe` are unsigned (`NotSigned`; Windows SmartScreen warning expected on first execution).
  - **Disabled LAN access**: Remote server remains strictly loopback-only (`127.0.0.1`); phone/tablet LAN access and pairing remain deferred (`T01`).
  - **Manual updates**: Automatic update checks and GitHub release publishing remain disabled; future updates are built and installed manually.
  - **Unverified long-duration memory stability**: Short Windows runtime testing passed (`300 → 250 → 500 → 327 MB`), but extended/24-hour soak testing has not been performed (`T08`).
  - **Untested macOS/Linux packaging**: Packaging and platform-specific runtime verification have only been performed on Windows x64 (`T06`).
- **Direction & ongoing feature freeze**:
  - The **feature freeze remains in effect**; all deferred (`F01`, `F02`, `F13`, `F16–F19`) and proposed (`F21–F36`) features remain unapproved.
  - Future development priorities will be informed by real campaign preparation and tabletop RPG gameplay experience with `Ambora Personal 0.10.0-personal.1`.

### Task 010 — Public Fork Documentation (2026-12-02)

- **Scope (`docs/fork-overview`, from production checkpoint `56456bb`; accepted installer source `8e2cd42`; release `0.10.0-personal.1`)**:
  - Strictly documentation-only task; feature freeze preserved with zero application code, dependency, packaging, workflow, or GitHub setting changes, and no installer builds, commits, or pushes.
  - Verified all documented features, compatibility semantics, and limitations directly against `upstream-baseline-0.10.0` (`25ae39d`), accepted source `8e2cd42`, `package.json`, `electron-builder.yml`, `SECURITY.md`, `BACKLOG.md`, and `PROJECT_LOG.md`.
- **Documentation updates**:
  - **`README.md`**: Rewritten as the public GitHub landing page for **Ambora Personal `0.10.0-personal.1`**, covering fork rationale, major improvements over upstream `0.10.0`, personal Windows production verification status, explicit limitations (loopback-only remote / disabled phone/tablet LAN access, disabled automatic updates, unsigned Windows binaries, no publicly downloadable installers, unverified macOS/Linux packaging), accurate fork build/dev instructions (`Endimion75/ambora`, Node.js `>= 22.12.0` per Electron `45.5.0`), usage overview, documentation index, MIT/FFmpeg notices, and upstream/community credits (`@xetorthio`, `@elettrico`, upstream Issues `#26`, `#84`, `#85`).
  - **`CHANGELOG.md`**: Preserved the complete upstream changelog verbatim and added `## [0.10.0-personal.1] - 2026-12-02` categorized under `Added`, `Changed`, `Fixed`, `Security`, and `Removed / Disabled`, distinguishing genuinely new capabilities from improvements to existing upstream features and documenting exact baseline provenance (`25ae39d`, including upstream PRs `#79`–`#81`).
  - **`docs/FORK_COMPARISON.md`** _(new)_: Comprehensive functional-area comparison between upstream Ambora `0.10.0` (`25ae39d`) and Ambora Personal `0.10.0-personal.1` (`8e2cd42`) documenting upstream behaviour, Ambora Personal behaviour, practical user benefit, limitations, origin/attribution, and task/commit/issue references across all functional, security, stability, and deployment areas, including a dedicated campaign format compatibility section detailing `.ambora` (v5) vs. `.ambora.zip` (`ambora-campaign-archive` v1) and explaining why round-tripping through upstream Ambora `0.10.0` is not lossless.
  - **Existing guide consistency fixes**:
    - `docs/SOUNDBOARD.md`: Updated to reflect loopback-only browser remote access, full soundboard pad visibility + fallback icons/labels in compact and remote views, Master × SFX mixer scaling, optional **Duck background audio**, **Show in folder** / media availability recovery, search/modal shortcut suppression, and both `.ambora` (optional path preservation) and `.ambora.zip` portable archive exports.
    - `docs/ARCHITECTURE.md`: Added release-accurate notes clarifying loopback-only host browser remote binding and disabled automatic updates (`AUTO_UPDATE_ENABLED = false`, `publish: null`).
    - `docs/RELEASING.md`: Added top status note clarifying that the inherited upstream automated release workflow and auto-updates are disabled in `0.10.0-personal.1` and local unsigned Windows builds are created manually via `npm run dist:win -- --x64`.
    - `CONTRIBUTING.md`: Updated repository clone/issue links to `Endimion75/ambora`, updated Node.js prerequisite to `22.12.0+` (matching Electron `45.5.0`), noted the active feature freeze, and replaced the broken link to nonexistent `CODE_OF_CONDUCT.md`.
- **Verification**:
  - Verified zero broken relative links, internal/cross-file Markdown anchors, or invalid GitHub URLs across all 10 checked Markdown documents.
  - Verified Prettier formatting (`prettier --check`) across all created and modified documentation files.
  - Verified zero personal filesystem paths, email addresses, private campaign data, or local machine identifiers in all new and modified public-facing docs.
  - Preserved `LICENSE`, `THIRD_PARTY_NOTICES.md`, `SECURITY.md`, and original MIT authorship intact.
- **Flagged existing repository observations (not rewritten in Git history)**:
  - `PROJECT_LOG.md` (earlier entries from Tasks 003, 004, 006, 008-A, 008-B) repeats a contributor's personal email address (copied from public Git commit metadata) five times; omitted from all new public-facing docs.
  - `PROJECT_LOG.md` records local development toolchain details (exact local Node/npm patch versions, short Windows memory observations, and two mentions of deferred physical iPhone testing) as historical engineering records; omitted from the new public-facing landing and comparison docs.
  - `QRCodePanel.tsx` still displays the sidebar section heading `"Connect Phone"` with a loopback URL/QR code (`http://127.0.0.1:<port>`), which is intentionally unreachable from phones over WiFi until LAN authentication is implemented (`T01`); documented accurately rather than modifying application code during the feature freeze.
  - `docs/RFC-ambient-layers.md`, `docs/RFC-soundboard.md`, `docs/DESIGN.md`, and `website/` remain historical upstream design/marketing documents and were intentionally left unchanged during this focused documentation pass.

## 10. Ambora Community Review (2026-12-01)

Independent functional inventory and targeted source inspection of the Ambora upstream repository, community forks, issues, and pull requests conducted on `2026-12-01`:

- **Upstream repository**: [https://github.com/xetorthio/ambora](https://github.com/xetorthio/ambora)
- **Upstream `main` status**: Remains at commit `25ae39d`, our original development baseline.
- **Pull requests reviewed**: **51 total** — 47 merged, 3 closed without merging, and **1 open** ([PR #82](https://github.com/xetorthio/ambora/pull/82) by Elettrico, which has already been substantially incorporated into our fork).
- **Issues reviewed**: **32 total** — 12 open and 20 closed.
- **Forks compared**: Six community forks and their available branches.
- **Scope & limitations**: This investigation was a functional inventory and targeted source inspection rather than a comprehensive line-by-line code audit. GitHub Discussions were not exhaustively reviewed.

### Contributor findings

| Contributor     | Finding                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Elettrico**   | Two branches with independent unmerged developments: `feature/climate-card-controls` (3 commits ahead; [PR #82](https://github.com/xetorthio/ambora/pull/82)) and `feature/general-controls-and-mixer` (10 commits ahead; documented in [BRANCH_IMPLEMENTATIONS.md](https://github.com/elettrico/ambora/blob/feature/general-controls-and-mixer/docs/BRANCH_IMPLEMENTATIONS.md)). Most relevant functionality has already been incorporated or scheduled. |
| **Jamster3000** | Individual track playback controls (PR #1), subsequently reimplemented upstream in PR #7. Already covered by our implementation.                                                                                                                                                                                                                                                                                                                          |
| **impy07**      | Linux Wayland screen capture changes (PR #4), superseded by upstream PR #6.                                                                                                                                                                                                                                                                                                                                                                               |
| **kscop-n1**    | `main` and eight additional branches identical to their corresponding upstream branches.                                                                                                                                                                                                                                                                                                                                                                  |
| **MightyMirko** | `main` identical to upstream.                                                                                                                                                                                                                                                                                                                                                                                                                             |
| **h-kurtz**     | Older upstream version without independent commits on `main`.                                                                                                                                                                                                                                                                                                                                                                                             |

### Backlog & technical outcomes recorded in `BACKLOG.md`

- **New proposed/deferred functional entries (`F21–F36`)**: Recorded 16 proposals with provisional priorities and explicit origin classification (community proposals from Issues [#36](https://github.com/xetorthio/ambora/issues/36), [#40](https://github.com/xetorthio/ambora/issues/40), [#45](https://github.com/xetorthio/ambora/issues/45), [#57](https://github.com/xetorthio/ambora/issues/57), [#71](https://github.com/xetorthio/ambora/issues/71), [#72](https://github.com/xetorthio/ambora/issues/72), [#73](https://github.com/xetorthio/ambora/issues/73), [#75](https://github.com/xetorthio/ambora/issues/75); owner/AI design discussion `F31`; AI proposals `F32`, `F33`). All entries remain unapproved until explicitly authorized by the project owner.
- **New technical & stability entries (`T07–T09`)**:
  - **T07** ([Issue #84](https://github.com/xetorthio/ambora/issues/84), High — investigate before release): Targeted inspection of our `AudioEngine.ts` at `5eb3e92` confirmed ambient transitions can use the configured climate crossfade duration while incoming music uses the fixed one-second `FADE_IN_DURATION`; runtime reproduction and intended transition semantics must be established before modifying code.
  - **T08** ([Issue #85](https://github.com/xetorthio/ambora/issues/85), High — stability investigation before release): Upstream Linux report of significant memory growth after ~23 hours idle; noted that `AmbientEngine` and `SoundboardEngine` hold decoded `AudioBuffer` caches without explicit memory budgets, without assuming our Windows build exhibits the reported leak — requires controlled measurements rather than speculative refactoring.
  - **T09** ([Issue #26](https://github.com/xetorthio/ambora/issues/26)): Preserved remaining community audit review areas cross-referenced against existing technical items (`T01`, `T02`, `T03`, `T06`, `T08`, `F16`) and completed Tasks 001/002, without assuming historical findings still apply.
- **Priority reassessment**: Reduced `F19` (Extend presets to include music settings — AI proposal, not an inherited contributor feature) from Medium to Low; retained `F01`/`F02` as deferred in favour of named ambience presets, `F10`/`F14`/`F15` at Task 008-D status, and `F13`/`F16`/`F17`/`F18` as deferred.

## Development Lesson 001 - Validate Before Implementing

Date: 2026-11-30
Origin: Task 002-C2 - Electron runtime upgrade

### What happened

Following the Electron 45 upgrade, local music playback
became silent due to Web Audio CORS restrictions.

The initial compatibility fix introduced strict HTTP Origin
header validation without first verifying which request
properties Electron actually exposes at runtime.

All automated tests passed, but legitimate audio requests
were rejected because the Origin header was absent.

A subsequent investigation identified `request.initiatorOrigin`
as the appropriate Electron 45 native mechanism, and focused
runtime testing verified that Electron provides `initiatorOrigin`
reliably for local music (MP3 and WAV), ambient, soundboard,
crossfading, LUFS normalisation and local file import.

### Lessons learned

- Version-specific official documentation must be reviewed
  before designing compatibility fixes.
- Investigate native framework APIs before implementing
  alternative solutions.
- Explicitly identify and validate technical assumptions.
- Mocked unit tests cannot establish actual runtime behaviour.
- Gather diagnostic evidence before attempting corrections.
- Separate compatibility fixes from security hardening where
  practical to reduce the number of variables.
- Independent AI reviews must challenge assumptions, not
  merely review implementation quality.
- Avoid unnecessary implementation cycles that consume
  owner time and AI usage credits.

### Mandatory workflow for future development tasks

1. RESEARCH
   Review official documentation for the exact installed
   library versions, relevant breaking changes and native APIs.

2. INVESTIGATE
   Examine the existing implementation and establish the
   actual problem before proposing modifications.

3. VALIDATE
   Identify assumptions and verify critical runtime behaviour
   through targeted diagnostics or minimal experiments.

4. DESIGN
   Compare available approaches and justify the smallest
   suitable solution, including security implications.

5. IMPLEMENT
   Make focused changes supported by the collected evidence.

6. VERIFY
   Perform automated tests, independent review where warranted,
   and actual runtime acceptance testing.

7. DOCUMENT
   Record decisions, evidence, limitations and lessons learned.

### Definition of done

Passing automated tests alone is not sufficient for accepting
changes that depend on external library runtime behaviour.

Distinguish between verified facts, assumptions, hypotheses
and unresolved uncertainties throughout the development process.

This workflow applies to both implementation agents and
independent reviewers.
