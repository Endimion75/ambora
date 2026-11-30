import { EventEmitter } from 'node:events'
import { execFileSync, type ChildProcess } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  BrowserWindow,
  IpcMainEvent,
  IpcMainInvokeEvent,
  WebContents,
  WebFrameMain,
} from 'electron'
import {
  createTrustedIpcEventGuard,
  registerGuardedIpcHandle,
  registerGuardedIpcOn,
  type DesktopNavigationPolicy,
} from '../../src/main/windowSecurity'
import {
  SUPPORTED_AUDIO_EXTENSIONS,
  audioMimeForPath,
  validateLocalAudioPath,
} from '../../src/main/localAudioPath'
import {
  FFMPEG_FORMAT_WHITELIST,
  FFMPEG_PROTOCOL_WHITELIST,
  getFfmpegPath,
} from '../../src/main/ffmpegPaths'
import {
  __resetAudioProbeForTests,
  __setAudioProbeConfigForTests,
  buildFfmpegProbeArgs,
  probeAudioFile,
} from '../../src/main/audioProbe'
import {
  __resetLufsQueueForTests,
  __setLufsAnalyzeConfigForTests,
  analyzeLufs,
  buildFfmpegLufsArgs,
  cancelLufs,
} from '../../src/main/lufsAnalyze'
import { getLocalFileDuration } from '../../src/renderer/src/lib/utils'
import { probeLocalTrack } from '../../src/renderer/src/audio/probeTrack'

const DEV_POLICY: DesktopNavigationPolicy = {
  trustedOrigin: 'http://127.0.0.1:5173',
  isPackaged: false,
}

const PROD_POLICY: DesktopNavigationPolicy = {
  trustedOrigin: 'http://localhost:3000',
  isPackaged: true,
}

function makeMockFrame(overrides: Partial<WebFrameMain> = {}): WebFrameMain {
  const frame = {
    isDestroyed: vi.fn(() => false),
    detached: false,
    origin: DEV_POLICY.trustedOrigin,
    url: `${DEV_POLICY.trustedOrigin}/`,
    parent: null,
    top: null as WebFrameMain | null,
    ...overrides,
  }
  if (!('top' in overrides)) {
    frame.top = frame as unknown as WebFrameMain
  }
  return frame as unknown as WebFrameMain
}

function makeMockWindow(mainFrame = makeMockFrame()): {
  win: BrowserWindow
  wc: WebContents
  mainFrame: WebFrameMain
} {
  const wc = {
    isDestroyed: vi.fn(() => false),
    mainFrame,
  } as unknown as WebContents
  const win = {
    isDestroyed: vi.fn(() => false),
    webContents: wc,
  } as unknown as BrowserWindow
  return { win, wc, mainFrame }
}

function makeFakeChild(options: { pid?: number } = { pid: 12345 }): {
  child: ChildProcess
  stderr: PassThrough
  kill: ReturnType<typeof vi.fn>
} {
  const emitter = new EventEmitter() as EventEmitter & {
    pid: number | undefined
    exitCode: number | null
    signalCode: NodeJS.Signals | null
    stderr: PassThrough
    kill: ReturnType<typeof vi.fn>
  }
  const stderr = new PassThrough()
  const kill = vi.fn(() => true)
  emitter.pid = options.pid
  emitter.exitCode = null
  emitter.signalCode = null
  emitter.stderr = stderr
  emitter.kill = kill
  return { child: emitter as unknown as ChildProcess, stderr, kill }
}

