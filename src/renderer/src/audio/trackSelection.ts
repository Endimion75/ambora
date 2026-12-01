/**
 * Pure track-selection helpers for the audio engine. Dependency-free (no DOM, no
 * AudioContext) so the shuffle and fallback logic can be unit-tested directly.
 *
 * Indices returned by these helpers are positions in the engine's play-ordered
 * track list (sorted by `order`).
 */

const EMPTY_SET: ReadonlySet<string> = new Set()

/**
 * Indices of tracks eligible to play: those whose id is NOT in `disabled` and
 * NOT in `failed`. When `allowFailedFallback` is true (default, loop mode) and
 * every enabled track has failed, falls back to all enabled indices so playback
 * can still attempt something — while `disabled` (hard-excluded) tracks are
 * never selected. When `allowFailedFallback` is false (Play-once mode), failed
 * and hard-excluded tracks are never fallen back to. Returns `[]` when no
 * tracks are eligible.
 */
export function eligibleIndices(
  ids: readonly string[],
  failed: ReadonlySet<string>,
  disabled: ReadonlySet<string> = EMPTY_SET,
  allowFailedFallback = true,
): number[] {
  const eligible: number[] = []
  const enabled: number[] = []
  for (let i = 0; i < ids.length; i++) {
    if (disabled.has(ids[i])) continue
    enabled.push(i)
    if (!failed.has(ids[i])) eligible.push(i)
  }
  if (eligible.length > 0) return eligible
  return allowFailedFallback ? enabled : []
}

/**
 * Next index after `current` in play order, skipping disabled and failed tracks
 * and wrapping. Falls back to the next enabled index when every enabled track
 * has failed only if `allowFailedFallback` is true (loop mode); returns `-1`
 * when no eligible tracks remain.
 */
export function nextSequentialIndex(
  current: number,
  ids: readonly string[],
  failed: ReadonlySet<string>,
  disabled: ReadonlySet<string> = EMPTY_SET,
  allowFailedFallback = true,
): number {
  const n = ids.length
  if (n === 0) return -1
  for (let step = 1; step <= n; step++) {
    const idx = (((current + step) % n) + n) % n
    if (!disabled.has(ids[idx]) && !failed.has(ids[idx])) return idx
  }
  if (!allowFailedFallback) return -1
  for (let step = 1; step <= n; step++) {
    const idx = (((current + step) % n) + n) % n
    if (!disabled.has(ids[idx])) return idx
  }
  return -1
}

/**
 * Previous index before `current` in play order, skipping disabled and failed
 * tracks and wrapping. Falls back to the previous enabled index when every
 * enabled track has failed, and returns `-1` when no tracks are enabled.
 */
export function previousSequentialIndex(
  current: number,
  ids: readonly string[],
  failed: ReadonlySet<string>,
  disabled: ReadonlySet<string> = EMPTY_SET,
): number {
  const n = ids.length
  if (n === 0) return -1
  for (let step = 1; step <= n; step++) {
    const idx = (((current - step) % n) + n) % n
    if (!disabled.has(ids[idx]) && !failed.has(ids[idx])) return idx
  }
  for (let step = 1; step <= n; step++) {
    const idx = (((current - step) % n) + n) % n
    if (!disabled.has(ids[idx])) return idx
  }
  return -1
}

/** Fingerprint for cases where only membership matters, regardless of play order. */
export function trackSetFingerprint(ids: readonly string[]): string {
  return [...ids].sort().join(',')
}

/** Fingerprint for index-based state that must reset when play order changes. */
export function trackOrderFingerprint(ids: readonly string[]): string {
  return ids.join(',')
}

/**
 * A shuffle "bag": draws each eligible track once per cycle (as a shuffled queue)
 * before repeating, guaranteeing full coverage — unlike a stateless random pick,
 * which can starve some tracks indefinitely. Refills automatically, resets when
 * the track set changes (tracked by `fingerprint`), avoids immediately
 * repeating the just-played track across refills, and never selects disabled
 * tracks (returning `-1` when no tracks are enabled).
 */
export class ShuffleBag {
  private queue: number[] = []
  private fingerprint: string | null = null

  constructor(private rng: () => number = Math.random) {}

  reset(): void {
    this.queue = []
    this.fingerprint = null
  }

  next(
    ids: readonly string[],
    failed: ReadonlySet<string>,
    currentIndex: number,
    fingerprint: string,
    disabled: ReadonlySet<string> = EMPTY_SET,
    allowFailedFallback = true,
  ): number {
    if (ids.length === 0) return -1
    if (this.fingerprint !== fingerprint) {
      this.queue = []
      this.fingerprint = fingerprint
    }
    if ((disabled.size > 0 || (!allowFailedFallback && failed.size > 0)) && this.queue.length > 0) {
      this.queue = this.queue.filter(
        (idx) =>
          idx >= 0 &&
          idx < ids.length &&
          !disabled.has(ids[idx]) &&
          (allowFailedFallback || !failed.has(ids[idx])),
      )
    }
    if (this.queue.length === 0) {
      const eligible = eligibleIndices(ids, failed, disabled, allowFailedFallback)
      if (eligible.length === 0) return -1
      this.queue = this.shuffle(eligible)
      const last = this.queue.length - 1
      if (this.queue.length > 1 && this.queue[last] === currentIndex) {
        const j = Math.floor(this.rng() * last)
        ;[this.queue[j], this.queue[last]] = [this.queue[last], this.queue[j]]
      }
    }
    const idx = this.queue.pop()
    return idx ?? -1
  }

  private shuffle(arr: number[]): number[] {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(this.rng() * (i + 1))
      ;[arr[i], arr[j]] = [arr[j], arr[i]]
    }
    return arr
  }
}
