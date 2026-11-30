import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LocalPlayer } from '../../src/renderer/src/audio/LocalPlayer'
import { getLocalFileDuration } from '../../src/renderer/src/lib/utils'
import type { Track } from '../../src/shared/types'

interface MockAudioRecord {
  events: string[]
  crossOrigin: string | null
  preload: string
  src: string
  duration: number
  currentTime: number
  ended: boolean
  error: { code: number; message: string } | null
  emit: (type: string) => void
}

function installMockAudio(onLoad?: (instance: MockAudioRecord) => void): MockAudioRecord[] {
  const instances: MockAudioRecord[] = []

  class MockAudio {
    readonly events: string[] = []
    private _crossOrigin: string | null = null
    private _preload = ''
    private _src = ''
    duration = 123.4
    currentTime = 0
    ended = false
    error: { code: number; message: string } | null = null
    private listeners = new Map<string, Set<() => void>>()

    constructor() {
      instances.push(this)
    }

    get crossOrigin(): string | null {
      return this._crossOrigin
    }

    set crossOrigin(value: string | null) {
      this._crossOrigin = value
      this.events.push(`crossOrigin=${String(value)}`)
    }

    get preload(): string {
      return this._preload
    }

    set preload(value: string) {
      this._preload = value
      this.events.push(`preload=${value}`)
    }

    get src(): string {
      return this._src
    }

    set src(value: string) {
      this._src = value
      this.events.push(`src=${value}`)
    }

    addEventListener(type: string, handler: () => void, options?: { once?: boolean }): void {
      let set = this.listeners.get(type)
      if (!set) {
        set = new Set()
        this.listeners.set(type, set)
      }
      if (options?.once) {
        const wrapper = (): void => {
          set!.delete(wrapper)
          handler()
        }
        set.add(wrapper)
      } else {
        set.add(handler)
      }
    }

    removeEventListener(type: string, handler: () => void): void {
      this.listeners.get(type)?.delete(handler)
    }

    removeAttribute(name: string): void {
      if (name === 'src') {
        this._src = ''
        this.events.push('removeAttribute:src')
      }
    }

    load(): void {
      this.events.push('load')
      onLoad?.(this)
    }

    play(): Promise<void> {
      this.events.push('play')
      return Promise.resolve()
    }

    pause(): void {
      this.events.push('pause')
    }

    emit(type: string): void {
      for (const handler of [...(this.listeners.get(type) ?? [])]) {
        handler()
      }
    }
  }

  vi.stubGlobal('Audio', MockAudio)
  return instances
}

describe('renderer local-audio CORS configuration', () => {
  beforeEach(() => {
    vi.stubGlobal('window', {
      api: {
        registerAudioPath: vi.fn(async () => 'tok-123'),
      },
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('sets crossOrigin="anonymous" before assigning src and creating MediaElementAudioSourceNode in LocalPlayer', async () => {
    const instances = installMockAudio((audio) => {
      queueMicrotask(() => audio.emit('canplaythrough'))
    })
    const fakeMediaSource = { disconnect: vi.fn() } as unknown as MediaElementAudioSourceNode
    const mockCtx = {
      createMediaElementSource: vi.fn(() => fakeMediaSource),
    } as unknown as AudioContext

    const player = new LocalPlayer(mockCtx)
    const track: Track = {
      id: 't1',
      title: 'Tavern',
      source: 'local',
      localFilePath: 'C:/audio/tavern.mp3',
      order: 0,
    }

    await player.load(track)

    expect(instances).toHaveLength(1)
    const audio = instances[0]
    const corsIdx = audio.events.indexOf('crossOrigin=anonymous')
    const srcIdx = audio.events.findIndex((e) => e.startsWith('src=local-audio://media/tok-123'))
    const loadIdx = audio.events.indexOf('load')

    expect(audio.crossOrigin).toBe('anonymous')
    expect(corsIdx).toBeGreaterThan(-1)
    expect(srcIdx).toBeGreaterThan(corsIdx)
    expect(loadIdx).toBeGreaterThan(srcIdx)
    expect(mockCtx.createMediaElementSource).toHaveBeenCalledTimes(1)
    expect(mockCtx.createMediaElementSource).toHaveBeenCalledWith(audio)
    expect(player.getMediaSource()).toBe(fakeMediaSource)
  })

  it('sets crossOrigin="anonymous" before assigning src in getLocalFileDuration()', async () => {
    const instances = installMockAudio((audio) => {
      queueMicrotask(() => audio.emit('loadedmetadata'))
    })

    const duration = await getLocalFileDuration('C:/audio/tavern.wav')

    expect(duration).toBe(123.4)
    expect(instances).toHaveLength(1)
    const audio = instances[0]
    const corsIdx = audio.events.indexOf('crossOrigin=anonymous')
    const srcIdx = audio.events.findIndex((e) => e.startsWith('src=local-audio://media/tok-123'))
    const loadIdx = audio.events.indexOf('load')

    expect(audio.crossOrigin).toBe('anonymous')
    expect(corsIdx).toBeGreaterThan(-1)
    expect(srcIdx).toBeGreaterThan(corsIdx)
    expect(loadIdx).toBeGreaterThan(srcIdx)
  })
})
