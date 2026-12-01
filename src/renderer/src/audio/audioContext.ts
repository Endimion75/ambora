/**
 * Single shared AudioContext and master/bus output graph for the renderer.
 *
 * The music engine (dual-channel crossfade), ambient engine, and soundboard
 * engine all graph into one shared output bus so stereo output metering and
 * per-bus post-mixer metering reflect actual live output levels.
 *
 * Ownership lives here instead of in AudioEngine so AmbientEngine and
 * SoundboardEngine don't have to import AudioEngine (which imports them back).
 *
 * Adapted from Elettrico's general-controls-and-mixer contribution.
 */

let ctx: AudioContext | null = null
let output: GainNode | null = null
let musicOutput: GainNode | null = null
let ambientOutput: GainNode | null = null
let musicMeter: AnalyserNode | null = null
let ambientMeter: AnalyserNode | null = null
let leftMeter: AnalyserNode | null = null
let rightMeter: AnalyserNode | null = null

interface DuckRampState {
  startValue: number
  targetValue: number
  currentValue: number
  startTimeMs: number
  durationMs: number
}

function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now()
}

function createInitialRamp(): DuckRampState {
  return {
    startValue: 1,
    targetValue: 1,
    currentValue: 1,
    startTimeMs: 0,
    durationMs: 0,
  }
}

let musicDuckRamp: DuckRampState = createInitialRamp()
let ambientDuckRamp: DuckRampState = createInitialRamp()
let musicDuckRafId: number | null = null
let musicDuckTimerId: ReturnType<typeof setTimeout> | null = null
const musicDuckListeners = new Set<(multiplier: number) => void>()

function clampMultiplier(value: number): number {
  if (!Number.isFinite(value)) return 1
  return Math.max(0, Math.min(1, value))
}

function evaluateRamp(ramp: DuckRampState, timestampMs: number): number {
  if (ramp.durationMs <= 0) return ramp.targetValue
  const elapsed = Math.max(0, timestampMs - ramp.startTimeMs)
  const progress = Math.min(1, elapsed / ramp.durationMs)
  return ramp.startValue + (ramp.targetValue - ramp.startValue) * progress
}

function remainingRampSec(ramp: DuckRampState, timestampMs: number): number {
  if (ramp.durationMs <= 0) return 0
  const remainingMs = ramp.durationMs - Math.max(0, timestampMs - ramp.startTimeMs)
  return remainingMs > 0 ? remainingMs / 1000 : 0
}

function cancelMusicDuckTicker(): void {
  if (musicDuckRafId !== null) {
    if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(musicDuckRafId)
    musicDuckRafId = null
  }
  if (musicDuckTimerId !== null) {
    clearTimeout(musicDuckTimerId)
    musicDuckTimerId = null
  }
}

function notifyMusicDuckListeners(multiplier: number): void {
  for (const listener of musicDuckListeners) {
    listener(multiplier)
  }
}

function scheduleMusicDuckTick(): void {
  const step = (): void => {
    musicDuckRafId = null
    musicDuckTimerId = null
    const timestamp = nowMs()
    const value = evaluateRamp(musicDuckRamp, timestamp)
    musicDuckRamp.currentValue = value
    notifyMusicDuckListeners(value)
    if (remainingRampSec(musicDuckRamp, timestamp) > 0) {
      scheduleMusicDuckTick()
    } else {
      musicDuckRamp.startValue = musicDuckRamp.targetValue
      musicDuckRamp.currentValue = musicDuckRamp.targetValue
      musicDuckRamp.durationMs = 0
    }
  }

  if (typeof requestAnimationFrame === 'function') {
    musicDuckRafId = requestAnimationFrame(step)
  } else {
    musicDuckTimerId = setTimeout(step, 16)
  }
}

function rampGain(bus: GainNode, target: number, now: number, duration: number): void {
  const current = bus.gain.value
  bus.gain.cancelScheduledValues(now)
  if (duration <= 0) {
    bus.gain.setValueAtTime(target, now)
  } else {
    bus.gain.setValueAtTime(current, now)
    bus.gain.linearRampToValueAtTime(target, now + duration)
  }
}

