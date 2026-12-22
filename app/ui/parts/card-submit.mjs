import { AsnActions, AsnButton, AsnNote, AsnStatus } from '../lib/core/ui-kit.mjs'
import { AsnDialog } from '../lib/core/dialog.mjs'
import { CARD_SUBMIT_TEXT, cardSubmitView } from '../lib/rooms/card-submit.mjs'

export const AsnCardSubmit = {
  name: 'AsnCardSubmit',
  components: { AsnDialog, AsnButton, AsnActions, AsnNote, AsnStatus },
  props: {
    request: { type: Object, required: true },
    busy: { type: Boolean, default: false },
    error: { type: String, default: '' },
  },
  emits: ['decide', 'close'],
  setup(props, { emit }) {
    const { computed } = globalThis.Vue
    const view = computed(() => cardSubmitView(props.request))
    const decide = submit => {
      if (props.busy || (submit && !view.value.canSubmit)) return
      emit('decide', view.value.id, submit)
    }
    return { view, decide, T: CARD_SUBMIT_TEXT }
  },
  template: `<asn-dialog layout="stack" class="m-card-submit" :title="view.title" :busy="busy" @close="$emit('close', view.id)">
    <h2 class="m-ops-h">{{ view.title }}</h2>
    <dl class="m-ops-rows">
      <dt>{{ T.task }}</dt><dd class="m-card-summary">{{ view.summary }}</dd>
      <dt>{{ T.use }}</dt><dd class="m-card-use">{{ view.use }}</dd>
    </dl>
    <asn-note>{{ view.note }}</asn-note>
    <asn-note v-if="view.reason" class="m-card-why">{{ view.reason }}</asn-note>
    <asn-actions>
      <asn-button level="secondary" :disabled="busy" @click="decide(false)">{{ T.no }}</asn-button>
      <asn-button level="primary" :state="busy ? 'busy' : ''" :disabled="!view.canSubmit" @click="decide(true)">{{ T.yes }}</asn-button>
    </asn-actions>
    <asn-status v-if="error" kind="fail" role="alert" :text="error"></asn-status>
  </asn-dialog>`,
}
