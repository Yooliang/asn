import { AsnToggle } from './setting-parts.mjs'
import { OTHER_ACCOUNT_AUTO_LABEL, OTHER_ACCOUNT_AUTO_NOTE } from '../lib/settings/other-account-auto.mjs'
import { AsnStatus } from '../lib/core/ui-kit.mjs'
import { useStack } from './layout.mjs'

export const AsnOtherAccountAuto = {
  name: 'AsnOtherAccountAuto',
  components: { AsnStatus, AsnToggle },
  props: {
    layout: { type: String, default: 'split' },
    value: { type: Boolean, default: null },
    busy: { type: Boolean, default: false },
    msg: { type: String, default: '' },
  },
  emits: ['toggle'],
  setup(props) {
    return { stack: useStack(props), OTHER_ACCOUNT_AUTO_LABEL, OTHER_ACCOUNT_AUTO_NOTE }
  },
  template: `<section v-if="!stack" class="set-card" :aria-label="OTHER_ACCOUNT_AUTO_LABEL">
      <asn-toggle :model-value="value === true" :disabled="busy || value === null" :label="OTHER_ACCOUNT_AUTO_LABEL" @change="on => $emit('toggle', { checked: on })"></asn-toggle>
      <small>{{ OTHER_ACCOUNT_AUTO_NOTE }}</small>
      <asn-status kind="fail" v-if="msg" :text="msg"></asn-status>
    </section>
    <div v-else class="m-card m-form">
      <asn-toggle :model-value="value === true" :disabled="busy || value === null" :label="OTHER_ACCOUNT_AUTO_LABEL" @change="on => $emit('toggle', { checked: on })"></asn-toggle>
      <small class="m-fine">{{ OTHER_ACCOUNT_AUTO_NOTE }}</small>
      <asn-status kind="fail" v-if="msg" :text="msg"></asn-status>
    </div>`,
}
