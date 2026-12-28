import { LineIcon } from '../lib/chat/line-icons.mjs'
import { AsnWaitHand } from './ask-box.mjs'

const ROOT = { friend: 'buddy', room: 'room-btn', term: 'buddy term-buddy' }

export const AsnRosterRow = {
  name: 'AsnRosterRow',
  components: { AsnWaitHand, LineIcon },
  props: {
    kind: { type: String, default: 'friend' },
    name: { type: String, default: '' },
    nameHtml: { type: Boolean, default: false },
    count: { type: Number, default: null },
    ctx: { default: null },
    elev: { default: null },
    note: { type: String, default: '' },
    tag: { type: String, default: '' },
    psm: { type: String, default: '' },
    psmHtml: { type: Boolean, default: false },
    time: { type: String, default: '' },
    line: { type: Object, default: null },
    unread: { default: 0 },
    tone: { type: String, default: '' },
    offline: { type: Boolean, default: false },
    pending: { type: Boolean, default: false },
    on: { type: Boolean, default: false },
  },
  emits: ['open'],
  computed: {
    rootClass() {
      return [ROOT[this.kind] || ROOT.friend, { offline: this.offline, pending: this.pending, on: this.on }]
    },
  },
  template: `<button :class="rootClass" type="button" :aria-current="on ? 'true' : null" @click="$emit('open')">
    <slot name="avatar"></slot>
    <span class="b-text">
      <span class="b-line"><span class="b-nick" v-if="nameHtml" v-html="name"></span><span class="b-nick" v-else>{{ name }}</span><span class="b-st" v-if="count !== null">({{ count }} 人)</span><span class="b-ctx" :class="{ danger: ctx.danger }" v-if="ctx">{{ ctx.text }}</span><span class="b-ctx danger b-elev" v-if="elev" :title="elev.tip">{{ elev.text }}</span><span class="b-st" v-if="note">{{ note }}</span><span class="term-tag" v-if="tag">{{ tag }}</span></span>
      <span class="b-psm" v-if="psm && psmHtml" v-html="psm"></span><span class="b-psm" v-else-if="psm">{{ psm }}</span>
      <span class="b-psm b-last" :class="{ faded: line.faded }" v-if="line"><line-icon :name="line.icon" :size="13"></line-icon> {{ line.text }}</span>
      <slot name="words"></slot>
    </span>
    <span class="l-time" v-if="time">{{ time }}</span>
    <span class="unread" v-if="unread" :aria-label="unread + ' 則未讀'">{{ unread }}</span>
    <asn-wait-hand :tone="tone"></asn-wait-hand>
  </button>`,
}
