import { AsnButton, AsnNote } from '../lib/core/ui-kit.mjs'
import { OnboardCard } from '../lib/onboard/onboard-card.mjs'
import { STEP_ACCOUNT, TEXT } from '../lib/onboard/onboard.mjs'
import { AsnLoginShell } from './login-shell.mjs'

export const AsnWebNameGate = {
  name: 'AsnWebNameGate',
  components: { AsnLoginShell, AsnButton, AsnNote, OnboardCard },
  props: {
    api: { type: Object, required: true },
  },
  emits: ['done', 'skip'],
  setup() {
    return { TEXT, steps: [STEP_ACCOUNT] }
  },
  template: `<asn-login-shell :heading="TEXT.title">
    <onboard-card :steps="steps" :api="api" @done="$emit('done')"></onboard-card>
    <asn-button @click="$emit('skip')">{{ TEXT.skip }}</asn-button>
  </asn-login-shell>`,
}
