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
  bus.gain.value = 1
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

/** Music post-mixer output bus with dedicated peak analyser. */
export function getMusicOutputNode(): GainNode {
  if (!musicOutput) musicOutput = createMeteredBus('music')
  return musicOutput
}

/** Ambient post-mixer output bus with dedicated peak analyser. */
export function getAmbientOutputNode(): GainNode {
  if (!ambientOutput) ambientOutput = createMeteredBus('ambient')
  return ambientOutput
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
