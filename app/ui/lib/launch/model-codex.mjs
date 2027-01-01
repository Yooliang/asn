import { t } from '../i18n/t.mjs'
import { effortLabel } from './model-choices.mjs'
import { createListSwitcher } from './model-list.mjs'
import { noInfoReason } from './model-remote.mjs'
import { runPartnerOp } from '../partner/partner-ops-ui.mjs'

const CODE = /^gpt-(\d+(?:\.\d+)?)-([a-z]+)$/

const levels = m => (m.efforts ?? []).map(id => ({ id, label: effortLabel(id) }))
const newer = (a, b) => { const [x, y] = [a, b].map(v => v.label.split('.').map(Number)); return y[0] - x[0] || (y[1] ?? 0) - (x[1] ?? 0) }

export function codexModels(list) {
  const found = new Map()
  for (const m of list) {
    const [, version, family] = CODE.exec(m.id) ?? []
    if (!family) { found.set(m.id, { id: m.id, label: m.label, versions: [], efforts: levels(m) }); continue }
    if (!found.has(family)) found.set(family, { id: family, label: family[0].toUpperCase() + family.slice(1), versions: [] })
    found.get(family).versions.push({ label: version, send: m.id, efforts: levels(m) })
  }
  return [...found.values()].map(m => ({ ...m, versions: m.versions.sort(newer) }))
}

export function codexChoices(list, { model = '', effort = '' } = {}) {
  const models = codexModels(list), code = String(model ?? '').trim()
  const at = models.flatMap(m => (m.versions.length ? m.versions.map(v => ({ model: m.id, version: v.label, send: v.send })) : [{ model: m.id, version: '', send: m.id }])).find(m => m.send === code)
  return {
    models, modelNote: code && !at ? t('model.codex_outside') : '',
    now: { model: at?.model ?? '', version: at?.version ?? '', name: at ? '' : code, effort: effort ?? '' },
    effect: t('model.reopen_effect'), busy: t('model.reopen_busy'),
  }
}

export function createCodexSwitcher({ run = runPartnerOp, ...o }) {
  const list = createListSwitcher({ ...o, vendor: 'codex', choicesOf: models => models })
  return {
    async query(friend, { signal, force = false } = {}) {
      const [read, info] = await Promise.all([
        list.query(friend, { signal, force }),
        run(o.api, friend, 'info', {}, { cancelled: () => signal?.aborted === true }),
      ])
      if (!read?.choices) return read
      const now = info?.phase === 'done' ? info.result : null
      if (!now) return { state: 'none', reason: noInfoReason(info), choices: null }
      const idle = now.status === 'idle'
      return { state: idle ? 'ready' : 'busy', reason: idle ? read.reason : t('model.wait_idle'), choices: codexChoices(read.choices, now) }
    },
    request: ({ model = '', effort = '' }) => ({ op: 'model', input: { model, effort } }),
  }
}
