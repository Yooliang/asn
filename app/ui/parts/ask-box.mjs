// 回答夥伴詢問的畫面（#853、asn#2439）：AsnAskBody＝警告、全文、說明、選項按鈕；AsnAskBox＝接在對話最下面的框。
// 手機對話裡的框用這一份，之後電腦的框也用這一份。
// 只負責畫與轉事件：請求狀態與保護（延遲啟用、按住一秒、雜湊）都在呼叫端。全文用文字節點顯示，不走 v-html。
import { BOX_TEXT, splitOptions } from '../lib/notice/ask-box.mjs'
import { HELD_HINT } from '../lib/notice/held.mjs'
import { TEXT, ruleSegments } from '../lib/notice/perm-ask.mjs'
import { AsnButton, AsnNote, AsnStatus } from '../lib/core/ui-kit.mjs'
import { LineIcon } from '../lib/chat/line-icons.mjs'
import { AsnLoginCode } from './login-code-box.mjs'
import { t } from '../lib/i18n/t.mjs'

export const AsnAskBody = {
  name: 'AsnAskBody',
  props: {
    ask: { type: Object, required: true },
    view: { type: Object, required: true },
    holding: { type: Number, default: null },
    acts: { type: Object, required: true },
  },
  components: { AsnButton, AsnNote, AsnStatus },
  setup: () => ({ TEXT, HELD_HINT, ruleSegments, reading: plain => t('ask.reading', { plain }) }),
  computed: {
    shown() {
      const { cur, result, waiting } = this.ask
      const buttons = !result && !waiting && this.view.opts.length && cur.complete
      return (buttons && splitOptions(cur.text, this.view.opts)) || { text: cur.text, notes: {} }
    },
  },
  template: `<div class="m-perm-warn" v-if="view.risk" role="alert"><b class="m-perm-warn-h">{{ view.risk.title }}</b><ul v-if="view.risk.lines.length"><li v-for="l in view.risk.lines" :key="l">{{ l }}</li></ul><p v-for="n in view.risk.notes" :key="n">{{ n }}</p></div>
    <asn-note v-if="ask.cur.reading && !ask.result">{{ reading(ask.cur.reading.plain) }}</asn-note>
    <div class="m-term-preview m-perm-text"><template v-for="(g, i) in ruleSegments(shown.text)" :key="i"><hr class="m-perm-rule" aria-hidden="true" v-if="g.rule"><template v-else>{{ g.text }}</template></template></div>
    <asn-note class="m-perm-trunc" v-if="view.trunc">{{ view.trunc }}</asn-note>
    <asn-note v-if="view.held">{{ HELD_HINT }}</asn-note>
    <template v-else-if="!ask.cur.options.length && !ask.cur.full.length"></template>
    <asn-note v-else-if="!ask.cur.complete && !ask.cur.full.length">{{ TEXT.incomplete }}</asn-note>
    <asn-note v-else-if="!ask.cur.typed?.length && ask.cur.text.includes('Type something')">{{ TEXT.noType }}</asn-note>
    <asn-status kind="fail" v-if="ask.error" role="alert" :text="ask.error"></asn-status>
    <asn-status :kind="ask.result.ok ? 'ok' : 'fail'" v-if="ask.result" :text="ask.result.text"></asn-status>
    <asn-status kind="busy" v-else-if="ask.waiting" :text="TEXT.waiting"></asn-status>
    <div class="m-term-opts" v-else-if="view.opts.length" role="group" :aria-label="TEXT.optionLabel">
      <asn-button class="m-term-opt" v-for="o in view.opts" :key="o.n" :class="{ 'm-hold': o.hold, holding: holding === o.n, 'm-opt-deny': o.kind === 'deny', 'm-has-desc': shown.notes[o.n] || ask.cur.reading?.notes[o.n] || o.note }" :state="o.blocked ? 'blocked' : ''" :disabled="ask.busy || !ask.armed" :aria-describedby="o.hold ? 'perm-hold-tip-' + o.n : o.note ? 'perm-note-' + o.n : null"
        @click="acts.press(o)" @pointerdown="acts.holdStart(o)" @pointerup="acts.holdEnd()" @pointerleave="acts.holdEnd()" @pointercancel="acts.holdEnd()" @contextmenu.prevent
        @keydown="acts.holdKey(o, $event)" @keyup="acts.holdKeyUp($event)"><span class="m-hold-fill" v-if="o.hold" aria-hidden="true"></span><span class="m-opt-t">{{ o.label }}</span><small class="m-opt-desc" v-if="ask.cur.reading?.notes[o.n]">{{ ask.cur.reading.notes[o.n] }}</small><small class="m-opt-desc" v-if="shown.notes[o.n]">{{ shown.notes[o.n] }}</small><small class="m-hold-tip" v-if="o.hold" :id="'perm-hold-tip-' + o.n">{{ TEXT.holdTip }}</small><small class="m-opt-note" v-if="o.note" :id="'perm-note-' + o.n">{{ o.note }}</small></asn-button>
    </div>`,
}

export const AsnAskBox = {
  name: 'AsnAskBox',
  components: { AsnAskBody, AsnLoginCode, AsnButton, AsnNote, LineIcon },
  props: {
    box: { type: Object, required: true },
    body: { type: Object, default: null },
  },
  emits: ['open'],
  template: `<section class="asn-askbox" :class="{ 'is-danger': box.tone === 'danger' }" :aria-label="box.title">
      <h3 class="asn-askbox-h"><line-icon name="hand" :size="18"></line-icon><span>{{ box.title }}</span></h3>
      <div class="asn-askbox-bd">
        <asn-login-code v-if="body && body.ask.cur.login" :ask="body.ask" :acts="body.acts"></asn-login-code>
        <asn-ask-body v-else-if="body" v-bind="body"></asn-ask-body>
        <asn-note v-if="box.away">{{ box.away }}</asn-note>
        <asn-button class="asn-askbox-go" v-if="box.open" :disabled="box.openOff" @click="$emit('open')">{{ box.open }}</asn-button>
        <button type="button" class="asn-askbox-link" v-if="box.see" @click="$emit('open')">{{ box.see }}</button>
      </div>
    </section>`,
}

/** 名單那一列右側的手（#3090）：跟框標題同一隻手。tone 由 waitTone 給，空字串不畫 */
export const AsnWaitHand = {
  name: 'AsnWaitHand',
  components: { LineIcon },
  props: { tone: { type: String, default: '' } },
  setup: () => ({ label: BOX_TEXT.waiting }),
  template: `<span class="asn-waithand" :class="{ 'is-danger': tone === 'danger' }" v-if="tone" role="img" :aria-label="label" :title="label"><line-icon name="hand" :size="22"></line-icon></span>`,
}
