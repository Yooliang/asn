import { PRIVACY_NOTE } from './groups.mjs'
import { AsnNote } from '../core/ui-kit.mjs'
import { formatDayTime } from '../i18n/format.mjs'

export const inviteTime = t => (t ? formatDayTime(t) : '')

export const InvitePreview = {
  name: 'InvitePreview',
  components: { AsnNote },
  props: { join: { type: Object, required: true } },
  setup() {
    return { inviteTime, PRIVACY_NOTE }
  },
  template: `<p class="gs-lead">{{ join.lead }}</p>
<asn-note v-if="join.expiresAt">邀請到期：{{ inviteTime(join.expiresAt) }}</asn-note>
<asn-note>{{ PRIVACY_NOTE }}</asn-note>`,
}
