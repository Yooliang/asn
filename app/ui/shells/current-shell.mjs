import { capsAndroid } from './caps-android.mjs'
import { capsDesktop } from './caps-desktop.mjs'
import { capsWeb } from './caps-web.mjs'
import { ATTRS_ANDROID, ATTRS_DESKTOP, webAttrs } from './platform-attrs.mjs'
import { windowPortsFor } from './window-ports.mjs'
import { host as pageHost } from '../lib/core/host.mjs'

export function shellOf(host, injected = null) {
  const isPhone = Boolean(host?.AsnAndroid)
  const isWeb = !isPhone && injected?.kind === 'web'
  const kind = isPhone ? 'phone' : isWeb ? 'web' : 'desktop'
  return Object.freeze({ isPhone, isWeb, caps: isPhone ? capsAndroid : isWeb ? capsWeb : capsDesktop, attrs: isPhone ? ATTRS_ANDROID : isWeb ? webAttrs(host) : ATTRS_DESKTOP, kind })
}

export const { isPhone, isWeb, caps, attrs, kind: shellKind } = shellOf(globalThis, pageHost)

export const { window: windowPorts, shell: shellPorts, initFrame: initShellFrame } = windowPortsFor(caps)
