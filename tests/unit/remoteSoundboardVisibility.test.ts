import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import vm from 'node:vm'
import { Volume2 } from 'lucide-react'
import { describe, expect, it } from 'vitest'
import { toRemoteCampaigns } from '../../src/shared/remoteDto'
import type { Campaign, RemoteFullState } from '../../src/shared/types'
import { resolveSoundboardPadVisual } from '../../src/renderer/src/lib/soundboardPad'
import { SOUND_ICON_MAP } from '../../src/renderer/src/lib/soundIconMap'

interface FakeElement {
  id: string
  hidden: boolean
  disabled: boolean
  value: string
  textContent: string
  innerHTML: string
  clientWidth: number
  clientHeight: number
  attrs: Map<string, string>
  classes: Set<string>
  listeners: Map<string, Array<(event: unknown) => void>>
  style: {
    setProperty: (name: string, value: string) => void
    getPropertyValue: (name: string) => string
    background: string
    borderColor: string
    cssText: string
  }
  classList: {
    add: (...names: string[]) => void
    remove: (...names: string[]) => void
    toggle: (name: string, force?: boolean) => boolean
    contains: (name: string) => boolean
  }
  setAttribute: (name: string, value: string) => void
  getAttribute: (name: string) => string | null
  addEventListener: (type: string, handler: (event: unknown) => void) => void
  querySelector: (selector: string) => FakeElement | null
  querySelectorAll: (selector: string) => FakeElement[]
  appendChild: (child: unknown) => unknown
  insertAdjacentHTML: (position: string, html: string) => void
  parentNode: { removeChild: (node: FakeElement) => void } | null
}

function makeFakeElement(id = ''): FakeElement {
  const attrs = new Map<string, string>()
  const classes = new Set<string>()
  const listeners = new Map<string, Array<(event: unknown) => void>>()
  const props = new Map<string, string>()

  const el: FakeElement = {
    id,
    hidden: false,
    disabled: false,
    value: '',
    textContent: '',
    innerHTML: '',
    clientWidth: 375,
    clientHeight: 667,
    attrs,
    classes,
    listeners,
    style: {
      setProperty: (name: string, value: string) => {
        props.set(name, value)
      },
      getPropertyValue: (name: string) => props.get(name) ?? '',
      background: '',
      borderColor: '',
      cssText: '',
    },
    classList: {
      add: (...names: string[]) => {
        for (const name of names) classes.add(name)
      },
      remove: (...names: string[]) => {
        for (const name of names) classes.delete(name)
      },
      toggle: (name: string, force?: boolean) => {
        const next = force === undefined ? !classes.has(name) : force
        if (next) classes.add(name)
        else classes.delete(name)
        return next
      },
      contains: (name: string) => classes.has(name),
    },
    setAttribute: (name: string, value: string) => {
      attrs.set(name, value)
    },
    getAttribute: (name: string) => attrs.get(name) ?? null,
    addEventListener: (type: string, handler: (event: unknown) => void) => {
      const list = listeners.get(type) ?? []
      list.push(handler)
      listeners.set(type, list)
    },
    querySelector: () => null,
    querySelectorAll: () => [],
    appendChild: (child: unknown) => child,
    insertAdjacentHTML: (_position: string, html: string) => {
      el.innerHTML += html
    },
    parentNode: null,
  }
  return el
}

