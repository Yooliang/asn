import { t } from '../i18n/t.mjs'
import { PRIVACY_NOTE } from './groups.mjs'
import { AsnNote } from '../core/ui-kit.mjs'

export const inviteTime = t => (t ? new Date(t).toLocaleString('zh-TW', { hour12: false, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '')

export const InvitePreview = {
  name: 'InvitePreview',
  components: { AsnNote },
  props: { join: { type: Object, required: true } },
  setup() {
    return { t, inviteTime, PRIVACY_NOTE }
  },
  template: `<p class="gs-lead">{{ join.lead }}</p>
<asn-note v-if="join.expiresAt">{{ t('invite_preview.expires', { when: inviteTime(join.expiresAt) }) }}</asn-note>
<asn-note>{{ PRIVACY_NOTE }}</asn-note>`,
}
