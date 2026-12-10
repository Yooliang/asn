import { capsAndroid } from './caps-android.mjs'
import { capsDesktop } from './caps-desktop.mjs'
import { ATTRS_ANDROID, ATTRS_DESKTOP } from './platform-attrs.mjs'

export function shellOf(host) {
  const isPhone = Boolean(host?.AsnAndroid)
  return Object.freeze({ isPhone, caps: isPhone ? capsAndroid : capsDesktop, attrs: isPhone ? ATTRS_ANDROID : ATTRS_DESKTOP })
}

export const { isPhone, caps, attrs } = shellOf(globalThis)
