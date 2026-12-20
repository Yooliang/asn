import { AsnButton, AsnNote } from '../lib/core/ui-kit.mjs'
import { LineIcon } from '../lib/chat/line-icons.mjs'
import { OP_LABEL } from '../lib/partner/partner-ops.mjs'

export const HANDOVER_CARD_TEXT = Object.freeze({
  title: '上下文快滿了',
  body: '這位夥伴的對話已經很長，換班接手會請它寫好交接檔，由新視窗接著做。',
  busy: '換班中…',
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
