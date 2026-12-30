import { SCREEN_READING_ROW, SECURITY_PHONE_SECTIONS, SECURITY_SCOPE_TEXT, SECURITY_TEXT } from '../lib/settings/security.mjs'
import { ACCOUNT_SECURITY_TEXT, PHOTO_LOCATION_KEY, securityValue } from '../lib/settings/account-security.mjs'
import { AsnButton, AsnNote, AsnStatus } from '../lib/core/ui-kit.mjs'
import { AsnSettingRow, AsnSettingSection, AsnToggle } from './setting-parts.mjs'

export const AsnSecurityAccount = {
  name: 'AsnSecurityAccount',
  components: { AsnButton, AsnNote, AsnSettingRow, AsnSettingSection, AsnStatus, AsnToggle },
  props: {
    photo: { type: Boolean, default: null },
    phonePhoto: { type: String, default: '' },
    busy: { type: Boolean, default: false },
    msg: { type: String, default: '' },
    msgKey: { type: String, default: '' },
    editable: { type: Boolean, default: true },
    values: { type: Object, default: null },
    phoneRows: { type: Boolean, default: false },
  },
  emits: ['photo', 'phone-photo', 'set'],
  setup(props) {
    const valueOf = key => securityValue(props.values, key)
    const msgAt = key => (props.msg && (props.msgKey === key || (key === PHOTO_LOCATION_KEY && props.msgKey === '')) ? props.msg : '')
    return { READING: SCREEN_READING_ROW, SECURITY_TEXT, SECURITY_SCOPE_TEXT, ACCOUNT_SECURITY_TEXT, SECURITY_PHONE_SECTIONS, PHOTO_LOCATION_KEY, valueOf, msgAt }
  },
  template: `<asn-setting-section :title="SECURITY_TEXT.photoHead" :aside="SECURITY_SCOPE_TEXT.account">
      <asn-setting-row :label="SECURITY_TEXT.photoLocation" :help="SECURITY_TEXT.photoLocationNote">
        <asn-toggle :model-value="photo === true" :disabled="!editable || busy || photo === null" :aria-label="SECURITY_TEXT.photoLocation" @change="v => $emit('photo', v)"></asn-toggle>
        <template #under>
          <asn-status v-if="msgAt(PHOTO_LOCATION_KEY)" kind="fail" :text="msgAt(PHOTO_LOCATION_KEY)"></asn-status>
          <asn-note v-else-if="!editable && photo !== null">{{ ACCOUNT_SECURITY_TEXT.webOnly }}</asn-note>
          <template v-else-if="photo === true && (phonePhoto === 'ask' || phonePhoto === 'denied')">
            <asn-note>{{ SECURITY_TEXT.photoPhoneOff }}</asn-note>
            <asn-button class="asn-photo-phone-fix" @click="$emit('phone-photo')">{{ phonePhoto === 'denied' ? SECURITY_TEXT.photoPhoneSettings : SECURITY_TEXT.photoPhoneAllow }}</asn-button>
          </template>
          <asn-note v-else-if="photo === true && phonePhoto === 'granted'">{{ SECURITY_TEXT.photoPhoneOn }}</asn-note>
        </template>
      </asn-setting-row>
    </asn-setting-section>
    <asn-setting-section :title="SECURITY_TEXT.readingHead" :aside="SECURITY_SCOPE_TEXT.account">
      <asn-setting-row :label="READING.label" :help="READING.help">
        <asn-toggle :model-value="valueOf(READING.key) === true" :disabled="!editable || busy || valueOf(READING.key) === null" :aria-label="READING.label" @change="v => $emit('set', READING.key, v)"></asn-toggle>
        <template #under><asn-status v-if="msgAt(READING.key)" kind="fail" :text="msgAt(READING.key)"></asn-status><asn-note v-else-if="!editable && valueOf(READING.key) !== null">{{ ACCOUNT_SECURITY_TEXT.webOnly }}</asn-note></template>
      </asn-setting-row>
    </asn-setting-section>
    <template v-if="phoneRows">
      <asn-setting-section v-for="sec in SECURITY_PHONE_SECTIONS" :key="sec.head" :title="sec.head" :aside="SECURITY_SCOPE_TEXT.account">
        <asn-setting-row v-for="r in sec.rows" :key="r.key" :label="r.label" :help="r.help">
          <asn-toggle :model-value="valueOf(r.key) === true" :disabled="!editable || busy || valueOf(r.key) === null" :aria-label="r.label" @change="v => $emit('set', r.key, v)"></asn-toggle>
          <template #under><asn-status v-if="msgAt(r.key)" kind="fail" :text="msgAt(r.key)"></asn-status></template>
        </asn-setting-row>
      </asn-setting-section>
      <asn-setting-section><asn-note>{{ SECURITY_TEXT.phoneSync }}</asn-note></asn-setting-section>
    </template>`,
}
