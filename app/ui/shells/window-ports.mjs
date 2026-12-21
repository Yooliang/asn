import { applyFrame, initFrame, shellApi, windowApi } from '../lib/core/tauri.mjs'

export const PHONE_VIEWPORT = 'width=device-width,initial-scale=1,minimum-scale=1,maximum-scale=1,user-scalable=no,viewport-fit=cover,interactive-widget=resizes-content'

export function windowPortsFor(caps, screen = globalThis.document) {
  if (caps?.desktopWindow === true) return Object.freeze({ window: windowApi, shell: shellApi, initFrame })
  const done = async () => {}
  const none = async () => []
  return Object.freeze({
    window: Object.freeze({
      ...Object.fromEntries(Object.keys(windowApi).map(name => [name, done])),
      closeAllPanels: none,
      closeChats: none,
      openWindows: async () => [[], []],
      mainVisible: async () => screen?.visibilityState !== 'hidden',
      chatVisible: async () => false,
    }),
    shell: Object.freeze({ ...shellApi, showMain: done }),
    initFrame: async () => {
      applyFrame(true)
      if (caps?.biometric === true) screen?.querySelector?.('meta[name="viewport"]')?.setAttribute('content', PHONE_VIEWPORT)
    },
  })
}
