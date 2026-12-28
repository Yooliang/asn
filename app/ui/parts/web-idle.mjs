import { AsnStatus } from '../lib/core/ui-kit.mjs'
import { AsnSelect } from './setting-parts.mjs'
import { AsnListRow } from './device-list.mjs'
import { useStack } from './layout.mjs'
import { createWebIdle, newWebIdleState, webIdleChoices } from '../lib/device/web-idle.mjs'
import { WEB_IDLE_TEXT } from '../lib/device/web-idle-text.mjs'

export const AsnWebIdle = {
  name: 'AsnWebIdle',
  components: { AsnSelect, AsnStatus, AsnListRow },
  props: { api: { type: Object, default: null }, editable: { type: Boolean, default: null }, layout: { type: String, default: 'split' } },
  setup(props) {
    const { reactive, computed, onMounted } = globalThis.Vue
    const state = reactive(newWebIdleState())
    const flow = createWebIdle({ state, ...(props.api ? { api: props.api } : {}), ...(props.editable === null ? {} : { editable: props.editable }) })
    const valueText = computed(() => WEB_IDLE_TEXT.options[state.value] ?? '')
    const stack = useStack(props)
    onMounted(() => { void flow.load() })
    return { T: WEB_IDLE_TEXT, state, flow, choices: webIdleChoices(), valueText, stack }
  },
  template: `<div class="wi-box dv-installbox">
    <ul :class="stack ? 'm-dv-list' : 'dv-list'">
      <asn-list-row :layout="layout" class="wi-row">
        <strong class="wi-title dv-sectitle">{{ T.title }}</strong>
        <template #action>
          <asn-select v-if="state.value !== null && flow.editable" class="wi-select" :model-value="state.value" :options="choices" :label="T.label" :disabled="state.busy" @change="v => flow.choose(v)"></asn-select>
          <span v-else-if="state.value !== null" class="wi-value">{{ valueText }}</span>
        </template>
      </asn-list-row>
    </ul>
    <p class="wi-note dv-fine"><span class="wi-web" v-if="state.value !== null && !flow.editable">{{ T.webOnly }}</span>{{ T.note }}</p>
    <asn-status v-if="!state.loaded" kind="busy"></asn-status>
    <asn-status v-else-if="state.error" kind="fail" :text="state.error"></asn-status>
  </div>`,
}
