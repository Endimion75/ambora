import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createReadStream, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  audioMimeForPath,
  createLocalAudioProtocolHandler,
  resolveDesktopRendererTarget,
  type LocalAudioProtocolRequest,
} from '../../src/main/localAudioProtocol'

function makeRequest(
  url: string,
  init?: RequestInit,
  initiatorOrigin?: string | null,
): LocalAudioProtocolRequest {
  const req = new Request(url, init) as LocalAudioProtocolRequest
  if (initiatorOrigin !== undefined) {
    Object.defineProperty(req, 'initiatorOrigin', {
      value: initiatorOrigin,
      configurable: true,
      enumerable: true,
    })
  }
  return req
}

describe('resolveDesktopRendererTarget', () => {
  it('accepts loopback Vite dev URLs and extracts the exact origin', () => {
    expect(
      resolveDesktopRendererTarget({
        isDev: true,
        rendererUrlEnv: 'http://127.0.0.1:5173',
        serverPort: 3100,
      }),
    ).toEqual({
      url: 'http://127.0.0.1:5173/',
      origin: 'http://127.0.0.1:5173',
    })

    expect(
      resolveDesktopRendererTarget({
        isDev: true,
        rendererUrlEnv: 'http://localhost:5173/index.html',
        serverPort: 3100,
      }),
    ).toEqual({
      url: 'http://localhost:5173/index.html',
      origin: 'http://localhost:5173',
    })
  })

  it('rejects non-loopback, non-http, credentialed, or malformed dev renderer URLs', () => {
    for (const badUrl of [
      'https://evil.example',
      'http://192.168.1.25:5173',
      'https://127.0.0.1:5173',
      'file:///C:/index.html',
      'http://user:pass@127.0.0.1:5173',
      'not-a-url',
    ]) {
      expect(() =>
        resolveDesktopRendererTarget({
          isDev: true,
          rendererUrlEnv: badUrl,
          serverPort: 3100,
        }),
      ).toThrow()
    }
  })

  it('uses the local Express desktop origin in packaged production and ignores dev env', () => {
    expect(
      resolveDesktopRendererTarget({
        isDev: false,
        rendererUrlEnv: 'http://127.0.0.1:5173',
        serverPort: 3003,
      }),
    ).toEqual({
      url: 'http://localhost:3003/desktop/',
      origin: 'http://localhost:3003',
    })
  })
})

