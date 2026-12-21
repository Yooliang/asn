import { AsnDialog } from '../lib/core/dialog.mjs'
import { AsnButton, CONFIRM_NO_DEFAULT } from '../lib/core/ui-kit.mjs'
import { ADD_KIND_TITLE, ADD_PICK_TEXT } from '../lib/account/account-roster.mjs'

const ADD_PICK_KINDS = Object.freeze(['pc', 'agent'])

export const AsnAddPickDrawer = {
  name: 'AsnAddPickDrawer',
  components: { AsnButton, AsnDialog },
  props: { label: { type: String, default: '' } },
  emits: ['pick', 'close'],
  setup() {
    return { kinds: ADD_PICK_KINDS, titles: ADD_KIND_TITLE, T: ADD_PICK_TEXT, cancel: CONFIRM_NO_DEFAULT }
  },
  template: `<asn-dialog layout="stack" :title="T.title(label)" @close="$emit('close')">
      <h2 class="m-ops-h">{{ T.title(label) }}</h2>
      <button v-for="k in kinds" :key="k" type="button" class="m-ops-item" :data-pick="k" @click="$emit('pick', k)"><span class="m-opt-t">{{ titles[k] }}</span><small class="m-opt-desc">{{ T.notes[k] }}</small></button>
      <asn-button class="m-ops-cancel" @click="$emit('close')">{{ cancel }}</asn-button>
  </asn-dialog>`,
}
