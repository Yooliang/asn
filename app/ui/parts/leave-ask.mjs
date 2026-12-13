import { AsnConfirm } from '../lib/core/ui-kit.mjs'
import { AsnDialog } from '../lib/core/dialog.mjs'

export const AsnLeaveAsk = {
  name: 'AsnLeaveAsk',
  components: { AsnConfirm, AsnDialog },
  props: { st: { type: Object, required: true } },
  emits: ['answer'],
  template: `<asn-dialog v-if="st.open" layout="stack" class="m-leave" :title="st.text.title" @close="$emit('answer', false)">
    <h2 class="m-ops-h">{{ st.text.title }}</h2>
    <asn-confirm :text="st.text.lead" :yes="st.text.leave" :no="st.text.stay" danger @yes="$emit('answer', true)" @no="$emit('answer', false)"></asn-confirm>
  </asn-dialog>`,
}
