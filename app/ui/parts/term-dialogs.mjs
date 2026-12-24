import { t } from '../lib/i18n/t.mjs'
import { AsnDialog } from '../lib/core/dialog.mjs'
import { AsnActions, AsnButton, AsnNote, AsnStatus } from '../lib/core/ui-kit.mjs'
import { AsnToggle } from './setting-parts.mjs'
import { AsnPaneBox } from './pane-box.mjs'
import { AsnOptionRow } from './option-row.mjs'
import { ruleSegments } from '../lib/notice/perm-ask.mjs'
import { TERM_CLOSE_NOTE } from '../lib/term/term-chat.mjs'
import { SEND_MAX, UNLOCK_TEXT } from '../lib/term/term-panel.mjs'

const KIT = Object.freeze({ AsnDialog, AsnActions, AsnButton, AsnNote, AsnStatus, AsnPaneBox, AsnOptionRow })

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
  setup: () => ({ t }),
  template: `<p class="partner-node">{{ t('term_dialog.to', { name: view.target }) }}</p>
    <pre class="term-prompt-text">{{ view.text }}</pre>
    <asn-note>{{ view.note }}</asn-note>
    <asn-actions>
      <asn-button @click="$emit('back')">{{ t('common.cancel') }}</asn-button>
      <asn-button :disabled="st.busy || st.phone" @click="$emit('phone')">{{ st.phone ? t('term_dialog.on_phone') : t('term_dialog.use_phone') }}</asn-button>
      <asn-button level="primary" :disabled="st.busy" @click="$emit('send')">{{ st.busy ? t('common.sending') : t('term_dialog.confirm_send') }}</asn-button>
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
  setup: () => ({ SEND_MAX, t }),
  template: `<textarea class="set-input" v-model="send.text" :rows="rows" :maxlength="SEND_MAX" :disabled="locked" :placeholder="t('term_dialog.send_placeholder')" :aria-label="t('term_dialog.send_label')"></textarea>
    <asn-toggle :model-value="!!send.enter" :label="t('term_dialog.then_enter')" @change="v => send.enter = v"></asn-toggle>
    <asn-note v-if="send.text && !draft.ok">{{ draft.reason }}</asn-note>
    <asn-status kind="ok" v-if="send.note" :text="send.note"></asn-status>
    <asn-status kind="fail" v-if="send.error" :text="send.error"></asn-status>
    <asn-actions><asn-button level="primary" :disabled="!draft.ok || send.busy || locked" @click="$emit('ask')">{{ t('common.send') }}</asn-button></asn-actions>`,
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
  setup: () => ({ t }),
  template: `<asn-pane-box tone="ask" :title="row.prompt.title">
    <asn-term-prompt-text :text="row.prompt.text"></asn-term-prompt-text>
    <asn-note v-if="row.adopted && !row.answerUnlocked" :action-label="t('term_dialog.allow_more')" @action="$emit('unlock', row, 'answer')">{{ t('term_dialog.answer_locked') }}</asn-note>
    <asn-option-row v-else-if="row.prompt.options.length" :options="row.prompt.options" :disabled="busy" @pick="n => $emit('answer', n)"></asn-option-row>
    <asn-note v-else>{{ t('term_dialog.no_options') }}</asn-note>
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
  setup: () => ({ t }),
  template: `<asn-dialog layout="split" :backdrop-close="false" class="term-prompt" :title="prompt.pv.title" @close="$emit('dismiss')">
    <p class="partner-node">{{ prompt.row.title }}<template v-if="prompt.row.folder">・{{ prompt.row.folder }}</template></p>
    <asn-term-prompt-text :text="prompt.pv.text"></asn-term-prompt-text>
    <asn-option-row v-if="prompt.pv.options.length" stacked :options="prompt.pv.options" :selected="st.selected" @pick="n => $emit('pick', n)"></asn-option-row>
    <asn-note v-else>{{ t('term_dialog.no_options') }}</asn-note>
    <asn-note v-if="st.selected">{{ will }}</asn-note>
    <asn-status kind="ok" v-if="st.note" :text="st.note"></asn-status>
    <asn-status kind="fail" v-if="st.error" :text="st.error"></asn-status>
    <asn-actions>
      <asn-button @click="$emit('dismiss')">{{ t('term_dialog.self') }}</asn-button>
      <asn-button level="primary" :disabled="!st.selected || st.busy" @click="$emit('confirm')">{{ st.busy ? t('common.sending') : t('common.send') }}</asn-button>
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
  setup: () => ({ UNLOCK_TEXT, t }),
  template: `<asn-dialog layout="split" class="term-list-dlg" :title="t('open_wait.term')" @close="$emit('close')">
    <asn-status kind="empty" v-if="!terms.rows.length" :text="t('term_dialog.empty')"></asn-status>
    <ul class="term-rows" v-else>
      <li v-for="r in terms.rows" :key="r.id" class="term-row-wrap">
        <div class="term-row"><b>{{ r.title }}</b><span class="term-adopted" v-if="r.adopted">{{ t('term_dialog.adopted_view') }}</span><span class="term-folder" v-if="r.folder">{{ r.folder }}</span><span class="term-held" v-if="r.held">{{ r.held }}</span><span class="term-state" :class="'tone-' + r.tone">{{ r.stateLabel }}</span><asn-button class="term-send-btn" :aria-expanded="send.id === r.id" @click="$emit('toggle', r)">{{ send.id === r.id ? t('term_dialog.fold') : t('term_dialog.send_text') }}</asn-button></div>
        <div class="term-adopt-row" v-if="r.adopted">
          <asn-button v-if="!r.answerUnlocked" :disabled="!!adopt.busy" @click="$emit('unlock', r, 'answer')">{{ UNLOCK_TEXT.answer.label }}…</asn-button><asn-status kind="ok" v-else :text="t('term_dialog.answer_on')"></asn-status>
          <asn-button v-if="!r.sendUnlocked" :disabled="!!adopt.busy" @click="$emit('unlock', r, 'send')">{{ UNLOCK_TEXT.send.label }}…</asn-button><asn-status kind="ok" v-else :text="t('term_dialog.send_on')"></asn-status>
          <asn-button :disabled="!!adopt.busy" @click="$emit('release', r)">{{ t('term_dialog.release') }}</asn-button>
        </div>
        <div class="term-send" v-if="send.id === r.id">
          <asn-term-send-form :send="send" :draft="draft" @ask="$emit('ask')"></asn-term-send-form>
        </div>
      </li>
    </ul>
    <asn-status kind="ok" v-if="adopt.note" :text="adopt.note"></asn-status>
    <asn-status kind="fail" v-if="adopt.error && !adopt.open" :text="adopt.error"></asn-status>
    <asn-actions>
      <asn-button @click="$emit('scan')">{{ t('term_dialog.adopt_open') }}</asn-button>
      <asn-button @click="$emit('close')">{{ t('common.close') }}</asn-button>
    </asn-actions>
  </asn-dialog>`,
}

export const AsnTermAdopt = {
  name: 'AsnTermAdopt',
  components: KIT,
  props: {
    adopt: { type: Object, required: true },
  },
  emits: ['close', 'scan', 'adopt'],
  setup: () => ({ t }),
  template: `<asn-dialog layout="split" class="term-list-dlg" :title="t('term_dialog.adopt_title')" @close="$emit('close')">
    <asn-note>{{ t('term_dialog.adopt_note') }}</asn-note>
    <asn-status kind="busy" v-if="adopt.loading" :text="t('term_dialog.scanning')"></asn-status>
    <asn-status kind="empty" v-else-if="!adopt.rows.length && !adopt.error" :text="t('term_dialog.adopt_empty')"></asn-status>
    <ul class="term-rows" v-else>
      <li v-for="c in adopt.rows" :key="c.key" class="term-row-wrap">
        <div class="term-row"><b>{{ c.profile }}</b><span class="term-folder" v-if="c.folder">{{ c.folder }}</span><span class="term-folder" v-if="c.title">{{ c.title }}</span><span class="term-state" :class="c.authorized ? 'tone-ok' : 'tone-warn'">{{ c.authorized ? t('term_dialog.folder_ok') : t('term_dialog.folder_no') }}</span><asn-button class="term-send-btn" :disabled="!c.canAdopt || !!adopt.busy" @click="$emit('adopt', c)">{{ c.adopted ? t('term_dialog.adopted') : adopt.busy === c.key ? t('term_dialog.adopting') : t('term_dialog.adopt') }}</asn-button></div>
        <asn-note v-if="c.note">{{ c.note }}</asn-note>
      </li>
    </ul>
    <asn-status kind="ok" v-if="adopt.note" :text="adopt.note"></asn-status>
    <asn-status kind="fail" v-if="adopt.error" :text="adopt.error"></asn-status>
    <asn-actions>
      <asn-button :disabled="adopt.loading" @click="$emit('scan')">{{ t('term_dialog.rescan') }}</asn-button>
      <asn-button @click="$emit('close')">{{ t('common.close') }}</asn-button>
    </asn-actions>
  </asn-dialog>`,
}

export const AsnTermClose = {
  name: 'AsnTermClose',
  components: KIT,
  props: { st: { type: Object, required: true } },
  emits: ['cancel', 'confirm'],
  setup: () => ({ TERM_CLOSE_NOTE, t }),
  template: `<asn-dialog layout="split" :title="st.title" @close="$emit('cancel')">
    <p class="asn-lead">{{ TERM_CLOSE_NOTE }}</p>
    <asn-status kind="fail" :text="st.error" v-if="st.error"></asn-status>
    <asn-actions class="partner-actions">
      <asn-button :disabled="st.busy" @click="$emit('cancel')">{{ t('common.cancel') }}</asn-button>
      <asn-button level="primary" :disabled="st.busy" @click="$emit('confirm')">{{ st.busy ? t('term_dialog.closing') : t('term_dialog.close_term') }}</asn-button>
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
  setup: () => ({ UNLOCK_TEXT, t }),
  template: `<asn-dialog layout="split" :backdrop-close="false" class="term-prompt" :title="t('term_dialog.unlock_title', { action: UNLOCK_TEXT[ask.kind].label })" @close="$emit('cancel')">
    <p class="partner-node">{{ ask.title }}</p>
    <asn-note>{{ ask.text }}</asn-note>
    <asn-actions>
      <asn-button @click="$emit('cancel')">{{ t('common.cancel') }}</asn-button>
      <asn-button level="primary" :disabled="busy" @click="$emit('allow')">{{ t('term_dialog.allow') }}</asn-button>
    </asn-actions>
  </asn-dialog>`,
}
