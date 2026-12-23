import { OTHER_ACCOUNT_AUTO_LABEL, OTHER_ACCOUNT_AUTO_NOTE } from '../lib/settings/other-account-auto.mjs'
import { ADVANCED_TEXT } from '../lib/settings/advanced.mjs'
import { AsnStatus } from '../lib/core/ui-kit.mjs'
import { useStack } from './layout.mjs'
import { AsnSettingRow, AsnSettingSection, AsnToggle } from './setting-parts.mjs'

export const AsnOtherAccountAuto = {
  name: 'AsnOtherAccountAuto',
  components: { AsnSettingRow, AsnSettingSection, AsnStatus, AsnToggle },
  props: {
    layout: { type: String, default: 'split' },
    value: { type: Boolean, default: null },
    busy: { type: Boolean, default: false },
    msg: { type: String, default: '' },
  },
  emits: ['toggle'],
  setup(props) {
    return { stack: useStack(props), OTHER_ACCOUNT_AUTO_LABEL, OTHER_ACCOUNT_AUTO_NOTE, ADVANCED_TEXT }
  },
  template: `<asn-setting-section v-if="!stack" :title="ADVANCED_TEXT.accountHead" :aside="ADVANCED_TEXT.scopeAccount" :aria-label="OTHER_ACCOUNT_AUTO_LABEL">
      <asn-setting-row :label="OTHER_ACCOUNT_AUTO_LABEL" :help="OTHER_ACCOUNT_AUTO_NOTE">
        <asn-toggle :model-value="value === true" :disabled="busy || value === null" :aria-label="OTHER_ACCOUNT_AUTO_LABEL" @change="v => $emit('toggle', v)"></asn-toggle>
        <template #under><asn-status kind="fail" v-if="msg" :text="msg"></asn-status></template>
      </asn-setting-row>
    </asn-setting-section>
    <div v-else class="m-card m-form">
      <h3 class="asn-sec-title has-aside">{{ ADVANCED_TEXT.accountHead }}<small class="asn-sec-aside">{{ ADVANCED_TEXT.scopeAccount }}</small></h3>
      <asn-setting-row :label="OTHER_ACCOUNT_AUTO_LABEL" :help="OTHER_ACCOUNT_AUTO_NOTE">
        <asn-toggle :model-value="value === true" :disabled="busy || value === null" :aria-label="OTHER_ACCOUNT_AUTO_LABEL" @change="v => $emit('toggle', v)"></asn-toggle>
        <template #under><asn-status kind="fail" v-if="msg" :text="msg"></asn-status></template>
      </asn-setting-row>
    </div>`,
}