describe('createLocalAudioProtocolHandler', () => {
  const DEV_ORIGIN = 'http://127.0.0.1:5173'
  const PROD_ORIGIN = 'http://localhost:3000'
  const TOKEN = '11111111-2222-4333-8444-555555555555'
  const AUDIO_BYTES = Buffer.from('0123456789ABCDEF')

  let tempDir: string
  let mp3Path: string
  let wavPath: string
  let emptyPath: string
  let subDir: string

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'ambora-local-audio-test-'))
    mp3Path = join(tempDir, 'tavern.mp3')
    wavPath = join(tempDir, 'sword.wav')
    emptyPath = join(tempDir, 'empty.mp3')
    subDir = join(tempDir, 'folder')
    writeFileSync(mp3Path, AUDIO_BYTES)
    writeFileSync(wavPath, AUDIO_BYTES)
    writeFileSync(emptyPath, Buffer.alloc(0))
    mkdirSync(subDir)
  })

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true })
  })

  it('rejects wildcard or non-loopback trustedOrigin configuration', () => {
    expect(() =>
      createLocalAudioProtocolHandler({
        trustedOrigin: '*',
        resolveFilePath: () => mp3Path,
      }),
    ).toThrow()

    expect(() =>
      createLocalAudioProtocolHandler({
        trustedOrigin: 'https://www.youtube.com',
        resolveFilePath: () => mp3Path,
      }),
    ).toThrow()

    expect(() =>
      createLocalAudioProtocolHandler({
        trustedOrigin: 'http://127.0.0.1:5173/desktop',
        resolveFilePath: () => mp3Path,
      }),
    ).toThrow()
  })

  it('rejects missing, null, opaque, untrusted initiators, forged Referers, and conflicting Origin headers before touching token registry or filesystem', () => {
    const resolveFilePath = vi.fn(() => mp3Path)
    const statSpy = vi.fn(statSync)
    const streamSpy = vi.fn(createReadStream)
    const handler = createLocalAudioProtocolHandler({
      trustedOrigin: DEV_ORIGIN,
      resolveFilePath,
      fsOps: { statSync: statSpy, createReadStream: streamSpy },
    })

    const cases: LocalAudioProtocolRequest[] = [
      // Missing / null / empty / opaque initiatorOrigin
      makeRequest(`local-audio://media/${TOKEN}`),
      makeRequest(`local-audio://media/${TOKEN}`, undefined, null),
      makeRequest(`local-audio://media/${TOKEN}`, undefined, ''),
      makeRequest(`local-audio://media/${TOKEN}`, undefined, 'null'),
      // Forged trusted Referer with missing, opaque, or untrusted initiatorOrigin
      makeRequest(`local-audio://media/${TOKEN}`, { headers: { Referer: `${DEV_ORIGIN}/` } }),
      makeRequest(
        `local-audio://media/${TOKEN}`,
        { headers: { Referer: `${DEV_ORIGIN}/` } },
        'null',
      ),
      makeRequest(
        `local-audio://media/${TOKEN}`,
        { headers: { Referer: `${DEV_ORIGIN}/` } },
        'https://www.youtube.com',
      ),
      // Missing initiator with trusted HTTP Origin header (cannot reconstruct initiator from Origin)
      makeRequest(`local-audio://media/${TOKEN}`, { headers: { Origin: DEV_ORIGIN } }),
      // Untrusted initiator even when HTTP Origin and Referer match trustedOrigin
      makeRequest(
        `local-audio://media/${TOKEN}`,
        { headers: { Origin: DEV_ORIGIN, Referer: `${DEV_ORIGIN}/` } },
        'https://www.youtube.com',
      ),
      makeRequest(
        `local-audio://media/${TOKEN}`,
        { headers: { Origin: DEV_ORIGIN } },
        'https://evil.example',
      ),
      makeRequest(`local-audio://media/${TOKEN}`, undefined, 'http://127.0.0.1:5174'),
      makeRequest(`local-audio://media/${TOKEN}`, undefined, PROD_ORIGIN),
      // Trusted initiator with conflicting HTTP Origin header
      makeRequest(
        `local-audio://media/${TOKEN}`,
        { headers: { Origin: 'https://evil.example' } },
        DEV_ORIGIN,
      ),
      makeRequest(`local-audio://media/${TOKEN}`, { headers: { Origin: 'null' } }, DEV_ORIGIN),
      makeRequest(`local-audio://media/${TOKEN}`, { headers: { Origin: '' } }, DEV_ORIGIN),
      makeRequest(`local-audio://media/${TOKEN}`, { headers: { Origin: PROD_ORIGIN } }, DEV_ORIGIN),
      // Untrusted preflight / POST
      makeRequest(
        `local-audio://media/${TOKEN}`,
        { method: 'OPTIONS', headers: { Origin: 'https://www.youtube.com' } },
        'https://www.youtube.com',
      ),
      makeRequest(
        `local-audio://media/${TOKEN}`,
        { method: 'POST', headers: { Origin: 'https://evil.example' } },
        'https://evil.example',
      ),
    ]

    for (const req of cases) {
      const res = handler(req)
      expect(res.status).toBe(403)
      expect(res.headers.get('access-control-allow-origin')).toBeNull()
      expect(res.headers.get('vary')).toBe('Origin')
      expect(res.headers.get('cache-control')).toBe('no-store')
    }

    expect(resolveFilePath).not.toHaveBeenCalled()
    expect(statSpy).not.toHaveBeenCalled()
    expect(streamSpy).not.toHaveBeenCalled()
  })

  it('allows trusted initiator with no HTTP Origin header and emits exact trusted ACAO', async () => {
    const handler = createLocalAudioProtocolHandler({
      trustedOrigin: DEV_ORIGIN,
      resolveFilePath: (t) => (t === TOKEN ? mp3Path : undefined),
    })

    const res = handler(
      makeRequest(
        `local-audio://media/${TOKEN}`,
        { headers: { Range: 'bytes=0-3', Referer: `${DEV_ORIGIN}/` } },
        DEV_ORIGIN,
      ),
    )

    expect(res.status).toBe(206)
    expect(res.headers.get('access-control-allow-origin')).toBe(DEV_ORIGIN)
    expect(res.headers.get('access-control-allow-origin')).not.toBe('*')
    expect(res.headers.get('vary')).toBe('Origin')
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(res.headers.get('content-range')).toBe(`bytes 0-3/${AUDIO_BYTES.length}`)
    expect(await res.text()).toBe('0123')
  })

  it('handles trusted OPTIONS preflight without touching the token registry or filesystem', () => {
    const resolveFilePath = vi.fn(() => mp3Path)
    const statSpy = vi.fn(statSync)
    const streamSpy = vi.fn(createReadStream)
    const handler = createLocalAudioProtocolHandler({
      trustedOrigin: DEV_ORIGIN,
      resolveFilePath,
      fsOps: { statSync: statSpy, createReadStream: streamSpy },
    })

    const res = handler(
      makeRequest(
        `local-audio://media/${TOKEN}`,
        { method: 'OPTIONS', headers: { Origin: DEV_ORIGIN } },
        DEV_ORIGIN,
      ),
    )

    expect(res.status).toBe(204)
    expect(res.body).toBeNull()
    expect(res.headers.get('access-control-allow-origin')).toBe(DEV_ORIGIN)
    expect(res.headers.get('access-control-allow-methods')).toBe('GET, HEAD, OPTIONS')
    expect(res.headers.get('access-control-allow-headers')).toBe('Range')
    expect(res.headers.get('vary')).toBe('Origin')
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(resolveFilePath).not.toHaveBeenCalled()
    expect(statSpy).not.toHaveBeenCalled()
    expect(streamSpy).not.toHaveBeenCalled()
  })

  it('rejects unsupported HTTP methods from trusted initiator with 405 before touching filesystem', () => {
    const resolveFilePath = vi.fn(() => mp3Path)
    const statSpy = vi.fn(statSync)
    const streamSpy = vi.fn(createReadStream)
    const handler = createLocalAudioProtocolHandler({
      trustedOrigin: DEV_ORIGIN,
      resolveFilePath,
      fsOps: { statSync: statSpy, createReadStream: streamSpy },
    })

    for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) {
      const res = handler(
        makeRequest(
          `local-audio://media/${TOKEN}`,
          { method, headers: { Origin: DEV_ORIGIN } },
          DEV_ORIGIN,
        ),
      )
      expect(res.status).toBe(405)
      expect(res.headers.get('allow')).toBe('GET, HEAD, OPTIONS')
      expect(res.headers.get('access-control-allow-origin')).toBe(DEV_ORIGIN)
    }

    expect(resolveFilePath).not.toHaveBeenCalled()
    expect(statSpy).not.toHaveBeenCalled()
    expect(streamSpy).not.toHaveBeenCalled()
  })

  it('serves 200 full responses with exact trusted origin (never wildcard) for MP3 and WAV with matching Origin header', async () => {
    const files = new Map([
      ['mp3-tok', mp3Path],
      ['wav-tok', wavPath],
    ])
    const handler = createLocalAudioProtocolHandler({
      trustedOrigin: PROD_ORIGIN,
      resolveFilePath: (t) => files.get(t),
    })

    const mp3Res = handler(
      makeRequest(
        'local-audio://media/mp3-tok?r=nonce1',
        { headers: { Origin: PROD_ORIGIN } },
        PROD_ORIGIN,
      ),
    )
    expect(mp3Res.status).toBe(200)
    expect(mp3Res.headers.get('access-control-allow-origin')).toBe(PROD_ORIGIN)
    expect(mp3Res.headers.get('access-control-allow-origin')).not.toBe('*')
    expect(mp3Res.headers.get('access-control-expose-headers')).toContain('Content-Range')
    expect(mp3Res.headers.get('vary')).toBe('Origin')
    expect(mp3Res.headers.get('cache-control')).toBe('no-store')
    expect(mp3Res.headers.get('content-type')).toBe('audio/mpeg')
    expect(mp3Res.headers.get('content-length')).toBe(String(AUDIO_BYTES.length))
    expect(mp3Res.headers.get('accept-ranges')).toBe('bytes')
    expect(Buffer.from(await mp3Res.arrayBuffer())).toEqual(AUDIO_BYTES)

    const wavRes = handler(
      makeRequest(
        'local-audio://media/wav-tok?r=nonce2',
        { headers: { Origin: PROD_ORIGIN } },
        PROD_ORIGIN,
      ),
    )
    expect(wavRes.status).toBe(200)
    expect(wavRes.headers.get('content-type')).toBe('audio/wav')
    expect(Buffer.from(await wavRes.arrayBuffer())).toEqual(AUDIO_BYTES)
  })

  it('honors HTTP Range requests (206 partial content, open range, suffix range, and 416)', async () => {
    const handler = createLocalAudioProtocolHandler({
      trustedOrigin: DEV_ORIGIN,
      resolveFilePath: (t) => (t === TOKEN ? mp3Path : undefined),
    })

    // Explicit byte range (no HTTP Origin header, matching Chromium media pipeline)
    const partial = handler(
      makeRequest(`local-audio://media/${TOKEN}`, { headers: { Range: 'bytes=2-5' } }, DEV_ORIGIN),
    )
    expect(partial.status).toBe(206)
    expect(partial.headers.get('access-control-allow-origin')).toBe(DEV_ORIGIN)
    expect(partial.headers.get('content-range')).toBe(`bytes 2-5/${AUDIO_BYTES.length}`)
    expect(partial.headers.get('content-length')).toBe('4')
    expect(partial.headers.get('accept-ranges')).toBe('bytes')
    expect(await partial.text()).toBe('2345')

    // Open-ended range (with matching HTTP Origin header)
    const open = handler(
      makeRequest(
        `local-audio://media/${TOKEN}`,
        { headers: { Origin: DEV_ORIGIN, Range: 'bytes=12-' } },
        DEV_ORIGIN,
      ),
    )
    expect(open.status).toBe(206)
    expect(open.headers.get('content-range')).toBe(`bytes 12-15/${AUDIO_BYTES.length}`)
    expect(await open.text()).toBe('CDEF')

    // Suffix range
    const suffix = handler(
      makeRequest(`local-audio://media/${TOKEN}`, { headers: { Range: 'bytes=-4' } }, DEV_ORIGIN),
    )
    expect(suffix.status).toBe(206)
    expect(suffix.headers.get('content-range')).toBe(`bytes 12-15/${AUDIO_BYTES.length}`)
    expect(await suffix.text()).toBe('CDEF')

    // Unsatisfiable range
    const oob = handler(
      makeRequest(
        `local-audio://media/${TOKEN}`,
        { headers: { Origin: DEV_ORIGIN, Range: 'bytes=999-1000' } },
        DEV_ORIGIN,
      ),
    )
    expect(oob.status).toBe(416)
    expect(oob.headers.get('access-control-allow-origin')).toBe(DEV_ORIGIN)
    expect(oob.headers.get('content-range')).toBe(`bytes */${AUDIO_BYTES.length}`)
  })

  it('handles HEAD requests with metadata headers and no file stream reads', () => {
    const streamSpy = vi.fn(createReadStream)
    const handler = createLocalAudioProtocolHandler({
      trustedOrigin: DEV_ORIGIN,
      resolveFilePath: (t) => (t === TOKEN ? mp3Path : undefined),
      fsOps: { statSync, createReadStream: streamSpy },
    })

    const res = handler(
      makeRequest(
        `local-audio://media/${TOKEN}`,
        { method: 'HEAD', headers: { Origin: DEV_ORIGIN } },
        DEV_ORIGIN,
      ),
    )
    expect(res.status).toBe(200)
    expect(res.body).toBeNull()
    expect(res.headers.get('content-length')).toBe(String(AUDIO_BYTES.length))
    expect(res.headers.get('content-type')).toBe('audio/mpeg')
    expect(res.headers.get('access-control-allow-origin')).toBe(DEV_ORIGIN)
    expect(streamSpy).not.toHaveBeenCalled()
  })

  it('returns 404 with scoped CORS headers for unknown tokens, missing files, and directories', () => {
    const files = new Map([
      ['missing', join(tempDir, 'does-not-exist.mp3')],
      ['dir', subDir],
    ])
    const handler = createLocalAudioProtocolHandler({
      trustedOrigin: DEV_ORIGIN,
      resolveFilePath: (t) => files.get(t),
    })

    for (const url of [
      'local-audio://media/unknown-token',
      'local-audio://media/missing',
      'local-audio://media/dir',
    ]) {
      const res = handler(makeRequest(url, { headers: { Origin: DEV_ORIGIN } }, DEV_ORIGIN))
      expect(res.status).toBe(404)
      expect(res.headers.get('access-control-allow-origin')).toBe(DEV_ORIGIN)
      expect(res.headers.get('cache-control')).toBe('no-store')
    }
  })

  it('handles zero-byte files cleanly without calling createReadStream with an invalid range', () => {
    const streamSpy = vi.fn(createReadStream)
    const handler = createLocalAudioProtocolHandler({
      trustedOrigin: DEV_ORIGIN,
      resolveFilePath: () => emptyPath,
      fsOps: { statSync, createReadStream: streamSpy },
    })

    const res = handler(makeRequest(`local-audio://media/${TOKEN}`, undefined, DEV_ORIGIN))
    expect(res.status).toBe(200)
    expect(res.headers.get('content-length')).toBe('0')
    expect(streamSpy).not.toHaveBeenCalled()
  })

  it('maps supported audio file extensions to expected MIME types', () => {
    expect(audioMimeForPath('track.mp3')).toBe('audio/mpeg')
    expect(audioMimeForPath('track.wav')).toBe('audio/wav')
    expect(audioMimeForPath('track.flac')).toBe('audio/flac')
    expect(audioMimeForPath('track.ogg')).toBe('audio/ogg')
    expect(audioMimeForPath('track.m4a')).toBe('audio/mp4')
    expect(audioMimeForPath('track.unknown')).toBe('application/octet-stream')
  })
})
