import { AsnButton, AsnConfirm, AsnStatus } from '../lib/core/ui-kit.mjs'
import { errorText } from '../lib/account/login.mjs'
import { otherAccountText } from '../lib/account/login-text.mjs'

export const AsnOtherAccountChoice = {
  name: 'AsnOtherAccountChoice',
  components: { AsnButton, AsnConfirm, AsnStatus },
  props: {
    device: { type: String, required: true },
    back: { type: Function, required: true },
    take: { type: Function, required: true },
  },
  setup(props) {
    const { ref } = globalThis.Vue
    const asking = ref(false), busy = ref(false), error = ref('')
    const run = async f => {
      if (busy.value) return
      busy.value = true; error.value = ''
      try { await f() } catch (e) { error.value = errorText(e); busy.value = false }
      asking.value = false
    }
    return { t: otherAccountText(props.device), asking, busy, error, goBack: () => run(props.back), goTake: () => run(props.take) }
  },
  template: `<p class="login-sub">{{ t.sub }}</p>
    <asn-confirm v-if="asking" danger :text="t.confirm" :yes="t.yes" :no="t.no" :busy="busy" @yes="goTake" @no="asking = false"></asn-confirm>
    <template v-else>
      <asn-button class="login-btn" level="primary" :state="busy ? 'busy' : ''" @click="goBack">{{ t.back }}</asn-button>
      <asn-button class="login-btn" level="secondary" :disabled="busy" @click="asking = true">{{ t.take }}</asn-button>
    </template>
    <asn-status v-if="error" kind="fail" role="alert" :text="error"></asn-status>`,
}