function syncNewBusToDuckRamp(
  bus: GainNode,
  ramp: DuckRampState,
  audioContext: AudioContext,
): void {
  const timestamp = nowMs()
  const current = evaluateRamp(ramp, timestamp)
  const remainingSec = remainingRampSec(ramp, timestamp)
  bus.gain.value = current
  if (remainingSec > 0) {
    const now = audioContext.currentTime
    bus.gain.cancelScheduledValues(now)
    bus.gain.setValueAtTime(current, now)
    bus.gain.linearRampToValueAtTime(ramp.targetValue, now + remainingSec)
  }
}

export function getAudioContext(): AudioContext {
  if (!ctx || ctx.state === 'closed') {
    ctx = new AudioContext()
  }
  if (ctx.state === 'suspended') {
    void ctx.resume()
  }
  return ctx
}

/** Shared final output bus. All Web Audio engines route here before the device. */
export function getAudioOutputNode(): AudioNode {
  const audioContext = getAudioContext()
  if (output) return output

  output = audioContext.createGain()
  output.connect(audioContext.destination)

  // Lightweight unit-test contexts may omit analyser/splitter nodes; audio still
  // plays normally while live meters degrade gracefully to null.
  if (
    typeof audioContext.createChannelSplitter === 'function' &&
    typeof audioContext.createAnalyser === 'function'
  ) {
    const splitter = audioContext.createChannelSplitter(2)
    leftMeter = audioContext.createAnalyser()
    rightMeter = audioContext.createAnalyser()
    leftMeter.fftSize = 256
    rightMeter.fftSize = 256
    leftMeter.smoothingTimeConstant = 0.75
    rightMeter.smoothingTimeConstant = 0.75
    output.connect(splitter)
    splitter.connect(leftMeter, 0)
    splitter.connect(rightMeter, 1)
  }

  return output
}

function createMeteredBus(kind: 'music' | 'ambient'): GainNode {
  const audioContext = getAudioContext()
  const bus = audioContext.createGain()
  syncNewBusToDuckRamp(bus, kind === 'music' ? musicDuckRamp : ambientDuckRamp, audioContext)
  bus.connect(getAudioOutputNode())
  if (typeof audioContext.createAnalyser === 'function') {
    const meter = audioContext.createAnalyser()
    meter.fftSize = 256
    meter.smoothingTimeConstant = 0.75
    bus.connect(meter)
    if (kind === 'music') musicMeter = meter
    else ambientMeter = meter
  }
  return bus
}

/** Music post-mixer output bus with dedicated peak analyser and independent ducking. */
export function getMusicOutputNode(): GainNode {
  if (!musicOutput) musicOutput = createMeteredBus('music')
  return musicOutput
}

/** Ambient post-mixer output bus with dedicated peak analyser and independent ducking. */
export function getAmbientOutputNode(): GainNode {
  if (!ambientOutput) ambientOutput = createMeteredBus('ambient')
  return ambientOutput
}

/**
 * Smoothly set independent background ducking multipliers (0-1) for music and
 * ambient buses. A multiplier of 1 restores normal level; 0 silences the bus.
 * Drives both Web Audio output buses and non-Web-Audio subscribers (YouTube).
 */
