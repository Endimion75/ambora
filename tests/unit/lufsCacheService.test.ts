import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { mockAnalyzeLufs, mockCancelLufs, mockFingerprint, mockLoadCache, mockSaveCache, mockStat } =
  vi.hoisted(() => ({
    mockAnalyzeLufs: vi.fn(),
    mockCancelLufs: vi.fn(),
    mockFingerprint: vi.fn(),
    mockLoadCache: vi.fn(),
    mockSaveCache: vi.fn(),
    mockStat: vi.fn(),
  }))

vi.mock('../../src/main/data', () => ({
  loadLufsCache: mockLoadCache,
  saveLufsCache: mockSaveCache,
}))
vi.mock('../../src/main/lufsAnalyze', () => ({
  analyzeLufs: mockAnalyzeLufs,
  cancelLufs: mockCancelLufs,
}))
vi.mock('../../src/main/lufsFingerprint', () => ({ fingerprintAudioFile: mockFingerprint }))
vi.mock('node:fs/promises', () => ({ stat: mockStat }))

import {
  __resetLufsCacheForTests,
  __setLufsCacheConfigForTests,
  cancelLufsRequest,
  flushLufsCache,
  getLufs,
} from '../../src/main/lufsCache'

const samplePath = (subpath: string): string =>
  process.platform === 'win32' ? `C:\\${subpath.replace(/\//g, '\\')}` : `/${subpath}`

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise
  })
  return { promise, resolve }
}