describe('IPC sender and frame validation', () => {
  it('allows the trusted desktop main frame in dev and packaged /desktop routes', () => {
    const devWin = makeMockWindow()
    const devGuard = createTrustedIpcEventGuard({
      policy: DEV_POLICY,
      getMainWindow: () => devWin.win,
    })
    expect(
      devGuard({ sender: devWin.wc, senderFrame: devWin.mainFrame } as IpcMainInvokeEvent),
    ).toBe(true)

    const prodFrame = makeMockFrame({
      origin: PROD_POLICY.trustedOrigin,
      url: 'http://localhost:3000/desktop/',
    })
    const prodWin = makeMockWindow(prodFrame)
    const prodGuard = createTrustedIpcEventGuard({
      policy: PROD_POLICY,
      getMainWindow: () => prodWin.win,
    })
    expect(
      prodGuard({ sender: prodWin.wc, senderFrame: prodWin.mainFrame } as IpcMainInvokeEvent),
    ).toBe(true)
  })

  it('rejects missing, destroyed, detached, foreign, subframe, non-desktop packaged, and throwing frames', () => {
    const prodFrame = makeMockFrame({
      origin: PROD_POLICY.trustedOrigin,
      url: 'http://localhost:3000/desktop/',
    })
    const { win, wc } = makeMockWindow(prodFrame)
    const otherWin = makeMockWindow(prodFrame)
    const subframe = makeMockFrame({
      origin: 'https://www.youtube.com',
      url: 'https://www.youtube.com/embed/abc',
      parent: prodFrame,
      top: prodFrame,
    })
    const destroyedFrame = makeMockFrame({ isDestroyed: vi.fn(() => true) })
    const detachedFrame = makeMockFrame({ detached: true })

    const guard = createTrustedIpcEventGuard({
      policy: PROD_POLICY,
      getMainWindow: () => win,
    })

    expect(guard(null as unknown as IpcMainInvokeEvent)).toBe(false)
    expect(guard({ sender: wc, senderFrame: null } as IpcMainInvokeEvent)).toBe(false)
    expect(guard({ sender: otherWin.wc, senderFrame: prodFrame } as IpcMainInvokeEvent)).toBe(false)
    expect(guard({ sender: wc, senderFrame: subframe } as IpcMainInvokeEvent)).toBe(false)
    expect(guard({ sender: wc, senderFrame: destroyedFrame } as IpcMainInvokeEvent)).toBe(false)
    expect(guard({ sender: wc, senderFrame: detachedFrame } as IpcMainInvokeEvent)).toBe(false)

    // Packaged phone-remote route `/` on same origin is rejected
    const remoteRouteFrame = makeMockFrame({
      origin: PROD_POLICY.trustedOrigin,
      url: 'http://localhost:3000/',
    })
    const remoteRouteWin = makeMockWindow(remoteRouteFrame)
    const remoteRouteGuard = createTrustedIpcEventGuard({
      policy: PROD_POLICY,
      getMainWindow: () => remoteRouteWin.win,
    })
    expect(
      remoteRouteGuard({
        sender: remoteRouteWin.wc,
        senderFrame: remoteRouteFrame,
      } as IpcMainInvokeEvent),
    ).toBe(false)

    // Unexpected Electron object-access exception fails closed
    const throwingFrame = makeMockFrame()
    Object.defineProperty(throwingFrame, 'origin', {
      get: () => {
        throw new Error('Object has been destroyed')
      },
    })
    const throwingWin = makeMockWindow(throwingFrame)
    const throwingGuard = createTrustedIpcEventGuard({
      policy: DEV_POLICY,
      getMainWindow: () => throwingWin.win,
    })
    expect(
      throwingGuard({ sender: throwingWin.wc, senderFrame: throwingFrame } as IpcMainInvokeEvent),
    ).toBe(false)
  })

  it('rejects unauthorized invoke calls and ignores unauthorized event messages without side effects', () => {
    const handles = new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown>()
    const listeners = new Map<string, (event: IpcMainEvent, ...args: unknown[]) => void>()
    const mockIpc = {
      handle: (ch: string, fn: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown) =>
        handles.set(ch, fn),
      on: (ch: string, fn: (event: IpcMainEvent, ...args: unknown[]) => void) =>
        listeners.set(ch, fn),
    }

    const handleSideEffect = vi.fn(() => 'ok')
    const onSideEffect = vi.fn()
    const denyGuard = (): boolean => false
    const allowGuard = (): boolean => true

    registerGuardedIpcHandle(mockIpc, 'test:deny-handle', denyGuard, handleSideEffect)
    registerGuardedIpcOn(mockIpc, 'test:deny-on', denyGuard, onSideEffect)
    registerGuardedIpcHandle(mockIpc, 'test:allow-handle', allowGuard, handleSideEffect)
    registerGuardedIpcOn(mockIpc, 'test:allow-on', allowGuard, onSideEffect)

    const ev = {} as IpcMainInvokeEvent & IpcMainEvent
    expect(() => handles.get('test:deny-handle')?.(ev, 'arg')).toThrow(/Unauthorized IPC invoke/)
    listeners.get('test:deny-on')?.(ev, 'arg')
    expect(handleSideEffect).not.toHaveBeenCalled()
    expect(onSideEffect).not.toHaveBeenCalled()

    expect(handles.get('test:allow-handle')?.(ev, 'arg')).toBe('ok')
    listeners.get('test:allow-on')?.(ev, 'arg')
    expect(handleSideEffect).toHaveBeenCalledOnce()
    expect(onSideEffect).toHaveBeenCalledOnce()
  })
})

