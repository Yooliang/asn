import { AsnIconSegmented } from '../lib/core/ui-kit.mjs'
import { LineIcon } from '../lib/chat/line-icons.mjs'
import { ACCOUNT_VIEW_TEXT } from '../lib/account/account-view.mjs'

const OPTIONS = Object.freeze([
  Object.freeze({ value: 'list', get label() { return ACCOUNT_VIEW_TEXT.list }, icon: 'rows' }),
  Object.freeze({ value: 'wall', get label() { return ACCOUNT_VIEW_TEXT.wall }, icon: 'tiles' }),
])

export const AsnAccountViewToggle = {
  name: 'AsnAccountViewToggle',
  components: { AsnIconSegmented, LineIcon },
  props: { value: { type: String, default: 'list' } },
  emits: ['pick'],
  setup: () => ({ OPTIONS, label: ACCOUNT_VIEW_TEXT.group }),
  template: `<asn-icon-segmented class="asn-acct-viewtoggle" :options="OPTIONS" :value="value" :label="label" @pick="v => $emit('pick', v)"><template #icon="{ option }"><line-icon :name="option.icon" :size="20"></line-icon></template></asn-icon-segmented>`,
}
