import { t } from '../lib/i18n/t.mjs'
import { AsnButton, AsnNote, AsnStatus } from '../lib/core/ui-kit.mjs'
import { PLAY_BUTTON_LABEL, PLAY_LATEST_TEXT, PLAY_NOTICE_NOT_AUTO, playNewText } from '../lib/update/play-update.mjs'
import { LOADING_TEXT } from '../lib/update/releases.mjs'
import { useLayout } from './layout.mjs'
import { AsnSettingRow, AsnToggle } from './setting-parts.mjs'

export const UPDATE_LAYOUTS = Object.freeze(['split', 'stack'])

// 手機（Google Play 更新）的項目
export const PLAY_ITEMS = Object.freeze([Object.freeze({ kind: 'play', key: 'play', token: 'play' })])

// 這張能力表下有哪些自我更新項目（順序：自動檢查、立即檢查）。token＝設定值清單與 setting-needs 裡的標記，測試用它比對 needs。
export function updateItems(caps) {
  if (caps?.shellSelfUpdate !== true) return []
  return [
    { kind: 'toggle', key: 'autoCheck', token: 'autoCheck' },
    { kind: 'check', key: 'check', token: 'check-update' },
  ]
}

const webReloadText = () => t('update_panel.web_reload')
export const reloadOnly = caps => caps?.shellSelfUpdate === false && caps?.storeUpdate === false

export const AsnUpdatePanel = {
  name: 'AsnUpdatePanel',
  components: { AsnButton, AsnNote, AsnStatus, AsnSettingRow, AsnToggle },
  props: {
    items: { type: Array, default: () => [] },
    layout: { type: String, default: 'split' },
    autoCheck: { type: Boolean, default: false },
    checking: { type: Boolean, default: false },
    busy: { type: Boolean, default: false },
    status: { type: Object, default: () => ({ tone: '', head: '', lines: [] }) },
    play:{ type: Object, default: () => ({ kind: 'unknown' }) },
    reload: { type: Boolean, default: false },
  },
  emits: ['toggle', 'check', 'open-play'],
  setup(props) {
    const { computed } = globalThis.Vue
    const { stack, lay } = useLayout(props)
    const has = kind => props.items.some(i => i.kind === kind)
    const playText = computed(() => (props.play.kind === 'new' ? playNewText(props.play.version) : ''))
    const resultKind = computed(() => ({ ok: 'ok', err: 'fail', busy: 'busy' })[props.status.tone] ?? '')
    return { stack, lay, has, playText, resultKind, PLAY_BUTTON_LABEL, PLAY_LATEST_TEXT, PLAY_NOTICE_NOT_AUTO, webReloadText, t }
  },
  template: `<asn-note v-if="reload" class="asn-update-reload" :class="lay">{{ webReloadText() }}</asn-note>
  <template v-if="!stack">
    <section v-if="has('toggle') || has('check')" class="set-card asn-update-card" :class="lay" :aria-label="t('device_detail.update')">
      <asn-setting-row v-if="has('toggle')" :label="t('update_panel.auto')">
        <asn-toggle :model-value="autoCheck" :aria-label="t('update_panel.auto')" @change="v => $emit('toggle', v)"></asn-toggle>
      </asn-setting-row>
      <div v-if="has('check')" class="upd-row">
        <asn-button @click="$emit('check')" :disabled="checking || busy">{{ t('update_panel.check') }}</asn-button>
        <div class="upd-result">
          <asn-status v-if="resultKind" :kind="resultKind" :text="status.head"></asn-status>
          <asn-note v-else>{{ status.head }}</asn-note>
          <small v-for="(l, i) in status.lines" :key="i">{{ l }}</small>
        </div>
      </div>
    </section>
  </template>
  <template v-else>
    <div v-if="items.length" class="m-card m-form asn-update-card" :class="lay">
      <template v-if="has('play') && play.kind === 'new'">
        <asn-note>{{ playText }}</asn-note>
        <asn-button @click="$emit('open-play')">{{ PLAY_BUTTON_LABEL }}</asn-button>
      </template>
      <asn-status v-else-if="has('play') && play.kind === 'latest'" kind="ok" :text="PLAY_LATEST_TEXT"></asn-status>
      <asn-note v-else-if="has('play')">{{ PLAY_NOTICE_NOT_AUTO }}</asn-note>
    </div>
  </template>`,
}

export const AsnReleaseLog = {
  name: 'AsnReleaseLog',
  components: { AsnStatus },
  props: {
    log: { type: Array, default: () => [] },
    note: { type: String, default: '' },
    retry: { type: Boolean, default: false },
    layout: { type: String, default: 'split' },
  },
  emits: ['retry'],
  setup(props) {
    const noteKind = globalThis.Vue.computed(() => (props.retry ? 'unreadable' : props.note === LOADING_TEXT ? 'busy' : 'empty'))
    return { ...useLayout(props), noteKind, t }
  },
  template: `<section v-if="!stack" class="asn-update-log" :class="lay" :aria-label="t('update_panel.log')">
    <b>{{ t('update_panel.log') }}</b>
    <asn-status v-if="note" :kind="noteKind" :text="note" :retry="retry" @retry="$emit('retry')"></asn-status>
    <article v-for="e in log" :key="e.version" class="asn-update-log-item" :class="[lay, e.tag]">
      <header><span class="asn-update-log-ver" :class="lay">{{ e.version }}</span><span v-if="e.tag === 'current'" class="asn-update-log-tag" :class="lay">{{ t('update_panel.current') }}</span><span v-else-if="e.tag === 'update'" class="asn-update-log-tag upd" :class="lay">{{ t('update_panel.available') }}</span><time v-if="e.date" :class="lay">{{ e.date }}</time></header>
      <ul><li v-for="(l, i) in e.lines" :key="i">{{ l }}</li></ul>
    </article>
  </section>
  <div v-else class="m-card m-form asn-update-log" :class="lay" :aria-label="t('update_panel.log')">
    <b>{{ t('update_panel.log') }}</b>
    <asn-status v-if="note" :kind="noteKind" :text="note" :retry="retry" @retry="$emit('retry')"></asn-status>
    <article class="asn-update-log-item" :class="lay" v-for="e in log" :key="e.version">
      <header><span class="asn-update-log-ver" :class="lay">{{ e.version }}</span><span class="asn-update-log-tag" :class="lay" v-if="e.tag === 'current'">{{ t('update_panel.current') }}</span><span class="asn-update-log-date" :class="lay" v-if="e.date">{{ e.date }}</span></header>
      <ul><li v-for="(l, i) in e.lines" :key="i">{{ l }}</li></ul>
    </article>
  </div>`,
}
