import { AsnButton, AsnActions } from '../lib/core/ui-kit.mjs'
import { useStack } from './layout.mjs'

export const AsnPeerForgotten = {
  name: 'AsnPeerForgotten',
  components: { AsnButton, AsnActions },
  props: {
    layout: { type: String, default: 'split' },
    note: { type: String, default: '' },
    restore: { type: String, default: '' },
    busy: { type: Boolean, default: false },
  },
  emits: ['restore'],
  setup(props) {
    return { stack: useStack(props) }
  },
  template: `<div class="set-card dv-forgotten" v-if="!stack">
      <small>{{ note }}</small>
      <asn-actions class="dv-card-act"><asn-button class="dv-restore-peer" :disabled="busy" @click="$emit('restore')">{{ restore }}</asn-button></asn-actions>
    </div>
    <div class="m-card" v-else>
      <small class="m-fine">{{ note }}</small>
      <asn-actions class="dv-card-act"><asn-button class="m-dv-restore-peer" :disabled="busy" @click="$emit('restore')">{{ restore }}</asn-button></asn-actions>
    </div>`,
}
