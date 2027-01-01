import { AsnButton } from '../core/ui-kit.mjs'
import { splitQuote } from '../chat/reply-quote.mjs'
import { t } from '../i18n/t.mjs'
import { splitChoice } from './ask-choice.mjs'

const HEAD_RE = /^(［[^\s］]+ ([0-9A-F]{4})］)/
const ANSWERED_RE = /（([0-9A-F]{4})）$/
const VERDICTS = ['allow', 'deny', 'all']
const SHOWN = ['deny', 'all', 'allow']

const bodyOf = m => splitQuote(m?.text).body.trim()

export function splitAsk(raw) {
  const text = String(raw ?? '')
  const lines = text.trimEnd().split(/\r?\n/)
  const [, head, id] = HEAD_RE.exec(lines[0]) ?? []
  const last = lines.length > 2 ? lines[lines.length - 1] : ''
  const says = id ? [...last.matchAll(/「([^「」]+)」/g)].map(q => q[1]).filter(s => s.endsWith(` ${id}`)).slice(-VERDICTS.length) : []
  const mins = Number(/(\d+) [^\d「」]+$/.exec(last)?.[1])
  if (says.length !== VERDICTS.length || !(mins > 0)) return { text, ask: null }
  const say = Object.fromEntries(VERDICTS.map((k, i) => [k, says[i]]))
  return { text: [lines[0].slice(head.length), ...lines.slice(1, -1), t('chat.ask_expires', { count: mins })].join('\n'), ask: { id, say } }
}

export function splitPick(raw) {
  const text = String(raw ?? ''), got = splitChoice(text)
  if (!got) return { text, ask: null }
  return { text: got.asked, full: got.full, ask: { labels: got.labels, say: got.labels.map((choice, i) => t('chat.pick_say', { n: i + 1, choice })) } }
}

export function pickResult(log, m, ask) {
  const later = log.slice(log.indexOf(m) + 1)
  const next = later.find(x => x?.k === 'me' || (x?.k === 'them' && splitChoice(bodyOf(x))))
  if (!next) return ''
  if (next.k === 'them') return t('chat.pick_closed')
  const said = bodyOf(next), at = ask.labels.findIndex((label, i) => said === ask.say[i] || new RegExp(`(?:^|\\s)${i + 1}[：:]\\s*$`).test(said.endsWith(label) ? said.slice(0, -label.length) : ''))
  return at < 0 ? t('chat.ask_done_answered') : t('chat.pick_done', { choice: ask.labels[at] })
}

const saidBy = (list, ask) => VERDICTS.find(k => bodyOf(list.findLast(m => m?.k === 'me' && Object.values(ask.say).includes(bodyOf(m)))) === ask.say[k])

export function askResult(log, m, ask) {
  const later = log.slice(log.indexOf(m) + 1)
  const at = later.findIndex(x => x?.k === 'them' && (HEAD_RE.exec(bodyOf(x))?.[2] === ask.id || ANSWERED_RE.exec(bodyOf(x))?.[1] === ask.id))
  if (at < 0) return saidBy(later, ask) ?? ''
  if (HEAD_RE.test(bodyOf(later[at]))) return 'closed'
  return saidBy(later.slice(0, at), ask) ?? 'answered'
}

export const askUnsent = (log, ask) => log.some(m => m?.k === 'unsent' && Object.values(ask.say).includes(bodyOf(m)))

const LABELS = {
  get allow() { return t('chat.ask_allow') },
  get deny() { return t('chat.ask_deny') },
  get all() { return t('chat.ask_all') },
}
export const askLabel = kind => LABELS[kind]

const DONE = {
  get allow() { return t('chat.ask_done_allow') },
  get deny() { return t('chat.ask_done_deny') },
  get all() { return t('chat.ask_done_all') },
  get answered() { return t('chat.ask_done_answered') },
  get closed() { return t('chat.ask_done_closed') },
}
export const askDoneText = result => DONE[result]

const askButtons = () => SHOWN.map(key => ({ key, label: askLabel(key), level: key === 'allow' ? 'primary' : 'secondary' }))
export const pickButtons = ask => ask.labels.map((label, key) => ({ key, label, level: 'secondary' }))

export const AskReply = {
  name: 'AskReply',
  components: { AsnButton },
  props: { done: { type: String, default: '' }, disabled: { type: Boolean, default: false }, picks: { type: Array, default: null } },
  emits: ['answer'],
  setup: props => ({ buttons: () => props.picks ?? askButtons(), groupLabel: () => (props.picks ? t('chat.pick_group') : t('chat.ask_group')) }),
  template: `<div class="ask-act" v-if="done"><span class="ask-done">{{ done }}</span></div>
    <div class="ask-act" :class="{ 'ask-picks': picks }" v-else role="group" :aria-label="groupLabel()">
      <asn-button v-for="b in buttons()" :key="b.key" :level="b.level" :disabled="disabled" @click="$emit('answer', b.key)">{{ b.label }}</asn-button>
    </div>`,
}
