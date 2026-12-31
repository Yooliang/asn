import { AsnDialog } from '../lib/core/dialog.mjs'
import { AsnActions, AsnButton, AsnNote, AsnStatus } from '../lib/core/ui-kit.mjs'
import { t } from '../lib/i18n/t.mjs'
import { readPartnerNote } from '../lib/partner/partner-note.mjs'

export const AsnPartnerNote = {
  name: 'AsnPartnerNote',
  components: { AsnDialog, AsnActions, AsnButton, AsnNote, AsnStatus },
  props: {
    friend: { type: Object, required: true },
    api: { type: Object, required: true },
    layout: { type: String, default: 'split' },
  },
  emits: ['close'],
  setup(props) {
    const { ref, onMounted, onBeforeUnmount } = globalThis.Vue
    const name = props.friend.agent || props.friend.nick
    const view = ref({ state: 'loading' })
    let round = 0
    async function load() {
      const mine = ++round
      view.value = { state: 'loading' }
      const v = await readPartnerNote(props.api, props.friend.partnerId)
      if (mine === round) view.value = v
    }
    onMounted(load)
    onBeforeUnmount(() => { round++ })
    return { t, name, view, load }
  },
  template: `<asn-dialog :layout="layout" show-title :title="t('partner.note_title', { name })" @close="$emit('close')">
    <asn-status kind="busy" :text="t('partner.note_loading')" v-if="view.state === 'loading'"></asn-status>
    <asn-status kind="fail" :text="view.why" v-else-if="view.state === 'failed'"></asn-status>
    <template v-else-if="view.text">
      <p class="asn-lead keep-lines partner-note">{{ view.text }}</p>
      <asn-note v-if="view.time">{{ t('partner.note_updated', { time: view.time }) }}</asn-note>
    </template>
    <p class="asn-lead" v-else>{{ t('partner.note_empty', { name }) }}</p>
    <asn-note v-if="view.state === 'ready'">{{ t('partner.note_about') }}</asn-note>
    <asn-actions class="partner-actions">
      <asn-button level="primary" v-if="view.state === 'failed'" @click="load">{{ t('login.setup_retry') }}</asn-button>
      <asn-button @click="$emit('close')">{{ t('model.close') }}</asn-button>
    </asn-actions>
  </asn-dialog>`,
}
