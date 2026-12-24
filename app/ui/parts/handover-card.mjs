import { t } from '../lib/i18n/t.mjs'
import { AsnButton, AsnNote } from '../lib/core/ui-kit.mjs'
import { LineIcon } from '../lib/chat/line-icons.mjs'
import { OP_LABEL } from '../lib/partner/partner-ops.mjs'

const HANDOVER_CARD_TEXT = Object.freeze({
  get title() { return t('handover_card.title') },
  get body() { return t('handover_card.body') },
  get busy() { return t('handover_card.busy') },
})

export const AsnHandoverCard = {
  name: 'AsnHandoverCard',
  components: { AsnButton, AsnNote, LineIcon },
  props: { busy: { type: Boolean, default: false } },
  emits: ['handover'],
  setup: () => ({ T: HANDOVER_CARD_TEXT, label: OP_LABEL.handover }),
  template: `<section class="asn-askbox asn-handover" :aria-label="T.title">
      <h3 class="asn-askbox-h"><line-icon name="hand" :size="18"></line-icon><span>{{ T.title }}</span></h3>
      <div class="asn-askbox-bd">
        <asn-note>{{ T.body }}</asn-note>
        <asn-button class="asn-askbox-go" :disabled="busy" @click="$emit('handover', $event)">{{ busy ? T.busy : label }}</asn-button>
      </div>
    </section>`,
}
