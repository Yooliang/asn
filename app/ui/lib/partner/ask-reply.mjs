import { AsnButton } from '../core/ui-kit.mjs'
import { splitQuote } from '../chat/reply-quote.mjs'
import { t } from '../i18n/t.mjs'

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

export const AskReply = {
  name: 'AskReply',
  components: { AsnButton },
  props: { result: { type: String, default: '' }, disabled: { type: Boolean, default: false } },
  emits: ['answer'],
  setup: () => ({ SHOWN, askLabel, askDoneText, groupLabel: () => t('chat.ask_group') }),
  template: `<div class="ask-act" v-if="result"><span class="ask-done">{{ askDoneText(result) }}</span></div>
    <div class="ask-act" v-else role="group" :aria-label="groupLabel()">
      <asn-button v-for="k in SHOWN" :key="k" :level="k === 'allow' ? 'primary' : 'secondary'" :disabled="disabled" @click="$emit('answer', k)">{{ askLabel(k) }}</asn-button>
    </div>`,
}
