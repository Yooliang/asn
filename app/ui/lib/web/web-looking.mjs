export const LOOK_BEAT_MS = 2000
export const LOOK_KEEP_MS = 5000

let tabs = null

export const setLookingTabs = v => { tabs = v }
export const lookedAtElsewhere = id => tabs?.lookedAt(id) === true

export function tellLooking(looking, { screen, every = setInterval }) {
  const tell = () => tabs?.look(looking())
  screen.onVisibility(tell)
  screen.onFocus(tell)
  screen.onBlur(tell)
  every(tell, LOOK_BEAT_MS)
  tell()
  return tell
}
