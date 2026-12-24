import { AsnDialog } from '../lib/core/dialog.mjs'
import { AsnButton, confirmNoDefault } from '../lib/core/ui-kit.mjs'
import { KEYS_TEXT } from '../lib/term/term-keys.mjs'

export const URLS_DRAWER_TEXT = Object.freeze({ get title() { return KEYS_TEXT.urlSheetTitle }, get cancel() { return confirmNoDefault() } })

export const AsnUrlsDrawer = {
  name: 'AsnUrlsDrawer',
  components: { AsnButton, AsnDialog },
  props: { view: { type: Object, required: true } },
  emits: ['pick', 'close'],
  setup() {
    return { T: URLS_DRAWER_TEXT }
  },
  template: `<asn-dialog layout="stack" :title="T.title" @close="$emit('close')">
      <h2 class="m-ops-h">{{ T.title }}</h2>
      <button v-for="it in view.items" :key="it.url" type="button" class="m-ops-item" :title="it.full" @click="$emit('pick', it)"><span class="m-opt-t">{{ it.full }}</span></button>
      <asn-button class="m-ops-cancel" @click="$emit('close')">{{ T.cancel }}</asn-button>
  </asn-dialog>`,
}