export function setBackgroundDuck(
  musicMultiplier: number,
  ambientMultiplier: number,
  fadeSec: number,
): void {
  const audioContext = getAudioContext()
  const now = audioContext.currentTime
  const timestamp = nowMs()
  const duration = Math.max(0, Number.isFinite(fadeSec) ? fadeSec : 0)
  const nextMusic = clampMultiplier(musicMultiplier)
  const nextAmbient = clampMultiplier(ambientMultiplier)

  const musicBus = getMusicOutputNode()
  const ambientBus = getAmbientOutputNode()

  const currentMusic = evaluateRamp(musicDuckRamp, timestamp)
  const musicTargetChanged =
    Math.abs(nextMusic - musicDuckRamp.targetValue) > 1e-6 ||
    (duration === 0 && Math.abs(nextMusic - currentMusic) > 1e-6)

  if (musicTargetChanged) {
    rampGain(musicBus, nextMusic, now, duration)
    cancelMusicDuckTicker()
    if (duration <= 0 || Math.abs(currentMusic - nextMusic) <= 1e-6) {
      musicDuckRamp = {
        startValue: nextMusic,
        targetValue: nextMusic,
        currentValue: nextMusic,
        startTimeMs: timestamp,
        durationMs: 0,
      }
      notifyMusicDuckListeners(nextMusic)
    } else {
      musicDuckRamp = {
        startValue: currentMusic,
        targetValue: nextMusic,
        currentValue: currentMusic,
        startTimeMs: timestamp,
        durationMs: duration * 1000,
      }
      notifyMusicDuckListeners(currentMusic)
      scheduleMusicDuckTick()
    }
  }

  const currentAmbient = evaluateRamp(ambientDuckRamp, timestamp)
  const ambientTargetChanged =
    Math.abs(nextAmbient - ambientDuckRamp.targetValue) > 1e-6 ||
    (duration === 0 && Math.abs(nextAmbient - currentAmbient) > 1e-6)

  if (ambientTargetChanged) {
    rampGain(ambientBus, nextAmbient, now, duration)
    ambientDuckRamp =
      duration <= 0 || Math.abs(currentAmbient - nextAmbient) <= 1e-6
        ? {
            startValue: nextAmbient,
            targetValue: nextAmbient,
            currentValue: nextAmbient,
            startTimeMs: timestamp,
            durationMs: 0,
          }
        : {
            startValue: currentAmbient,
            targetValue: nextAmbient,
            currentValue: currentAmbient,
            startTimeMs: timestamp,
            durationMs: duration * 1000,
          }
  }
}

/** Immediately cancel ducking ramps and restore both background buses to 1.0 without creating a context. */
export function resetBackgroundDuck(): void {
  cancelMusicDuckTicker()
  const wasDucked =
    musicDuckRamp.targetValue < 1 ||
    musicDuckRamp.currentValue < 1 ||
    ambientDuckRamp.targetValue < 1 ||
    ambientDuckRamp.currentValue < 1
  musicDuckRamp = createInitialRamp()
  ambientDuckRamp = createInitialRamp()

  if (wasDucked && ctx && ctx.state !== 'closed') {
    const now = ctx.currentTime
    if (musicOutput) rampGain(musicOutput, 1, now, 0)
    if (ambientOutput) rampGain(ambientOutput, 1, now, 0)
  }

  if (wasDucked) {
    notifyMusicDuckListeners(1)
  }
}

/** Current interpolated music ducking multiplier (0-1) for non-Web-Audio players (YouTube). */
export function getMusicDuckMultiplier(): number {
  const timestamp = nowMs()
  const value = evaluateRamp(musicDuckRamp, timestamp)
  musicDuckRamp.currentValue = value
  return value
}

/** True while music ducking is targeting < 100% or still ramping back to 100%. */
export function isMusicDuckingActive(): boolean {
  return musicDuckRamp.targetValue < 1 || getMusicDuckMultiplier() < 1
}

/** Subscribe to live music ducking multiplier updates (used by AudioEngine for YouTube tracks). */
export function subscribeMusicDuckMultiplier(listener: (multiplier: number) => void): () => void {
  musicDuckListeners.add(listener)
  return () => {
    musicDuckListeners.delete(listener)
  }
}

export function getBusMeterAnalysers(): {
  music: AnalyserNode | null
  ambient: AnalyserNode | null
} {
  return { music: musicMeter, ambient: ambientMeter }
}

export function getOutputMeterAnalysers(): {
  left: AnalyserNode | null
  right: AnalyserNode | null
} {
  return { left: leftMeter, right: rightMeter }
}

/** The current context without creating one — for teardown paths. */
export function peekAudioContext(): AudioContext | null {
  return ctx
}

export function closeAudioContext(): void {
  cancelMusicDuckTicker()
  const hadMusicDuck = musicDuckRamp.targetValue < 1 || musicDuckRamp.currentValue < 1
  musicDuckRamp = createInitialRamp()
  ambientDuckRamp = createInitialRamp()
  if (hadMusicDuck) {
    notifyMusicDuckListeners(1)
  }
  musicOutput?.disconnect()
  ambientOutput?.disconnect()
  musicMeter?.disconnect()
  ambientMeter?.disconnect()
  output?.disconnect()
  leftMeter?.disconnect()
  rightMeter?.disconnect()
  output = null
  musicOutput = null
  ambientOutput = null
  musicMeter = null
  ambientMeter = null
  leftMeter = null
  rightMeter = null
  void ctx?.close()
  ctx = null
}
