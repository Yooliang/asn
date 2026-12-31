import { createGeminiSwitcher } from './model-gemini.mjs'
import { createRemoteModelSwitcher } from './model-remote.mjs'
import { createModelSwitcher, modelRoute } from './model-switch.mjs'

const log = m => console.info('[ASN]', m)

const MAKERS = {
  local: ({ local }) => createModelSwitcher({ transport: local, log }),
  remote: ({ api }) => createRemoteModelSwitcher({ api }),
  gemini: ({ api, selfNode }) => createGeminiSwitcher({ api, selfNode }),
}

export function modelSwitcherFor(friend, ctx) {
  return MAKERS[modelRoute(friend, ctx.selfNode)]?.(ctx) ?? null
}
