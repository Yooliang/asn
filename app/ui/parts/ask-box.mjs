// 回答夥伴詢問的畫面（#853、asn#2439）：AsnAskBody＝警告、全文、說明、選項按鈕；AsnAskBox＝接在對話最下面的框。
// 手機的底部抽屜與對話裡的框用同一份 AsnAskBody，之後電腦的框也用這一份。
// 只負責畫與轉事件：請求狀態與保護（延遲啟用、按住一秒、雜湊）都在呼叫端。全文用文字節點顯示，不走 v-html。
import { HELD_HINT } from '../lib/notice/held.mjs'
import { TEXT, ruleSegments } from '../lib/notice/perm-ask.mjs'
import { AsnNote } from '../lib/core/ui-kit.mjs'
import { LineIcon } from '../lib/chat/line-icons.mjs'

export const AsnAskBody = {
  name: 'AsnAskBody',
  props: {
    ask: { type: Object, required: true },        // { cur, busy, armed, error, waiting, result }
    view: { type: Object, required: true },       // { opts, risk, trunc, held }
    holding: { type: Number, default: null },     // 正在按住的選項編號
    acts: { type: Object, required: true },       // { press, holdStart, holdEnd, holdKey, holdKeyUp }
    viewOnly: { type: String, default: TEXT.viewOnly },   // 沒有選項可按時的說明；框裡另外給按鈕時傳空字串
  },
  setup: () => ({ TEXT, HELD_HINT, ruleSegments }),
  // #1445 危險提示放在本文框外面的固定位置；字只從電腦端給的代碼查表，絕不從本文推斷；沒比中就什麼都不顯示（不寫「安全」）。
  // 要按住的（o.hold）按滿一秒才送；放開、手指移開、被打斷都取消。其他的點一下就送
  template: `<div class="m-perm-warn" v-if="view.risk" role="alert"><b class="m-perm-warn-h">{{ view.risk.title }}</b><ul v-if="view.risk.lines.length"><li v-for="l in view.risk.lines" :key="l">{{ l }}</li></ul><p v-for="n in view.risk.notes" :key="n">{{ n }}</p></div>
    <div class="m-term-preview m-perm-text"><template v-for="(g, i) in ruleSegments(ask.cur.text)" :key="i"><hr class="m-perm-rule" aria-hidden="true" v-if="g.rule"><template v-else>{{ g.text }}</template></template></div>
    <p class="m-note m-perm-trunc" v-if="view.trunc">{{ view.trunc }}</p>
    <p class="m-note" v-if="view.held">{{ HELD_HINT }}</p>
    <template v-else-if="!ask.cur.options.length && !ask.cur.full.length"><p class="m-note" v-if="viewOnly">{{ viewOnly }}</p></template>
    <p class="m-note" v-else-if="!ask.cur.complete && !ask.cur.full.length">{{ TEXT.incomplete }}</p>
    <p class="m-note" v-else-if="ask.cur.text.includes('Type something')">{{ TEXT.noType }}</p>
    <p class="m-err" v-if="ask.error" role="alert">{{ ask.error }}</p>
    <p :class="ask.result.ok ? 'm-note' : 'm-err'" role="status" v-if="ask.result">{{ ask.result.text }}</p>
    <p class="m-note" v-else-if="ask.waiting" role="status">{{ TEXT.waiting }}</p>
    <div class="m-term-opts" v-else-if="view.opts.length" role="group" :aria-label="TEXT.optionLabel">
      <button type="button" class="m-btn m-term-opt" v-for="o in view.opts" :key="o.n" :class="{ 'm-hold': o.hold, holding: holding === o.n, 'm-opt-deny': o.kind === 'deny' }" :disabled="ask.busy || !ask.armed" :aria-describedby="o.hold ? 'perm-hold-tip-' + o.n : null"
        @click="acts.press(o)" @pointerdown="acts.holdStart(o)" @pointerup="acts.holdEnd()" @pointerleave="acts.holdEnd()" @pointercancel="acts.holdEnd()" @contextmenu.prevent
        @keydown="acts.holdKey(o, $event)" @keyup="acts.holdKeyUp($event)"><span class="m-hold-fill" v-if="o.hold" aria-hidden="true"></span><span class="m-opt-t">{{ o.label }}</span><small class="m-hold-tip" v-if="o.hold" :id="'perm-hold-tip-' + o.n">{{ TEXT.holdTip }}</small></button>
    </div>`,
}

export const AsnAskBox = {
  name: 'AsnAskBox',
  components: { AsnAskBody, AsnNote, LineIcon },
  props: {
    box: { type: Object, required: true },        // boxView() 的結果
    body: { type: Object, default: null },        // 有請求時給 AsnAskBody 的資料；只有名單看得出在等時是 null
  },
  emits: ['open'],                                // 開啟終端（「開啟終端選擇」與「查看完整畫面」都是這一件事）
  template: `<section class="asn-askbox" :aria-label="box.title">
      <h3 class="asn-askbox-h"><line-icon name="hand" :size="18"></line-icon><span>{{ box.title }}</span></h3>
      <div class="asn-askbox-bd">
        <asn-ask-body v-if="body" v-bind="body" view-only=""></asn-ask-body>
        <asn-note v-if="box.away">{{ box.away }}</asn-note>
        <button type="button" class="m-btn asn-askbox-go" v-if="box.open" @click="$emit('open')">{{ box.open }}</button>
        <button type="button" class="asn-askbox-link" v-if="box.see" @click="$emit('open')">{{ box.see }}</button>
      </div>
    </section>`,
}
