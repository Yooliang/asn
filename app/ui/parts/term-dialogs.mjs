import { AsnDialog } from '../lib/core/dialog.mjs'
import { AsnActions, AsnButton, AsnNote, AsnStatus } from '../lib/core/ui-kit.mjs'
import { AsnToggle } from './setting-parts.mjs'
import { AsnPaneBox } from './pane-box.mjs'
import { AsnOptionRow } from './option-row.mjs'
import { ruleSegments } from '../lib/notice/perm-ask.mjs'
import { TERM_CLOSE_NOTE, TERM_RELEASE_LABEL } from '../lib/term/term-chat.mjs'
import { SEND_MAX, UNLOCK_TEXT } from '../lib/term/term-panel.mjs'

const KIT = Object.freeze({ AsnDialog, AsnActions, AsnButton, AsnNote, AsnStatus, AsnPaneBox, AsnOptionRow })

const NO_OPTIONS = '這個提示看不出選項，請直接在終端裡處理。'

export const AsnTermPromptText = {
  name: 'AsnTermPromptText',
  props: { text: { type: String, default: '' } },
  setup: () => ({ ruleSegments }),
  template: `<pre class="term-prompt-text" v-if="text"><template v-for="(g, i) in ruleSegments(text)" :key="i"><hr class="term-prompt-rule" aria-hidden="true" v-if="g.rule"><template v-else>{{ g.text }}</template></template></pre>`,
}

export const AsnTermSendBody = {
  name: 'AsnTermSendBody',
  components: KIT,
  props: {
    view: { type: Object, required: true },
    st: { type: Object, required: true },
  },
  emits: ['back', 'phone', 'send'],
  template: `<p class="partner-node">送到：{{ view.target }}</p>
    <pre class="term-prompt-text">{{ view.text }}</pre>
    <asn-note>{{ view.note }}</asn-note>
    <asn-actions>
      <asn-button @click="$emit('back')">取消</asn-button>
      <asn-button :disabled="st.busy || st.phone" @click="$emit('phone')">{{ st.phone ? '已傳到手機，等你確認' : '改用手機確認' }}</asn-button>
      <asn-button level="primary" :disabled="st.busy" @click="$emit('send')">{{ st.busy ? '送出中…' : '確認送出' }}</asn-button>
    </asn-actions>`,
}

export const AsnTermSendForm = {
  name: 'AsnTermSendForm',
  components: { ...KIT, AsnToggle },
  props: {
    send: { type: Object, required: true },
    draft: { type: Object, required: true },
    rows: { type: Number, default: 3 },
    locked: { type: Boolean, default: false },
  },
  emits: ['ask'],
  setup: () => ({ SEND_MAX }),
  template: `<textarea class="set-input" v-model="send.text" :rows="rows" :maxlength="SEND_MAX" :disabled="locked" placeholder="要送進這個終端的文字" aria-label="要送進終端的文字"></textarea>
    <asn-toggle :model-value="!!send.enter" label="送完後按 Enter" @change="v => send.enter = v"></asn-toggle>
    <asn-note v-if="send.text && !draft.ok">{{ draft.reason }}</asn-note>
    <asn-status kind="ok" v-if="send.note" :text="send.note"></asn-status>
    <asn-status kind="fail" v-if="send.error" :text="send.error"></asn-status>
    <asn-actions><asn-button level="primary" :disabled="!draft.ok || send.busy || locked" @click="$emit('ask')">送出</asn-button></asn-actions>`,
}

export const AsnTermPaneAsk = {
  name: 'AsnTermPaneAsk',
  components: { ...KIT, AsnTermPromptText },
  props: {
    row: { type: Object, required: true },
    busy: { type: Boolean, default: false },
    error: { type: String, default: '' },
  },
  emits: ['unlock', 'answer'],
  setup: () => ({ NO_OPTIONS }),
  template: `<asn-pane-box tone="ask" :title="row.prompt.title">
    <asn-term-prompt-text :text="row.prompt.text"></asn-term-prompt-text>
    <asn-note v-if="row.adopted && !row.answerUnlocked" action-label="允許…" @action="$emit('unlock', row, 'answer')">這位夥伴還沒允許代答，請直接在終端裡處理，或先</asn-note>
    <asn-option-row v-else-if="row.prompt.options.length" :options="row.prompt.options" :disabled="busy" @pick="n => $emit('answer', n)"></asn-option-row>
    <asn-note v-else>{{ NO_OPTIONS }}</asn-note>
    <asn-status kind="fail" v-if="error" :text="error"></asn-status>
  </asn-pane-box>`,
}

