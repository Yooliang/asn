export const SAME_SOUND_GAP_MS = 300

export function oneAtATime(sounds, now = () => performance.now()) {
  const last = new Map()
  const once = (key, play) => () => {
    const t = now()
    if (t - (last.get(key) ?? -Infinity) < SAME_SOUND_GAP_MS) return
    last.set(key, t)
    play()
  }
  return Object.fromEntries(Object.entries(sounds).map(([key, play]) => [key, once(key, play)]))
}
