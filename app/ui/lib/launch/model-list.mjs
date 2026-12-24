import { createModelLoader } from './local-models.mjs'
import { machinesByNode } from '../mobile/mobile-launch.mjs'

export function createListSwitcher({ api, selfNode, vendor, choicesOf, typeIn = null, loader = createModelLoader }) {
  return {
    query(friend, { signal, force = false } = {}) {
      const where = friend.node === selfNode && typeof api.agentModels === 'function' ? 'local' : 'remote'
      const fetch = where === 'local' ? a => api.agentModels(a) : async () => machinesByNode(await api.launchers())[friend.node]?.launcher ?? null
      return new Promise(done => {
        const lists = loader({
          fetch, where,
          onChange(_vendor, view) {
            if (view.loading || view.state === 'pending') return
            if (view.models.length) done({ state: 'ready', reason: view.note, choices: choicesOf(view.models, friend.model) })
            else if (typeIn) done({ state: 'ready', reason: view.note, choices: { ...choicesOf([], friend.model), typed: typeIn } })
            else done({ state: 'none', reason: view.note, choices: null })
          },
        })
        signal?.addEventListener('abort', () => { lists.reset(); done(null) }, { once: true })
        void lists.load(vendor, { force })
      })
    },
    request: ({ model = '' }) => ({ op: 'model', input: { model } }),
  }
}
