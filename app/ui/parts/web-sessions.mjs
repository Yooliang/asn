import { AsnButton, AsnConfirm, AsnStatus, CONFIRM_NO_DEFAULT } from '../lib/core/ui-kit.mjs'
import { webSessionsApi } from '../lib/core/tauri.mjs'
import { ALL_KEY, WEB_SESSIONS_TEXT, createWebSessions, newWebSessionsState } from '../lib/device/web-sessions.mjs'

export const AsnWebSessions = {
  name: 'AsnWebSessions',
  components: { AsnButton, AsnConfirm, AsnStatus },
  props: { api: { type: Object, default: () => webSessionsApi } },
  setup(props) {
    const { reactive, computed, onMounted } = globalThis.Vue
    const state = reactive(newWebSessionsState())
    const flow = createWebSessions({ state, api: props.api })
    const rows = computed(() => (state.raw ? flow.view() : []))
    const loading = computed(() => state.busy === 'load')
    onMounted(() => { void flow.load() })
    return { T: WEB_SESSIONS_TEXT, NO: CONFIRM_NO_DEFAULT, ALL_KEY, state, flow, rows, loading }
  },
  template: `<section class="ws-box">
    <div class="ws-head"><strong class="ws-title">{{ T.title }}</strong><asn-button class="ws-refresh" :disabled="Boolean(state.busy)" @click="flow.load()">{{ T.refresh }}</asn-button></div>
    <p class="ws-intro">{{ T.intro }}</p>
    <asn-status v-if="loading && !state.raw" kind="busy"></asn-status>
    <asn-status v-if="state.error" kind="fail" :text="state.error"></asn-status>
    <asn-status v-else-if="state.note" kind="ok" :text="state.note"></asn-status>
    <asn-status v-if="state.raw && !rows.length" kind="empty" :text="T.empty"></asn-status>
    <ul class="ws-list" v-if="rows.length">
      <li v-for="r in rows" :key="r.node" class="ws-row">
        <div class="ws-line">
          <span class="ws-name">{{ r.label }}<span v-if="r.current" class="ws-cur">{{ T.current }}</span></span>
          <span class="ws-ago">{{ r.lastText }}</span>
          <asn-button v-if="!r.current && state.ask !== r.node" class="ws-out" :disabled="Boolean(state.busy)" @click="flow.ask(r.node)">{{ T.logout }}</asn-button>
        </div>
        <asn-confirm v-if="state.ask === r.node" danger :text="T.askOne(r.label)" :yes="T.logout" :no="NO" :busy="state.busy === r.node" @yes="flow.logout(r.node)" @no="flow.cancel()"></asn-confirm>
      </li>
    </ul>
    <asn-button v-if="rows.length && state.ask !== ALL_KEY" class="ws-all" state="danger" :disabled="Boolean(state.busy)" @click="flow.ask(ALL_KEY)">{{ T.logoutAll }}</asn-button>
    <asn-confirm v-if="state.ask === ALL_KEY" danger :text="T.askAll" :yes="T.logoutAll" :no="NO" :busy="state.busy === ALL_KEY" @yes="flow.logoutAll()" @no="flow.cancel()"></asn-confirm>
  </section>`,
}
