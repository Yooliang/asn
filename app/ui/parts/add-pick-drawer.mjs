import { AsnDialog } from '../lib/core/dialog.mjs'
import { AsnButton, CONFIRM_NO_DEFAULT } from '../lib/core/ui-kit.mjs'
import { ADD_KIND_TITLE, ADD_PICK_TEXT } from '../lib/account/account-roster.mjs'

const ADD_PICK_KINDS = Object.freeze(['pc', 'agent'])

export const AsnAddPickDrawer = {
  name: 'AsnAddPickDrawer',
  components: { AsnButton, AsnDialog },
  props: { addPick: { type: Object, default: null }, vendors: { type: Array, default: () => [] } },
  emits: ['add', 'add-pc'],
  setup(props, { emit }) {
    const { computed } = globalThis.Vue
    const heading = computed(() => ADD_PICK_TEXT.title(props.vendors.find(v => v.key === props.addPick?.st.vendor)?.label ?? ''))
    const choose = kind => props.addPick.choose(vendor => emit(kind === 'pc' ? 'add-pc' : 'add', vendor))
    return { heading, choose, kinds: ADD_PICK_KINDS, titles: ADD_KIND_TITLE, T: ADD_PICK_TEXT, cancel: CONFIRM_NO_DEFAULT }
  },
  template: `<asn-dialog v-if="addPick && addPick.st.vendor" layout="stack" class="asn-add-pick" :title="heading" @close="addPick.close()">
      <h2 class="m-ops-h">{{ heading }}</h2>
      <button v-for="k in kinds" :key="k" type="button" class="m-ops-item" :data-pick="k" @click="choose(k)"><span class="m-opt-t">{{ titles[k] }}</span><small class="m-opt-desc">{{ T.notes[k] }}</small></button>
      <asn-button class="m-ops-cancel" @click="addPick.close()">{{ cancel }}</asn-button>
  </asn-dialog>`,
}
