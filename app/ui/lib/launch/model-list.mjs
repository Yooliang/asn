import { createModelLoader } from './local-models.mjs'
import { machinesByNode } from '../mobile/mobile-launch.mjs'

const request = ({ model = '' }) => ({ op: 'model', input: { model } })
const typedState = (friend, { choicesOf, typeIn, reason = '' }) => ({ state: 'ready', reason, choices: { ...choicesOf([], friend.model), typed: typeIn } })

export const createTypedSwitcher = o => ({ query: async friend => typedState(friend, o), request })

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
            else if (typeIn) done(typedState(friend, { choicesOf, typeIn, reason: view.note }))
            else done({ state: 'none', reason: view.note, choices: null })
          },
        })
        signal?.addEventListener('abort', () => { lists.reset(); done(null) }, { once: true })
        void lists.load(vendor, { force })
      })
    },
    request,
  }
}
