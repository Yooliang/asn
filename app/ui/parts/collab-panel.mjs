import { UI_KIT } from '../lib/core/ui-kit.mjs'
import { startCloudPoll } from '../lib/account/cloud-invite.mjs'
import { COLLAB_POLL_MS, COLLAB_TEXT, createCollab, newCollabState } from '../lib/rooms/collab.mjs'

export const AsnCollabPanel = {
  name: 'AsnCollabPanel',
  components: { ...UI_KIT },
  props: { api: { type: Object, default: null }, screen: { type: Object, default: null } },
  setup(props) {
    const { reactive, ref, nextTick, onMounted, onBeforeUnmount, computed } = globalThis.Vue
    const state = reactive(newCollabState()), typing = reactive({})
    const flow = createCollab({ state, ...(props.api ? { api: props.api } : {}) })
    let stopPoll = null
    onMounted(() => {
      void flow.load()
      stopPoll = startCloudPoll({ load: () => flow.load({ quiet: true }), screen: props.screen, ms: COLLAB_POLL_MS })
    })
    onBeforeUnmount(() => stopPoll?.())
    const searching = computed(() => Boolean(state.q.trim()))
    const list = computed(() => (searching.value ? state.found ?? [] : state.rows))
    const kinds = [{ value: 'ask', label: COLLAB_TEXT.ask }, { value: 'exec', label: COLLAB_TEXT.exec }]
    const grantBox = ref(null)
    async function openGrant(row) {
      flow.openGrant(row)
      await nextTick()
      grantBox.value?.scrollIntoView({ block: 'nearest' })
      grantBox.value?.focus({ preventScroll: true })
    }
    return { T: COLLAB_TEXT, state, typing, flow, searching, list, kinds, grantBox, openGrant }
  },
  template: `<div class="launch-set collab-set m-form">
    <asn-status v-if="!state.loaded" kind="busy"></asn-status>
    <asn-status v-else-if="state.error" kind="unreadable" :text="state.error" retry @retry="flow.load()"></asn-status>
    <template v-else>
      <section class="set-card collab-defaults" :aria-label="T.defaultsTitle">
        <header class="vendor-h"><b>{{ T.defaultsTitle }}</b></header>
        <small>{{ T.defaultsNote }}</small>
        <asn-note v-if="state.saved === null">{{ T.noDefaults }}</asn-note>
        <template v-else>
          <label class="launch-max" v-for="k in kinds" :key="k.value">{{ k.label }}
            <input class="set-input" type="number" min="0" :value="typing[k.value] ?? state[k.value]" :disabled="state.saving" @input="typing[k.value] = $event.target.value; flow.typeDefault(k.value, $event.target.value)" @blur="delete typing[k.value]" @change="delete typing[k.value]; flow.setDefault(k.value, $event.target.value) || ($event.target.value = state[k.value])">
            張
          </label>
          <asn-status v-if="state.defaultError" kind="fail" :text="state.defaultError"></asn-status>
          <asn-note>{{ T.defaultsAfter }}</asn-note>
          <div class="upd-row">
            <asn-button level="primary" :disabled="state.saving || !flow.dirty()" @click="flow.saveDefaults()">{{ T.save }}</asn-button>
            <asn-status v-if="state.saving" kind="busy"></asn-status>
            <asn-status v-else-if="state.saveError" kind="fail" :text="state.saveError"></asn-status>
            <asn-status v-else-if="state.saveMsg" kind="ok" :text="state.saveMsg"></asn-status>
          </div>
        </template>
      </section>
      <section class="set-card collab-need" :aria-label="T.emptyTitle">
        <header class="vendor-h"><b>{{ T.emptyTitle }}</b></header>
        <label class="launch-max">{{ T.findLabel }}
          <input class="set-input" type="search" :placeholder="T.findPlaceholder" :value="typing.q ?? state.q" @input="typing.q = $event.target.value" @blur="delete typing.q" @change="delete typing.q; flow.find($event.target.value)">
        </label>
        <asn-status v-if="state.finding" kind="busy"></asn-status>
        <asn-status v-else-if="state.findError" kind="fail" :text="state.findError"></asn-status>
        <ul class="launch-cwd-list" v-if="list.length">
          <li v-for="r in list" :key="r.key">
            <span class="launch-cwd-path"><b>{{ r.line }}</b> <small>{{ r.state }}</small></span>
            <asn-button :aria-label="T.grant + '：' + r.line" :disabled="!r.room || Boolean(state.grant)" :title="r.room ? null : T.noRoom" @click="openGrant(r)">{{ T.grant }}</asn-button>
          </li>
        </ul>
        <asn-status v-else-if="searching && state.found !== null" kind="empty" :text="T.findNone"></asn-status>
        <asn-status v-else-if="!searching" kind="empty" :text="T.noneEmpty"></asn-status>
        <asn-note v-if="list.some(r => !r.room)">{{ T.noRoom }}</asn-note>
        <asn-status v-if="state.grantMsg" kind="ok" :text="state.grantMsg"></asn-status>
        <asn-status v-if="state.listError" kind="fail" :text="state.listError"></asn-status>
      </section>
      <section v-if="state.grant" ref="grantBox" tabindex="-1" class="set-card collab-grant" :aria-label="T.grantTitle(state.grant.row.name)">
        <header class="vendor-h"><b>{{ T.grantTitle(state.grant.row.name) }}</b> <small>{{ T.grantAi(state.grant.row.ai) }}</small></header>
        <asn-segmented :options="kinds" :value="state.grant.kind" :label="T.grantKind" @pick="v => flow.setGrant('kind', v)"></asn-segmented>
        <label class="launch-max">{{ T.grantCount }}
          <input class="set-input" type="number" min="1" :value="state.grant.count" :disabled="state.grant.busy" @input="flow.typeGrant($event.target.value)" @change="flow.setGrant('count', $event.target.value)">
          張
        </label>
        <asn-note class="collab-room">{{ flow.grantRoom() }}</asn-note>
        <asn-status v-if="state.grant.busy" kind="busy"></asn-status>
        <asn-status v-else-if="state.grant.error" kind="fail" :text="state.grant.error"></asn-status>
        <asn-actions>
          <asn-button :disabled="state.grant.busy" @click="flow.closeGrant()">{{ T.grantCancel }}</asn-button>
          <asn-button level="primary" :disabled="state.grant.busy" @click="flow.submitGrant()">{{ T.grantSubmit }}</asn-button>
        </asn-actions>
      </section>
    </template>
  </div>`,
}