describe('validateLocalAudioPath (Windows and POSIX)', () => {
  it('accepts ordinary absolute paths, spaces, Unicode, and all 10 supported extensions case-insensitively', () => {
    for (const ext of SUPPORTED_AUDIO_EXTENSIONS) {
      const upper = ext.toUpperCase()
      const winRes = validateLocalAudioPath(
        `D:\\RPG Music\\Taverne ÄÖÜ 日本語\\theme${upper}`,
        'win32',
      )
      expect(winRes).toEqual({
        ok: true,
        filePath: `D:\\RPG Music\\Taverne ÄÖÜ 日本語\\theme${upper}`,
        extension: ext,
      })

      const posixRes = validateLocalAudioPath(
        `/mnt/external/RPG Audio/Act 1: Tavern${upper}`,
        'linux',
      )
      expect(posixRes).toEqual({
        ok: true,
        filePath: `/mnt/external/RPG Audio/Act 1: Tavern${upper}`,
        extension: ext,
      })

      expect(audioMimeForPath(`file${upper}`)).not.toBe('application/octet-stream')
    }

    // Mapped drives, leading-dot dirs, internal dots, and non-existent paths validate cleanly
    expect(validateLocalAudioPath('Z:/Disconnected Drive/battle.mp3', 'win32')).toEqual({
      ok: true,
      filePath: 'Z:\\Disconnected Drive\\battle.mp3',
      extension: '.mp3',
    })
    expect(validateLocalAudioPath('C:\\.hidden\\Act 1.5\\tavern.theme.mp3', 'win32')).toEqual({
      ok: true,
      filePath: 'C:\\.hidden\\Act 1.5\\tavern.theme.mp3',
      extension: '.mp3',
    })
  })

  it('rejects non-strings, empty, relative, control/NUL, FFmpeg URIs, UNC, Windows devices, ADS, prohibited chars, trailing dots/spaces, and unsupported extensions', () => {
    const winBadInputs: unknown[] = [
      null,
      undefined,
      123,
      '',
      '   ',
      'track.mp3',
      '.\\track.mp3',
      'C:track.mp3',
      'C:\\music\\bad\0name.mp3',
      'C:\\music\\bad\nname.mp3',
      'http://evil.example/song.mp3',
      'https://evil.example/song.mp3',
      'file:///C:/music/song.mp3',
      'concat:C:\\music\\a.mp3|C:\\music\\b.mp3',
      'subfile,,start,0,end,10,,:C:\\music\\a.mp3',
      'pipe:0',
      'crypto:C:\\music\\a.mp3',
      'data:audio/mpeg;base64,AAAA',
      '\\\\evil-server\\share\\track.mp3',
      '//evil-server/share/track.mp3',
      '\\\\.\\PhysicalDrive0',
      '\\\\?\\C:\\music\\track.mp3',
      'C:\\music\\CON.mp3',
      'C:\\music\\nul.wav',
      'C:\\COM0\\track.mp3',
      'C:\\COM1\\track.mp3',
      'C:\\music\\COM\u00b9.mp3',
      'C:\\music\\com\u00b2.wav',
      'C:\\music\\COM\u00b3.ogg',
      'C:\\music\\LPT0.mp3',
      'C:\\music\\LPT9.flac',
      'C:\\music\\LPT\u00b9.flac',
      'C:\\music\\lpt\u00b2.mp3',
      'C:\\music\\LPT\u00b3.wav',
      'C:\\music\\bad<name>.mp3',
      'C:\\music\\bad"name".mp3',
      'C:\\dir|pipe\\track.mp3',
      'C:\\music\\what?.mp3',
      'C:\\music\\star*.mp3',
      'C:\\music\\track.mp3:hidden',
      'C:\\music\\track.mp3:$DATA',
      'C:\\music \\track.mp3',
      'C:\\music.\\track.mp3',
      'C:\\music\\sub . \\track.mp3',
      'C:\\music\\track.mp3.',
      'C:\\music\\track.mp3 ',
      'C:\\Users\\gm\\.ssh\\id_rsa',
      'C:\\Windows\\win.ini',
      'C:\\music\\playlist.m3u8',
      'C:\\music\\campaign.json',
      'C:\\music\\script.exe',
      'C:\\music\\noext',
    ]

    for (const input of winBadInputs) {
      expect(validateLocalAudioPath(input, 'win32').ok).toBe(false)
    }

    const posixBadInputs: unknown[] = [
      '',
      'relative/track.mp3',
      './track.mp3',
      '//network-host/share/track.mp3',
      'http://evil.example/song.mp3',
      'file:///tmp/song.mp3',
      'concat:/tmp/a.mp3|/tmp/b.mp3',
      '/tmp/bad\0.mp3',
      '/etc/passwd',
      '/tmp/playlist.m3u8',
    ]

    for (const input of posixBadInputs) {
      expect(validateLocalAudioPath(input, 'darwin').ok).toBe(false)
    }
  })
})