describe('main-process LUFS cache', () => {
  beforeEach(() => {
    vi.useRealTimers()
    vi.resetAllMocks()
    __resetLufsCacheForTests()
    mockLoadCache.mockReturnValue({ '/old/path.mp3': -18 })
    mockFingerprint.mockResolvedValue('v1:content-hash')
    mockAnalyzeLufs.mockResolvedValue({ ok: true, integratedLufs: -16.4 })
    mockStat.mockResolvedValue({ isFile: () => true, size: 1000, mtimeMs: 1, dev: 1, ino: 1 })
  })

  afterEach(() => vi.useRealTimers())

  it('reuses a content cache entry after a file moves and discards path keys', async () => {
    await expect(getLufs(samplePath('music/original.mp3'), 'request-1')).resolves.toEqual({
      ok: true,
      integratedLufs: -16.4,
    })
    await expect(getLufs(samplePath('different-folder/copy.mp3'), 'request-2')).resolves.toEqual({
      ok: true,
      integratedLufs: -16.4,
      cached: true,
    })

    expect(mockAnalyzeLufs).toHaveBeenCalledOnce()
    expect(mockFingerprint).toHaveBeenCalledTimes(2)

    flushLufsCache()
    expect(mockSaveCache).toHaveBeenCalledWith({ 'v1:content-hash': -16.4 })
  })

  it('debounces saves, flush cancels the timer, and ignores non-finite persisted values', async () => {
    vi.useFakeTimers()
    mockLoadCache.mockReturnValue({ 'v1:good': -14, 'v1:bad': Number.NaN, '/old/path': -18 })

    await getLufs(samplePath('music/track.mp3'), 'request-1')
    expect(mockSaveCache).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1999)
    expect(mockSaveCache).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(mockSaveCache).toHaveBeenCalledWith({ 'v1:good': -14, 'v1:content-hash': -16.4 })

    mockSaveCache.mockClear()
    flushLufsCache()
    await vi.advanceTimersByTimeAsync(5000)
    expect(mockSaveCache).not.toHaveBeenCalled()
  })

  it('does not save when flush has no dirty entries', () => {
    flushLufsCache()
    expect(mockSaveCache).not.toHaveBeenCalled()
  })

  it('cancels a request while fingerprinting without starting analysis', async () => {
    const fingerprint = deferred<string>()
    mockFingerprint.mockReturnValueOnce(fingerprint.promise)

    const result = getLufs(samplePath('music/track.mp3'), 'request-1')
    await Promise.resolve()
    cancelLufsRequest('request-1')
    fingerprint.resolve('v1:content-hash')

    await expect(result).resolves.toEqual({ ok: false, reason: 'cancelled', cancelled: true })
    expect(mockAnalyzeLufs).not.toHaveBeenCalled()
  })

  it('cancels a request while analysis is running', async () => {
    const analysis = deferred<{ ok: true; integratedLufs: number }>()
    mockAnalyzeLufs.mockReturnValueOnce(analysis.promise)

    const result = getLufs(samplePath('music/track.mp3'), 'request-1')
    await Promise.resolve()
    await Promise.resolve()
    cancelLufsRequest('request-1')
    analysis.resolve({ ok: true, integratedLufs: -16.4 })

    await expect(result).resolves.toEqual({ ok: false, reason: 'cancelled', cancelled: true })
    expect(mockCancelLufs).toHaveBeenCalledWith('request-1')
  })

  it('starts a fresh analysis when a cancelled request returns to the same file', async () => {
    const firstAnalysis = deferred<{ ok: false; reason: string; cancelled: true }>()
    const secondAnalysis = deferred<{ ok: true; integratedLufs: number }>()
    mockAnalyzeLufs
      .mockReturnValueOnce(firstAnalysis.promise)
      .mockReturnValueOnce(secondAnalysis.promise)

    const first = getLufs(samplePath('music/track.mp3'), 'request-1')
    await vi.waitFor(() => expect(mockAnalyzeLufs).toHaveBeenCalledOnce())
    cancelLufsRequest('request-1')

    const second = getLufs(samplePath('music/track.mp3'), 'request-2')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(mockAnalyzeLufs).toHaveBeenCalledTimes(2)

    firstAnalysis.resolve({ ok: false, reason: 'cancelled', cancelled: true })
    secondAnalysis.resolve({ ok: true, integratedLufs: -16.4 })

    await expect(first).resolves.toEqual({ ok: false, reason: 'cancelled', cancelled: true })
    await expect(second).resolves.toEqual({ ok: true, integratedLufs: -16.4 })
  })

  it('refingerprints a path whose stat signature changes', async () => {
    await getLufs(samplePath('music/track.mp3'), 'request-1')
    mockStat.mockResolvedValueOnce({
      isFile: () => true,
      size: 1001,
      mtimeMs: 2,
      dev: 1,
      ino: 1,
    })
    mockFingerprint.mockResolvedValueOnce('v1:replacement')

    await getLufs(samplePath('music/track.mp3'), 'request-2')
    expect(mockFingerprint).toHaveBeenCalledTimes(2)
  })

  it('rejects unsafe paths before filesystem access and rejects non-regular files before fingerprinting or analysis', async () => {
    const badUri = await getLufs('https://evil.example/song.mp3', 'req-uri')
    expect(badUri.ok).toBe(false)
    const badExt = await getLufs(samplePath('secrets/id_rsa.txt'), 'req-ext')
    expect(badExt.ok).toBe(false)
    expect(mockStat).not.toHaveBeenCalled()
    expect(mockFingerprint).not.toHaveBeenCalled()
    expect(mockAnalyzeLufs).not.toHaveBeenCalled()

    // Regular file check rejects directories before fingerprinting/analysis
    mockStat.mockResolvedValueOnce({
      isFile: () => false,
      size: 0,
      mtimeMs: 1,
      dev: 1,
      ino: 1,
    })
    const dirRes = await getLufs(samplePath('music/folder.mp3'), 'req-dir')
    expect(dirRes.ok).toBe(false)
    expect(mockFingerprint).not.toHaveBeenCalled()
    expect(mockAnalyzeLufs).not.toHaveBeenCalled()
  })

  it('never caches timeouts, rejected jobs, or non-finite malformed analysis outputs', async () => {
    mockLoadCache.mockReturnValue({})

    mockAnalyzeLufs.mockResolvedValueOnce({
      ok: false,
      reason: 'Timed out analysing audio loudness',
    })
    const timedOut = await getLufs(samplePath('music/slow.mp3'), 'req-timeout')
    expect(timedOut.ok).toBe(false)

    mockAnalyzeLufs.mockResolvedValueOnce({
      ok: true,
      integratedLufs: Number.NaN,
    })
    await getLufs(samplePath('music/nan.mp3'), 'req-nan')

    flushLufsCache()
    expect(mockSaveCache).not.toHaveBeenCalled()
  })

  it('rejects malformed, overly long, and duplicate active request IDs without corrupting active tracking', async () => {
    for (const badId of ['', '   ', 'a'.repeat(129), 'req\x00id', 'req\nid']) {
      const res = await getLufs(samplePath('music/track.mp3'), badId)
      expect(res.ok).toBe(false)
    }
    expect(mockStat).not.toHaveBeenCalled()

    // Duplicate active requestId is rejected without disturbing the original in-flight request
    const fp = deferred<string>()
    mockFingerprint.mockReturnValueOnce(fp.promise)
    const first = getLufs(samplePath('music/track.mp3'), 'dup-id')
    await Promise.resolve()

    const duplicate = await getLufs(samplePath('music/other.mp3'), 'dup-id')
    expect(duplicate).toEqual({ ok: false, reason: 'Duplicate active loudness request id' })

    // Original request can still be cancelled cleanly after duplicate rejection
    cancelLufsRequest('dup-id')
    fp.resolve('v1:hash')
    await expect(first).resolves.toEqual({ ok: false, reason: 'cancelled', cancelled: true })

    // Once completed/cancelled, the same requestId can be reused normally
    mockFingerprint.mockResolvedValueOnce('v1:hash-2')
    await expect(getLufs(samplePath('music/track.mp3'), 'dup-id')).resolves.toEqual({
      ok: true,
      integratedLufs: -16.4,
    })
  })

  it('enforces full-lifecycle admission bounds across stat and fingerprinting and releases capacity cleanly', async () => {
    __setLufsCacheConfigForTests({ maxInFlight: 2 })

    const stat1 = deferred<{
      isFile: () => boolean
      size: number
      mtimeMs: number
      dev: number
      ino: number
    }>()
    const stat2 = deferred<{
      isFile: () => boolean
      size: number
      mtimeMs: number
      dev: number
      ino: number
    }>()
    mockStat.mockReturnValueOnce(stat1.promise).mockReturnValueOnce(stat2.promise)

    const p1 = getLufs(samplePath('music/one.mp3'), 'slot-1')
    const p2 = getLufs(samplePath('music/two.mp3'), 'slot-2')

    // 3rd request is rejected immediately BEFORE stat() is called
    const p3 = await getLufs(samplePath('music/three.mp3'), 'slot-3')
    expect(p3).toEqual({ ok: false, reason: 'Too many loudness analysis requests in flight' })
    expect(mockStat).toHaveBeenCalledTimes(2)

    // Settle p1 via failure and p2 via success; both must release admission slots
    stat1.resolve({ isFile: () => false, size: 0, mtimeMs: 1, dev: 1, ino: 1 })
    stat2.resolve({ isFile: () => true, size: 100, mtimeMs: 1, dev: 1, ino: 1 })
    await expect(p1).resolves.toEqual({ ok: false, reason: 'Audio path is not a regular file' })
    await expect(p2).resolves.toEqual({ ok: true, integratedLufs: -16.4 })

    // Capacity is fully released for subsequent requests
    await expect(getLufs(samplePath('music/four.mp3'), 'slot-4')).resolves.toEqual({
      ok: true,
      integratedLufs: -16.4,
      cached: true,
    })
  })
})
