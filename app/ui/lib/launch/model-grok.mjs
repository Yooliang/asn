import { t } from '../i18n/t.mjs'
import { createListSwitcher, createTypedSwitcher } from './model-list.mjs'
import { effortLabel } from './model-choices.mjs'
import { isValidModelId } from './model-id.mjs'
import { ACP_MODEL_HINT } from '../partner/partner-ops.mjs'
import { runPartnerOp } from '../partner/partner-ops-ui.mjs'

const EFFORT_RE = /^[a-z]{1,16}$/
const INFO_WAIT_MS = 12000
const levelsOf = raw => (Array.isArray(raw) ? raw : []).filter(id => typeof id === 'string' && EFFORT_RE.test(id)).map(id => ({ id, label: effortLabel(id) }))
export const typeIn = (note, placeholder = t('model.grok_example')) => ({ note, placeholder, problem: v => (isValidModelId(v) ? '' : ACP_MODEL_HINT) })

export function workerChoices(list, current, effect = t('model.worker_effect')) {
  const models = list.map(m => ({ id: m.id, label: m.label })), code = String(current ?? '').trim()
  const known = models.some(m => m.id === code)
  return { models, now: { model: known ? code : '', version: '', effort: '', name: known ? '' : code }, effect, busy: '' }
}

function whyNoEffort(info) {
  if (info == null) return ''
  if (!Object.hasOwn(info, 'efforts')) return t('model.old_computer')
  return info.process_running === false ? t('model.grok_not_running') : ''
}

export function grokChoices(list, current, info = null) {
  const code = String(info?.model || current || '').trim()
  const c = workerChoices(list, code, t('model.grok_effect'))
  const tunable = Array.isArray(info?.efforts) && info.process_running !== false
  const others = m => info?.model_efforts?.[m.id] ?? (tunable ? list.find(l => l.id === m.id).efforts : [])
  const models = c.models.map(m => ({ ...m, efforts: levelsOf(m.id === code ? info?.efforts : others(m)) }))
  const effort = models.find(m => m.id === code)?.efforts.some(e => e.id === info?.effort) ? info.effort : ''
  return { ...c, models, now: { ...c.now, effort }, modelNote: whyNoEffort(info) }
}

export const createWorkerSwitcher = () => createTypedSwitcher({ choicesOf: workerChoices, typeIn: typeIn(t('model.worker_type_in')) })

function infoWithin(ms, vendor, ask) {
  return new Promise(done => {
    let late = false
    const timer = setTimeout(() => { late = true; console.info('[ASN] settings not answered in time', vendor); done(null) }, ms)
    void ask(() => late).then(v => (v?.phase === 'done' ? v.result : null), e => { console.info('[ASN] settings unreadable', vendor, e?.message ?? e); return null })
      .then(v => { clearTimeout(timer); done(v) })
  })
}

export const createGrokSwitcher = o => createThinkingSwitcher({ ...o, vendor: 'grok', typed: typeIn(t('model.grok_type_in')) })

export function createThinkingSwitcher({ api, selfNode, vendor, typed: byHand, run = runPartnerOp, infoWaitMs = INFO_WAIT_MS }) {
  const lists = createListSwitcher({ api, selfNode, vendor, choicesOf: (list, current) => ({ ...grokChoices(list, current), list }), typeIn: byHand })
  return {
    async query(friend, o = {}) {
      const [st, info] = await Promise.all([
        lists.query(friend, o),
        infoWithin(infoWaitMs, vendor, late => run(api, friend, 'info', {}, { cancelled: () => late() || o.signal?.aborted === true })),
      ])
      if (!st?.choices) return st
      const { typed, list } = st.choices, choices = grokChoices(list, friend.model, info)
      return { ...st, reason: st.reason || (info ? '' : t('model.grok_unread')), choices: { ...choices, ...(typed ? { typed } : {}) } }
    },
    request: ({ model = '', effort = '' }) => ({ op: 'model', input: { model, ...(effort ? { effort } : {}) } }),
  }
}
