import { createListSwitcher, createTypedSwitcher } from './model-list.mjs'
import { ACP_MODEL_HINT, ACP_MODEL_RE } from '../partner/partner-ops.mjs'

const EFFECT = '對話會保留，選好的會記下來。正在處理信件時不能換，等它做完再試。'
const TYPE_IN = Object.freeze({
  note: '可以自己輸入代號；電腦會跟這個工作者能用的比對，不在裡面會列出可以選的。',
  placeholder: '例如 grok-4.6', problem: v => (ACP_MODEL_RE.test(v) ? '' : ACP_MODEL_HINT),
})

export function workerChoices(list, current, effect = EFFECT) {
  const models = list.map(m => ({ id: m.id, label: m.label })), code = String(current ?? '').trim()
  const known = models.some(m => m.id === code)
  return { models, now: { model: known ? code : '', version: '', effort: '', name: known ? '' : code }, effect, busy: '' }
}

export const grokChoices = (list, current) => workerChoices(list, current, `直接換，不會重開。${EFFECT}`)
export const createWorkerSwitcher = () => createTypedSwitcher({ choicesOf: workerChoices, typeIn: { ...TYPE_IN, note: `這種工作者沒有型號清單。${TYPE_IN.note}` } })
export const createGrokSwitcher = o => createListSwitcher({ ...o, vendor: 'grok', choicesOf: grokChoices, typeIn: TYPE_IN })
