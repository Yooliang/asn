import { androidBridge } from '../../shells/android-bridge.mjs'

let mine

export function phonePhotoLocation(win = globalThis) {
  if (win !== globalThis) return androidBridge(win, { log: () => {} })?.photo ?? null
  if (mine === undefined) mine = androidBridge(win)?.photo ?? null
  return mine
}

export const PHONE_PHOTO_NEEDS_YOU = Object.freeze(['ask', 'denied'])