export const AsnTermPrompt = {
  name: 'AsnTermPrompt',
  components: { ...KIT, AsnTermPromptText },
  props: {
    prompt: { type: Object, required: true },
    st: { type: Object, required: true },
    will: { type: String, default: '' },
  },
  emits: ['pick', 'dismiss', 'confirm'],
  setup: () => ({ NO_OPTIONS }),
  template: `<asn-dialog layout="split" :backdrop-close="false" class="term-prompt" :title="prompt.pv.title" @close="$emit('dismiss')">
    <p class="partner-node">{{ prompt.row.title }}<template v-if="prompt.row.folder">・{{ prompt.row.folder }}</template></p>
    <asn-term-prompt-text :text="prompt.pv.text"></asn-term-prompt-text>
    <asn-option-row v-if="prompt.pv.options.length" stacked :options="prompt.pv.options" :selected="st.selected" @pick="n => $emit('pick', n)"></asn-option-row>
    <asn-note v-else>{{ NO_OPTIONS }}</asn-note>
    <asn-note v-if="st.selected">{{ will }}</asn-note>
    <asn-status kind="ok" v-if="st.note" :text="st.note"></asn-status>
    <asn-status kind="fail" v-if="st.error" :text="st.error"></asn-status>
    <asn-actions>
      <asn-button @click="$emit('dismiss')">我自己在終端裡處理</asn-button>
      <asn-button level="primary" :disabled="!st.selected || st.busy" @click="$emit('confirm')">{{ st.busy ? '送出中…' : '送出' }}</asn-button>
    </asn-actions>
  </asn-dialog>`,
}

export const AsnTermSendConfirm = {
  name: 'AsnTermSendConfirm',
  components: { ...KIT, AsnTermSendBody },
  props: {
    view: { type: Object, required: true },
    st: { type: Object, required: true },
  },
  emits: ['back', 'phone', 'send'],
  template: `<asn-dialog layout="split" class="term-prompt" :title="view.title" @close="$emit('back')">
    <asn-term-send-body :view="view" :st="st" @back="$emit('back')" @phone="$emit('phone')" @send="$emit('send')"></asn-term-send-body>
  </asn-dialog>`,
}

export const AsnTermList = {
  name: 'AsnTermList',
  components: { ...KIT, AsnTermSendForm },
  props: {
    terms: { type: Object, required: true },
    send: { type: Object, required: true },
    draft: { type: Object, required: true },
    adopt: { type: Object, required: true },
  },
  emits: ['close', 'toggle', 'ask', 'unlock', 'release', 'scan'],
  setup: () => ({ UNLOCK_TEXT }),
  template: `<asn-dialog layout="split" class="term-list-dlg" title="終端" @close="$emit('close')">
    <asn-status kind="empty" v-if="!terms.rows.length" text="目前沒有由 ASN 開啟的終端。已經開著的 WezTerm 視窗，可按下面「接手既有視窗…」。"></asn-status>
    <ul class="term-rows" v-else>
      <li v-for="r in terms.rows" :key="r.id" class="term-row-wrap">
        <div class="term-row"><b>{{ r.title }}</b><span class="term-adopted" v-if="r.adopted">已接手・預設只能看</span><span class="term-folder" v-if="r.folder">{{ r.folder }}</span><span class="term-held" v-if="r.held">{{ r.held }}</span><span class="term-state" :class="'tone-' + r.tone">{{ r.stateLabel }}</span><asn-button class="term-send-btn" :aria-expanded="send.id === r.id" @click="$emit('toggle', r)">{{ send.id === r.id ? '收起' : '送字…' }}</asn-button></div>
        <div class="term-adopt-row" v-if="r.adopted">
          <asn-button v-if="!r.answerUnlocked" :disabled="!!adopt.busy" @click="$emit('unlock', r, 'answer')">{{ UNLOCK_TEXT.answer.label }}…</asn-button><asn-status kind="ok" v-else text="已允許代答提問"></asn-status>
          <asn-button v-if="!r.sendUnlocked" :disabled="!!adopt.busy" @click="$emit('unlock', r, 'send')">{{ UNLOCK_TEXT.send.label }}…</asn-button><asn-status kind="ok" v-else text="已允許代送文字"></asn-status>
          <asn-button :disabled="!!adopt.busy" @click="$emit('release', r)">解除接手</asn-button>
        </div>
        <div class="term-send" v-if="send.id === r.id">
          <asn-term-send-form :send="send" :draft="draft" @ask="$emit('ask')"></asn-term-send-form>
        </div>
      </li>
    </ul>
    <asn-status kind="ok" v-if="adopt.note" :text="adopt.note"></asn-status>
    <asn-status kind="fail" v-if="adopt.error && !adopt.open" :text="adopt.error"></asn-status>
    <asn-actions>
      <asn-button @click="$emit('scan')">接手既有視窗…</asn-button>
      <asn-button @click="$emit('close')">關閉</asn-button>
    </asn-actions>
  </asn-dialog>`,
}

