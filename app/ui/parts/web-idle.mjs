import { AsnStatus } from '../lib/core/ui-kit.mjs'
import { AsnSelect } from './setting-parts.mjs'
import { WEB_IDLE_TEXT, createWebIdle, newWebIdleState, webIdleChoices } from '../lib/device/web-idle.mjs'

export const AsnWebIdle = {
  name: 'AsnWebIdle',
  components: { AsnSelect, AsnStatus },
  props: { api: { type: Object, default: null }, editable: { type: Boolean, default: null } },
  setup(props) {
    const { reactive, onMounted } = globalThis.Vue
    const state = reactive(newWebIdleState())
    const flow = createWebIdle({ state, ...(props.api ? { api: props.api } : {}), ...(props.editable === null ? {} : { editable: props.editable }) })
    onMounted(() => { void flow.load() })
    return { T: WEB_IDLE_TEXT, state, flow, choices: webIdleChoices() }
  },
  template: `<section class="wi-box dv-installbox">
    <strong class="wi-title">{{ T.title }}</strong>
    <asn-select v-if="state.value !== null" class="wi-select" :model-value="state.value" :options="choices" :label="T.label" :disabled="!flow.editable || state.busy" @change="v => flow.choose(v)"></asn-select>
    <p class="wi-note">{{ T.note }}</p>
    <p class="wi-web" v-if="state.value !== null && !flow.editable">{{ T.webOnly }}</p>
    <asn-status v-if="!state.loaded" kind="busy"></asn-status>
    <asn-status v-else-if="state.error" kind="fail" :text="state.error"></asn-status>
  </section>`,
}