describe('FFmpeg security flags, resource bounds, and real binary verification', () => {
  const sampleWinPath = 'C:\\music\\tavern.mp3'
  const tempDirs: string[] = []

  afterEach(() => {
    vi.useRealTimers()
    __resetAudioProbeForTests()
    __resetLufsQueueForTests()
    while (tempDirs.length > 0) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true })
    }
  })

  it('builds fixed FFmpeg probe and LUFS arguments with protocol and format whitelists before -i', () => {
    const probeArgs = buildFfmpegProbeArgs(sampleWinPath)
    expect(probeArgs.indexOf('-protocol_whitelist')).toBeGreaterThan(-1)
    expect(probeArgs[probeArgs.indexOf('-protocol_whitelist') + 1]).toBe(FFMPEG_PROTOCOL_WHITELIST)
    expect(probeArgs.indexOf('-format_whitelist')).toBeGreaterThan(-1)
    expect(probeArgs[probeArgs.indexOf('-format_whitelist') + 1]).toBe(FFMPEG_FORMAT_WHITELIST)
    expect(probeArgs.indexOf('-protocol_whitelist')).toBeLessThan(probeArgs.indexOf('-i'))
    expect(probeArgs.indexOf('-format_whitelist')).toBeLessThan(probeArgs.indexOf('-i'))

    const lufsArgs = buildFfmpegLufsArgs(sampleWinPath)
    expect(lufsArgs[lufsArgs.indexOf('-protocol_whitelist') + 1]).toBe(FFMPEG_PROTOCOL_WHITELIST)
    expect(lufsArgs[lufsArgs.indexOf('-format_whitelist') + 1]).toBe(FFMPEG_FORMAT_WHITELIST)
    expect(lufsArgs.indexOf('-protocol_whitelist')).toBeLessThan(lufsArgs.indexOf('-i'))
    expect(lufsArgs.indexOf('-format_whitelist')).toBeLessThan(lufsArgs.indexOf('-i'))
  })

  it('rejects unsafe paths, missing files, and directories in probeAudioFile before spawning FFmpeg', async () => {
    const spawnSpy = vi.fn()
    const statSpy = vi.fn()
    __setAudioProbeConfigForTests({
      platform: 'win32',
      spawnFn: spawnSpy as never,
      statFn: statSpy as never,
      getFfmpegPathFn: () => 'ffmpeg',
    })

    const badPath = await probeAudioFile('https://evil.example/a.mp3')
    expect(badPath.ok).toBe(false)
    expect(statSpy).not.toHaveBeenCalled()
    expect(spawnSpy).not.toHaveBeenCalled()

    // Directory rejected before spawn
    statSpy.mockResolvedValueOnce({ isFile: () => false })
    const dirRes = await probeAudioFile(sampleWinPath)
    expect(dirRes.ok).toBe(false)
    expect(spawnSpy).not.toHaveBeenCalled()

    // Missing file returns clean ENOENT message without spawning
    const enoent = Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
    statSpy.mockRejectedValueOnce(enoent)
    const missingRes = await probeAudioFile(sampleWinPath)
    expect(missingRes).toEqual({ ok: false, reason: 'No such file or directory' })
    expect(spawnSpy).not.toHaveBeenCalled()
  })

  it('enforces probe timeout (with SIGTERM/SIGKILL), stderr bounds, and queue/concurrency limits', async () => {
    vi.useFakeTimers()
    const children: Array<ReturnType<typeof makeFakeChild>> = []
    const spawnSpy = vi.fn(() => {
      const fake = makeFakeChild()
      children.push(fake)
      return fake.child
    })
    __setAudioProbeConfigForTests({
      platform: 'win32',
      timeoutMs: 100,
      killEscalationMs: 50,
      maxConcurrency: 1,
      maxPending: 1,
      maxStderrBytes: 120,
      spawnFn: spawnSpy as never,
      statFn: vi.fn(async () => ({ isFile: () => true })) as never,
      getFfmpegPathFn: () => 'ffmpeg',
    })

    // Fill active (1) + pending (1); 3rd request is rejected immediately by queue cap
    const p1 = probeAudioFile('C:\\music\\one.mp3')
    const p2 = probeAudioFile('C:\\music\\two.mp3')
    const p3 = await probeAudioFile('C:\\music\\three.mp3')
    expect(p3.ok).toBe(false)
    expect(p3.ok ? '' : p3.reason).toMatch(/Too many audio probe requests/)

    // Let p1 spawn and time out
    await vi.advanceTimersByTimeAsync(1)
    expect(spawnSpy).toHaveBeenCalledTimes(1)
    expect(spawnSpy.mock.calls[0][2]).toEqual({
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'pipe'],
    })

    await vi.advanceTimersByTimeAsync(100)
    expect(children[0].kill).toHaveBeenCalledWith('SIGTERM')
    await vi.advanceTimersByTimeAsync(50)
    expect(children[0].kill).toHaveBeenCalledWith('SIGKILL')
    children[0].child.emit('close', null, 'SIGKILL')

    const r1 = await p1
    expect(r1.ok).toBe(false)
    expect(r1.ok ? '' : r1.reason).toMatch(/Timed out/)

    // Now p2 runs; spam > maxStderrBytes after valid header and confirm stderr cap still succeeds
    await vi.advanceTimersByTimeAsync(1)
    expect(spawnSpy).toHaveBeenCalledTimes(2)
    children[1].stderr.write('Stream #0:0: Audio: mp3, 44100 Hz, stereo, fltp\n')
    children[1].stderr.write('X'.repeat(500))
    children[1].child.emit('close', 0, null)

    const r2 = await p2
    expect(r2).toMatchObject({ ok: true, codec: 'mp3', channels: 2 })
  })

  it('enforces LUFS timeout, rolling-tail stderr bound, queue limit, and cancellation', async () => {
    vi.useFakeTimers()
    const children: Array<ReturnType<typeof makeFakeChild>> = []
    const spawnSpy = vi.fn(() => {
      const fake = makeFakeChild()
      children.push(fake)
      return fake.child
    })
    __setLufsAnalyzeConfigForTests({
      timeoutMs: 100,
      killEscalationMs: 50,
      maxPending: 1,
      maxStderrBytes: 256,
      spawnFn: spawnSpy as never,
      getFfmpegPathFn: () => 'ffmpeg',
    })

    // Active + 1 pending + 3rd rejected by queue cap
    const j1 = analyzeLufs('C:\\music\\a.mp3', 'req-1')
    const j2 = analyzeLufs('C:\\music\\b.mp3', 'req-2')
    const j3 = await analyzeLufs('C:\\music\\c.mp3', 'req-3')
    expect(j3).toEqual({ ok: false, reason: 'Loudness analysis queue is full' })

    // Cancel queued j2 before it ever starts
    cancelLufs('req-2')
    await expect(j2).resolves.toEqual({ ok: false, reason: 'cancelled', cancelled: true })

    // Timeout active j1
    await vi.advanceTimersByTimeAsync(100)
    expect(children[0].kill).toHaveBeenCalledWith('SIGTERM')
    await vi.advanceTimersByTimeAsync(50)
    expect(children[0].kill).toHaveBeenCalledWith('SIGKILL')
    children[0].child.emit('close', null, 'SIGKILL')
    await expect(j1).resolves.toEqual({
      ok: false,
      reason: 'Timed out analysing audio loudness',
    })

    // Rolling-tail stderr preserves Summary block even after > maxStderrBytes of frame logs
    const j4 = analyzeLufs('C:\\music\\d.mp3', 'req-4')
    expect(spawnSpy).toHaveBeenCalledTimes(2)
    children[1].stderr.write('noisy-frame-line\n'.repeat(40))
    children[1].stderr.write('Summary:\n  Integrated loudness:\n    I:         -15.2 LUFS\n')
    children[1].child.emit('close', 0, null)
    await expect(j4).resolves.toEqual({ ok: true, integratedLufs: -15.2 })
  })

  it('distinguishes spawn failure from post-spawn kill/error events, holds capacity on unconfirmed termination, and avoids signalling exited children', async () => {
    vi.useFakeTimers()

    // --- 1. audioProbe: spawn failure releases slot immediately ---
    const probeChildren: Array<ReturnType<typeof makeFakeChild>> = []
    const probeSpawn = vi.fn(() => {
      const fake = makeFakeChild({ pid: probeChildren.length === 0 ? undefined : 9001 })
      probeChildren.push(fake)
      return fake.child
    })
    __setAudioProbeConfigForTests({
      platform: 'win32',
      timeoutMs: 100,
      killEscalationMs: 50,
      terminationConfirmMs: 60,
      maxConcurrency: 1,
      maxPending: 2,
      spawnFn: probeSpawn as never,
      statFn: vi.fn(async () => ({ isFile: () => true })) as never,
      getFfmpegPathFn: () => 'ffmpeg',
    })

    const spawnFailProbe = probeAudioFile('C:\\music\\spawn-fail.mp3')
    const afterSpawnFailProbe = probeAudioFile('C:\\music\\after-fail.mp3')
    await vi.advanceTimersByTimeAsync(1)
    expect(probeSpawn).toHaveBeenCalledTimes(1)
    probeChildren[0].child.emit('error', new Error('ENOENT spawn'))
    const failRes = await spawnFailProbe
    expect(failRes.ok).toBe(false)

    // Slot was released by spawn failure so the second probe starts immediately
    await vi.advanceTimersByTimeAsync(1)
    expect(probeSpawn).toHaveBeenCalledTimes(2)

    // --- 2. audioProbe: post-spawn error + kill failure + missing close holds slot ---
    probeChildren[1].kill.mockImplementation(() => {
      throw new Error('EPERM kill failed')
    })
    const queuedBehindStuck = probeAudioFile('C:\\music\\queued-behind-stuck.mp3')
    probeChildren[1].child.emit('error', new Error('EPERM kill failed'))
    // Must NOT release slot prematurely on post-spawn error
    await vi.advanceTimersByTimeAsync(10)
    expect(probeSpawn).toHaveBeenCalledTimes(2)

    // After escalation + confirmation deadline with no `close`, caller settles cleanly
    // while slot stays occupied (queuedBehindStuck does NOT spawn a 3rd process yet).
    await vi.advanceTimersByTimeAsync(50 + 60)
    const stuckRes = await afterSpawnFailProbe
    expect(stuckRes.ok).toBe(false)
    expect(probeSpawn).toHaveBeenCalledTimes(2)

    // Delayed `close` finally releases capacity and runs queuedBehindStuck (no double settle)
    probeChildren[1].child.emit('close', null, null)
    await vi.advanceTimersByTimeAsync(1)
    expect(probeSpawn).toHaveBeenCalledTimes(3)
    // Emit `exit` before timeout/escalation to prove already-exited child is never signalled
    ;(probeChildren[2].child as unknown as { exitCode: number }).exitCode = 0
    probeChildren[2].child.emit('exit', 0, null)
    await vi.advanceTimersByTimeAsync(160)
    expect(probeChildren[2].kill).not.toHaveBeenCalled()
    probeChildren[2].child.emit('close', 0, null)
    const exitedTimeoutRes = await queuedBehindStuck
    expect(exitedTimeoutRes.ok).toBe(false)
    expect(exitedTimeoutRes.ok ? '' : exitedTimeoutRes.reason).toMatch(/Timed out/)

    // Subsequent probe succeeds normally once capacity is released
    const recoveredProbe = probeAudioFile('C:\\music\\recovered.mp3')
    await vi.advanceTimersByTimeAsync(1)
    expect(probeSpawn).toHaveBeenCalledTimes(4)
    probeChildren[3].stderr.write('Stream #0:0: Audio: mp3, 44100 Hz, stereo, fltp\n')
    probeChildren[3].child.emit('close', 0, null)
    await expect(recoveredProbe).resolves.toMatchObject({ ok: true, codec: 'mp3' })

    // --- 3. lufsAnalyze: post-spawn error & unconfirmed termination holds worker slot ---
    const lufsChildren: Array<ReturnType<typeof makeFakeChild>> = []
    const lufsSpawn = vi.fn(() => {
      const fake = makeFakeChild({ pid: 7000 + lufsChildren.length })
      lufsChildren.push(fake)
      return fake.child
    })
    __setLufsAnalyzeConfigForTests({
      timeoutMs: 100,
      killEscalationMs: 50,
      terminationConfirmMs: 60,
      maxPending: 2,
      spawnFn: lufsSpawn as never,
      getFfmpegPathFn: () => 'ffmpeg',
    })

    const stuckLufs = analyzeLufs('C:\\music\\stuck.mp3', 'lufs-stuck')
    const waitingLufs = analyzeLufs('C:\\music\\waiting.mp3', 'lufs-waiting')
    expect(lufsSpawn).toHaveBeenCalledTimes(1)

    // Simulate kill failure + post-spawn error with no `close` event
    lufsChildren[0].kill.mockImplementation(() => {
      throw new Error('EPERM')
    })
    lufsChildren[0].child.emit('error', new Error('stdio error'))
    await vi.advanceTimersByTimeAsync(50 + 60)
    const stuckLufsRes = await stuckLufs
    expect(stuckLufsRes.ok).toBe(false)
    // Single worker remains occupied until `close` confirms termination
    expect(lufsSpawn).toHaveBeenCalledTimes(1)

    // Delayed `close` frees the worker and pumps waitingLufs
    lufsChildren[0].child.emit('close', 1, null)
    expect(lufsSpawn).toHaveBeenCalledTimes(2)
    // Exit before cancel escalation ensures kill() is not called on an exited child
    ;(lufsChildren[1].child as unknown as { exitCode: number }).exitCode = 0
    lufsChildren[1].child.emit('exit', 0, null)
    cancelLufs('lufs-waiting')
    expect(lufsChildren[1].kill).not.toHaveBeenCalled()
    lufsChildren[1].child.emit('close', 0, null)
    await expect(waitingLufs).resolves.toEqual({ ok: false, reason: 'cancelled', cancelled: true })
  })

  it('verifies real installed ffmpeg-static binary on synthetic audio fixtures and blocks disguised playlists', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ambora-real-ffmpeg-'))
    tempDirs.push(dir)
    const ffmpegPath = getFfmpegPath()

    const fixtures: Array<[string, string[]]> = [
      ['tavern ÄÖÜ.mp3', ['-c:a', 'libmp3lame']],
      ['sword.wav', ['-c:a', 'pcm_s16le']],
      ['forest.ogg', ['-c:a', 'libvorbis']],
      ['castle.flac', ['-c:a', 'flac']],
      ['choir.m4a', ['-c:a', 'aac']],
      ['wind.webm', ['-c:a', 'libopus', '-f', 'webm']],
    ]

    for (const [name, encArgs] of fixtures) {
      const outPath = join(dir, name)
      execFileSync(
        ffmpegPath,
        [
          '-y',
          '-hide_banner',
          '-loglevel',
          'error',
          '-f',
          'lavfi',
          '-i',
          'sine=frequency=440:duration=0.4',
          ...encArgs,
          outPath,
        ],
        { timeout: 15_000 },
      )

      const probe = await probeAudioFile(outPath)
      expect(probe.ok).toBe(true)

      const lufs = await analyzeLufs(outPath, `real-${name}`)
      expect(lufs.ok).toBe(true)
      if (lufs.ok) {
        expect(Number.isFinite(lufs.integratedLufs)).toBe(true)
      }
    }

    // Disguised HLS playlist and ffconcat script renamed to .mp3 must be rejected
    const fakeHls = join(dir, 'disguised-hls.mp3')
    writeFileSync(
      fakeHls,
      '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:10\n#EXTINF:10.0,\nhttp://127.0.0.1:9/seg.ts\n#EXT-X-ENDLIST\n',
      'utf-8',
    )
    const fakeConcat = join(dir, 'disguised-concat.mp3')
    writeFileSync(
      fakeConcat,
      "ffconcat version 1.0\nfile 'http://127.0.0.1:9/secret.mp3'\n",
      'utf-8',
    )

    expect((await probeAudioFile(fakeHls)).ok).toBe(false)
    expect((await probeAudioFile(fakeConcat)).ok).toBe(false)
    expect((await analyzeLufs(fakeHls, 'fake-hls')).ok).toBe(false)
    expect((await analyzeLufs(fakeConcat, 'fake-concat')).ok).toBe(false)

    // Directory with .mp3 name is rejected before spawning
    const fakeDir = join(dir, 'folder.mp3')
    mkdirSync(fakeDir)
    expect((await probeAudioFile(fakeDir)).ok).toBe(false)
  }, 20_000)
})

describe('renderer caller resilience on rejected IPC validation', () => {
  const originalWindow = globalThis.window

  afterEach(() => {
    if (originalWindow === undefined) {
      delete (globalThis as Record<string, unknown>).window
    } else {
      globalThis.window = originalWindow
    }
  })

  it('returns undefined from getLocalFileDuration and failure from probeLocalTrack without throwing', async () => {
    globalThis.window = {
      api: {
        registerAudioPath: vi.fn(async () => {
          throw new Error('Unsupported audio file extension')
        }),
        probeAudioFile: vi.fn(async () => {
          throw new Error('Unauthorized IPC invoke')
        }),
      },
    } as unknown as Window & typeof globalThis

    await expect(getLocalFileDuration('C:\\Windows\\win.ini')).resolves.toBeUndefined()
    await expect(probeLocalTrack('C:\\Windows\\win.ini')).resolves.toEqual({
      ok: false,
      reason: 'Unauthorized IPC invoke',
    })
  })
})
