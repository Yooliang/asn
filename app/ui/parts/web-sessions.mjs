import { AsnActions, AsnButton, AsnConfirm, AsnStatus, CONFIRM_NO_DEFAULT } from '../lib/core/ui-kit.mjs'
import { ALL_KEY, WEB_SESSIONS_TEXT, createWebSessions, newWebSessionsState, sessionRowOf } from '../lib/device/web-sessions.mjs'
import { AsnDeviceRow } from './device-list.mjs'
import { useStack } from './layout.mjs'
import { AsnWebPinSet } from './web-pin-set.mjs'

export const AsnWebSessions = {
  name: 'AsnWebSessions',
  components: { AsnActions, AsnButton, AsnConfirm, AsnStatus, AsnDeviceRow, AsnWebPinSet },
  props: { api: { type: Object, default: null }, layout: { type: String, default: 'split' } },
  setup(props) {
    const { reactive, computed, onMounted } = globalThis.Vue
    const state = reactive(newWebSessionsState())
    const flow = createWebSessions({ state, api: props.api ?? undefined })
    const rows = computed(() => (state.raw ? flow.view().map(sessionRowOf) : []))
    const loading = computed(() => state.busy === 'load')
    const stack = useStack(props)
    onMounted(() => { void flow.load() })
    return { T: WEB_SESSIONS_TEXT, NO: CONFIRM_NO_DEFAULT, ALL_KEY, state, flow, rows, loading, stack }
  },
  template: `<section class="ws-box dv-installbox">
    <div class="dv-sechead">
      <strong class="ws-title dv-sectitle">{{ T.title }}</strong>
      <asn-actions class="ws-actions">
        <asn-button class="ws-refresh" :disabled="Boolean(state.busy)" @click="flow.load()">{{ T.refresh }}</asn-button>
        <asn-button class="ws-all" state="danger" :disabled="Boolean(state.busy) || !rows.length || state.ask === ALL_KEY" @click="flow.ask(ALL_KEY)">{{ T.logoutAll }}</asn-button>
      </asn-actions>
    </div>
    <asn-confirm v-if="state.ask === ALL_KEY" danger :text="T.askAll(rows.some(r => r.current))" :yes="T.logoutAll" :no="NO" :busy="state.busy === ALL_KEY" @yes="flow.logoutAll()" @no="flow.cancel()"></asn-confirm>
    <slot name="idle"></slot>
    <asn-web-pin-set v-if="state.raw && state.raw.pin === true" :layout="layout" :api="api"></asn-web-pin-set>
    <asn-status v-if="loading && !state.raw" kind="busy"></asn-status>
    <asn-status v-if="state.error" kind="fail" :text="state.error"></asn-status>
    <asn-status v-else-if="state.note" kind="ok" :text="state.note"></asn-status>
    <asn-status v-if="state.raw && !rows.length" kind="empty" :text="T.empty"></asn-status>
    <ul :class="[stack ? 'm-dv-list' : 'dv-list', 'ws-list']" :aria-label="T.title" v-if="rows.length">
      <template v-for="r in rows" :key="r.d.key">
        <asn-device-row :layout="layout" :d="r.d" :line="r.line">
          <template #action><asn-button v-if="!r.current && state.ask !== r.d.key" fixed class="ws-out" :disabled="Boolean(state.busy)" @click="flow.ask(r.d.key)">{{ T.logout }}</asn-button><span v-else class="ws-no-out"></span></template>
        </asn-device-row>
        <li v-if="state.ask === r.d.key" class="ws-ask"><asn-confirm danger :text="T.askOne(r.label)" :yes="T.logout" :no="NO" :busy="state.busy === r.d.key" @yes="flow.logout(r.d.key)" @no="flow.cancel()"></asn-confirm></li>
      </template>
    </ul>
  </section>`,
}
