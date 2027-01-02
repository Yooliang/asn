import { createCodexSwitcher } from './model-codex.mjs'
import { createGeminiSwitcher } from './model-gemini.mjs'
import { createGrokSwitcher } from './model-grok.mjs'
import { createMinimaxSwitcher } from './model-minimax.mjs'
import { createMuseSwitcher } from './model-muse.mjs'
import { createPiSwitcher } from './model-pi.mjs'
import { createRemoteModelSwitcher } from './model-remote.mjs'
import { createModelSwitcher, modelRoute } from './model-switch.mjs'
import { createWorkerSwitcher } from './model-worker.mjs'

const log = m => console.info('[ASN]', m)

const MAKERS = {
  local: ({ local }) => createModelSwitcher({ transport: local, log }),
  remote: ({ api }) => createRemoteModelSwitcher({ api }),
  gemini: ({ api, selfNode }) => createGeminiSwitcher({ api, selfNode }),
  grok: ({ api, selfNode }) => createGrokSwitcher({ api, selfNode }),
  codex: ({ api, selfNode }) => createCodexSwitcher({ api, selfNode }),
  minimax: ({ api, selfNode }) => createMinimaxSwitcher({ api, selfNode }),
  muse: ({ api, selfNode }) => createMuseSwitcher({ api, selfNode }),
  worker: createWorkerSwitcher,
  pi: ({ api, selfNode }) => createPiSwitcher({ api, selfNode }),
}

export function modelSwitcherFor(friend, ctx) {
  return MAKERS[modelRoute(friend, ctx.selfNode)]?.(ctx) ?? null
}
