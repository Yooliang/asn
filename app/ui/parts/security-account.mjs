import { SECURITY_SCOPE_TEXT, SECURITY_TEXT } from '../lib/settings/security.mjs'
import { ACCOUNT_SECURITY_TEXT } from '../lib/settings/account-security.mjs'
import { AsnNote, AsnStatus } from '../lib/core/ui-kit.mjs'
import { AsnSettingRow, AsnSettingSection, AsnToggle } from './setting-parts.mjs'

export const AsnSecurityAccount = {
  name: 'AsnSecurityAccount',
  components: { AsnNote, AsnSettingRow, AsnSettingSection, AsnStatus, AsnToggle },
  props: {
    photo: { type: Boolean, default: null },
    busy: { type: Boolean, default: false },
    msg: { type: String, default: '' },
    editable: { type: Boolean, default: true },
  },
  emits: ['photo'],
  setup() {
    return { SECURITY_TEXT, SECURITY_SCOPE_TEXT, ACCOUNT_SECURITY_TEXT }
  },
  template: `<asn-setting-section :title="SECURITY_TEXT.photoHead" :aside="SECURITY_SCOPE_TEXT.account">
      <asn-setting-row :label="SECURITY_TEXT.photoLocation" :help="SECURITY_TEXT.photoLocationNote">
        <asn-toggle :model-value="photo === true" :disabled="!editable || busy || photo === null" :aria-label="SECURITY_TEXT.photoLocation" @change="v => $emit('photo', v)"></asn-toggle>
        <template #under>
          <asn-status v-if="msg" kind="fail" :text="msg"></asn-status>
          <asn-note v-else-if="!editable && photo !== null">{{ ACCOUNT_SECURITY_TEXT.webOnly }}</asn-note>
        </template>
      </asn-setting-row>
    </asn-setting-section>`,
}