function escapeHtmlForNode(str: string): string {
  return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

interface RemoteHarness {
  elements: Map<string, FakeElement>
  sentMessages: unknown[]
  receiveMessage: (msg: unknown) => void
  clickSoundboardItem: (soundId: string) => { item: FakeElement; key: FakeElement }
  setActivityTarget: (soundId: string, item: FakeElement, key: FakeElement) => void
}

function bootRemoteScript(): RemoteHarness {
  const elements = new Map<string, FakeElement>()
  const getEl = (id: string): FakeElement => {
    let el = elements.get(id)
    if (!el) {
      el = makeFakeElement(id)
      elements.set(id, el)
    }
    return el
  }

  const activityTargets = new Map<string, { item: FakeElement; key: FakeElement }>()
  const soundboardList = getEl('soundboard-list')
  soundboardList.querySelector = (selector: string): FakeElement | null => {
    const match = selector.match(/^\[data-sound-id="(.+)"\]$/)
    if (!match) return null
    const id = match[1]
    return activityTargets.get(id)?.item ?? null
  }

  const sentMessages: unknown[] = []
  let activeSocket: {
    readyState: number
    onopen?: () => void
    onmessage?: (event: { data: string }) => void
    send: (data: string) => void
  } | null = null

  class FakeWebSocket {
    static OPEN = 1
    readyState = 1
    onopen?: () => void
    onmessage?: (event: { data: string }) => void
    onclose?: () => void
    onerror?: () => void

    constructor() {
      // eslint-disable-next-line @typescript-eslint/no-this-alias
      activeSocket = this
    }

    send(data: string): void {
      sentMessages.push(JSON.parse(data))
    }
  }

  const docListeners = new Map<string, Array<() => void>>()
  const sandbox: Record<string, unknown> = {
    location: { protocol: 'http:', host: '127.0.0.1:3100' },
    navigator: {},
    localStorage: {
      getItem: () => null,
      setItem: () => undefined,
    },
    CSS: {
      escape: (value: string) => value,
    },
    WebSocket: FakeWebSocket,
    setTimeout,
    clearTimeout,
    Date,
    Math,
    Number,
    String,
    Object,
    Array,
    JSON,
    parseInt,
    isFinite,
    document: {
      getElementById: (id: string) => getEl(id),
      addEventListener: (type: string, handler: () => void) => {
        const list = docListeners.get(type) ?? []
        list.push(handler)
        docListeners.set(type, list)
      },
      createElement: () => {
        let escaped = ''
        return {
          appendChild: (node: { text: string }) => {
            escaped += escapeHtmlForNode(node.text)
            return node
          },
          get innerHTML() {
            return escaped
          },
          setAttribute: () => undefined,
          style: { cssText: '' },
        }
      },
      createTextNode: (text: string) => ({ text: String(text) }),
    },
  }
  sandbox.window = sandbox
  ;(sandbox.window as Record<string, unknown>).addEventListener = () => undefined
  ;(sandbox.window as Record<string, unknown>).innerWidth = 375
  ;(sandbox.window as Record<string, unknown>).innerHeight = 667

  const soundIconsSrc = readFileSync(join(process.cwd(), 'remote', 'sound-icons.js'), 'utf8')
  const remoteSrc = readFileSync(join(process.cwd(), 'remote', 'remote.js'), 'utf8')

  const context = vm.createContext(sandbox)
  vm.runInContext(soundIconsSrc, context)
  vm.runInContext(remoteSrc, context)

  for (const handler of docListeners.get('DOMContentLoaded') ?? []) {
    handler()
  }
  activeSocket?.onopen?.()

  return {
    elements,
    sentMessages,
    receiveMessage: (msg: unknown) => {
      activeSocket?.onmessage?.({ data: JSON.stringify(msg) })
    },
    clickSoundboardItem: (soundId: string) => {
      const item = makeFakeElement()
      item.setAttribute('data-sound-id', soundId)
      const key = makeFakeElement()
      item.querySelector = (sel: string) => (sel === '.soundboard__key' ? key : null)
      const clickHandlers = soundboardList.listeners.get('click') ?? []
      const fakeEvent = {
        target: {
          closest: (sel: string) => (sel === '.soundboard__item' ? item : null),
        },
      }
      for (const handler of clickHandlers) handler(fakeEvent)
      return { item, key }
    },
    setActivityTarget: (soundId: string, item: FakeElement, key: FakeElement) => {
      item.querySelector = (sel: string) => (sel === '.soundboard__key' ? key : null)
      key.querySelector = () => null
      activityTargets.set(soundId, { item, key })
    },
  }
}

function makeFullState(soundboard: RemoteFullState['campaigns'][number]['soundboard']): {
  type: 'full-state'
  payload: RemoteFullState
} {
  return {
    type: 'full-state',
    payload: {
      activeCampaignId: 'camp-1',
      campaigns: [
        {
          id: 'camp-1',
          name: 'Curse of Strahd',
          climates: [],
          soundboard,
        },
      ],
      playback: {
        activeCampaignId: 'camp-1',
        activeClimateId: null,
        activeTrackId: null,
        isPlaying: false,
        volume: 80,
        musicVolume: 100,
        ambientVolume: 100,
        sfxVolume: 100,
        isFadingToSilence: false,
        isShuffled: false,
        fadeAnimations: [],
        ambientRuntime: {},
      },
    },
  }
}

describe('Remote and compact soundboard visibility and fallback rendering (Task 008-A-R1)', () => {
  it('displays all campaign soundboard sounds in order with icon -> shortcut -> generic audio icon fallback and names', () => {
    const remote = bootRemoteScript()
    remote.receiveMessage(
      makeFullState([
        {
          id: 's-plain',
          name: 'Unassigned Door Creak',
          order: 2,
        },
        {
          id: 's-icon',
          name: 'Thunderclap',
          icon: 'CloudLightning',
          iconColor: '#E8652B',
          shortcutKey: 't',
          order: 0,
        },
        {
          id: 's-shortcut',
          name: 'Tavern Bell',
          shortcutKey: 'b',
          order: 1,
        },
        {
          id: 's-bad-icon-with-key',
          name: 'Sword Clash',
          icon: 'NonExistentIcon',
          shortcutKey: 's',
          order: 3,
        },
        {
          id: 's-proto-icon',
          name: 'Very Long Dramatic Orchestral Sting For Boss Entrance',
          icon: 'toString',
          order: 4,
          unavailable: true,
        },
      ]),
    )

    const soundboardEl = remote.elements.get('soundboard')!
    const toolSoundboardEl = remote.elements.get('tool-soundboard')!
    const listHtml = remote.elements.get('soundboard-list')!.innerHTML

    expect(soundboardEl.hidden).toBe(false)
    expect(toolSoundboardEl.hidden).toBe(false)
    expect(toolSoundboardEl.getAttribute('aria-label')).toBe('Open soundboard, 5 sounds')

    // All 5 pads rendered in ascending `order`: s-icon (0), s-shortcut (1), s-plain (2), s-bad-icon-with-key (3), s-proto-icon (4)
    const renderedIds = [...listHtml.matchAll(/data-sound-id="([^"]+)"/g)].map((m) => m[1])
    expect(renderedIds).toEqual([
      's-icon',
      's-shortcut',
      's-plain',
      's-bad-icon-with-key',
      's-proto-icon',
    ])

    const buttons = listHtml.match(/<button[\s\S]*?<\/button>/g) ?? []
    expect(buttons).toHaveLength(5)

    // 1. Assigned valid icon + custom color takes precedence over shortcut
    expect(buttons[0]).toContain('--sound-color:#E8652B')
    expect(buttons[0]).toContain('<svg')
    expect(buttons[0]).toContain(
      '<span class="soundboard__name" aria-hidden="true">Thunderclap</span>',
    )
    expect(buttons[0]).toContain('title="Thunderclap"')

    // 2. Assigned shortcut when no icon is present
    expect(buttons[1]).not.toContain('<svg')
    expect(buttons[1]).toContain('<span class="soundboard__key">B</span>')
    expect(buttons[1]).toContain(
      '<span class="soundboard__name" aria-hidden="true">Tavern Bell</span>',
    )

    // 3. Generic Volume2 audio icon fallback when neither icon nor shortcut is assigned
    expect(buttons[2]).toContain('<svg')
    expect(buttons[2]).toContain('M11 4.702') // Volume2 path from remote.js ICONS
    expect(buttons[2]).toContain(
      '<span class="soundboard__name" aria-hidden="true">Unassigned Door Creak</span>',
    )
    expect(buttons[2]).toContain('aria-label="Play Unassigned Door Creak"')

    // 4. Invalid icon name falls back to assigned shortcut letter
    expect(buttons[3]).not.toContain('<svg')
    expect(buttons[3]).toContain('<span class="soundboard__key">S</span>')

    // 5. Prototype property name rejected safely -> falls back to generic audio icon; unavailable state + full name preserved
    expect(buttons[4]).toContain('<svg')
    expect(buttons[4]).toContain('M11 4.702')
    expect(buttons[4]).toContain('unavailable')
    expect(buttons[4]).toContain(
      'aria-label="Retry Very Long Dramatic Orchestral Sting For Boss Entrance"',
    )
    expect(buttons[4]).toContain(
      'title="Very Long Dramatic Orchestral Sting For Boss Entrance — audio unavailable, tap to retry"',
    )
    expect(buttons[4]).toContain(
      '<span class="soundboard__name" aria-hidden="true">Very Long Dramatic Orchestral Sting For Boss Entrance</span>',
    )
  })

  it('escapes user-defined sound names safely in HTML content and attributes', () => {
    const remote = bootRemoteScript()
    remote.receiveMessage(
      makeFullState([
        {
          id: 's-xss',
          name: '<img src=x onerror="alert(1)"> & \'quotes\'',
          order: 0,
        },
      ]),
    )

    const listHtml = remote.elements.get('soundboard-list')!.innerHTML
    expect(listHtml).not.toContain('<img')
    expect(listHtml).toContain('&lt;img src=x onerror=&quot;alert(1)&quot;&gt;')
    expect(listHtml).toContain(
      '<span class="soundboard__name" aria-hidden="true">&lt;img src=x onerror="alert(1)"&gt; &amp; \'quotes\'</span>',
    )
  })

  it('preserves remote trigger commands, playback activity rings, and empty-campaign hiding', () => {
    const remote = bootRemoteScript()
    remote.receiveMessage(
      makeFullState([
        {
          id: 's-unassigned',
          name: 'Horn',
          order: 0,
        },
      ]),
    )

    const { item, key } = remote.clickSoundboardItem('s-unassigned')
    expect(item.classList.contains('firing')).toBe(true)
    expect(key.classList.contains('firing')).toBe(true)
    expect(remote.sentMessages).toContainEqual({
      type: 'trigger-soundboard',
      payload: { soundId: 's-unassigned' },
    })

    // Activity updates toggle .playing and attach progress/loop ring inside .soundboard__key
    remote.setActivityTarget('s-unassigned', item, key)
    remote.receiveMessage({
      type: 'soundboard-activity',
      payload: { soundId: 's-unassigned', playing: true, voiceCount: 1 },
    })
    expect(item.classList.contains('playing')).toBe(true)
    expect(key.classList.contains('playing')).toBe(true)
    expect(key.innerHTML).toContain('soundboard__loop')

    remote.receiveMessage({
      type: 'soundboard-activity',
      payload: { soundId: 's-unassigned', playing: false, voiceCount: 0 },
    })
    expect(item.classList.contains('playing')).toBe(false)
    expect(key.classList.contains('playing')).toBe(false)

    // Campaign with no soundboard sounds hides the soundboard button and section
    remote.receiveMessage(makeFullState([]))
    expect(remote.elements.get('soundboard')!.hidden).toBe(true)
    expect(remote.elements.get('tool-soundboard')!.hidden).toBe(true)
  })

  it('applies identical icon -> shortcut -> generic audio icon priority on desktop compact pads and preserves safe remote DTO projection', () => {
    expect(resolveSoundboardPadVisual({ icon: 'Bell', shortcutKey: 'b' })).toEqual({
      kind: 'icon',
      icon: SOUND_ICON_MAP.Bell,
      shortcutLetter: 'B',
    })
    expect(resolveSoundboardPadVisual({ icon: 'Bell' })).toEqual({
      kind: 'icon',
      icon: SOUND_ICON_MAP.Bell,
      shortcutLetter: undefined,
    })
    expect(resolveSoundboardPadVisual({ shortcutKey: 'k' })).toEqual({
      kind: 'shortcut',
      shortcutLetter: 'K',
    })
    expect(resolveSoundboardPadVisual({ icon: 'InvalidIcon', shortcutKey: 'm' })).toEqual({
      kind: 'shortcut',
      shortcutLetter: 'M',
    })
    expect(resolveSoundboardPadVisual({})).toEqual({
      kind: 'fallback',
      icon: Volume2,
    })
    expect(resolveSoundboardPadVisual({ icon: 'toString' })).toEqual({
      kind: 'fallback',
      icon: Volume2,
    })

    // Remote DTO includes sounds without icon/shortcut while stripping localFilePath
    const campaign: Campaign = {
      id: 'camp-1',
      name: 'Ravenloft',
      climates: [],
      soundboard: [
        {
          id: 'plain-1',
          name: 'Knock',
          localFilePath: 'C:\\Audio\\knock.wav',
          volume: 80,
          playbackMode: 'restart',
          duckBackground: true,
          duckMusicLevel: 25,
          order: 0,
        },
      ],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    }
    const projected = toRemoteCampaigns([campaign])
    expect(projected[0].soundboard).toEqual([
      {
        id: 'plain-1',
        name: 'Knock',
        shortcutKey: undefined,
        icon: undefined,
        iconColor: undefined,
        order: 0,
      },
    ])
    expect(JSON.stringify(projected)).not.toContain('localFilePath')
    expect(JSON.stringify(projected)).not.toContain('knock.wav')
  })
})
