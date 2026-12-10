import { capsAndroid } from './caps-android.mjs'
import { capsDesktop } from './caps-desktop.mjs'
import { ATTRS_ANDROID, ATTRS_DESKTOP } from './platform-attrs.mjs'
import { windowPortsFor } from './window-ports.mjs'

export function shellOf(host) {
  const isPhone = Boolean(host?.AsnAndroid)
  return Object.freeze({ isPhone, caps: isPhone ? capsAndroid : capsDesktop, attrs: isPhone ? ATTRS_ANDROID : ATTRS_DESKTOP })
}

export const { isPhone, caps, attrs } = shellOf(globalThis)

export const { window: windowPorts, shell: shellPorts, initFrame: initShellFrame } = windowPortsFor(caps)
