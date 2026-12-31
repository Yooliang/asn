import { AsnActions, AsnButton, AsnStatus } from '../lib/core/ui-kit.mjs'
import { AsnText } from './setting-parts.mjs'
import { AsnListRow } from './device-list.mjs'
import { useStack } from './layout.mjs'
import { WEB_PIN_SET_TEXT, createWebPinSet, newWebPinState } from '../lib/device/web-pin-set.mjs'
import { pinField } from '../lib/web/web-pin.mjs'

export const AsnWebPinSet = {
  name: 'AsnWebPinSet',
  components: { AsnActions, AsnButton, AsnListRow, AsnStatus, AsnText },
  props: { api: { type: Object, default: null }, needOld: { type: Boolean, default: null }, layout: { type: String, default: 'split' } },
  setup(props) {
    const { reactive } = globalThis.Vue
    const state = reactive(newWebPinState())
    const flow = createWebPinSet({ state, ...(props.api ? { api: props.api } : {}), ...(props.needOld === null ? {} : { needOld: props.needOld }) })
    const fields = [...(flow.needOld ? ['old'] : []), 'fresh', 'again']
    const type = (key, value, e) => { flow.type(key, value); if (e && e.target.value !== state[key]) e.target.value = state[key] }
    return { T: WEB_PIN_SET_TEXT, mask: pinField(), state, flow, fields, type, stack: useStack(props) }
  },
  template: `<div class="wp-box dv-installbox">
    <ul :class="stack ? 'm-dv-list' : 'dv-list'">
      <asn-list-row :layout="layout">
        <strong class="dv-sectitle">{{ T.title }}</strong>
        <template #action><asn-button v-if="!state.open" class="wp-start" @click="flow.start()">{{ T.start }}</asn-button></template>
      </asn-list-row>
      <template v-if="state.open">
        <asn-list-row v-for="k in fields" :key="k" :layout="layout">{{ T[k] }}
          <template #action><asn-text class="asn-select" v-bind="mask" inputmode="numeric" autocomplete="off" :maxlength="6" :model-value="state[k]" :disabled="state.busy" :label="T[k]" :placeholder="T.digits" @input="type(k, $event.target.value, $event)" @keydown.enter="flow.save()"></asn-text></template>
        </asn-list-row>
        <asn-list-row :layout="layout">
          <template #action><asn-actions>
            <asn-button class="wp-cancel" :disabled="state.busy" @click="flow.cancel()">{{ T.cancel }}</asn-button>
            <asn-button class="wp-save" level="primary" :disabled="!flow.ready()" @click="flow.save()">{{ T.save }}</asn-button>
          </asn-actions></template>
        </asn-list-row>
      </template>
    </ul>
    <p class="dv-fine">{{ T.note }}</p>
    <asn-status v-if="state.error" kind="fail" role="alert" :text="state.error"></asn-status>
    <asn-status v-else-if="state.note" kind="ok" :text="state.note"></asn-status>
  </div>`,
}