export const AsnTermAdopt = {
  name: 'AsnTermAdopt',
  components: KIT,
  props: {
    adopt: { type: Object, required: true },
  },
  emits: ['close', 'scan', 'adopt', 'release'],
  setup: () => ({ TERM_RELEASE_LABEL }),
  template: `<asn-dialog layout="split" class="term-list-dlg" title="接手既有視窗" @close="$emit('close')">
    <asn-note>把你自己已經開著的 WezTerm 窗格交給 ASN 看。接手後預設只能看狀態與畫面；要讓 ASN 代答或代送，得之後逐窗格自己點開。解除接手不會關掉那個視窗。</asn-note>
    <asn-status kind="busy" v-if="adopt.loading" text="掃描中…"></asn-status>
    <asn-status kind="empty" v-else-if="!adopt.rows.length && !adopt.error" text="沒有找到可以接手的窗格（只認前景是已知 AI 程式的 WezTerm 窗格）。"></asn-status>
    <ul class="term-rows" v-else>
      <li v-for="c in adopt.rows" :key="c.key" class="term-row-wrap">
        <div class="term-row"><b>{{ c.profile }}</b><span class="term-folder" v-if="c.folder">{{ c.folder }}</span><span class="term-folder" v-if="c.title">{{ c.title }}</span><span class="term-state" :class="c.authorized ? 'tone-ok' : 'tone-warn'">{{ c.authorized ? '資料夾已授權' : '資料夾未授權' }}</span><asn-button class="term-send-btn" v-if="!c.adopted" :disabled="!!adopt.busy" @click="$emit('adopt', c)">{{ adopt.busy === c.key ? '接手中…' : '接手' }}</asn-button></div>
        <div class="term-adopt-row" v-if="c.adopted"><span class="term-adopted">已接手</span><asn-button :disabled="!!adopt.busy" @click="$emit('release', c)">{{ c.id && adopt.busy === c.id ? '解除中…' : TERM_RELEASE_LABEL }}</asn-button></div>
        <asn-note v-if="c.note">{{ c.note }}</asn-note>
      </li>
    </ul>
    <asn-status kind="ok" v-if="adopt.note" :text="adopt.note"></asn-status>
    <asn-status kind="fail" v-if="adopt.error" :text="adopt.error"></asn-status>
    <asn-actions>
      <asn-button :disabled="adopt.loading" @click="$emit('scan')">重新掃描</asn-button>
      <asn-button @click="$emit('close')">關閉</asn-button>
    </asn-actions>
  </asn-dialog>`,
}

export const AsnTermClose = {
  name: 'AsnTermClose',
  components: KIT,
  props: { st: { type: Object, required: true } },
  emits: ['cancel', 'confirm'],
  setup: () => ({ TERM_CLOSE_NOTE }),
  template: `<asn-dialog layout="split" :title="st.title" @close="$emit('cancel')">
    <p class="asn-lead">{{ TERM_CLOSE_NOTE }}</p>
    <asn-status kind="fail" :text="st.error" v-if="st.error"></asn-status>
    <asn-actions class="partner-actions">
      <asn-button :disabled="st.busy" @click="$emit('cancel')">取消</asn-button>
      <asn-button level="primary" :disabled="st.busy" @click="$emit('confirm')">{{ st.busy ? '關閉中…' : '關閉終端' }}</asn-button>
    </asn-actions>
  </asn-dialog>`,
}

export const AsnTermUnlock = {
  name: 'AsnTermUnlock',
  components: KIT,
  props: {
    ask: { type: Object, required: true },
    busy: { type: Boolean, default: false },
  },
  emits: ['cancel', 'allow'],
  setup: () => ({ UNLOCK_TEXT }),
  template: `<asn-dialog layout="split" :backdrop-close="false" class="term-prompt" :title="UNLOCK_TEXT[ask.kind].label + '？'" @close="$emit('cancel')">
    <p class="partner-node">{{ ask.title }}</p>
    <asn-note>{{ ask.text }}</asn-note>
    <asn-actions>
      <asn-button @click="$emit('cancel')">取消</asn-button>
      <asn-button level="primary" :disabled="busy" @click="$emit('allow')">允許</asn-button>
    </asn-actions>
  </asn-dialog>`,
}
