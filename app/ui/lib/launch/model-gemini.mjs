import { EFFORTS } from './model-choices.mjs'
import { createModelLoader } from './local-models.mjs'
import { machinesByNode } from '../mobile/mobile-launch.mjs'

const VENDOR = 'gemini'
const CODE_TAIL = /^(.+)-(low|medium|high|xhigh|max)$/
const NAME_TAIL = /^(.+?)\s*\((low|medium|high|xhigh|max)\)$/i
const EFFECT = '會帶同一段對話短暫重開（幾秒），選好的會記下來。正在處理信件時不能換，等它做完再試。'

export function splitCode({ id, label }) {
  const code = CODE_TAIL.exec(id), name = NAME_TAIL.exec(label)
  if (!code || code[2] !== name?.[2].toLowerCase()) return { base: id, label, effort: '' }
  return { base: code[1], label: name[1], effort: code[2] }
}

export function geminiModels(list) {
  const found = new Map()
  for (const m of list) {
    const { base, label, effort } = splitCode(m)
    if (!found.has(base)) found.set(base, { id: base, label, codes: [] })
    found.get(base).codes.push({ effort, send: m.id, name: m.label })
  }
  return [...found.values()].flatMap(({ id, label, codes }) => {
    const efforts = EFFORTS.flatMap(e => codes.filter(c => c.effort === e.id).map(c => ({ ...e, send: c.send })))
    if (efforts.length > 1 && efforts.length === codes.length) return [{ id, label, efforts }]
    return codes.map(c => ({ id: c.send, label: codes.length > 1 ? c.name : label, efforts: [] }))
  })
}

export function geminiChoices(list, current) {
  const models = geminiModels(list)
  const code = String(current ?? '').trim()
  const level = models.flatMap(m => m.efforts.map(e => ({ model: m.id, effort: e.id, send: e.send }))).find(e => e.send === code)
  const model = level?.model ?? models.find(m => m.id === code)?.id ?? ''
  return { models, now: { model, version: '', effort: level?.effort ?? '', name: model ? '' : code }, effect: EFFECT, busy: '' }
}

export function createGeminiSwitcher({ api, selfNode, loader = createModelLoader }) {
  return {
    query(friend, { signal, force = false } = {}) {
      const where = friend.node === selfNode && typeof api.agentModels === 'function' ? 'local' : 'remote'
      const fetch = where === 'local' ? a => api.agentModels(a) : async () => machinesByNode(await api.launchers())[friend.node]?.launcher ?? null
      return new Promise(done => {
        const lists = loader({
          fetch, where, vendorLabel: () => 'Gemini',
          onChange(_vendor, view) {
            if (view.loading || view.state === 'pending') return
            if (!view.models.length) done({ state: 'none', reason: view.note, choices: null })
            else done({ state: 'ready', reason: view.note, choices: geminiChoices(view.models, friend.model) })
          },
        })
        signal?.addEventListener('abort', () => { lists.reset(); done(null) }, { once: true })
        void lists.load(VENDOR, { force })
      })
    },
    request: ({ model = '' }) => ({ op: 'model', input: { model } }),
  }
}
